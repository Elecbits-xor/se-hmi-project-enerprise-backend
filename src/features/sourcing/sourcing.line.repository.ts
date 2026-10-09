import { and, eq, lt, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { bomLineItems } from '../../db/schema/index.js';
import type { EnrichmentStatus } from '../../shared/constants/constants.js';

/**
 * The work-queue data access for `bom_line_items` — the queue IS this table.
 * These are the worker's levers: claim a batch, settle each line, retry/fail on a
 * transient error, and reclaim rows a crashed worker abandoned. Claiming is raw
 * SQL because it needs `FOR UPDATE SKIP LOCKED` (so concurrent workers never grab
 * the same row); the rest uses the ORM.
 */
export type BomLineRow = typeof bomLineItems.$inferSelect;

/** The subset of a claimed line the worker needs to source it. */
export interface ClaimedLine {
  id: string;
  bomFileId: string;
  orgId: string;
  projectId: string | null;
  /*
   * Non-null by construction, though the column is nullable.
   *
   * The claim takes `enrichment_status = 'pending'`, only an ELECTRICAL BOM's lines are ever
   * written `pending` (the others are settled `no_source` at write time), and an electrical row
   * is rejected on the way in unless it has a part number. So a claimed line always has one —
   * which is just as well, because the whole point of claiming it is to look the MPN up.
   */
  rawMpn: string;
  manufacturerHint: string | null;
  descriptionHint: string | null;
  quantity: number; // per-board qty from the BOM (one board's worth)
  boardsCount: number | null; // the project's board count; null when the line has no project
  attempts: number;
}

/** One row of the progress rollup for a BOM file's quotations screen. */
export interface StatusCount {
  status: EnrichmentStatus;
  count: number;
}

// Atomically claim up to $1 pending rows: lock them with SKIP LOCKED so a
// concurrent worker skips them, flip to 'fetching', and bump attempts (a crash
// before settle still counts, so a poison row can't loop forever). Oldest first.
const CLAIM_SQL = `
  UPDATE bom_line_items
  SET enrichment_status = 'fetching', attempts = attempts + 1, updated_at = now()
  WHERE id IN (
    SELECT id FROM bom_line_items
    WHERE enrichment_status = 'pending'
    ORDER BY created_at
    FOR UPDATE SKIP LOCKED
    LIMIT $1
  )
  RETURNING
    id,
    bom_file_id       AS "bomFileId",
    org_id            AS "orgId",
    project_id        AS "projectId",
    raw_mpn           AS "rawMpn",
    manufacturer_hint AS "manufacturerHint",
    description_hint  AS "descriptionHint",
    quantity,
    -- Per-board quantity is multiplied by the project's board count to get the real
    -- order qty (done in the service). Scalar subquery, not a JOIN, so lines with no
    -- project still return (boardsCount NULL, treated as 1).
    (SELECT boards_count FROM sourcing_projects p WHERE p.id = bom_line_items.project_id) AS "boardsCount",
    attempts
`;

export const createLineRepository = (db: DbClient) => ({
  /** Claim a batch of pending lines for this worker (see CLAIM_SQL). */
  claimBatch: async (limit: number): Promise<ClaimedLine[]> =>
    db.query<ClaimedLine>(CLAIM_SQL, [limit]),

  /** Settle a line as sourced: attach the resolved component, clear any error. */
  markSourced: async (id: string, componentId: string): Promise<void> => {
    await db.orm
      .update(bomLineItems)
      .set({
        enrichmentStatus: 'sourced',
        componentId,
        error: null,
        lastEnrichedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(bomLineItems.id, id));
  },

  /** Settle a line as no_source: no provider carries this MPN (never retried). */
  markNoSource: async (id: string): Promise<void> => {
    await db.orm
      .update(bomLineItems)
      .set({
        enrichmentStatus: 'no_source',
        error: null,
        lastEnrichedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(bomLineItems.id, id));
  },

  /** Settle a line as failed: the retry cap was hit; `reason` says why. */
  markFailed: async (id: string, reason: string): Promise<void> => {
    await db.orm
      .update(bomLineItems)
      .set({
        enrichmentStatus: 'failed',
        error: reason,
        lastEnrichedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(bomLineItems.id, id));
  },

  /** Return a line to the queue after a transient failure (retry next pass). */
  requeue: async (id: string): Promise<void> => {
    await db.orm
      .update(bomLineItems)
      .set({ enrichmentStatus: 'pending', updatedAt: new Date() })
      .where(eq(bomLineItems.id, id));
  },

  /**
   * Crash-safety sweep: reclaim lines stuck in `fetching` past the cutoff (a
   * worker died mid-fetch) back to `pending`. Returns how many were reclaimed.
   */
  sweepStale: async (olderThanMinutes: number): Promise<number> => {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
    const reclaimed = await db.orm
      .update(bomLineItems)
      .set({ enrichmentStatus: 'pending', updatedAt: new Date() })
      .where(
        and(
          eq(bomLineItems.enrichmentStatus, 'fetching'),
          lt(bomLineItems.updatedAt, cutoff),
        ),
      )
      .returning({ id: bomLineItems.id });
    return reclaimed.length;
  },

  /**
   * Give up on origin lines whose sourcing copy was never made.
   *
   * An origin line waits in `awaiting_quote` until the copy's line is priced and mirrored
   * back. Every terminal outcome on the copy mirrors — including `no_source` and `failed` —
   * so a copy that exists always resolves the original. What does not resolve is a copy that
   * was never created at all: `autoCopyForPlatformVendor` logs its failure and swallows it so
   * a background copy can't fail the customer's create, which leaves lines no process will
   * ever settle. Without this they wait forever and the customer watches a progress bar that
   * cannot move.
   *
   * The test is simply that nothing points back at the line. That covers both a missing copy
   * project and one created with no lines, and it cannot fire early: a copy's lines are
   * written in the same transaction as the copy, seconds after the original.
   *
   * `failed`, not `no_source` — `no_source` claims no supplier stocks the part, and here
   * nobody was ever asked. Recovery is the re-copy endpoint, which is why the reason says
   * what is missing rather than that the part is unavailable.
   */
  sweepOrphanedAwaitingQuote: async (olderThanMinutes: number): Promise<number> => {
    const cutoff = new Date(Date.now() - olderThanMinutes * 60_000);
    const copy = alias(bomLineItems, 'copy_line');
    const failed = await db.orm
      .update(bomLineItems)
      .set({
        enrichmentStatus: 'failed',
        error: 'the sourcing copy was never created',
        lastEnrichedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(bomLineItems.enrichmentStatus, 'awaiting_quote'),
          lt(bomLineItems.updatedAt, cutoff),
          notExists(
            db.orm
              .select({ one: sql`1` })
              .from(copy)
              .where(eq(copy.originLineId, bomLineItems.id)),
          ),
        ),
      )
      .returning({ id: bomLineItems.id });
    return failed.length;
  },
});

export type LineRepository = ReturnType<typeof createLineRepository>;

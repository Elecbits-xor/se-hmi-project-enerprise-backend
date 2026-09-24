import { sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { orgCodeSequences } from '../../db/schema/index.js';
import {
  FY_STAMPED_ORG_CODE_KINDS,
  ORG_CODE_PAD_WIDTH,
  ORG_CODE_PREFIXES,
  ORG_DOCUMENT_PAD_WIDTH,
  type OrgCodeSequenceKind,
} from '../../shared/constants/constants.js';
import { NO_SERIES, financialYear } from '../../shared/helpers/document-series.js';

/**
 * The per-org code allocator behind every number an org puts its own name to — the labels it
 * paints on its geography (PLT-001, WH-002, ZN-004, BIN-000412) and the commercial documents it
 * issues (PO-2026-27-00023, PI-2026-27-00007). All of them come from `org_code_sequences`, one
 * counter per (org, kind, series), because a second implementation would be a second way to skip
 * a number.
 *
 * In its OWN module, under no feature, deliberately: facilities, storage, containers and PO/PI
 * all number from this table and none of them owns it. It used to sit in `features/facilities/`,
 * which was tolerable while every caller was a warehouse — but a purchase order reaching into the
 * facilities module to get its number would say the buildings feature owns document numbering,
 * which is exactly the impression the arrangement is meant to avoid.
 */

/**
 * Allocate the org's next code for `kind` — atomic, gap-free, concurrency-safe.
 *
 * One upsert does both jobs: it creates the counter on first use (seeding the prefix from
 * ORG_CODE_PREFIXES) and, on every call after, bumps `next_value` under a row lock, which
 * serializes concurrent allocations for the same (org, kind, series). The stored prefix is left
 * alone on the update path, so an org that has renamed its scheme keeps the codes already printed
 * on its walls.
 *
 * Takes the transaction rather than the pool on purpose: the code is allocated in the SAME
 * transaction that inserts the row it names, so a rollback releases it and the series never gains
 * a hole for a facility that was never created, or a PO that was never issued. Mirrors
 * `allocateInternalPartNumber` in the inventory repository.
 *
 * `now` decides which financial year an FY-stamped kind is numbered into, so a caller that is
 * also stamping a timestamp onto the row passes the SAME instant it writes there. Left optional
 * because the kinds that do not restart never read it.
 */
export const allocateOrgCode = async (
  tx: DbClient,
  orgId: string,
  kind: OrgCodeSequenceKind,
  now: Date = new Date(),
): Promise<string> => {
  const fyStamped = FY_STAMPED_ORG_CODE_KINDS.has(kind);
  const series = fyStamped ? financialYear(now) : NO_SERIES;

  const [row] = await tx.orm
    .insert(orgCodeSequences)
    .values({ orgId, kind, series, nextValue: 1, prefix: ORG_CODE_PREFIXES[kind] })
    .onConflictDoUpdate({
      target: [orgCodeSequences.orgId, orgCodeSequences.kind, orgCodeSequences.series],
      set: {
        nextValue: sql`${orgCodeSequences.nextValue} + 1`,
        updatedAt: now,
      },
    })
    .returning({
      value: orgCodeSequences.nextValue,
      prefix: orgCodeSequences.prefix,
    });

  // Two shapes, because the two kinds of code answer different questions. A storekeeper reads
  // BIN-000412 off a shelf and needs it short and permanent; whoever files PO-2026-27-00023 needs
  // the year in it, which is also what makes the restart meaningful — without the series in the
  // printed number, two POs a year apart would share one.
  return fyStamped
    ? `${row.prefix}${series}-${String(row.value).padStart(ORG_DOCUMENT_PAD_WIDTH, '0')}`
    : `${row.prefix}${String(row.value).padStart(ORG_CODE_PAD_WIDTH, '0')}`;
};

/**
 * The normalized half of a code — what every `*_code_key` column stores and what the
 * per-org uniqueness is actually computed from. Generated codes are already normalized;
 * deriving the key through one function anyway means a future per-org prefix change cannot
 * disagree with the keys already stored.
 */
export const orgCodeKey = (code: string): string => code.trim().toLowerCase();

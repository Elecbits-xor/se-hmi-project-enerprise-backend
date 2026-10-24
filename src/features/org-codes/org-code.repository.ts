import { eq, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import { organizations, orgCodeSequences } from '../../db/schema/index.js';
import {
  CHALLAN_PAD_WIDTH,
  FY_STAMPED_ORG_CODE_KINDS,
  ORG_CODE_PAD_WIDTH,
  ORG_CODE_PREFIXES,
  ORG_DOCUMENT_PAD_WIDTH,
  TAGGED_CODE_PAD,
  type OrgCodeSequenceKind,
} from '../../shared/constants/constants.js';
import { formatMaterialCode } from './material-code.js';
import { NO_SERIES, financialYear } from '../../shared/helpers/document-series.js';

const SHORT_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/** First two letters or digits of the name. A one-character name is padded with X. */
const shortCodeFromName = (name: string): string => {
  const chars = name.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return `${chars[0] ?? 'X'}${chars[1] ?? 'X'}`;
};

/**
 * The pair this org will print, or the next free one if another org already took the
 * obvious reading of the name. Stays on the same first character for as long as that
 * column of 36 codes has a gap, then walks the whole alphabet.
 */
const pickOrgShortCode = (name: string, taken: ReadonlySet<string>): string => {
  const base = shortCodeFromName(name);
  if (!taken.has(base)) return base;
  const first = base[0] ?? 'X';
  for (const ch of SHORT_CODE_ALPHABET) {
    const code = `${first}${ch}`;
    if (!taken.has(code)) return code;
  }
  for (const a of SHORT_CODE_ALPHABET) {
    for (const b of SHORT_CODE_ALPHABET) {
      const code = `${a}${b}`;
      if (!taken.has(code)) return code;
    }
  }
  throw new Error('every two-character org code is already in use');
};

/**
 * The org's two letters, assigned from its name the first time a tagged code is issued
 * and kept after that. A rename does not move them: codes already printed would stop
 * matching the company they name.
 */
const ensureOrgShortCode = async (tx: DbClient, orgId: string): Promise<string> => {
  for (let attempt = 0; attempt < 3; attempt++) {
    const [org] = await tx.orm
      .select({ name: organizations.name, shortCode: organizations.shortCode })
      .from(organizations)
      .where(eq(organizations.id, orgId))
      .limit(1)
      .for('update');
    if (!org) throw new Error(`org ${orgId} not found while allocating a code`);
    if (org.shortCode) return org.shortCode;

    const used = await tx.orm
      .select({ shortCode: organizations.shortCode })
      .from(organizations);
    const taken = new Set(used.flatMap((row) => (row.shortCode ? [row.shortCode] : [])));
    const shortCode = pickOrgShortCode(org.name, taken);
    try {
      await tx.orm
        .update(organizations)
        .set({ shortCode, updatedAt: new Date() })
        .where(eq(organizations.id, orgId));
      return shortCode;
    } catch (err) {
      if (pgErrorOf(err)?.code !== UNIQUE_VIOLATION) throw err;
    }
  }
  throw new Error(`could not assign a short code to org ${orgId}`);
};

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

/**
 * A code that names its kind and its org: `CPN-EL-000001`, `STX-EL-000001`.
 *
 * `head` is the kind (`CPN`, `PCB`, `ENC`, `STX`). The two letters are the org's frozen
 * short code. `series` splits one kind into several counters — a component and a board
 * each start at 1 — and is `''` when the kind has only one counter.
 *
 * The prefix stored on the counter row is the whole `CPN-EL-`, set on the first issue and
 * left alone afterwards, so a later change to how letters are chosen cannot renumber a
 * series that has already started.
 */
export const allocateTaggedOrgCode = async (
  tx: DbClient,
  orgId: string,
  kind: OrgCodeSequenceKind,
  series: string,
  head: string,
): Promise<string> => {
  const shortCode = await ensureOrgShortCode(tx, orgId);
  const prefix = `${head}-${shortCode}-`;

  const [row] = await tx.orm
    .insert(orgCodeSequences)
    .values({ orgId, kind, series, nextValue: 1, prefix })
    .onConflictDoUpdate({
      target: [orgCodeSequences.orgId, orgCodeSequences.kind, orgCodeSequences.series],
      set: {
        nextValue: sql`${orgCodeSequences.nextValue} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({
      value: orgCodeSequences.nextValue,
      prefix: orgCodeSequences.prefix,
    });

  return `${row.prefix}${String(row.value).padStart(TAGGED_CODE_PAD, '0')}`;
};

/**
 * Allocate the org's next delivery challan number — `EL-DC-26-0001`.
 *
 * Its own allocator rather than `allocateOrgCode`, because the challan is the only document here
 * that puts the ORG FIRST: `PO-2026-27-00023` is read inside the system that issued it, while a
 * challan is handed to a driver and read at somebody else's gate, where "whose paper is this?"
 * is the first question. A return note (`RTN-EL-000001`) leads with its tag for the same reason
 * and reaches the same answer from the other direction.
 *
 * The year is the financial year's STARTING two digits — `26` for 2026-27 — which is what the
 * trade prints and what keeps the number short enough to copy by hand without a mistake. The
 * counter still restarts on 1 April, because the series key stored on the row is the full
 * `financialYear()` string; only the printed form is shortened.
 *
 * The whole head (`EL-DC-26-`) is stored as the counter's prefix on first issue and left alone,
 * so a later change to how letters are chosen cannot renumber a series already running.
 */
export const allocateDeliveryChallanNumber = async (
  tx: DbClient,
  orgId: string,
  now: Date = new Date(),
): Promise<string> => {
  const shortCode = await ensureOrgShortCode(tx, orgId);
  const series = financialYear(now);
  // '2026-27' -> '26'. The series itself keeps the full string; this is the printed half.
  const prefix = `${shortCode}-DC-${series.slice(2, 4)}-`;

  const [row] = await tx.orm
    .insert(orgCodeSequences)
    .values({ orgId, kind: 'delivery_challan', series, nextValue: 1, prefix })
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

  return `${row!.prefix}${String(row!.value).padStart(CHALLAN_PAD_WIDTH, '0')}`;
};

/**
 * Allocate the org's next material code — `EL-Res-0000001`, `EL-Cap-0000002`, `EL-PCB-0000003`.
 *
 * ONE counter per org across every family, so the number alone identifies a part within the org
 * and a code whose family is corrected later (`EL-Oth-0000012` -> `EL-Dio-0000012`) cannot collide
 * with another. The family is the caller's: a component's category, or PCB / ENC.
 *
 * Takes the transaction, like every allocator here, so a rolled-back insert releases its number.
 */
/**
 * Allocate `count` material numbers at once — one statement, one row lock, one block.
 *
 * For minting a whole BOM's worth of parts. Allocating them one at a time means one upsert and
 * one lock acquisition per part: on a 105-line BOM that was 105 round trips, and the counter
 * serialises them anyway, so nothing was gained by paying for each separately.
 *
 * Returns the org's letters and the FIRST number of the block; the caller formats each code with
 * its own family, because a BOM mints resistors and capacitors from the same run and the number
 * is the only part they share.
 *
 * `next_value` stores the last number ISSUED, so adding `count` and reading the result gives the
 * end of the block and `end - count + 1` its start. On first use the insert lands `count`
 * directly, which is the same arithmetic — a block of one starting at 1.
 *
 * Takes the transaction, like every allocator here: a rolled-back insert releases the whole
 * block rather than leaving a hole the size of the BOM.
 */
export const allocateMaterialCodeBlock = async (
  tx: DbClient,
  orgId: string,
  count: number,
): Promise<{ shortCode: string; firstValue: number }> => {
  const shortCode = await ensureOrgShortCode(tx, orgId);
  const [row] = await tx.orm
    .insert(orgCodeSequences)
    .values({
      orgId,
      kind: 'material',
      series: NO_SERIES,
      nextValue: count,
      prefix: `${shortCode}-`,
    })
    .onConflictDoUpdate({
      target: [orgCodeSequences.orgId, orgCodeSequences.kind, orgCodeSequences.series],
      set: {
        nextValue: sql`${orgCodeSequences.nextValue} + ${count}`,
        updatedAt: new Date(),
      },
    })
    .returning({ value: orgCodeSequences.nextValue });

  return { shortCode, firstValue: row!.value - count + 1 };
};

export const allocateMaterialCode = async (
  tx: DbClient,
  orgId: string,
  family: string,
): Promise<string> => {
  const shortCode = await ensureOrgShortCode(tx, orgId);
  const [row] = await tx.orm
    .insert(orgCodeSequences)
    .values({
      orgId,
      kind: 'material',
      series: NO_SERIES,
      nextValue: 1,
      prefix: `${shortCode}-`,
    })
    .onConflictDoUpdate({
      target: [orgCodeSequences.orgId, orgCodeSequences.kind, orgCodeSequences.series],
      set: {
        nextValue: sql`${orgCodeSequences.nextValue} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({ value: orgCodeSequences.nextValue });

  return formatMaterialCode(shortCode, family, row!.value);
};

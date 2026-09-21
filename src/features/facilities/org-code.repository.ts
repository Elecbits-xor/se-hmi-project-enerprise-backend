import { sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { orgCodeSequences } from '../../db/schema/index.js';
import {
  ORG_CODE_PAD_WIDTH,
  ORG_CODE_PREFIXES,
  type OrgCodeSequenceKind,
} from '../../shared/constants/constants.js';

/**
 * The per-org code allocator behind every label an org paints on its own geography —
 * PLT-001, WH-002, ZN-004, BIN-000412. Shared by the facilities and storage features
 * because they number from the same table (`org_code_sequences`), one series per
 * (org, kind), and a second implementation would be a second way to skip a number.
 *
 * Its own module rather than a member of either feature's repository: neither feature owns
 * the counter, and importing a plant repository to number a bin would suggest one does.
 */

/**
 * Allocate the org's next code for `kind` — atomic, gap-free, concurrency-safe.
 *
 * One upsert does both jobs: it creates the series on first use (seeding the prefix from
 * ORG_CODE_PREFIXES) and, on every call after, bumps `next_value` under a row lock, which
 * serializes concurrent allocations for the same (org, kind). The stored prefix is left
 * alone on the update path, so an org that has renamed its scheme keeps the codes already
 * printed on its walls.
 *
 * Takes the transaction rather than the pool on purpose: the code is allocated in the SAME
 * transaction that inserts the row it names, so a rollback releases it and the series never
 * gains a hole for a facility that was never created. Mirrors
 * `allocateInternalPartNumber` in the inventory repository.
 */
export const allocateOrgCode = async (
  tx: DbClient,
  orgId: string,
  kind: OrgCodeSequenceKind,
): Promise<string> => {
  const [row] = await tx.orm
    .insert(orgCodeSequences)
    .values({ orgId, kind, nextValue: 1, prefix: ORG_CODE_PREFIXES[kind] })
    .onConflictDoUpdate({
      target: [orgCodeSequences.orgId, orgCodeSequences.kind],
      set: {
        nextValue: sql`${orgCodeSequences.nextValue} + 1`,
        updatedAt: new Date(),
      },
    })
    .returning({
      value: orgCodeSequences.nextValue,
      prefix: orgCodeSequences.prefix,
    });

  return `${row.prefix}${String(row.value).padStart(ORG_CODE_PAD_WIDTH, '0')}`;
};

/**
 * The normalized half of a code — what every `*_code_key` column stores and what the
 * per-org uniqueness is actually computed from. Generated codes are already normalized;
 * deriving the key through one function anyway means a future per-org prefix change cannot
 * disagree with the keys already stored.
 */
export const orgCodeKey = (code: string): string => code.trim().toLowerCase();

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { MATERIAL_CODE_FAMILIES } from '../shared/constants/constants.js';
import { formatMaterialCode } from '../features/org-codes/material-code.js';

/**
 * CLI: move every material code still in the old shape to the new one.
 *   npm run db:renumber-material-codes -- --dry-run   # print the plan, write nothing
 *   npm run db:renumber-material-codes                # apply it
 *
 * `CPN-EL-000001` (head, org, one counter per item type) becomes `EL-Res-0000001` (org, family,
 * one counter per org). Each org's old codes are numbered in the order the parts were created,
 * continuing the org's new counter, and the counter is left on the last number handed out so the
 * next part created follows on.
 *
 * Nothing else stores a copy of a material code — receipts, stock and IQC all join for it — so
 * rewriting `materials` is the whole change. Labels already printed carry the old code, which is
 * why every old -> new pair is written to a file next to where the script runs: it is the only
 * record of what a printed label now means, and what a reversal would read.
 *
 * Idempotent: only codes not already in the new shape are touched, all in one transaction.
 */

const NEW_SHAPE = '^[A-Z0-9]{2}-[A-Za-z]+-[0-9]{7}$';

const CANDIDATES_SQL = `
  SELECT m.id, m.org_id, m.material_code, m.item_type,
         m.specs->>'category' AS category,
         o.short_code
  FROM materials m
  JOIN organizations o ON o.id = m.org_id
  WHERE m.material_code !~ '${NEW_SHAPE}'
  ORDER BY m.org_id, m.created_at, m.id
`;

const COUNTERS_SQL = `
  SELECT org_id, next_value FROM org_code_sequences
  WHERE kind = 'material' AND series = '' AND org_id = ANY($1::uuid[])
  FOR UPDATE
`;

const UPDATE_SQL = `
  UPDATE materials m
  SET material_code = v.code, material_code_key = lower(v.code), updated_at = now()
  FROM unnest($1::uuid[], $2::text[]) AS v(id, code)
  WHERE m.id = v.id
`;

// The same upsert the allocator does, but setting the counter rather than bumping it.
const COUNTER_UPSERT_SQL = `
  INSERT INTO org_code_sequences (org_id, kind, series, next_value, prefix, updated_at)
  VALUES ($1, 'material', '', $2, $3, now())
  ON CONFLICT (org_id, kind, series)
  DO UPDATE SET next_value = EXCLUDED.next_value, updated_at = now()
`;

type Candidate = {
  id: string;
  org_id: string;
  material_code: string;
  item_type: 'component' | 'pcb' | 'enclosure';
  category: string | null;
  short_code: string | null;
};

type Renumbered = { orgId: string; id: string; from: string; to: string };

async function main(): Promise<void> {
  const dryRun = process.argv.includes('--dry-run');
  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const candidates = (await client.query<Candidate>(CANDIDATES_SQL)).rows;
    const orgIds = [...new Set(candidates.map((row) => row.org_id))];

    // Every org here has issued a tagged code before, so it has its short code. One without
    // would mean a material created outside the allocator; stop rather than invent letters.
    const noShortCode = candidates.filter((row) => !row.short_code);
    if (noShortCode.length > 0) {
      throw new Error(
        `orgs without a short code: ${[...new Set(noShortCode.map((r) => r.org_id))].join(', ')}`,
      );
    }

    const counters = new Map(
      (
        await client.query<{ org_id: string; next_value: string }>(COUNTERS_SQL, [orgIds])
      ).rows.map((row) => [row.org_id, Number(row.next_value)]),
    );

    const renumbered: Renumbered[] = [];
    for (const row of candidates) {
      const next = (counters.get(row.org_id) ?? 0) + 1;
      counters.set(row.org_id, next);
      const family =
        row.item_type === 'component'
          ? (row.category ?? 'Oth')
          : MATERIAL_CODE_FAMILIES[row.item_type];
      renumbered.push({
        orgId: row.org_id,
        id: row.id,
        from: row.material_code,
        to: formatMaterialCode(row.short_code!, family, next),
      });
    }

    if (dryRun) {
      await client.query('ROLLBACK');
      logger.info(
        { count: renumbered.length, sample: renumbered.slice(0, 10) },
        'dry run: material codes that would be renumbered',
      );
      return;
    }

    if (renumbered.length > 0) {
      await client.query(UPDATE_SQL, [
        renumbered.map((r) => r.id),
        renumbered.map((r) => r.to),
      ]);
      for (const orgId of orgIds) {
        const shortCode = candidates.find((row) => row.org_id === orgId)!.short_code!;
        await client.query(COUNTER_UPSERT_SQL, [
          orgId,
          counters.get(orgId),
          `${shortCode}-`,
        ]);
      }
    }

    await client.query('COMMIT');

    const file = resolve(
      `renumbered-material-codes-${new Date().toISOString().slice(0, 19).replace(/:/g, '')}.json`,
    );
    writeFileSync(file, JSON.stringify(renumbered, null, 2));
    logger.info(
      { count: renumbered.length, orgs: orgIds.length, mappingFile: file },
      'material codes renumbered',
    );
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'material code renumbering failed');
  process.exit(1);
});

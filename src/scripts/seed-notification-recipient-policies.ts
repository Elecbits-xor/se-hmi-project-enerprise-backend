import { readFileSync } from 'node:fs';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { catalogue } from '../features/notifications/notifications.catalogue.js';
import { z } from '../shared/zod.js';

/**
 * CLI: load each event's fixed addresses from `data/notification-recipient-policies.json` into
 * `notification_recipient_policies.fixed_emails`.
 *   npm run db:seed-notification-recipient-policies
 *
 * Fixed addresses are the one part of a recipient policy the platform API never writes — people
 * outside any org (e.g. the team a new-project alert goes to) — so they live in this file, not in
 * code. The recipient strategies stay the platform's: a new row is inserted with null strategies
 * (the code defaults), and an existing row only has `fixed_emails` replaced, so whatever the
 * platform chose through the API survives every reseed.
 *
 * Idempotent and safe on every deploy. Rows the file doesn't name are left alone. The file is
 * checked before anything is written: an event type the code doesn't have, or an invalid
 * address, refuses the whole load.
 *
 * Raw `pg` on purpose, matching the other seeds: a data load must not depend on the ORM it may
 * outlive.
 */

const SEED_FILE = new URL(
  '../../data/notification-recipient-policies.json',
  import.meta.url,
);

const seedSchema = z.array(
  z
    .object({
      event_type: z.string(),
      fixed_emails: z.array(z.string().trim().toLowerCase().email()),
    })
    .strict(),
);

// An empty list is stored as NULL, so a row the platform resets to its defaults can be deleted.
// Updates only `fixed_emails`: `updated_at` / `updated_by` record the platform's own changes.
const UPSERT_FIXED_EMAILS_SQL = `
  INSERT INTO notification_recipient_policies (event_type, fixed_emails)
  SELECT e.event_type,
         NULLIF(ARRAY(SELECT jsonb_array_elements_text(e.fixed_emails)), '{}')
  FROM jsonb_to_recordset($1::jsonb) AS e(event_type text, fixed_emails jsonb)
  ON CONFLICT (event_type) DO UPDATE SET fixed_emails = EXCLUDED.fixed_emails
`;

const loadSeed = () => {
  const parsed = seedSchema.safeParse(JSON.parse(readFileSync(SEED_FILE, 'utf8')));
  if (!parsed.success) {
    throw new Error(
      `notification-recipient-policies.json is invalid: ${parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
    );
  }
  const rows = parsed.data.map((r) => ({
    event_type: r.event_type,
    fixed_emails: [...new Set(r.fixed_emails)],
  }));

  const unknown = rows.map((r) => r.event_type).filter((t) => !(t in catalogue));
  const repeated = rows
    .map((r) => r.event_type)
    .filter((t, i, all) => all.indexOf(t) !== i);
  if (unknown.length > 0 || repeated.length > 0) {
    throw new Error(
      `notification-recipient-policies.json names event types it can't ` +
        `(not in code: ${unknown.join(', ') || 'none'}; repeated: ${repeated.join(', ') || 'none'})`,
    );
  }
  return rows;
};

const seed = async (): Promise<void> => {
  const rows = loadSeed();

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });
  try {
    // One statement, so the load is all or nothing.
    const result = await pool.query(UPSERT_FIXED_EMAILS_SQL, [JSON.stringify(rows)]);
    logger.info(
      { applied: result.rowCount ?? 0, eventTypes: rows.map((r) => r.event_type) },
      'Notification recipient policies seeded',
    );
  } finally {
    await pool.end();
  }
};

seed().catch((err: unknown) => {
  logger.fatal({ err }, 'Notification recipient policy seed failed');
  process.exit(1);
});

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { catalogue } from '../features/notifications/notifications.catalogue.js';
import { rules } from '../features/notifications/rules/index.js';
import type { NotificationEventType } from '../features/notifications/notifications.types.js';

/**
 * CLI: load the notification catalogue from `data/notification-events.json` into
 * `notification_event_types`.
 *   npm run db:seed-notification-events               # load the file
 *   npm run db:seed-notification-events -- --export   # rewrite the file from code, touch no DB
 *
 * The catalogue is source, not data: `notifications.catalogue.ts` states each event's category,
 * endpoints and who acts and hears, and the event's rule states its display flags. `--export`
 * flattens both into one row per event type and writes them to the file; a plain run loads the
 * file, the same way `seed-permissions` loads `data/permission-seed.json`. Re-export whenever an
 * event is added, removed or reworded.
 *
 * The file must name exactly the event types the code has. A load deletes the rows — and the
 * platform settings rows — of every event type missing from it, so a stale file would quietly
 * wipe the settings of events that still fire. A mismatch is refused, and the fix is `--export`.
 *
 * Idempotent and safe to run on every deploy: every row upserts by its event type, rows the file
 * no longer has are deleted, and so are the platform settings rows naming those event types — a
 * setting for an event that can no longer happen would only mislead whoever reads it.
 * Category-level platform rows ('*') and org switches are never touched.
 *
 * Raw `pg` on purpose, matching the other seeds: a data load must not depend on the ORM it may
 * outlive, and set-based `unnest` upserts are clearer as SQL than as a builder.
 */

const SEED_FILE = new URL('../../data/notification-events.json', import.meta.url);

type EventTypeRow = {
  event_type: string;
  category: string;
  label: string;
  description: string;
  mandatory: boolean;
  actor_portal: string;
  recipient_portals: string[];
  notification_type: string;
  has_hyperlink: boolean;
  target_kind: string | null;
  emitted_by: unknown;
};

const UPSERT_EVENT_TYPES_SQL = `
  INSERT INTO notification_event_types (
    event_type, category, label, description, mandatory, actor_portal,
    recipient_portals, notification_type, has_hyperlink, target_kind,
    emitted_by, synced_at
  )
  SELECT
    e.event_type, e.category, e.label, e.description, e.mandatory, e.actor_portal,
    ARRAY(SELECT jsonb_array_elements_text(e.recipient_portals))::portal_type[],
    e.notification_type, e.has_hyperlink, e.target_kind,
    e.emitted_by, now()
  FROM jsonb_to_recordset($1::jsonb) AS e(
    event_type text, category text, label text, description text, mandatory boolean,
    actor_portal portal_type, recipient_portals jsonb,
    notification_type notification_type, has_hyperlink boolean,
    target_kind text, emitted_by jsonb
  )
  ON CONFLICT (event_type) DO UPDATE SET
    category           = EXCLUDED.category,
    label              = EXCLUDED.label,
    description        = EXCLUDED.description,
    mandatory          = EXCLUDED.mandatory,
    actor_portal       = EXCLUDED.actor_portal,
    recipient_portals  = EXCLUDED.recipient_portals,
    notification_type  = EXCLUDED.notification_type,
    has_hyperlink      = EXCLUDED.has_hyperlink,
    target_kind        = EXCLUDED.target_kind,
    emitted_by         = EXCLUDED.emitted_by,
    synced_at          = EXCLUDED.synced_at
`;

const DELETE_STALE_EVENT_TYPES_SQL = `
  DELETE FROM notification_event_types WHERE event_type <> ALL($1::text[])
`;

// '*' rows switch a whole category, which survives any one event leaving it.
const DELETE_STALE_PLATFORM_SETTINGS_SQL = `
  DELETE FROM platform_notification_settings
  WHERE event_type <> '*' AND event_type <> ALL($1::text[])
`;

/** One row per event type, from code: the catalogue entry plus its rule's display flags. */
const rowsFromCode = (): EventTypeRow[] =>
  (Object.keys(catalogue) as NotificationEventType[]).map((eventType) => {
    const entry = catalogue[eventType];
    const rule = rules[eventType];
    return {
      event_type: eventType,
      category: entry.category,
      label: entry.label,
      description: entry.description,
      mandatory: entry.mandatory,
      actor_portal: entry.actorPortal,
      recipient_portals: [...entry.recipientPortals],
      notification_type: rule.notificationType ?? 'info',
      has_hyperlink: rule.hasHyperlink === true,
      target_kind: entry.targetKind,
      emitted_by: entry.emittedBy,
    };
  });

const exportFile = (): void => {
  const rows = rowsFromCode();
  writeFileSync(SEED_FILE, `${JSON.stringify(rows, null, 2)}\n`);
  logger.info(
    { file: fileURLToPath(SEED_FILE), eventTypes: rows.length },
    'Notification catalogue exported',
  );
};

/**
 * Reads the file and checks it is an array of rows naming exactly the event types the code
 * has. Column-level coherence (an unknown portal or notification type) is left to the casts in
 * the upsert: any bad row aborts the transaction, so a broken file loads nothing.
 */
const loadSeed = (): EventTypeRow[] => {
  const parsed: unknown = JSON.parse(readFileSync(SEED_FILE, 'utf8'));
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      (row: unknown) =>
        typeof row === 'object' &&
        row !== null &&
        typeof (row as Record<string, unknown>).event_type === 'string',
    )
  ) {
    throw new Error(
      'notification-events.json is not an array of rows with an event_type',
    );
  }
  const rows = parsed as EventTypeRow[];

  const inFile = new Set(rows.map((r) => r.event_type));
  const inCode = new Set(Object.keys(catalogue));
  const missing = [...inCode].filter((t) => !inFile.has(t));
  const unknown = [...inFile].filter((t) => !inCode.has(t));
  if (missing.length > 0 || unknown.length > 0) {
    throw new Error(
      `notification-events.json does not match the code catalogue ` +
        `(missing: ${missing.join(', ') || 'none'}; not in code: ${unknown.join(', ') || 'none'}). ` +
        `Regenerate it: npm run db:seed-notification-events -- --export`,
    );
  }
  return rows;
};

const seed = async (): Promise<void> => {
  const eventRows = loadSeed();
  const eventTypes = eventRows.map((r) => r.event_type);

  const pool = new pg.Pool({
    connectionString: env.databaseUrl,
    ssl: env.ssl,
    max: 2,
    connectionTimeoutMillis: 10_000,
  });

  const client = await pool.connect();
  try {
    // One transaction, so a reader never sees the catalogue half-replaced.
    await client.query('BEGIN');
    await client.query(UPSERT_EVENT_TYPES_SQL, [JSON.stringify(eventRows)]);
    const removed = {
      eventTypes:
        (await client.query(DELETE_STALE_EVENT_TYPES_SQL, [eventTypes])).rowCount ?? 0,
      platformSettings:
        (await client.query(DELETE_STALE_PLATFORM_SETTINGS_SQL, [eventTypes])).rowCount ??
        0,
    };
    await client.query('COMMIT');

    logger.info({ applied: eventRows.length, removed }, 'Notification catalogue seeded');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
};

const main = async (): Promise<void> => {
  if (process.argv.includes('--export')) exportFile();
  else await seed();
};

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Notification catalogue seed failed');
  process.exit(1);
});

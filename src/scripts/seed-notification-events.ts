import pg from 'pg';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { catalogue } from '../features/notifications/notifications.catalogue.js';
import { rules } from '../features/notifications/rules/index.js';
import type { NotificationEventType } from '../features/notifications/notifications.types.js';

/**
 * CLI: mirror the notification catalogue into `notification_event_types`.
 *   npm run db:seed-notification-events
 *
 * The catalogue is source, not data: `notifications.catalogue.ts` states each event's category,
 * scope and endpoints, and the event's rule states its display flags — this script writes both
 * into one row per event type, so the table can be read and joined without the code.
 *
 * Idempotent and safe to run on every deploy, like `db:seed-permissions`: every row upserts by
 * its event type, rows code no longer has are deleted, and so are the settings rows naming those
 * event types — a setting for an event that can no longer happen would only mislead whoever
 * reads it. Settings at the category or "every event" level ('*') are never touched.
 *
 * Raw `pg` on purpose, matching the other seeds: a data load must not depend on the ORM it may
 * outlive, and set-based `unnest` upserts are clearer as SQL than as a builder.
 */

const UPSERT_EVENT_TYPES_SQL = `
  INSERT INTO notification_event_types (
    event_type, category, label, description, scope_kind, scopes, mandatory, actor_portal,
    recipient_portals, default_send_email, notification_type, has_hyperlink, target_kind,
    emitted_by, synced_at
  )
  SELECT
    e.event_type, e.category, e.label, e.description, e.scope_kind,
    ARRAY(SELECT jsonb_array_elements_text(e.scopes)),
    e.mandatory, e.actor_portal,
    ARRAY(SELECT jsonb_array_elements_text(e.recipient_portals))::portal_type[],
    e.default_send_email, e.notification_type, e.has_hyperlink, e.target_kind,
    e.emitted_by, now()
  FROM jsonb_to_recordset($1::jsonb) AS e(
    event_type text, category text, label text, description text, scope_kind text,
    scopes jsonb, mandatory boolean, actor_portal portal_type, recipient_portals jsonb,
    default_send_email boolean, notification_type notification_type, has_hyperlink boolean,
    target_kind text, emitted_by jsonb
  )
  ON CONFLICT (event_type) DO UPDATE SET
    category           = EXCLUDED.category,
    label              = EXCLUDED.label,
    description        = EXCLUDED.description,
    scope_kind         = EXCLUDED.scope_kind,
    scopes             = EXCLUDED.scopes,
    mandatory          = EXCLUDED.mandatory,
    actor_portal       = EXCLUDED.actor_portal,
    recipient_portals  = EXCLUDED.recipient_portals,
    default_send_email = EXCLUDED.default_send_email,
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

const DELETE_STALE_ORG_SETTINGS_SQL = `
  DELETE FROM org_notification_settings
  WHERE event_type <> '*' AND event_type <> ALL($1::text[])
`;

/** One row per event type: the catalogue entry plus its rule's display flags. */
const rows = () =>
  (Object.keys(catalogue) as NotificationEventType[]).map((eventType) => {
    const entry = catalogue[eventType];
    const rule = rules[eventType];
    return {
      event_type: eventType,
      category: entry.category,
      label: entry.label,
      description: entry.description,
      scope_kind: entry.scopeKind,
      scopes: entry.scopes,
      mandatory: entry.mandatory,
      actor_portal: entry.actorPortal,
      recipient_portals: entry.recipientPortals,
      default_send_email: rule.sendEmail === true,
      notification_type: rule.notificationType ?? 'info',
      has_hyperlink: rule.hasHyperlink === true,
      target_kind: entry.targetKind,
      emitted_by: entry.emittedBy,
    };
  });

async function main(): Promise<void> {
  const eventRows = rows();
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
      orgSettings:
        (await client.query(DELETE_STALE_ORG_SETTINGS_SQL, [eventTypes])).rowCount ?? 0,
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
}

main().catch((err: unknown) => {
  logger.fatal({ err }, 'Notification catalogue seed failed');
  process.exit(1);
});

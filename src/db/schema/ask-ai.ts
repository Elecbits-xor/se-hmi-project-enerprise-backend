import {
  boolean,
  foreignKey,
  index,
  pgTable,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * project_ask_ai_events — who switched Xoro, the AI assistant, on or off for a project, and when.
 *
 * The audit trail of `projects.ask_ai_enabled`. There is no `audit_log` table in this repo
 * (dropped in migration 0002); the house pattern is a per-domain events table written in the same
 * transaction as the change, as `boxbuild_client_quote_events` and `iqc_audit_logs` are. One row
 * per change: setting the switch to the value it already holds writes nothing.
 *
 * Elecbits switches projects it does not own (a customer's project shared with it), so the two
 * orgs are kept apart: `org_id` is the project's owner, which keeps the history its tenant's, and
 * `actor_org_id` is the org that pressed the switch, which survives the member's removal.
 */
export const projectAskAiEvents = pgTable(
  'project_ask_ai_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    // The project's OWNER org, denormalized for tenant scope; the composite FK keeps it honest.
    orgId: uuid('org_id').notNull(),
    actorOrgId: uuid('actor_org_id').references(() => organizations.id, {
      onDelete: 'set null',
    }),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    // The value the switch was set to.
    enabled: boolean('enabled').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite, so an event cannot claim an owner the project does not have. Cascades: a deleted
    // project takes its history with it, as the other project event tables do.
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'project_ask_ai_events_project_fk',
    }).onDelete('cascade'),
    // One project's history, oldest first.
    index('idx_project_ask_ai_events_project').on(t.projectId, t.createdAt),
  ],
);

export type NewProjectAskAiEvent = typeof projectAskAiEvents.$inferInsert;

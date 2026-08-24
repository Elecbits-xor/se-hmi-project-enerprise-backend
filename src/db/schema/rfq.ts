import { foreignKey, index, pgTable, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { rfqRecipientStatus } from './enums.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';
import { DEFAULT_RFQ_RECIPIENT_STATUS } from '../../shared/constants/constants.js';

/**
 * rfq_recipients — which VENDOR orgs a customer has shared a project's RFQ with.
 *
 * This is the cross-org access seam: a vendor may view a project and submit an offer only
 * when a row here grants it (checked together with a live `org_relationships` link). Anchored
 * on the shared `projects` supertype, so one table serves every service type (fab, assembly,
 * component-sourcing) rather than one per feature.
 *
 * `org_id` is the CUSTOMER org (the project's owner, the sender); `vendor_org_id` is the
 * recipient. The direction is captured by which column an org sits in — exactly like
 * `org_relationships` — so an org that has both a customer and a vendor face needs no extra
 * flag here. The composite FK to `projects(id, org_id)` makes `org_id` unfalsifiable and
 * pins the row to a project the customer actually owns.
 */
export const rfqRecipients = pgTable(
  'rfq_recipients',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    projectId: uuid('project_id').notNull(), // the RFQ subject (shared projects.id)
    orgId: uuid('org_id').notNull(), // the CUSTOMER org (sender), denormalized for tenant scope

    // The invited vendor org, and the member who shared it.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    invitedByMembershipId: uuid('invited_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),

    // pending — shared, awaiting their quote; submitted — they've quoted. The row's existence
    // grants access; the status only tracks quote progress.
    status: rfqRecipientStatus('status').notNull().default(DEFAULT_RFQ_RECIPIENT_STATUS),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Tenant unfalsifiable + can only attach to a project the sender owns (same composite-FK
    // trick as the quote tables).
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'rfq_recipients_project_fk',
    }).onDelete('cascade'),
    // One share per vendor per project — a re-send is an upsert, not a duplicate.
    unique('uq_rfq_recipients_project_vendor').on(t.projectId, t.vendorOrgId),
    // The vendor's RFQ inbox: "projects shared with me".
    index('idx_rfq_recipients_vendor').on(t.vendorOrgId),
    index('idx_rfq_recipients_project').on(t.projectId),
  ],
);

export type RfqRecipientRow = typeof rfqRecipients.$inferSelect;

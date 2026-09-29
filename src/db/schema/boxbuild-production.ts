import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';

/**
 * Box build production — what happens on the vendor's shop floor once the order is paid.
 *
 * Its own file for the reason boxbuild-quotes.ts is: these are child tables of
 * `boxbuild_projects` with a lifecycle of their own, and nothing in them describes a
 * requirement or a price.
 *
 * Every table carries `org_id` — the CUSTOMER's org, denormalised from the project — and
 * the composite FK against `uq_boxbuild_projects_id_org` that makes the copy unfalsifiable.
 * The customer's dashboard read is then scoped by org on every table without a join, and
 * the vendor reaches the same rows only through the project it has been shown to own.
 *
 * Station counters are NOT stored. They are worked out from the unit and run rows on every
 * read, so there is no second copy to drift; only the five batch stages, which have no units
 * to count, store a status of their own (`boxbuild_production_stages`).
 */

/**
 * boxbuild_production — the one production header per project.
 *
 * Holds the facts the customer never gives us and the vendor sets on its Production tab
 * (priority, delivery date, project manager, hold), plus when production began and ended.
 * Created lazily by the first vendor write, so a project with no row has simply not started.
 */
export const boxbuildProduction = pgTable(
  'boxbuild_production',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(),
    // The committed vendor that runs production. Recorded so the header survives the vendor
    // being read without re-deriving the PO/PI; the write gate still checks the agreement.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    // BOX_BUILD_PRIORITIES. Null until the vendor sets one, so the header can hide the pill.
    priority: text('priority'),
    // A calendar date, not an instant: a delivery promise is a day, in nobody's time zone.
    targetDeliveryDate: date('target_delivery_date', { mode: 'string' }),
    // Both or neither — the service writes them together from one `{ name, role }` object.
    projectManagerName: text('project_manager_name'),
    projectManagerRole: text('project_manager_role'),
    isOnHold: boolean('is_on_hold').notNull().default(false),
    holdReason: text('hold_reason'),
    // The derived dashboard phase at the moment of the hold, so the header can say what was
    // paused. Stored because the phase a hold interrupted can no longer be derived once
    // the hold itself is the first rule that matches.
    heldFromPhase: text('held_from_phase'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_production_project_fk',
    }).onDelete('cascade'),
    // One header per project: the get-or-create upsert names this as its conflict target.
    unique('uq_boxbuild_production_project').on(t.projectId),
    index('idx_boxbuild_production_org').on(t.orgId),
  ],
);

/**
 * boxbuild_production_stages — the status of one BATCH stage (component procurement through
 * enclosure). Unit stages never get a row: their status is derived from the units.
 *
 * A row appears when the stage is first started, so an absent row reads as NOT_STARTED.
 */
export const boxbuildProductionStages = pgTable(
  'boxbuild_production_stages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(),
    // One of BOX_BUILD_BATCH_STAGES.
    stage: text('stage').notNull(),
    // BOX_BUILD_STATION_STATUSES.
    status: text('status').notNull().default('NOT_STARTED'),
    startedAt: timestamp('started_at', { withTimezone: true }),
    completedAt: timestamp('completed_at', { withTimezone: true }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_production_stages_project_fk',
    }).onDelete('cascade'),
    unique('uq_boxbuild_production_stages_project_stage').on(t.projectId, t.stage),
    index('idx_boxbuild_production_stages_org').on(t.orgId),
  ],
);

/**
 * boxbuild_units — one serialised unit of the finished product.
 *
 * Registered at product assembly and moved on by runs: `current_stage` is where the unit
 * is now, `status` whether it can be worked there. The unit's history is its runs; this row
 * only holds where the history has left it.
 */
export const boxbuildUnits = pgTable(
  'boxbuild_units',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(),
    serialNumber: text('serial_number').notNull(),
    // One of BOX_BUILD_UNIT_STAGES.
    currentStage: text('current_stage').notNull().default('productAssembly'),
    // BOX_BUILD_UNIT_STATUSES.
    status: text('status').notNull().default('IN_PROGRESS'),
    // When the unit was registered — the contract's `builtAt`.
    builtAt: timestamp('built_at', { withTimezone: true }).notNull().defaultNow(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_units_project_fk',
    }).onDelete('cascade'),
    // A serial names one unit within its batch. Unique per project, not globally: two
    // customers' batches may both start at `UNIT-0001`.
    unique('uq_boxbuild_units_project_serial').on(t.projectId, t.serialNumber),
    index('idx_boxbuild_units_org').on(t.orgId),
  ],
);

/**
 * boxbuild_unit_runs — one inspection of one unit at one stage, PASS or FAIL.
 *
 * Append-only: a retest after rework is a new run, never an edit of the failed one, so the
 * serial report shows the whole story in order.
 */
export const boxbuildUnitRuns = pgTable(
  'boxbuild_unit_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => boxbuildUnits.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(),
    // The unit stage the run was recorded at.
    stage: text('stage').notNull(),
    // BOX_BUILD_VERDICTS.
    verdict: text('verdict').notNull(),
    // `[{ name, value, limit, verdict }]`. Jsonb because the measurement set is whatever the
    // test plan says for this product; nothing queries a single reading.
    measurements: jsonb('measurements')
      .notNull()
      .default(sql`'[]'::jsonb`),
    note: text('note'),
    recordedByMembershipId: uuid('recorded_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_unit_runs_project_fk',
    }).onDelete('cascade'),
    index('idx_boxbuild_unit_runs_unit').on(t.unitId),
    index('idx_boxbuild_unit_runs_project').on(t.projectId),
  ],
);

/**
 * boxbuild_rework_tickets — one defect found by a FAIL run, and what was done about it.
 *
 * Opened in the same transaction as the failing run, so a unit is never IN_REWORK without a
 * ticket saying why. Closing it (RESOLVED or SCRAPPED) moves the unit in the same
 * transaction too.
 */
export const boxbuildReworkTickets = pgTable(
  'boxbuild_rework_tickets',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    unitId: uuid('unit_id')
      .notNull()
      .references(() => boxbuildUnits.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(),
    // The unit stage the failing run was at.
    station: text('station').notNull(),
    // BOX_BUILD_REWORK_STAGES: whether the defect was caught before or after packing.
    stage: text('stage').notNull(),
    defectCategory: text('defect_category').notNull(),
    // BOX_BUILD_REWORK_SEVERITIES.
    severity: text('severity').notNull(),
    // BOX_BUILD_REWORK_STATUSES.
    status: text('status').notNull().default('PENDING'),
    issueDescription: text('issue_description').notNull(),
    rootCause: text('root_cause'),
    reworkAction: text('rework_action'),
    // Free text: the technician is a person on the vendor's floor, not necessarily a member.
    technician: text('technician'),
    loggedAt: timestamp('logged_at', { withTimezone: true }).notNull().defaultNow(),
    resolvedAt: timestamp('resolved_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_rework_tickets_project_fk',
    }).onDelete('cascade'),
    index('idx_boxbuild_rework_tickets_project').on(t.projectId),
    index('idx_boxbuild_rework_tickets_unit').on(t.unitId),
  ],
);

/**
 * boxbuild_production_media — a photo, video or document the vendor attached to a stage,
 * optionally to one rework ticket.
 *
 * The bytes are a `documents` row the vendor uploaded through its own uploads route; this
 * row is what puts it on the project. The customer reads it through this table and gets a
 * presigned URL, so no `document_shares` row is needed.
 */
export const boxbuildProductionMedia = pgTable(
  'boxbuild_production_media',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(),
    // Any SectionName: batch stages carry media too.
    stage: text('stage').notNull(),
    // Set null rather than cascade: a photo of the defect is still a photo of the stage.
    reworkTicketId: uuid('rework_ticket_id').references(() => boxbuildReworkTickets.id, {
      onDelete: 'set null',
    }),
    documentId: uuid('document_id')
      .notNull()
      .references(() => documents.id, { onDelete: 'cascade' }),
    // BOX_BUILD_MEDIA_KINDS.
    kind: text('kind').notNull(),
    caption: text('caption').notNull().default(''),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    uploadedByMembershipId: uuid('uploaded_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
  },
  (t) => [
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [boxbuildProjects.id, boxbuildProjects.orgId],
      name: 'boxbuild_production_media_project_fk',
    }).onDelete('cascade'),
    index('idx_boxbuild_production_media_project').on(t.projectId),
    index('idx_boxbuild_production_media_ticket').on(t.reworkTicketId),
  ],
);

export type BoxBuildProductionRow = typeof boxbuildProduction.$inferSelect;
export type BoxBuildProductionStageRow = typeof boxbuildProductionStages.$inferSelect;
export type BoxBuildUnitRow = typeof boxbuildUnits.$inferSelect;
export type BoxBuildUnitRunRow = typeof boxbuildUnitRuns.$inferSelect;
export type BoxBuildReworkTicketRow = typeof boxbuildReworkTickets.$inferSelect;
export type BoxBuildProductionMediaRow = typeof boxbuildProductionMedia.$inferSelect;

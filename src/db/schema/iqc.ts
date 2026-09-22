import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { materialKind } from './enums.js';
import { grnLines } from './grn.js';
import { memberships, organizations } from './identity.js';

/**
 * iqc_settings — tenant-level quality control policies and release gates.
 *
 * Scoped 1:1 per organization. Streamlined to `mgrApproval`: when enabled (the default),
 * an inspected lot requires explicit QC Manager electronic sign-off before inventory release.
 */
export const iqcSettings = pgTable('iqc_settings', {
  orgId: uuid('org_id')
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  mgrApproval: boolean('mgr_approval').notNull().default(true),
  updatedByMembershipId: uuid('updated_by_membership_id').references(
    () => memberships.id,
    { onDelete: 'set null' },
  ),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * iqc_aql_plans — statistical sampling plans based on ISO 2859-1 / ANSI ASQ Z1.4.
 *
 * To avoid multi-table joins and child table synchronization bugs, lot size brackets are
 * stored directly as a `jsonb` array on the plan row:
 * `[{ min, max, code, sample, cAc, cRe, mAc, mRe, nAc, nRe }]`.
 * An AQL plan typically has 6 to 8 static lot size brackets.
 */
export const iqcAqlPlans = pgTable(
  'iqc_aql_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    standard: text('standard'),
    inspectionLevel: text('inspection_level').notNull().default('II'),
    version: integer('version').notNull().default(1),
    brackets: jsonb('brackets').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    effectiveFrom: text('effective_from').notNull(),
    effectiveTo: text('effective_to'),
    notes: text('notes'),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_iqc_aql_plans_org_code').on(t.orgId, t.code),
    unique('uq_iqc_aql_plans_id_org').on(t.id, t.orgId),
    index('idx_iqc_aql_plans_org').on(t.orgId),
  ],
);

/**
 * iqc_checklists — parameter inspection checklists with immutable versioning.
 *
 * Each row represents a published checklist version (e.g. `CL-COMP v3`, `CL-PCB v2`).
 * Parameters are stored as a `jsonb` array of criteria:
 * `[{ id, name, parameterType, severityClass, isMandatory, evidencePhotoRequired, ... }]`.
 * This preserves frozen inspection history without splitting into two tables.
 */
export const iqcChecklists = pgTable(
  'iqc_checklists',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    name: text('name').notNull(),
    materialKind: materialKind('material_kind').notNull(),
    inspectionMethod: text('inspection_method').notNull().default('sample_based'),
    aqlPlanId: uuid('aql_plan_id').references(() => iqcAqlPlans.id, {
      onDelete: 'set null',
    }),
    version: integer('version').notNull().default(1),
    versionCode: text('version_code').notNull(),
    items: jsonb('items').notNull(),
    itemCount: integer('item_count').notNull().default(0),
    isActive: boolean('is_active').notNull().default(true),
    publishedByMembershipId: uuid('published_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_iqc_checklists_org_version_code').on(t.orgId, t.versionCode),
    unique('uq_iqc_checklists_id_org').on(t.id, t.orgId),
    index('idx_iqc_checklists_org_mat').on(t.orgId, t.materialKind),
    index('idx_iqc_checklists_aql_plan').on(t.aqlPlanId),
    index('idx_iqc_checklists_lookup').on(t.orgId, t.materialKind, t.isActive, t.version),
  ],
);

/**
 * iqc_failure_reasons — standardized defect taxonomy.
 *
 * Pre-defined defect catalog (e.g. `FR-C-01` Part marking mismatch, `FR-P-04` Continuity failure).
 * Enforces standardized categorization and evidence collection on non-conforming items.
 */
export const iqcFailureReasons = pgTable(
  'iqc_failure_reasons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    code: text('code').notNull(),
    reason: text('reason').notNull(),
    materialKind: materialKind('material_kind'),
    severityClass: text('severity_class').notNull(),
    description: text('description'),
    photoRequired: boolean('photo_required').notNull().default(true),
    measurementRequired: boolean('measurement_required').notNull().default(false),
    affectedUnitRequired: boolean('affected_unit_required').notNull().default(true),
    isActive: boolean('is_active').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_iqc_failure_reasons_org_code').on(t.orgId, t.code),
    index('idx_iqc_failure_reasons_org_mat').on(t.orgId, t.materialKind),
  ],
);

/**
 * iqc_audit_logs — append-only ledger of all quality configuration events.
 *
 * Modeled directly after `inventory_item_events`:
 * - `eventType`: action discriminator (e.g. `setting_updated`, `aql_plan_created`, etc.)
 * - `entityType`: target master entity (e.g. `setting`, `checklist`, `aql_plan`, `failure_reason`)
 * - `details`: jsonb payload carrying before/after diffs or metadata
 * - `note`: human-readable explanation
 * - `createdByMembershipId`: author stamp (null for system events)
 */
export const iqcAuditLogs = pgTable(
  'iqc_audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    details: jsonb('details'),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_iqc_audit_logs_org_created').on(t.orgId, t.createdAt),
    index('idx_iqc_audit_logs_entity').on(t.orgId, t.entityType, t.entityId),
  ],
);

export const iqcNumberSequences = pgTable(
  'iqc_number_sequences',
  {
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    entityType: text('entity_type').notNull(),
    nextValue: bigint('next_value', { mode: 'number' }).notNull().default(0),
    prefix: text('prefix').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.orgId, t.entityType], name: 'pk_iqc_number_sequences' }),
    index('idx_iqc_number_sequences_org').on(t.orgId),
  ],
);

export const iqcTasks = pgTable(
  'iqc_tasks',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    orgId: uuid('org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    taskNumber: text('task_number').notNull(),
    grnLineId: uuid('grn_line_id')
      .notNull()
      .references(() => grnLines.id, { onDelete: 'cascade' }),
    checklistId: uuid('checklist_id')
      .notNull()
      .references(() => iqcChecklists.id, { onDelete: 'restrict' }),
    aqlPlanId: uuid('aql_plan_id').references(() => iqcAqlPlans.id, {
      onDelete: 'set null',
    }),
    inspectionMethod: text('inspection_method').notNull().default('sample_based'),
    sampleSize: integer('sample_size'),
    requiredInspQty: integer('required_insp_qty').notNull(),
    inspectedQty: integer('inspected_qty').notNull().default(0),
    passedQty: integer('passed_qty').notNull().default(0),
    failedQty: integer('failed_qty').notNull().default(0),
    status: text('status').notNull().default('awaiting_iqc'),
    qualityHold: boolean('quality_hold').notNull().default(true),
    assignedInspectorMembershipId: uuid('assigned_inspector_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    dueDate: timestamp('due_date', { withTimezone: true }),
    inspectedByMembershipId: uuid('inspected_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    inspectedAt: timestamp('inspected_at', { withTimezone: true }),
    managerApprovedByMembershipId: uuid('manager_approved_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    managerApprovedAt: timestamp('manager_approved_at', { withTimezone: true }),
    managerNotes: text('manager_notes'),
    reinspectionCount: integer('reinspection_count').notNull().default(0),
    reinspectionDirective: text('reinspection_directive'),
    reinspectionHistory: jsonb('reinspection_history').notNull().default([]),
    parameterResults: jsonb('parameter_results').notNull().default([]),
    defectSummary: jsonb('defect_summary').notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_iqc_tasks_org_task_number').on(t.orgId, t.taskNumber),
    unique('uq_iqc_tasks_org_grn_line').on(t.orgId, t.grnLineId),
    index('idx_iqc_tasks_org_status').on(t.orgId, t.status),
    index('idx_iqc_tasks_org_status_hold').on(t.orgId, t.status, t.qualityHold),
    index('idx_iqc_tasks_org_inspector').on(t.orgId, t.assignedInspectorMembershipId),
    index('idx_iqc_tasks_grn_line').on(t.grnLineId),
    index('idx_iqc_tasks_org_created').on(t.orgId, t.createdAt),
  ],
);

export type IqcSettingsRow = typeof iqcSettings.$inferSelect;
export type IqcAqlPlanRow = typeof iqcAqlPlans.$inferSelect;
export type IqcChecklistRow = typeof iqcChecklists.$inferSelect;
export type IqcFailureReasonRow = typeof iqcFailureReasons.$inferSelect;
export type IqcAuditLogRow = typeof iqcAuditLogs.$inferSelect;
export type IqcNumberSequenceRow = typeof iqcNumberSequences.$inferSelect;
export type IqcTaskRow = typeof iqcTasks.$inferSelect;

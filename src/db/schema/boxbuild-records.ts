import { sql } from 'drizzle-orm';
import {
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
// Type-only, as the client reports': the Zod schemas are the one definition of the documents.
import type {
  TraceStageDef,
  TraceUnitStage,
} from '../../features/boxbuild/boxbuild.traceability.schema.js';
import type { VendorRecordData } from '../../features/boxbuild/boxbuild.vendorRecord.schema.js';
import {
  BOX_BUILD_CLOSURE_MODES,
  BOX_BUILD_RECORD_EVENT_KINDS,
  BOX_BUILD_TRACE_UNIT_STATUSES,
  BOX_BUILD_VENDOR_RECORD_KINDS,
  type BoxBuildClosureMode,
  type BoxBuildRecordEventKind,
  type BoxBuildTraceUnitStatus,
  type BoxBuildVendorRecordKind,
} from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

/**
 * The record of a box build already made: what the vendor keeps for itself (its sourcing and its
 * document index), the per-unit trace of the line, and the project's closure. Built for a project
 * made outside the platform's production flow, and written by the vendor that made it.
 */

/**
 * boxbuild_vendor_records — the vendor's own documents about a build, which the customer never
 * reads: one of each `kind` per (project, vendor org), replaced whole on each save.
 */
export const boxbuildVendorRecords = pgTable(
  'boxbuild_vendor_records',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    // The VENDOR org whose record this is — the tenant every read is scoped by.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<BoxBuildVendorRecordKind>().notNull(),
    title: text('title').notNull(),
    // The kind's document (`SourcingRecordV1`, `DocumentIndexV1`), validated by kind on save.
    data: jsonb('data').$type<VendorRecordData>().notNull(),
    // Counts saves: the optimistic concurrency token the next save presents.
    revision: integer('revision').notNull(),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_boxbuild_vendor_records_project_vendor_kind').on(
      t.projectId,
      t.vendorOrgId,
      t.kind,
    ),
    check(
      'boxbuild_vendor_records_kind_valid',
      sql`${t.kind} IN (${inList(BOX_BUILD_VENDOR_RECORD_KINDS)})`,
    ),
  ],
);

/**
 * boxbuild_trace_profiles — a project's traced build: the vendor that built it and the stations
 * its units were traced through, in line order. One per project: one vendor builds a project, and
 * the first to set up its trace owns it.
 */
export const boxbuildTraceProfiles = pgTable(
  'boxbuild_trace_profiles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    stages: jsonb('stages').$type<TraceStageDef[]>().notNull(),
    updatedByMembershipId: uuid('updated_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('uq_boxbuild_trace_profiles_project').on(t.projectId)],
);

/** boxbuild_trace_cartons — the master cartons of a traced build, and the dispatch each left on. */
export const boxbuildTraceCartons = pgTable(
  'boxbuild_trace_cartons',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    cartonId: text('carton_id').notNull(),
    packedAt: timestamp('packed_at', { withTimezone: true }),
    // As printed on the carton; the units that name it are counted from the units table.
    unitCount: integer('unit_count').notNull(),
    standeePacks: jsonb('standee_packs').$type<string[]>().notNull(),
    dispatchInvoice: text('dispatch_invoice'),
    dispatchedOn: date('dispatched_on', { mode: 'string' }),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [unique('uq_boxbuild_trace_cartons_project_carton').on(t.projectId, t.cartonId)],
);

/**
 * boxbuild_trace_units — one row per unit of a traced build, keyed by IMEI: the serials married
 * to it and its result at each station. `carton_id` is not a foreign key: units and cartons are
 * uploaded in separate batches, in either order.
 */
export const boxbuildTraceUnits = pgTable(
  'boxbuild_trace_units',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    imei: text('imei').notNull(),
    chipId: text('chip_id'),
    pcbId: text('pcb_id'),
    batterySn: text('battery_sn'),
    cableId: text('cable_id'),
    cartonId: text('carton_id'),
    status: text('status').$type<BoxBuildTraceUnitStatus>().notNull(),
    statusNote: text('status_note'),
    stages: jsonb('stages').$type<TraceUnitStage[]>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Also the index the IMEI lookup and the paged list's order use.
    unique('uq_boxbuild_trace_units_project_imei').on(t.projectId, t.imei),
    index('idx_boxbuild_trace_units_project_carton').on(t.projectId, t.cartonId),
    check(
      'boxbuild_trace_units_status_valid',
      sql`${t.status} IN (${inList(BOX_BUILD_TRACE_UNIT_STATUSES)})`,
    ),
  ],
);

/**
 * boxbuild_project_closures — the vendor's statement that a project was built and delivered
 * outside the platform's production flow. While a project has one, its dashboard reads COMPLETED.
 */
export const boxbuildProjectClosures = pgTable(
  'boxbuild_project_closures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    mode: text('mode').$type<BoxBuildClosureMode>().notNull(),
    completedOn: date('completed_on', { mode: 'string' }).notNull(),
    deliveredUnits: integer('delivered_units').notNull(),
    note: text('note'),
    closedByMembershipId: uuid('closed_by_membership_id').references(
      () => memberships.id,
      {
        onDelete: 'set null',
      },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_boxbuild_project_closures_project').on(t.projectId),
    check(
      'boxbuild_project_closures_mode_valid',
      sql`${t.mode} IN (${inList(BOX_BUILD_CLOSURE_MODES)})`,
    ),
  ],
);

/**
 * boxbuild_record_events — the append-only history of the tables above, written in the same
 * transaction as each change. `details` holds what the change touched (a kind, a revision, how
 * many rows), never the documents themselves.
 */
export const boxbuildRecordEvents = pgTable(
  'boxbuild_record_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<BoxBuildRecordEventKind>().notNull(),
    details: jsonb('details').$type<Record<string, string | number | null>>().notNull(),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'boxbuild_record_events_kind_valid',
      sql`${t.kind} IN (${inList(BOX_BUILD_RECORD_EVENT_KINDS)})`,
    ),
    index('idx_boxbuild_record_events_project').on(t.projectId, t.createdAt),
  ],
);

export type BoxBuildVendorRecordRow = typeof boxbuildVendorRecords.$inferSelect;
export type NewBoxBuildVendorRecord = typeof boxbuildVendorRecords.$inferInsert;
export type BoxBuildTraceProfileRow = typeof boxbuildTraceProfiles.$inferSelect;
export type BoxBuildTraceCartonRow = typeof boxbuildTraceCartons.$inferSelect;
export type NewBoxBuildTraceCarton = typeof boxbuildTraceCartons.$inferInsert;
export type BoxBuildTraceUnitRow = typeof boxbuildTraceUnits.$inferSelect;
export type NewBoxBuildTraceUnit = typeof boxbuildTraceUnits.$inferInsert;
export type BoxBuildProjectClosureRow = typeof boxbuildProjectClosures.$inferSelect;
export type NewBoxBuildRecordEvent = typeof boxbuildRecordEvents.$inferInsert;

import { sql } from 'drizzle-orm';
import {
  check,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
// Type-only, as the client quote's: the Zod schemas are the one definition of the documents.
import type { ClientReportData } from '../../features/boxbuild/boxbuild.clientReport.schema.js';
import {
  BOX_BUILD_CLIENT_REPORT_EVENT_KINDS,
  BOX_BUILD_CLIENT_REPORT_KINDS,
  type BoxBuildClientReportEventKind,
  type BoxBuildClientReportKind,
} from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { boxbuildProjects } from './projects.js';

const inList = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(', '));

/**
 * Box build CLIENT REPORTS — the BOM analysis, the VA/VE proposal, the costing, the market
 * benchmark, the project timeline, and for a build already made its as-built BOM and production
 * record, that a vendor shares with the customer: one of each `kind` per (project, vendor org).
 *
 * Unlike the client quote there is one copy, not two: a save stores the document and publishes
 * it at once, so what the vendor last saved is what the customer reads while `published_at` is
 * set. Withdrawing clears `published_at` and keeps the document for the next save.
 */
export const boxbuildClientReports = pgTable(
  'boxbuild_client_reports',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // The customer's box build project. Cascades: the report has no meaning without it.
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    // The VENDOR org whose report this is — the tenant every vendor read is scoped by.
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<BoxBuildClientReportKind>().notNull(),
    title: text('title').notNull(),
    // The kind's document (`BomAnalysisV1`, `VaveV1`, `CostingV1`, `BenchmarkV1`, `TimelineV1`,
    // `BomRecordV1`, `ProductionRecordV1`), validated by kind on save.
    data: jsonb('data').$type<ClientReportData>().notNull(),
    // Counts saves: the optimistic concurrency token the next save presents.
    revision: integer('revision').notNull(),
    publishedAt: timestamp('published_at', { withTimezone: true }),
    // Set null on delete: a departed member must not take the record with them.
    publishedByMembershipId: uuid('published_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One report of each kind per vendor per project. Also the index every read uses.
    unique('uq_boxbuild_client_reports_project_vendor_kind').on(
      t.projectId,
      t.vendorOrgId,
      t.kind,
    ),
    check(
      'boxbuild_client_reports_kind_valid',
      sql`${t.kind} IN (${inList(BOX_BUILD_CLIENT_REPORT_KINDS)})`,
    ),
  ],
);

/**
 * boxbuild_client_report_events — the append-only history of the reports above, written in the
 * same transaction as each publish and withdraw. `report_id` is not a foreign key, as the client
 * quote events' `quote_id` is not: the history is the record, and must not depend on the row.
 */
export const boxbuildClientReportEvents = pgTable(
  'boxbuild_client_report_events',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reportId: uuid('report_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => boxbuildProjects.id, { onDelete: 'cascade' }),
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    reportKind: text('report_kind').$type<BoxBuildClientReportKind>().notNull(),
    kind: text('kind').$type<BoxBuildClientReportEventKind>().notNull(),
    // The report's revision when the event happened (after it, for a publish).
    revision: integer('revision').notNull(),
    actorMembershipId: uuid('actor_membership_id').references(() => memberships.id, {
      onDelete: 'set null',
    }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check(
      'boxbuild_client_report_events_kind_valid',
      sql`${t.kind} IN (${inList(BOX_BUILD_CLIENT_REPORT_EVENT_KINDS)})`,
    ),
    // One report's timeline, oldest first.
    index('idx_boxbuild_client_report_events_report').on(t.reportId, t.createdAt),
    index('idx_boxbuild_client_report_events_project').on(t.projectId, t.vendorOrgId),
  ],
);

export type BoxBuildClientReportRow = typeof boxbuildClientReports.$inferSelect;
export type NewBoxBuildClientReport = typeof boxbuildClientReports.$inferInsert;
export type NewBoxBuildClientReportEvent = typeof boxbuildClientReportEvents.$inferInsert;

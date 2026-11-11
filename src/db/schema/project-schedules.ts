import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { PROJECT_SCHEDULE_MAX_VERSIONS } from '../../shared/constants/constants.js';
import { memberships, organizations } from './identity.js';
import { projects } from './projects.js';

/**
 * One saved state of a schedule: every stage as it stood right after a change. Appended to
 * `project_schedules.versions` on each add, edit and delete, oldest first. `version` counts from 1
 * and keeps counting after old versions are dropped, so a number always means the same state.
 */
export type ProjectScheduleVersion = {
  version: number;
  createdAt: string;
  createdByMembershipId: string | null;
  items: {
    id: string;
    name: string;
    assigneeMembershipIds: string[];
    startDate: string;
    endDate: string;
  }[];
};

/**
 * project_schedules — one vendor's schedule on one project (docs/47).
 *
 * Generic on purpose: nothing here depends on the project's type. The stages themselves live in
 * `project_schedule_items`; this row is what ties them to a project and a vendor, and keeps the
 * schedule's history.
 *
 * Created the first time the vendor adds a stage, and never more than one per (project, vendor).
 */
export const projectSchedules = pgTable(
  'project_schedules',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    /** The project, and the org that owns it (the customer). Both feed the composite FK below, so
     *  a row cannot name a project under an owner it does not have. */
    projectId: uuid('project_id').notNull(),
    orgId: uuid('org_id').notNull(),

    /** The vendor whose schedule this is. A project can have several vendors, and each keeps its
     *  own schedule. */
    vendorOrgId: uuid('vendor_org_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),

    /**
     * The latest saved states of the schedule, oldest first — see `ProjectScheduleVersion`. At
     * most `PROJECT_SCHEDULE_MAX_VERSIONS`: saving one more drops the oldest.
     *
     * A jsonb array on the row rather than a versions table: a version is only ever read whole and
     * never queried into, and the schedule row is already locked for every write, which is what
     * keeps two concurrent edits from both claiming the same version number.
     */
    versions: jsonb('versions')
      .$type<ProjectScheduleVersion[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),

    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Composite against `projects (id, org_id)`, like `rfq_recipients`: the denormalized org_id
    // cannot claim an owner the project does not have. Cascades, so a removed project takes its
    // schedules with it.
    foreignKey({
      columns: [t.projectId, t.orgId],
      foreignColumns: [projects.id, projects.orgId],
      name: 'project_schedules_project_fk',
    }).onDelete('cascade'),

    // One schedule per vendor per project. Also the index every vendor read uses; the customer's
    // read of every vendor uses its leading column alone.
    unique('uq_project_schedules_project_vendor').on(t.projectId, t.vendorOrgId),
    check(
      'project_schedules_versions_is_array',
      sql`jsonb_typeof(${t.versions}) = 'array'`,
    ),
    check(
      'project_schedules_versions_max',
      sql`jsonb_array_length(${t.versions}) <= ${sql.raw(String(PROJECT_SCHEDULE_MAX_VERSIONS))}`,
    ),
  ],
);

/**
 * project_schedule_items — one stage on a schedule: a name, a start date and an end date.
 *
 * The stage names are free text the vendor writes, so no stage list lives in code. The status is
 * not stored: it is read off the dates against today. Rows are ordered by `start_date`, so there
 * is no position column. Who works on a stage is in `project_schedule_item_assignees`.
 */
export const projectScheduleItems = pgTable(
  'project_schedule_items',
  {
    id: uuid('id').primaryKey().defaultRandom(),

    scheduleId: uuid('schedule_id')
      .notNull()
      .references(() => projectSchedules.id, { onDelete: 'cascade' }),

    name: text('name').notNull(),

    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),

    createdByMembershipId: uuid('created_by_membership_id').references(
      () => memberships.id,
      { onDelete: 'set null' },
    ),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    check('project_schedule_items_dates', sql`${t.endDate} >= ${t.startDate}`),
    check('project_schedule_items_name_not_blank', sql`btrim(${t.name}) <> ''`),
    // A schedule's stages, in display order.
    index('idx_project_schedule_items_schedule').on(t.scheduleId, t.startDate),
  ],
);

/**
 * project_schedule_item_assignees — the vendor's team members on a stage. A stage can have none,
 * one or several.
 *
 * A join table rather than a uuid array on the stage, so each assignee is a real foreign key: a
 * member who leaves the org drops off every stage they were on, instead of leaving an id that
 * points at nobody.
 */
export const projectScheduleItemAssignees = pgTable(
  'project_schedule_item_assignees',
  {
    itemId: uuid('item_id')
      .notNull()
      .references(() => projectScheduleItems.id, { onDelete: 'cascade' }),
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // One row per person per stage; also the index for "who is on this stage".
    primaryKey({
      columns: [t.itemId, t.membershipId],
      name: 'project_schedule_item_assignees_pk',
    }),
    // "Which stages is this person on" — and what the membership cascade scans.
    index('idx_project_schedule_item_assignees_membership').on(t.membershipId),
  ],
);

export type ProjectScheduleRow = typeof projectSchedules.$inferSelect;
export type ProjectScheduleItemRow = typeof projectScheduleItems.$inferSelect;

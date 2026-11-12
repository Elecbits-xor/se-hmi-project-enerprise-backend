import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import type { ProjectScheduleVersion } from '../../db/schema/project-schedules.js';
import { PROJECT_SCHEDULE_MAX_VERSIONS } from '../../shared/constants/constants.js';
import {
  memberships,
  organizations,
  projects,
  projectScheduleItemAssignees,
  projectScheduleItems,
  projectSchedules,
  users,
} from '../../db/schema/index.js';

/**
 * The only place the project schedule touches the database (docs/47).
 *
 * Stages are reached through their schedule row, and every vendor read and write is scoped by
 * (project, vendor org) on that row. The customer's read is scoped by the project's owning org
 * instead. A vendor never reaches another vendor's rows.
 */

/** A stage as the API shows it, with its vendor's name joined. Assignees come separately, from
 *  `listAssignees`. */
export type ScheduleItemRow = {
  id: string;
  vendorOrgId: string;
  vendorName: string;
  /** The number of the schedule's latest saved version. */
  version: number;
  name: string;
  startDate: string;
  endDate: string;
  createdAt: Date;
  updatedAt: Date;
};

/** One person on one stage. */
export type ScheduleAssigneeRow = {
  itemId: string;
  membershipId: string;
  name: string | null;
};

/**
 * The schedule's latest version number: the last entry's `version`, 0 when none is saved. Not the
 * array's length, because old versions are dropped and the numbers keep counting.
 */
const latestVersion =
  sql<number>`coalesce((${projectSchedules.versions} -> -1 ->> 'version')::int, 0)`.mapWith(
    Number,
  );

const itemColumns = {
  id: projectScheduleItems.id,
  vendorOrgId: projectSchedules.vendorOrgId,
  vendorName: organizations.name,
  version: latestVersion,
  name: projectScheduleItems.name,
  startDate: projectScheduleItems.startDate,
  endDate: projectScheduleItems.endDate,
  createdAt: projectScheduleItems.createdAt,
  updatedAt: projectScheduleItems.updatedAt,
};

/** What an edit reports: the version it saved, or why it refused. */
export type ScheduleWriteOutcome =
  | { version: number }
  | { reason: 'not_found' }
  | { reason: 'invalid_dates' };

/*
 * The steps every write shares, run on the transaction's client. Module-level rather than on the
 * repository object: they only make sense inside one of its transactions, so nothing outside
 * should be able to call them on their own.
 */

/**
 * This vendor's schedule on this project, locked for the rest of the transaction. Every write
 * takes this lock first, so two edits to one schedule run one after the other and each appends
 * its own version.
 */
const lockSchedule = async (
  tx: DbClient,
  projectId: string,
  vendorOrgId: string,
): Promise<{ id: string } | undefined> => {
  const rows = await tx.orm
    .select({ id: projectSchedules.id })
    .from(projectSchedules)
    .where(
      and(
        eq(projectSchedules.projectId, projectId),
        eq(projectSchedules.vendorOrgId, vendorOrgId),
      ),
    )
    .for('update');
  return rows[0];
};

/** Replaces the people on a stage with exactly this set; an empty set clears them. */
const setAssignees = async (
  tx: DbClient,
  itemId: string,
  membershipIds: string[],
): Promise<void> => {
  await tx.orm
    .delete(projectScheduleItemAssignees)
    .where(eq(projectScheduleItemAssignees.itemId, itemId));
  if (membershipIds.length === 0) return;
  await tx.orm
    .insert(projectScheduleItemAssignees)
    .values(membershipIds.map((membershipId) => ({ itemId, membershipId })));
};

/**
 * Appends the schedule's current stages as its next version. Run after the change, under the
 * schedule's lock, so the snapshot is exactly the state that change produced and the version
 * number cannot be taken twice.
 *
 * Keeps the latest `PROJECT_SCHEDULE_MAX_VERSIONS`: the versions already stored are cut to the
 * newest MAX - 1 before the new one goes on the end, so a full history loses its oldest entry.
 *
 * Built in SQL rather than read and rewritten in TypeScript: the snapshot and the append happen
 * in one statement, and the array is never sent back and forth.
 */
const appendVersion = async (
  tx: DbClient,
  scheduleId: string,
  createdByMembershipId: string,
): Promise<number> => {
  const snapshot = sql`(
    SELECT coalesce(
      jsonb_agg(
        jsonb_build_object(
          'id', i.id,
          'name', i.name,
          'assigneeMembershipIds', (
            SELECT coalesce(jsonb_agg(a.membership_id ORDER BY a.membership_id), '[]'::jsonb)
            FROM ${projectScheduleItemAssignees} a
            WHERE a.item_id = i.id
          ),
          'startDate', i.start_date,
          'endDate', i.end_date
        )
        ORDER BY i.start_date, i.end_date, i.name
      ),
      '[]'::jsonb
    )
    FROM ${projectScheduleItems} i
    WHERE i.schedule_id = ${scheduleId}
  )`;
  const [row] = await tx.orm
    .update(projectSchedules)
    .set({
      versions: sql`(
        SELECT coalesce(jsonb_agg(v.entry ORDER BY v.n), '[]'::jsonb)
        FROM jsonb_array_elements(${projectSchedules.versions}) WITH ORDINALITY AS v(entry, n)
        WHERE v.n > jsonb_array_length(${projectSchedules.versions}) - ${PROJECT_SCHEDULE_MAX_VERSIONS - 1}
      ) || jsonb_build_array(jsonb_build_object(
        'version', coalesce((${projectSchedules.versions} -> -1 ->> 'version')::int, 0) + 1,
        'createdAt', to_jsonb(now()),
        'createdByMembershipId', ${createdByMembershipId}::uuid,
        'items', ${snapshot}
      ))`,
      updatedAt: new Date(),
    })
    .where(eq(projectSchedules.id, scheduleId))
    .returning({ version: latestVersion });
  return row.version;
};

export const createProjectScheduleRepository = (db: DbClient) => {
  /**
   * Stages on a project with their vendor's name, in display order: start date, then
   * end date, then name, so the order is stable for stages that share dates.
   */
  const listItems = async (filter: {
    projectId: string;
    orgId?: string;
    vendorOrgId?: string;
  }): Promise<ScheduleItemRow[]> =>
    db.orm
      .select(itemColumns)
      .from(projectScheduleItems)
      .innerJoin(
        projectSchedules,
        eq(projectSchedules.id, projectScheduleItems.scheduleId),
      )
      .innerJoin(organizations, eq(organizations.id, projectSchedules.vendorOrgId))
      .where(
        and(
          eq(projectSchedules.projectId, filter.projectId),
          filter.orgId ? eq(projectSchedules.orgId, filter.orgId) : undefined,
          filter.vendorOrgId
            ? eq(projectSchedules.vendorOrgId, filter.vendorOrgId)
            : undefined,
        ),
      )
      .orderBy(
        asc(projectScheduleItems.startDate),
        asc(projectScheduleItems.endDate),
        asc(projectScheduleItems.name),
      );

  /**
   * The people on a set of stages, with their names. Its own query rather than a join on
   * `listItems`: a stage with three assignees would come back as three rows there, and the list
   * would have to be folded back together.
   */
  const listAssignees = async (itemIds: string[]): Promise<ScheduleAssigneeRow[]> => {
    if (itemIds.length === 0) return [];
    return db.orm
      .select({
        itemId: projectScheduleItemAssignees.itemId,
        membershipId: projectScheduleItemAssignees.membershipId,
        name: users.fullName,
      })
      .from(projectScheduleItemAssignees)
      .innerJoin(
        memberships,
        eq(memberships.id, projectScheduleItemAssignees.membershipId),
      )
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(inArray(projectScheduleItemAssignees.itemId, itemIds))
      .orderBy(asc(users.fullName), asc(projectScheduleItemAssignees.membershipId));
  };

  /**
   * Each schedule's saved versions, as stored (oldest first), under the same scope as
   * `listItems`.
   */
  const listVersions = async (filter: {
    projectId: string;
    orgId?: string;
    vendorOrgId?: string;
  }): Promise<{ vendorOrgId: string; versions: ProjectScheduleVersion[] }[]> =>
    db.orm
      .select({
        vendorOrgId: projectSchedules.vendorOrgId,
        versions: projectSchedules.versions,
      })
      .from(projectSchedules)
      .where(
        and(
          eq(projectSchedules.projectId, filter.projectId),
          filter.orgId ? eq(projectSchedules.orgId, filter.orgId) : undefined,
          filter.vendorOrgId
            ? eq(projectSchedules.vendorOrgId, filter.vendorOrgId)
            : undefined,
        ),
      );

  /**
   * Names for a set of memberships, for the people a saved version lists by id. A member who has
   * since left has no row and is shown without a name.
   */
  const listMemberNames = async (
    membershipIds: string[],
  ): Promise<{ membershipId: string; name: string | null }[]> => {
    if (membershipIds.length === 0) return [];
    return db.orm
      .select({ membershipId: memberships.id, name: users.fullName })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(inArray(memberships.id, membershipIds));
  };

  /** Does this org own this project? Lets the service answer 404 rather than return an empty
   *  schedule for a project that is not the caller's. */
  const ownsProject = async (orgId: string, projectId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: projects.id })
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.orgId, orgId)))
      .limit(1);
    return rows.length > 0;
  };

  /**
   * How many of these memberships belong to the vendor org — the only people a stage can be
   * assigned to. Pass distinct ids; all are valid when the count equals the length.
   *
   * Either face of the org counts, the same rule as a location's manager. The picker reads the
   * Team roster, and the admin console reads it on the customer face of the same org.
   */
  const countOrgMembers = async (
    membershipIds: string[],
    vendorOrgId: string,
  ): Promise<number> => {
    if (membershipIds.length === 0) return 0;
    const rows = await db.orm
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(inArray(memberships.id, membershipIds), eq(memberships.orgId, vendorOrgId)),
      );
    return rows.length;
  };

  /**
   * Adds a stage, creating the vendor's schedule on its first stage, and saves the version.
   *
   * `ON CONFLICT DO NOTHING` then the locking read, so two first adds racing each other end up on
   * the same schedule row instead of one failing on the unique constraint.
   */
  const addItem = async (input: {
    projectId: string;
    orgId: string;
    vendorOrgId: string;
    name: string;
    startDate: string;
    endDate: string;
    assigneeMembershipIds: string[];
    createdByMembershipId: string;
  }): Promise<{ id: string; version: number }> =>
    db.transaction(async (tx) => {
      await tx.orm
        .insert(projectSchedules)
        .values({
          projectId: input.projectId,
          orgId: input.orgId,
          vendorOrgId: input.vendorOrgId,
        })
        .onConflictDoNothing();
      const schedule = await lockSchedule(tx, input.projectId, input.vendorOrgId);
      if (!schedule) throw new Error('project schedule missing right after upsert');

      const [item] = await tx.orm
        .insert(projectScheduleItems)
        .values({
          scheduleId: schedule.id,
          name: input.name,
          startDate: input.startDate,
          endDate: input.endDate,
          createdByMembershipId: input.createdByMembershipId,
        })
        .returning({ id: projectScheduleItems.id });
      await setAssignees(tx, item.id, input.assigneeMembershipIds);

      const version = await appendVersion(tx, schedule.id, input.createdByMembershipId);
      return { id: item.id, version };
    });

  /**
   * Edits one of this vendor's stages and saves the version. Reports why it refused.
   *
   * The date order is checked against the stored row merged with the patch, read under the
   * schedule's lock: a PATCH may move one date only, and a concurrent edit must not move the other
   * in between. `assigneeMembershipIds` undefined leaves the assignees alone.
   */
  const updateItem = async (input: {
    projectId: string;
    vendorOrgId: string;
    itemId: string;
    fields: { name?: string; startDate?: string; endDate?: string };
    assigneeMembershipIds?: string[];
    membershipId: string;
  }): Promise<ScheduleWriteOutcome> =>
    db.transaction(async (tx) => {
      const schedule = await lockSchedule(tx, input.projectId, input.vendorOrgId);
      if (!schedule) return { reason: 'not_found' };

      const [existing] = await tx.orm
        .select({
          startDate: projectScheduleItems.startDate,
          endDate: projectScheduleItems.endDate,
        })
        .from(projectScheduleItems)
        .where(
          and(
            eq(projectScheduleItems.id, input.itemId),
            eq(projectScheduleItems.scheduleId, schedule.id),
          ),
        )
        .limit(1);
      if (!existing) return { reason: 'not_found' };

      const startDate = input.fields.startDate ?? existing.startDate;
      const endDate = input.fields.endDate ?? existing.endDate;
      if (endDate < startDate) return { reason: 'invalid_dates' };

      // Always run, even when only the assignees changed, so the stage's `updated_at` moves.
      await tx.orm
        .update(projectScheduleItems)
        .set({ ...input.fields, updatedAt: new Date() })
        .where(eq(projectScheduleItems.id, input.itemId));
      if (input.assigneeMembershipIds) {
        await setAssignees(tx, input.itemId, input.assigneeMembershipIds);
      }

      return { version: await appendVersion(tx, schedule.id, input.membershipId) };
    });

  /** Deletes one of this vendor's stages and saves the version. Scoped by the vendor's schedule,
   *  so another vendor's stage cannot be removed by guessing its id. */
  const removeItem = async (input: {
    projectId: string;
    vendorOrgId: string;
    itemId: string;
    membershipId: string;
  }): Promise<{ version: number } | { reason: 'not_found' }> =>
    db.transaction(async (tx) => {
      const schedule = await lockSchedule(tx, input.projectId, input.vendorOrgId);
      if (!schedule) return { reason: 'not_found' };

      const removed = await tx.orm
        .delete(projectScheduleItems)
        .where(
          and(
            eq(projectScheduleItems.id, input.itemId),
            eq(projectScheduleItems.scheduleId, schedule.id),
          ),
        )
        .returning({ id: projectScheduleItems.id });
      if (removed.length === 0) return { reason: 'not_found' };

      return { version: await appendVersion(tx, schedule.id, input.membershipId) };
    });

  return {
    listItems,
    listAssignees,
    listVersions,
    listMemberNames,
    ownsProject,
    countOrgMembers,
    addItem,
    updateItem,
    removeItem,
  };
};

export type ProjectScheduleRepository = ReturnType<
  typeof createProjectScheduleRepository
>;

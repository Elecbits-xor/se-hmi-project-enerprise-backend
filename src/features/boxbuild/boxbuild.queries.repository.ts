import {
  and,
  asc,
  eq,
  getTableColumns,
  inArray,
  isNull,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildRequirementQueries,
  boxbuildRequirementQueryEvents,
  memberships,
  organizations,
  users,
} from '../../db/schema/index.js';
import { createDocumentsRepository } from '../documents/documents.repository.js';

export type BoxBuildRequirementQueryRow = typeof boxbuildRequirementQueries.$inferSelect;
export type NewBoxBuildRequirementQuery = typeof boxbuildRequirementQueries.$inferInsert;
export type BoxBuildRequirementQueryPatch = Partial<
  Omit<NewBoxBuildRequirementQuery, 'id' | 'projectId' | 'orgId' | 'kind' | 'createdAt'>
>;
export type NewBoxBuildRequirementQueryEvent = Omit<
  typeof boxbuildRequirementQueryEvents.$inferInsert,
  'id' | 'createdAt'
>;

/** A query row plus the names its response shows: who answered, and which org (and member)
 *  raised it. */
export type BoxBuildRequirementQueryView = BoxBuildRequirementQueryRow & {
  answeredByName: string | null;
  raisedByOrgName: string | null;
  raisedByName: string | null;
};

/**
 * Whether a write failed on a unique index. Kept beside the queries that can raise it, so the
 * driver detail stays in the data layer: drizzle wraps the `pg` error in its own query error and
 * keeps the original as `cause`, so the SQLSTATE is looked for on both.
 */
export const isUniqueViolation = (err: unknown): boolean => {
  const error = err as { code?: unknown; cause?: { code?: unknown } } | null;
  return error?.code === '23505' || error?.cause?.code === '23505';
};

/** Per project, how many queries sit in each state — the intake list's counters. */
export interface BoxBuildRequirementQueryCounts {
  total: number;
  open: number;
  answered: number;
  resolved: number;
  notes: number;
}

// The two people a query names are both memberships -> users, so each join needs its own alias.
const answerer = alias(memberships, 'answerer_membership');
const answererUser = alias(users, 'answerer_user');
const raiser = alias(memberships, 'raiser_membership');
const raiserUser = alias(users, 'raiser_user');

/**
 * Data access for box build requirement queries and their event history. Every read is scoped
 * by the CUSTOMER org that owns the project as well as the project, so an id lifted from another
 * customer's project resolves to nothing. The service decides who that org is: the caller's own
 * on the customer tree, the project's owner on Elecbits' intake tree.
 */
export const createBoxBuildQueriesRepository = (db: DbClient) => {
  const selectViews = () =>
    db.orm
      .select({
        ...getTableColumns(boxbuildRequirementQueries),
        // The full name only, never the email: Elecbits' intake reads this same view, and a
        // customer member's address is not the counterparty's to see. No name means no
        // `answeredBy`, as `raisedBy.name` is null for a member who never set one.
        answeredByName: answererUser.fullName,
        raisedByOrgName: organizations.name,
        raisedByName: raiserUser.fullName,
      })
      .from(boxbuildRequirementQueries)
      .leftJoin(
        answerer,
        eq(answerer.id, boxbuildRequirementQueries.answeredByMembershipId),
      )
      .leftJoin(answererUser, eq(answererUser.id, answerer.userId))
      .leftJoin(raiser, eq(raiser.id, boxbuildRequirementQueries.createdByMembershipId))
      .leftJoin(raiserUser, eq(raiserUser.id, raiser.userId))
      .leftJoin(
        organizations,
        eq(organizations.id, boxbuildRequirementQueries.createdByOrgId),
      );

  const projectScope = (orgId: string, projectId: string) =>
    and(
      eq(boxbuildRequirementQueries.projectId, projectId),
      eq(boxbuildRequirementQueries.orgId, orgId),
    );

  // Questions before slot notes ('question' < 'slot_note'), then Elecbits' own order, then
  // age; the id last so two rows created in the same instant still come back in one order.
  const displayOrder = [
    asc(boxbuildRequirementQueries.kind),
    asc(boxbuildRequirementQueries.sortOrder),
    asc(boxbuildRequirementQueries.createdAt),
    asc(boxbuildRequirementQueries.id),
  ];

  return {
    /** Every query of one project in display order. The customer's list leaves out what
     *  Elecbits withdrew; Elecbits' own review keeps it. */
    listViews: async (
      orgId: string,
      projectId: string,
      opts: { includeWithdrawn: boolean },
    ): Promise<BoxBuildRequirementQueryView[]> =>
      selectViews()
        .where(
          and(
            projectScope(orgId, projectId),
            opts.includeWithdrawn
              ? undefined
              : sql`${boxbuildRequirementQueries.status} <> 'withdrawn'`,
          ),
        )
        .orderBy(...displayOrder),

    /** Some queries of one project by id, in display order — what a write returns. */
    findViews: async (
      orgId: string,
      projectId: string,
      ids: readonly string[],
    ): Promise<BoxBuildRequirementQueryView[]> => {
      if (ids.length === 0) return [];
      return selectViews()
        .where(
          and(
            projectScope(orgId, projectId),
            inArray(boxbuildRequirementQueries.id, [...ids]),
          ),
        )
        .orderBy(...displayOrder);
    },

    findView: async (
      orgId: string,
      projectId: string,
      id: string,
    ): Promise<BoxBuildRequirementQueryView | undefined> => {
      const rows = await selectViews()
        .where(and(projectScope(orgId, projectId), eq(boxbuildRequirementQueries.id, id)))
        .limit(1);
      return rows[0];
    },

    /**
     * One query, row-locked until the surrounding transaction ends. Every status change reads
     * the status it moves from here, so two writes cannot both pass the transition rule — an
     * answer racing a withdraw lands before or after it, never across it. Must be called on a
     * transaction's repository.
     */
    lock: async (
      orgId: string,
      projectId: string,
      id: string,
    ): Promise<BoxBuildRequirementQueryRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(boxbuildRequirementQueries)
        .where(and(projectScope(orgId, projectId), eq(boxbuildRequirementQueries.id, id)))
        .limit(1)
        .for('update');
      return rows[0];
    },

    /**
     * The note on one slot, row-locked. `board_index` is matched with IS NULL for a
     * project-level slot, which is the case the unique index's `coalesce` exists for.
     */
    lockSlotNote: async (
      orgId: string,
      projectId: string,
      address: { section: string; boardIndex: number | null; slotKey: string },
    ): Promise<BoxBuildRequirementQueryRow | undefined> => {
      const rows = await db.orm
        .select()
        .from(boxbuildRequirementQueries)
        .where(
          and(
            projectScope(orgId, projectId),
            eq(boxbuildRequirementQueries.kind, 'slot_note'),
            eq(boxbuildRequirementQueries.section, address.section),
            address.boardIndex === null
              ? isNull(boxbuildRequirementQueries.boardIndex)
              : eq(boxbuildRequirementQueries.boardIndex, address.boardIndex),
            eq(boxbuildRequirementQueries.slotKey, address.slotKey),
          ),
        )
        .limit(1)
        .for('update');
      return rows[0];
    },

    /** How many queries the project holds, every kind and status — checked against the cap. */
    countByProject: async (orgId: string, projectId: string): Promise<number> => {
      const [row] = await db.orm
        .select({ count: sql<number>`count(*)::int` })
        .from(boxbuildRequirementQueries)
        .where(projectScope(orgId, projectId));
      return row?.count ?? 0;
    },

    /** One past the project's last question, where a question raised without a position goes. */
    nextSortOrder: async (orgId: string, projectId: string): Promise<number> => {
      const [row] = await db.orm
        .select({
          next: sql<number>`coalesce(max(${boxbuildRequirementQueries.sortOrder}), 0)::int + 1`,
        })
        .from(boxbuildRequirementQueries)
        .where(
          and(
            projectScope(orgId, projectId),
            eq(boxbuildRequirementQueries.kind, 'question'),
          ),
        );
      return row?.next ?? 1;
    },

    /** The blocking questions still waiting on the customer — what refuses the submit. */
    listOpenBlocking: async (
      orgId: string,
      projectId: string,
    ): Promise<{ id: string; title: string }[]> =>
      db.orm
        .select({
          id: boxbuildRequirementQueries.id,
          title: boxbuildRequirementQueries.title,
        })
        .from(boxbuildRequirementQueries)
        .where(
          and(
            projectScope(orgId, projectId),
            eq(boxbuildRequirementQueries.kind, 'question'),
            eq(boxbuildRequirementQueries.isBlocking, true),
            eq(boxbuildRequirementQueries.status, 'open'),
          ),
        )
        .orderBy(...displayOrder),

    /**
     * The counters for many projects in one read. `total` and the three states count
     * QUESTIONS that have not been withdrawn; `notes` counts slot notes. Projects with no
     * queries are simply absent from the map.
     */
    countsByProjects: async (
      projectIds: readonly string[],
    ): Promise<Map<string, BoxBuildRequirementQueryCounts>> => {
      if (projectIds.length === 0) return new Map();
      const q = boxbuildRequirementQueries;
      const countWhere = (condition: SQL) =>
        sql<number>`(count(*) filter (where ${condition}))::int`;
      const isQuestion = sql`${q.kind} = 'question' and ${q.status} <> 'withdrawn'`;
      const rows = await db.orm
        .select({
          projectId: q.projectId,
          total: countWhere(isQuestion),
          open: countWhere(sql`${q.kind} = 'question' and ${q.status} = 'open'`),
          answered: countWhere(sql`${q.kind} = 'question' and ${q.status} = 'answered'`),
          resolved: countWhere(sql`${q.kind} = 'question' and ${q.status} = 'resolved'`),
          notes: countWhere(sql`${q.kind} = 'slot_note'`),
        })
        .from(q)
        .where(inArray(q.projectId, [...projectIds]))
        .groupBy(q.projectId);
      return new Map(rows.map(({ projectId, ...counts }) => [projectId, counts]));
    },

    insertMany: async (
      values: NewBoxBuildRequirementQuery[],
    ): Promise<BoxBuildRequirementQueryRow[]> =>
      values.length === 0
        ? []
        : db.orm.insert(boxbuildRequirementQueries).values(values).returning(),

    update: async (
      id: string,
      set: BoxBuildRequirementQueryPatch,
    ): Promise<BoxBuildRequirementQueryRow> => {
      const [row] = await db.orm
        .update(boxbuildRequirementQueries)
        .set(set)
        .where(eq(boxbuildRequirementQueries.id, id))
        .returning();
      return row;
    },

    remove: async (id: string): Promise<void> => {
      await db.orm
        .delete(boxbuildRequirementQueries)
        .where(eq(boxbuildRequirementQueries.id, id));
    },

    /** Append history lines. Callers pass the transaction they changed the query in. */
    insertEvents: async (events: NewBoxBuildRequirementQueryEvent[]): Promise<void> => {
      if (events.length === 0) return;
      await db.orm.insert(boxbuildRequirementQueryEvents).values(events);
    },

    /**
     * Place a customer's own documents on the project with a customer self-share — what a
     * section save writes for the files it names, written here for an answer's files so they
     * appear in the project's file room the same way. Shares are only ever added.
     */
    shareOnProject: async (input: {
      orgId: string;
      projectId: string;
      documentIds: readonly string[];
      membershipId: string;
    }): Promise<void> => {
      await createDocumentsRepository(db).createShares(
        {
          documentIds: input.documentIds,
          sharedByOrgId: input.orgId,
          projectId: input.projectId,
          sharedByMembershipId: input.membershipId,
          audiences: [{ orgId: input.orgId, portalType: 'customer' }],
        },
        db,
      );
    },
  };
};

export type BoxBuildQueriesRepository = ReturnType<
  typeof createBoxBuildQueriesRepository
>;

import { and, desc, eq, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  memberships,
  organizations,
  submissions,
  users,
  type SubmissionRow,
} from '../../db/schema/index.js';
import type {
  OrgFace,
  PortalType,
  SubmissionStatus,
} from '../../shared/constants/constants.js';

/** A submission joined with its org and submitting member — the platform inbox row. */
export interface PlatformSubmissionRow {
  id: string;
  orgId: string;
  orgName: string;
  // The column's own type; the DTO narrows it to the two faces that write submissions.
  portalType: PortalType;
  message: string;
  metadata: unknown;
  status: SubmissionStatus;
  createdByMembershipId: string | null;
  createdByName: string | null; // the submitter's full name (null if the member is gone)
  createdAt: Date;
  updatedAt: Date;
}

/**
 * Submissions data access — the only place the table is written. The customer create is
 * org-scoped by the values handed in; the platform reads/updates are cross-tenant (god-mode,
 * gated at the route).
 */
export const createSubmissionsRepository = (db: DbClient) => ({
  insert: async (values: typeof submissions.$inferInsert): Promise<SubmissionRow> => {
    const [row] = await db.orm.insert(submissions).values(values).returning();
    return row;
  },

  /**
   * A page of submissions across ALL orgs (the platform inbox), newest first, with the total
   * matching the filter. Joins the org for its name; `portalType` and `status` narrow the list.
   */
  list: async (opts: {
    portalType?: OrgFace;
    status?: SubmissionStatus;
    limit: number;
    offset: number;
  }): Promise<{ rows: PlatformSubmissionRow[]; total: number }> => {
    const scope = and(
      opts.portalType ? eq(submissions.portalType, opts.portalType) : undefined,
      opts.status ? eq(submissions.status, opts.status) : undefined,
    );
    const [rows, [{ total }]] = await Promise.all([
      db.orm
        .select({
          id: submissions.id,
          orgId: submissions.orgId,
          orgName: organizations.name,
          portalType: submissions.portalType,
          message: submissions.message,
          metadata: submissions.metadata,
          status: submissions.status,
          createdByMembershipId: submissions.createdByMembershipId,
          createdByName: users.fullName,
          createdAt: submissions.createdAt,
          updatedAt: submissions.updatedAt,
        })
        .from(submissions)
        .innerJoin(organizations, eq(organizations.id, submissions.orgId))
        // Resolve the submitter's name through their membership -> user (left: the membership
        // may have been removed, leaving created_by_membership_id null).
        .leftJoin(memberships, eq(memberships.id, submissions.createdByMembershipId))
        .leftJoin(users, eq(users.id, memberships.userId))
        .where(scope)
        // id tiebreaks same-ms inserts so offset paging is stable.
        .orderBy(desc(submissions.createdAt), desc(submissions.id))
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(submissions)
        .where(scope),
    ]);
    return { rows, total };
  },

  /** Set a submission's status (triage). Undefined if no such submission. */
  updateStatus: async (
    id: string,
    status: SubmissionStatus,
  ): Promise<SubmissionRow | undefined> => {
    const [row] = await db.orm
      .update(submissions)
      .set({ status, updatedAt: new Date() })
      .where(eq(submissions.id, id))
      .returning();
    return row;
  },
});

export type SubmissionsRepository = ReturnType<typeof createSubmissionsRepository>;

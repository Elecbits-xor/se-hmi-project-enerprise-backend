import { and, asc, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  memberships,
  organizations,
  uomRequests,
  uoms,
  users,
} from '../../db/schema/index.js';
import type { UomRequestRow, UomRow } from '../../db/schema/index.js';
import type { PortalType, UomRequestStatus } from '../../shared/constants/constants.js';
import type { NewUom } from './uom.repository.js';

/**
 * Data access for organizations' requests for new units. The request belongs to the asking org, so
 * the org-side reads are scoped by `org_id`; the platform-side reads span every org, because the
 * staff queue is one queue.
 */

/**
 * A request with the names a screen shows beside it resolved server-side: the asking org, who
 * asked, who decided, and the code of the unit an approval created. All LEFT-joined and nullable —
 * the membership FKs are set-null, so a request outlives the people on it.
 */
export type UomRequestWithNames = UomRequestRow & {
  orgName: string | null;
  requestedByName: string | null;
  requestedByPortalType: PortalType | null;
  reviewedByName: string | null;
  reviewedByPortalType: PortalType | null;
  uomCode: string | null;
};

export type NewUomRequest = Pick<
  typeof uomRequests.$inferInsert,
  'orgId' | 'requestedByMembershipId' | 'name' | 'symbol' | 'category' | 'reason'
>;

/**
 * True when a write collided with the one-pending-request-per-name rule. Mapped so a second org
 * asking for a unit already awaiting a decision is told exactly that, not handed a 500.
 */
export const isPendingRequestClash = (err: unknown): boolean => {
  const pgError = pgErrorOf(err);
  return (
    pgError?.code === UNIQUE_VIOLATION &&
    pgError.constraint === 'uq_uom_requests_pending_name'
  );
};

/**
 * What a decision found once it held the row. The status is re-checked HERE, under the lock, and
 * not in the service: two staff members deciding the same request at once must not both succeed,
 * and only a check made while holding the row can promise that.
 */
export type UomRequestDecision =
  | { outcome: 'not_found' }
  | { outcome: 'not_pending'; status: UomRequestStatus }
  | { outcome: 'decided' };

const requester = alias(memberships, 'requester_membership');
const requesterUser = alias(users, 'requester_user');
const reviewer = alias(memberships, 'reviewer_membership');
const reviewerUser = alias(users, 'reviewer_user');

/** The joined select every read shares, so the org list, the staff queue and a single request
 *  cannot come to describe the same row differently. */
const selectWithNames = (db: DbClient) =>
  db.orm
    .select({
      ...getTableColumns(uomRequests),
      orgName: organizations.name,
      requestedByName: requesterUser.fullName,
      requestedByPortalType: requester.portalType,
      reviewedByName: reviewerUser.fullName,
      reviewedByPortalType: reviewer.portalType,
      uomCode: uoms.code,
    })
    .from(uomRequests)
    .leftJoin(organizations, eq(organizations.id, uomRequests.orgId))
    .leftJoin(requester, eq(requester.id, uomRequests.requestedByMembershipId))
    .leftJoin(requesterUser, eq(requesterUser.id, requester.userId))
    .leftJoin(reviewer, eq(reviewer.id, uomRequests.reviewedByMembershipId))
    .leftJoin(reviewerUser, eq(reviewerUser.id, reviewer.userId))
    .leftJoin(uoms, eq(uoms.id, uomRequests.uomId));

/** Lock one request for a decision, inside the caller's transaction. */
const lockRequest = async (
  tx: DbClient,
  id: string,
): Promise<UomRequestRow | undefined> => {
  const [row] = await tx.orm
    .select()
    .from(uomRequests)
    .where(eq(uomRequests.id, id))
    .limit(1)
    .for('update');
  return row;
};

export const createUomRequestRepository = (db: DbClient) => ({
  create: async (values: NewUomRequest): Promise<UomRequestRow> => {
    const [row] = await db.orm.insert(uomRequests).values(values).returning();
    return row;
  },

  /** One request with its names. `orgId`, when given, scopes it to the asking org — an org reading
   *  another org's request gets nothing, the same answer as an id that does not exist. */
  findById: async (
    id: string,
    orgId?: string,
  ): Promise<UomRequestWithNames | undefined> => {
    const [row] = await selectWithNames(db)
      .where(
        and(eq(uomRequests.id, id), orgId ? eq(uomRequests.orgId, orgId) : undefined),
      )
      .limit(1);
    return row;
  },

  /**
   * A page of requests. With `orgId` it is that org's own list, newest first; without it, the
   * platform's queue across every org — PENDING first, since those are the ones waiting on staff,
   * then newest first.
   */
  list: async (opts: {
    orgId?: string;
    status?: UomRequestStatus;
    limit: number;
    offset: number;
  }): Promise<{ rows: UomRequestWithNames[]; total: number }> => {
    const scope = and(
      opts.orgId ? eq(uomRequests.orgId, opts.orgId) : undefined,
      opts.status ? eq(uomRequests.status, opts.status) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      selectWithNames(db)
        .where(scope)
        .orderBy(
          asc(sql`(${uomRequests.status} <> 'pending')`),
          desc(uomRequests.createdAt),
          // Unique tiebreaker, so offset paging cannot skip or repeat a row.
          desc(uomRequests.id),
        )
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(uomRequests)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * Approve: create the unit and mark the request approved with it, in ONE transaction — a unit
   * whose request still reads pending, or an approved request naming no unit, are both states the
   * table's CHECK would refuse anyway, and this is what keeps the write from ever trying.
   *
   * A uniqueness collision on the new unit (the name was taken since the request was filed) is
   * thrown as it is, for the service to name; the transaction rolls back and the request stays
   * pending, so staff can approve again with a different name.
   */
  approve: async (
    id: string,
    unit: NewUom,
    reviewerMembershipId: string,
  ): Promise<UomRequestDecision & { uom?: UomRow }> =>
    db.transaction(async (tx) => {
      const request = await lockRequest(tx, id);
      if (!request) return { outcome: 'not_found' };
      if (request.status !== 'pending') {
        return { outcome: 'not_pending', status: request.status };
      }

      const [uom] = await tx.orm.insert(uoms).values(unit).returning();
      await tx.orm
        .update(uomRequests)
        .set({
          status: 'approved',
          uomId: uom.id,
          reviewedByMembershipId: reviewerMembershipId,
          reviewedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(uomRequests.id, id));

      return { outcome: 'decided', uom };
    }),

  /** Reject with a reason the org is shown. Same lock-then-check as approve. */
  reject: async (
    id: string,
    rejectReason: string,
    reviewerMembershipId: string,
  ): Promise<UomRequestDecision> =>
    db.transaction(async (tx) => {
      const request = await lockRequest(tx, id);
      if (!request) return { outcome: 'not_found' };
      if (request.status !== 'pending') {
        return { outcome: 'not_pending', status: request.status };
      }

      await tx.orm
        .update(uomRequests)
        .set({
          status: 'rejected',
          rejectReason,
          reviewedByMembershipId: reviewerMembershipId,
          reviewedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(uomRequests.id, id));

      return { outcome: 'decided' };
    }),
});

export type UomRequestRepository = ReturnType<typeof createUomRequestRepository>;

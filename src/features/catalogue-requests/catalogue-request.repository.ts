import { and, asc, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import { UNIQUE_VIOLATION, pgErrorOf } from '../../db/errors.js';
import {
  catalogueRequests,
  memberships,
  organizations,
  globalPackagings,
  globalUoms,
  users,
} from '../../db/schema/index.js';
import type { CatalogueRequestRow, PackagingRow, UomRow } from '../../db/schema/index.js';
import type {
  CatalogueKind,
  CatalogueRequestStatus,
  PortalType,
} from '../../shared/constants/constants.js';
import type { NewPackaging } from '../packaging/packaging.repository.js';
import type { NewUom } from '../uom/uom.repository.js';

/**
 * Data access for catalogue requests. The request belongs to the asking org, so the org-side reads
 * are scoped by `org_id`; the platform-side reads span every org, because the staff queue is one
 * queue for both catalogues.
 */

/**
 * A request with the names a screen shows beside it resolved server-side: the asking org, who
 * asked and through which face, who decided, and the code of whatever an approval created. All
 * LEFT-joined and nullable — the membership FKs are set-null, so a request outlives the people on
 * it, and only one of the two target joins can match.
 */
export type CatalogueRequestWithNames = CatalogueRequestRow & {
  orgName: string | null;
  requestedByName: string | null;
  requestedByPortalType: PortalType | null;
  reviewedByName: string | null;
  reviewedByPortalType: PortalType | null;
  uomCode: string | null;
  packagingCode: string | null;
};

export type NewCatalogueRequest = Pick<
  typeof catalogueRequests.$inferInsert,
  'kind' | 'orgId' | 'requestedByMembershipId' | 'name' | 'symbol' | 'category' | 'reason'
>;

/**
 * True when a write collided with the one-pending-request-per-name rule. Mapped so a second org
 * asking for something already awaiting a decision is told exactly that, not handed a 500.
 */
export const isPendingRequestClash = (err: unknown): boolean => {
  const pgError = pgErrorOf(err);
  return (
    pgError?.code === UNIQUE_VIOLATION &&
    pgError.constraint === 'uq_catalogue_requests_pending_name'
  );
};

/**
 * What a decision found once it held the row. The status is re-checked HERE, under the lock, and
 * not in the service: two staff members deciding the same request at once must not both succeed,
 * and only a check made while holding the row can promise that.
 */
export type CatalogueRequestDecision =
  | { outcome: 'not_found' }
  | { outcome: 'not_pending'; status: CatalogueRequestStatus }
  | { outcome: 'decided' };

/** What an approval creates, in the list the request names. */
export type ApprovalTarget =
  | { kind: 'uom'; values: NewUom }
  | { kind: 'packaging'; values: NewPackaging };

const requester = alias(memberships, 'requester_membership');
const requesterUser = alias(users, 'requester_user');
const reviewer = alias(memberships, 'reviewer_membership');
const reviewerUser = alias(users, 'reviewer_user');

/** The joined select every read shares, so the org list, the staff queue and a single request
 *  cannot come to describe the same row differently. */
const selectWithNames = (db: DbClient) =>
  db.orm
    .select({
      ...getTableColumns(catalogueRequests),
      orgName: organizations.name,
      requestedByName: requesterUser.fullName,
      requestedByPortalType: requester.portalType,
      reviewedByName: reviewerUser.fullName,
      reviewedByPortalType: reviewer.portalType,
      uomCode: globalUoms.code,
      packagingCode: globalPackagings.code,
    })
    .from(catalogueRequests)
    .leftJoin(organizations, eq(organizations.id, catalogueRequests.orgId))
    .leftJoin(requester, eq(requester.id, catalogueRequests.requestedByMembershipId))
    .leftJoin(requesterUser, eq(requesterUser.id, requester.userId))
    .leftJoin(reviewer, eq(reviewer.id, catalogueRequests.reviewedByMembershipId))
    .leftJoin(reviewerUser, eq(reviewerUser.id, reviewer.userId))
    .leftJoin(globalUoms, eq(globalUoms.id, catalogueRequests.uomId))
    .leftJoin(globalPackagings, eq(globalPackagings.id, catalogueRequests.packagingId));

/** Lock one request for a decision, inside the caller's transaction. */
const lockRequest = async (
  tx: DbClient,
  id: string,
): Promise<CatalogueRequestRow | undefined> => {
  const [row] = await tx.orm
    .select()
    .from(catalogueRequests)
    .where(eq(catalogueRequests.id, id))
    .limit(1)
    .for('update');
  return row;
};

export const createCatalogueRequestRepository = (db: DbClient) => ({
  create: async (values: NewCatalogueRequest): Promise<CatalogueRequestRow> => {
    const [row] = await db.orm.insert(catalogueRequests).values(values).returning();
    return row;
  },

  /** One request with its names. `orgId`, when given, scopes it to the asking org — an org reading
   *  another org's request gets nothing, the same answer as an id that does not exist. */
  findById: async (
    id: string,
    orgId?: string,
  ): Promise<CatalogueRequestWithNames | undefined> => {
    const [row] = await selectWithNames(db)
      .where(
        and(
          eq(catalogueRequests.id, id),
          orgId ? eq(catalogueRequests.orgId, orgId) : undefined,
        ),
      )
      .limit(1);
    return row;
  },

  /**
   * A page of requests. With `orgId` it is that org's own list; without it, the platform's queue
   * across every org. Either way PENDING first — those are the ones waiting on a decision — then
   * newest first.
   */
  list: async (opts: {
    orgId?: string;
    kind?: CatalogueKind;
    status?: CatalogueRequestStatus;
    limit: number;
    offset: number;
  }): Promise<{ rows: CatalogueRequestWithNames[]; total: number }> => {
    const scope = and(
      opts.orgId ? eq(catalogueRequests.orgId, opts.orgId) : undefined,
      opts.kind ? eq(catalogueRequests.kind, opts.kind) : undefined,
      opts.status ? eq(catalogueRequests.status, opts.status) : undefined,
    );

    const [rows, [{ total }]] = await Promise.all([
      selectWithNames(db)
        .where(scope)
        .orderBy(
          asc(sql`(${catalogueRequests.status} <> 'pending')`),
          desc(catalogueRequests.createdAt),
          // Unique tiebreaker, so offset paging cannot skip or repeat a row.
          desc(catalogueRequests.id),
        )
        .limit(opts.limit)
        .offset(opts.offset),
      db.orm
        .select({ total: sql<number>`count(*)::int` })
        .from(catalogueRequests)
        .where(scope),
    ]);

    return { rows, total };
  },

  /**
   * Approve: create the entry in the list the request names, and mark the request approved with
   * it, in ONE transaction. An approved request that names nothing, or one pointing at the wrong
   * list, are both states the table's CHECK would refuse anyway — this is what keeps the write
   * from ever trying.
   *
   * A uniqueness collision on the new entry (the name was taken since the request was filed) is
   * thrown as it is, for the service to name; the transaction rolls back and the request stays
   * pending, so staff can approve again with a correction.
   */
  approve: async (
    id: string,
    target: ApprovalTarget,
    reviewerMembershipId: string,
  ): Promise<CatalogueRequestDecision & { uom?: UomRow; packaging?: PackagingRow }> =>
    db.transaction(async (tx) => {
      const request = await lockRequest(tx, id);
      if (!request) return { outcome: 'not_found' };
      if (request.status !== 'pending') {
        return { outcome: 'not_pending', status: request.status };
      }

      const decided = {
        status: 'approved' as const,
        reviewedByMembershipId: reviewerMembershipId,
        reviewedAt: sql`now()`,
        updatedAt: sql`now()`,
      };

      if (target.kind === 'uom') {
        const [uom] = await tx.orm.insert(globalUoms).values(target.values).returning();
        await tx.orm
          .update(catalogueRequests)
          .set({ ...decided, uomId: uom.id })
          .where(eq(catalogueRequests.id, id));
        return { outcome: 'decided', uom };
      }

      const [packaging] = await tx.orm
        .insert(globalPackagings)
        .values(target.values)
        .returning();
      await tx.orm
        .update(catalogueRequests)
        .set({ ...decided, packagingId: packaging.id })
        .where(eq(catalogueRequests.id, id));
      return { outcome: 'decided', packaging };
    }),

  /** Reject with a reason the org is shown. Same lock-then-check as approve. */
  reject: async (
    id: string,
    rejectReason: string,
    reviewerMembershipId: string,
  ): Promise<CatalogueRequestDecision> =>
    db.transaction(async (tx) => {
      const request = await lockRequest(tx, id);
      if (!request) return { outcome: 'not_found' };
      if (request.status !== 'pending') {
        return { outcome: 'not_pending', status: request.status };
      }

      await tx.orm
        .update(catalogueRequests)
        .set({
          status: 'rejected',
          rejectReason,
          reviewedByMembershipId: reviewerMembershipId,
          reviewedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(catalogueRequests.id, id));

      return { outcome: 'decided' };
    }),
});

export type CatalogueRequestRepository = ReturnType<
  typeof createCatalogueRequestRepository
>;

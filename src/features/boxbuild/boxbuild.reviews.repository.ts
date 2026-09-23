import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildSectionChangeRequests,
  boxbuildSectionReviews,
  boxbuildSections,
  boxbuildSectionVendorSpecs,
  organizations,
} from '../../db/schema/index.js';
import type {
  BoxBuildChangeRequestStatus,
  BoxBuildSectionReviewStatus,
} from '../../shared/constants/constants.js';
import type { BoxBuildSectionKey } from './boxbuild-sections/index.js';

export type BoxBuildSectionReviewRow = typeof boxbuildSectionReviews.$inferSelect;
export type BoxBuildChangeRequestRow = typeof boxbuildSectionChangeRequests.$inferSelect;

/** A review joined to the section it is about — reviews are keyed by `section_id`, but every
 *  reader addresses a section by `(section, boardIndex)`, so the join travels with the row. */
export type BoxBuildSectionReviewWithAddressRow = BoxBuildSectionReviewRow & {
  section: BoxBuildSectionKey;
  boardIndex: number | null;
  sectionVersion: number;
};

/** The same, plus the reviewing vendor's org name — what the customer's per-vendor view
 *  needs to label each column without a second round-trip. */
export type BoxBuildSectionReviewWithVendorRow = BoxBuildSectionReviewWithAddressRow & {
  vendorName: string;
};

/** One section this vendor still owes an approval on, with the address every reader uses and the
 *  verdict it holds today — `null` when the vendor has never acted on it (`pending_review`). */
export type BoxBuildUnapprovedSectionRow = {
  sectionId: string;
  section: BoxBuildSectionKey;
  boardIndex: number | null;
  status: BoxBuildSectionReviewStatus | null;
};

/** Everything one verdict write carries. `rejectionNote` is always explicit: a status that is
 *  not `rejected` clears it, rather than leaving a stale note attached to a live section. */
export interface SaveReviewValues {
  sectionId: string;
  projectId: string;
  orgId: string;
  vendorOrgId: string;
  status: BoxBuildSectionReviewStatus;
  rejectionNote: string | null;
  membershipId: string;
}

const reviewSelection = {
  id: boxbuildSectionReviews.id,
  sectionId: boxbuildSectionReviews.sectionId,
  projectId: boxbuildSectionReviews.projectId,
  orgId: boxbuildSectionReviews.orgId,
  vendorOrgId: boxbuildSectionReviews.vendorOrgId,
  status: boxbuildSectionReviews.status,
  rejectionNote: boxbuildSectionReviews.rejectionNote,
  reviewedByMembershipId: boxbuildSectionReviews.reviewedByMembershipId,
  reviewedAt: boxbuildSectionReviews.reviewedAt,
  reviewedVersion: boxbuildSectionReviews.reviewedVersion,
  createdAt: boxbuildSectionReviews.createdAt,
  updatedAt: boxbuildSectionReviews.updatedAt,
  section: boxbuildSections.section,
  boardIndex: boxbuildSections.boardIndex,
  sectionVersion: boxbuildSections.version,
};

/**
 * The version of a section as ONE vendor reads it — its own copy's, else the original's — as a
 * subquery. Written into the same statement as the verdict rather than read first and passed in,
 * so a customer saving a copy between the read and the write cannot leave a verdict stamped with
 * a version it was not given against.
 */
const effectiveVersionSql = (
  vendorOrgId: string,
  sectionId: string,
) => sql<number>`coalesce(
  (select ${boxbuildSectionVendorSpecs.version} from ${boxbuildSectionVendorSpecs}
    where ${boxbuildSectionVendorSpecs.vendorOrgId} = ${vendorOrgId}
      and ${boxbuildSectionVendorSpecs.sectionId} = ${sectionId}),
  (select ${boxbuildSections.version} from ${boxbuildSections}
    where ${boxbuildSections.id} = ${sectionId}))`;

/**
 * Data access for the per-vendor requirement review: `boxbuild_section_reviews` and the
 * change requests hanging off them. The only place those two tables are touched.
 *
 * Rows are created on the first WRITE, never on a read. A section a vendor has not acted on
 * simply has no row, and every reader treats that absence as `pending_review` — so a GET
 * stays a GET, and adding a vendor (or a board) later needs no backfill.
 */
export const createBoxBuildReviewsRepository = (db: DbClient) => ({
  /** Every verdict ONE vendor holds on ONE project, with each section's address. */
  listByVendor: async (
    projectId: string,
    vendorOrgId: string,
  ): Promise<BoxBuildSectionReviewWithAddressRow[]> =>
    (await db.orm
      .select(reviewSelection)
      .from(boxbuildSectionReviews)
      .innerJoin(
        boxbuildSections,
        eq(boxbuildSections.id, boxbuildSectionReviews.sectionId),
      )
      .where(
        and(
          eq(boxbuildSectionReviews.projectId, projectId),
          eq(boxbuildSectionReviews.vendorOrgId, vendorOrgId),
        ),
      )) as BoxBuildSectionReviewWithAddressRow[],

  /** Every verdict EVERY vendor holds on one project (customer-scoped), each labelled with
   *  the vendor org that wrote it. Ordered by vendor so the caller can group in one pass. */
  listByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<BoxBuildSectionReviewWithVendorRow[]> =>
    (await db.orm
      .select({ ...reviewSelection, vendorName: organizations.name })
      .from(boxbuildSectionReviews)
      .innerJoin(
        boxbuildSections,
        eq(boxbuildSections.id, boxbuildSectionReviews.sectionId),
      )
      .innerJoin(organizations, eq(organizations.id, boxbuildSectionReviews.vendorOrgId))
      .where(
        and(
          eq(boxbuildSectionReviews.projectId, projectId),
          eq(boxbuildSectionReviews.orgId, orgId),
        ),
      )
      .orderBy(organizations.name)) as BoxBuildSectionReviewWithVendorRow[],

  /** One vendor's verdict on one section, or undefined when it has never acted on it. */
  findByVendorSection: async (
    vendorOrgId: string,
    sectionId: string,
  ): Promise<BoxBuildSectionReviewRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildSectionReviews)
      .where(
        and(
          eq(boxbuildSectionReviews.vendorOrgId, vendorOrgId),
          eq(boxbuildSectionReviews.sectionId, sectionId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Whether ANY vendor is currently asking the customer to change this section — the one
   * thing that reopens a section for editing after requirements were submitted. Returns the
   * asking vendor org ids so the caller can say who, not just that someone did.
   */
  findReopeningVendorIds: async (sectionId: string): Promise<string[]> => {
    const rows = await db.orm
      .select({ vendorOrgId: boxbuildSectionReviews.vendorOrgId })
      .from(boxbuildSectionReviews)
      .where(
        and(
          eq(boxbuildSectionReviews.sectionId, sectionId),
          inArray(boxbuildSectionReviews.status, ['changes_requested', 'rejected']),
        ),
      );
    return rows.map((row) => row.vendorOrgId);
  },

  /**
   * Every section of the project this vendor has NOT approved against the spec it is currently
   * looking at — the gate on sending a quote and on committing to a PO/PI.
   *
   * Three ways a section lands here, in the `where` below: no verdict at all (a missing row IS
   * `pending_review`), a verdict that is not `approved`, or an approval stamped against a version
   * the spec has since moved past. That last arm is why this REPLACES the old stale-verdict count:
   * "approved at the current version" is strictly stronger than "not stale", so one read answers
   * both questions.
   *
   * `IS DISTINCT FROM` rather than `<`, so a copy that later goes away cannot hide a change and a
   * legacy NULL stamp reads as unapproved rather than as current. Addresses come back with the
   * rows so the caller can name what is missing instead of only counting it.
   */
  listUnapprovedSections: async (
    customerOrgId: string,
    projectId: string,
    vendorOrgId: string,
  ): Promise<BoxBuildUnapprovedSectionRow[]> =>
    (await db.orm
      .select({
        sectionId: boxbuildSections.id,
        section: boxbuildSections.section,
        boardIndex: boxbuildSections.boardIndex,
        status: boxbuildSectionReviews.status,
      })
      .from(boxbuildSections)
      .leftJoin(
        boxbuildSectionVendorSpecs,
        and(
          eq(boxbuildSectionVendorSpecs.sectionId, boxbuildSections.id),
          eq(boxbuildSectionVendorSpecs.vendorOrgId, vendorOrgId),
        ),
      )
      .leftJoin(
        boxbuildSectionReviews,
        and(
          eq(boxbuildSectionReviews.sectionId, boxbuildSections.id),
          eq(boxbuildSectionReviews.vendorOrgId, vendorOrgId),
        ),
      )
      .where(
        and(
          eq(boxbuildSections.projectId, projectId),
          eq(boxbuildSections.orgId, customerOrgId),
          sql`(
            ${boxbuildSectionReviews.id} is null
            or ${boxbuildSectionReviews.status} <> 'approved'
            or ${boxbuildSectionReviews.reviewedVersion} is distinct from coalesce(${boxbuildSectionVendorSpecs.version}, ${boxbuildSections.version})
          )`,
        ),
      )) as BoxBuildUnapprovedSectionRow[],

  /**
   * Write one vendor's verdict on one section, creating the row if this is their first
   * action on it. `reviewed_at` moves with every write because every write here IS a
   * review decision — unlike `updated_at`, which a change-request edit also touches.
   */
  upsertReview: async (values: SaveReviewValues): Promise<BoxBuildSectionReviewRow> => {
    const [row] = await db.orm
      .insert(boxbuildSectionReviews)
      .values({
        sectionId: values.sectionId,
        projectId: values.projectId,
        orgId: values.orgId,
        vendorOrgId: values.vendorOrgId,
        status: values.status,
        rejectionNote: values.rejectionNote,
        reviewedByMembershipId: values.membershipId,
        reviewedAt: new Date(),
        reviewedVersion: effectiveVersionSql(values.vendorOrgId, values.sectionId),
      })
      .onConflictDoUpdate({
        target: [boxbuildSectionReviews.vendorOrgId, boxbuildSectionReviews.sectionId],
        set: {
          status: values.status,
          rejectionNote: values.rejectionNote,
          reviewedByMembershipId: values.membershipId,
          reviewedAt: new Date(),
          reviewedVersion: effectiveVersionSql(values.vendorOrgId, values.sectionId),
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },

  /**
   * Set the same verdict on EVERY saved section of a project, in one transaction — the
   * "Approve all" / "Send all back" buttons.
   *
   * The section ids are read and then written back as explicit values rather than driven by
   * an `INSERT ... SELECT`: a project owes at most a dozen sections, and spelling the rows
   * out keeps the upsert's conflict target the same one `upsertReview` names, so the two
   * paths cannot drift into disagreeing about what a duplicate is.
   */
  setStatusForEverySection: async (
    values: Omit<SaveReviewValues, 'sectionId'>,
  ): Promise<number> =>
    db.transaction(async (tx) => {
      // Each section's version as THIS vendor reads it, so every row is stamped with the version
      // it is being reviewed against — a copy's for a section the vendor has its own copy of.
      const sections = await tx.orm
        .select({
          id: boxbuildSections.id,
          version: sql<number>`coalesce(${boxbuildSectionVendorSpecs.version}, ${boxbuildSections.version})`,
        })
        .from(boxbuildSections)
        .leftJoin(
          boxbuildSectionVendorSpecs,
          and(
            eq(boxbuildSectionVendorSpecs.sectionId, boxbuildSections.id),
            eq(boxbuildSectionVendorSpecs.vendorOrgId, values.vendorOrgId),
          ),
        )
        .where(
          and(
            eq(boxbuildSections.projectId, values.projectId),
            eq(boxbuildSections.orgId, values.orgId),
          ),
        );
      if (sections.length === 0) return 0;

      const now = new Date();
      await tx.orm
        .insert(boxbuildSectionReviews)
        .values(
          sections.map((section) => ({
            sectionId: section.id,
            projectId: values.projectId,
            orgId: values.orgId,
            vendorOrgId: values.vendorOrgId,
            status: values.status,
            rejectionNote: values.rejectionNote,
            reviewedByMembershipId: values.membershipId,
            reviewedAt: now,
            reviewedVersion: section.version,
          })),
        )
        .onConflictDoUpdate({
          target: [boxbuildSectionReviews.vendorOrgId, boxbuildSectionReviews.sectionId],
          set: {
            status: values.status,
            rejectionNote: values.rejectionNote,
            reviewedByMembershipId: values.membershipId,
            reviewedAt: now,
            // Per row: a multi-row upsert carries each row's own version in `excluded`.
            reviewedVersion: sql`excluded.reviewed_version`,
            updatedAt: now,
          },
        });

      return sections.length;
    }),

  /** Every change request on the given reviews, oldest first — the order they were asked in
   *  is the order the customer works through them. Empty input short-circuits. */
  listChangeRequests: async (
    reviewIds: readonly string[],
  ): Promise<BoxBuildChangeRequestRow[]> => {
    if (reviewIds.length === 0) return [];
    return db.orm
      .select()
      .from(boxbuildSectionChangeRequests)
      .where(inArray(boxbuildSectionChangeRequests.reviewId, [...reviewIds]))
      .orderBy(boxbuildSectionChangeRequests.createdAt);
  },

  /** How many requests this review carries in total, and how many are still `open` — the
   *  two counts the service needs to bound the list and to gate approving the section. */
  countChangeRequests: async (
    reviewId: string,
  ): Promise<{ total: number; open: number }> => {
    const [row] = await db.orm
      .select({
        total: sql<number>`count(*)::int`,
        open: sql<number>`count(*) filter (where ${boxbuildSectionChangeRequests.status} = 'open')::int`,
      })
      .from(boxbuildSectionChangeRequests)
      .where(eq(boxbuildSectionChangeRequests.reviewId, reviewId));
    return row ?? { total: 0, open: 0 };
  },

  /**
   * Ask the customer for one change: move the section to `changes_requested` AND record the
   * ask, in ONE transaction.
   *
   * Both halves or neither. A status without its note is a section the customer is told to
   * fix with nothing saying what to fix; a note without the status is an ask that never
   * reaches them, because the customer's editor unlocks on the status. Either outcome alone
   * is worse than the call failing.
   */
  requestChanges: async (
    values: SaveReviewValues & { note: string },
  ): Promise<{
    review: BoxBuildSectionReviewRow;
    changeRequest: BoxBuildChangeRequestRow;
  }> =>
    db.transaction(async (tx) => {
      const now = new Date();
      const [review] = await tx.orm
        .insert(boxbuildSectionReviews)
        .values({
          sectionId: values.sectionId,
          projectId: values.projectId,
          orgId: values.orgId,
          vendorOrgId: values.vendorOrgId,
          status: values.status,
          rejectionNote: values.rejectionNote,
          reviewedByMembershipId: values.membershipId,
          reviewedAt: now,
          reviewedVersion: effectiveVersionSql(values.vendorOrgId, values.sectionId),
        })
        .onConflictDoUpdate({
          target: [boxbuildSectionReviews.vendorOrgId, boxbuildSectionReviews.sectionId],
          set: {
            status: values.status,
            rejectionNote: values.rejectionNote,
            reviewedByMembershipId: values.membershipId,
            reviewedAt: now,
            reviewedVersion: effectiveVersionSql(values.vendorOrgId, values.sectionId),
            updatedAt: now,
          },
        })
        .returning();

      const [changeRequest] = await tx.orm
        .insert(boxbuildSectionChangeRequests)
        .values({
          reviewId: review.id,
          note: values.note,
          createdByMembershipId: values.membershipId,
          updatedByMembershipId: values.membershipId,
        })
        .returning();

      return { review, changeRequest };
    }),

  /**
   * Edit one change request. Scoped by `reviewId` as well as its own id, so a vendor can
   * only ever reach a request hanging off a review the caller already resolved as theirs —
   * the id alone would be a cross-vendor handle. Undefined when no such row.
   */
  updateChangeRequest: async (
    reviewId: string,
    requestId: string,
    patch: { note?: string; status?: BoxBuildChangeRequestStatus },
    membershipId: string,
  ): Promise<BoxBuildChangeRequestRow | undefined> => {
    const rows = await db.orm
      .update(boxbuildSectionChangeRequests)
      .set({
        ...(patch.note !== undefined ? { note: patch.note } : {}),
        ...(patch.status !== undefined ? { status: patch.status } : {}),
        updatedByMembershipId: membershipId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(boxbuildSectionChangeRequests.id, requestId),
          eq(boxbuildSectionChangeRequests.reviewId, reviewId),
        ),
      )
      .returning();
    return rows[0];
  },

  /** Drop one change request. Same `reviewId` scoping as the update; reports whether a row
   *  was there, so the caller can 404 rather than pretend a no-op succeeded. */
  deleteChangeRequest: async (reviewId: string, requestId: string): Promise<boolean> => {
    const rows = await db.orm
      .delete(boxbuildSectionChangeRequests)
      .where(
        and(
          eq(boxbuildSectionChangeRequests.id, requestId),
          eq(boxbuildSectionChangeRequests.reviewId, reviewId),
        ),
      )
      .returning({ id: boxbuildSectionChangeRequests.id });
    return rows.length > 0;
  },
});

export type BoxBuildReviewsRepository = ReturnType<
  typeof createBoxBuildReviewsRepository
>;

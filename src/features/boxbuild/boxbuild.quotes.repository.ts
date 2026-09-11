import { and, desc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildProjects,
  boxbuildQuoteLines,
  boxbuildQuoteOffers,
  boxbuildQuoteOrgSelections,
  boxbuildQuotes,
  memberships,
  organizations,
  users,
  type BoxBuildQuoteLineRow,
  type BoxBuildQuoteOfferRow,
  type BoxBuildQuoteOrgSelectionRow,
} from '../../db/schema/index.js';

/** An offer row with the quoting org's name and the author's name (via membership -> user).
 *  `memberName` is null when the author's membership is gone or their name is unset. */
export type BoxBuildQuoteOfferWithMemberRow = BoxBuildQuoteOfferRow & {
  orgName: string;
  memberName: string | null;
};

/** What the vendor quote paths need to know about the project being priced. */
export interface BoxBuildQuoteProject {
  id: string;
  orgId: string;
  phase: string;
  totalUnits: number;
  boardsCount: number;
}

/** Everything the create path writes for a new offer header. */
export interface NewBoxBuildQuoteOffer {
  customerOrgId: string;
  projectId: string;
  quotedByOrgId: string;
  membershipId: string;
  currency: string;
  taxRateBps: number;
  note: string | null;
  totalUnits: number;
  boardsCount: number;
}

/** Offers joined to the quoting org's name and the author's name — the shape both the list and
 *  the single-offer read return, so the two cannot drift. */
const selectOffersWithMember = (db: DbClient) =>
  db.orm
    .select({
      ...getTableColumns(boxbuildQuoteOffers),
      orgName: organizations.name,
      memberName: users.fullName,
    })
    .from(boxbuildQuoteOffers)
    .innerJoin(organizations, eq(organizations.id, boxbuildQuoteOffers.quotedByOrgId))
    .leftJoin(memberships, eq(memberships.id, boxbuildQuoteOffers.quotedByMembershipId))
    .leftJoin(users, eq(users.id, memberships.userId));

/**
 * Box build quote data access — the only place the quote tables are touched. Project reads are
 * scoped by the CUSTOMER org; offer reads by (project, quoting org), so a vendor reaches only
 * its own offers.
 */
export const createBoxBuildQuotesRepository = (db: DbClient) => ({
  /** The box build project IF this customer org owns it. Undefined for another org's project or
   *  for a project of any other kind — the RFQ share proves access, not that it is a box build. */
  findProject: async (
    customerOrgId: string,
    projectId: string,
  ): Promise<BoxBuildQuoteProject | undefined> => {
    const rows = await db.orm
      .select({
        id: boxbuildProjects.id,
        orgId: boxbuildProjects.orgId,
        phase: boxbuildProjects.phase,
        totalUnits: boxbuildProjects.totalUnits,
        boardsCount: boxbuildProjects.boardsCount,
      })
      .from(boxbuildProjects)
      .where(
        and(
          eq(boxbuildProjects.id, projectId),
          eq(boxbuildProjects.orgId, customerOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Get-or-create the project's quote sheet, then insert the member's offer header — one
   * transaction, so a sheet never exists half-made.
   *
   * Returns undefined when this member already has an offer on the sheet. The unique
   * (sheet, member) index makes the second insert a no-op rather than a 23505, which also closes
   * the race of one person submitting twice at once. Totals start at zero: no category is
   * priced yet, and `total = subtotal + tax` holds at 0 + 0.
   */
  createOffer: async (
    values: NewBoxBuildQuoteOffer,
  ): Promise<BoxBuildQuoteOfferRow | undefined> =>
    db.transaction(async (tx) => {
      // `uq_boxbuild_quotes_project` closes the concurrent-create race on the sheet itself: a
      // loser's insert no-ops and reads the existing row.
      const [created] = await tx.orm
        .insert(boxbuildQuotes)
        .values({ projectId: values.projectId, orgId: values.customerOrgId })
        .onConflictDoNothing({ target: boxbuildQuotes.projectId })
        .returning({ id: boxbuildQuotes.id });
      const sheet =
        created ??
        (
          await tx.orm
            .select({ id: boxbuildQuotes.id })
            .from(boxbuildQuotes)
            .where(
              and(
                eq(boxbuildQuotes.projectId, values.projectId),
                eq(boxbuildQuotes.orgId, values.customerOrgId),
              ),
            )
            .limit(1)
        )[0];
      // Unreachable while the service has just proved the project belongs to this customer:
      // the insert either created the sheet or conflicted with one under the same project.
      if (!sheet) throw new Error('box build quote sheet missing after get-or-create');

      const [offer] = await tx.orm
        .insert(boxbuildQuoteOffers)
        .values({
          boxbuildQuoteId: sheet.id,
          projectId: values.projectId,
          orgId: values.customerOrgId,
          quotedByOrgId: values.quotedByOrgId,
          quotedByMembershipId: values.membershipId,
          currency: values.currency,
          totalUnits: values.totalUnits,
          boardsCount: values.boardsCount,
          subtotalAmount: '0.00',
          taxRateBps: values.taxRateBps,
          taxAmount: '0.00',
          totalAmount: '0.00',
          note: values.note,
        })
        .onConflictDoNothing({
          target: [
            boxbuildQuoteOffers.boxbuildQuoteId,
            boxbuildQuoteOffers.quotedByMembershipId,
          ],
        })
        .returning();
      return offer;
    }),

  /** One offer with the org and author names — what the create path returns. */
  findOfferWithMember: async (
    offerId: string,
  ): Promise<BoxBuildQuoteOfferWithMemberRow | undefined> => {
    const rows = await selectOffersWithMember(db)
      .where(eq(boxbuildQuoteOffers.id, offerId))
      .limit(1);
    return rows[0];
  },

  /** Every offer `quotedByOrgId` authored on this project — its team's quotes plus the owner's —
   *  newest first (id tiebreaker for a stable order), with the author's name joined in. */
  listOffersByOrg: async (
    projectId: string,
    quotedByOrgId: string,
  ): Promise<BoxBuildQuoteOfferWithMemberRow[]> =>
    selectOffersWithMember(db)
      .where(
        and(
          eq(boxbuildQuoteOffers.projectId, projectId),
          eq(boxbuildQuoteOffers.quotedByOrgId, quotedByOrgId),
        ),
      )
      .orderBy(desc(boxbuildQuoteOffers.createdAt), desc(boxbuildQuoteOffers.id)),

  /**
   * The saved lines of the given offers, in no particular order (the DTO sorts them).
   *
   * Lines carry no `org_id` — they reach their tenant through the offer — so this is only ever
   * called with offer ids the caller has already scoped to one (project, quoting org).
   */
  listLinesByOfferIds: async (offerIds: string[]): Promise<BoxBuildQuoteLineRow[]> => {
    // An empty IN list is an invalid query, and there is nothing to read anyway.
    if (offerIds.length === 0) return [];
    return db.orm
      .select()
      .from(boxbuildQuoteLines)
      .where(inArray(boxbuildQuoteLines.offerId, offerIds));
  },

  /** The org's forwarded pick on this project, if any — at most one per (project, org). */
  findOrgSelectionByOrg: async (
    projectId: string,
    quotedByOrgId: string,
  ): Promise<BoxBuildQuoteOrgSelectionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildQuoteOrgSelections)
      .where(
        and(
          eq(boxbuildQuoteOrgSelections.projectId, projectId),
          eq(boxbuildQuoteOrgSelections.quotedByOrgId, quotedByOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },
});

export type BoxBuildQuotesRepository = ReturnType<typeof createBoxBuildQuotesRepository>;

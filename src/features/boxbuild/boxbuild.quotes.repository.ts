import { and, asc, desc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  boxbuildProjects,
  boxbuildQuoteLines,
  boxbuildQuoteOffers,
  boxbuildQuoteOrgSelections,
  boxbuildQuotes,
  globalPackagings,
  globalUoms,
  memberships,
  organizations,
  users,
  type BoxBuildClientTerms,
  type BoxBuildQuoteLineRow,
  type BoxBuildQuoteOfferRow,
  type BoxBuildQuoteOrgSelectionRow,
  type QuoteCostLine,
  type QuotePackagingSnapshot,
  type QuoteUomSnapshot,
} from '../../db/schema/index.js';
import type { BoxBuildLineKind } from '../../shared/constants/constants.js';
import {
  createPoPiRepository,
  lockProjectCommercials,
} from '../po-pi/po-pi.repository.js';
import { setRecipientStatusTx } from '../rfq/rfq.repository.js';
import {
  createBoxBuildReviewsRepository,
  type BoxBuildUnapprovedSectionRow,
} from './boxbuild.reviews.repository.js';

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
  // What the offer must price: all eight categories, or a sourcing project's opened stages.
  engagementMode: string | null;
  sourcingSections: string[];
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

/** A partial edit of the offer header. An absent field is left as it is; `note: null` clears it. */
export interface UpdateBoxBuildQuoteOfferValues {
  currency?: string;
  taxRateBps?: number;
  note?: string | null;
}

/** One priced category, ready to write. Every amount is already derived by the pricing module. */
export interface SaveBoxBuildQuoteLineValues {
  offerId: string;
  lineKind: BoxBuildLineKind;
  totalSourcedCost: string;
  totalLandedCost: string;
  totalMargin: string;
  totalQuotedAmount: string;
  costBreakdown: QuoteCostLine[] | null;
  note: string | null;
}

/** Where a locked offer stands, for the service to decide whether it may still be edited. */
export interface LockedOfferState {
  offer: BoxBuildQuoteOfferRow;
  forwarded: boolean;
  accepted: boolean;
}

/** The offer's derived totals. */
export interface SheetTotals {
  subtotalAmount: string;
  taxAmount: string;
  totalAmount: string;
}

/**
 * The service's rules for an edit, applied inside the edit's transaction once the offer row is
 * locked: `assertEditable` decides whether a forwarded or accepted offer may change, and
 * `priceSheet` derives the totals from the saved line totals. Either may throw, which rolls the
 * whole edit back.
 */
export interface OfferEditRules {
  assertEditable: (state: LockedOfferState) => void;
  priceSheet: (lineTotals: string[], taxRateBps: number) => SheetTotals;
}

/** A forward (`offerId` set) or a withdraw (`offerId` null) of the org's pick on a project, with
 *  the RFQ status the service decided it means. */
export interface BoxBuildForwardValues {
  projectId: string;
  customerOrgId: string;
  quotedByOrgId: string;
  membershipId: string;
  offerId: string | null;
  recipientStatus: 'submitted' | 'pending';
}

/** Where the org's forward stands once the sheet is locked. */
export interface LockedForwardState {
  forwardedOfferId: string | null;
  accepted: boolean;
}

/**
 * The service's rules for a forward or withdraw, applied under the sheet's row lock:
 * `assertChangeable` decides whether the org's pick may move at all, `assertForwardable`
 * whether the offer being forwarded is complete, and `assertRequirementsApproved` whether the org
 * has approved every section it is about to quote. Any may throw, which rolls the change back.
 *
 * The last two run only when FORWARDING. A withdraw reduces the org's commitment — it takes a
 * quote off the customer's table — so gating it would strand an un-approved quote where the
 * customer can still accept it, and freeze the offer besides (a forwarded offer is locked against
 * edits until it is withdrawn).
 *
 * `assertRequirementsApproved` is read HERE, under the sheet lock, rather than before the
 * transaction: a customer answering one of this org's change requests takes that same lock, so a
 * check made outside it could pass a moment before the answer lands and let a quote go out against
 * a spec the org has not re-approved.
 */
export interface ForwardRules {
  assertChangeable: (state: LockedForwardState) => void;
  assertForwardable: (savedLineKinds: BoxBuildLineKind[]) => void;
  assertRequirementsApproved: (unapproved: BoxBuildUnapprovedSectionRow[]) => void;
}

/** A forwarded offer as the customer's compare list reads it: the offer, the vendor org's
 *  selection that forwards it, and the quoting org's name. */
export type BoxBuildCustomerQuoteRow = BoxBuildQuoteOfferRow & {
  selectionId: string;
  orgName: string;
};

/** The service's rules for an accept, applied under the project's commercial lock and the sheet's
 *  row lock. Either may throw, which rolls the accept back. `assertNotLocked` runs for a clear as
 *  well as an accept — an agreement freezes both — while `assertAcceptable` runs only when a
 *  selection is being accepted. */
export interface AcceptRules {
  assertNotLocked: (hasActiveAgreement: boolean) => void;
  assertAcceptable: (selection: { selectedOfferId: string | null }) => void;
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
 * Lock an offer row for an edit and work out where it stands. Undefined if the offer is gone.
 *
 * Every edit of an offer — a category or the header — takes this lock first. Two edits of the
 * same offer would otherwise each total the lines they can see, and the later write would drop
 * the other's change from the totals. It also serialises an edit with a forward of the same
 * offer, which is why the forwarded / accepted state is read here, after the lock, rather than
 * before the transaction. Must run inside a transaction, or the lock is released as it is taken.
 */
const lockOffer = async (
  tx: DbClient,
  offerId: string,
): Promise<LockedOfferState | undefined> => {
  const [offer] = await tx.orm
    .select()
    .from(boxbuildQuoteOffers)
    .where(eq(boxbuildQuoteOffers.id, offerId))
    .for('update');
  if (!offer) return undefined;

  // Forwarded = this org's pick on the sheet is this offer. Accepted = the customer's accept
  // points at that same pick.
  const [selection] = await tx.orm
    .select({
      id: boxbuildQuoteOrgSelections.id,
      selectedOfferId: boxbuildQuoteOrgSelections.selectedOfferId,
    })
    .from(boxbuildQuoteOrgSelections)
    .where(
      and(
        eq(boxbuildQuoteOrgSelections.boxbuildQuoteId, offer.boxbuildQuoteId),
        eq(boxbuildQuoteOrgSelections.quotedByOrgId, offer.quotedByOrgId),
      ),
    )
    .limit(1);
  const forwarded = selection?.selectedOfferId === offer.id;
  let accepted = false;
  if (forwarded && selection) {
    const [sheet] = await tx.orm
      .select({ acceptedOrgSelectionId: boxbuildQuotes.acceptedOrgSelectionId })
      .from(boxbuildQuotes)
      .where(eq(boxbuildQuotes.id, offer.boxbuildQuoteId))
      .limit(1);
    accepted = sheet?.acceptedOrgSelectionId === selection.id;
  }
  return { offer, forwarded, accepted };
};

/** The service's rule for a customer withdrawing one vendor's forward, applied under the sheet's
 *  row lock so a vendor cannot forward between the check and the withdraw. May throw, which rolls
 *  the whole surrounding transaction back. */
export interface WithdrawForwardRules {
  assertMayWithdraw: (hadLiveForward: boolean) => void;
}

/**
 * Withdraw ONE vendor org's forwarded offer on the customer's behalf and put its RFQ status back
 * to `pending` — the effect of the vendor withdrawing it themselves. Returns whether there was a
 * live forward to withdraw.
 *
 * Used when the customer changes a vendor's spec: a quote priced against the old spec must not
 * stay on the table. Only that vendor's forward moves; every other vendor's quote was priced
 * against a spec that did not change for them.
 *
 * Locks the quote SHEET first, the same lock a vendor's own forward or withdraw takes, so the two
 * cannot interleave. Must run inside a transaction that already holds the project's commercial
 * lock: that is what keeps a customer's accept out, and it is why this does not re-check for an
 * accepted quote — the caller refused one before getting here.
 */
export const withdrawForwardTx = async (
  tx: DbClient,
  values: { projectId: string; customerOrgId: string; vendorOrgId: string },
  rules: WithdrawForwardRules,
): Promise<boolean> => {
  const [sheet] = await tx.orm
    .select({ id: boxbuildQuotes.id })
    .from(boxbuildQuotes)
    .where(
      and(
        eq(boxbuildQuotes.projectId, values.projectId),
        eq(boxbuildQuotes.orgId, values.customerOrgId),
      ),
    )
    .for('update');
  // No sheet: nobody has ever offered on this project, so there is nothing to withdraw.
  if (!sheet) {
    rules.assertMayWithdraw(false);
    return false;
  }

  const [selection] = await tx.orm
    .select({
      id: boxbuildQuoteOrgSelections.id,
      selectedOfferId: boxbuildQuoteOrgSelections.selectedOfferId,
    })
    .from(boxbuildQuoteOrgSelections)
    .where(
      and(
        eq(boxbuildQuoteOrgSelections.boxbuildQuoteId, sheet.id),
        eq(boxbuildQuoteOrgSelections.quotedByOrgId, values.vendorOrgId),
      ),
    )
    .limit(1);

  const hadLiveForward = selection?.selectedOfferId != null;
  rules.assertMayWithdraw(hadLiveForward);
  if (!selection || !hadLiveForward) return false;

  await tx.orm
    .update(boxbuildQuoteOrgSelections)
    .set({ selectedOfferId: null, updatedAt: new Date() })
    .where(eq(boxbuildQuoteOrgSelections.id, selection.id));
  await setRecipientStatusTx(tx, values.projectId, values.vendorOrgId, 'pending');
  return true;
};

/** The total of every category saved on an offer — what its sheet totals derive from. */
const savedLineTotals = async (tx: DbClient, offerId: string): Promise<string[]> => {
  const rows = await tx.orm
    .select({ totalQuotedAmount: boxbuildQuoteLines.totalQuotedAmount })
    .from(boxbuildQuoteLines)
    .where(eq(boxbuildQuoteLines.offerId, offerId));
  return rows.map((row) => row.totalQuotedAmount);
};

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
        engagementMode: boxbuildProjects.engagementMode,
        sourcingSections: boxbuildProjects.sourcingSections,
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

  /** An offer IF it is on this project and authored by this quoting org — undefined for any
   *  other org's offer, so a vendor cannot even learn that it exists. */
  findOwnOffer: async (
    offerId: string,
    projectId: string,
    quotedByOrgId: string,
  ): Promise<BoxBuildQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(boxbuildQuoteOffers)
      .where(
        and(
          eq(boxbuildQuoteOffers.id, offerId),
          eq(boxbuildQuoteOffers.projectId, projectId),
          eq(boxbuildQuoteOffers.quotedByOrgId, quotedByOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Edit the offer header and re-derive its totals, in one transaction with the offer row locked
   * (see `lockOffer`).
   *
   * The totals are re-derived on every header edit, not only when the tax rate is in the body:
   * the write is then one shape whatever was sent, and a sheet can never be left carrying a tax
   * worked out at a rate it no longer has. Returns undefined if the offer disappeared under the
   * lock.
   */
  updateOffer: async (
    offerId: string,
    values: UpdateBoxBuildQuoteOfferValues,
    rules: OfferEditRules,
  ): Promise<BoxBuildQuoteOfferRow | undefined> =>
    db.transaction(async (tx) => {
      const state = await lockOffer(tx, offerId);
      if (!state) return undefined;
      rules.assertEditable(state);

      const totals = rules.priceSheet(
        await savedLineTotals(tx, offerId),
        values.taxRateBps ?? state.offer.taxRateBps,
      );

      const [updated] = await tx.orm
        .update(boxbuildQuoteOffers)
        .set({
          ...values,
          ...totals,
          // Costing client terms are money in the offer's currency; a new currency leaves them
          // describing prices the offer no longer quotes, so the offer reads as hand-priced. The
          // same currency sent again changes nothing and keeps them.
          ...(values.currency !== undefined && values.currency !== state.offer.currency
            ? { clientTerms: null }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(boxbuildQuoteOffers.id, offerId))
        .returning();
      return updated;
    }),

  /**
   * Save one category and re-derive the offer's totals, in one transaction with the offer row
   * locked (see `lockOffer`). Returns undefined if the offer disappeared under the lock.
   */
  saveLine: async (
    values: SaveBoxBuildQuoteLineValues,
    rules: OfferEditRules,
  ): Promise<{ created: boolean } | undefined> =>
    db.transaction(async (tx) => {
      const state = await lockOffer(tx, values.offerId);
      if (!state) return undefined;
      rules.assertEditable(state);

      const existing = await tx.orm
        .select({ id: boxbuildQuoteLines.id })
        .from(boxbuildQuoteLines)
        .where(
          and(
            eq(boxbuildQuoteLines.offerId, values.offerId),
            eq(boxbuildQuoteLines.lineKind, values.lineKind),
          ),
        )
        .limit(1);

      const line = {
        totalSourcedCost: values.totalSourcedCost,
        totalLandedCost: values.totalLandedCost,
        totalMargin: values.totalMargin,
        totalQuotedAmount: values.totalQuotedAmount,
        costBreakdown: values.costBreakdown,
        note: values.note,
      };
      // A category is written whole: a re-save replaces every field, so a sub-line the vendor
      // removed does not survive in the stored working.
      await tx.orm
        .insert(boxbuildQuoteLines)
        .values({ offerId: values.offerId, lineKind: values.lineKind, ...line })
        .onConflictDoUpdate({
          target: [boxbuildQuoteLines.offerId, boxbuildQuoteLines.lineKind],
          set: { ...line, updatedAt: new Date() },
        });

      const totals = rules.priceSheet(
        await savedLineTotals(tx, values.offerId),
        state.offer.taxRateBps,
      );

      // A category saved by hand means the lines are no longer the ones the costing client
      // terms were written beside, so the terms go: the customer must never see per-SKU prices
      // that disagree with the lines. A costing send writes its terms after its last line.
      await tx.orm
        .update(boxbuildQuoteOffers)
        .set({ ...totals, clientTerms: null, updatedAt: new Date() })
        .where(eq(boxbuildQuoteOffers.id, values.offerId));

      return { created: existing.length === 0 };
    }),

  /**
   * Store the client terms of an offer just written from costing sheets. Runs inside the send's
   * transaction, after the last line is saved (saving a line clears them) and while the offer row
   * is still locked by those saves — so no edit can land between the lines and their terms.
   */
  setClientTerms: async (offerId: string, terms: BoxBuildClientTerms): Promise<void> => {
    await db.orm
      .update(boxbuildQuoteOffers)
      .set({ clientTerms: terms, updatedAt: new Date() })
      .where(eq(boxbuildQuoteOffers.id, offerId));
  },

  /** One offer with the org and author names — what the create and edit paths return. */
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
    /*
     * ORDERED, and the PO/PI document depends on it.
     *
     * The printed sheet groups box build's sub-lines under a heading per `line_kind`, and it does
     * that by comparing each row against the one before rather than grouping first — which is
     * only correct if the rows arrive together. Without an `order by`, Postgres owes no order at
     * all: it happened to return them grouped, and could stop doing so after an update or a plan
     * change. The headings would then repeat mid-table.
     *
     * It also keeps a re-render stable. Line order feeds `hashDocumentModel`, so a shuffle marks
     * every stored PDF stale and regenerates it for no reason.
     */
    return db.orm
      .select()
      .from(boxbuildQuoteLines)
      .where(inArray(boxbuildQuoteLines.offerId, offerIds))
      .orderBy(asc(boxbuildQuoteLines.offerId), asc(boxbuildQuoteLines.lineKind));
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

  /**
   * Point the org's forward at `offerId`, or clear it with null, and move the org's RFQ status to
   * match — one transaction, so a forward never lands with the recipient still reading pending,
   * or the reverse.
   *
   * Locks the quote SHEET first, then, when forwarding, the OFFER. The sheet lock serialises two
   * owners forwarding at once and, once the customer can accept, a forward with an accept. The
   * offer lock is the one every edit takes (`lockOffer`): an edit in flight finishes before the
   * forward reads the saved categories, and an edit arriving after it sees the offer forwarded
   * and is refused. Always sheet then offer, and no edit locks the sheet, so the two paths cannot
   * deadlock.
   *
   * Returns the offer forwarded before (null if none), or undefined when `offerId` is not this
   * org's offer on this project. A withdraw with nothing forwarded writes no selection row but
   * still sets the RFQ status back, which keeps the call idempotent.
   */
  setForwardedOffer: async (
    values: BoxBuildForwardValues,
    rules: ForwardRules,
  ): Promise<{ previousOfferId: string | null } | undefined> =>
    db.transaction(async (tx) => {
      const [sheet] = await tx.orm
        .select({
          id: boxbuildQuotes.id,
          acceptedOrgSelectionId: boxbuildQuotes.acceptedOrgSelectionId,
        })
        .from(boxbuildQuotes)
        .where(
          and(
            eq(boxbuildQuotes.projectId, values.projectId),
            eq(boxbuildQuotes.orgId, values.customerOrgId),
          ),
        )
        .for('update');

      // No sheet: nobody has ever created an offer here, so there is nothing to forward and
      // nothing to withdraw.
      if (!sheet) {
        if (values.offerId !== null) return undefined;
        await setRecipientStatusTx(
          tx,
          values.projectId,
          values.quotedByOrgId,
          values.recipientStatus,
        );
        return { previousOfferId: null };
      }

      const [selection] = await tx.orm
        .select({
          id: boxbuildQuoteOrgSelections.id,
          selectedOfferId: boxbuildQuoteOrgSelections.selectedOfferId,
        })
        .from(boxbuildQuoteOrgSelections)
        .where(
          and(
            eq(boxbuildQuoteOrgSelections.boxbuildQuoteId, sheet.id),
            eq(boxbuildQuoteOrgSelections.quotedByOrgId, values.quotedByOrgId),
          ),
        )
        .limit(1);
      const previousOfferId = selection?.selectedOfferId ?? null;
      rules.assertChangeable({
        forwardedOfferId: previousOfferId,
        accepted:
          selection !== undefined && sheet.acceptedOrgSelectionId === selection.id,
      });

      if (values.offerId !== null) {
        const [offer] = await tx.orm
          .select({ id: boxbuildQuoteOffers.id })
          .from(boxbuildQuoteOffers)
          .where(
            and(
              eq(boxbuildQuoteOffers.id, values.offerId),
              eq(boxbuildQuoteOffers.boxbuildQuoteId, sheet.id),
              eq(boxbuildQuoteOffers.quotedByOrgId, values.quotedByOrgId),
            ),
          )
          .for('update');
        if (!offer) return undefined;

        const saved = await tx.orm
          .select({ lineKind: boxbuildQuoteLines.lineKind })
          .from(boxbuildQuoteLines)
          .where(eq(boxbuildQuoteLines.offerId, offer.id));
        rules.assertForwardable(saved.map((row) => row.lineKind));
        rules.assertRequirementsApproved(
          await createBoxBuildReviewsRepository(tx).listUnapprovedSections(
            values.customerOrgId,
            values.projectId,
            values.quotedByOrgId,
          ),
        );
      }

      // `uq_boxbuild_quote_org_selection` keeps one pick per org, so switching the forward
      // repoints that row rather than adding a second.
      if (values.offerId !== null || selection) {
        await tx.orm
          .insert(boxbuildQuoteOrgSelections)
          .values({
            boxbuildQuoteId: sheet.id,
            projectId: values.projectId,
            orgId: values.customerOrgId,
            quotedByOrgId: values.quotedByOrgId,
            selectedByMembershipId: values.membershipId,
            selectedOfferId: values.offerId,
          })
          .onConflictDoUpdate({
            target: [
              boxbuildQuoteOrgSelections.boxbuildQuoteId,
              boxbuildQuoteOrgSelections.quotedByOrgId,
            ],
            set: {
              selectedOfferId: values.offerId,
              selectedByMembershipId: values.membershipId,
              updatedAt: new Date(),
            },
          });
      }

      await setRecipientStatusTx(
        tx,
        values.projectId,
        values.quotedByOrgId,
        values.recipientStatus,
      );
      return { previousOfferId };
    }),

  /**
   * Every vendor org's FORWARDED offer on the project — the customer's compare list, one per org.
   * The inner join to the offer drops a selection whose vendor has withdrawn
   * (`selected_offer_id` null). Scoped by the CUSTOMER org; cheapest total first, id as the
   * tiebreaker so the order is stable.
   */
  listForwardedOffers: async (
    customerOrgId: string,
    projectId: string,
  ): Promise<BoxBuildCustomerQuoteRow[]> =>
    db.orm
      .select({
        ...getTableColumns(boxbuildQuoteOffers),
        selectionId: boxbuildQuoteOrgSelections.id,
        orgName: organizations.name,
      })
      .from(boxbuildQuoteOrgSelections)
      .innerJoin(
        boxbuildQuoteOffers,
        eq(boxbuildQuoteOffers.id, boxbuildQuoteOrgSelections.selectedOfferId),
      )
      .innerJoin(
        organizations,
        eq(organizations.id, boxbuildQuoteOrgSelections.quotedByOrgId),
      )
      .where(
        and(
          eq(boxbuildQuoteOrgSelections.projectId, projectId),
          eq(boxbuildQuoteOrgSelections.orgId, customerOrgId),
        ),
      )
      .orderBy(asc(boxbuildQuoteOffers.totalAmount), asc(boxbuildQuoteOffers.id)),

  /** The project's quote sheet, customer-scoped — where the accepted forward is recorded.
   *  Undefined until the first vendor offer creates it. */
  findSheet: async (
    customerOrgId: string,
    projectId: string,
  ): Promise<{ id: string; acceptedOrgSelectionId: string | null } | undefined> => {
    const rows = await db.orm
      .select({
        id: boxbuildQuotes.id,
        acceptedOrgSelectionId: boxbuildQuotes.acceptedOrgSelectionId,
      })
      .from(boxbuildQuotes)
      .where(
        and(
          eq(boxbuildQuotes.projectId, projectId),
          eq(boxbuildQuotes.orgId, customerOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** The offer the customer has ACCEPTED for this project (customer-scoped), resolved through
   *  the quote sheet's `accepted_org_selection_id` -> selection -> offer. Undefined when nothing
   *  is accepted. */
  findAcceptedOffer: async (
    customerOrgId: string,
    projectId: string,
  ): Promise<BoxBuildQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select(getTableColumns(boxbuildQuoteOffers))
      .from(boxbuildQuotes)
      .innerJoin(
        boxbuildQuoteOrgSelections,
        eq(boxbuildQuoteOrgSelections.id, boxbuildQuotes.acceptedOrgSelectionId),
      )
      .innerJoin(
        boxbuildQuoteOffers,
        eq(boxbuildQuoteOffers.id, boxbuildQuoteOrgSelections.selectedOfferId),
      )
      .where(
        and(
          eq(boxbuildQuotes.projectId, projectId),
          eq(boxbuildQuotes.orgId, customerOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * The global UOMs and packagings behind a set of ids, for freezing onto a quote's sub-lines.
   *
   * Only ACTIVE rows are returned, so a retired entry reads back as missing and the service
   * refuses the save rather than snapshotting something the catalogue has withdrawn. One query
   * per catalogue however many sub-lines there are — a 100-line category must not become 200
   * round trips.
   */
  findCatalogueEntries: async (
    uomIds: string[],
    packagingIds: string[],
  ): Promise<{
    uoms: Map<string, QuoteUomSnapshot>;
    packagings: Map<string, QuotePackagingSnapshot>;
  }> => {
    const [uomRows, packagingRows] = await Promise.all([
      uomIds.length
        ? db.orm
            .select({
              id: globalUoms.id,
              code: globalUoms.code,
              name: globalUoms.name,
              symbol: globalUoms.symbol,
              category: globalUoms.category,
            })
            .from(globalUoms)
            .where(and(inArray(globalUoms.id, uomIds), eq(globalUoms.status, 'active')))
        : Promise.resolve([]),
      packagingIds.length
        ? db.orm
            .select({
              id: globalPackagings.id,
              code: globalPackagings.code,
              name: globalPackagings.name,
            })
            .from(globalPackagings)
            .where(
              and(
                inArray(globalPackagings.id, packagingIds),
                eq(globalPackagings.status, 'active'),
              ),
            )
        : Promise.resolve([]),
    ]);

    return {
      uoms: new Map(uomRows.map((r) => [r.id, r])),
      packagings: new Map(packagingRows.map((r) => [r.id, r])),
    };
  },

  /**
   * Accept one vendor org's forward — point the sheet's `accepted_org_selection_id` at it — or
   * clear the accept with null.
   *
   * Takes the project's commercial lock first — the one issuing a PO takes — so the check for a
   * live PO/PI and the write below cannot be split by a PO landing between them; the active
   * agreement is read under it, on this transaction. Then locks the quote SHEET, the same lock a
   * vendor's forward or withdraw takes first. A vendor therefore cannot withdraw between the check
   * that the selection still carries an offer and the accept landing, and once the accept lands
   * the vendor's own check sees it and refuses. Always commercial lock then sheet, and the vendor's
   * forward takes only the sheet, so the two paths cannot deadlock.
   *
   * The RFQ status is left alone: a vendor becomes `accepted` only when the PO→PI handshake
   * completes, not when the customer picks its quote.
   *
   * Returns the previously accepted selection (null if none), or undefined when `selectionId` is
   * not a forward on this project for this customer. Clearing a project with no sheet is a no-op.
   */
  setAcceptedSelection: async (
    values: { projectId: string; customerOrgId: string; selectionId: string | null },
    rules: AcceptRules,
  ): Promise<{ previousSelectionId: string | null } | undefined> =>
    db.transaction(async (tx) => {
      await lockProjectCommercials(tx, values.projectId);

      const [sheet] = await tx.orm
        .select({
          id: boxbuildQuotes.id,
          acceptedOrgSelectionId: boxbuildQuotes.acceptedOrgSelectionId,
        })
        .from(boxbuildQuotes)
        .where(
          and(
            eq(boxbuildQuotes.projectId, values.projectId),
            eq(boxbuildQuotes.orgId, values.customerOrgId),
          ),
        )
        .for('update');
      if (!sheet) {
        return values.selectionId === null ? { previousSelectionId: null } : undefined;
      }

      // No sheet means no accepted quote, and so no PO — which is why this can sit after the
      // early return rather than before it.
      rules.assertNotLocked(
        (await createPoPiRepository(tx).findActiveByProject(values.projectId)) !==
          undefined,
      );

      if (values.selectionId !== null) {
        const [selection] = await tx.orm
          .select({ selectedOfferId: boxbuildQuoteOrgSelections.selectedOfferId })
          .from(boxbuildQuoteOrgSelections)
          .where(
            and(
              eq(boxbuildQuoteOrgSelections.id, values.selectionId),
              eq(boxbuildQuoteOrgSelections.boxbuildQuoteId, sheet.id),
              eq(boxbuildQuoteOrgSelections.orgId, values.customerOrgId),
            ),
          )
          .limit(1);
        if (!selection) return undefined;
        rules.assertAcceptable(selection);
      }

      await tx.orm
        .update(boxbuildQuotes)
        .set({ acceptedOrgSelectionId: values.selectionId, updatedAt: new Date() })
        .where(eq(boxbuildQuotes.id, sheet.id));
      return { previousSelectionId: sheet.acceptedOrgSelectionId };
    }),
});

export type BoxBuildQuotesRepository = ReturnType<typeof createBoxBuildQuotesRepository>;

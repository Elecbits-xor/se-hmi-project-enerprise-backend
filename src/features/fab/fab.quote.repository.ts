import { and, asc, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  fabProjects,
  fabQuoteAttempts,
  fabQuoteOffers,
  fabQuoteOrgSelections,
  fabQuotes,
  memberships,
  organizations,
  projectLinks,
  users,
} from '../../db/schema/index.js';
import { ELECBITS_ORG_SLUG } from '../../shared/constants/constants.js';

/** Quote data access for fabrication projects (mirrors the assembly quote repository). */
export type FabQuoteRow = typeof fabQuotes.$inferSelect;
export type FabQuoteOfferRow = typeof fabQuoteOffers.$inferSelect;
export type FabQuoteOrgSelectionRow = typeof fabQuoteOrgSelections.$inferSelect;
export type FabQuoteAttemptRow = typeof fabQuoteAttempts.$inferSelect;

/** An offer row enriched with the quoting org's name and the author's name (via membership ->
 *  user), for the list. `memberName` is null when the author's membership is gone or their name
 *  is unset; `orgName` is always present (quoted_by_org_id is not null).
 *
 *  `sourcedFrom*` names the supplier a MIRRORED offer came from, and is null on every offer
 *  elecbits wrote itself. It cannot be derived from `source`: that column records HOW the price
 *  was obtained, so two offline suppliers' mirrors both say `offline_vendor`. The supplier is
 *  reached through `source_quote_offer_id` -> the origin offer's `quoted_by_org_id`, which is
 *  the same resolution the sourcing vendor read does. */
export type FabQuoteOfferWithMemberRow = FabQuoteOfferRow & {
  orgName: string;
  memberName: string | null;
  sourcedFromOrgId: string | null;
  sourcedFromOrgName: string | null;
};

/** A forwarded offer as the customer list needs it: the offer columns plus the tier-2 selection
 *  id (the accept target) and the quoting org's id + name. */
export type CustomerFabForwardedOfferRow = FabQuoteOfferRow & {
  selectionId: string;
  quotingOrgId: string;
  quotingOrgName: string;
};

/** The offer a mirror was copied FROM, and the org that wrote it. Self-join on the offers table
 *  plus the organisations row behind it — aliased because both sides of the join are tables the
 *  query already selects from. */
const originOffer = alias(fabQuoteOffers, 'origin_offer');
const supplierOrg = alias(organizations, 'supplier_org');

export const createFabQuoteRepository = (db: DbClient) => ({
  // --- Vendor-submitted offers (assembly-quote pattern) ---------------------

  /** Whether a fab project with this id exists in the org — the quote's target check (a clean
   *  404 instead of a composite-FK violation on insert). */
  findProject: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: fabProjects.id })
      .from(fabProjects)
      .where(and(eq(fabProjects.id, projectId), eq(fabProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** A fab project by id ALONE with its owning customer org — the vendor path resolves the
   *  customer from the project id it was given. */
  findProjectById: async (
    projectId: string,
  ): Promise<{ id: string; orgId: string } | undefined> => {
    const rows = await db.orm
      .select({ id: fabProjects.id, orgId: fabProjects.orgId })
      .from(fabProjects)
      .where(eq(fabProjects.id, projectId))
      .limit(1);
    return rows[0];
  },

  /** Get-or-create the project's single quote sheet (the parent). */
  getOrCreateQuote: async (orgId: string, projectId: string): Promise<FabQuoteRow> => {
    const [created] = await db.orm
      .insert(fabQuotes)
      .values({ projectId, orgId })
      .onConflictDoNothing({ target: fabQuotes.projectId })
      .returning();
    if (created) return created;
    const [existing] = await db.orm
      .select()
      .from(fabQuotes)
      .where(and(eq(fabQuotes.projectId, projectId), eq(fabQuotes.orgId, orgId)))
      .limit(1);
    return existing;
  },

  /** The project's quote sheet (customer-scoped) — for reading the accepted selection without
   *  creating a sheet on a read. */
  findQuoteByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string; acceptedOrgSelectionId: string | null } | undefined> => {
    const rows = await db.orm
      .select({
        id: fabQuotes.id,
        acceptedOrgSelectionId: fabQuotes.acceptedOrgSelectionId,
      })
      .from(fabQuotes)
      .where(and(eq(fabQuotes.projectId, projectId), eq(fabQuotes.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** The offer the customer has ACCEPTED for this project (customer-scoped), resolved through
   *  the quote sheet's `accepted_org_selection_id` -> selection -> offer. Undefined when nothing
   *  is accepted — the checkout gate. */
  findAcceptedOffer: async (
    orgId: string,
    projectId: string,
  ): Promise<FabQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select(getTableColumns(fabQuoteOffers))
      .from(fabQuotes)
      .innerJoin(
        fabQuoteOrgSelections,
        eq(fabQuoteOrgSelections.id, fabQuotes.acceptedOrgSelectionId),
      )
      .innerJoin(
        fabQuoteOffers,
        eq(fabQuoteOffers.id, fabQuoteOrgSelections.selectedOfferId),
      )
      .where(and(eq(fabQuotes.projectId, projectId), eq(fabQuotes.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /** This member's existing offer on the quote, if any — the add-once / modify guard. */
  findOfferByMember: async (
    fabQuoteId: string,
    membershipId: string,
  ): Promise<FabQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(fabQuoteOffers)
      .where(
        and(
          eq(fabQuoteOffers.fabQuoteId, fabQuoteId),
          eq(fabQuoteOffers.quotedByMembershipId, membershipId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  insertOffer: async (
    values: typeof fabQuoteOffers.$inferInsert,
  ): Promise<FabQuoteOfferRow> => {
    const [row] = await db.orm.insert(fabQuoteOffers).values(values).returning();
    return row;
  },

  /**
   * Write an API-fetched offer, replacing this provider's previous one.
   *
   * `uq_fab_quote_offer_api_source` allows ONE row per (sheet, org, source), so a re-fetch
   * cannot insert a second `jlcpcb` row — it has to move the existing one. A plain insert throws
   * on the second run, which is exactly what a refresh is.
   *
   * The offer is therefore the provider's CURRENT price, not a history of its prices. The
   * history lives in `fab_quote_attempts`, which is append-only and records every run including
   * the ones that produced nothing — so "it failed at 10:02 and priced at 10:05" is still
   * answerable, from the place that was built to answer it.
   */
  upsertApiOffer: async (
    values: typeof fabQuoteOffers.$inferInsert,
  ): Promise<FabQuoteOfferRow> => {
    const [row] = await db.orm
      .insert(fabQuoteOffers)
      .values(values)
      .onConflictDoUpdate({
        target: [
          fabQuoteOffers.fabQuoteId,
          fabQuoteOffers.quotedByOrgId,
          fabQuoteOffers.source,
        ],
        // Must restate the partial index's predicate, or Postgres can't infer it as the target.
        targetWhere: sql`${fabQuoteOffers.quotedByMembershipId} IS NULL AND ${fabQuoteOffers.sourceQuoteOfferId} IS NULL`,
        set: {
          requestParams: values.requestParams,
          response: values.response,
          providerAdjustments: values.providerAdjustments,
          currency: values.currency,
          costBreakdown: values.costBreakdown,
          subtotalAmount: values.subtotalAmount,
          taxRateBps: values.taxRateBps,
          taxAmount: values.taxAmount,
          totalAmount: values.totalAmount,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },

  /** The customer project a sourcing copy was made from, or undefined when `copyProjectId` is
   *  an ordinary project. Decides whether a forward on it has to be mirrored. */
  findCopyOrigin: async (
    copyProjectId: string,
  ): Promise<
    { originProjectId: string; originOrgId: string; copyOrgId: string } | undefined
  > => {
    const rows = await db.orm
      .select({
        originProjectId: projectLinks.originProjectId,
        originOrgId: projectLinks.originOrgId,
        copyOrgId: projectLinks.copyOrgId,
      })
      .from(projectLinks)
      .where(eq(projectLinks.copyProjectId, copyProjectId))
      .limit(1);
    return rows[0];
  },

  /** The mirror made of this offer, if one has been. */
  findMirrorOffer: async (
    sourceQuoteOfferId: string,
  ): Promise<FabQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(fabQuoteOffers)
      .where(eq(fabQuoteOffers.sourceQuoteOfferId, sourceQuoteOfferId))
      .limit(1);
    return rows[0];
  },

  /** Write a mirror once. Undefined when this original already has one — the
   *  `uq_fab_quote_offer_source_offer` conflict, e.g. two forwards racing. */
  insertMirrorOffer: async (
    values: typeof fabQuoteOffers.$inferInsert & { sourceQuoteOfferId: string },
  ): Promise<FabQuoteOfferRow | undefined> => {
    const [row] = await db.orm
      .insert(fabQuoteOffers)
      .values(values)
      .onConflictDoNothing({ target: fabQuoteOffers.sourceQuoteOfferId })
      .returning();
    return row;
  },

  /** Record a provider call that produced NO offer (a failed/no-price API attempt) so the
   *  vendor portal can show it. Append-only log; see fab_quote_attempts. */
  insertAttempt: async (
    values: typeof fabQuoteAttempts.$inferInsert,
  ): Promise<FabQuoteAttemptRow> => {
    const [row] = await db.orm.insert(fabQuoteAttempts).values(values).returning();
    return row;
  },

  /** The platform vendor's org id (elecbits), the default author for API-fetched offers.
   *  Undefined when elecbits isn't seeded (e.g. a bare dev DB) — the caller skips API quoting
   *  rather than attributing a price to no one. */
  findElecbitsOrgId: async (): Promise<string | undefined> => {
    const rows = await db.orm
      .select({ id: organizations.id })
      .from(organizations)
      .where(eq(organizations.slug, ELECBITS_ORG_SLUG))
      .limit(1);
    return rows[0]?.id;
  },

  /** Every offer authored by `quotedByOrgId` on this project — its team's quotes plus the
   *  owner's own — newest first, each joined to its author's name (memberships -> users). */
  listOffersByOrg: async (
    projectId: string,
    quotedByOrgId: string,
  ): Promise<FabQuoteOfferWithMemberRow[]> =>
    db.orm
      .select({
        ...getTableColumns(fabQuoteOffers),
        orgName: organizations.name,
        memberName: users.fullName,
        sourcedFromOrgId: supplierOrg.id,
        sourcedFromOrgName: supplierOrg.name,
      })
      .from(fabQuoteOffers)
      .innerJoin(organizations, eq(organizations.id, fabQuoteOffers.quotedByOrgId))
      .leftJoin(memberships, eq(memberships.id, fabQuoteOffers.quotedByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      // Both null on anything this org priced itself, which is every offer outside elecbits'
      // own copies of customer projects — mirrors exist nowhere else.
      .leftJoin(originOffer, eq(originOffer.id, fabQuoteOffers.sourceQuoteOfferId))
      .leftJoin(supplierOrg, eq(supplierOrg.id, originOffer.quotedByOrgId))
      .where(
        and(
          eq(fabQuoteOffers.projectId, projectId),
          eq(fabQuoteOffers.quotedByOrgId, quotedByOrgId),
        ),
      )
      .orderBy(desc(fabQuoteOffers.createdAt), desc(fabQuoteOffers.id)),

  /**
   * Every org's FORWARDED offer on this project (the customer's compare list) — one per quoting
   * org. Inner-joins the selection to its offer (so cleared/un-forwarded picks with a null
   * `selected_offer_id` drop out) and to the quoting org for its name. Scoped by the CUSTOMER
   * org. Cheapest total first.
   */
  listForwardedOffers: async (
    orgId: string,
    projectId: string,
  ): Promise<CustomerFabForwardedOfferRow[]> =>
    db.orm
      .select({
        ...getTableColumns(fabQuoteOffers),
        selectionId: fabQuoteOrgSelections.id,
        quotingOrgId: organizations.id,
        quotingOrgName: organizations.name,
      })
      .from(fabQuoteOrgSelections)
      .innerJoin(
        fabQuoteOffers,
        eq(fabQuoteOffers.id, fabQuoteOrgSelections.selectedOfferId),
      )
      .innerJoin(organizations, eq(organizations.id, fabQuoteOrgSelections.quotedByOrgId))
      .where(
        and(
          eq(fabQuoteOrgSelections.projectId, projectId),
          eq(fabQuoteOrgSelections.orgId, orgId),
        ),
      )
      .orderBy(asc(fabQuoteOffers.totalAmount), asc(fabQuoteOffers.id)),

  /** The org's forwarded pick on this project (if any) — so the list can mark which offer is
   *  currently sent to the client. At most one per (project, org). */
  findOrgSelectionByOrg: async (
    projectId: string,
    quotedByOrgId: string,
  ): Promise<FabQuoteOrgSelectionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(fabQuoteOrgSelections)
      .where(
        and(
          eq(fabQuoteOrgSelections.projectId, projectId),
          eq(fabQuoteOrgSelections.quotedByOrgId, quotedByOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** One org selection by id — the customer accept target; the service checks it's this
   *  project's + customer's and has a forwarded offer. */
  findOrgSelectionById: async (
    selectionId: string,
  ): Promise<FabQuoteOrgSelectionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(fabQuoteOrgSelections)
      .where(eq(fabQuoteOrgSelections.id, selectionId))
      .limit(1);
    return rows[0];
  },

  /**
   * Set (or clear) the quote sheet's accepted org selection — tier 3, the customer's choice.
   * `selectionId` null un-accepts.
   *
   * This does NOT touch the RFQ recipient status: a vendor is only marked `accepted` once the
   * whole PO→PI handshake completes (`pi_accepted`), not when the customer picks the offer — so
   * selection stays a pure pointer write and the recipient stays `submitted` until then.
   */
  setAcceptedSelection: async (
    quoteId: string,
    selectionId: string | null,
  ): Promise<void> => {
    await db.orm
      .update(fabQuotes)
      .set({ acceptedOrgSelectionId: selectionId, updatedAt: new Date() })
      .where(eq(fabQuotes.id, quoteId));
  },

  /** One offer by id (the update/forward target — the service checks it's this project's + org's). */
  findOffer: async (offerId: string): Promise<FabQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(fabQuoteOffers)
      .where(eq(fabQuoteOffers.id, offerId))
      .limit(1);
    return rows[0];
  },

  /** Update an offer's pricing fields (the service has already checked ownership + accept-lock). */
  updateOffer: async (
    offerId: string,
    values: Partial<typeof fabQuoteOffers.$inferInsert>,
  ): Promise<FabQuoteOfferRow> => {
    const [row] = await db.orm
      .update(fabQuoteOffers)
      .set(values)
      .where(eq(fabQuoteOffers.id, offerId))
      .returning();
    return row;
  },

  /**
   * Upsert the quoting org's forwarded pick — one per (fab_quote_id, quoted_by_org_id). A
   * re-forward just repoints `selected_offer_id` (single UPDATE), so switching which offer the
   * org sends can't race two rows. `selected_offer_id` may be null (un-forward).
   */
  upsertOrgSelection: async (
    values: typeof fabQuoteOrgSelections.$inferInsert,
  ): Promise<FabQuoteOrgSelectionRow> => {
    const [row] = await db.orm
      .insert(fabQuoteOrgSelections)
      .values(values)
      .onConflictDoUpdate({
        target: [fabQuoteOrgSelections.fabQuoteId, fabQuoteOrgSelections.quotedByOrgId],
        set: {
          selectedOfferId: values.selectedOfferId,
          selectedByMembershipId: values.selectedByMembershipId,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },

  /** Whether this org selection is the customer's ACCEPTED pick — locks it against
   *  un-forward/switch until the customer releases it. */
  isSelectionAccepted: async (selectionId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: fabQuotes.id })
      .from(fabQuotes)
      .where(eq(fabQuotes.acceptedOrgSelectionId, selectionId))
      .limit(1);
    return rows.length > 0;
  },

  /** Whether this offer is the one the customer has ACCEPTED — its offer is the
   *  `selected_offer_id` of the selection the quote sheet points at as accepted. Once accepted,
   *  the offer is locked against edits until the customer releases it. */
  isOfferAccepted: async (offerId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: fabQuoteOrgSelections.id })
      .from(fabQuoteOffers)
      .innerJoin(fabQuotes, eq(fabQuotes.id, fabQuoteOffers.fabQuoteId))
      .innerJoin(
        fabQuoteOrgSelections,
        eq(fabQuoteOrgSelections.id, fabQuotes.acceptedOrgSelectionId),
      )
      .where(
        and(
          eq(fabQuoteOffers.id, offerId),
          eq(fabQuoteOrgSelections.selectedOfferId, offerId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },
});

export type FabQuoteRepository = ReturnType<typeof createFabQuoteRepository>;

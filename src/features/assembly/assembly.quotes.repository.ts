import { and, asc, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  assemblyQuoteOffers,
  assemblyQuoteOrgSelections,
  assemblyQuotes,
  memberships,
  organizations,
  projectLinks,
  users,
  type AssemblyQuoteOfferRow,
  type AssemblyQuoteOrgSelectionRow,
  type AssemblyQuoteRow,
} from '../../db/schema/index.js';

/** An offer row enriched with the quoting org's name and the author's name (via membership ->
 *  user), for the list. `memberName` is null when the author's membership is gone or their name
 *  is unset; `orgName` is always present (quoted_by_org_id is not null).
 *
 *  `sourcedFrom*` names the supplier a MIRRORED offer came from, and is null on every offer
 *  elecbits wrote itself. It cannot be derived from `source`: that column records HOW the price
 *  was obtained, so two offline suppliers' mirrors both say `offline_vendor`. The supplier is
 *  reached through `source_quote_offer_id` -> the origin offer's `quoted_by_org_id`, which is
 *  the same resolution the sourcing vendor read does. */
export type AssemblyQuoteOfferWithMemberRow = AssemblyQuoteOfferRow & {
  orgName: string;
  memberName: string | null;
  sourcedFromOrgId: string | null;
  sourcedFromOrgName: string | null;
};

/** A forwarded offer as the customer list needs it: the offer columns plus the tier-2 selection
 *  id (the accept target) and the quoting org's id + name. */
export type CustomerForwardedOfferRow = AssemblyQuoteOfferRow & {
  selectionId: string;
  quotingOrgId: string;
  quotingOrgName: string;
};

/**
 * Assembly-quote data access. The only place the quote tables are written. Reads are scoped by
 * the CUSTOMER org (the project owner) for tenant isolation; the quoting org/membership are
 * carried on the offer itself.
 */
/** The offer a mirror was copied FROM, and the org that wrote it. Self-join on the offers table
 *  plus the organisations row behind it — aliased because both sides of the join are tables the
 *  query already selects from. */
const originOffer = alias(assemblyQuoteOffers, 'origin_offer');
const supplierOrg = alias(organizations, 'supplier_org');

export const createAssemblyQuotesRepository = (db: DbClient) => ({
  /** Whether an assembly project with this id exists in the org — the quote's target check
   *  (gives a clean 404 instead of a composite-FK violation on insert). */
  findProject: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string; boardsCount: number | null } | undefined> => {
    const rows = await db.orm
      .select({
        id: assemblyProjects.id,
        // Board quantity lives in the assembly_configuration jsonb group, not a column.
        boardsCount: sql<
          number | null
        >`(${assemblyProjects.assemblyConfiguration} ->> 'boardsCount')::int`,
      })
      .from(assemblyProjects)
      .where(and(eq(assemblyProjects.id, projectId), eq(assemblyProjects.orgId, orgId)))
      .limit(1);
    return rows[0];
  },

  /**
   * Get-or-create the project's single quote sheet (the parent). `uniqueIndex(project_id)`
   * closes the concurrent-create race: a loser's insert no-ops (onConflictDoNothing) and we
   * read the existing row.
   */
  getOrCreateQuote: async (
    orgId: string,
    projectId: string,
  ): Promise<AssemblyQuoteRow> => {
    const [created] = await db.orm
      .insert(assemblyQuotes)
      .values({ projectId, orgId })
      .onConflictDoNothing({ target: assemblyQuotes.projectId })
      .returning();
    if (created) return created;
    const [existing] = await db.orm
      .select()
      .from(assemblyQuotes)
      .where(
        and(eq(assemblyQuotes.projectId, projectId), eq(assemblyQuotes.orgId, orgId)),
      )
      .limit(1);
    return existing;
  },

  /** This member's existing offer on the quote, if any — the add-once / modify guard. */
  findOfferByMember: async (
    assemblyQuoteId: string,
    membershipId: string,
  ): Promise<AssemblyQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(assemblyQuoteOffers)
      .where(
        and(
          eq(assemblyQuoteOffers.assemblyQuoteId, assemblyQuoteId),
          eq(assemblyQuoteOffers.quotedByMembershipId, membershipId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  insertOffer: async (
    values: typeof assemblyQuoteOffers.$inferInsert,
  ): Promise<AssemblyQuoteOfferRow> => {
    const [row] = await db.orm.insert(assemblyQuoteOffers).values(values).returning();
    return row;
  },

  /** Write an automated (API) offer once. Undefined when the org already has one of this source
   *  on the sheet — the `uq_assembly_quote_offer_api_source` conflict. */
  insertApiOffer: async (
    values: typeof assemblyQuoteOffers.$inferInsert,
  ): Promise<AssemblyQuoteOfferRow | undefined> => {
    const [row] = await db.orm
      .insert(assemblyQuoteOffers)
      .values({ ...values, quotedByMembershipId: null, sourceQuoteOfferId: null })
      .onConflictDoNothing({
        target: [
          assemblyQuoteOffers.assemblyQuoteId,
          assemblyQuoteOffers.quotedByOrgId,
          assemblyQuoteOffers.source,
        ],
        // Must restate the partial index's predicate, or Postgres can't match the index.
        where: sql`${assemblyQuoteOffers.quotedByMembershipId} IS NULL AND ${assemblyQuoteOffers.sourceQuoteOfferId} IS NULL`,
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
  ): Promise<AssemblyQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(assemblyQuoteOffers)
      .where(eq(assemblyQuoteOffers.sourceQuoteOfferId, sourceQuoteOfferId))
      .limit(1);
    return rows[0];
  },

  /** Write a mirror once. Undefined when this original already has one — the
   *  `uq_assembly_quote_offer_source_offer` conflict, e.g. two forwards racing. */
  insertMirrorOffer: async (
    values: typeof assemblyQuoteOffers.$inferInsert & { sourceQuoteOfferId: string },
  ): Promise<AssemblyQuoteOfferRow | undefined> => {
    const [row] = await db.orm
      .insert(assemblyQuoteOffers)
      .values(values)
      .onConflictDoNothing({ target: assemblyQuoteOffers.sourceQuoteOfferId })
      .returning();
    return row;
  },

  /** Update an offer's pricing fields (the service has already checked ownership). */
  updateOffer: async (
    offerId: string,
    values: Partial<typeof assemblyQuoteOffers.$inferInsert>,
  ): Promise<AssemblyQuoteOfferRow> => {
    const [row] = await db.orm
      .update(assemblyQuoteOffers)
      .set(values)
      .where(eq(assemblyQuoteOffers.id, offerId))
      .returning();
    return row;
  },

  /** An assembly project by id ALONE (no org filter) with its owning customer org — the
   *  vendor path resolves the customer from the project id it was given. */
  findAssemblyProjectById: async (
    projectId: string,
  ): Promise<{ id: string; orgId: string; boardsCount: number | null } | undefined> => {
    const rows = await db.orm
      .select({
        id: assemblyProjects.id,
        orgId: assemblyProjects.orgId,
        boardsCount: sql<
          number | null
        >`(${assemblyProjects.assemblyConfiguration} ->> 'boardsCount')::int`,
      })
      .from(assemblyProjects)
      .where(eq(assemblyProjects.id, projectId))
      .limit(1);
    return rows[0];
  },

  /** Every offer authored by `quotedByOrgId` on this project — its team's quotes plus the
   *  owner's own — newest first (id tiebreaker for stable order), each joined to its author's
   *  name (memberships -> users) so the list can show who quoted. */
  listOffersByOrg: async (
    projectId: string,
    quotedByOrgId: string,
  ): Promise<AssemblyQuoteOfferWithMemberRow[]> =>
    db.orm
      .select({
        ...getTableColumns(assemblyQuoteOffers),
        orgName: organizations.name,
        memberName: users.fullName,
        sourcedFromOrgId: supplierOrg.id,
        sourcedFromOrgName: supplierOrg.name,
      })
      .from(assemblyQuoteOffers)
      .innerJoin(organizations, eq(organizations.id, assemblyQuoteOffers.quotedByOrgId))
      .leftJoin(memberships, eq(memberships.id, assemblyQuoteOffers.quotedByMembershipId))
      .leftJoin(users, eq(users.id, memberships.userId))
      // Both null on anything this org priced itself, which is every offer outside elecbits'
      // own copies of customer projects — mirrors exist nowhere else.
      .leftJoin(originOffer, eq(originOffer.id, assemblyQuoteOffers.sourceQuoteOfferId))
      .leftJoin(supplierOrg, eq(supplierOrg.id, originOffer.quotedByOrgId))
      .where(
        and(
          eq(assemblyQuoteOffers.projectId, projectId),
          eq(assemblyQuoteOffers.quotedByOrgId, quotedByOrgId),
        ),
      )
      .orderBy(desc(assemblyQuoteOffers.createdAt), desc(assemblyQuoteOffers.id)),

  /** The org's forwarded pick on this project (if any) — so the list can mark which offer is
   *  currently sent to the client. At most one per (project, org). */
  findOrgSelectionByOrg: async (
    projectId: string,
    quotedByOrgId: string,
  ): Promise<AssemblyQuoteOrgSelectionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(assemblyQuoteOrgSelections)
      .where(
        and(
          eq(assemblyQuoteOrgSelections.projectId, projectId),
          eq(assemblyQuoteOrgSelections.quotedByOrgId, quotedByOrgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /** The project's quote sheet (customer-scoped) — for reading the accepted selection without
   *  creating a sheet on a read. */
  findQuoteByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string; acceptedOrgSelectionId: string | null } | undefined> => {
    const rows = await db.orm
      .select({
        id: assemblyQuotes.id,
        acceptedOrgSelectionId: assemblyQuotes.acceptedOrgSelectionId,
      })
      .from(assemblyQuotes)
      .where(
        and(eq(assemblyQuotes.projectId, projectId), eq(assemblyQuotes.orgId, orgId)),
      )
      .limit(1);
    return rows[0];
  },

  /** The offer the customer has ACCEPTED for this project (customer-scoped), resolved through the
   *  quote sheet's `accepted_org_selection_id` -> selection -> offer. Undefined when nothing is
   *  accepted — the checkout gate. */
  findAcceptedOffer: async (
    orgId: string,
    projectId: string,
  ): Promise<AssemblyQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select(getTableColumns(assemblyQuoteOffers))
      .from(assemblyQuotes)
      .innerJoin(
        assemblyQuoteOrgSelections,
        eq(assemblyQuoteOrgSelections.id, assemblyQuotes.acceptedOrgSelectionId),
      )
      .innerJoin(
        assemblyQuoteOffers,
        eq(assemblyQuoteOffers.id, assemblyQuoteOrgSelections.selectedOfferId),
      )
      .where(
        and(eq(assemblyQuotes.projectId, projectId), eq(assemblyQuotes.orgId, orgId)),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Every org's FORWARDED offer on this project (the customer's compare list) — one per quoting
   * org. Inner-joins the selection to its offer (so cleared/un-forwarded picks with a null
   * `selected_offer_id` drop out) and to the quoting org for its name. Scoped by the CUSTOMER
   * org. Cheapest total first.
   */
  listForwardedOffers: async (
    orgId: string,
    projectId: string,
  ): Promise<CustomerForwardedOfferRow[]> =>
    db.orm
      .select({
        ...getTableColumns(assemblyQuoteOffers),
        selectionId: assemblyQuoteOrgSelections.id,
        quotingOrgId: organizations.id,
        quotingOrgName: organizations.name,
      })
      .from(assemblyQuoteOrgSelections)
      .innerJoin(
        assemblyQuoteOffers,
        eq(assemblyQuoteOffers.id, assemblyQuoteOrgSelections.selectedOfferId),
      )
      .innerJoin(
        organizations,
        eq(organizations.id, assemblyQuoteOrgSelections.quotedByOrgId),
      )
      .where(
        and(
          eq(assemblyQuoteOrgSelections.projectId, projectId),
          eq(assemblyQuoteOrgSelections.orgId, orgId),
        ),
      )
      .orderBy(asc(assemblyQuoteOffers.totalAmount), asc(assemblyQuoteOffers.id)),

  /** Whether this offer is the one the customer has ACCEPTED — i.e. its offer is the
   *  `selected_offer_id` of the selection the quote sheet points at as accepted. Once accepted,
   *  the offer is locked against edits until the customer releases it. */
  isOfferAccepted: async (offerId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: assemblyQuoteOrgSelections.id })
      .from(assemblyQuoteOffers)
      .innerJoin(
        assemblyQuotes,
        eq(assemblyQuotes.id, assemblyQuoteOffers.assemblyQuoteId),
      )
      .innerJoin(
        assemblyQuoteOrgSelections,
        eq(assemblyQuoteOrgSelections.id, assemblyQuotes.acceptedOrgSelectionId),
      )
      .where(
        and(
          eq(assemblyQuoteOffers.id, offerId),
          eq(assemblyQuoteOrgSelections.selectedOfferId, offerId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  },

  /** Whether this org selection is the customer's ACCEPTED pick — locks it against
   *  un-forward/switch until the customer releases it. */
  isSelectionAccepted: async (selectionId: string): Promise<boolean> => {
    const rows = await db.orm
      .select({ id: assemblyQuotes.id })
      .from(assemblyQuotes)
      .where(eq(assemblyQuotes.acceptedOrgSelectionId, selectionId))
      .limit(1);
    return rows.length > 0;
  },

  /** One offer by id (the forward target — the service checks it's this project's + org's). */
  findOffer: async (offerId: string): Promise<AssemblyQuoteOfferRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(assemblyQuoteOffers)
      .where(eq(assemblyQuoteOffers.id, offerId))
      .limit(1);
    return rows[0];
  },

  /** One org selection by id — the customer accept target; the service checks it's this
   *  project's + customer's and has a forwarded offer. */
  findOrgSelectionById: async (
    selectionId: string,
  ): Promise<AssemblyQuoteOrgSelectionRow | undefined> => {
    const rows = await db.orm
      .select()
      .from(assemblyQuoteOrgSelections)
      .where(eq(assemblyQuoteOrgSelections.id, selectionId))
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
      .update(assemblyQuotes)
      .set({ acceptedOrgSelectionId: selectionId, updatedAt: new Date() })
      .where(eq(assemblyQuotes.id, quoteId));
  },

  /**
   * Upsert the quoting org's forwarded pick — one per (assembly_quote_id, quoted_by_org_id).
   * A re-forward just repoints `selected_offer_id` (single UPDATE), so switching which team
   * member's offer the org sends can't race two rows.
   */
  upsertOrgSelection: async (
    values: typeof assemblyQuoteOrgSelections.$inferInsert,
  ): Promise<AssemblyQuoteOrgSelectionRow> => {
    const [row] = await db.orm
      .insert(assemblyQuoteOrgSelections)
      .values(values)
      .onConflictDoUpdate({
        target: [
          assemblyQuoteOrgSelections.assemblyQuoteId,
          assemblyQuoteOrgSelections.quotedByOrgId,
        ],
        set: {
          selectedOfferId: values.selectedOfferId,
          selectedByMembershipId: values.selectedByMembershipId,
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  },
});

export type AssemblyQuotesRepository = ReturnType<typeof createAssemblyQuotesRepository>;

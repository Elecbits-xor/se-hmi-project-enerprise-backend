import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  assemblyProjects,
  assemblyQuoteOffers,
  assemblyQuoteOrgSelections,
  assemblyQuotes,
  type AssemblyQuoteOfferRow,
  type AssemblyQuoteOrgSelectionRow,
  type AssemblyQuoteRow,
} from '../../db/schema/index.js';

/**
 * Assembly-quote data access. The only place the quote tables are written. Reads are scoped by
 * the CUSTOMER org (the project owner) for tenant isolation; the quoting org/membership are
 * carried on the offer itself.
 */
export const createAssemblyQuotesRepository = (db: DbClient) => ({
  /** Whether an assembly project with this id exists in the org — the quote's target check
   *  (gives a clean 404 instead of a composite-FK violation on insert). */
  findProject: async (
    orgId: string,
    projectId: string,
  ): Promise<{ id: string } | undefined> => {
    const rows = await db.orm
      .select({ id: assemblyProjects.id })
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

  /** An assembly project by id ALONE (no org filter) with its owning customer org — the
   *  vendor path resolves the customer from the project id it was given. */
  findAssemblyProjectById: async (
    projectId: string,
  ): Promise<{ id: string; orgId: string } | undefined> => {
    const rows = await db.orm
      .select({ id: assemblyProjects.id, orgId: assemblyProjects.orgId })
      .from(assemblyProjects)
      .where(eq(assemblyProjects.id, projectId))
      .limit(1);
    return rows[0];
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

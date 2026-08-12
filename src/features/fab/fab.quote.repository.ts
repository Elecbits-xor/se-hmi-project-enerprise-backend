import { and, desc, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { fabQuotes, fabVendorQuotes } from '../../db/schema/index.js';

/** Quote data access for fabrication projects. */
export type FabQuoteRow = typeof fabQuotes.$inferSelect;
export type FabVendorQuoteRow = typeof fabVendorQuotes.$inferSelect;

export type NewFabQuote = typeof fabQuotes.$inferInsert;
/** The quote id is assigned by the insert below, so a caller never supplies it. */
export type NewFabVendorQuote = Omit<typeof fabVendorQuotes.$inferInsert, 'quoteId'>;

/** A quote run with every source that was asked, in the order they were recorded. */
export interface FabQuoteWithVendors {
  quote: FabQuoteRow;
  vendorQuotes: FabVendorQuoteRow[];
}

export const createFabQuoteRepository = (db: DbClient) => ({
  /**
   * Record a completed quote run: the roll-up row and one row per source attempted,
   * including the ones that failed.
   *
   * Transactional so a run is never half-recorded, and `selected_vendor_quote_id` is set
   * in the same transaction by a follow-up UPDATE — the FK points at rows that don't
   * exist until the insert above returns, so it can't be part of the initial values.
   * Selection is the cheapest priced row: the customer sees the best price we found,
   * and an admin can move it later.
   */
  createRun: async (
    quote: NewFabQuote,
    vendorQuotes: NewFabVendorQuote[],
  ): Promise<FabQuoteWithVendors> =>
    db.transaction(async (tx) => {
      const [created] = await tx.orm.insert(fabQuotes).values(quote).returning();

      if (vendorQuotes.length === 0) return { quote: created, vendorQuotes: [] };

      const rows = await tx.orm
        .insert(fabVendorQuotes)
        .values(vendorQuotes.map((v) => ({ ...v, quoteId: created.id })))
        .returning();

      // Cheapest real price wins. Rows with a `reason` have no price and can't be
      // selected; if none priced, the run stays unselected and its status says why.
      const priced = rows
        .filter((r) => r.reason === null && r.totalPrice !== null)
        .sort((a, b) => Number(a.totalPrice) - Number(b.totalPrice));

      if (priced.length === 0) return { quote: created, vendorQuotes: rows };

      const [updated] = await tx.orm
        .update(fabQuotes)
        .set({ selectedVendorQuoteId: priced[0].id, updatedAt: new Date() })
        .where(eq(fabQuotes.id, created.id))
        .returning();

      return { quote: updated, vendorQuotes: rows };
    }),

  /**
   * The current quote for a project — the newest run, with its sources. A re-quote
   * inserts rather than mutates, so "current" is "most recent" and the older runs stay
   * as price history. Scoped by org: a quote is only readable by the tenant that owns it.
   */
  findCurrentByProject: async (
    orgId: string,
    projectId: string,
  ): Promise<FabQuoteWithVendors | undefined> => {
    const rows = await db.orm
      .select()
      .from(fabQuotes)
      .where(and(eq(fabQuotes.projectId, projectId), eq(fabQuotes.orgId, orgId)))
      .orderBy(desc(fabQuotes.createdAt), desc(fabQuotes.id))
      .limit(1);

    const quote = rows[0];
    if (!quote) return undefined;

    const vendorQuotes = await db.orm
      .select()
      .from(fabVendorQuotes)
      .where(eq(fabVendorQuotes.quoteId, quote.id))
      .orderBy(fabVendorQuotes.createdAt);

    return { quote, vendorQuotes };
  },
});

export type FabQuoteRepository = ReturnType<typeof createFabQuoteRepository>;

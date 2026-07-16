import { eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { bomQuoteLines, bomQuoteOffers } from '../../db/schema/index.js';

/**
 * Quote-freeze data access — snapshots a BOM line's per-provider outcomes into the
 * immutable quote (`bom_quote_lines` + `bom_quote_offers`). One offer row per
 * provider we attempted, including out-of-stock / not-found / errored ones (price
 * null, `reason` set), so the admin grid can render every cell and reproduce it
 * for old projects.
 *
 * The two tables form a circular FK, but the freeze is safe in one order because
 * we don't set a winner yet: insert the line (selected_offer_id null) -> insert
 * its offers. Auto-select fills `selected_offer_id` later.
 */
export type QuoteLineRow = typeof bomQuoteLines.$inferSelect;
export type QuoteOfferRow = typeof bomQuoteOffers.$inferSelect;

/**
 * What the service hands over to freeze a line's quote: pre-shaped offer rows
 * (minus `quote_line_id`, assigned here), one per provider attempted.
 */
export interface FreezeQuoteInput {
  bomLineItemId: string;
  orgId: string;
  offers: Omit<typeof bomQuoteOffers.$inferInsert, 'quoteLineId'>[];
}

export const createQuoteRepository = (db: DbClient) => ({
  /**
   * Freeze (or re-freeze) the quote for one BOM line. Idempotent: any prior quote
   * for this line is deleted first (its offers cascade), so a retry never stacks
   * duplicate snapshots. Returns the new line id and its offer ids.
   */
  freezeQuote: async (
    input: FreezeQuoteInput,
  ): Promise<{ lineId: string; offerIds: string[] }> =>
    db.transaction(async (tx) => {
      // Replace any existing snapshot for this line (offers cascade on delete).
      await tx.orm
        .delete(bomQuoteLines)
        .where(eq(bomQuoteLines.bomLineItemId, input.bomLineItemId));

      const [line] = await tx.orm
        .insert(bomQuoteLines)
        .values({ bomLineItemId: input.bomLineItemId, orgId: input.orgId })
        .returning({ id: bomQuoteLines.id });

      let offerIds: string[] = [];
      if (input.offers.length > 0) {
        const inserted = await tx.orm
          .insert(bomQuoteOffers)
          .values(input.offers.map((o) => ({ ...o, quoteLineId: line.id })))
          .returning({ id: bomQuoteOffers.id });
        offerIds = inserted.map((r) => r.id);
      }

      return { lineId: line.id, offerIds };
    }),
});

export type QuoteRepository = ReturnType<typeof createQuoteRepository>;

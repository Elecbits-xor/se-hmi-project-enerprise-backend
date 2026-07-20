import { and, eq } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { bomQuoteLines, bomQuoteOffers } from '../../db/schema/index.js';
import type { OfferReason } from '../../shared/constants/constants.js';

/**
 * Quote write-side data access for a BOM line's quote (`bom_quote_lines` +
 * `bom_quote_offers`):
 *  - freeze: snapshot every per-provider outcome into the immutable quote. One
 *    offer row per provider we attempted, including out-of-stock / not-found /
 *    errored ones (price null, `reason` set), so the admin grid can render every
 *    cell and reproduce it for old projects.
 *  - select: record the user's manual pick via `selected_offer_id`. Best-price /
 *    best-lead-time aren't stored — the client derives those from the offers; only
 *    a manual choice is persisted here.
 *
 * The two tables form a circular FK, but the freeze is safe in one order because
 * we don't set a winner yet: insert the line (selected_offer_id null) -> insert
 * its offers. Selection fills `selected_offer_id` later.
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

  /**
   * The reason an offer carries, if that offer belongs to this line's quote and
   * org. Returns undefined when no such offer exists (wrong id, or the line/offer
   * belongs to another tenant) — the caller turns that into a 404. Used to gate
   * selection: only a priced offer (reason null) may be chosen.
   */
  findOfferForLine: async (
    orgId: string,
    bomLineItemId: string,
    offerId: string,
  ): Promise<{ reason: OfferReason | null } | undefined> => {
    const rows = await db.orm
      .select({ reason: bomQuoteOffers.reason })
      .from(bomQuoteOffers)
      .innerJoin(bomQuoteLines, eq(bomQuoteOffers.quoteLineId, bomQuoteLines.id))
      .where(
        and(
          eq(bomQuoteOffers.id, offerId),
          eq(bomQuoteLines.bomLineItemId, bomLineItemId),
          eq(bomQuoteLines.orgId, orgId),
        ),
      )
      .limit(1);
    return rows[0];
  },

  /**
   * Set (or clear, with null) the winning offer for a line's quote — org-scoped.
   * Returns the updated selection, or undefined if the line hasn't been quoted yet
   * (no bom_quote_lines row), which the caller turns into a 404.
   */
  setSelectedOffer: async (
    orgId: string,
    bomLineItemId: string,
    offerId: string | null,
  ): Promise<{ bomLineItemId: string; selectedOfferId: string | null } | undefined> => {
    const rows = await db.orm
      .update(bomQuoteLines)
      .set({ selectedOfferId: offerId, updatedAt: new Date() })
      .where(
        and(
          eq(bomQuoteLines.bomLineItemId, bomLineItemId),
          eq(bomQuoteLines.orgId, orgId),
        ),
      )
      .returning({
        bomLineItemId: bomQuoteLines.bomLineItemId,
        selectedOfferId: bomQuoteLines.selectedOfferId,
      });
    return rows[0];
  },
});

export type QuoteRepository = ReturnType<typeof createQuoteRepository>;

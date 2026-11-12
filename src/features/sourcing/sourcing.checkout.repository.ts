import { and, eq, inArray, sql } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import {
  bomLineItems,
  bomQuoteLines,
  bomQuoteOffers,
  components,
} from '../../db/schema/index.js';
import type { QuotePackagingSnapshot, QuoteUomSnapshot } from '../../db/schema/index.js';
import type { OfferReason } from '../../shared/constants/constants.js';

/**
 * Read side for building a component-sourcing checkout: the frozen chosen offers
 * (bom_quote_offers) plus the component's identity (mpn / hsn / description). Scoped by
 * org. The offer's price / `quantity` / `adjusted_qty` are already FROZEN at sourcing time,
 * so checkout snapshots what the user reviewed, not the live cache.
 *
 * `sourced_unit_cost` is deliberately NOT selected. It is what the seller pays — the
 * distributor, or the vendor's own cost — and checkout bills `quoted_unit_price`, the
 * customer was shown. Leaving the cost out of the read means no later edit to the contributor
 * can bill it or write it onto an order record by reaching for the nearest price-shaped field.
 */
export interface CheckoutOfferRow {
  offerId: string;
  quoteLineId: string;
  reason: OfferReason | null; // must be null (priced) to be checkout-able
  currency: string | null;
  /** The QUOTED price per unit, in `currency` — what the customer pays, never what we paid. */
  quotedUnitPrice: string | null;
  /** Output GST on this line in BPS, snapshotted when the offer was priced. This is the rate
   *  the customer is charged. `igst_percent` — what we pay at customs and reclaim — is
   *  deliberately NOT selected: it must never reach an invoice. */
  taxRateBps: number;
  quantity: number;
  adjustedQty: number | null;
  source: string;
  /** The unit the offer was priced in, frozen when it was quoted. Null on offers written before
   *  the column existed, which the contributor falls back to the default count unit for. */
  uom: QuoteUomSnapshot | null;
  /** The catalogue form the offer was priced against — what the order line is supplied in, and
   *  what the dispatcher's packaging field prefills from. Null when nothing in the catalogue
   *  matched the supplier's wording. */
  packaging: QuotePackagingSnapshot | null;
  /** The supplier's own variation wording, kept as order provenance — the catalogue snapshot is
   *  for display, this is what the price and MOQ were actually frozen against. */
  supplierPackaging: string | null;
  mpn: string | null;
  description: string | null;
  detailedDescription: string | null; // long-form spec, fallback when description is null
  hsnCode: string | null;
  /** What the customer typed on the BOM line — the last-resort identity when nothing resolved. */
  rawMpn: string | null;
  /** And the item's own name, for a material line that has no part number at all. */
  itemName: string | null;
}

export const createSourcingCheckoutRepository = (db: DbClient) => ({
  /** The chosen offers by id, scoped to the org, with component identity joined in. */
  findOffers: async (
    orgId: string,
    vendorOrgId: string,
    offerIds: string[],
  ): Promise<CheckoutOfferRow[]> => {
    if (offerIds.length === 0) return [];
    return (
      db.orm
        .select({
          offerId: bomQuoteOffers.id,
          quoteLineId: bomQuoteOffers.quoteLineId,
          reason: bomQuoteOffers.reason,
          currency: bomQuoteOffers.currency,
          quotedUnitPrice: bomQuoteOffers.quotedUnitPrice,
          taxRateBps: bomQuoteOffers.taxRateBps,
          quantity: bomQuoteOffers.quantity,
          adjustedQty: bomQuoteOffers.adjustedQty,
          source: bomQuoteOffers.source,
          uom: bomQuoteOffers.uom,
          packaging: bomQuoteOffers.packaging,
          supplierPackaging: bomQuoteOffers.supplierPackaging,
          mpn: components.mpn,
          description: components.description,
          detailedDescription: components.detailedDescription,
          hsnCode: components.hsnCode,
          rawMpn: bomLineItems.rawMpn,
          itemName: bomLineItems.itemName,
        })
        .from(bomQuoteOffers)
        // The identity is resolved through the offer's component FIRST and the BOM LINE's second.
        //
        // Only the offer used to be consulted, and no vendor-quoted offer has ever carried a
        // `component_id`: the enrichment worker sets it on the distributor offers it creates, while
        // a vendor quoting a price writes against the LINE. So every vendor-won basket billed lines
        // named 'Component' with no description — and the receipt created from such a line inherited
        // that name at the gate — while the mouser offer on the same line knew the part perfectly
        // well. Coalescing reads the identity the project already has.
        .leftJoin(bomQuoteLines, eq(bomQuoteLines.id, bomQuoteOffers.quoteLineId))
        .leftJoin(bomLineItems, eq(bomLineItems.id, bomQuoteLines.bomLineItemId))
        .leftJoin(
          components,
          eq(
            components.id,
            sql`coalesce(${bomQuoteOffers.componentId}, ${bomLineItems.componentId})`,
          ),
        )
        .where(
          and(
            eq(bomQuoteOffers.orgId, orgId),
            // Scoped to the vendor being paid: an order carries ONE seller_org_id, so billing
            // another vendor's offer under it would produce lines that contradict the order's own
            // seller. An offer belonging to a different vendor simply isn't found, and the
            // contributor 404s it (docs/23 §17).
            eq(bomQuoteOffers.quotedByOrgId, vendorOrgId),
            inArray(bomQuoteOffers.id, offerIds),
          ),
        )
    );
  },
});

export type SourcingCheckoutRepository = ReturnType<
  typeof createSourcingCheckoutRepository
>;

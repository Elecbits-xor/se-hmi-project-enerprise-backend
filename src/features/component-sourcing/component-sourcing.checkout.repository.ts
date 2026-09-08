import { and, eq, inArray } from 'drizzle-orm';
import type { DbClient } from '../../db/client.js';
import { bomQuoteOffers, components } from '../../db/schema/index.js';
import type { OfferReason } from '../../shared/constants/constants.js';

/**
 * Read side for building a component-sourcing checkout: the frozen chosen offers
 * (bom_quote_offers) plus the component's identity (mpn / hsn / description). Scoped by
 * org. The offer's `unit_price` / `quantity` / `adjusted_qty` are already FROZEN at
 * sourcing time, so checkout snapshots what the user reviewed, not the live cache.
 */
export interface CheckoutOfferRow {
  offerId: string;
  quoteLineId: string;
  reason: OfferReason | null; // must be null (priced) to be checkout-able
  currency: string | null;
  unitPrice: string | null; // numeric, per unit, in `currency`
  quantity: number;
  adjustedQty: number | null;
  source: string;
  packaging: string | null;
  mpn: string | null;
  description: string | null;
  detailedDescription: string | null; // long-form spec, fallback when description is null
  hsnCode: string | null;
}

export const createCsCheckoutRepository = (db: DbClient) => ({
  /** The chosen offers by id, scoped to the org, with component identity joined in. */
  findOffers: async (
    orgId: string,
    vendorOrgId: string,
    offerIds: string[],
  ): Promise<CheckoutOfferRow[]> => {
    if (offerIds.length === 0) return [];
    return db.orm
      .select({
        offerId: bomQuoteOffers.id,
        quoteLineId: bomQuoteOffers.quoteLineId,
        reason: bomQuoteOffers.reason,
        currency: bomQuoteOffers.currency,
        unitPrice: bomQuoteOffers.unitPrice,
        quantity: bomQuoteOffers.quantity,
        adjustedQty: bomQuoteOffers.adjustedQty,
        source: bomQuoteOffers.source,
        packaging: bomQuoteOffers.packaging,
        mpn: components.mpn,
        description: components.description,
        detailedDescription: components.detailedDescription,
        hsnCode: components.hsnCode,
      })
      .from(bomQuoteOffers)
      .leftJoin(components, eq(components.id, bomQuoteOffers.componentId))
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
      );
  },
});

export type CsCheckoutRepository = ReturnType<typeof createCsCheckoutRepository>;

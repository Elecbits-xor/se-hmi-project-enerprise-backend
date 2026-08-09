import createError from 'http-errors';
// import { logger } from '../../config/logger.js'; // PHASE 2 (fulfilment stub)
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  // FulfilmentHandler, // PHASE 2 (fulfilment)
  OrderItemDraft,
} from '../payments/checkout.types.js';
import {
  DEFAULT_OFFER_CURRENCY,
  DEFAULT_PAYMENT_CURRENCY,
  MAX_CHECKOUT_LINES,
} from '../../shared/constants/constants.js';
import { fxRateToInr } from '../../shared/helpers/helpers.js';
import { z } from '../../shared/zod.js';
import { createCsCheckoutRepository } from './component-sourcing.checkout.repository.js';

/**
 * Component-sourcing checkout: turn the selected offers into frozen order_items, and
 * (later) fulfil them once paid. Deliberately MINIMAL for now — line amount is the frozen
 * `unit_price × billed qty`, converted from the offer's currency into the settlement
 * currency (INR); tax is snapshotted as 0 (a real tax/margin pass is added later without
 * touching the payment core). Everything is frozen at checkout so a later change to the live
 * offer cache can't alter what was billed.
 */

/** This service's slice of the checkout payload (validated here, not by the core). */
const csCheckoutPayloadSchema = z.object({
  lines: z
    .array(z.object({ bomQuoteLineId: z.string().uuid(), offerId: z.string().uuid() }))
    .min(1)
    .max(MAX_CHECKOUT_LINES)
    // Reject duplicates — the same line or offer must not be billed twice in one checkout.
    .refine(
      (lines) =>
        new Set(lines.map((l) => l.bomQuoteLineId)).size === lines.length &&
        new Set(lines.map((l) => l.offerId)).size === lines.length,
      { message: 'Duplicate line or offer in checkout' },
    ),
});

/** A price (decimal string in the offer's currency) × its FX rate -> integer minor units of
 *  the settlement currency (INR paise). Rounded per unit, matching how it's displayed. */
const toMinorUnits = (price: string | null, fxRate: number): number =>
  Math.round(Number(price ?? '0') * fxRate * 100);

export const createCsCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const repo = createCsCheckoutRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<OrderItemDraft[]> => {
    const { lines } = csCheckoutPayloadSchema.parse(ctx.payload);

    const offers = await repo.findOffers(
      ctx.orgId,
      lines.map((l) => l.offerId),
    );
    const byId = new Map(offers.map((o) => [o.offerId, o]));

    return lines.map(({ bomQuoteLineId, offerId }) => {
      const offer = byId.get(offerId);
      if (!offer || offer.quoteLineId !== bomQuoteLineId) {
        throw createError(404, `Offer ${offerId} not found for this line`, {
          code: 'CHECKOUT_OFFER_NOT_FOUND',
        });
      }
      // Only a priced offer is payable — same gate as manual selection.
      if (offer.reason) {
        throw createError(409, `Offer is not selectable: ${offer.reason}`, {
          code: 'CHECKOUT_OFFER_NOT_SELECTABLE',
        });
      }

      const quantity = offer.adjustedQty ?? offer.quantity; // qty actually ordered/priced
      // Convert the offer's price from its own currency (DigiKey/Mouser price in USD) into
      // the settlement currency before billing — never charge a USD amount as INR. An offer
      // in a currency without a configured rate is rejected here (fxRateToInr throws 422).
      const fxRate = fxRateToInr(offer.currency ?? DEFAULT_OFFER_CURRENCY);
      const unitAmount = toMinorUnits(offer.unitPrice, fxRate);
      const gross = unitAmount * quantity;

      return {
        lineType: 'service',
        serviceType: 'component_sourcing',
        refType: 'bom_quote_offer',
        refId: offerId,
        name: offer.mpn ?? 'Component',
        // Fall back to the long-form spec when the short description is missing.
        description: offer.description ?? offer.detailedDescription,
        taxCode: offer.hsnCode ?? null,
        quantity,
        unit: 'NoS',
        unitAmount,
        grossAmount: gross,
        discountAmount: 0,
        taxableAmount: gross,
        taxRateBps: 0, // tax computed/snapshotted in a later pass
        taxAmount: 0,
        taxComponents: null,
        lineTotal: gross,
        // Frozen provenance — which offer/source/packaging this line was billed from, plus
        // the original currency/price and the FX rate applied, so the INR amount is
        // reproducible/auditable.
        metadata: {
          offerId,
          source: offer.source,
          packaging: offer.packaging,
          currency: offer.currency, // original offer currency
          unitPrice: offer.unitPrice, // original per-unit price (offer currency)
          fxRate, // rate applied to convert into the settlement currency
          settlementCurrency: DEFAULT_PAYMENT_CURRENCY,
        },
      } satisfies OrderItemDraft;
    });
  };

  return { buildItems };
};

/* --- PAYMENTS PHASE 2 (fulfilment) — re-enable later ---
export const createCsFulfilmentHandler = (_db: DbClient): FulfilmentHandler => ({
  // Minimal for now: component-sourcing has no post-payment "ordered" state yet, so this
  // records the intent. Real fulfilment (place the distributor order / mark the line)
  // is added later without touching the payment core.
  fulfil: async (refId: string): Promise<void> => {
    logger.info({ refId }, 'component-sourcing fulfilment (stub) — offer paid');
  },
});
--- end PHASE 2 --- */

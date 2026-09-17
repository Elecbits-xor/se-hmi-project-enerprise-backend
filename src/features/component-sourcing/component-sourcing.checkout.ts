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
  DEFAULT_PAYMENT_CURRENCY,
  MAX_CHECKOUT_LINES,
} from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import { createFxRepository, createFxService } from '../fx/index.js';
import { createCsCheckoutRepository } from './component-sourcing.checkout.repository.js';

/**
 * Component-sourcing checkout: turn the selected offers into frozen order_items, and
 * (later) fulfil them once paid. Deliberately MINIMAL for now — line amount is the frozen
 * `unit_price × billed qty`, converted from the offer's currency into the settlement
 * currency (INR); tax is snapshotted as 0 (a real tax/margin pass is added later without
 * touching the payment core). Everything is frozen at checkout so a later change to the live
 * offer cache can't alter what was billed.
 */

/** This service's slice of the checkout payload (validated here, not by the core). The
 *  chosen offer ids are enough — an offer already carries its quote line. */
const csCheckoutPayloadSchema = z.object({
  offerIds: z
    .array(z.string().uuid())
    .min(1)
    .max(MAX_CHECKOUT_LINES)
    // Reject duplicates — the same offer must not be billed twice in one checkout.
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Duplicate offer in checkout',
    }),
});

/**
 * A line total: unit price (decimal string in the offer's currency) × quantity × its FX rate, as
 * integer minor units of the settlement currency (INR paise).
 *
 * **Rounded ONCE, at the line.** Rounding per unit and then multiplying multiplies the residue by
 * the quantity: a $0.0130 part at 89.4213 is 116.2477 paise per unit, and 10,000 of them come to
 * ₹24.77 less than the true total — with the sign flipping as the rate moves. High quantities of
 * low-value parts are the normal case on a BOM, so this is where the money actually goes missing.
 */
const lineTotalMinorUnits = (
  price: string | null,
  quantity: number,
  fxRate: number,
): number => Math.round(Number(price ?? '0') * quantity * fxRate * 100);

export const createCsCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const repo = createCsCheckoutRepository(db);
  const fx = createFxService({ repo: createFxRepository(db) });

  const buildItems = async (ctx: CheckoutContext): Promise<OrderItemDraft[]> => {
    const { offerIds } = csCheckoutPayloadSchema.parse(ctx.payload);

    const offers = await repo.findOffers(ctx.orgId, ctx.vendorOrgId, offerIds);
    const byId = new Map(offers.map((o) => [o.offerId, o]));

    // What currency is this basket in? Answered ONCE, before any line is built, and refused
    // rather than guessed.
    //
    // **A missing currency is refused, not assumed.** It used to fall back to USD, reasoning that
    // an unmarked offer came from a distributor and distributors quote dollars. The cost of being
    // wrong is not symmetric: an INR offer saved without its code would be multiplied by the
    // dollar rate and billed at roughly 95x, silently, with nothing in the response to show it.
    // Every priced offer carries a currency — the quote write path requires one — so this refuses
    // a row that should not have been payable in the first place.
    //
    // **Mixed currencies in one basket are refused too.** A vendor quotes one project in one
    // currency (docs/23 §16), and the PO/PI refuses to total a mixed basket — which is the
    // document the customer signed. Converting a mixture here would bill a number that document
    // never states.
    const currencies = new Set<string>();
    for (const offerId of offerIds) {
      // Normalised before comparing: the value comes straight from a distributor payload, so
      // 'usd' and 'USD' are the same currency and must not read as a mixed basket.
      const currency = byId.get(offerId)?.currency?.trim().toUpperCase();
      if (!currency) {
        throw createError(
          422,
          `Offer ${offerId} has no currency, so it cannot be billed`,
          {
            code: 'OFFER_CURRENCY_MISSING',
          },
        );
      }
      currencies.add(currency);
    }
    if (currencies.size > 1) {
      throw createError(
        409,
        `This checkout mixes currencies (${[...currencies].sort().join(', ')}); one vendor's basket is billed in one currency`,
        {
          code: 'CHECKOUT_CURRENCY_MIXED',
          details: { currencies: [...currencies].sort() },
        },
      );
    }

    // One currency, so one rate, fetched once: every line of a checkout must be billed on the
    // same rate, and a rate read per line would also be a query per line.
    const rates = new Map(
      await Promise.all(
        [...currencies].map(
          async (currency) =>
            [
              currency,
              // For the CHARGE, so a rate old enough to be wrong is refused rather than billed.
              await fx.getRateForCharge(currency, DEFAULT_PAYMENT_CURRENCY),
            ] as const,
        ),
      ),
    );

    return offerIds.map((offerId) => {
      const offer = byId.get(offerId);
      if (!offer) {
        // Also the answer when the offer exists but belongs to a DIFFERENT vendor than the one
        // being paid — the lookup is vendor-scoped, so it simply is not found here.
        throw createError(404, `Offer ${offerId} not found for this vendor`, {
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
      // the settlement currency before billing — never charge a USD amount as INR.
      // Present by construction: the loop above refused a missing currency and a mixed basket.
      const rate = rates.get(offer.currency?.trim().toUpperCase() ?? '');
      if (!rate)
        throw createError(422, 'No FX rate for this offer', { code: 'FX_RATE_MISSING' });
      // The LINE is the billed figure and is rounded once; the unit amount is derived from it for
      // display, so `unitAmount × quantity` can be a paisa or two off `lineTotal` by design.
      const gross = lineTotalMinorUnits(offer.unitPrice, quantity, rate.rate);
      const unitAmount = Math.round(gross / quantity);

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
          fxRate: rate.rate, // rate applied to convert into the settlement currency
          // WHICH day's rate. Without it the number above cannot be checked against anything,
          // and "why was this billed at 95.96" has no answer six months later.
          fxAsOf: rate.asOf,
          fxSource: rate.source,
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

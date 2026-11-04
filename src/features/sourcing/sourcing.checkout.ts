import createError from 'http-errors';
// import { logger } from '../../config/logger.js'; // PHASE 2 (fulfilment stub)
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  CheckoutItems,
  // FulfilmentHandler, // PHASE 2 (fulfilment)
  OrderItemDraft,
} from '../payments/checkout.types.js';
import { MAX_CHECKOUT_LINES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';
import {
  assertBillableCurrency,
  createCheckoutMoney,
} from '../payments/checkout.money.js';
import { createUomRepository, resolveDefaultUom } from '../uom/index.js';
import { createSourcingCheckoutRepository } from './sourcing.checkout.repository.js';

/**
 * Component-sourcing checkout: turn the selected offers into frozen order_items, and
 * (later) fulfil them once paid. The line amount is the frozen `quoted_unit_price × billed
 * qty`, converted from the offer's currency into the settlement currency (INR), plus IGST at
 * the rate the offer snapshotted from its tariff line. Everything is frozen at checkout so a
 * later change to the live offer cache can't alter what was billed.
 *
 * Both of those used to be missing, and they were missing together: the line was the
 * DISTRIBUTOR's price with `taxRateBps: 0` beside it, so the customer was billed our cost with
 * no markup and no tax. Margin now lives on the offer (`quoted_unit_price`, see
 * sourcing.uplifts.ts) and the tax rate travels with it, which is why neither is
 * computed here — what was QUOTED is what is BILLED, even if the tariff or the platform margin
 * has moved since.
 */

/** This service's slice of the checkout payload (validated here, not by the core). The
 *  chosen offer ids are enough — an offer already carries its quote line. */
const sourcingCheckoutPayloadSchema = z.object({
  offerIds: z
    .array(z.string().uuid())
    .min(1)
    .max(MAX_CHECKOUT_LINES)
    // Reject duplicates — the same offer must not be billed twice in one checkout.
    .refine((ids) => new Set(ids).size === ids.length, {
      message: 'Duplicate offer in checkout',
    }),
});

export const createSourcingCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const repo = createSourcingCheckoutRepository(db);
  const uomRepo = createUomRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<CheckoutItems> => {
    const { offerIds } = sourcingCheckoutPayloadSchema.parse(ctx.payload);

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
      // 'usd' and 'USD' are the same currency and must not read as a mixed basket. A MISSING one
      // is refused by the converter below, which owns that rule for every service.
      const currency = byId.get(offerId)?.currency?.trim().toUpperCase();
      if (!currency) {
        throw createError(
          422,
          `Offer ${offerId} has no currency, so it cannot be billed`,
          { code: 'OFFER_CURRENCY_MISSING' },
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

    // One currency, so one rate, resolved once — the converter caches per checkout, so every line
    // is billed on the same number and the basket costs one rate query rather than one per line.
    // It refuses a currency we cannot bill and a rate too old to bill on.
    //
    // The basket settles in its OWN currency: a dollar quote is charged in dollars, so the rate
    // below is an identity and the customer pays the figure the quote states. The converter is
    // built here rather than at contributor construction because the currency it settles in is
    // not known until the basket has been read.
    const currency = assertBillableCurrency([...currencies][0]);
    const money = createCheckoutMoney(db, currency);
    const rate = await money.rateFor(currency);

    // What a line falls back to when its offer predates the unit column. Resolved ONCE for the
    // basket rather than per line: a hundred-line BOM must not become a hundred catalogue reads,
    // and every line in one basket must fall back to the same row.
    const defaultUom = await resolveDefaultUom(uomRepo);

    const items = offerIds.map((offerId) => {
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

      // An offer with no reason code but no quoted price either is a row that predates MCMA or
      // was written by a path that did not price it. Billing it would mean falling back to some
      // other number, and every candidate is the wrong one — refuse instead.
      if (offer.quotedUnitPrice == null) {
        throw createError(
          422,
          `Offer ${offerId} has no quoted price, so it cannot be billed`,
          {
            code: 'OFFER_NOT_PRICED',
          },
        );
      }

      const quantity = offer.adjustedQty ?? offer.quantity; // qty actually ordered/priced
      // The offer's QUOTED price, billed in the currency it was quoted in — a DigiKey line priced
      // in USD is charged in USD, never as the same number of rupees.
      // The LINE is the billed figure and is rounded once; the unit amount is derived from it for
      // display, so `unitAmount × quantity` can be a paisa or two off `lineTotal` by design.
      const taxable = money.toMinorUnits(offer.quotedUnitPrice, rate, quantity);

      // Output GST, at the rate frozen on the offer — NOT `igst_percent`, which is the import
      // tax we pay at customs and reclaim as input tax credit. Billing that one would charge the
      // customer for a cost we do not bear; it happened to produce the right number only while
      // the two rates matched.
      //
      // Per LINE rather than per order: the rate is a property of the part's HSN heading, and one
      // BOM legitimately mixes headings, so a single order-level rate could not state what is
      // owed. The other three services apply one rate to the offer subtotal because each of them
      // is a single supply; this is the same rule one level down, in the same field and the same
      // unit, so an order line reads identically whichever service produced it.
      const { taxRateBps } = offer;
      const taxAmount = Math.round((taxable * taxRateBps) / 10_000);
      const gross = taxable + taxAmount;
      const unitAmount = Math.round(gross / quantity);

      /*
       * The catalogue's MPN, what the customer typed on the BOM line, or the item's own name —
       * and nothing else.
       *
       * This used to fall back to the literal 'Component', which is how a vendor-won basket came
       * to bill lines that named no part: the placeholder made an unidentifiable line look like a
       * billable one, and it travelled onto the invoice and into the receipt at the goods-in gate,
       * where it told nobody what had arrived.
       *
       * `item_name` is the third arm, and it is why `raw_mpn` being nullable did not reopen that
       * hole. A material line ("Isopropyl alcohol 99%, 5 L") has no part number by nature and
       * bills under its name; a line with NEITHER is a broken row rather than a nameless part,
       * which is still the one case where stopping beats guessing.
       */
      const name = offer.mpn ?? offer.rawMpn ?? offer.itemName;
      if (!name) {
        throw createError(422, `Offer ${offerId} has no part to bill against`, {
          code: 'OFFER_LINE_UNIDENTIFIED',
        });
      }

      return {
        lineType: 'service',
        serviceType: 'component_sourcing',
        refType: 'bom_quote_offer',
        refId: offerId,
        name,
        // Fall back to the long-form spec when the short description is missing.
        description: offer.description ?? offer.detailedDescription,
        taxCode: offer.hsnCode ?? null,
        quantity,
        /*
         * The unit and the form the OFFER was priced in, carried through rather than retyped.
         *
         * This line used to read `unit: 'NoS'` — a literal, on the one service whose offer
         * carries a real unit snapshot. A BOM is not all pieces: it carries wire, sleeving and
         * solder, and billing those as "NoS" told the goods-in gate to count metres as items.
         *
         * The fallback is the count unit, not null, because a billed line has to state what its
         * quantity means. It only applies to offers written before `bom_quote_offers.uom`
         * existed — 376 of 6,092 — and pieces is what those were quoted as.
         */
        uom: offer.uom ?? defaultUom,
        // Null when the supplier's wording matched nothing in the catalogue; `supplierPackaging`
        // in the metadata below keeps their words either way.
        packaging: offer.packaging,
        unitAmount,
        grossAmount: gross,
        discountAmount: 0,
        taxableAmount: taxable,
        taxRateBps,
        taxAmount,
        taxComponents: null,
        lineTotal: gross,
        // Frozen provenance — which offer/source/packaging this line was billed from, plus
        // the original currency/price and the FX rate applied, so the billed amount is
        // reproducible/auditable.
        metadata: {
          offerId,
          source: offer.source,
          packaging: offer.supplierPackaging,
          // The original price and how it became the billed figure: currency, amount, rate, the day
          // that rate belongs to and who published it. Same block on every service's lines.
          ...money.provenance(offer.quotedUnitPrice, rate, 'unit'),
          // The QUOTED unit, under a name that says which side of the boundary it is on.
          // It used to be `unitPrice` and used to hold the DISTRIBUTOR's price; both the value
          // and the name changed, so keeping the old key would have left rows written before
          // and after this change looking identical while meaning opposite things.
          //
          // Our buy price is deliberately not here at all. The margin stays recoverable from
          // `bom_quote_offers`, which `refId` names, so nothing is lost by keeping it off a
          // record the customer's order owns.
          quotedUnitPrice: offer.quotedUnitPrice,
        },
      } satisfies OrderItemDraft;
    });

    return { items, currency };
  };

  return { buildItems };
};

/* --- PAYMENTS PHASE 2 (fulfilment) — re-enable later ---
export const createSourcingFulfilmentHandler = (_db: DbClient): FulfilmentHandler => ({
  // Minimal for now: component-sourcing has no post-payment "ordered" state yet, so this
  // records the intent. Real fulfilment (place the distributor order / mark the line)
  // is added later without touching the payment core.
  fulfil: async (refId: string): Promise<void> => {
    logger.info({ refId }, 'component-sourcing fulfilment (stub) — offer paid');
  },
});
--- end PHASE 2 --- */

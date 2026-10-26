import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  CheckoutItems,
  OrderItemDraft,
} from '../payments/checkout.types.js';
import {
  assertBillableCurrency,
  createCheckoutMoney,
} from '../payments/checkout.money.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';

/**
 * Box-build checkout: turn the accepted box build offer into billable order items.
 *
 * The PO→PI `pi_accepted` gate is enforced once in the core checkout service, so this contributor
 * builds the box build line from the accepted offer and the project.
 *
 * The offer is quoted in the vendor's own currency and BILLED in it, with the rate that produced
 * the figure frozen onto the line beside the amount it came from — an identity while the order
 * settles where it was quoted, and a real rate the day it does not.
 */
export const createBoxBuildCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const projectRepo = createBoxBuildRepository(db);
  const quotesRepo = createBoxBuildQuotesRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<CheckoutItems> => {
    const project = await projectRepo.findById(ctx.orgId, ctx.projectId);
    if (!project) {
      throw createError(404, 'Project not found', {
        code: 'CHECKOUT_BOXBUILD_NOT_FOUND',
      });
    }

    const acceptedOffer = await quotesRepo.findAcceptedOffer(ctx.orgId, ctx.projectId);
    if (!acceptedOffer) {
      throw createError(409, 'No accepted quote found for box build checkout', {
        code: 'CHECKOUT_NO_ACCEPTED_QUOTE',
      });
    }

    // The offer is in the VENDOR'S currency — box build has no API-sourced prices, so nothing
    // pins it to one, and `INR | USD` are both legitimate here. This used to multiply by 100 and
    // never read `currency`, which billed a $1,200 quote as ₹1,200: a ninety-fifth of the price,
    // with nothing in the response to show it. A missing, unsupported or stale rate refuses here.
    // The quote settles in its OWN currency: a dollar quote is charged in dollars, so the rate
    // below is an identity. The converter is built here rather than at contributor construction
    // because what it settles in is not known until the accepted offer has been read.
    const currency = assertBillableCurrency(acceptedOffer.currency);
    const money = createCheckoutMoney(db, currency);
    const rate = await money.rateFor(currency);

    // Converted once each, and the TOTAL derived from them rather than converted separately: a
    // third independent rounding could leave `lineTotal` a paisa off `taxable + tax`, which is a
    // row whose own arithmetic does not hold.
    const subtotalMinor = money.toMinorUnits(acceptedOffer.subtotalAmount, rate);
    const taxMinor = money.toMinorUnits(acceptedOffer.taxAmount, rate);
    const totalMinor = subtotalMinor + taxMinor;

    // The quote's own total must agree with its parts. It always does for an offer written by the
    // pricing code, which derives one from the other — but a seeded or hand-corrected row could
    // disagree, and then the customer is billed a figure the offer does not state. Refuse rather
    // than pick one silently.
    if (money.toMinorUnits(acceptedOffer.totalAmount, rate) !== totalMinor) {
      throw createError(422, 'This quote does not add up: total is not subtotal + tax', {
        code: 'QUOTE_TOTAL_MISMATCH',
        details: {
          subtotal: acceptedOffer.subtotalAmount,
          tax: acceptedOffer.taxAmount,
          total: acceptedOffer.totalAmount,
        },
      });
    }
    const units = project.totalUnits || 1;

    const items = [
      {
        lineType: 'service',
        serviceType: 'boxbuild',
        refType: 'boxbuild_project',
        refId: ctx.projectId,
        name: project.projectName,
        description: project.description,
        taxCode: null,
        quantity: units,
        unit: 'NoS',
        unitAmount: units > 0 ? Math.round(totalMinor / units) : totalMinor,
        grossAmount: totalMinor,
        discountAmount: 0,
        taxableAmount: subtotalMinor,
        taxRateBps: acceptedOffer.taxRateBps,
        taxAmount: taxMinor,
        taxComponents: null,
        lineTotal: totalMinor,
        metadata: {
          boardsCount: project.boardsCount,
          totalUnits: project.totalUnits,
          acceptedOfferId: acceptedOffer.id,
          // How the rupee figure was reached — the quote's own currency and total, the rate, the
          // day it belongs to and who published it. An invoice showing a USD quote as a rupee
          // charge has to be able to explain itself months later.
          ...money.provenance(acceptedOffer.totalAmount, rate),
        },
      } satisfies OrderItemDraft,
    ];

    return { items, currency };
  };

  return { buildItems };
};

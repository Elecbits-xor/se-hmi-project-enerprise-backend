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
import { createUomRepository, resolveDefaultUom } from '../uom/index.js';
import { createFabRepository } from './fab.repository.js';
import { createFabQuoteRepository } from './fab.quote.repository.js';

/**
 * PCB-fabrication checkout: turn the fabrication project into a single billable order line. The
 * project IS the thing being ordered, so the segment needs no payload — the contributor uses
 * `ctx.projectId` (the order's project, already org-validated by the core).
 *
 * The PO→PI `pi_accepted` gate (and the party/tax snapshot it carries) is enforced ONCE in the
 * core checkout service, not per contributor — so this file only builds the fabrication line.
 *
 * The amount is the ACCEPTED offer's total, billed in the currency the vendor quoted it in
 * and frozen onto the line together with the rate that produced it — an identity rate while the
 * order settles where it was quoted, and a real one the day it does not.
 */

export const createFabCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const quoteRepo = createFabQuoteRepository(db);
  const uomRepo = createUomRepository(db);
  const repo = createFabRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<CheckoutItems> => {
    // The order's project must be a fabrication project in the caller's org — findById returns
    // nothing for a wrong-kind id, so this also rejects a `pcb_fabrication` segment pointed at a
    // non-fab project.
    const project = await repo.findById(ctx.orgId, ctx.projectId);
    if (!project) {
      throw createError(404, `Project not found`, {
        code: 'CHECKOUT_FAB_NOT_FOUND',
      });
    }

    // The accepted offer is what the customer agreed to pay, and the ONLY source of the amount.
    // This used to bill a hardcoded placeholder, which meant a real fabrication order was billed
    // ₹1,000 whatever the vendor quoted.
    const acceptedOffer = await quoteRepo.findAcceptedOffer(ctx.orgId, ctx.projectId);
    if (!acceptedOffer) {
      throw createError(409, 'No accepted quote found for this project', {
        code: 'CHECKOUT_NO_ACCEPTED_QUOTE',
      });
    }
    // An order records ONE seller, so a line from another vendor would contradict its own header.
    // Unreachable while an open PO/PI pins the acceptance, which is exactly why it is cheap to
    // assert rather than to reason about from two files away.
    if (acceptedOffer.quotedByOrgId !== ctx.vendorOrgId) {
      throw createError(409, 'The accepted quote belongs to a different vendor', {
        code: 'CHECKOUT_OFFER_WRONG_VENDOR',
      });
    }

    // The quote settles in its OWN currency: a dollar quote is charged in dollars, so the rate
    // below is an identity. Rounded once, and refused outright when the currency is unsupported
    // or the rate too old to bill on. The converter is built here rather than at contributor
    // construction because what it settles in is not known until the accepted offer is read.
    const currency = assertBillableCurrency(acceptedOffer.currency);
    const money = createCheckoutMoney(db, currency);
    const rate = await money.rateFor(currency);

    // One catalogue read per checkout, through the shared resolver: four contributors writing
    // the same unit by hand is four places for it to drift (see uom.defaults.ts).
    const defaultUom = await resolveDefaultUom(uomRepo);

    /*
     * Converted once each, and the TOTAL derived from them rather than converted separately: a
     * third independent rounding could leave `lineTotal` a paisa off `taxable + tax`, which is a
     * row whose own arithmetic does not hold. Same shape box build and assembly use.
     *
     * The tax is now READ from the offer rather than inferred from the gap between its two
     * amounts. It used to be derived, because the offer carried only a subtotal and a
     * GST-inclusive total; it carries `tax_rate_bps` and `tax_amount` of its own now, so the
     * figure billed is the figure quoted instead of one reconstructed by subtraction.
     */
    const taxable = money.toMinorUnits(acceptedOffer.subtotalAmount, rate);
    const tax = money.toMinorUnits(acceptedOffer.taxAmount, rate);
    const total = taxable + tax;
    const taxRateBps = acceptedOffer.taxRateBps;

    // The quote's own total must agree with its parts. It always does for an offer written by
    // the pricing code, which derives one from the other — but a seeded or hand-corrected row
    // could disagree, and then the customer is billed a figure the offer does not state.
    if (money.toMinorUnits(acceptedOffer.totalAmount, rate) !== total) {
      throw createError(422, 'This quote does not add up: total is not subtotal + tax', {
        code: 'QUOTE_TOTAL_MISMATCH',
        details: {
          subtotal: acceptedOffer.subtotalAmount,
          tax: acceptedOffer.taxAmount,
          total: acceptedOffer.totalAmount,
        },
      });
    }
    // What was ordered. A zero would make the derived unit amount a division by zero, and a
    // fabrication project with no boards is not a thing anyone can bill.
    const quantity = project.pcbQuantity > 0 ? project.pcbQuantity : 1;

    const items = [
      {
        lineType: 'service',
        serviceType: 'pcb_fabrication',
        refType: 'fab_project',
        refId: ctx.projectId,
        name: project.name,
        description: project.description,
        taxCode: null,
        // The boards the customer ordered, with the unit amount DERIVED from the line — the same
        // shape box build uses. The quote's total already covers the whole run (it is
        // Σ quantity × unitCost), so the line total is the billed figure and the unit amount is
        // for display; after rounding, `unitAmount × quantity` can sit a paisa off it.
        quantity,
        /*
         * Counted in whole boards, and the only unit this line can honestly state.
         *
         * The quote's own `cost_breakdown` is an array, and its sub-lines carry units of their
         * own that legitimately disagree — a run priced per board alongside a tooling charge
         * priced per job. There is no principled way to collapse those into one figure, so the
         * ORDER line declares what its quantity is counted in and the breakdown keeps the
         * detail. Same value this line has always written, as a catalogue snapshot instead of
         * the literal 'NoS'.
         */
        uom: defaultUom,
        // No packaging at order time: a fabrication run quotes a job, not a packaged part. The
        // dispatcher states the form when the consignment is actually packed.
        packaging: null,
        unitAmount: Math.round(total / quantity),
        grossAmount: total,
        discountAmount: 0,
        taxableAmount: taxable,
        taxRateBps,
        taxAmount: tax,
        taxComponents: null,
        // The parts, not a third conversion: a line whose total disagrees with taxable + tax is a
        // row nothing downstream can reconcile.
        lineTotal: taxable + tax,
        metadata: {
          acceptedOfferId: acceptedOffer.id,
          source: acceptedOffer.source,
          pcbQuantity: project.pcbQuantity,
          // The quote's own currency and total, the rate applied, the day it belongs to and who
          // published it — so the charge can be reconciled to the quote it came from, including
          // the day a settlement currency differs from the quoted one.
          ...money.provenance(acceptedOffer.totalAmount, rate),
        },
      } satisfies OrderItemDraft,
    ];

    return { items, currency };
  };

  return { buildItems };
};

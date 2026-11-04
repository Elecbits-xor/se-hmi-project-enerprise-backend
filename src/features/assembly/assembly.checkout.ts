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
import { createAssemblyRepository } from './assembly.repository.js';
import { createAssemblyQuotesRepository } from './assembly.quotes.repository.js';

/**
 * PCB-assembly checkout: turn the assembly project into a single billable order line. The
 * project IS the thing being ordered, so the segment needs no payload — the contributor
 * uses `ctx.projectId` (the order's project, already org-validated by the core).
 *
 * The PO→PI `pi_accepted` gate (and the party/tax snapshot it carries) is enforced ONCE in the
 * core checkout service, not per contributor — so this file only builds the assembly line.
 *
 * The amount is the ACCEPTED offer's total, billed in the currency the vendor quoted it in
 * and frozen onto the line together with the rate that produced it — an identity rate while the
 * order settles where it was quoted, and a real one the day it does not.
 */

export const createAssemblyCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const quoteRepo = createAssemblyQuotesRepository(db);
  const uomRepo = createUomRepository(db);
  const repo = createAssemblyRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<CheckoutItems> => {
    // The order's project must be an assembly project in the caller's org — findById
    // returns nothing for a wrong-kind (e.g. component-sourcing) id, so this also rejects
    // a `pcb_assembly` segment pointed at a non-assembly project.
    const project = await repo.findById(ctx.orgId, ctx.projectId);
    if (!project) {
      throw createError(404, `Project not found`, {
        code: 'CHECKOUT_ASSEMBLY_NOT_FOUND',
      });
    }

    // The accepted offer is what the customer agreed to pay, and the ONLY source of the amount.
    // This used to bill a hardcoded placeholder, which meant a real assembly order was billed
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

    // Converted once each, and the TOTAL derived from them rather than converted separately: a
    // third independent rounding could leave `lineTotal` a paisa off `taxable + tax`, which is a
    // row whose own arithmetic does not hold. Same shape box build's contributor uses.
    const subtotal = money.toMinorUnits(acceptedOffer.subtotalAmount, rate);
    const taxMinor = money.toMinorUnits(acceptedOffer.taxAmount, rate);
    const total = subtotal + taxMinor;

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

    // What the vendor priced. A zero would make the derived unit amount a division by zero.
    const quantity = acceptedOffer.boardsCount > 0 ? acceptedOffer.boardsCount : 1;

    const items = [
      {
        lineType: 'service',
        serviceType: 'pcb_assembly',
        refType: 'assembly_project',
        refId: ctx.projectId,
        name: project.name,
        description: project.description,
        taxCode: null,
        // The boards this quote was priced for, with the unit amount DERIVED from the line — the
        // same shape box build uses. The offer's count is used rather than the project's current
        // one: if the project changed after quoting, what was agreed is what is billed. The line
        // total stays the billed figure, so `unitAmount × quantity` can sit a paisa off it.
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
        // No packaging at order time: a assembly job quotes a job, not a packaged part. The
        // dispatcher states the form when the consignment is actually packed.
        packaging: null,
        unitAmount: Math.round(total / quantity),
        grossAmount: total,
        discountAmount: 0,
        // The PRE-TAX figure is what is taxable, and the rate the vendor quoted is what is
        // charged on it. This used to be hardcoded to a zero rate on the grounds that an
        // assembly total was always its own subtotal — true until the offer gained a tax rate,
        // and it would have silently billed the tax as if it were part of the taxable base.
        taxableAmount: subtotal,
        taxRateBps: acceptedOffer.taxRateBps,
        taxAmount: taxMinor,
        taxComponents: null,
        lineTotal: total,
        metadata: {
          acceptedOfferId: acceptedOffer.id,
          boardsCount: acceptedOffer.boardsCount,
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

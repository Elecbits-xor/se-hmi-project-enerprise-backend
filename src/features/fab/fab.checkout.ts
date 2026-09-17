import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  OrderItemDraft,
} from '../payments/checkout.types.js';
import { createCheckoutMoney } from '../payments/checkout.money.js';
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
 * The amount is the ACCEPTED offer's total, converted from the vendor's own currency into the
 * settlement currency on the stored rate of the day, and frozen onto the line together with the
 * rate that produced it.
 */

export const createFabCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const quoteRepo = createFabQuoteRepository(db);
  const money = createCheckoutMoney(db);
  const repo = createFabRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<OrderItemDraft[]> => {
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

    // Converted from the vendor's own currency on the stored rate of the day, rounded once, and
    // refused outright when the rate is missing, unsupported or too old to bill on.
    const rate = await money.rateFor(acceptedOffer.currency);
    const total = money.toMinorUnits(acceptedOffer.totalAmount, rate);

    // The fab total is GST-INCLUSIVE — `fab.quote.service` computes it as subtotal + GST, and the
    // API path hardcodes 18%. Billing that figure as `taxableAmount` with zero tax would overstate
    // the order's taxable value by the GST and report none of it, which lands on the PI; a later
    // tax pass would then apply GST on top of GST. The tax is therefore derived from the two
    // amounts the offer already carries, rather than trusted from the jsonb breakdown, so a
    // vendor-entered row with no GST simply comes out as zero tax.
    const taxable = money.toMinorUnits(acceptedOffer.subtotalAmount, rate);
    const tax = Math.max(0, total - taxable);
    const taxRateBps = taxable > 0 ? Math.round((tax * 10_000) / taxable) : 0;
    // What was ordered. A zero would make the derived unit amount a division by zero, and a
    // fabrication project with no boards is not a thing anyone can bill.
    const quantity = project.pcbQuantity > 0 ? project.pcbQuantity : 1;

    return [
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
        unit: 'NoS',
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
          // published it — so a rupee charge against a foreign-currency quote can be explained.
          ...money.provenance(acceptedOffer.totalAmount, rate),
        },
      } satisfies OrderItemDraft,
    ];
  };

  return { buildItems };
};

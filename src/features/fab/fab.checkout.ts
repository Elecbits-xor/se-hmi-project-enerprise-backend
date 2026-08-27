import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  OrderItemDraft,
} from '../payments/checkout.types.js';
import { createFabQuoteRepository } from './fab.quote.repository.js';
import { createFabRepository } from './fab.repository.js';

/**
 * PCB-fabrication checkout: turn the fabrication project into a single billable order line. The
 * project IS the thing being ordered, so the segment needs no payload — the contributor uses
 * `ctx.projectId` (the order's project, already org-validated by the core).
 *
 * Checkout requires an ACCEPTED fab quote (fab_quotes.accepted_org_selection_id): without one
 * the customer hasn't chosen a vendor/offer, so there's nothing to bill — a 409, not a charge.
 * The billed AMOUNT is still a PLACEHOLDER for now; wiring the accepted offer's real total is the
 * only remaining change here. Everything is frozen onto the order line at checkout.
 */

// TODO(fab-quoting): placeholder price in minor units (₹1000 in paise) until the accepted fab
// quote's total is read here. Replace with the quoted amount; do NOT ship real orders on this.
const DUMMY_FAB_AMOUNT = 100_000;

export const createFabCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const repo = createFabRepository(db);
  const quotes = createFabQuoteRepository(db);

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

    // Only an ACCEPTED quote is billable — checkout can't invent a price. Without one the
    // customer hasn't chosen a vendor/offer yet, so there is nothing to charge. (The amount below
    // is still a placeholder; this gate is the real check.)
    const accepted = await quotes.findAcceptedOffer(ctx.orgId, ctx.projectId);
    if (!accepted) {
      throw createError(409, 'No accepted quote for this project', {
        code: 'CHECKOUT_NO_ACCEPTED_QUOTE',
      });
    }

    return [
      {
        lineType: 'service',
        serviceType: 'pcb_fabrication',
        refType: 'fab_project',
        refId: ctx.projectId,
        name: project.name,
        description: project.description,
        taxCode: null,
        quantity: 20,
        unit: 'NoS',
        unitAmount: DUMMY_FAB_AMOUNT,
        grossAmount: DUMMY_FAB_AMOUNT,
        discountAmount: 0,
        taxableAmount: DUMMY_FAB_AMOUNT,
        taxRateBps: 0, // tax computed/snapshotted in a later pass
        taxAmount: 0,
        taxComponents: null,
        lineTotal: DUMMY_FAB_AMOUNT,
        metadata: {},
      } satisfies OrderItemDraft,
    ];
  };

  return { buildItems };
};

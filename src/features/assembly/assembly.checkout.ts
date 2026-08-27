import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  OrderItemDraft,
} from '../payments/checkout.types.js';
import { createAssemblyQuotesRepository } from './assembly.quotes.repository.js';
import { createAssemblyRepository } from './assembly.repository.js';

/**
 * PCB-assembly checkout: turn the assembly project into a single billable order line. The
 * project IS the thing being ordered, so the segment needs no payload — the contributor
 * uses `ctx.projectId` (the order's project, already org-validated by the core).
 *
 * Checkout requires an ACCEPTED assembly quote (assembly_quotes.accepted_org_selection_id):
 * without one the customer hasn't chosen a vendor/offer, so there's nothing to bill — a 409, not
 * a charge. The billed AMOUNT is still a PLACEHOLDER for now; wiring the accepted offer's real
 * total is the only remaining change here. Everything is frozen onto the order line at checkout.
 */

// TODO(assembly-quoting): placeholder price in minor units (₹1000 in paise) until the accepted
// quote's total is read here. Replace with the quoted amount; do NOT ship real orders on this.
const DUMMY_ASSEMBLY_AMOUNT = 100_000;

export const createAssemblyCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const repo = createAssemblyRepository(db);
  const quotes = createAssemblyQuotesRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<OrderItemDraft[]> => {
    // The order's project must be an assembly project in the caller's org — findById
    // returns nothing for a wrong-kind (e.g. component-sourcing) id, so this also rejects
    // a `pcb_assembly` segment pointed at a non-assembly project.
    const project = await repo.findById(ctx.orgId, ctx.projectId);
    if (!project) {
      throw createError(404, `Project not found`, {
        code: 'CHECKOUT_ASSEMBLY_NOT_FOUND',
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
        serviceType: 'pcb_assembly',
        refType: 'assembly_project',
        refId: ctx.projectId,
        name: project.name,
        description: project.description,
        taxCode: null,
        quantity: 20,
        unit: 'NoS',
        unitAmount: DUMMY_ASSEMBLY_AMOUNT,
        grossAmount: DUMMY_ASSEMBLY_AMOUNT,
        discountAmount: 0,
        taxableAmount: DUMMY_ASSEMBLY_AMOUNT,
        taxRateBps: 0, // tax computed/snapshotted in a later pass
        taxAmount: 0,
        taxComponents: null,
        lineTotal: DUMMY_ASSEMBLY_AMOUNT,
        metadata: {},
      } satisfies OrderItemDraft,
    ];
  };

  return { buildItems };
};

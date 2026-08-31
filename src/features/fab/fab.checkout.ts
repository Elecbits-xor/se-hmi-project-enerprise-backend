import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  OrderItemDraft,
} from '../payments/checkout.types.js';
import { createFabRepository } from './fab.repository.js';

/**
 * PCB-fabrication checkout: turn the fabrication project into a single billable order line. The
 * project IS the thing being ordered, so the segment needs no payload — the contributor uses
 * `ctx.projectId` (the order's project, already org-validated by the core).
 *
 * The PO→PI `pi_accepted` gate (and the party/tax snapshot it carries) is enforced ONCE in the
 * core checkout service, not per contributor — so this file only builds the fabrication line. The
 * billed AMOUNT is still a PLACEHOLDER; wiring the accepted offer's real total is the only
 * remaining change here. Everything is frozen onto the order line at checkout.
 */

// TODO(fab-quoting): placeholder price in minor units (₹1000 in paise) until the accepted fab
// quote's total is read here. Replace with the quoted amount; do NOT ship real orders on this.
const DUMMY_FAB_AMOUNT = 100_000;

export const createFabCheckoutContributor = (db: DbClient): CheckoutContributor => {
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

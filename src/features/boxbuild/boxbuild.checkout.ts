import createError from 'http-errors';
import type { DbClient } from '../../db/client.js';
import type {
  CheckoutContext,
  CheckoutContributor,
  OrderItemDraft,
} from '../payments/checkout.types.js';
import { createBoxBuildRepository } from './boxbuild.repository.js';
import { createBoxBuildQuotesRepository } from './boxbuild.quotes.repository.js';

/**
 * Box-build checkout: turn the accepted box build offer into billable order items.
 *
 * The PO→PI `pi_accepted` gate is enforced once in the core checkout service,
 * so this contributor builds the boxbuild line items from the accepted offer and project.
 */
export const createBoxBuildCheckoutContributor = (db: DbClient): CheckoutContributor => {
  const projectRepo = createBoxBuildRepository(db);
  const quotesRepo = createBoxBuildQuotesRepository(db);

  const buildItems = async (ctx: CheckoutContext): Promise<OrderItemDraft[]> => {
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

    // Money conversion: major units to minor units (paise)
    const totalMinor = Math.round(Number(acceptedOffer.totalAmount) * 100);
    const subtotalMinor = Math.round(Number(acceptedOffer.subtotalAmount) * 100);
    const taxMinor = Math.round(Number(acceptedOffer.taxAmount) * 100);
    const units = project.totalUnits || 1;

    return [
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
        },
      } satisfies OrderItemDraft,
    ];
  };

  return { buildItems };
};

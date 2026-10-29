import type { FabQuoteService } from '../../fab/fab.quote.service.js';
import type { FabService } from '../../fab/fab.service.js';
import type { EventMap } from '../notifications.types.js';
import { acceptedIds, customerActor, vendorActor } from './project.helpers.js';

/**
 * PCB fabrication events: which service actions announce what, one map per service, wired by
 * wrapping each service in its controller (docs/43).
 *
 * Only the customer and vendor entry points are mapped. Everything a service calls internally —
 * the automatic share with the sourcing vendor, the copy's RFQ, the mirrored and API-priced
 * quotes, the vendor's price refresh — never passes through the wrapped object, so stays silent.
 */

export const fabEvents: EventMap<FabService> = {
  createProject: ([, ctx], project) => {
    const actor = customerActor(ctx);
    return actor
      ? { type: 'fab.project_received', actor, payload: { projectId: project.id } }
      : null;
  },
};

export const fabQuoteEvents: EventMap<FabQuoteService> = {
  addOfferAsVendor: ([ctx]) => ({
    type: 'fab.quote_drafted',
    actor: vendorActor(ctx),
    payload: { projectId: ctx.projectId, vendorOrgId: ctx.vendorOrgId },
  }),

  // One whole-project offer: a non-null id forwards it, null withdraws it.
  setForwardedOfferAsVendor: ([ctx, input]) => ({
    type: input.offerId === null ? 'fab.quote_withdrawn' : 'fab.quote_submitted',
    actor: vendorActor(ctx),
    payload: { projectId: ctx.projectId, vendorOrgId: ctx.vendorOrgId },
  }),

  setAcceptedQuote: ([ctx, projectId], result) => {
    const selectionIds = acceptedIds([result.acceptedSelectionId]);
    const actor = customerActor(ctx);
    if (!actor || selectionIds.length === 0) return null;
    return { type: 'fab.quote_accepted', actor, payload: { projectId, selectionIds } };
  },
};

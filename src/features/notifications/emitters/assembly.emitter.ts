import type { AssemblyQuotesService } from '../../assembly/assembly.quotes.service.js';
import type { AssemblyService } from '../../assembly/assembly.service.js';
import type { EventMap } from '../notifications.types.js';
import { acceptedIds, customerActor, vendorActor } from './project.helpers.js';

/**
 * PCB assembly events: which service actions announce what, one map per service, wired by
 * wrapping each service in its controller (docs/43).
 *
 * Only the customer and vendor entry points are mapped. The platform (god-mode) create and quote
 * methods are left out, and so is everything a service calls internally — the automatic share
 * with the sourcing vendor, the copy's RFQ, the mirrored and rate-card quotes — because those
 * calls never pass through the wrapped object.
 */

export const assemblyEvents: EventMap<AssemblyService> = {
  createProject: ([, ctx], project) => {
    const actor = customerActor(ctx);
    return actor
      ? { type: 'assembly.project_received', actor, payload: { projectId: project.id } }
      : null;
  },
};

export const assemblyQuoteEvents: EventMap<AssemblyQuotesService> = {
  addOfferAsVendor: ([ctx]) => ({
    type: 'assembly.quote_drafted',
    actor: vendorActor(ctx),
    payload: { projectId: ctx.projectId, vendorOrgId: ctx.vendorOrgId },
  }),

  // One whole-project offer: a non-null id forwards it, null withdraws it.
  setForwardedOfferAsVendor: ([ctx, input]) => ({
    type:
      input.offerId === null ? 'assembly.quote_withdrawn' : 'assembly.quote_submitted',
    actor: vendorActor(ctx),
    payload: { projectId: ctx.projectId, vendorOrgId: ctx.vendorOrgId },
  }),

  setAcceptedQuote: ([ctx, projectId], result) => {
    const selectionIds = acceptedIds([result.acceptedSelectionId]);
    const actor = customerActor(ctx);
    if (!actor || selectionIds.length === 0) return null;
    return {
      type: 'assembly.quote_accepted',
      actor,
      payload: { projectId, selectionIds },
    };
  },
};

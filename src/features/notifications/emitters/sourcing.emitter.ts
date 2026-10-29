import type { SourcingService } from '../../sourcing/sourcing.service.js';
import type { SourcingVendorQuotesService } from '../../sourcing/sourcing.vendor-quotes.service.js';
import type { EventMap, NotifyInput } from '../notifications.types.js';
import { acceptedIds, customerActor, vendorActor } from './project.helpers.js';

/**
 * Component sourcing events: which service actions announce what, one map per service, wired by
 * wrapping each service in its controller (docs/43).
 *
 * Only the customer and vendor entry points are mapped. The platform (god-mode) create is left
 * out, and so is everything a service calls internally — the automatic share with the sourcing
 * vendor, the copy's RFQ, the mirrored quotes — because those calls never pass through the
 * wrapped object. A person's RFQ share is announced by `rfq.emitter.ts`.
 */

export const sourcingEvents: EventMap<SourcingService> = {
  createProject: ([, ctx], project) => {
    const actor = customerActor(ctx);
    return actor
      ? { type: 'sourcing.project_received', actor, payload: { projectId: project.id } }
      : null;
  },

  setSelections: ([ctx, projectId], result) => {
    const selectionIds = acceptedIds(result.applied.map((line) => line.selectionId));
    const actor = customerActor(ctx);
    if (!actor || selectionIds.length === 0) return null;
    return {
      type: 'sourcing.quote_accepted',
      actor,
      payload: { projectId, selectionIds },
    };
  },
};

export const sourcingQuoteEvents: EventMap<SourcingVendorQuotesService> = {
  // Lines the customer already accepted are skipped, so a save can price nothing at all.
  addQuotesAsVendor: ([ctx], result) =>
    result.offers.length === 0
      ? null
      : {
          type: 'sourcing.quote_drafted',
          actor: vendorActor(ctx),
          payload: {
            projectId: ctx.projectId,
            vendorOrgId: ctx.vendorOrgId,
            lineCount: result.offers.length,
          },
        },

  // One bulk call can forward some lines and withdraw others, so it may announce both.
  setForwardedOffersAsVendor: ([ctx], result) => {
    const events: NotifyInput[] = [];
    const base = { projectId: ctx.projectId, vendorOrgId: ctx.vendorOrgId };
    if (result.forwarded > 0) {
      events.push({
        type: 'sourcing.quote_submitted',
        actor: vendorActor(ctx),
        payload: { ...base, lineCount: result.forwarded },
      });
    }
    if (result.withdrawn > 0) {
      events.push({
        type: 'sourcing.quote_withdrawn',
        actor: vendorActor(ctx),
        payload: { ...base, lineCount: result.withdrawn },
      });
    }
    return events;
  },
};

import type { AssemblyQuotesService } from '../../assembly/assembly.quotes.service.js';
import type { AssemblyService } from '../../assembly/assembly.service.js';
import type { FabQuoteService } from '../../fab/fab.quote.service.js';
import type { FabService } from '../../fab/fab.service.js';
import type { RfqService } from '../../rfq/rfq.service.js';
import type { SourcingService } from '../../sourcing/sourcing.service.js';
import type { SourcingVendorQuotesService } from '../../sourcing/sourcing.vendor-quotes.service.js';
import type { EventActor, EventMap, NotifyInput } from '../notifications.types.js';

/**
 * Sourcing / assembly / fabrication events: which service actions announce what, one map per
 * service, wired by wrapping each service in its controller (docs/43).
 *
 * Only the customer and vendor entry points are mapped. The platform (god-mode) create and quote
 * methods are left out on purpose, and so is everything a service calls internally — the
 * automatic share with the sourcing vendor, the copy's RFQ, the mirrored and API-priced quotes —
 * because those calls never pass through the wrapped object.
 */

type CustomerCtx = { orgId: string; membershipId: string };
type VendorCtx = { vendorOrgId: string; projectId: string; membershipId: string };

const customerActor = (ctx: CustomerCtx): EventActor => ({
  membershipId: ctx.membershipId,
  orgId: ctx.orgId,
  portalType: 'customer',
});

const vendorActor = (ctx: VendorCtx): EventActor => ({
  membershipId: ctx.membershipId,
  orgId: ctx.vendorOrgId,
  portalType: 'vendor',
});

const vendorQuote = (ctx: VendorCtx, lineCount: number | null) => ({
  projectId: ctx.projectId,
  vendorOrgId: ctx.vendorOrgId,
  lineCount,
});

// Fab and assembly accept a null creator; with no person acting there is no actor to name.
const projectReceived = (
  ctx: { orgId: string; membershipId: string | null },
  project: { id: string },
): NotifyInput | null => {
  const { membershipId } = ctx;
  if (membershipId === null) return null;
  return {
    type: 'project.received',
    actor: customerActor({ orgId: ctx.orgId, membershipId }),
    payload: { projectId: project.id },
  };
};

/** Fab and assembly forward one whole-project offer: a non-null id submits it, null withdraws. */
const forwardedOffer = (ctx: VendorCtx, offerId: string | null): NotifyInput => ({
  type: offerId === null ? 'quote.withdrawn' : 'quote.submitted',
  actor: vendorActor(ctx),
  payload: vendorQuote(ctx, null),
});

const accepted = (
  ctx: CustomerCtx,
  projectId: string,
  selectionIds: (string | null)[],
): NotifyInput | null => {
  const ids = [...new Set(selectionIds.filter((id): id is string => id !== null))];
  // Clearing an acceptance names no selection, and with it no vendor to tell.
  if (ids.length === 0) return null;
  return {
    type: 'quote.accepted',
    actor: customerActor(ctx),
    payload: { projectId, selectionIds: ids },
  };
};

export const rfqEvents: EventMap<RfqService> = {
  // A null sender is the automatic share on create, which `project.received` already announces.
  sendRfq: ([ctx, projectId, input]) => {
    const { membershipId } = ctx;
    if (membershipId === null) return null;
    return [...new Set(input.vendorOrgIds)].map(
      (vendorOrgId): NotifyInput => ({
        type: 'rfq.sent',
        actor: customerActor({ orgId: ctx.orgId, membershipId }),
        payload: { projectId, vendorOrgId },
      }),
    );
  },
};

export const fabEvents: EventMap<FabService> = {
  createProject: ([, ctx], project) => projectReceived(ctx, project),
};

export const fabQuoteEvents: EventMap<FabQuoteService> = {
  addOfferAsVendor: ([ctx]) => ({
    type: 'quote.drafted',
    actor: vendorActor(ctx),
    payload: vendorQuote(ctx, null),
  }),
  setForwardedOfferAsVendor: ([ctx, input]) => forwardedOffer(ctx, input.offerId),
  setAcceptedQuote: ([ctx, projectId], result) =>
    accepted(ctx, projectId, [result.acceptedSelectionId]),
};

export const assemblyEvents: EventMap<AssemblyService> = {
  createProject: ([, ctx], project) => projectReceived(ctx, project),
};

export const assemblyQuoteEvents: EventMap<AssemblyQuotesService> = {
  addOfferAsVendor: ([ctx]) => ({
    type: 'quote.drafted',
    actor: vendorActor(ctx),
    payload: vendorQuote(ctx, null),
  }),
  setForwardedOfferAsVendor: ([ctx, input]) => forwardedOffer(ctx, input.offerId),
  setAcceptedQuote: ([ctx, projectId], result) =>
    accepted(ctx, projectId, [result.acceptedSelectionId]),
};

export const sourcingEvents: EventMap<SourcingService> = {
  createProject: ([, ctx], project) => projectReceived(ctx, project),
  setSelections: ([ctx, projectId], result) =>
    accepted(
      ctx,
      projectId,
      result.applied.map((line) => line.selectionId),
    ),
};

export const sourcingQuoteEvents: EventMap<SourcingVendorQuotesService> = {
  // Lines the customer already accepted are skipped, so a save can price nothing at all.
  addQuotesAsVendor: ([ctx], result) =>
    result.offers.length === 0
      ? null
      : {
          type: 'quote.drafted',
          actor: vendorActor(ctx),
          payload: vendorQuote(ctx, result.offers.length),
        },
  // One bulk call can forward some lines and withdraw others, so it may announce both.
  setForwardedOffersAsVendor: ([ctx], result) => [
    ...(result.forwarded > 0
      ? [
          {
            type: 'quote.submitted' as const,
            actor: vendorActor(ctx),
            payload: vendorQuote(ctx, result.forwarded),
          },
        ]
      : []),
    ...(result.withdrawn > 0
      ? [
          {
            type: 'quote.withdrawn' as const,
            actor: vendorActor(ctx),
            payload: vendorQuote(ctx, result.withdrawn),
          },
        ]
      : []),
  ],
};

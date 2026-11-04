import type { GrnService } from '../../grn/grn.service.js';
import type { InwardService } from '../../inward/inward.service.js';
import type { EventActor, EventMap } from '../notifications.types.js';

/**
 * Receiving events: which inward and GRN actions announce what. Receiving is the customer's, so
 * every actor is on the customer face. The GRN map is wrapped only around the GRN controller's own
 * calls — inward flows that create a GRN through the raw service stay silent.
 */

const customer = (orgId: string, membershipId: string): EventActor => ({
  membershipId,
  orgId,
  portalType: 'customer',
});

const grnPayload = (grn: Awaited<ReturnType<GrnService['issue']>>) => ({
  grnId: grn.id,
  grnNumber: grn.grnNumber,
  inwardNumber: grn.inwardNumber ?? null,
  vendorName: grn.vendorName ?? null,
  createdByMembershipId: grn.createdByMembershipId ?? null,
});

export const inwardEvents: EventMap<InwardService> = {
  create: ([, ctx], inward) => ({
    type: 'inward.created',
    actor: customer(ctx.orgId, ctx.membershipId),
    payload: {
      inwardId: inward.id,
      inwardNumber: inward.inwardNumber,
      vendorName: inward.vendorName ?? null,
    },
  }),

  createFromOrder: ([, , ctx], inward) => ({
    type: 'inward.created',
    actor: customer(ctx.orgId, ctx.membershipId),
    payload: {
      inwardId: inward.id,
      inwardNumber: inward.inwardNumber,
      vendorName: inward.vendorName ?? null,
    },
  }),

  addDiscrepancy: ([ctx, inwardId], discrepancy) => ({
    type: 'inward.discrepancy_recorded',
    actor: customer(ctx.orgId, ctx.membershipId),
    payload: {
      inwardId,
      discrepancyId: discrepancy.id,
      discrepancyNumber: discrepancy.discrepancyNumber,
      category: discrepancy.category,
    },
  }),
};

export const grnEvents: EventMap<GrnService> = {
  create: ([orgId, , , membershipId], grn) => ({
    type: 'grn.created',
    actor: customer(orgId, membershipId),
    payload: grnPayload(grn),
  }),

  issue: ([orgId, , membershipId], grn) => ({
    type: 'grn.issued',
    actor: customer(orgId, membershipId),
    payload: grnPayload(grn),
  }),

  cancel: ([orgId, , input, membershipId], grn) => ({
    type: 'grn.cancelled',
    actor: customer(orgId, membershipId),
    payload: { ...grnPayload(grn), reason: input.reason },
  }),
};

import type { EventActor } from '../notifications.types.js';

/**
 * The pieces the sourcing, assembly and fab emitters share — each module still maps its own
 * service methods to its own events.
 */

/** The customer who acted, or null when no person did (an automatic or acting-for-customer
 *  create records a null creator) — an event with no actor is not emitted. */
export const customerActor = (ctx: {
  orgId: string;
  membershipId: string | null;
}): EventActor | null =>
  ctx.membershipId === null
    ? null
    : { membershipId: ctx.membershipId, orgId: ctx.orgId, portalType: 'customer' };

export const vendorActor = (ctx: {
  vendorOrgId: string;
  membershipId: string;
}): EventActor => ({
  membershipId: ctx.membershipId,
  orgId: ctx.vendorOrgId,
  portalType: 'vendor',
});

/** The distinct selection ids an accept applied; empty when it only cleared acceptances, which
 *  names no vendor to tell. */
export const acceptedIds = (selectionIds: (string | null)[]): string[] => [
  ...new Set(selectionIds.filter((id): id is string => id !== null)),
];

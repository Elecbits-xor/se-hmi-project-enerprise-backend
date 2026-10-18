import type { PoPiAgreement } from '../../po-pi/po-pi.schema.js';
import type { PoPiService } from '../../po-pi/po-pi.service.js';
import type { EventActor, PoPiEventPayload } from '../events/index.js';
import type { EventMap } from '../withNotifications.js';

/**
 * PO/PI events: which `PoPiService` transitions announce what. Wired by wrapping the service in
 * `po-pi.controller.ts`, so the service itself carries no notification code.
 *
 * The customer acts on `issuePo` / `respondToPi`, the vendor on `respondToPo` / `issuePi`. Every
 * transition returns the re-read agreement, so the payload names the parties and numbers exactly
 * as the caller was shown them.
 */

const customerActor = (ctx: { orgId: string; membershipId: string }): EventActor => ({
  membershipId: ctx.membershipId,
  orgId: ctx.orgId,
  portalType: 'customer',
});

const vendorActor = (ctx: { vendorOrgId: string; membershipId: string }): EventActor => ({
  membershipId: ctx.membershipId,
  orgId: ctx.vendorOrgId,
  portalType: 'vendor',
});

const poPiPayload = (agreement: PoPiAgreement): PoPiEventPayload => ({
  agreementId: agreement.id,
  projectId: agreement.projectId,
  customerOrg: agreement.customerOrg,
  vendorOrg: agreement.vendorOrg,
  poNumber: agreement.poNumber,
  piNumber: agreement.piNumber,
});

export const poPiEvents: EventMap<PoPiService> = {
  issuePo: ([ctx], agreement) => ({
    type: 'po.issued',
    actor: customerActor(ctx),
    payload: poPiPayload(agreement),
  }),

  respondToPi: ([ctx, , input], agreement) =>
    input.action === 'accept'
      ? {
          type: 'pi.accepted',
          actor: customerActor(ctx),
          payload: poPiPayload(agreement),
        }
      : {
          type: 'pi.rejected',
          actor: customerActor(ctx),
          // The schema requires a note on reject, so it is present here.
          payload: { ...poPiPayload(agreement), rejectionNote: input.rejectionNote! },
        },

  respondToPo: ([ctx, , input], agreement) =>
    input.action === 'accept'
      ? { type: 'po.accepted', actor: vendorActor(ctx), payload: poPiPayload(agreement) }
      : {
          type: 'po.rejected',
          actor: vendorActor(ctx),
          payload: { ...poPiPayload(agreement), rejectionNote: input.rejectionNote! },
        },

  issuePi: ([ctx], agreement) => ({
    type: 'pi.issued',
    actor: vendorActor(ctx),
    payload: poPiPayload(agreement),
  }),
};

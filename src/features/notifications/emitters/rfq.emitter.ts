import type { RfqService } from '../../rfq/rfq.service.js';
import type { EventMap, NotifyInput } from '../notifications.types.js';

/**
 * RFQ events: which `RfqService` actions announce what. Wired by wrapping the service in
 * `rfq.controller.ts` only, so the automatic shares other features make through their own RFQ
 * service never announce themselves.
 */

export const rfqEvents: EventMap<RfqService> = {
  // A null sender is the automatic share on create. The vendor is not told of it: a new project
  // is announced to its fixed addresses by `*.project_created` instead.
  sendRfq: ([ctx, projectId, input]) => {
    const { membershipId } = ctx;
    if (membershipId === null) return null;
    return [...new Set(input.vendorOrgIds)].map(
      (vendorOrgId): NotifyInput => ({
        type: 'rfq.sent',
        actor: { membershipId, orgId: ctx.orgId, portalType: 'customer' },
        payload: { projectId, vendorOrgId },
      }),
    );
  },
};

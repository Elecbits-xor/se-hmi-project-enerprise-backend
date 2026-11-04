import type { ChatService } from '../../chat/chat.service.js';
import type { EventMap } from '../notifications.types.js';

/**
 * Chat events: a message between a customer and a vendor announces itself to the other side.
 * Messages on Elecbits' platform thread, and the platform's own sends, announce nothing —
 * platform notifications are out of scope.
 */

export const chatEvents: EventMap<ChatService> = {
  sendAsCustomer: ([ctx, projectId, input], message) =>
    input.type === 'vendor' && input.counterpartyOrgId
      ? {
          type: 'chat.message_sent',
          actor: {
            membershipId: ctx.membershipId,
            orgId: ctx.customerOrgId,
            portalType: 'customer',
          },
          payload: {
            projectId,
            threadId: message.threadId,
            messageId: message.id,
            toPortal: 'vendor',
            toOrgId: input.counterpartyOrgId,
          },
        }
      : null,

  // The vendor's send names no customer org; the processor loads the project's customer.
  sendAsVendor: ([ctx, projectId, input], message) =>
    input.type === 'customer'
      ? {
          type: 'chat.message_sent',
          actor: {
            membershipId: ctx.membershipId,
            orgId: ctx.vendorOrgId,
            portalType: 'vendor',
          },
          payload: {
            projectId,
            threadId: message.threadId,
            messageId: message.id,
            toPortal: 'customer',
            toOrgId: null,
          },
        }
      : null,
};

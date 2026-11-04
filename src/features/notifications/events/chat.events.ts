import { z } from '../../../shared/zod.js';
import { defineEvent } from './envelope.js';

/**
 * Chat events — a message posted on a project thread between a customer and one vendor.
 * Threads with Elecbits' platform face announce nothing (platform notifications are out of
 * scope). The vendor's send names no customer org, so `toOrgId` is null there and the processor
 * loads the project's customer.
 */

const messageSentPayloadSchema = z.object({
  projectId: z.string().uuid(),
  threadId: z.string().uuid(),
  messageId: z.string().uuid(),
  toPortal: z.enum(['customer', 'vendor']),
  toOrgId: z.string().uuid().nullable(),
});

export const chatEvents = [
  defineEvent('chat.message_sent', messageSentPayloadSchema),
] as const;

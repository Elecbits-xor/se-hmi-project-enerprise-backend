import { z } from '../../../shared/zod.js';
import { defineEvent, orgRefSchema } from './envelope.js';

/** PO/PI agreement events — one per transition of the state machine in `po-pi.service.ts`. */

/** Display fields are carried, not re-read, so a notification names the parties as they were
 *  when the action happened — the same reason `notifications.title` is frozen. */
const poPiPayloadSchema = z.object({
  agreementId: z.string().uuid(),
  projectId: z.string().uuid(),
  customerOrg: orgRefSchema,
  vendorOrg: orgRefSchema,
  poNumber: z.string().nullable(),
  piNumber: z.string().nullable(),
});

const poPiRejectedPayloadSchema = poPiPayloadSchema.extend({ rejectionNote: z.string() });

export const poPiEvents = [
  defineEvent('po.issued', poPiPayloadSchema),
  defineEvent('po.accepted', poPiPayloadSchema),
  defineEvent('po.rejected', poPiRejectedPayloadSchema),
  defineEvent('pi.issued', poPiPayloadSchema),
  defineEvent('pi.accepted', poPiPayloadSchema),
  defineEvent('pi.rejected', poPiRejectedPayloadSchema),
] as const;

export type PoPiEventPayload = z.infer<typeof poPiPayloadSchema>;

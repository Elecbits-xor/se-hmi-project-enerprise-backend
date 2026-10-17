import { PORTAL_TYPES } from '../../shared/constants/constants.js';
import { z } from '../../shared/zod.js';

/**
 * The notification event catalogue — every event a feature may announce via `notify()`, as one
 * Zod discriminated union on `type`. It is the contract between the API (which publishes) and the
 * notification processor (which consumes), so both validate against this file and a payload
 * change fails to compile on both sides.
 *
 * An event states a business fact ("PO accepted by m-42"), never who should hear about it —
 * recipients are the processor's rules (docs/42). `type` is free text in the DB, so adding an
 * event here needs no migration.
 */

/** Who acted, and in which face. The processor uses it to leave the actor out of the recipients. */
const actorSchema = z.object({
  membershipId: z.string().uuid(),
  orgId: z.string().uuid(),
  portalType: z.enum(PORTAL_TYPES),
});

/** The envelope every event shares; `notify()` fills `eventId` and `occurredAt`. */
const defineEvent = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({
    eventId: z.string().uuid(),
    type: z.literal(type),
    occurredAt: z.string().datetime(),
    actor: actorSchema,
    payload,
  });

const orgRefSchema = z.object({ id: z.string().uuid(), name: z.string() });

// --- PO / PI ------------------------------------------------------------------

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

export const notificationEventSchema = z.discriminatedUnion('type', [
  defineEvent('po.issued', poPiPayloadSchema),
  defineEvent('po.accepted', poPiPayloadSchema),
  defineEvent('po.rejected', poPiRejectedPayloadSchema),
  defineEvent('pi.issued', poPiPayloadSchema),
  defineEvent('pi.accepted', poPiPayloadSchema),
  defineEvent('pi.rejected', poPiRejectedPayloadSchema),
]);

export type NotificationEvent = z.infer<typeof notificationEventSchema>;
export type NotificationEventType = NotificationEvent['type'];
export type PoPiEventPayload = z.infer<typeof poPiPayloadSchema>;

// Omit applied per union member, so `type` still narrows `payload` at the call site.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What a feature passes to `notify()` — the event minus the fields `notify()` generates. */
export type NotifyInput = DistributiveOmit<NotificationEvent, 'eventId' | 'occurredAt'>;

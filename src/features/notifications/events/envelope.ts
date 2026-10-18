import { PORTAL_TYPES } from '../../../shared/constants/constants.js';
import { z } from '../../../shared/zod.js';

/**
 * The envelope every notification event shares, and the helper each domain's event file builds
 * its events with (docs/42).
 *
 * An event states a business fact ("PO accepted by m-42"), never who should hear about it —
 * recipients are the processor's rules. `notify()` fills `eventId`, `occurredAt` and `version`.
 */

/**
 * The envelope's version, carried on every message so the processor can tell shapes apart while
 * an API deploy and a Lambda deploy are out of step. Bump it only for a change an existing
 * consumer can't read — new payload fields are added as optional and leave it alone.
 */
export const EVENT_ENVELOPE_VERSION = 1;

/** Who acted, and in which face. The processor uses it to leave the actor out of the recipients. */
export const actorSchema = z.object({
  membershipId: z.string().uuid(),
  orgId: z.string().uuid(),
  portalType: z.enum(PORTAL_TYPES),
});

export type EventActor = z.infer<typeof actorSchema>;

/** An org as a payload names it — id plus the name it had when the action happened. */
export const orgRefSchema = z.object({ id: z.string().uuid(), name: z.string() });

/** One event: the shared envelope around a domain's `payload`, discriminated by `type`. */
export const defineEvent = <T extends string, P extends z.ZodType>(type: T, payload: P) =>
  z.object({
    eventId: z.string().uuid(),
    version: z.literal(EVENT_ENVELOPE_VERSION),
    type: z.literal(type),
    occurredAt: z.string().datetime(),
    actor: actorSchema,
    payload,
  });

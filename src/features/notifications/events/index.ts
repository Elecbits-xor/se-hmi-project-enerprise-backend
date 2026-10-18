import { z } from '../../../shared/zod.js';
import { poPiEvents } from './po-pi.events.js';

/**
 * The notification event catalogue — every event a feature may announce, as one Zod discriminated
 * union on `type`. It is the contract between the API (which publishes) and the notification
 * processor (which consumes), so a payload change fails to compile on both sides.
 *
 * Each domain keeps its events in its own `<domain>.events.ts`; adding a domain is one spread
 * here. `type` is free text in the DB, so a new event needs no migration.
 */
export const notificationEventSchema = z.discriminatedUnion('type', [...poPiEvents]);

export type NotificationEvent = z.infer<typeof notificationEventSchema>;
export type NotificationEventType = NotificationEvent['type'];

/** The event of one type — what a processor rule for that type receives. */
export type EventOf<T extends NotificationEventType> = Extract<
  NotificationEvent,
  { type: T }
>;

// Omit applied per union member, so `type` still narrows `payload` at the call site.
type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** What a feature passes to `notify()` — the event minus the fields `notify()` stamps. */
export type NotifyInput = DistributiveOmit<
  NotificationEvent,
  'eventId' | 'occurredAt' | 'version'
>;

export { EVENT_ENVELOPE_VERSION, type EventActor } from './envelope.js';
export type { PoPiEventPayload } from './po-pi.events.js';

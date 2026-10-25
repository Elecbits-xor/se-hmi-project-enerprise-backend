import { z } from '../../shared/zod.js';
import type {
  EmailJob,
  EventOf,
  NotificationEvent,
  NotificationEventType,
  ProcessorDeps,
  RecipientContact,
  RecipientSpec,
  RuleEntry,
} from './notifications.types.js';
import { rules } from './rules/index.js';

/**
 * The notification processor's core — what the processor Lambda runs for each event. Pure
 * orchestration over injected repositories, with no AWS calls: the handler sends the email jobs
 * this returns, so this can be exercised with stubs.
 *
 *   rule → who (specs) → resolve to members, minus the actor → render → save → email jobs
 *
 * Safe to run twice for the same event (SQS delivers at least once): the save is keyed by
 * (event_id, membership_id), and the jobs are read back from what is still unsent.
 */

/** One email to send, as the processor queues it and the email Lambda receives it. */
export const emailJobSchema = z.object({
  deliveryId: z.string().uuid(),
  to: z.string(),
  subject: z.string(),
  html: z.string(),
  text: z.string(),
});

// Indexing the registry with a union key yields a union of rules, which TypeScript can't call
// with the matching event. The registry's type already pairs each type with its rule.
const ruleFor = <T extends NotificationEventType>(
  event: EventOf<T>,
): RuleEntry<EventOf<T>> => rules[event.type] as unknown as RuleEntry<EventOf<T>>;

/** An RFQ-recipients spec becomes one permission spec per vendor the RFQ still reaches. */
const expandRfqRecipients = async (
  specs: RecipientSpec[],
  deps: ProcessorDeps,
): Promise<RecipientSpec[]> =>
  (
    await Promise.all(
      specs.map(async (s): Promise<RecipientSpec[]> => {
        if (s.kind !== 'rfqRecipients') return [s];
        const vendorOrgIds = await deps.repo.listRfqVendorOrgIds(s.projectId);
        return vendorOrgIds.map((orgId) => ({
          kind: 'permission',
          orgId,
          portalType: 'vendor',
          key: s.key,
        }));
      }),
    )
  ).flat();

/** Turn the rule's descriptions into members: resolve each, merge, dedupe by membership. */
const resolveRecipients = async (
  rawSpecs: RecipientSpec[],
  deps: ProcessorDeps,
): Promise<RecipientContact[]> => {
  const specs = await expandRfqRecipients(rawSpecs, deps);
  const named = specs.flatMap((s) => (s.kind === 'membership' ? [s.membershipId] : []));
  const lists = await Promise.all([
    deps.repo.findMembershipContacts(named),
    ...specs.flatMap((s) =>
      s.kind === 'permission'
        ? [deps.permissions.listMembershipsWithPermission(s.orgId, s.portalType, s.key)]
        : [],
    ),
  ]);
  const byMembership = new Map<string, RecipientContact>();
  for (const contact of lists.flat()) byMembership.set(contact.membershipId, contact);
  return [...byMembership.values()];
};

export const processEvent = async (
  event: NotificationEvent,
  deps: ProcessorDeps,
): Promise<EmailJob[]> => {
  const rule = ruleFor(event);
  // Null only when the rule's context names a record that no longer exists — nothing left to
  // point anyone at, and no retry will bring it back, so the event is acknowledged as done.
  const prepared = await rule.prepare(event, deps.repo);
  if (!prepared) return [];
  // The actor is never notified of their own action.
  const recipients = (await resolveRecipients(prepared.recipients, deps)).filter(
    (r) => r.membershipId !== event.actor.membershipId,
  );
  if (recipients.length === 0) return [];

  const content = prepared.render();
  // Rules describe the target from the payload alone; the project's type isn't in any payload,
  // so it is looked up once here — the frontend needs it to build a customer-portal link. A
  // missing project leaves it unset rather than failing the event.
  const target = content.target.projectId
    ? {
        ...content.target,
        projectType:
          (await deps.repo.findProjectType(content.target.projectId)) ?? undefined,
      }
    : content.target;
  // Email is opt-in per event type: only a rule marked `sendEmail: true` produces deliveries and
  // jobs. Everything else stops at the in-app notification, and the email Lambda never wakes.
  const email = rule.sendEmail === true ? content.email : null;
  await deps.repo.saveForEvent({
    notifications: recipients.map((r) => ({
      eventId: event.eventId,
      membershipId: r.membershipId,
      orgId: r.orgId,
      portalType: r.portalType,
      eventType: event.type,
      actorMembershipId: event.actor.membershipId,
      title: content.title,
      body: content.body,
      target,
      notificationType: rule.notificationType ?? 'info',
      hasHyperlink: rule.hasHyperlink === true,
    })),
    deliveries: email
      ? recipients.map((r) => ({
          eventId: event.eventId,
          membershipId: r.membershipId,
          eventType: event.type,
          toEmail: r.email,
        }))
      : [],
  });

  if (!email) return [];
  const queued = await deps.repo.listQueuedDeliveries(event.eventId);
  return queued.map((d) => ({ deliveryId: d.id, to: d.toEmail, ...email }));
};

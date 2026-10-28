import { z } from '../../shared/zod.js';
import { catalogue } from './notifications.catalogue.js';
import { SETTING_ANY } from './notifications.constants.js';
import { effectiveChannels } from './notifications.settings.policy.js';
import type {
  EmailJob,
  EventOf,
  NotificationEvent,
  NotificationEventType,
  NotificationScopeKind,
  NotificationTarget,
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
 *   rule → who (specs) → resolve to members, minus the actor → render
 *     → settings (platform ∧ org, per channel) → save → email jobs
 *
 * This is where settings are authoritative: `notify()` drops only what the platform has switched
 * off entirely, while org settings — which depend on who the recipients turned out to be — and
 * any change made since the event was published are applied here.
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

/**
 * How each scope kind is read off an event. A total map over the kinds, so a kind added to the
 * constants fails to compile until it says where its value comes from. Undefined when it can't
 * be resolved — the policy then treats the event as unscoped.
 */
const SCOPE_OF: {
  [K in NotificationScopeKind]: (target: NotificationTarget) => string | undefined;
} = {
  project_type: (target) => target.projectType,
};

/**
 * Split the recipients by the channels their settings leave on: the platform's rows, then each
 * recipient's own org rows on its own face — all intersected by the settings policy. Two reads
 * per event whatever the recipient count, and none for a mandatory event.
 */
const applySettings = async (
  event: NotificationEvent,
  target: NotificationTarget,
  recipients: RecipientContact[],
  deps: ProcessorDeps,
): Promise<{ inApp: RecipientContact[]; email: RecipientContact[] }> => {
  const entry = catalogue[event.type];
  const sendEmail = ruleFor(event).sendEmail === true;
  if (entry.mandatory) return { inApp: recipients, email: sendEmail ? recipients : [] };

  const key = {
    category: entry.category,
    eventType: event.type,
    scope: (entry.scopeKind && SCOPE_OF[entry.scopeKind](target)) || SETTING_ANY,
  };
  const [platformRows, orgRows] = await Promise.all([
    deps.repo.listPlatformSettings(key),
    deps.repo.listOrgSettings({
      ...key,
      orgIds: [...new Set(recipients.map((r) => r.orgId))],
    }),
  ]);

  const inApp: RecipientContact[] = [];
  const email: RecipientContact[] = [];
  for (const r of recipients) {
    const own = orgRows.filter(
      (row) => row.orgId === r.orgId && row.portalType === r.portalType,
    );
    const channels = effectiveChannels([...platformRows, ...own], key, {
      mandatory: false,
      sendEmail,
    });
    if (channels.inApp) inApp.push(r);
    if (channels.email) email.push(r);
  }
  return { inApp, email };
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
  const { inApp, email: emailTo } = await applySettings(event, target, recipients, deps);
  if (inApp.length === 0 && emailTo.length === 0) return [];

  // Email is opt-in per event type: only a rule marked `sendEmail: true` produces deliveries and
  // jobs. Everything else stops at the in-app notification, and the email Lambda never wakes.
  const email = rule.sendEmail === true && emailTo.length > 0 ? content.email : null;
  await deps.repo.saveForEvent({
    notifications: inApp.map((r) => ({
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
      ? emailTo.map((r) => ({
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

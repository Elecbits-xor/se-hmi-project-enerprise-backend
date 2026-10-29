import { z } from '../../shared/zod.js';
import { catalogue } from './notifications.catalogue.js';
import { SETTING_ANY } from './notifications.constants.js';
import { selectRecipients } from './notifications.recipients.js';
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
  RuleEntry,
} from './notifications.types.js';
import { rules } from './rules/index.js';

/**
 * The notification processor's core — what the processor Lambda runs for each event. Pure
 * orchestration over injected repositories, with no AWS calls: the handler sends the email jobs
 * this returns, so this can be exercised with stubs.
 *
 *   rule → audience → recipient policy (who, per channel), minus the actor → render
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
 * Narrow each channel's candidates to the members whose settings leave that channel on: the
 * platform's rows, then each recipient's own org rows on its own face — all intersected by the
 * settings policy. Two reads per event whatever the recipient count, and none for a mandatory
 * event.
 */
const applySettings = async (
  event: NotificationEvent,
  target: NotificationTarget,
  candidates: { inApp: RecipientContact[]; email: RecipientContact[] },
  deps: ProcessorDeps,
): Promise<{ inApp: RecipientContact[]; email: RecipientContact[] }> => {
  const entry = catalogue[event.type];
  if (entry.mandatory) return candidates;

  const key = {
    category: entry.category,
    eventType: event.type,
    scope: (entry.scopeKind && SCOPE_OF[entry.scopeKind](target)) || SETTING_ANY,
  };
  const orgIds = [
    ...new Set([...candidates.inApp, ...candidates.email].map((r) => r.orgId)),
  ];
  const [platformRows, orgRows] = await Promise.all([
    deps.repo.listPlatformSettings(key),
    deps.repo.listOrgSettings({ ...key, orgIds }),
  ]);

  const channelsFor = (r: RecipientContact) =>
    effectiveChannels(
      [
        ...platformRows,
        ...orgRows.filter(
          (row) => row.orgId === r.orgId && row.portalType === r.portalType,
        ),
      ],
      key,
      // The rule's email cap is already applied to the candidates.
      { mandatory: false, sendEmail: true },
    );
  return {
    inApp: candidates.inApp.filter((r) => channelsFor(r).inApp),
    email: candidates.email.filter((r) => channelsFor(r).email),
  };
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
  // The recipient policy picks who in the audience each channel reaches. The actor is never
  // notified of their own action, and only a rule that emails produces email candidates.
  const picked = await selectRecipients(
    prepared.recipients,
    { category: catalogue[event.type].category, eventType: event.type },
    deps,
  );
  const notActor = (r: RecipientContact) => r.membershipId !== event.actor.membershipId;
  const candidates = {
    inApp: picked.inApp.filter(notActor),
    email: rule.sendEmail === true ? picked.email.filter(notActor) : [],
  };
  if (candidates.inApp.length === 0 && candidates.email.length === 0) return [];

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
  const { inApp, email: emailTo } = await applySettings(event, target, candidates, deps);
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

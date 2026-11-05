import { z } from '../../shared/zod.js';
import { catalogue } from './notifications.catalogue.js';
import { emailLayout } from './notifications.email.js';
import { selectRecipients, strategiesFor } from './notifications.recipients.js';
import { effectiveChannels } from './notifications.settings.policy.js';
import type {
  EmailJob,
  EventOf,
  NotificationEvent,
  NotificationEventType,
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
 *   rule → counterparties → recipient strategies (who, per channel), minus the actor → render
 *     → settings (platform ∧ org, per channel) → save → email jobs
 *
 * This is where settings are authoritative: `notify()` drops only what the platform has switched
 * off entirely, while org settings — which depend on who the recipients turned out to be — and
 * any change made since the event was published are applied here.
 *
 * Safe to run twice for the same event (SQS delivers at least once): the save is keyed by
 * (event_id, membership_id), and the jobs are read back from what is still unsent. The event's
 * fixed addresses are the exception — see `fixedAddresses`.
 */

/** One email to send, as the processor queues it and the email Lambda receives it. */
export const emailJobSchema = z.object({
  // Absent for a fixed address: it has no delivery row, so its job is sent without a claim.
  deliveryId: z.string().uuid().optional(),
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
 * Narrow each channel's candidates to the members whose settings leave that channel on: the
 * platform's rows for the event, and each recipient's own org switch on its own face — all
 * intersected by the settings policy. Two reads per event whatever the recipient count, and none for a mandatory
 * event.
 */
const applySettings = async (
  event: NotificationEvent,
  candidates: { inApp: RecipientContact[]; email: RecipientContact[] },
  deps: ProcessorDeps,
): Promise<{ inApp: RecipientContact[]; email: RecipientContact[] }> => {
  const entry = catalogue[event.type];
  if (entry.mandatory) return candidates;

  const key = { category: entry.category, eventType: event.type };
  const orgIds = [
    ...new Set([...candidates.inApp, ...candidates.email].map((r) => r.orgId)),
  ];
  const [platformRows, orgSwitches] = await Promise.all([
    deps.repo.listPlatformSettings(key),
    deps.repo.listOrgSettings(orgIds),
  ]);

  const channelsFor = (r: RecipientContact) =>
    effectiveChannels(
      platformRows,
      { ...key, portalType: r.portalType },
      {
        mandatory: false,
        org: orgSwitches.find(
          (o) => o.orgId === r.orgId && o.portalType === r.portalType,
        ),
      },
    );
  return {
    inApp: candidates.inApp.filter((r) => channelsFor(r).inApp),
    email: candidates.email.filter((r) => channelsFor(r).email),
  };
};

const emailAddress = z.string().email();

/**
 * The event's fixed addresses (`notification_recipient_policies.fixed_emails`, seeded by hand)
 * that get its fixed-address email: normalised and deduplicated, invalid ones skipped with a
 * warning, and any address already getting the members' email left out. They belong to no org,
 * so the platform's switch for the event is the only one that applies — on when email is on for
 * any of the event's recipient portals — and a mandatory event bypasses it.
 *
 * shortcut: no delivery row is written for these, so if the processor fails after queueing and SQS
 * redelivers the event, they are mailed again; give them a keyed table if that ever matters.
 */
const fixedAddresses = async (
  event: NotificationEvent,
  fixedEmails: readonly string[],
  memberEmails: readonly string[],
  deps: ProcessorDeps,
): Promise<string[]> => {
  if (fixedEmails.length === 0) return [];
  const entry = catalogue[event.type];
  if (!entry.mandatory) {
    const key = { category: entry.category, eventType: event.type };
    const platformRows = await deps.repo.listPlatformSettings(key);
    const emailOn = entry.recipientPortals.some(
      (portalType) =>
        effectiveChannels(platformRows, { ...key, portalType }, { mandatory: false })
          .email,
    );
    if (!emailOn) return [];
  }

  const taken = new Set(memberEmails.map((e) => e.toLowerCase()));
  const addresses = [...new Set(fixedEmails.map((e) => e.trim().toLowerCase()))];
  const invalid = addresses.filter((a) => !emailAddress.safeParse(a).success);
  if (invalid.length > 0) {
    deps.log.warn(
      { eventType: event.type, invalid },
      'fixed email addresses skipped as invalid',
    );
  }
  return addresses.filter((a) => !invalid.includes(a) && !taken.has(a));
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
  // The event's recipient strategies — the platform's choice, else the catalogue default — pick who
  // each channel reaches.
  const policy = await deps.repo.findRecipientPolicy(event.type);
  const { strategies, stale } = strategiesFor(catalogue[event.type].recipients, policy);
  if (stale.length > 0) {
    deps.log.warn(
      { eventType: event.type, channels: stale, policy },
      'recipient policy names an unsupported strategy; using the default',
    );
  }
  const picked = await selectRecipients(
    event.actor,
    prepared.counterparties,
    prepared.participants,
    prepared.subject,
    strategies,
    deps,
  );
  // The actor is never told of their own action — unless the channel asked for them with `self`
  // (e.g. "your password was changed").
  const keepActor = (channel: 'inApp' | 'email') => strategies[channel].includes('self');
  const notActor = (r: RecipientContact) => r.membershipId !== event.actor.membershipId;
  const candidates = {
    inApp: keepActor('inApp') ? picked.inApp : picked.inApp.filter(notActor),
    email: keepActor('email') ? picked.email : picked.email.filter(notActor),
  };
  const fixedEmails = policy?.fixedEmails ?? [];
  if (
    candidates.inApp.length === 0 &&
    candidates.email.length === 0 &&
    fixedEmails.length === 0
  ) {
    return [];
  }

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
  const { inApp, email: emailTo } = await applySettings(event, candidates, deps);
  // A rule without a fixed-address email sends its fixed addresses nothing.
  const fixedEmail = content.fixedEmail ?? null;
  const fixedTo = fixedEmail
    ? await fixedAddresses(
        event,
        fixedEmails,
        emailTo.map((r) => r.email),
        deps,
      )
    : [];
  const fixedJobs = fixedEmail ? fixedTo.map((to) => ({ to, ...fixedEmail })) : [];
  if (inApp.length === 0 && emailTo.length === 0) return fixedJobs;

  // Email works exactly like the inbox: every event emails whoever its settings leave email on.
  // A rule without an email of its own sends its in-app title and body.
  const email =
    emailTo.length === 0
      ? null
      : (content.email ??
        emailLayout({
          subject: content.title,
          lines: [content.body],
          action: 'open your notifications to see it',
        }));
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

  if (!email) return fixedJobs;
  const queued = await deps.repo.listQueuedDeliveries(event.eventId);
  return [
    ...queued.map((d) => ({ deliveryId: d.id, to: d.toEmail, ...email })),
    ...fixedJobs,
  ];
};

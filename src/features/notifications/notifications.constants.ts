/**
 * Notifications constants — the tuning values and fixed sets the feature's code reads, kept in
 * one place so the reasoning behind each number sits beside it rather than at the top of
 * whichever file happens to use it. Values only: nothing here imports, so the Lambda bundles
 * can depend on it for free.
 */

// --- Events -------------------------------------------------------------------

/**
 * The envelope's version, carried on every message so the processor can tell shapes apart while
 * an API deploy and a Lambda deploy are out of step. Bump it only for a change an existing
 * consumer can't read — new payload fields are added as optional and leave it alone.
 */
export const EVENT_ENVELOPE_VERSION = 1;

// --- Catalogue & settings ------------------------------------------------------

/**
 * The areas notifications are grouped into — what a settings screen lists, and the widest level
 * a setting can switch off. Text in the DB rather than a pg enum, so a new area is a line here
 * and never a migration. Every event names exactly one (`notifications.catalogue.ts`).
 *
 * The full set from docs/44 §3, in its section order (services, commercial, operations,
 * collaboration, network & account) — the order the platform's settings screen lists them in.
 * Most areas have no events yet; each fills as its first event is added.
 */
export const NOTIFICATION_CATEGORIES = [
  'sourcing',
  'assembly',
  'fab',
  'boxbuild',
  'rfq',
  'purchasing',
  'payments',
  'logistics',
  'receiving',
  'quality',
  'inventory',
  'messages',
  'documents',
  'network',
  'team',
  'account',
] as const;

/** What each category is called on the platform's settings screen. */
export const NOTIFICATION_CATEGORY_LABELS: Record<
  (typeof NOTIFICATION_CATEGORIES)[number],
  string
> = {
  sourcing: 'Component Sourcing',
  assembly: 'PCB Assembly',
  fab: 'PCB Fabrication',
  boxbuild: 'Box Build',
  rfq: 'RFQs',
  purchasing: 'Purchase Orders & Proforma Invoices',
  payments: 'Payments',
  logistics: 'Shipments & Dispatch',
  receiving: 'Receiving & GRNs',
  quality: 'Quality (IQC, NCR, CAPA)',
  inventory: 'Inventory & Storage',
  messages: 'Project Messages',
  documents: 'Shared Documents',
  network: 'Partners & Invites',
  team: 'Team & Access',
  account: 'Account & Security',
};

/** A setting's `event_type` when it applies to every event in its category. */
export const SETTING_ANY = '*';

// --- Recipients ----------------------------------------------------------------

/**
 * The ways a notification can pick its recipients, relative to the actor: their own org, or the
 * org(s) on the other side of the record — everyone, the owner, or the participants (the members
 * the rule records as having worked on the event's record). Each is implemented in
 * `notifications.recipients.ts`; the catalogue says which ones an event supports and which it
 * uses by default.
 */
export const RECIPIENT_STRATEGIES = [
  'counterparty.everyone',
  'counterparty.owner',
  'counterparty.participants',
  'myOrg.everyone',
  'myOrg.owner',
  'myOrg.participants',
  'subject',
  'self',
] as const;

/** What each strategy is called on the platform's recipient screen. */
export const RECIPIENT_STRATEGY_LABELS: Record<
  (typeof RECIPIENT_STRATEGIES)[number],
  { label: string; description: string }
> = {
  'counterparty.everyone': {
    label: 'Everyone at the other party',
    description:
      'Every active member of the org(s) on the other side from whoever acted.',
  },
  'counterparty.owner': {
    label: "The other party's owner",
    description: 'The owner of the org(s) on the other side from whoever acted.',
  },
  'counterparty.participants': {
    label: 'People on the record (other party)',
    description:
      'Members of the other side who worked on this record, e.g. whoever issued the PO. ' +
      'Reaches nobody when none did.',
  },
  'myOrg.everyone': {
    label: 'Everyone in the acting org',
    description:
      'Every active member of the org that acted, except the person who acted.',
  },
  'myOrg.owner': {
    label: "The acting org's owner",
    description: 'The owner of the org that acted, unless they acted themselves.',
  },
  'myOrg.participants': {
    label: 'People on the record (own org)',
    description:
      'Members of the acting org who worked on this record. Reaches nobody when none did.',
  },
  subject: {
    label: 'The member it is about',
    description:
      'The one member the notification concerns, e.g. the inspector a task was assigned to.',
  },
  self: {
    label: 'The person who acted',
    description:
      'Whoever did it, e.g. a confirmation that their password changed. The only strategy ' +
      'that can reach the actor.',
  },
};

// --- Email delivery (email Lambda) ---------------------------------------------

// Outlives the Lambda's timeout, so a row is never claimed twice while one invocation is still
// sending — and short enough that a crashed invocation's row is free again by the redelivery.
export const EMAIL_LEASE_SECONDS = 60;

// Includes the attempt that claims the row; beyond this a retryable error is final.
export const EMAIL_MAX_ATTEMPTS = 5;

// SES errors a retry cannot fix: the message or the sending account itself is refused.
// Throttling and service errors are absent on purpose — those clear up and are retried.
export const PERMANENT_SES_ERRORS: ReadonlySet<string> = new Set([
  'MessageRejected',
  'MailFromDomainNotVerifiedException',
  'AccountSuspendedException',
  'SendingPausedException',
]);

// --- Inbox API ---------------------------------------------------------------------

// The portals whose org tree mounts the inbox. The same router serves each, scoped to the
// caller's membership on that face. Platform is absent: no rule notifies platform members yet.
export const INBOX_PORTALS = ['customer', 'vendor'] as const;

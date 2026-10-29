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
 */
export const NOTIFICATION_CATEGORIES = [
  'purchasing',
  'rfq',
  'sourcing',
  'assembly',
  'fab',
  'boxbuild',
] as const;

/** What each category is called on the platform's settings screen. */
export const NOTIFICATION_CATEGORY_LABELS: Record<
  (typeof NOTIFICATION_CATEGORIES)[number],
  string
> = {
  purchasing: 'Purchase Orders & Proforma Invoices',
  rfq: 'RFQs',
  sourcing: 'Component Sourcing',
  assembly: 'PCB Assembly',
  fab: 'PCB Fabrication',
  boxbuild: 'Box Build',
};

/** A setting's `event_type` when it applies to every event in its category. */
export const SETTING_ANY = '*';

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

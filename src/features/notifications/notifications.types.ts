import type {
  NotificationType,
  PortalType,
  ProjectType,
  TimelineProjectType,
} from '../../shared/constants/constants.js';
import type { Logger } from '../../config/logger.js';
import type { EmailMessage } from '../../shared/email.js';
import type { z } from '../../shared/zod.js';
import type { actorSchema } from './events/envelope.js';
import type {
  NOTIFICATION_CATEGORIES,
  RECIPIENT_STRATEGIES,
} from './notifications.constants.js';
import type { notificationEventSchema } from './events/index.js';
import type { poPiPayloadSchema } from './events/po-pi.events.js';
import type {
  inboxListQuerySchema,
  markReadResultSchema,
  markReadSchema,
  notificationItemSchema,
  notificationListSchema,
  unreadCountSchema,
} from './notifications.inbox.schema.js';
import type { emailJobSchema } from './notifications.processor.service.js';
import type {
  recipientPoliciesSchema,
  updateRecipientPoliciesSchema,
} from './notifications.recipient-policies.schema.js';
import type {
  orgNotificationSettingsSchema,
  platformNotificationSettingsSchema,
  updateOrgNotificationSettingsSchema,
  updatePlatformNotificationSettingsSchema,
} from './notifications.settings.schema.js';
import type { NotificationsRepository } from './notifications.repository.js';

/**
 * Notifications types — every shape the feature names, in one place. Types derived from a Zod
 * schema are `z.infer` of it, so they can't drift from what is validated; the schemas themselves
 * (values) stay beside the code that parses with them. Type-only imports throughout, so this
 * file adds nothing at runtime and creates no import cycle.
 *
 * Not here: `Notifier`, `NotificationsRepository`, `InboxRepository`, `InboxService` — each is
 * `ReturnType` of its factory and is declared under that factory (CLAUDE.md §3).
 */

// --- Events (the catalogue) ----------------------------------------------------

/** Who acted, and in which face. */
export type EventActor = z.infer<typeof actorSchema>;

/** The payload every PO/PI event carries (the rejections add `rejectionNote`). */
export type PoPiEventPayload = z.infer<typeof poPiPayloadSchema>;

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

// --- Emitting (withNotifications) ----------------------------------------------

/** Turns one method's (arguments, result) into its event(s); `null` when the call emits none. */
type MethodEvents<F> = F extends (...args: infer A) => Promise<infer R>
  ? (args: A, result: R) => NotifyInput | readonly NotifyInput[] | null
  : never;

/** Which of a service's methods emit, and what. Typed against the service, so renaming a method
 *  or changing what it returns fails to compile in the emitter. */
export type EventMap<S> = { [K in keyof S]?: MethodEvents<S[K]> };

/** A service method or mapper once `withNotifications` has lost its specific types. */
export type AnyAsyncMethod = (...args: unknown[]) => Promise<unknown>;
export type AnyMapper = (
  args: unknown[],
  result: unknown,
) => NotifyInput | readonly NotifyInput[] | null;

// --- Rules -------------------------------------------------------------------------

/**
 * A rule only DESCRIBES the event's parties and what they're told; it never touches the
 * database, and it never decides who receives anything. It names the COUNTERPARTIES — the org(s)
 * on the other side of the actor — and the event's recipient strategies
 * (`notifications.recipients.ts`) pick the members, from the counterparties or the actor's own
 * org. The processor resolves both, drops the actor and writes the rows — so rules stay small,
 * pure and testable, and "who exactly" is decided in one place.
 */

/** An org on the other side of the actor, as a description the processor resolves. */
export type Counterparty =
  /** One org's face. */
  | { kind: 'org'; orgId: string; portalType: PortalType }
  /** Every vendor the project's RFQ reached over a still-active relationship, on its vendor
   *  face — each one an `org` counterparty. */
  | { kind: 'rfqRecipients'; projectId: string };

/** The members who worked on the event's record, by side — membership ids, checked against the
 *  receiving org's face before anyone is notified. */
export interface Participants {
  counterparty?: string[];
  myOrg?: string[];
}

/** A way of picking recipients, relative to the actor. */
export type RecipientStrategy = (typeof RECIPIENT_STRATEGIES)[number];

/** Which strategies each channel uses — several are combined, deduplicated by membership. */
export type ChannelStrategies = { [C in Channel]: readonly RecipientStrategy[] };

/** The platform's stored choice for one notification; a null channel keeps the catalogue default.
 *  Plain strings — a stored name can outlive the strategy it named. */
export interface RecipientPolicy {
  inAppStrategies: string[] | null;
  emailStrategies: string[] | null;
}

/** What the processor reads for one event: the strategies, plus the fixed addresses seeded by
 *  hand in the db (never through the API). */
export interface EventRecipientPolicy extends RecipientPolicy {
  fixedEmails: string[] | null;
}

/** A stored policy row with the notification it belongs to. */
export interface StoredRecipientPolicy extends RecipientPolicy {
  eventType: string;
}

/** Where a notification leads — a semantic pointer the frontend maps to the viewer's own portal
 *  route, never a URL (the same record lives at different paths per portal). */
export interface NotificationTarget {
  kind: string;
  id: string;
  projectId?: string;
  /** Filled in by the processor from `projects.type` whenever `projectId` is set — the customer
   *  portal's project routes are per type, so the frontend can't build the link without it. */
  projectType?: ProjectType;
}

/** An email's content without its recipient — one per event, sent to each recipient. */
export interface EmailContent {
  subject: string;
  html: string;
  text: string;
}

export interface RenderedNotification {
  title: string;
  body: string;
  target: NotificationTarget;
  /** null = in-app only. */
  email: EmailContent | null;
  /** What the event's fixed addresses get. Omitted or null = they get nothing. */
  fixedEmail?: EmailContent | null;
}

/** How an event type is delivered and shown — the same for every event of that type. */
export interface RuleFlags {
  /** How the notification looks in the inbox. Omitted = `info`. */
  notificationType?: NotificationType;
  /** Whether the client should render `target` as a link. Opt-in: omitted or false = plain text. */
  hasHyperlink?: boolean;
}

/** A rule as a domain writes it. `C` is what its `load` fetches; payload-only rules leave it
 *  `undefined` and ignore the second argument. */
export interface Rule<E, C = undefined> extends RuleFlags {
  counterparties: (event: E, ctx: C) => Counterparty[];
  /** Omitted = the event has no participants, so the participants strategies pick nobody. */
  participants?: (event: E, ctx: C) => Participants;
  /** The member the event is about (an assignee, a removed member); omitted = none, so the
   *  `subject` strategy picks nobody. */
  subject?: (event: E, ctx: C) => string | null;
  render: (event: E, ctx: C) => RenderedNotification;
}

/**
 * A rule whose recipients or text need facts the payload doesn't carry. `load` reads them through
 * the injected reader — so the rule stays testable with a stub — and returns null when the record
 * the event is about is gone, which drops the event.
 */
export interface ContextRule<E, C> extends Rule<E, C> {
  load: (event: E, reader: ContextReader) => Promise<C | null>;
}

/** A rule once its context is loaded: its counterparties, and the render to run if anyone is
 *  left. */
export interface PreparedNotification {
  counterparties: Counterparty[];
  participants: Participants;
  subject: string | null;
  render: () => RenderedNotification;
}

/**
 * What the registry holds — every rule with its context type sealed inside `prepare`, so rules
 * that load different contexts (or none) sit in one total map. Built by `plainRule` /
 * `contextRule` in `rules/define.ts`.
 */
export interface RuleEntry<E> extends RuleFlags {
  prepare: (event: E, reader: ContextReader) => Promise<PreparedNotification | null>;
}

/** The lookups a `ContextRule` may make. */
export type ContextReader = Pick<
  NotificationsRepository,
  | 'findBoxBuildContext'
  | 'findProjectContext'
  | 'findPoPiParticipants'
  // Elecbits is an ordinary vendor counterparty; a rule sending to it loads its id here.
  | 'findElecbitsOrgId'
  | 'findProjectParties'
  | 'listThreadPosters'
  | 'findOrgName'
  | 'findOrderParties'
  | 'findMemberContact'
>;

/** The PO/PI event types — the keys `po-pi.rules.ts` must cover. */
export type PoPiEventType = Extract<
  NotificationEventType,
  | 'po.issued'
  | 'po.accepted'
  | 'po.rejected'
  | 'pi.issued'
  | 'pi.accepted'
  | 'pi.rejected'
>;

/** The box build event types — the keys `boxbuild.rules.ts` must cover. */
export type BoxBuildEventType = Extract<NotificationEventType, `boxbuild.${string}`>;

/** The RFQ event types — the keys `rfq.rules.ts` must cover. */
export type RfqEventType = Extract<NotificationEventType, 'rfq.sent'>;

/** The component sourcing event types — the keys `sourcing.rules.ts` must cover. */
export type SourcingEventType = Extract<NotificationEventType, `sourcing.${string}`>;

/** The PCB assembly event types — the keys `assembly.rules.ts` must cover. */
export type AssemblyEventType = Extract<NotificationEventType, `assembly.${string}`>;

/** The PCB fabrication event types — the keys `fab.rules.ts` must cover. */
export type FabEventType = Extract<NotificationEventType, `fab.${string}`>;

/** The account event types — the keys `account.rules.ts` must cover. */
export type AccountEventType = Extract<NotificationEventType, `account.${string}`>;

/** The terms event types — the keys `terms.rules.ts` must cover. */
export type TermsEventType = Extract<NotificationEventType, `terms.${string}`>;

/** The chat event types — the keys `chat.rules.ts` must cover. */
export type ChatEventType = Extract<NotificationEventType, `chat.${string}`>;

/** The document event types — the keys `documents.rules.ts` must cover. */
export type DocumentEventType = Extract<NotificationEventType, `document.${string}`>;

/** The receiving event types — the keys `receiving.rules.ts` must cover. */
export type ReceivingEventType = Extract<
  NotificationEventType,
  `inward.${string}` | `grn.${string}`
>;

/** The inventory event types — the keys `inventory.rules.ts` must cover. */
export type InventoryEventType = Extract<
  NotificationEventType,
  | `facility.${string}`
  | `inventory.${string}`
  | `stock.${string}`
  | `storage.${string}`
  | `catalogue.${string}`
>;

/** The logistics event types — the keys `logistics.rules.ts` must cover. */
export type LogisticsEventType = Extract<NotificationEventType, `shipment.${string}`>;

/** The payment and submission event types — the keys `payments.rules.ts` must cover. */
export type PaymentEventType = Extract<
  NotificationEventType,
  `payment.${string}` | `submission.${string}`
>;

/** The quality event types — the keys `quality.rules.ts` must cover. */
export type QualityEventType = Extract<
  NotificationEventType,
  `iqc.${string}` | `ncr.${string}` | `capa.${string}` | `return_note.${string}`
>;

/** An org as a notification names it. */
export interface OrgRef {
  id: string;
  name: string;
}

/** What the processor loads for a box build event — the parties and names no payload carries. */
export interface BoxBuildContext {
  customerOrg: OrgRef;
  /** null when the event names no vendor, or that org is gone. */
  vendorOrg: OrgRef | null;
  projectName: string;
  /** The section the event is about; null when it names none, or it is no longer there. */
  section: { key: string; boardIndex: number | null } | null;
  /** Who created the project, and who last edited the event's section — the customer's
   *  participants. Null when unknown or gone. */
  creatorMembershipId: string | null;
  sectionEditorMembershipId: string | null;
  /** Who in the event's vendor has priced this project; empty when it names no vendor. */
  vendorQuoterIds: string[];
  /** The accepted selection's vendor, and who forwarded and priced it; null when the event
   *  names no selection, or it is not this project's. */
  accepted: { vendorOrg: OrgRef; participantIds: string[] } | null;
}

/** An order's number and its two sides — what a payment event loads. */
export interface OrderParties {
  orderNumber: string;
  customerOrg: OrgRef;
  sellerOrg: OrgRef;
}

/** What a chat or document event loads: the project's name and customer for any project type,
 *  and one other org by id (the sender or sharer). */
export interface ProjectParties {
  projectType: ProjectType;
  projectName: string;
  customerOrg: OrgRef;
  /** The org the event names; null when it names none, or that org is gone. */
  org: OrgRef | null;
}

/** Who issued a PO/PI agreement's two documents — each side's participant. */
export interface PoPiParticipants {
  poIssuedBy: string | null;
  piIssuedBy: string | null;
}

/** What the processor loads for a sourcing / assembly / fabrication event. */
export interface ProjectContext {
  projectType: TimelineProjectType;
  projectName: string;
  customerOrg: OrgRef;
  /** null when the event names no vendor, or that org is gone. */
  vendorOrg: OrgRef | null;
  /** The orgs behind the event's accepted selections; empty when it names none. */
  acceptedVendorOrgs: OrgRef[];
  /** Who created the project — the customer's participant. Null when unknown or gone. */
  creatorMembershipId: string | null;
  /** Who forwarded and who priced each accepted selection — the accepted vendors' participants. */
  acceptedParticipantIds: string[];
  /** Who has priced this project in the event's vendor org; empty when it names no vendor. */
  vendorQuoterIds: string[];
}

// --- Catalogue ---------------------------------------------------------------------

export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** An endpoint that emits an event, as the OpenAPI document names it. */
export interface EmittingEndpoint {
  method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  path: string;
}

/**
 * What the catalogue says about one event type — the facts a rule can't state statically
 * (its recipients and copy are functions). The display flags are not repeated here: they are
 * read from the event's rule, so each is stated once.
 */
export interface CatalogueEntry {
  category: NotificationCategory;
  label: string;
  description: string;
  /** Always delivered: no setting can switch it off. */
  mandatory: boolean;
  actorPortal: PortalType;
  recipientPortals: readonly PortalType[];
  /** The `target.kind` its notifications link with — the frontend must map it. */
  targetKind: string;
  /** The strategies the event can use, and those it uses unless the platform chooses others. */
  recipients: { supported: readonly RecipientStrategy[]; defaults: ChannelStrategies };
  emittedBy: readonly EmittingEndpoint[];
}

// --- Settings ----------------------------------------------------------------------

/** What a setting is matched against: one notification's category and event type, as received
 *  on one portal. */
export interface SettingKey {
  category: string;
  eventType: string;
  /** The recipient's portal — platform switches are per portal. */
  portalType: PortalType;
}

/** One platform settings row as the policy reads it: a category ('*' event) or one event, for
 *  one recipient portal. */
export interface SettingSwitch {
  portalType: PortalType;
  category: string;
  eventType: string;
  inAppEnabled: boolean;
  emailEnabled: boolean;
}

/** An org face's switch for its whole notification system — one per channel. */
export interface OrgSwitch {
  orgId: string;
  portalType: PortalType;
  inAppEnabled: boolean;
  emailEnabled: boolean;
}

export interface Channels {
  inApp: boolean;
  email: boolean;
}

// --- Processor Lambda ------------------------------------------------------------

/** A recipient as the processor resolves them: one active membership and where to email it. */
export interface RecipientContact {
  membershipId: string;
  orgId: string;
  portalType: PortalType;
  email: string;
  fullName: string | null;
}

/** A delivery channel — each picks its recipients through its own recipient strategy. */
export type Channel = keyof Channels;

/** An email delivery still waiting to be sent, as the processor queues it. */
export interface QueuedDelivery {
  id: string;
  toEmail: string;
}

/** One email to send, as the processor queues it and the email Lambda receives it. */
export type EmailJob = z.infer<typeof emailJobSchema>;

export interface ProcessorDeps {
  repo: Pick<
    NotificationsRepository,
    | 'saveForEvent'
    | 'listQueuedDeliveries'
    | 'findProjectType'
    | 'findBoxBuildContext'
    | 'findProjectContext'
    | 'findPoPiParticipants'
    | 'listActiveContacts'
    | 'findRecipientPolicy'
    | 'findElecbitsOrgId'
    | 'findProjectParties'
    | 'listThreadPosters'
    | 'findOrgName'
    | 'findOrderParties'
    | 'findMemberContact'
    | 'listRfqVendorOrgIds'
    | 'listPlatformSettings'
    | 'listOrgSettings'
    | 'listOrgMembers'
    | 'listOrgOwners'
  >;
  log: Pick<Logger, 'warn'>;
}

// --- Email Lambda -------------------------------------------------------------------

/** What happened to one email job. Only `retry` hands the job back to SQS for redelivery.
 *  `unrecorded`: SES accepted it but its row could not be marked sent — final, never resent. */
export type DeliveryOutcome = 'sent' | 'unrecorded' | 'skipped' | 'failed' | 'retry';

export interface EmailDeps {
  repo: Pick<
    NotificationsRepository,
    'claimDelivery' | 'markSent' | 'markFailed' | 'releaseDelivery'
  >;
  send: (msg: EmailMessage) => Promise<string | undefined>;
}

// --- Inbox API ----------------------------------------------------------------------

/** Whose inbox: one membership in one org. */
export interface InboxOwner {
  membershipId: string;
  orgId: string;
}

export type InboxListQuery = z.infer<typeof inboxListQuerySchema>;
export type MarkReadInput = z.infer<typeof markReadSchema>;
export type NotificationItem = z.infer<typeof notificationItemSchema>;
export type NotificationList = z.infer<typeof notificationListSchema>;
export type UnreadCount = z.infer<typeof unreadCountSchema>;
export type MarkReadResult = z.infer<typeof markReadResultSchema>;

// --- Settings API -------------------------------------------------------------------

/** Whose whole-system switch: one org face. */
export interface OrgFace {
  orgId: string;
  portalType: PortalType;
}

export type OrgNotificationSettings = z.infer<typeof orgNotificationSettingsSchema>;
export type UpdateOrgNotificationSettingsInput = z.infer<
  typeof updateOrgNotificationSettingsSchema
>;
export type PlatformNotificationSettings = z.infer<
  typeof platformNotificationSettingsSchema
>;
export type UpdatePlatformNotificationSettingsInput = z.infer<
  typeof updatePlatformNotificationSettingsSchema
>;

// --- Recipient policies API -----------------------------------------------------------

export type RecipientPolicies = z.infer<typeof recipientPoliciesSchema>;
export type UpdateRecipientPoliciesInput = z.infer<typeof updateRecipientPoliciesSchema>;

# Notifications

The complete reference for notifications in the XOR backend: what the system is, how an action
becomes an inbox row and an email, every table, every API, every file in the notifications
module and what each function does, the AWS pieces, and how to add an event. It describes the
code as it is now. For the tables in full detail, see
[notifications-tables.md](notifications-tables.md). For who receives each notification (the
recipient strategies, participants and the platform API that chooses them), see
[notification-recipients-guide (1).md](notification-recipients-guide%20%281%29.md).

**Contents**

1. [High-level working](#1-high-level-working)
2. [Database](#2-database)
3. [How an action becomes a notification](#3-how-an-action-becomes-a-notification)
4. [APIs](#4-apis)
5. [The notifications module, file by file](#5-the-notifications-module-file-by-file)
6. [Code outside the module](#6-code-outside-the-module)
7. [Flows](#7-flows)
8. [The catalogue: events, categories, seed, adding an event](#8-the-catalogue-events-categories-seed-adding-an-event)
9. [Infrastructure and configuration](#9-infrastructure-and-configuration)
10. [Frontend](#10-frontend)
11. [Known limits](#11-known-limits)

---

## 1. High-level working

### 1.1 The idea

When something happens that someone else has to know about (a PO is issued, a quote is sent, a
GRN is issued, an inspection task is assigned), the API announces it as an **event**. Everything
after that runs in the background, outside the request:

```text
API request
  service method succeeds
    → withNotifications (wraps the service)
      → notify(): stamp + validate + platform check → SQS  notif-events
                                                            │
λ notification-processor                                    ▼
  rule (counterparties + participants + subject) → recipient strategies → minus actor → render
  → settings (platform ∧ org, per channel)
  → ONE transaction: notifications + email_deliveries rows
  → SQS  notif-email  (one job per queued email)
                                                            │
λ notification-email                                        ▼
  claim the row (lease) → SES SendEmail → sent | failed | retry

Frontend → GET …/notifications/unread-count (polled) · GET …/notifications · POST …/read
```

Five pieces:

| Piece | What it is | Example |
|---|---|---|
| **Event** | A business fact, validated by Zod. Says what happened and who did it, never who should hear | `po.accepted` by membership `m-42` of Volt Circuits |
| **Rule** | Per event type, facts only: the **counterparties** (the org(s) on the other side of the actor), the **participants** (who worked on the record, per side), the **subject** (the one member the event is about, if any) and what they are told (title, body, link, email) | `po.accepted` → counterparty: the customer org; participant: the PO issuer; "Volt accepted purchase order PO-0042" |
| **Recipient strategies** | Per channel, which members are eligible: everyone, the owner or the participants of the counterparty or of the actor's own org, the subject, or the actor. Fixed in code; Elecbits picks which ones each notification uses | default in-app `counterparty.everyone`; email `counterparty.owner` |
| **Settings** | Switches that turn channels off: Elecbits per category/event and portal, an org per face | Email off for `purchasing` on the customer portal |
| **Channels** | In-app (a `notifications` row) and email (an `email_deliveries` row sent through SES) | |

There are 79 events across 13 categories ([8.2](#82-every-event)). Some go to the other side of a
deal (PO/PI, quotes, box build reviews, shipments), some stay inside the acting org (receiving,
quality, inventory, terms), and two go to Elecbits itself as a normal vendor org (feedback and
catalogue requests).

### 1.2 Rules that shape everything

- **The request never waits for or fails on a notification.** `notify()` runs after the action
  has committed, never throws, and sending to SQS is the only work it does inline. A lost event
  costs a missing notification; it never tells the user an action failed that succeeded.
- **Services don't know about notifications.** A controller wraps its service with
  `withNotifications(service, eventMap)`. The event map (`emitters/<module>.emitter.ts`) turns a
  method's arguments and result into events. A method that throws emits nothing.
- **Events describe facts; rules decide who is involved.** Recipients are never put on the event.
- **Rules state facts; strategies pick people.** A rule says "the customer org on its customer
  face is the counterparty, and the PO issuer is a participant there"; the event's recipient
  strategies (`notifications.recipients.ts`) decide which members get it. Changing who gets what
  never touches a rule, emitter or event.
- **Only Elecbits chooses recipients.** Per notification and channel it picks from the
  strategies the event supports (`PATCH /platform/notification-recipient-policies`); with no
  choice stored, the catalogue default applies. Orgs can't change it.
- **Permissions and role names don't pick recipients.** An owner can't be trusted to grant a
  permission and role names are free text, so only recorded facts decide: membership, the one
  owner per face, who worked on the record, and who the event is about.
- **The actor is not notified of their own action**, unless a channel uses the `self` strategy,
  which exists for exactly that ("your password was changed"). No event offers `self` yet.
- **Elecbits is an ordinary vendor counterparty.** Events meant for Elecbits (feedback, catalogue
  requests) name the Elecbits org (slug `elecbits`) on its vendor face. There is no platform
  inbox.
- **Inboxes are per membership.** One person who is a customer member of one org and a vendor
  member of another has two separate inboxes.
- **Everything is on until switched off.** Settings rows only switch off; a missing row is on. A
  channel goes out only if every applying switch allows it. Mandatory events ignore settings
  (no event is mandatory today).
- **Only Elecbits switches categories and events.** An org has one switch per channel for its
  whole notification system, per face.
- **Delivery is at-least-once, effects are exactly-once.** SQS can deliver twice; every write is
  keyed by `(event_id, membership_id)` and inserted `ON CONFLICT DO NOTHING`, and the email
  Lambda claims a row before sending.
- **Text is frozen.** Title and body are rendered once; renaming a project later does not
  rewrite what someone was told.
- **Links are semantic.** `target` is `{ kind, id, projectId?, projectType? }`, never a URL. The
  frontend maps it to a route on the reader's own portal.
- **Code is the source of truth.** The event union, the catalogue and the rule map are total
  maps over the same set of types; an event missing any of them fails to compile. The
  `notification_event_types` table is only a mirror.

---

## 2. Database

Schema: `src/db/schema/notifications.ts` (six tables), `identity.ts` (`users`, `memberships`,
`organizations`), `enums.ts` (`notification_type`, `email_delivery_status`, `portal_type`).
Full column-by-column reference: [notifications-tables.md](notifications-tables.md). The
diagram also shows, in a dashed frame, the tables outside the module that the processor reads
participants from.

![Notifications ER diagram](notifications-er-diagram.png)

### 2.1 The six tables

| Table | Kind | Key | Purpose |
|---|---|---|---|
| `notifications` | Delivery | PK `id`; unique `(event_id, membership_id)`; index `(membership_id, read_at, created_at)` | The in-app inbox, one row per recipient membership per event |
| `email_deliveries` | Delivery | PK `id`; unique `(event_id, membership_id)` | One row per email: idempotency key, send lease, outcome |
| `notification_event_types` | Catalogue mirror | PK `event_type` | Every event type, written only by the seed; nothing at runtime reads it |
| `platform_notification_settings` | Settings | PK `(portal_type, category, event_type)` | Elecbits' off-switches; `event_type = '*'` means the whole category |
| `org_notification_settings` | Settings | PK `(org_id, portal_type)` | An org face's off-switch per channel |
| `notification_recipient_policies` | Recipient choice | PK `event_type` | Elecbits' recipient strategies per notification, `in_app_strategies` / `email_strategies` (`text[]`, NULL = default). Only overrides are stored. `fixed_emails` (`text[]`, loaded by `db:seed-notification-recipient-policies`, never by the API) are addresses outside any org that get the rule's fixed-address email |

### 2.2 Enums

| Enum | Values |
|---|---|
| `notification_type` | `success`, `warning`, `info` — display tone |
| `email_delivery_status` | `queued`, `sent`, `failed` |
| `portal_type` | `customer`, `vendor`, `platform` |

`event_type` and `category` are text, so a new event or category never needs a migration. So
are the recipient strategy names: they are checked against the code on write, so a new strategy
needs no migration either.

### 2.3 How the tables relate

```text
users ──► memberships ◄── organizations
             │  │  │            │  │
   receives  │  │  │ emailed    │  │ switches
             ▼  │  ▼            │  ▼
     notifications  email_deliveries    org_notification_settings
       ▲  (acted: actor_membership_id, set null)
       │  inbox_of: org_id ◄────────────┘
       ┆
       ┆ event_type (no FK)
notification_event_types ┄┄► email_deliveries.event_type
                         ┄┄► platform_notification_settings.event_type
                         ┄┄► notification_recipient_policies.event_type (0..1 per type)
memberships ──(updated_by, set null)──► both settings tables, notification_recipient_policies
memberships ◄──(participant columns, set null)── projects, boxbuild_projects, boxbuild_sections,
                                                 po_pi_agreements, *_quote_org_selections,
                                                 *_quote_offers, chat_messages   (read only)
```

| Relationship | Cardinality | Through |
|---|---|---|
| Membership → inbox rows | one-to-many | `notifications.membership_id` (cascade) |
| Membership → caused notifications | one-to-many, optional | `notifications.actor_membership_id` (set null) |
| Membership → email rows | one-to-many | `email_deliveries.membership_id` (cascade) |
| Org → inbox rows | one-to-many | `notifications.org_id` (cascade) |
| Org → face switches | one-to-two | `org_notification_settings.org_id` (cascade) |
| Membership → recipient choices changed | one-to-many, optional | `notification_recipient_policies.updated_by_membership_id` (set null) |
| Event type → recipient choice | one-to-zero-or-one, logical only | `notification_recipient_policies.event_type` (no FK) |
| Membership → records worked on | one-to-many, optional | the participant columns ([notifications-tables.md §7.4](notifications-tables.md#74-tables-read-only-to-build-a-notification)) |
| Event type → rows | logical only | `event_type` text columns |
| Inbox row ↔ email row | logical only | same `(event_id, membership_id)` |

### 2.4 Migrations

| Migration | What it did |
|---|---|
| `0187_add-notifications` | Enums `email_delivery_status`, `notification_type`; tables `notifications`, `email_deliveries` with their unique keys, FKs and the inbox index |
| `0205_add-notification-catalogue-settings-and-recipient-policies` | Tables `notification_event_types`, `org_notification_settings`, `platform_notification_settings` (keyed on `(portal_type, category, event_type)`) and `notification_recipient_policies`, with their FKs |

The branch first had these as four migrations, `0187`–`0190`. When `main` was merged in
(`e91e41d`), `0188`–`0190` were regenerated as the single `0205`, above `main`'s own migrations.
An environment that applied the old `0188`–`0190` already has these tables; check it with
`npm run db:status` before applying `0205` there.

---

## 3. How an action becomes a notification

### 3.1 Emitting: `withNotifications` → `notify()`

1. A controller builds its service and wraps it:
   `withNotifications(createPoPiService(...), poPiEvents)`.
2. For every method named in the event map, the wrapper replaces the method with one that:
   1. calls the original and awaits it (a throw propagates untouched; nothing is emitted);
   2. runs the mapper on `(args, result)` to get zero, one or several `NotifyInput`s
      (a mapper that throws is logged at error and the result is still returned);
   3. calls `notify()` for each, in parallel, and returns the original result.
3. `notify(input)`:
   1. stamps `eventId` (random uuid), `version` (`EVENT_ENVELOPE_VERSION` = 1) and
      `occurredAt`;
   2. validates against `notificationEventSchema`; invalid → logged at error with the event,
      dropped;
   3. **platform pre-check** (`isSwitchedOff`): unless the event is mandatory, reads the
      platform rows for its category/type; if every recipient portal has both channels off, it
      is dropped (logged at info). A failed read logs a warning and sends anyway — the processor
      checks again;
   4. no `NOTIF_EVENTS_QUEUE_URL` (dev/tests) → logs the event at info and stops;
   5. `sendMessage` to the events queue; a failure is logged at error **with the full event**
      so it can be replayed by hand.

Only calls made **through the wrapped object** emit. A service calling its own methods, or one
feature's service calling another's (the automatic RFQ share on project create, mirrored quotes,
god-mode creates, an inward flow that creates a GRN through the raw GRN service), stays silent.
A mapper returns `null` when there is nothing to say — for example a method called without a
member (`membershipId` missing), a payment that is only `authorized`, or a platform-face share.
Code with no service method to hang an event on can call `notifier.notify()` directly; nothing
does today.

**Mounted on both faces.** Inventory, facilities, storage, stock and catalogue-request routes
serve customers and vendors with one service that takes no portal. Their event maps are built
per request (`inventoryItemEvents(portal)` and so on) from `req.membership.portalType`, never from
the request body, so the actor's face is always the caller's own.

### 3.2 The event envelope

```json
{
  "eventId": "6a1c…",
  "version": 1,
  "type": "po.accepted",
  "occurredAt": "2026-11-02T09:14:03.120Z",
  "actor": { "membershipId": "m-42", "orgId": "…", "portalType": "vendor" },
  "payload": {
    "agreementId": "…", "projectId": "…",
    "customerOrg": { "id": "…", "name": "Acme" },
    "vendorOrg": { "id": "…", "name": "Volt Circuits" },
    "poNumber": "PO-0042", "piNumber": null
  }
}
```

`type` discriminates the union, so `payload` is typed per event. Payloads carry what the
service's arguments and result already hold, because emitters may not read the database:

- **Names and numbers the service returns** are carried and frozen as the caller saw them: PO/PI
  org names, `boxbuild.project_created` and `requirements_submitted` names, GRN / inward / NCR /
  CAPA / task / challan / shipment / order numbers, vendor names on receiving and quality.
- **People the record names** are carried as membership ids when the service returns them: the
  GRN's creator, an IQC task's inspector / inspected-by / approved-by, a facility's manager.
- **Everything else is ids only**, and the processor loads names and parties (project names,
  the customer of a project, an order's seller, the Elecbits org).

### 3.3 Processing: `processEvent(event, deps)`

`notifications.processor.service.ts`, run by the processor Lambda for each SQS record.

1. **Rule.** `rules[event.type].prepare(event, repo)`.
   - A **plain rule** needs only the payload.
   - A **context rule** first loads facts through the repository (`findProjectContext`,
     `findBoxBuildContext`, `findPoPiParticipants`, `findProjectParties`, `listThreadPosters`,
     `findOrderParties`, `findOrgName`, `findElecbitsOrgId`). If the record is gone, or there is
     no Elecbits org in this environment for an event meant for Elecbits, it returns null → the
     event is acknowledged and dropped; no retry can bring it back. (A gone PO/PI agreement only
     leaves the participants unknown.)
   - Returns the **counterparties**, the **participants**, the **subject** (or null) and a
     deferred `render`. It never says who receives anything.
2. **Strategies.** `findRecipientPolicy(event.type)` reads Elecbits' choice (one read by
   primary key), and `strategiesFor(catalogue entry, row)` turns it into each channel's list:
   no row or a NULL channel → the default; every stored name supported → the stored list; any
   name unsupported → the default for that channel, and a `warn` log.
3. **Recipients.** `selectRecipients(actor, counterparties, participants, subject, strategies, deps)`:
   - an `org` counterparty is that org face; an `rfqRecipients` counterparty becomes the vendor
     face of every vendor from `listRfqVendorOrgIds(projectId)` (relationship still `active`);
   - each channel runs its strategies ([3.4](#34-who-receives-what-the-recipient-strategies))
     and combines them, deduplicated by membership; only active users are ever returned.
4. **Minus the actor** on each channel, **unless that channel uses `self`**. Nobody left → done.
5. **Render** title, body, target and the rule's own email (or null).
6. **Project type.** If `target.projectId` is set, `findProjectType` adds `target.projectType`
   (left unset if the project is gone).
7. **Settings.** `applySettings`: skipped for mandatory events; otherwise two reads in parallel
   (platform rows for the category/type, org switches for every recipient org) and
   `effectiveChannels` per recipient, filtering each channel's list. Nobody left → done.
8. **Email content.** If anyone is left on email: the rule's email, or a fallback built with
   `emailLayout({ subject: title, lines: [body], action: 'open your notifications to see it' })`.
9. **Save.** `saveForEvent` in one transaction: insert inbox rows and delivery rows, each
   `ON CONFLICT (event_id, membership_id) DO NOTHING`.
10. **Jobs.** `listQueuedDeliveries(eventId)` reads back every delivery of the event still
   `queued` — not the insert's result — so a retried event re-queues emails an earlier attempt
   saved but never queued. Returns one `EmailJob` per row.

The handler then `sendMessageBatch`es the jobs to the email queue (chunks of 10; any failed entry
throws so the record is retried).

### 3.4 Who receives what: the recipient strategies

`notifications.recipients.ts`. Every strategy is relative to the **actor**: the
**counterparty** is the org(s) on the other side (an RFQ fans out to every vendor on it), and
**my org** is the actor's own org and portal.

| Strategy | Repository method | Picks |
|---|---|---|
| `counterparty.everyone`, `myOrg.everyone` | `listOrgMembers(orgId, face)` | Every membership on that org face whose user is active |
| `counterparty.owner`, `myOrg.owner` | `listOrgOwners(orgId, face)` | The owner of that face: `lower(trim(role)) = 'owner'`, matched like `isOwnerRole` |
| `counterparty.participants`, `myOrg.participants` | `listActiveContacts(ids, faces)` | The rule's participant ids for that side, kept only if the user is active and the membership is on one of the receiving faces. **Nobody** when none are left: there is no owner fallback |
| `subject` | `listActiveContacts([subject], [myOrg])` | The one member the event is about (an IQC task's assignee), kept only if active and on the actor's own face. Nobody when the rule names none |
| `self` | `listActiveContacts([actor], [myOrg])` | The actor. The only strategy that reaches them: the processor keeps the actor on a channel that uses it |

- A channel can use **several** strategies; their results are combined and deduplicated by
  membership. A channel's list is never empty: to stop a notification, use the settings.
- The **actor is removed** afterwards, whichever strategy picked them, except on a channel that
  uses `self`.
- **Which strategies each event can use, and its defaults**, come from `recipients: { supported,
  defaults }` on its catalogue entry. There are six sets:

| Set | Events | Supported | Default |
|---|---|---|---|
| `CROSS_ORG` | 7: `po.issued`, `rfq.sent`, `boxbuild.requirements_submitted`, `document.shared`, `catalogue.request_created`, `shipment.tracking_updated`, `submission.created` | counterparty and myOrg × everyone, owner | in-app `counterparty.everyone`, email `counterparty.owner` |
| `CROSS_ORG_ON_RECORD` | 31: PO/PI responses; quote submitted/withdrawn/accepted (all four project types); box build reviews, change-request withdrawals, section resets and production; `chat.message_sent` | the above + `counterparty.participants` | same |
| `BOTH_SIDES` | 3: `return_note.created`, `shipment.status_changed`, `payment.verified` | same as `CROSS_ORG` | in-app `counterparty.everyone` + `myOrg.everyone`, email `counterparty.owner` + `myOrg.owner` |
| `OWN_ORG` | 14: `*.quote_drafted` (4), `grn.issued`, `grn.cancelled`, the IQC task events after assignment (6), `facility.plant_created`, `facility.warehouse_created` | myOrg × everyone, owner, participants | in-app `myOrg.everyone`, email `myOrg.owner` |
| `OWN_ORG_ONLY` | 19: `terms.created`, `inward.*`, `grn.created`, `iqc.tasks_generated`, `iqc.aql_plan_created`, `iqc.checklist_*`, `ncr.*`, `capa.*`, `inventory.item_created`, `stock.*`, `storage.bin_created`, `shipment.challan_*` | myOrg × everyone, owner | same as `OWN_ORG` |
| `SUBJECT_IN_ORG` | 1: `iqc.task_assigned` | `subject`, myOrg × everyone, owner, participants | in-app `subject` + `myOrg.owner`, email `subject` |
| `PROJECT_CREATED` | 4: `*.project_created` (sourcing, assembly, fab, boxbuild) | `self`, myOrg × everyone, owner | in-app `myOrg.everyone`, email `self` |
| `SELF_ONLY` | 1: `account.signed_up` | `self` | in-app none, email `self` |

`self` is offered only by `PROJECT_CREATED` (the project's creator) and `SELF_ONLY` (the new owner, on signup); the PATCH refuses it on every other event.

The cross-org defaults keep the behaviour from before strategies existed: **every member of the
counterparty face gets the in-app notification, and only its owner gets the email**. Elecbits
can change that per event through the platform API ([4.4](#44-platform-recipient-policies));
participants are offered, never on by default. Who counts as a participant for each event is in
[notification-recipients-guide (1).md §3](notification-recipients-guide%20%281%29.md#3-participants-how-they-are-decided).

### 3.5 Settings: `effectiveChannels`

`notifications.settings.policy.ts` is the only place the rule is written; `notify()`, the
processor and the platform settings view all call it.

```text
mandatory event                      → { inApp: true, email: true }
otherwise, for one recipient:
  applying = platform rows where portal = recipient's portal
                              and category = event's category
                              and event_type ∈ { event's type, '*' }
  inApp = (org switch for the recipient's org face).in_app  (default true)
          AND every applying row.in_app_enabled
  email = same with email
```

| Who checks | When | What |
|---|---|---|
| `notify()` | Before sending to SQS | Platform rows only: drop if **every** recipient portal has **both** channels off |
| processor | Per recipient | Platform rows **and** the recipient's org face switch, per channel. Authoritative, and sees changes made after the event was published |

### 3.6 Sending email: `deliverEmail(job, deps)`

`notifications.email.service.ts`, run by the email Lambda per job.

1. `claimDelivery(deliveryId, 60s)` — an `UPDATE … WHERE status='queued' AND (locked_until IS
   NULL OR locked_until < now())` that sets the lease and increments `attempts`. No row →
   `skipped` (a duplicate, or already sent/failed).
2. `send({ to, subject, html, text })` through SES (`sendEmail` in `src/shared/email.ts`).
3. On a send error:
   - the error name is in `PERMANENT_SES_ERRORS` (`MessageRejected`,
     `MailFromDomainNotVerifiedException`, `AccountSuspendedException`,
     `SendingPausedException`) **or** this was attempt `EMAIL_MAX_ATTEMPTS` (5) →
     `markFailed` → `failed`;
   - otherwise `releaseDelivery` (clear the lease, keep the error) → `retry`.
4. On success `markSent(deliveryId, sesMessageId)` → `sent`. If that write fails, the outcome is
   `unrecorded`: SES has accepted the email, so it is **not** retried (that would mail twice).

A job **without** a `deliveryId` is for one of the event's fixed addresses
(`notification_recipient_policies.fixed_emails`). It has no row, so steps 1 and 4 are skipped: it
is sent, a temporary SES error is `retry` (SQS's redelivery limit bounds it) and a permanent one
`failed`, and the outcome is only logged.

**Fixed addresses.** After the member recipients are settled, the processor sends the rule's
`fixedEmail` (only rules that define one, today `*.project_created` and `account.signed_up`) to the event's
`fixed_emails`: trimmed, lower-cased and deduplicated, invalid ones skipped with a warning, any
address already getting the members' email left out, and only while the platform's email switch
is on for one of the event's recipient portals (a mandatory event bypasses it). They go even when
no member is notified. No `email_deliveries` row is written for them, so an event SQS redelivers
after the jobs were queued can mail them twice.

| Outcome | Handler tells SQS |
|---|---|
| `sent`, `skipped`, `failed`, `unrecorded` | acknowledge |
| `retry`, or a thrown DB error | `batchItemFailures` → redelivered after the visibility timeout |

### 3.7 Reliability

| Situation | Behaviour |
|---|---|
| SQS delivers an event twice | Inserts are keyed by `(event_id, membership_id)`; the second adds nothing |
| Processor crashes after the save, before queueing emails | SQS redelivers; jobs are read back from deliveries still `queued`, so they are queued then |
| An email job is delivered twice | The claim lets only one invocation send |
| An email Lambda dies mid-send | Its 60 s lease expires; the redelivery claims the row |
| SES throttles or errors | Lease released, record reported as a batch-item failure, retried; attempt 5 marks it `failed` |
| SES rejects permanently | Marked `failed` at once and acknowledged |
| Poison message (bad JSON / fails Zod) | Logged at error and acknowledged (the processor logs the body for replay; the email Lambda doesn't, it holds an address) |
| Repeated failure | After 5 receives SQS moves the message to the queue's DLQ |
| The record a context rule needs is gone, or there is no Elecbits org | Event acknowledged with no rows |
| **The API's SQS send fails after the action committed** | **The event is lost.** Accepted risk; the full event is logged at error for manual replay |

---

## 4. APIs

All request bodies and queries are validated with Zod (`validateBody` / `validateQuery`); a bad
one is a 400. Every route is in Swagger at `/docs` (`registerNotificationsDocs`, which also
registers the settings and recipient policy docs).

### 4.1 Inbox — own inbox only

Mounted at `/api/v1/{customer|vendor}/orgs/:orgId/notifications`. Gate: `authenticate`,
`loadMembership`, then a `checkPermission` per route like every other org route. The data is
still the caller's own: every query is scoped by `membership_id` **and** `org_id`, so a
permission only decides whether a member can open their inbox, never whose rows they see.

| Method | Path | Permission | Body / query | Response |
|---|---|---|---|---|
| `GET` | `/` | `notification:view` | `unread`, `limit`, `offset`, `search`, `from`, `to`, `sort` | `NotificationList` |
| `GET` | `/unread-count` | `notification-unread-count:view` | | `{ "unreadCount": 3 }` |
| `POST` | `/read` | `notification-read:create` | `{ "ids": ["uuid", …] }` (1–100) | `{ "updated": 1, "unreadCount": 2 }` |
| `POST` | `/read-all` | `notification-read-all:create` | | `{ "updated": 2, "unreadCount": 0 }` |

The permission keys are `PERMISSIONS.NOTIFICATION`, `NOTIFICATION_UNREAD_COUNT`,
`NOTIFICATION_READ` and `NOTIFICATION_READ_ALL` in `src/shared/constants/permissions.ts`. A
member whose role lacks them gets a 403 and no inbox.

**`GET /` query**

| Param | Type | Default | Meaning |
|---|---|---|---|
| `unread` | `'true' \| 'false'` | false | Only unread rows |
| `limit` | int 1–100 | 20 | Page size |
| `offset` | int ≥ 0 | 0 | |
| `search` | string 1–100 | | Case-insensitive substring of title or body; `%`, `_`, `\` match literally |
| `from` | `YYYY-MM-DD` | | From 00:00:00.000 IST that day |
| `to` | `YYYY-MM-DD` | | To 23:59:59.999 IST that day. `from` after `to` → 400 |
| `sort` | `newest \| oldest` | `newest` | By `created_at`, then `id` for stable ties |

Unknown query params are rejected (`.strict()`). Filters combine, and `pagination.total` counts
what they match.

**`NotificationList`**

```json
{
  "items": [
    {
      "id": "uuid",
      "type": "po.accepted",
      "title": "Volt Circuits accepted purchase order PO-0042",
      "body": "The vendor will issue a proforma invoice next.",
      "target": {
        "kind": "po_pi_agreement",
        "id": "agreement uuid",
        "projectId": "uuid",
        "projectType": "component_sourcing"
      },
      "notificationType": "success",
      "hasHyperlink": true,
      "read": false,
      "readAt": null,
      "createdAt": "2026-11-02T09:14:04.512Z"
    }
  ],
  "pagination": { "total": 37, "limit": 20, "offset": 0 }
}
```

**`POST /read`** ignores ids that are already read or belong to someone else (it can't touch them;
nothing is refused), and `updated` counts only rows that changed. Both mark routes return the
new unread count so the badge updates without another request.

### 4.2 Org settings

Mounted at `/api/v1/{customer|vendor}/orgs/:orgId/notification-settings`. The switch is the face
the route is mounted under.

| Method | Path | Gate | Body | Response |
|---|---|---|---|---|
| `GET` | `/` | any member | | `{ "inApp": true, "email": false }` |
| `PATCH` | `/` | owner (`requireOwner`) | `{ "inApp"?: bool, "email"?: bool }` (at least one) | the new `{ inApp, email }` |

A channel not sent keeps its current value. Both on → the row is deleted; otherwise upserted
with `updated_by_membership_id`. Logged at info.

### 4.3 Platform settings

Mounted at `/api/v1/platform/notification-settings`. Gate: `authenticate`,
`loadPlatformMembership`.

| Method | Path | Gate | Body | Response |
|---|---|---|---|---|
| `GET` | `/` | any platform staff | | `PlatformNotificationSettings` |
| `PATCH` | `/` | platform owner | `{ "settings": [{ portalType, category, eventType, inApp, email }] }` (1–100) | `PlatformNotificationSettings` |

**`PlatformNotificationSettings`** — built from the code catalogue and the stored rows, through
the same `effectiveChannels` the processor uses:

```json
{
  "customer": [
    {
      "category": "purchasing",
      "label": "Purchase Orders & Proforma Invoices",
      "enabled": { "inApp": true, "email": false },
      "events": [
        {
          "eventType": "po.accepted",
          "label": "Purchase order accepted",
          "description": "The vendor accepted your purchase order.",
          "mandatory": false,
          "enabled": { "inApp": true, "email": false }
        }
      ]
    }
  ],
  "vendor": [ ]
}
```

Every one of the 16 categories is listed per portal; `events` holds only events whose
`recipientPortals` include that portal (empty for `network`, `team` and `account`, which have no
events yet). An event that lands on both portals (terms, chat, documents, inventory, return
notes, shipment status, payments) appears under both and can be switched separately on each. An
event's `enabled` is its **effective** state, so it shows off when its category is off.

**PATCH rules** — every change is checked before any is written; one bad change refuses the
batch:

| Check | Error (422) |
|---|---|
| `eventType` is not `'*'` and is not an event in `category` | `NOTIFICATION_EVENT_UNKNOWN` |
| the event never reaches `portalType` | `NOTIFICATION_EVENT_NOT_ON_PORTAL` |
| the event is mandatory and the change switches a channel off | `NOTIFICATION_EVENT_MANDATORY` |

`portalType` must be `customer` or `vendor`; `category` must be one of the 16. Switching a whole
category off is always allowed (its mandatory events still go out). The batch is applied in one
transaction; each change deletes its row when both channels are on, otherwise upserts it.

### 4.4 Platform recipient policies

Mounted at `/api/v1/platform/notification-recipient-policies`. Gate: `authenticate`,
`loadPlatformMembership`. Who is **eligible** for each notification, per channel; the settings in
[4.3](#43-platform-settings) still decide what is switched off. Orgs can never change it.

| Method | Path | Gate | Body | Response |
|---|---|---|---|---|
| `GET` | `/` | any platform staff | | `NotificationRecipientPolicies` |
| `PATCH` | `/` | platform owner | `{ "policies": [{ eventType, inApp?, email? }] }` (1–100) | `NotificationRecipientPolicies` |

**`NotificationRecipientPolicies`** — built from the code catalogue and the stored rows through
the same `strategiesFor` the processor uses, so `effective` is what the processor does:

```json
{
  "strategies": [
    { "key": "counterparty.participants", "label": "People on the record (other party)",
      "description": "Members of the other side who worked on this record, e.g. whoever issued the PO. Reaches nobody when none did." }
  ],
  "categories": [
    {
      "category": "purchasing",
      "label": "Purchase Orders & Proforma Invoices",
      "events": [
        {
          "eventType": "po.accepted",
          "label": "…",
          "description": "…",
          "recipientPortals": ["customer"],
          "supported": ["counterparty.everyone", "counterparty.owner", "myOrg.everyone", "myOrg.owner", "counterparty.participants"],
          "default":   { "inApp": ["counterparty.everyone"], "email": ["counterparty.owner"] },
          "selected":  { "inApp": ["counterparty.participants", "counterparty.owner"], "email": null },
          "effective": { "inApp": ["counterparty.participants", "counterparty.owner"], "email": ["counterparty.owner"] }
        }
      ]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `strategies` | All 8 strategies with labels, for the picker (including `self`, which no event supports yet) |
| `categories` | All 16 categories in order; `events` is empty when a category has none yet |
| `recipientPortals` | The portal(s) whose inbox the notification lands in (`customer` / `vendor`), from the catalogue. For grouping a screen only; the stored choice has no portal |
| `supported` | What this notification can use; the PATCH refuses anything else |
| `default` | Used when Elecbits chose nothing |
| `selected` | What Elecbits stored, per channel; `null` = the default |
| `effective` | What the processor uses: `selected`, or the default on a channel whose stored list names a strategy that is no longer supported |

**PATCH body** — per channel, a **list** (1–8 strategies, each once) replaces that channel's
strategies, **`null`** resets it to the default, **omitted** keeps the current choice. At least
one channel per change; each `eventType` at most once. The batch is checked in full, then written
in one transaction; a change that leaves both channels on the default deletes the row. The
change is logged at info with the membership.

| Check | Error |
|---|---|
| unknown strategy name, empty or duplicate list, same event twice, no channel, an unknown key, empty or oversized batch | 400 `BAD_REQUEST` |
| `eventType` isn't a notification | 422 `NOTIFICATION_EVENT_UNKNOWN` |
| the event doesn't support a named strategy (participants on `po.issued`, `counterparty.*` on a draft, `subject` on anything but `iqc.task_assigned`, `self` on any event) | 422 `NOTIFICATION_STRATEGY_UNSUPPORTED` |

On any 422, nothing in the batch is saved.

### 4.5 Errors

| Code | Status | When |
|---|---|---|
| (none) | 401 | Not authenticated |
| (none) | 403 `Not a member of this organization` | No membership in the org on this face (or not platform staff) |
| (none) | 403 | Inbox route: the member's role lacks that route's permission |
| (none) | 403 `Only an owner can do this` | PATCH settings by a non-owner |
| (none) | 400 | Invalid query or body |
| `NOTIFICATION_EVENT_UNKNOWN` | 422 | Platform settings PATCH: unknown event, or not in the named category. Recipient policies PATCH: `eventType` isn't a notification |
| `NOTIFICATION_EVENT_NOT_ON_PORTAL` | 422 | Platform settings PATCH: event not received on that portal |
| `NOTIFICATION_EVENT_MANDATORY` | 422 | Platform settings PATCH: switching a mandatory event off |
| `NOTIFICATION_STRATEGY_UNSUPPORTED` | 422 | Recipient policies PATCH: the event doesn't support a named strategy |

### 4.6 Endpoints that emit events

Every emitting endpoint is listed per event in [8.2](#82-every-event). They are ordinary feature
routes; their responses don't change. The event goes out only if the service call succeeded.

---

## 5. The notifications module, file by file

`src/features/notifications/`. Two halves: the **API half** (inbox, settings, emitting) and the
**Lambda half** (processor, email). Lambda-side files import nothing from Express, and the API's
read/write repositories are kept apart so they never ship in a Lambda bundle.

### 5.1 `index.ts` — public surface

Exports `notificationInboxRoutes`, `notificationSettingsRoutes`,
`platformNotificationSettingsRoutes`, `platformRecipientPoliciesRoutes` and
`registerNotificationsDocs`. The event side (`notify`,
`withNotifications`, emitters) is imported directly by the features that emit; the processing
side only from `src/lambdas/`.

### 5.2 `events/` — the event catalogue (Zod)

| File | Holds |
|---|---|
| `envelope.ts` | `actorSchema` (`membershipId`, `orgId`, `portalType`), `orgRefSchema` (`id`, `name`), `defineEvent(type, payload)` — the envelope `{ eventId, version, type, occurredAt, actor, payload }` |
| `po-pi.events.ts` | `poPiPayloadSchema` (agreement, project, both orgs, PO/PI numbers); rejections add `rejectionNote`. Six events |
| `boxbuild.events.ts` | Project created (`projectId`, `projectName`), requirements (project + names), quotes (`vendorOrgId`; accept names `selectionId`), section verdicts and resets (`sectionId`, `note`), change-request withdrawn (`requestId`), bulk verdicts (`sections`), stages (`stage`, `note`, `status`), rework (`ticketId`, `serialNumber`, `station`, `status`, `changedFields`), runs (`unitId`, `stage`, `verdict`), media (`documentId`, `stage`, `kind`). Nineteen events |
| `rfq.events.ts` | `rfq.sent` with `projectId`, `vendorOrgId` |
| `sourcing.events.ts` | `project_created` (`projectId`), drafted/submitted/withdrawn (`vendorOrgId`, `lineCount`), accepted (`selectionIds`) |
| `assembly.events.ts`, `fab.events.ts` | Same as sourcing without `lineCount` (a quote covers the whole project) |
| `terms.events.ts` | `terms.created` (`termsId`, `kind`, `title`) |
| `chat.events.ts` | `chat.message_sent` (`projectId`, `threadId`, `messageId`, `toPortal`, `toOrgId` — null when a vendor writes to the customer) |
| `documents.events.ts` | `document.shared` (`documentId`, `projectId`, `audiences: [{ orgId, portalType }]`, at least one) |
| `receiving.events.ts` | Inward (`inwardId`, `inwardNumber`, `vendorName`), discrepancy (`discrepancyId`, `discrepancyNumber`, `category`), GRN (`grnId`, `grnNumber`, `inwardNumber`, `vendorName`, `createdByMembershipId`; cancel adds `reason`). Five events |
| `quality.events.ts` | IQC tasks (`taskId`, `taskNumber`, `grnNumber`, `people` = inspector / inspected-by / approved-by; reinspection adds `directive`, reject adds `reason`), tasks generated (`grnId`, `taskCount`), AQL plan and checklist (`code`, `name`; delete carries the id only), NCR (`ncrNumber`, `vendorName`, `disposition`), CAPA (`capaNumber`, `title`, `ncrNumber`), return note (`noteNumber`, `vendorOrgId`, `vendorName`, `projectId`). Seventeen events |
| `inventory.events.ts` | Facilities (`facilityId`, `code`, `name`, `managerMembershipId`), item (`materialCode`, `name`), stock moves (`transactionId`, `transactionNo`), bin (`binCode`, `name`), catalogue request (`kind`, `name`). Seven events |
| `logistics.events.ts` | Challans (`shipmentId`, `challanId`, `challanNumber`; cancel adds `reason`), shipment updates (shipment and order numbers, `projectId`, `otherOrgId`, `otherPortal`, `status`). Four events |
| `payments.events.ts` | `payment.verified` (`paymentId`, `orderId`, `amount`, `currency`) |
| `submissions.events.ts` | `submission.created` (`submissionId`) |
| `index.ts` | `notificationEventSchema` — `z.discriminatedUnion('type', [...])` over every domain. The contract between API and processor |

### 5.3 `notify.ts`

| Item | Does |
|---|---|
| `createNotifier(deps?)` | Factory; `deps.settings.listPlatformSettings` defaults to the real repository over the API's `db` |
| `isSwitchedOff(type)` | The platform pre-check ([3.1](#31-emitting-withnotifications--notify)) |
| `notify(input)` | Stamp, validate, pre-check, send. Never throws |
| `notifier` | The shared instance |
| `Notifier` | `ReturnType<typeof createNotifier>` |

### 5.4 `withNotifications.ts`

`withNotifications(service, events, deps?)` — returns a shallow copy of the service with every
mapped method wrapped ([3.1](#31-emitting-withnotifications--notify)). Same keys and types as the
input. `deps.notifier` is injectable for tests.

### 5.5 `emitters/` — which service calls emit what

| File | Maps | Notes |
|---|---|---|
| `po-pi.emitter.ts` | `PoPiService`: `issuePo` → `po.issued`; `respondToPo` → `po.accepted` / `po.rejected`; `issuePi` → `pi.issued`; `respondToPi` → `pi.accepted` / `pi.rejected` | Payload from the re-read agreement |
| `boxbuild.emitter.ts` | `boxbuildProjectEvents` (`createProject`, `submitRequirements`), `boxbuildReviewEvents` (`approveSection`, `rejectSection`, `requestChanges`, `resetSection`, `deleteChangeRequest`, `setStatusForEverySection` → all approved / all sent back), `boxbuildProductionEvents` (`recordRun`, `attachMedia`, `startStage`, `completeStage`, `setStageStatus`, `updateRework`), `boxbuildQuoteEvents` (`createOfferAsVendor` → drafted; `setForwardedOfferAsVendor` → submitted, or withdrawn for a null offer; `setAcceptedQuoteForCustomer` → accepted) | `updateRework` reads the ticket's serial and station from the returned dashboard; `changedFields` is every input key except `status`. Clearing an acceptance emits nothing |
| `rfq.emitter.ts` | `RfqService.sendRfq` → one `rfq.sent` per distinct vendor | A null sender (the automatic share) emits nothing |
| `sourcing.emitter.ts` | `sourcingEvents` (`createProject` → `project_created`; `setSelections` → `quote_accepted`), `sourcingQuoteEvents` (`addQuotesAsVendor` → `quote_drafted`; `setForwardedOffersAsVendor` → `quote_submitted` and/or `quote_withdrawn`) | A save that priced nothing emits nothing; one bulk call can emit both submitted and withdrawn |
| `assembly.emitter.ts`, `fab.emitter.ts` | `createProject` → `project_created`; `addOfferAsVendor` → `quote_drafted`; `setForwardedOfferAsVendor` → submitted (`offerId` set) / withdrawn (`offerId` null); `setAcceptedQuote` → `quote_accepted` | |
| `account.emitter.ts` | `AuthService.confirm` → `account.signed_up`, as the owner membership `/signup` created; nothing if none is found | Only self-signups reach `/auth/confirm`; invited members confirm through the invitation |
| `terms.emitter.ts` | `OrgTermsService.create` → `terms.created` | The actor's face follows the terms kind: purchase → customer, sales → vendor |
| `chat.emitter.ts` | `ChatService.sendAsCustomer` / `sendAsVendor` → `chat.message_sent` | Only customer↔vendor threads. Messages on Elecbits' platform thread, and the platform's own sends, emit nothing |
| `documents.emitter.ts` | `DocumentsService.shareDocument` → `document.shared` | Picks the orgs this call added out of the returned audience. A platform-face share, or one that added nobody, emits nothing |
| `receiving.emitter.ts` | `inwardEvents` (`create`, `createFromOrder` → `inward.created`; `addDiscrepancy` → `inward.discrepancy_recorded`), `grnEvents` (`create`, `issue`, `cancel`) | Customer face only. Only the GRN controller's own calls emit |
| `quality.emitter.ts` | `iqcEvents` (generate, assign, start, submit, reinspect, approve, reject, put away, AQL plan, checklist publish/delete), `ncrEvents` (`createNcr`, `createNcrFromIqc` → raised; `approveDisposition`; `closeNcr`), `capaEvents` (`createCapa`, `closeCapa`), `returnNoteEvents` (`createNote`) | Customer face only. A call with no `membershipId` emits nothing; generating zero tasks emits nothing |
| `inventory.emitter.ts` | `facilitiesEvents(portal)`, `inventoryItemEvents(portal)`, `stockEvents(portal)`, `storageEvents(portal)`, `catalogueRequestEvents(portal)` | Built per request from the caller's face ([3.1](#31-emitting-withnotifications--notify)) |
| `logistics.emitter.ts` | `challanEvents` (`issueChallan`, `cancelChallan`), `shipmentEvents` (`OrdersService.addShipmentEvent` → `tracking_updated`; `transitionShipment` → `status_changed`) | Challans are the seller's (vendor face). Shipment updates come from either side of the order; `otherOrgId` / `otherPortal` name the opposite side |
| `payments.emitter.ts` | `paymentEvents` (`verifyCallback` → `payment.verified`), `submissionEvents` (`SubmissionsService.create` → `submission.created`) | Only a payment that ended `captured` emits; `authorized` (provider fetch failed) does not |
| `project.helpers.ts` | `customerActor(ctx)` (null when `membershipId` is null → no event), `vendorActor(ctx)`, `acceptedIds(ids)` (distinct, non-null; empty means the accept only cleared selections → no event) | |

### 5.6 `rules/` — the event's parties and what they're told

A rule states facts only: its `counterparties`, its optional `participants` (omitted = nobody
on the record, so the participants strategies pick nobody), its optional `subject` and its
`render`. It never decides who receives anything.

| File | Holds |
|---|---|
| `define.ts` | `plainRule(rule)` and `contextRule(rule)` — seal a rule's context type inside `prepare` so every rule fits one map; both pass `subject` through (null when the rule has none) |
| `counterparty.ts` | `orgCounterparty(orgId, face)`, `rfqCounterparties(projectId)` |
| `project.helpers.ts` | Shared by sourcing/assembly/fab: `projectTarget`, `quotesTarget`, `loadProjectContext`, `vendorName` (`'A vendor'` fallback), `lines(n)`, `customerCounterparty`, `vendorCounterparty`, `acceptedVendorCounterparties`, and the participant pickers `customerParticipants` (the project's creator), `acceptedVendorParticipants` (forwarder + quoter), `draftParticipants` (the vendor's quoters) |
| `po-pi.rules.ts` | Six rules; each goes to the other side. `po.issued` is plain; the other five are context rules. The responses name the issuer of the answered document as participant, from `findPoPiParticipants`. `poLabel` / `piLabel` fall back to `PO` / `PI` for old agreements |
| `boxbuild.rules.ts` | `project_created` (own team) and `requirements_submitted` (RFQ vendors) are plain. The rest are context rules over `findBoxBuildContext`: drafts stay with the vendor (its quoters as participants); submitted/withdrawn go to the customer (the creator as participant); an accept goes to the accepted vendor (forwarder + quoter); every review and production event goes to the customer with the creator and, when the event names a section, its last editor. Section, status and rework-field labels live here |
| `rfq.rules.ts` | `rfq.sent` context rule to the vendor org |
| `sourcing.rules.ts`, `assembly.rules.ts`, `fab.rules.ts` | Five context rules each |
| `terms.rules.ts` | `terms.created`, own team only |
| `chat.rules.ts` | `chat.message_sent`: loads the project (`findProjectParties`) and the thread's posters (`listThreadPosters`); counterparty is `toOrgId`, or the project's customer when a vendor writes; participants are the thread's posters. The message body is never copied |
| `documents.rules.ts` | `document.shared`: each audience org on its face. The file name is never shown |
| `receiving.rules.ts` | Five plain rules, own team only; `grn.issued` / `grn.cancelled` name the GRN's creator as participant |
| `quality.rules.ts` | Seventeen plain rules, own team only, except `return_note.created`, which also names the vendor org. IQC task events name the task's people as participants; `iqc.task_assigned` names the inspector as its **subject** |
| `inventory.rules.ts` | Own team only; facilities name their manager as participant. `catalogue.request_created` is a context rule that loads the Elecbits org (`findElecbitsOrgId`) and the requester's name, and is dropped where there is no Elecbits org |
| `logistics.rules.ts` | Challans own team only; tracking and status updates to `otherOrgId` on `otherPortal` |
| `payments.rules.ts` | `payment.verified` loads the order (`findOrderParties`) and goes to its seller; `submission.created` goes to the Elecbits org, like a catalogue request |
| `index.ts` | `rules` — the total map `{ [T in NotificationEventType]: RuleEntry }` |

### 5.7 `notifications.catalogue.ts`

`catalogue` — total map of every event type to its `CatalogueEntry`: `category`, `label`,
`description`, `mandatory`, `actorPortal`, `recipientPortals`, `recipients`, `targetKind`,
`emittedBy`. `recipients: { supported, defaults }` is one of the six sets `CROSS_ORG`,
`CROSS_ORG_ON_RECORD`, `BOTH_SIDES`, `OWN_ORG`, `OWN_ORG_ONLY` and `SUBJECT_IN_ORG`
([3.4](#34-who-receives-what-the-recipient-strategies)). Read by `notify()`, the processor, the
settings and recipient policy services/DTOs and the seed. Display flags are not repeated here;
they come from the rule.

`actorPortal` is a single portal, so an event that either face can cause (terms, chat,
documents, inventory, catalogue requests, shipment updates, feedback) records the usual one. The
event's real `actor.portalType` is whatever the caller's face was; `recipientPortals` lists every
face it can land on.

### 5.8 `notifications.processor.service.ts`

| Item | Does |
|---|---|
| `emailJobSchema` | `{ deliveryId?, to, subject, html, text }` — the email queue's message; no `deliveryId` = a fixed address |
| `ruleFor(event)` | Typed lookup into `rules` |
| `applySettings(event, candidates, deps)` | Step 7 of [3.3](#33-processing-processeventevent-deps) |
| `processEvent(event, deps)` | The whole pipeline: reads the event's recipient policy, logs a stale one at warn, runs the strategies, removes the actor on every channel that doesn't use `self`; returns the email jobs |

### 5.9 `notifications.recipients.ts`

| Item | Does |
|---|---|
| `STRATEGIES` | The eight strategies, one function each ([3.4](#34-who-receives-what-the-recipient-strategies)) |
| `strategiesFor(recipients, policy)` | Elecbits' stored choice per channel, else the default; a stored list with an unsupported name falls back to the default for that channel and is reported in `stale`. Also builds `effective` in the platform GET |
| `byMembership(contacts)` | Dedupe |
| `selectRecipients(actor, counterparties, participants, subject, strategies, deps)` | Resolves the counterparties to faces (RFQ → its vendors), runs each channel's strategies → `{ inApp, email }` contact lists. Does not remove the actor; the processor does |

### 5.10 `notifications.settings.policy.ts`

`effectiveChannels(rows, key, { mandatory, org? })` → `{ inApp, email }`. Pure.

### 5.11 `notifications.repository.ts` — the Lambdas' data access

| Method | Tables | Used by |
|---|---|---|
| `saveForEvent({ notifications, deliveries })` | `notifications`, `email_deliveries` (one transaction, `ON CONFLICT DO NOTHING`) | processor |
| `listQueuedDeliveries(eventId)` | `email_deliveries` | processor |
| `findProjectType(projectId)` | `projects` | processor |
| `findBoxBuildContext({ projectId, vendorOrgId, sectionId, selectionId? })` | `boxbuild_projects` ⨝ `organizations`, the vendor org, `boxbuild_sections` (matched within the project), the vendor's `boxbuild_quote_offers`, and the accepted `boxbuild_quote_org_selections` ⨝ `organizations` ⟕ `boxbuild_quote_offers` — all in parallel. Returns the creator, the section's last editor, the vendor's quoters and the accepted vendor with its forwarder and quoter. Null when the project is gone | box build rules |
| `findProjectContext({ projectId, vendorOrgId, selectionIds })` | `projects` ⨝ `organizations`, then the type's detail table, vendor org, and `*_quote_org_selections` ⨝ `organizations` (selections matched within the project). Also the participants: the creator, each accepted quote's forwarder and quoter, and the vendor's quoters on the project. Null for a missing project or a type other than sourcing/assembly/fab | sourcing, assembly, fab, RFQ rules |
| `findProjectParties({ projectId, orgId })` | `projects` ⨝ `organizations`, the type's name table (box build included), and one named org. Null when the project or its name row is gone | chat, documents rules |
| `listThreadPosters(threadId)` | `chat_messages.sender_membership_id`, distinct | chat rule |
| `findOrgName(orgId)` | `organizations` | catalogue request, submission rules |
| `findOrderParties(orderId)` | `orders` ⨝ `organizations` twice (buyer `org_id`, seller `seller_org_id`). Null when the order is gone | payment rule |
| `findElecbitsOrgId()` | `organizations` where `slug = 'elecbits'` (`ELECBITS_ORG_SLUG`). Null where an environment has none | catalogue request, submission rules |
| `findPoPiParticipants(agreementId)` | `po_pi_agreements` (`issued_by_membership_id`, `pi_issued_by_membership_id`); both null when the agreement is gone | PO/PI rules |
| `findRecipientPolicy(eventType)` | `notification_recipient_policies`, one row by PK | processor |
| `listPlatformSettings({ category, eventType })` | `platform_notification_settings` (rows for that type or `'*'`, every portal) | `notify()`, processor |
| `listOrgSettings(orgIds)` | `org_notification_settings` | processor |
| `listRfqVendorOrgIds(projectId)` | `rfq_recipients` ⨝ `org_relationships` (status `active`) | `selectRecipients` |
| `listOrgMembers(orgId, face)` | `memberships` ⨝ `users` (active) | `*.everyone` |
| `listOrgOwners(orgId, face)` | same + owner role | `*.owner` |
| `listActiveContacts(ids, faces)` | same, by id, kept only on one of `faces` | `*.participants`, `subject`, `self` |
| `claimDelivery(id, leaseSeconds)` | `email_deliveries` | email Lambda |
| `markSent(id, sesMessageId)`, `markFailed(id, error)`, `releaseDelivery(id, error)` | `email_deliveries` | email Lambda |

`activeContacts(db, where)` (module level) is the one select every recipient lookup goes
through, so "reachable" (active user) is decided once. `listQuoters` (module level) finds who in
one vendor priced a project; sourcing offers hang off BOM lines, so that type joins up through
`bom_quote_lines` → `bom_line_items`.

Some participants never touch this repository: the GRN's creator, an IQC task's people and a
facility's manager arrive on the event payload, because the service already returned them.

### 5.12 `notifications.email.ts` and `notifications.email.service.ts`

| Item | Does |
|---|---|
| `emailLayout({ subject, lines, action })` | The one email layout: each line a paragraph (HTML-escaped), then "Sign in at `<APP_URL>` and `<action>`." Links only to the app's front door, so a forwarded email grants nothing |
| `deliverEmail(job, deps)` | [3.6](#36-sending-email-deliveremailjob-deps) |

### 5.13 Inbox files

| File | Holds |
|---|---|
| `notifications.inbox.routes.ts` | Router (`mergeParams`), `authenticate` + `loadMembership`, four routes, each behind its `checkPermission` ([4.1](#41-inbox--own-inbox-only)) |
| `notifications.inbox.controller.ts` | `service(req)` composition root, `ownerOf(req)` → `{ membershipId, orgId }` from `req.membership`, one handler per route |
| `notifications.inbox.service.ts` | `list` (IST day bounds, page + count in parallel), `unreadCount`, `markRead`, `markAllRead` |
| `notifications.inbox.repository.ts` | `list`, `count`, `markRead`, `markAllRead`; helpers `ownedBy`, `likePattern`, `matching` (shared by page and count so they agree) |
| `notifications.inbox.schema.ts` | `inboxListQuerySchema`, `markReadSchema`, `notificationItemSchema`, `notificationListSchema`, `unreadCountSchema`, `markReadResultSchema`, `INBOX_SORTS` |
| `notifications.inbox.dto.ts` | `toNotificationItem(row)` |
| `notifications.inbox.docs.ts` | `registerNotificationsDocs` — inbox paths per portal in `INBOX_PORTALS`, plus the settings docs |

### 5.14 Settings files

| File | Holds |
|---|---|
| `notifications.settings.routes.ts` | `notificationSettingsRoutes` (org; PATCH owner-only), `platformNotificationSettingsRoutes` (platform; PATCH owner-only) |
| `notifications.settings.controller.ts` | `faceOf(req)`, four handlers |
| `notifications.settings.service.ts` | `getForOrg`, `updateForOrg` (merges with current), `getForPlatform`, `updateForPlatform` (validation in [4.3](#43-platform-settings)) |
| `notifications.settings.repository.ts` | `findOrgSwitch`, `saveOrgSwitch`, `listPlatformRows`, `applyPlatformChanges` (one transaction). All-on switches are deleted |
| `notifications.settings.dto.ts` | `toOrgNotificationSettings(row)`, `toPlatformNotificationSettings(rows)` |
| `notifications.settings.schema.ts` | Org and platform request/response schemas |
| `notifications.settings.docs.ts` | Swagger for the org routes (per portal) and the platform routes |

### 5.15 Recipient policy files

The platform API over `notification_recipient_policies` ([4.4](#44-platform-recipient-policies)).

| File | Holds |
|---|---|
| `notifications.recipient-policies.routes.ts` | `platformRecipientPoliciesRoutes`: `authenticate` + `loadPlatformMembership`; PATCH adds `requireOwner` and `validateBody` |
| `notifications.recipient-policies.controller.ts` | `service(req)` composition root, `get`, `update` (passes the caller's membership for the audit) |
| `notifications.recipient-policies.service.ts` | `get`; `update` checks every change against the catalogue (`NOTIFICATION_EVENT_UNKNOWN`, `NOTIFICATION_STRATEGY_UNSUPPORTED`) before writing, then logs the change at info |
| `notifications.recipient-policies.repository.ts` | `listPolicies`, `applyChanges` (one transaction: upsert the named channels, then delete the row if both are back on the default). API only, so the writes never ship in a Lambda |
| `notifications.recipient-policies.dto.ts` | `toRecipientPolicies(rows)` — every category and event with `recipientPortals`, `supported`, `default`, `selected` and `effective` (through `strategiesFor`) |
| `notifications.recipient-policies.schema.ts` | `updateRecipientPoliciesSchema` (each list at most `RECIPIENT_STRATEGIES.length`), `recipientPoliciesSchema` |
| `notifications.recipient-policies.docs.ts` | `registerRecipientPoliciesDocs`, called from `registerNotificationsDocs` |

### 5.16 `notifications.types.ts` and `notifications.constants.ts`

**Types** (every one is type-only; schema-derived types are `z.infer`):

| Group | Types |
|---|---|
| Events | `EventActor`, `PoPiEventPayload`, `NotificationEvent`, `NotificationEventType`, `EventOf<T>`, `NotifyInput` |
| Emitting | `EventMap<S>`, `AnyAsyncMethod`, `AnyMapper` |
| Rules | `Counterparty`, `Participants`, `NotificationTarget`, `EmailContent`, `RenderedNotification`, `RuleFlags`, `Rule` (with optional `subject`), `ContextRule`, `PreparedNotification` (with `subject`), `RuleEntry`, `ContextReader`, `OrgRef`, `BoxBuildContext`, `ProjectContext`, `ProjectParties`, `OrderParties` |
| Rule keys per domain | `PoPiEventType`, `BoxBuildEventType`, `RfqEventType`, `SourcingEventType`, `AssemblyEventType`, `FabEventType`, `TermsEventType`, `ChatEventType`, `DocumentEventType`, `ReceivingEventType` (`inward.*`, `grn.*`), `QualityEventType` (`iqc.*`, `ncr.*`, `capa.*`, `return_note.*`), `InventoryEventType` (`facility.*`, `inventory.*`, `stock.*`, `storage.*`, `catalogue.*`), `LogisticsEventType`, `PaymentEventType` (`payment.*`, `submission.*`) |
| Catalogue | `NotificationCategory`, `EmittingEndpoint`, `CatalogueEntry` |
| Settings | `SettingKey`, `SettingSwitch`, `OrgSwitch`, `Channels`, `OrgFace`, request/response types |
| Recipients | `RecipientStrategy`, `ChannelStrategies`, `RecipientPolicy`, `StoredRecipientPolicy`, `RecipientPolicies`, `UpdateRecipientPoliciesInput` |
| Lambdas | `RecipientContact`, `Channel`, `QueuedDelivery`, `EmailJob`, `ProcessorDeps`, `DeliveryOutcome`, `EmailDeps` |
| Inbox | `InboxOwner`, `InboxListQuery`, `MarkReadInput`, `NotificationItem`, `NotificationList`, `UnreadCount`, `MarkReadResult` |

**Constants**

| Constant | Value / purpose |
|---|---|
| `EVENT_ENVELOPE_VERSION` | `1`. Bump only for a change existing consumers can't read |
| `NOTIFICATION_CATEGORIES` | The 16 categories, in settings-screen order |
| `NOTIFICATION_CATEGORY_LABELS` | Their display names |
| `SETTING_ANY` | `'*'` |
| `RECIPIENT_STRATEGIES` | The eight strategy names. Adding one means a function in `STRATEGIES` and a label; no migration |
| `RECIPIENT_STRATEGY_LABELS` | Each strategy's label and description, for the platform screen |
| `EMAIL_LEASE_SECONDS` | `60` — longer than the email Lambda's timeout, shorter than the redelivery |
| `EMAIL_MAX_ATTEMPTS` | `5` |
| `PERMANENT_SES_ERRORS` | SES errors a retry can't fix |
| `INBOX_PORTALS` | `['customer', 'vendor']` |

`ELECBITS_ORG_SLUG` (`'elecbits'`) lives in `src/shared/constants/constants.ts`.

---

## 6. Code outside the module

| File | Role |
|---|---|
| `src/lambdas/notification-processor/handler.ts` | SQS handler for the events queue: parse + Zod per record (poison → log and ack), `processEvent`, `sendMessageBatch` to `NOTIF_EMAIL_QUEUE_URL`, partial-batch failures. Records one at a time (one DB connection) |
| `src/lambdas/notification-email/handler.ts` | SQS handler for the email queue: parse + Zod, `deliverEmail`, logs the outcome, only `retry` / thrown errors go in `batchItemFailures` |
| `src/lambdas/shared/bootstrap.ts` | Per-container `db` (`max: 1` connection) and `logger` |
| `src/shared/sqs.ts` | `sendMessage`, `sendMessageBatch` (chunks of 10, throws on any failed entry). Client with 3 s connect / 5 s request timeouts so `notify()` can't hang a request |
| `src/shared/email.ts` | `sendEmail` (SES); re-exports `escapeHtml` from `src/shared/html.ts` |
| `src/config/env.ts` | `env.notifications.{ eventsQueueUrl, emailQueueUrl, sqsRegion }`, `env.appUrl` |
| `src/scripts/seed-notification-events.ts` | `npm run db:seed-notification-events` ([8.3](#83-the-seed)) |
| `src/routes/customer/index.ts`, `src/routes/vendor/index.ts` | Mount `/notifications` and `/notification-settings` under `orgs/:orgId` |
| `src/routes/platform/index.ts` | Mounts `/notification-settings` and `/notification-recipient-policies` |
| `src/docs/openapi.ts` | Calls `registerNotificationsDocs` |
| `src/shared/constants/permissions.ts` | The four inbox permissions |
| Controllers that wrap services | Projects and quotes: `po-pi.controller.ts`, `rfq.controller.ts`, `sourcing.controller.ts`, `sourcing.vendor-quotes.controller.ts`, `assembly.controller.ts`, `assembly.quotes.controller.ts`, `fab.controller.ts`, `fab.quote.controller.ts`, `boxbuild.controller.ts`, `boxbuild.quotes.controller.ts`, `boxbuild.reviews.controller.ts`, `boxbuild.production.controller.ts`. Collaboration: `chat.controller.ts`, `documents.controller.ts`, `org-terms.controller.ts`, `submissions.controller.ts`. Receiving and quality: `inward.controller.ts`, `grn.controller.ts`, `iqc.controller.ts`, `ncr.controller.ts`, `ncr.return-note.controller.ts`, `capa.controller.ts`. Inventory: `facilities.controller.ts`, `storage.controller.ts`, `inventory.controller.ts`, `stock.controller.ts`, `catalogue-request.controller.ts`. Orders: `orders.controller.ts` (challans and shipments), `payment.controller.ts` |

---

## 7. Flows

### 7.1 A PO is accepted

```text
Vendor  POST /vendor/orgs/V/po/projects/P/po-response { action: "accept" }
  po-pi.controller → withNotifications(PoPiService).respondToPo(...)
    → agreement updated and re-read, 200 to the vendor
    → mapper → { type: po.accepted, actor: vendor m-42, payload: agreement }
    → notify() → SQS notif-events
λ processor
    po.accepted → counterparty: customer org C, customer face
                  participants: the PO issuer (findPoPiParticipants)
    strategies: no stored choice → in-app counterparty.everyone, email counterparty.owner
    inApp = all active members of C/customer, email = C's owner, minus m-42
    settings: platform purchasing/customer rows + C/customer switch
    save inbox rows + delivery row → queue 1 email job
λ email
    claim → SES → sent
Customer members  bell polls unread-count → 1; open → row links to the project's PO & PI tab
```

### 7.2 A vendor forwards some quote lines and withdraws others

`PUT /vendor/orgs/V/sourcing/projects/P/quotes/selection` →
`setForwardedOffersAsVendor` returns `{ forwarded: 3, withdrawn: 1 }` → two events,
`sourcing.quote_submitted` (lineCount 3) and `sourcing.quote_withdrawn` (lineCount 1). Each is a
context rule: the processor loads the project name and the customer and vendor names, and both go
to the customer org. Submitted has its own email; withdrawn emails the fallback (title + body).

### 7.3 A customer creates a sourcing project

`POST /customer/orgs/C/sourcing/projects` → `createProject` →
`sourcing.project_created` (the same for assembly, fab and box build, through one shared rule in
`rules/project-created.ts`). It has no counterparty: the creator gets the confirmation email
(`self`), their teammates hear in-app, and the event's `fixed_emails` get the new-project alert.
The project is shared with the sourcing vendor in the same transaction (internally, so no
`rfq.sent`), and the vendor is not notified of it. A create with no human creator
(`membershipId` null) emits nothing.

### 7.4 An inspection task is assigned

```text
Customer QC lead m-1  POST /customer/orgs/C/iqc/tasks/T/assign { assignedInspectorMembershipId: m-7 }
  → iqcEvents.assignTask → { type: iqc.task_assigned, actor: m-1,
                             payload.people: { inspector: m-7, inspectedBy: null, approvedBy: null } }
λ processor
    rule: no counterparty; participants (myOrg): m-7; subject: m-7
    strategies (SUBJECT_IN_ORG default): in-app subject + myOrg.owner, email subject
    inApp = m-7 and C's owner, email = m-7, minus m-1
```

The next task events (`inspection_started`, `results_submitted`, `task_approved` …) are
`OWN_ORG`: they go to the whole customer team in-app by default, and Elecbits can narrow them to
the task's people with `myOrg.participants`.

### 7.5 A customer sends feedback

`POST /customer/orgs/C/submissions` → `submission.created`. The rule loads the Elecbits org
(`findElecbitsOrgId`) and C's name, and names Elecbits on its vendor face as counterparty, so the
default reaches every Elecbits vendor-face member in-app and its owner by email. In an
environment with no `elecbits` org the event is dropped.

### 7.6 Elecbits switches a category off

```text
Platform owner  PATCH /platform/notification-settings
                { settings: [{ portalType: "customer", category: "boxbuild",
                               eventType: "*", inApp: true, email: false }] }
  → validated → upserted → returns the new view
Next boxbuild.* event to customers: notify() sends it (in-app is still on);
  the processor drops email for every customer recipient.
Switching both channels off: notify() drops customer-only boxbuild events before SQS.
```

### 7.7 An org owner turns email off

`PATCH /customer/orgs/C/notification-settings { email: false }` → row
`(C, customer, in_app=true, email=false)`. From the next event, C's customer-face members get no
emails; in-app continues. C's vendor face, if any, is unaffected.

### 7.8 Elecbits changes who receives an event

```text
Platform owner  PATCH /platform/notification-recipient-policies
                { policies: [{ eventType: "po.accepted",
                               inApp: ["counterparty.participants", "counterparty.owner"] }] }
  → checked against the catalogue → upserted (email left as it was) → returns the new view
Next po.accepted: in-app goes to whoever issued the PO plus the customer's owner;
  email still uses its default, counterparty.owner.
{ eventType: "po.accepted", inApp: null, email: null } → the row is deleted, defaults again.
```

### 7.9 Reading the inbox

```text
GET  /customer/orgs/C/notifications/unread-count      → { unreadCount: 2 }   (polled)
GET  /customer/orgs/C/notifications?limit=20           → page + total
POST /customer/orgs/C/notifications/read { ids: [n1] } → { updated: 1, unreadCount: 1 }
POST /customer/orgs/C/notifications/read-all           → { updated: 1, unreadCount: 0 }
```

---

## 8. The catalogue: events, categories, seed, adding an event

### 8.1 Categories

`NOTIFICATION_CATEGORIES`, in settings-screen order. Thirteen have events; `network`, `team` and
`account` have none yet.

| Category | Label | Events |
|---|---|---|
| `sourcing` | Component Sourcing | 5 |
| `assembly` | PCB Assembly | 5 |
| `fab` | PCB Fabrication | 5 |
| `boxbuild` | Box Build | 19 |
| `rfq` | RFQs | 1 |
| `purchasing` | Purchase Orders & Proforma Invoices | 7 (PO/PI and `terms.created`) |
| `payments` | Payments | 1 |
| `logistics` | Shipments & Dispatch | 4 |
| `receiving` | Receiving & GRNs | 5 |
| `quality` | Quality (IQC, NCR, CAPA) | 17 |
| `inventory` | Inventory & Storage | 7 (including `catalogue.request_created`) |
| `messages` | Project Messages | 2 (`chat.message_sent`, `submission.created`) |
| `documents` | Shared Documents | 1 |
| `network`, `team`, `account` | Partners & Invites; Team & Access; Account & Security | 0 |

### 8.2 Every event

79 events, generated from `notifications.catalogue.ts` and `rules/`. None is mandatory, and every
one has `hasHyperlink: true` except `iqc.checklist_deleted` (the checklist is gone).

- **Actor → counterparty** is the face that acts and the org(s) the rule names on the other side.
  "none (own team)" means the rule names no counterparty, so only the `myOrg.*` and `subject`
  strategies reach anyone. "+ own team" means the event's default (`BOTH_SIDES`) also reaches the
  actor's own org.
- **Recipient set** is the event's supported strategies and defaults ([3.4](#34-who-receives-what-the-recipient-strategies)).
- **Email** says whether the rule has its own email; "fallback" means the processor emails the
  in-app title and body.
- `C` = `/customer/orgs/{orgId}`, `V` = `/vendor/orgs/{orgId}`. `/orgs/{orgId}/catalogue-requests`
  is mounted on the neutral router, outside both portal trees.
- The catalogue still lists `/component-sourcing/...` paths for the sourcing events, but that mount
  was removed from the customer, vendor and platform routers; only `/sourcing/...` emits today
  ([11](#11-known-limits)).

**Purchasing** (7)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `po.issued` | customer → vendor org | `CROSS_ORG` | `po_pi_agreement` | info | own | `POST C/po/projects/{projectId}` |
| `po.accepted` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `po_pi_agreement` | success | own | `POST V/po/projects/{projectId}/po-response` |
| `po.rejected` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `po_pi_agreement` | warning | own | `POST V/po/projects/{projectId}/po-response` |
| `pi.issued` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `po_pi_agreement` | info | own | `POST V/po/projects/{projectId}/pi` |
| `pi.accepted` | customer → vendor org | `CROSS_ORG_ON_RECORD` | `po_pi_agreement` | success | own | `POST C/po/projects/{projectId}/pi-response` |
| `pi.rejected` | customer → vendor org | `CROSS_ORG_ON_RECORD` | `po_pi_agreement` | warning | own | `POST C/po/projects/{projectId}/pi-response` |
| `terms.created` | customer or vendor → none (own team) | `OWN_ORG_ONLY` | `org_terms` | info | fallback | `POST C/terms`<br>`POST V/terms` |
| `account.signed_up` | the new owner → none (themselves) | `SELF_ONLY` | `org` | info | own (welcome; alert to fixed addresses, "client" or "vendor") | `POST /customer/auth/confirm`<br>`POST /vendor/auth/confirm` |

**Box build** (19)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `boxbuild.requirements_submitted` | customer → every active RFQ vendor | `CROSS_ORG` | `boxbuild_review` | info | own | `POST C/boxbuild/projects/{projectId}/submit-requirements` |
| `boxbuild.section_approved` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_review` | success | fallback | `POST V/boxbuild/projects/{projectId}/sections/{sectionId}/approve` |
| `boxbuild.all_sections_approved` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_review` | success | own | `POST V/boxbuild/projects/{projectId}/review/approve-all` |
| `boxbuild.section_rejected` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_review` | warning | own | `POST V/boxbuild/projects/{projectId}/sections/{sectionId}/reject` |
| `boxbuild.section_changes_requested` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_review` | warning | own | `POST V/boxbuild/projects/{projectId}/sections/{sectionId}/request-changes` |
| `boxbuild.all_sections_sent_back` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_review` | warning | own | `POST V/boxbuild/projects/{projectId}/review/send-all-back` |
| `boxbuild.stage_started` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_production` | info | fallback | `POST V/boxbuild/projects/{projectId}/production/stages/{stage}/start` |
| `boxbuild.stage_completed` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_production` | success | own | `POST V/boxbuild/projects/{projectId}/production/stages/{stage}/complete` |
| `boxbuild.stage_status_set` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_production` | info | fallback | `PUT V/boxbuild/projects/{projectId}/production/stages/{stage}/status` |
| `boxbuild.rework_updated` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_production` | info | fallback | `PATCH V/boxbuild/projects/{projectId}/production/rework/{ticketId}` |
| `boxbuild.project_created` | customer → none (own team) | `PROJECT_CREATED` | `project` | info | own (confirmation; alert to fixed addresses) | `POST C/boxbuild/projects` |
| `boxbuild.quote_drafted` | vendor → none (own team) | `OWN_ORG` | `project_quotes` | info | fallback | `POST V/boxbuild/projects/{projectId}/quotes` |
| `boxbuild.quote_submitted` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | info | own | `PUT V/boxbuild/projects/{projectId}/quotes/selection` |
| `boxbuild.quote_withdrawn` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | warning | fallback | `PUT V/boxbuild/projects/{projectId}/quotes/selection` |
| `boxbuild.quote_accepted` | customer → the accepted vendor org | `CROSS_ORG_ON_RECORD` | `project_quotes` | success | own | `PUT C/boxbuild/projects/{projectId}/quotes/selection` |
| `boxbuild.section_reset` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_review` | info | fallback | `POST V/boxbuild/projects/{projectId}/sections/{sectionId}/reset` |
| `boxbuild.change_request_withdrawn` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_review` | info | fallback | `DELETE V/boxbuild/projects/{projectId}/sections/{sectionId}/change-requests/{requestId}` |
| `boxbuild.run_recorded` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_production` | info | fallback | `POST V/boxbuild/projects/{projectId}/production/units/{unitId}/runs` |
| `boxbuild.media_attached` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `boxbuild_production` | info | fallback | `POST V/boxbuild/projects/{projectId}/production/media` |

**RFQ** (1)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `rfq.sent` | customer → the vendor org (one event per vendor) | `CROSS_ORG` | `project` | info | fallback | `POST C/rfq/projects/{projectId}/recipients` |

**Component sourcing** (5)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `sourcing.project_created` | customer → none (own team) | `PROJECT_CREATED` | `project` | info | own (confirmation; alert to fixed addresses) | `POST C/sourcing/projects`<br>`POST C/component-sourcing/projects` |
| `sourcing.quote_drafted` | vendor → none (own team) | `OWN_ORG` | `project_quotes` | info | fallback | `POST V/sourcing/projects/{projectId}/quotes`<br>`POST V/component-sourcing/projects/{projectId}/quotes` |
| `sourcing.quote_submitted` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | info | own | `PUT V/sourcing/projects/{projectId}/quotes/selection`<br>`PUT V/component-sourcing/projects/{projectId}/quotes/selection` |
| `sourcing.quote_withdrawn` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | warning | fallback | `PUT V/sourcing/projects/{projectId}/quotes/selection`<br>`PUT V/component-sourcing/projects/{projectId}/quotes/selection` |
| `sourcing.quote_accepted` | customer → each accepted vendor org | `CROSS_ORG_ON_RECORD` | `project_quotes` | success | own | `PATCH C/sourcing/projects/{projectId}/selections`<br>`PATCH C/component-sourcing/projects/{projectId}/selections` |

**PCB assembly** (5)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `assembly.project_created` | customer → none (own team) | `PROJECT_CREATED` | `project` | info | own (confirmation; alert to fixed addresses) | `POST C/assembly/projects` |
| `assembly.quote_drafted` | vendor → none (own team) | `OWN_ORG` | `project_quotes` | info | fallback | `POST V/assembly/projects/{projectId}/quotes` |
| `assembly.quote_submitted` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | info | own | `PUT V/assembly/projects/{projectId}/quotes/selection` |
| `assembly.quote_withdrawn` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | warning | fallback | `PUT V/assembly/projects/{projectId}/quotes/selection` |
| `assembly.quote_accepted` | customer → each accepted vendor org | `CROSS_ORG_ON_RECORD` | `project_quotes` | success | own | `PUT C/assembly/projects/{projectId}/quotes/selection` |

**PCB fabrication** (5)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `fab.project_created` | customer → none (own team) | `PROJECT_CREATED` | `project` | info | own (confirmation; alert to fixed addresses) | `POST C/fab/projects` |
| `fab.quote_drafted` | vendor → none (own team) | `OWN_ORG` | `project_quotes` | info | fallback | `POST V/fab/projects/{projectId}/quotes` |
| `fab.quote_submitted` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | info | own | `PUT V/fab/projects/{projectId}/quotes/selection` |
| `fab.quote_withdrawn` | vendor → customer org | `CROSS_ORG_ON_RECORD` | `project_quotes` | warning | fallback | `PUT V/fab/projects/{projectId}/quotes/selection` |
| `fab.quote_accepted` | customer → each accepted vendor org | `CROSS_ORG_ON_RECORD` | `project_quotes` | success | own | `PUT C/fab/projects/{projectId}/quotes/selection` |

**Payments** (1)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `payment.verified` | customer → the order's seller (vendor face) + own team | `BOTH_SIDES` | `order` | success | fallback | `POST C/payments/verify` |

**Logistics** (4)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `shipment.challan_issued` | vendor (seller) → none (own team) | `OWN_ORG_ONLY` | `shipment` | info | fallback | `POST V/orders/{orderId}/shipments/{shipmentId}/challan` |
| `shipment.challan_cancelled` | vendor (seller) → none (own team) | `OWN_ORG_ONLY` | `shipment` | warning | fallback | `POST V/orders/{orderId}/shipments/{shipmentId}/challan/cancel` |
| `shipment.tracking_updated` | either side of the order → the other side | `CROSS_ORG` | `shipment` | info | fallback | `POST V/orders/{orderId}/shipments/{shipmentId}/events` |
| `shipment.status_changed` | either side of the order → the other side + own team | `BOTH_SIDES` | `shipment` | info | fallback | `POST V/orders/{orderId}/shipments/{shipmentId}/transition` |

**Receiving** (5)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `inward.created` | customer → none (own team) | `OWN_ORG_ONLY` | `inward` | info | fallback | `POST C/inwards`<br>`POST C/inwards/from-order/{orderId}` |
| `inward.discrepancy_recorded` | customer → none (own team) | `OWN_ORG_ONLY` | `inward` | warning | fallback | `POST C/inwards/{id}/discrepancies` |
| `grn.created` | customer → none (own team) | `OWN_ORG_ONLY` | `grn` | info | fallback | `POST C/inwards/{id}/grns` |
| `grn.issued` | customer → none (own team) | `OWN_ORG` | `grn` | success | fallback | `POST C/grns/{id}/issue` |
| `grn.cancelled` | customer → none (own team) | `OWN_ORG` | `grn` | warning | fallback | `POST C/grns/{id}/cancel` |

**Quality** (17)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `iqc.tasks_generated` | customer → none (own team) | `OWN_ORG_ONLY` | `grn` | info | fallback | `POST C/iqc/tasks/generate-from-grn` |
| `iqc.task_assigned` | customer → none (own team) | `SUBJECT_IN_ORG` | `iqc_task` | info | fallback | `POST C/iqc/tasks/{id}/assign` |
| `iqc.inspection_started` | customer → none (own team) | `OWN_ORG` | `iqc_task` | info | fallback | `POST C/iqc/tasks/{id}/start` |
| `iqc.results_submitted` | customer → none (own team) | `OWN_ORG` | `iqc_task` | info | fallback | `POST C/iqc/tasks/{id}/submit` |
| `iqc.reinspection_requested` | customer → none (own team) | `OWN_ORG` | `iqc_task` | warning | fallback | `POST C/iqc/tasks/{id}/request-reinspection` |
| `iqc.task_approved` | customer → none (own team) | `OWN_ORG` | `iqc_task` | success | fallback | `POST C/iqc/tasks/{id}/approve` |
| `iqc.task_rejected` | customer → none (own team) | `OWN_ORG` | `iqc_task` | warning | fallback | `POST C/iqc/tasks/{id}/reject` |
| `iqc.lot_putaway` | customer → none (own team) | `OWN_ORG` | `iqc_task` | success | fallback | `POST C/iqc/tasks/{id}/putaway` |
| `iqc.aql_plan_created` | customer → none (own team) | `OWN_ORG_ONLY` | `aql_plan` | info | fallback | `POST C/iqc/aql-plans` |
| `iqc.checklist_published` | customer → none (own team) | `OWN_ORG_ONLY` | `iqc_checklist` | success | fallback | `POST C/iqc/checklists/{id}/publish` |
| `iqc.checklist_deleted` | customer → none (own team) | `OWN_ORG_ONLY` | `iqc_checklist` (no link) | warning | fallback | `DELETE C/iqc/checklists/{id}` |
| `ncr.raised` | customer → none (own team) | `OWN_ORG_ONLY` | `ncr` | warning | fallback | `POST C/ncrs`<br>`POST C/ncrs/from-iqc/{iqcTaskId}` |
| `ncr.disposition_set` | customer → none (own team) | `OWN_ORG_ONLY` | `ncr` | info | fallback | `POST C/ncrs/{id}/disposition` |
| `ncr.closed` | customer → none (own team) | `OWN_ORG_ONLY` | `ncr` | success | fallback | `POST C/ncrs/{id}/close` |
| `capa.raised` | customer → none (own team) | `OWN_ORG_ONLY` | `capa` | info | fallback | `POST C/capas` |
| `capa.closed` | customer → none (own team) | `OWN_ORG_ONLY` | `capa` | success | fallback | `POST C/capas/{id}/close` |
| `return_note.created` | customer → the vendor org (none if the vendor isn't on the platform) + own team | `BOTH_SIDES` | `vendor_return_note` | warning | fallback | `POST C/ncrs/return-notes` |

**Inventory** (7)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `facility.plant_created` | customer or vendor → none (own team) | `OWN_ORG` | `plant` | info | fallback | `POST C/facilities/plants`<br>`POST V/facilities/plants` |
| `facility.warehouse_created` | customer or vendor → none (own team) | `OWN_ORG` | `warehouse` | info | fallback | `POST C/facilities/warehouses`<br>`POST V/facilities/warehouses` |
| `inventory.item_created` | customer or vendor → none (own team) | `OWN_ORG_ONLY` | `inventory_item` | info | fallback | `POST C/inventory/items`<br>`POST V/inventory/items` |
| `stock.added` | customer or vendor → none (own team) | `OWN_ORG_ONLY` | `stock_transaction` | info | fallback | `POST C/stock/add`<br>`POST V/stock/add` |
| `stock.putaway` | customer or vendor → none (own team) | `OWN_ORG_ONLY` | `stock_transaction` | info | fallback | `POST C/stock/putaway`<br>`POST V/stock/putaway` |
| `storage.bin_created` | customer or vendor → none (own team) | `OWN_ORG_ONLY` | `storage_bin` | info | fallback | `POST C/storage/bins`<br>`POST V/storage/bins` |
| `catalogue.request_created` | either side → Elecbits (vendor face) | `CROSS_ORG` | `catalogue_request` | info | fallback | `POST /orgs/{orgId}/catalogue-requests` |

**Messages** (2)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `chat.message_sent` | either side → the other side of the thread | `CROSS_ORG_ON_RECORD` | `project_chat` | info | fallback | `POST C/projects/{projectId}/chat/messages`<br>`POST V/projects/{projectId}/chat/messages` |
| `submission.created` | either side → Elecbits (vendor face) | `CROSS_ORG` | `submission` | info | fallback | `POST C/submissions`<br>`POST V/submissions` |

**Documents** (1)

| Event | Actor → counterparty | Recipient set | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|---|
| `document.shared` | either side → each org the share added, on the face it was shared with | `CROSS_ORG` | `project_documents` | info | fallback | `POST C/documents/{id}/shares`<br>`POST V/documents/{id}/shares` |

`quote_drafted` and the other "own team" events go to the actor's own org: a teammate did
something the rest of the team should know. The actor is removed, so their colleagues hear.

### 8.3 The seed

`npm run db:seed-notification-events` (`src/scripts/seed-notification-events.ts`), one
transaction:

1. Upserts one `notification_event_types` row per catalogue entry, with the rule's
   `notificationType` (default `info`) and `hasHyperlink`.
2. Deletes `notification_event_types` rows whose type code no longer has.
3. Deletes `platform_notification_settings` rows naming those types (`'*'` rows and org switches
   are never touched).

Idempotent; safe on every deploy. Raw `pg` with `jsonb_to_recordset`, like the other seeds.
Nothing at runtime depends on it, so a stale mirror affects only reporting. After this branch
it writes 80 rows.

**Fixed addresses.** `npm run db:seed-notification-recipient-policies`
(`src/scripts/seed-notification-recipient-policies.ts`) loads `data/notification-recipient-policies.json`
— `{ event_type, fixed_emails }` per row — into `notification_recipient_policies.fixed_emails`.
A new row gets null strategies (the code defaults); an existing row only has `fixed_emails`
replaced, so the platform's strategy choices survive every reseed. An empty list is stored as
NULL. Rows the file doesn't name are left alone. The whole load is refused if the file names an
event type the code doesn't have, repeats one, or has an invalid address. Today it holds the four
`*.project_created` events and `account.signed_up`, with the team their new-project and new-signup
alerts go to. Without it, those alerts reach nobody.

### 8.4 Adding an event

1. **Event.** Add `defineEvent('<domain>.<what>', payloadSchema)` to
   `events/<domain>.events.ts` (new domain: new file, spread it into `events/index.ts`). Carry ids;
   carry names, numbers and the people on the record only when the service already returns them.
2. **Catalogue.** Add the entry to `notifications.catalogue.ts` (category, label, description,
   mandatory, portals, recipient set, target kind, emitting endpoints). It won't compile until
   you do. Pick the set from what the rule will state:

   | The rule names… | Set |
   |---|---|
   | another org, nobody there has worked on the record yet | `CROSS_ORG` |
   | another org, and participants there | `CROSS_ORG_ON_RECORD` |
   | another org, and the actor's own team should hear by default too | `BOTH_SIDES` |
   | no other org, and participants in the actor's org | `OWN_ORG` |
   | no other org and no participants | `OWN_ORG_ONLY` |
   | the one member it is about | `SUBJECT_IN_ORG` |

3. **Rule.** Add a `plainRule` or `contextRule` in `rules/<domain>.rules.ts` (new domain: new file,
   spread into `rules/index.ts`, add a `*EventType` alias in `notifications.types.ts`). Name its
   `counterparties` (`[]` for none), its `participants` if anyone has worked on the record, and its
   `subject` if it is about one member. Set `notificationType` and `hasHyperlink`; give it its own
   `email` or `null` for the fallback. Needs facts the payload lacks → add a reader method to
   `notifications.repository.ts` and to `ContextReader` / `ProcessorDeps`. To reach Elecbits, load
   `findElecbitsOrgId()` and name it on the vendor face.
4. **Emitter.** Map the service method in `emitters/<domain>.emitter.ts` and make sure the
   controller wraps the service with `withNotifications`. Return `null` when nothing should be
   announced (no member, nothing changed). A route mounted on both faces builds its map per request
   from `req.membership.portalType`.
5. **Frontend.** If the `target.kind` is new, map it in the frontend's
   `src/utils/notificationTarget.ts`, or the row renders without a link.
6. **Deploy.** Build and update both Lambdas (they hold the rules and the Zod union), deploy the
   API, run `npm run db:seed-notification-events` (and `db:seed-notification-recipient-policies`
   if the event has fixed addresses in `data/notification-recipient-policies.json`). Deploy the processor **before or with** the
   API: an unknown `type` is a poison message to an old processor and is dropped.

A new category is one line in `NOTIFICATION_CATEGORIES` plus its label.

---

## 9. Infrastructure and configuration

### 9.1 Environment

| Var | Where | Meaning |
|---|---|---|
| `NOTIF_EVENTS_QUEUE_URL` | API | Where `notify()` sends. Unset → events are only logged (dev/tests) |
| `NOTIF_EMAIL_QUEUE_URL` | processor Lambda | Where email jobs go. Unset while jobs exist → the record fails and is retried |
| `SQS_REGION` | both | Defaults to `COGNITO_REGION` |
| `SES_FROM_EMAIL`, `SES_REGION` | email Lambda | SES sender and region |
| `APP_URL` | processor Lambda | The link in every email |
| `PG*`, `PGSSL`, `NODE_ENV=production`, Cognito vars | both Lambdas | DB access; `env.ts` still requires the Cognito vars |

### 9.2 AWS resources (dev, created by hand)

| Resource | Settings |
|---|---|
| SQS `notif-events-dev` | Standard. Visibility 180 s. Redrive to `notif-events-dlq-dev` after 5 receives |
| SQS `notif-email-dev` | Standard. Visibility 90 s. Redrive to `notif-email-dlq-dev` after 5 receives |
| λ `notification-processor-dev` | 512 MB, 30 s. Trigger: batch 10, max concurrency 2, report batch item failures |
| λ `notification-email-dev` | 256 MB, 15 s. Trigger: batch 5, max concurrency 2, report batch item failures. Batch size and concurrency keep the send rate within SES limits |
| Roles | Processor: basic + SQS execution + `sqs:SendMessage` on the email queue. Email: basic + SQS execution + `ses:SendEmail`. API identity: `sqs:SendMessage` on the events queue |

"Report batch item failures" must be on for both triggers, or one failed record retries the whole
batch.

### 9.3 Building and deploying the Lambdas

```text
npm run build:lambdas
aws lambda update-function-code --function-name notification-processor-dev --zip-file fileb://dist-lambda/notification-processor.zip
aws lambda update-function-code --function-name notification-email-dev     --zip-file fileb://dist-lambda/notification-email.zip
```

The 47 events added on this branch are new `type`s to a processor built before it, so the
processor must be redeployed with (or before) the API that emits them.

---

## 10. Frontend

`xor-enterprise-frontend-demo`:

| Piece | Where | Does |
|---|---|---|
| API | `src/services/api/notifications.api.service.ts` | `list`, `unreadCount`, `markRead`, `markAllRead` per portal tree. 403s don't take over the page (`skipPagePermissionDenied`) |
| API | `src/services/api/platformNotificationSettings.api.service.ts` | Platform settings GET/PATCH |
| API | `src/services/api/platformNotificationRecipients.api.service.ts` | Platform recipient policies GET/PATCH |
| Hooks | `src/hooks/Common/notifications/query/` | `useNotifications`, `useNotificationsFeed`, `useNotificationUnreadCount` (polls every 60 s), `useInboxUnreadTotal` (sum of both inboxes in the admin console) |
| Hooks | `src/hooks/Common/notifications/mutation/` | `useMarkNotificationsRead`, `useMarkAllNotificationsRead` |
| Hooks | `src/hooks/Common/notifications/useOpenNotification.ts` | Marks a row read when opened (fire-and-forget); the row link opens in a new tab |
| Hooks | `src/hooks/Platform/notificationSettings/` | Platform settings query and mutation |
| Hooks | `src/hooks/Platform/notificationRecipients/` | `useNotificationRecipientPolicies`, `useUpdateNotificationRecipientPolicies` (writes the PATCH response straight into the cache) |
| Bell | `src/components/Common/Header/NotificationsMenu.component.tsx` | Badge and dropdown |
| Inbox | `src/components/Common/Notifications/` | `NotificationsInbox`, `NotificationRow`; pages under `src/pages/{Customer,Vendor,Admin}/Notifications/` (the admin console shows customer and vendor inboxes as tabs) |
| Settings | `src/pages/Platform/NotificationSettings/`, `src/components/Platform/NotificationSettings/` | `/platform/notification-settings`, two tabs. **On or off**: Elecbits' category and event switches. **Who gets them** (`?tab=recipients`): per notification, the supported strategies as toggles for in-app and email, grouped by side; each toggle saves that channel straight away, "Use default" sends `null`, and a channel's last strategy can't be turned off. A Customer/Vendor switch above both tabs (`?portal=vendor`) filters by `recipientPortals`. Only the platform owner can edit |
| Links | `src/utils/notificationTarget.ts` | `getNotificationHref(portal, item, scope)` — maps `target.kind` to a route on the reader's portal |

`getNotificationHref` maps only `po_pi_agreement` today. Every other kind renders as plain text
even though the backend sends `hasHyperlink: true`. The kinds the backend sends:

| `target.kind` | `id` | `projectId` |
|---|---|---|
| `po_pi_agreement` | agreement | yes |
| `project`, `project_quotes`, `boxbuild_review`, `boxbuild_production` | project | yes |
| `project_chat` | thread | yes |
| `project_documents` | document | yes |
| `shipment` | shipment | on tracking/status updates when the order has a project; not on challans |
| `vendor_return_note` | return note | when the note has a project |
| `org_terms`, `inward`, `grn`, `iqc_task`, `aql_plan`, `iqc_checklist`, `ncr`, `capa`, `plant`, `warehouse`, `inventory_item`, `stock_transaction`, `storage_bin`, `catalogue_request`, `order`, `submission` | that record | no |

The frontend has not caught up with the two new strategies: its `RecipientStrategy` type
(`src/types/services/api/platformNotificationRecipients.api.type.ts`) still lists only the six
original ones, so `subject` and `self` are missing from it.

The org-level notification switch (`/notification-settings` on the customer and vendor trees) has
no screen in the frontend yet.

---

## 11. Known limits

- **An event can be lost.** If the SQS send fails after the action committed, the notification
  never happens. It is logged at error with the full event for manual replay; there is no outbox.
- **Email reaches only owners** by default (`counterparty.owner` / `myOrg.owner`), while in-app
  reaches every member of the face. The exception is `iqc.task_assigned`, which emails the
  assignee. Elecbits can change any of it per event; permissions are never used to pick
  recipients.
- **Participants can reach nobody.** The `*.participants` and `subject` strategies have no
  fallback: if everyone on the record has left, a channel using only them sends nothing.
- **Participant queries are not tested against a real database yet**, nor is the recipient
  policy upsert-then-delete.
- **`boxbuild_sections.updated_by_membership_id` is assumed to be the customer's editor.** Vendor
  edits live in `boxbuild_section_vendor_specs`; the box build code that writes the column hasn't
  been traced.
- **`self` exists but no event offers it.** It waits for `account.*` events. `member.removed`
  (a `subject` case) and the `network`, `team` and `account` categories have no events yet.
- **Events for Elecbits need an `elecbits` org.** `submission.created` and
  `catalogue.request_created` are dropped in an environment without one.
- **The catalogue lists dead `/component-sourcing` paths.** `SOURCING_MOUNTS` in
  `notifications.catalogue.ts` still names both mounts, so `emitted_by` in the mirror and the
  docs above carry a route that no longer exists. The events themselves are unaffected.
- **`actorPortal` is one value per event**, while several events can be caused from either face
  ([5.7](#57-notificationscataloguets)). It is only descriptive; nothing routes on it.
- **Most notifications have no link in the UI.** Only `po_pi_agreement` is mapped in the frontend.
- **No org settings screen.** The API exists; the frontend doesn't call it.
- **Names in context rules are read at processing time**, not at action time. Payloads that carry
  their names (PO/PI, box build creation and submission, receiving, quality, logistics) freeze
  them; the rest show a rename made before processing.
- **The catalogue mirror is manual.** `notification_event_types` is current only after
  `db:seed-notification-events` runs.
- **Deploy order matters.** An API emitting an event type the deployed processor doesn't know is
  dropped as poison.
- **No retention.** `notifications` and `email_deliveries` grow without a cleanup job.
- **Offset paging.** A notification arriving while someone reads page 2 shifts rows by one.
- **No platform inbox.** No rule notifies platform staff; `INBOX_PORTALS` excludes `platform`.
  Elecbits hears as a vendor org instead.
- **AWS resources are created by hand**, with no IaC, DLQ alarms or CI deploy yet.

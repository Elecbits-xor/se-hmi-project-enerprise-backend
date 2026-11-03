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

When something happens that another party has to know about (a PO is issued, a quote is sent,
a box build section is rejected), the API announces it as an **event**. Everything after that
runs in the background, outside the request:

```text
API request
  service method succeeds
    → withNotifications (wraps the service)
      → notify(): stamp + validate + platform check → SQS  notif-events
                                                            │
λ notification-processor                                    ▼
  rule (counterparties + participants) → recipient strategies → minus actor → render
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
| **Rule** | Per event type, facts only: the **counterparties** (the org(s) on the other side of the actor), the **participants** (who worked on the record, per side) and what they are told (title, body, link, email) | `po.accepted` → counterparty: the customer org; participant: the PO issuer; "Volt accepted purchase order PO-0042" |
| **Recipient strategies** | Per channel, which members are eligible: everyone, the owner or the participants, of the counterparty or of the actor's own org. Fixed in code; Elecbits picks which ones each notification uses | default in-app `counterparty.everyone`; email `counterparty.owner` |
| **Settings** | Switches that turn channels off: Elecbits per category/event and portal, an org per face | Email off for `purchasing` on the customer portal |
| **Channels** | In-app (a `notifications` row) and email (an `email_deliveries` row sent through SES) | |

### 1.2 Rules that shape everything

- **The request never waits for or fails on a notification.** `notify()` runs after the action
  has committed, never throws, and sending to SQS is the only work it does inline. A lost event
  costs a missing notification; it never tells the user an action failed that succeeded.
- **Services don't know about notifications.** A controller wraps its service with
  `withNotifications(service, eventMap)`. The event map (`emitters/<module>.emitter.ts`) turns a
  method's arguments and result into events. A method that throws emits nothing.
- **Events describe facts; rules decide who hears.** Recipients are never put on the event.
- **Rules state facts; strategies pick people.** A rule says "the customer org on its customer
  face is the counterparty, and the PO issuer is a participant there"; the event's recipient
  strategies (`notifications.recipients.ts`) decide which members get it. Changing who gets what
  never touches a rule, emitter or event.
- **Only Elecbits chooses recipients.** Per notification and channel it picks from the
  strategies the event supports (`PATCH /platform/notification-recipient-policies`); with no
  choice stored, the catalogue default applies. Orgs can't change it.
- **Permissions and role names don't pick recipients.** An owner can't be trusted to grant a
  permission and role names are free text, so only recorded facts decide: membership, the one
  owner per face, and who worked on the record.
- **The actor is never notified of their own action.**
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
diagram also shows, in a dashed frame, the tables outside the module that record participants.

![Notifications ER diagram](notifications-er-diagram.png)

### 2.1 The six tables

| Table | Kind | Key | Purpose |
|---|---|---|---|
| `notifications` | Delivery | PK `id`; unique `(event_id, membership_id)`; index `(membership_id, read_at, created_at)` | The in-app inbox, one row per recipient membership per event |
| `email_deliveries` | Delivery | PK `id`; unique `(event_id, membership_id)` | One row per email: idempotency key, send lease, outcome |
| `notification_event_types` | Catalogue mirror | PK `event_type` | Every event type, written only by the seed; nothing at runtime reads it |
| `platform_notification_settings` | Settings | PK `(portal_type, category, event_type)` | Elecbits' off-switches; `event_type = '*'` means the whole category |
| `org_notification_settings` | Settings | PK `(org_id, portal_type)` | An org face's off-switch per channel |
| `notification_recipient_policies` | Recipient choice | PK `event_type` | Elecbits' recipient strategies per notification, `in_app_strategies` / `email_strategies` (`text[]`, NULL = default). Only overrides are stored |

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
                                                 *_quote_offers   (read only)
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
| `0188_add-notification-settings` | Tables `notification_event_types`, `org_notification_settings`, `platform_notification_settings` |
| `0189_platform-notification-settings-portal` | Added `platform_notification_settings.portal_type` and moved its PK to `(portal_type, category, event_type)` |
| `0190_add-notification-recipient-policies` | Table `notification_recipient_policies` and its FK to `memberships` |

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
god-mode creates), stays silent. Code with no service method to hang an event on can call
`notifier.notify()` directly; nothing does today.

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

`type` discriminates the union, so `payload` is typed per event. PO/PI and
`boxbuild.requirements_submitted` payloads carry names (they are frozen as the caller saw them);
every other payload carries ids only, because those services return no names and emitters may
not read the database. The processor loads the names.

### 3.3 Processing: `processEvent(event, deps)`

`notifications.processor.service.ts`, run by the processor Lambda for each SQS record.

1. **Rule.** `rules[event.type].prepare(event, repo)`.
   - A **plain rule** needs only the payload.
   - A **context rule** first loads facts through the repository (`findProjectContext`,
     `findBoxBuildContext` or `findPoPiParticipants`). If the project is gone it returns null →
     the event is acknowledged and dropped; no retry can bring it back. (A gone PO/PI agreement
     only leaves the participants unknown.)
   - Returns the **counterparties**, the **participants** and a deferred `render`. It never
     says who receives anything.
2. **Strategies.** `findRecipientPolicy(event.type)` reads Elecbits' choice (one read by
   primary key), and `strategiesFor(catalogue entry, row)` turns it into each channel's list:
   no row or a NULL channel → the default; every stored name supported → the stored list; any
   name unsupported → the default for that channel, and a `warn` log.
3. **Recipients.** `selectRecipients(actor, counterparties, participants, strategies, deps)`:
   - an `org` counterparty is that org face; an `rfqRecipients` counterparty becomes the vendor
     face of every vendor from `listRfqVendorOrgIds(projectId)` (relationship still `active`);
   - each channel runs its strategies ([3.4](#34-who-receives-what-the-recipient-strategies))
     and combines them, deduplicated by membership; only active users are ever returned.
4. **Minus the actor** on both channels. Nobody left → done.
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

- A channel can use **several** strategies; their results are combined and deduplicated by
  membership. A channel's list is never empty: to stop a notification, use the settings.
- The **actor is always removed** afterwards, whichever strategy picked them.
- **Which strategies each event can use, and its defaults**, come from `recipients: { supported,
  defaults }` on its catalogue entry. There are three sets:

| Set | Events | Supported | Default |
|---|---|---|---|
| `CROSS_ORG` | 6: `po.issued`, `rfq.sent`, `*.project_received`, `boxbuild.requirements_submitted` | counterparty and myOrg × everyone, owner | in-app `counterparty.everyone`, email `counterparty.owner` |
| `CROSS_ORG_ON_RECORD` | 23: PO/PI responses, quote submitted/withdrawn/accepted, box build reviews and production | the above + `counterparty.participants` | same |
| `OWN_ORG` | 3: `*.quote_drafted` | myOrg × everyone, owner, participants | in-app `myOrg.everyone`, email `myOrg.owner` |

The defaults keep the behaviour from before strategies existed: **every member of the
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
| The record a context rule needs is gone | Event acknowledged with no rows |
| **The API's SQS send fails after the action committed** | **The event is lost.** Accepted risk; the full event is logged at error for manual replay |

---

## 4. APIs

All request bodies and queries are validated with Zod (`validateBody` / `validateQuery`); a bad
one is a 400. Every route is in Swagger at `/docs` (`registerNotificationsDocs`, which also
registers the settings and recipient policy docs).

### 4.1 Inbox — any member, own inbox only

Mounted at `/api/v1/{customer|vendor}/orgs/:orgId/notifications`. Gate: `authenticate`,
`loadMembership`. **No permission check**: every member has an inbox and it holds only their own
rows. Every query is scoped by `membership_id` **and** `org_id`.

| Method | Path | Body / query | Response |
|---|---|---|---|
| `GET` | `/` | `unread`, `limit`, `offset`, `search`, `from`, `to`, `sort` | `NotificationList` |
| `GET` | `/unread-count` | | `{ "unreadCount": 3 }` |
| `POST` | `/read` | `{ "ids": ["uuid", …] }` (1–100) | `{ "updated": 1, "unreadCount": 2 }` |
| `POST` | `/read-all` | | `{ "updated": 2, "unreadCount": 0 }` |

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

Every one of the 16 categories is listed per portal; `events` holds only events whose recipients
are on that portal (empty for categories with no events yet). An event's `enabled` is its
**effective** state, so it shows off when its category is off.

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
| `strategies` | All 6 strategies with labels, for the picker |
| `categories` | All 16 categories in order; `events` is empty when a category has none yet |
| `recipientPortals` | The portal(s) whose inbox the notification lands in (`customer` / `vendor`), from the catalogue. For grouping a screen only; the stored choice has no portal |
| `supported` | What this notification can use; the PATCH refuses anything else |
| `default` | Used when Elecbits chose nothing |
| `selected` | What Elecbits stored, per channel; `null` = the default |
| `effective` | What the processor uses: `selected`, or the default on a channel whose stored list names a strategy that is no longer supported |

**PATCH body** — per channel, a **list** (1–6 strategies, each once) replaces that channel's
strategies, **`null`** resets it to the default, **omitted** keeps the current choice. At least
one channel per change; each `eventType` at most once. The batch is checked in full, then written
in one transaction; a change that leaves both channels on the default deletes the row. The
change is logged at info with the membership.

| Check | Error |
|---|---|
| unknown strategy name, empty or duplicate list, same event twice, no channel, an unknown key, empty or oversized batch | 400 `BAD_REQUEST` |
| `eventType` isn't a notification | 422 `NOTIFICATION_EVENT_UNKNOWN` |
| the event doesn't support a named strategy (participants on `po.issued`, `counterparty.*` on a draft) | 422 `NOTIFICATION_STRATEGY_UNSUPPORTED` |

On any 422, nothing in the batch is saved.

### 4.5 Errors

| Code | Status | When |
|---|---|---|
| (none) | 401 | Not authenticated |
| (none) | 403 `Not a member of this organization` | No membership in the org on this face (or not platform staff) |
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
| `boxbuild.events.ts` | Requirements (project + names), section verdicts (`sectionId`, `note`), bulk verdicts (`sections`), stages (`stage`, `note`, `status`), rework (`ticketId`, `serialNumber`, `station`, `status`, `changedFields`). Ten events |
| `rfq.events.ts` | `rfq.sent` with `projectId`, `vendorOrgId` |
| `sourcing.events.ts` | `project_received` (`projectId`), drafted/submitted/withdrawn (`vendorOrgId`, `lineCount`), accepted (`selectionIds`) |
| `assembly.events.ts`, `fab.events.ts` | Same as sourcing without `lineCount` (a quote covers the whole project) |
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
| `boxbuild.emitter.ts` | `boxbuildProjectEvents` (`submitRequirements`), `boxbuildReviewEvents` (`approveSection`, `rejectSection`, `requestChanges`, `setStatusForEverySection` → all approved / all sent back), `boxbuildProductionEvents` (`startStage`, `completeStage`, `setStageStatus`, `updateRework`) | `updateRework` reads the ticket's serial and station from the returned dashboard; `changedFields` is every input key except `status` |
| `rfq.emitter.ts` | `RfqService.sendRfq` → one `rfq.sent` per distinct vendor | A null sender (the automatic share) emits nothing |
| `sourcing.emitter.ts` | `sourcingEvents` (`createProject` → `project_received`; `setSelections` → `quote_accepted`), `sourcingQuoteEvents` (`addQuotesAsVendor` → `quote_drafted`; `setForwardedOffersAsVendor` → `quote_submitted` and/or `quote_withdrawn`) | A save that priced nothing emits nothing; one bulk call can emit both submitted and withdrawn |
| `assembly.emitter.ts`, `fab.emitter.ts` | `createProject` → `project_received`; `addOfferAsVendor` → `quote_drafted`; `setForwardedOfferAsVendor` → submitted (`offerId` set) / withdrawn (`offerId` null); `setAcceptedQuote` → `quote_accepted` | |
| `project.helpers.ts` | `customerActor(ctx)` (null when `membershipId` is null → no event), `vendorActor(ctx)`, `acceptedIds(ids)` (distinct, non-null; empty means the accept only cleared selections → no event) | |

### 5.6 `rules/` — the event's parties and what they're told

A rule states facts only: its `counterparties`, its optional `participants` (omitted = nobody
on the record, so the participants strategies pick nobody) and its `render`. It never decides
who receives anything.

| File | Holds |
|---|---|
| `define.ts` | `plainRule(rule)` and `contextRule(rule)` — seal a rule's context type inside `prepare` so every rule fits one map |
| `counterparty.ts` | `orgCounterparty(orgId, face)`, `rfqCounterparties(projectId)` |
| `project.helpers.ts` | Shared by sourcing/assembly/fab: `projectTarget`, `quotesTarget`, `loadProjectContext`, `vendorName` (`'A vendor'` fallback), `lines(n)`, `customerCounterparty`, `vendorCounterparty`, `acceptedVendorCounterparties`, and the participant pickers `customerParticipants` (the project's creator), `acceptedVendorParticipants` (forwarder + quoter), `draftParticipants` (the vendor's quoters) |
| `po-pi.rules.ts` | Six rules; each goes to the other side. `po.issued` is plain; the other five are context rules. The responses (`po.accepted/rejected`, `pi.issued`, `pi.accepted/rejected`) name the issuer of the answered document as participant, from `findPoPiParticipants`. `poLabel` / `piLabel` fall back to `PO` / `PI` for old agreements |
| `boxbuild.rules.ts` | `requirements_submitted` is plain (RFQ vendors); the rest are context rules to the customer, with the creator and, when the event names a section, its last editor as participants. Section, status and rework-field labels live here |
| `rfq.rules.ts` | `rfq.sent` context rule to the vendor org |
| `sourcing.rules.ts`, `assembly.rules.ts`, `fab.rules.ts` | Five context rules each |
| `index.ts` | `rules` — the total map `{ [T in NotificationEventType]: RuleEntry }` |

### 5.7 `notifications.catalogue.ts`

`catalogue` — total map of every event type to its `CatalogueEntry`: `category`, `label`,
`description`, `mandatory`, `actorPortal`, `recipientPortals`, `recipients`, `targetKind`,
`emittedBy`. `recipients: { supported, defaults }` is one of the three sets `CROSS_ORG`,
`CROSS_ORG_ON_RECORD` and `OWN_ORG` ([3.4](#34-who-receives-what-the-recipient-strategies)).
Read by `notify()`, the processor, the settings and recipient policy services/DTOs and the seed.
Display flags are not repeated here; they come from the rule.

### 5.8 `notifications.processor.service.ts`

| Item | Does |
|---|---|
| `emailJobSchema` | `{ deliveryId, to, subject, html, text }` — the email queue's message |
| `ruleFor(event)` | Typed lookup into `rules` |
| `applySettings(event, candidates, deps)` | Step 6 of [3.3](#33-processing-processeventevent-deps) |
| `processEvent(event, deps)` | The whole pipeline: reads the event's recipient policy, logs a stale one at warn, runs the strategies; returns the email jobs |

### 5.9 `notifications.recipients.ts`

| Item | Does |
|---|---|
| `STRATEGIES` | The six strategies, one function each ([3.4](#34-who-receives-what-the-recipient-strategies)) |
| `strategiesFor(recipients, policy)` | Elecbits' stored choice per channel, else the default; a stored list with an unsupported name falls back to the default for that channel and is reported in `stale`. Also builds `effective` in the platform GET |
| `byMembership(contacts)` | Dedupe |
| `selectRecipients(actor, counterparties, participants, strategies, deps)` | Resolves the counterparties to faces (RFQ → its vendors), runs each channel's strategies → `{ inApp, email }` contact lists. Does not remove the actor; the processor does |

### 5.10 `notifications.settings.policy.ts`

`effectiveChannels(rows, key, { mandatory, org? })` → `{ inApp, email }`. Pure.

### 5.11 `notifications.repository.ts` — the Lambdas' data access

| Method | Tables | Used by |
|---|---|---|
| `saveForEvent({ notifications, deliveries })` | `notifications`, `email_deliveries` (one transaction, `ON CONFLICT DO NOTHING`) | processor |
| `listQueuedDeliveries(eventId)` | `email_deliveries` | processor |
| `findProjectType(projectId)` | `projects` | processor |
| `findBoxBuildContext({ projectId, vendorOrgId, sectionId })` | `boxbuild_projects` ⨝ `organizations`, `organizations`, `boxbuild_sections` (3 reads in parallel; section matched within the project). Also the creator (`created_by_membership_id`) and the section's last editor (`updated_by_membership_id`) | box build rules |
| `findProjectContext({ projectId, vendorOrgId, selectionIds })` | `projects` ⨝ `organizations`, then the type's detail table, vendor org, and `*_quote_org_selections` ⨝ `organizations` (selections matched within the project). Also the participants: the creator, each accepted quote's forwarder and quoter, and the vendor's quoters on the project. Null for a missing project or a type other than sourcing/assembly/fab | sourcing, assembly, fab, RFQ rules |
| `findPoPiParticipants(agreementId)` | `po_pi_agreements` (`issued_by_membership_id`, `pi_issued_by_membership_id`); both null when the agreement is gone | PO/PI rules |
| `findRecipientPolicy(eventType)` | `notification_recipient_policies`, one row by PK | processor |
| `listPlatformSettings({ category, eventType })` | `platform_notification_settings` (rows for that type or `'*'`, every portal) | `notify()`, processor |
| `listOrgSettings(orgIds)` | `org_notification_settings` | processor |
| `listRfqVendorOrgIds(projectId)` | `rfq_recipients` ⨝ `org_relationships` (status `active`) | `selectRecipients` |
| `listOrgMembers(orgId, face)` | `memberships` ⨝ `users` (active) | `*.everyone` |
| `listOrgOwners(orgId, face)` | same + owner role | `*.owner` |
| `listActiveContacts(ids, faces)` | same, by id, kept only on one of `faces` | `*.participants` |
| `claimDelivery(id, leaseSeconds)` | `email_deliveries` | email Lambda |
| `markSent(id, sesMessageId)`, `markFailed(id, error)`, `releaseDelivery(id, error)` | `email_deliveries` | email Lambda |

`activeContacts(db, where)` (module level) is the one select every recipient lookup goes
through, so "reachable" (active user) is decided once.

### 5.12 `notifications.email.ts` and `notifications.email.service.ts`

| Item | Does |
|---|---|
| `emailLayout({ subject, lines, action })` | The one email layout: each line a paragraph (HTML-escaped), then "Sign in at `<APP_URL>` and `<action>`." Links only to the app's front door, so a forwarded email grants nothing |
| `deliverEmail(job, deps)` | [3.6](#36-sending-email-deliveremailjob-deps) |

### 5.13 Inbox files

| File | Holds |
|---|---|
| `notifications.inbox.routes.ts` | Router (`mergeParams`), `authenticate` + `loadMembership`, four routes |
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
| `notifications.recipient-policies.schema.ts` | `updateRecipientPoliciesSchema`, `recipientPoliciesSchema` |
| `notifications.recipient-policies.docs.ts` | `registerRecipientPoliciesDocs`, called from `registerNotificationsDocs` |

### 5.16 `notifications.types.ts` and `notifications.constants.ts`

**Types** (every one is type-only; schema-derived types are `z.infer`):

| Group | Types |
|---|---|
| Events | `EventActor`, `PoPiEventPayload`, `NotificationEvent`, `NotificationEventType`, `EventOf<T>`, `NotifyInput` |
| Emitting | `EventMap<S>`, `AnyAsyncMethod`, `AnyMapper` |
| Rules | `Counterparty`, `Participants`, `NotificationTarget`, `EmailContent`, `RenderedNotification`, `RuleFlags`, `Rule`, `ContextRule`, `PreparedNotification`, `RuleEntry`, `ContextReader`, `*EventType` per domain, `OrgRef`, `BoxBuildContext`, `ProjectContext` |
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
| `RECIPIENT_STRATEGIES` | The six strategy names. Adding one means a function in `STRATEGIES` and a label; no migration |
| `RECIPIENT_STRATEGY_LABELS` | Each strategy's label and description, for the platform screen |
| `EMAIL_LEASE_SECONDS` | `60` — longer than the email Lambda's timeout, shorter than the redelivery |
| `EMAIL_MAX_ATTEMPTS` | `5` |
| `PERMANENT_SES_ERRORS` | SES errors a retry can't fix |
| `INBOX_PORTALS` | `['customer', 'vendor']` |

---

## 6. Code outside the module

| File | Role |
|---|---|
| `src/lambdas/notification-processor/handler.ts` | SQS handler for the events queue: parse + Zod per record (poison → log and ack), `processEvent`, `sendMessageBatch` to `NOTIF_EMAIL_QUEUE_URL`, partial-batch failures. Records one at a time (one DB connection) |
| `src/lambdas/notification-email/handler.ts` | SQS handler for the email queue: parse + Zod, `deliverEmail`, logs the outcome, only `retry` / thrown errors go in `batchItemFailures` |
| `src/lambdas/shared/bootstrap.ts` | Per-container `db` (`max: 1` connection) and `logger` |
| `src/shared/sqs.ts` | `sendMessage`, `sendMessageBatch` (chunks of 10, throws on any failed entry). Client with 3 s connect / 5 s request timeouts so `notify()` can't hang a request |
| `src/shared/email.ts` | `sendEmail` (SES), `escapeHtml` |
| `src/config/env.ts` | `env.notifications.{ eventsQueueUrl, emailQueueUrl, sqsRegion }`, `env.appUrl` |
| `src/scripts/seed-notification-events.ts` | `npm run db:seed-notification-events` ([8.3](#83-the-seed)) |
| `src/routes/customer/index.ts`, `src/routes/vendor/index.ts` | Mount `/notifications` and `/notification-settings` under `orgs/:orgId` |
| `src/routes/platform/index.ts` | Mounts `/notification-settings` and `/notification-recipient-policies` |
| `src/docs/openapi.ts` | Calls `registerNotificationsDocs` |
| Controllers that wrap services | `po-pi.controller.ts`, `boxbuild.controller.ts`, `boxbuild.reviews.controller.ts`, `boxbuild.production.controller.ts`, `rfq.controller.ts`, `sourcing.controller.ts`, `sourcing.vendor-quotes.controller.ts`, `assembly.controller.ts`, `assembly.quotes.controller.ts`, `fab.controller.ts`, `fab.quote.controller.ts` |
| `src/features/rfq/rfq.service.ts` | `notifyRfqSent` — a separate, older RFQ email to the sender, their owner and each vendor owner. Not part of this module ([11](#11-known-limits)) |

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
`sourcing.project_received`. The project is shared with the sourcing vendor in the same
transaction (internally, so no `rfq.sent`). The rule's counterparty is `rfqRecipients(P)`, which
at that moment is exactly that vendor. A create with no human creator (`membershipId` null) emits
nothing.

### 7.4 Elecbits switches a category off

```text
Platform owner  PATCH /platform/notification-settings
                { settings: [{ portalType: "customer", category: "boxbuild",
                               eventType: "*", inApp: true, email: false }] }
  → validated → upserted → returns the new view
Next boxbuild.* event to customers: notify() sends it (in-app is still on);
  the processor drops email for every customer recipient.
Switching both channels off: notify() drops customer-only boxbuild events before SQS.
```

### 7.5 An org owner turns email off

`PATCH /customer/orgs/C/notification-settings { email: false }` → row
`(C, customer, in_app=true, email=false)`. From the next event, C's customer-face members get no
emails; in-app continues. C's vendor face, if any, is unaffected.

### 7.6 Elecbits changes who receives an event

```text
Platform owner  PATCH /platform/notification-recipient-policies
                { policies: [{ eventType: "po.accepted",
                               inApp: ["counterparty.participants", "counterparty.owner"] }] }
  → checked against the catalogue → upserted (email left as it was) → returns the new view
Next po.accepted: in-app goes to whoever issued the PO plus the customer's owner;
  email still uses its default, counterparty.owner.
{ eventType: "po.accepted", inApp: null, email: null } → the row is deleted, defaults again.
```

### 7.7 Reading the inbox

```text
GET  /customer/orgs/C/notifications/unread-count      → { unreadCount: 2 }   (polled)
GET  /customer/orgs/C/notifications?limit=20           → page + total
POST /customer/orgs/C/notifications/read { ids: [n1] } → { updated: 1, unreadCount: 1 }
POST /customer/orgs/C/notifications/read-all           → { updated: 1, unreadCount: 0 }
```

---

## 8. The catalogue: events, categories, seed, adding an event

### 8.1 Categories

`NOTIFICATION_CATEGORIES`, in settings-screen order. Only the first five have events today.

| Category | Label | Events |
|---|---|---|
| `sourcing` | Component Sourcing | 5 |
| `assembly` | PCB Assembly | 5 |
| `fab` | PCB Fabrication | 5 |
| `boxbuild` | Box Build | 10 |
| `rfq` | RFQs | 1 |
| `purchasing` | Purchase Orders & Proforma Invoices | 6 |
| `payments`, `logistics`, `receiving`, `quality`, `inventory`, `messages`, `documents`, `network`, `team`, `account` | Payments; Shipments & Dispatch; Receiving & GRNs; Quality (IQC, NCR, CAPA); Inventory & Storage; Project Messages; Shared Documents; Partners & Invites; Team & Access; Account & Security | 0 |

### 8.2 Every event

32 events. All are `hasHyperlink: true` and none is mandatory. **Email** says whether the rule
has its own email; "fallback" means the processor emails the in-app title and body. `C` =
`/customer/orgs/{orgId}`, `V` = `/vendor/orgs/{orgId}`. Sourcing routes are also mounted under
the old `/component-sourcing` prefix, which emits the same events. "Actor → recipients" names the
counterparty; the members reached are the event's recipient strategies'
([3.4](#34-who-receives-what-the-recipient-strategies)).

**Purchasing** — target `po_pi_agreement`; `po.issued` is a plain rule, the five responses are
context rules that load the PO/PI issuers as participants

| Event | Actor → recipients | Tone | Email | Emitted by |
|---|---|---|---|---|
| `po.issued` | customer → vendor org | info | own | `POST C/po/projects/{projectId}` |
| `po.accepted` | vendor → customer org | success | own | `POST V/po/projects/{projectId}/po-response` |
| `po.rejected` | vendor → customer org | warning | own | same |
| `pi.issued` | vendor → customer org | info | own | `POST V/po/projects/{projectId}/pi` |
| `pi.accepted` | customer → vendor org | success | own | `POST C/po/projects/{projectId}/pi-response` |
| `pi.rejected` | customer → vendor org | warning | own | same |

**Box build** — `B` = `V/boxbuild/projects/{projectId}`

| Event | Actor → recipients | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|
| `boxbuild.requirements_submitted` | customer → every active RFQ vendor | `boxbuild_review` | info | own | `POST C/boxbuild/projects/{projectId}/submit-requirements` |
| `boxbuild.section_approved` | vendor → customer org | `boxbuild_review` | success | fallback | `POST B/sections/{sectionId}/approve` |
| `boxbuild.all_sections_approved` | vendor → customer org | `boxbuild_review` | success | own | `POST B/review/approve-all` |
| `boxbuild.section_rejected` | vendor → customer org | `boxbuild_review` | warning | own | `POST B/sections/{sectionId}/reject` |
| `boxbuild.section_changes_requested` | vendor → customer org | `boxbuild_review` | warning | own | `POST B/sections/{sectionId}/request-changes` |
| `boxbuild.all_sections_sent_back` | vendor → customer org | `boxbuild_review` | warning | own | `POST B/review/send-all-back` |
| `boxbuild.stage_started` | vendor → customer org | `boxbuild_production` | info | fallback | `POST B/production/stages/{stage}/start` |
| `boxbuild.stage_completed` | vendor → customer org | `boxbuild_production` | success | own | `POST B/production/stages/{stage}/complete` |
| `boxbuild.stage_status_set` | vendor → customer org | `boxbuild_production` | info | fallback | `PUT B/production/stages/{stage}/status` |
| `boxbuild.rework_updated` | vendor → customer org | `boxbuild_production` | info | fallback | `PATCH B/production/rework/{ticketId}` |

**RFQ**

| Event | Actor → recipients | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|
| `rfq.sent` | customer → the vendor org (one event per vendor) | `project` | info | fallback | `POST C/rfq/projects/{projectId}/recipients` |

**Component sourcing, PCB assembly, PCB fabrication** — `<m>` = `sourcing`, `assembly`, `fab`

| Event | Actor → recipients | Target | Tone | Email | Emitted by |
|---|---|---|---|---|---|
| `<m>.project_received` | customer → the project's RFQ vendors | `project` | info | fallback | `POST C/<m>/projects` |
| `<m>.quote_drafted` | vendor → the vendor's own org | `project_quotes` | info | fallback | `POST V/<m>/projects/{projectId}/quotes` |
| `<m>.quote_submitted` | vendor → customer org | `project_quotes` | info | own | `PUT V/<m>/projects/{projectId}/quotes/selection` |
| `<m>.quote_withdrawn` | vendor → customer org | `project_quotes` | warning | fallback | same |
| `<m>.quote_accepted` | customer → each accepted vendor org | `project_quotes` | success | own | sourcing: `PATCH C/sourcing/projects/{projectId}/selections`; assembly/fab: `PUT C/<m>/projects/{projectId}/quotes/selection` |

`quote_drafted` is the only event that goes to the actor's own org: a teammate priced lines that
the vendor still has to forward. The actor is removed, so their colleagues hear.

### 8.3 The seed

`npm run db:seed-notification-events` (`src/scripts/seed-notification-events.ts`), one
transaction:

1. Upserts one `notification_event_types` row per catalogue entry, with the rule's
   `notificationType` (default `info`) and `hasHyperlink`.
2. Deletes `notification_event_types` rows whose type code no longer has.
3. Deletes `platform_notification_settings` rows naming those types (`'*'` rows and org switches
   are never touched).

Idempotent; safe on every deploy. Raw `pg` with `jsonb_to_recordset`, like the other seeds.
Nothing at runtime depends on it, so a stale mirror affects only reporting.

### 8.4 Adding an event

1. **Event.** Add `defineEvent('<domain>.<what>', payloadSchema)` to
   `events/<domain>.events.ts` (new domain: new file, spread it into `events/index.ts`). Carry ids;
   carry names only when the service already returns them.
2. **Catalogue.** Add the entry to `notifications.catalogue.ts` (category, label, description,
   mandatory, portals, recipient set, target kind, emitting endpoints). It won't compile until
   you do. Pick `CROSS_ORG_ON_RECORD` only if the rule names participants, and `OWN_ORG` for an
   event with no other side.
3. **Rule.** Add a `plainRule` or `contextRule` in `rules/<domain>.rules.ts` (new domain: new file,
   spread into `rules/index.ts`, add a `*EventType` alias in `notifications.types.ts`). Name its
   `counterparties` (and `participants`, if anyone on the receiving side has worked on the
   record). Set `notificationType` and `hasHyperlink`; give it its own `email` or `null` for the
   fallback. Needs
   facts the payload lacks → add a reader method to `notifications.repository.ts` and to
   `ContextReader` / `ProcessorDeps`.
4. **Emitter.** Map the service method in `emitters/<domain>.emitter.ts` and make sure the
   controller wraps the service with `withNotifications`. Return `null` when nothing should be
   announced.
5. **Frontend.** If the `target.kind` is new, map it in the frontend's
   `src/utils/notificationTarget.ts`, or the row renders without a link.
6. **Deploy.** Build and update both Lambdas (they hold the rules and the Zod union), deploy the
   API, run `npm run db:seed-notification-events`. Deploy the processor **before or with** the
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

`getNotificationHref` maps only `po_pi_agreement` today. Every other kind
(`project`, `project_quotes`, `boxbuild_review`, `boxbuild_production`) renders as plain text
even though the backend sends `hasHyperlink: true`.

The org-level notification switch (`/notification-settings` on the customer and vendor trees) has
no screen in the frontend yet.

---

## 11. Known limits

- **An event can be lost.** If the SQS send fails after the action committed, the notification
  never happens. It is logged at error with the full event for manual replay; there is no outbox.
- **Email reaches only owners** by default (`counterparty.owner` / `myOrg.owner`), while in-app
  reaches every member of the face. Elecbits can change both per event; permissions are never
  used to pick recipients.
- **Participants can reach nobody.** The `*.participants` strategies have no fallback: if
  everyone on the record has left, a channel using only them sends nothing.
- **Participant queries are not tested against a real database yet**, nor is the recipient
  policy upsert-then-delete.
- **`boxbuild_sections.updated_by_membership_id` is assumed to be the customer's editor.** Vendor
  edits live in `boxbuild_section_vendor_specs`; the box build code that writes the column hasn't
  been traced.
- **Strategies still to come:** `subject` (the member an event is about: `iqc.task_assigned`,
  `member.removed`); `self` (`account.*`, which must skip removing the actor); and fixed sides
  for webhook events (`payment.*`), which have no actor and so no "my org".
- **`rfq.sent` emails a vendor owner twice:** once from this pipeline (fallback email) and once
  from `notifyRfqSent` in the RFQ service, until one is retired.
- **Most notifications have no link in the UI.** Only `po_pi_agreement` is mapped in the frontend.
- **No org settings screen.** The API exists; the frontend doesn't call it.
- **Names in context rules are read at processing time**, not at action time (PO/PI and
  box build submission payloads carry their names; the rest don't). A rename between the action
  and the processing shows the new name.
- **The catalogue mirror is manual.** `notification_event_types` is current only after
  `db:seed-notification-events` runs.
- **Deploy order matters.** An API emitting an event type the deployed processor doesn't know is
  dropped as poison.
- **No retention.** `notifications` and `email_deliveries` grow without a cleanup job.
- **Offset paging.** A notification arriving while someone reads page 2 shifts rows by one.
- **No platform inbox.** No rule notifies platform staff; `INBOX_PORTALS` excludes `platform`.
- **AWS resources are created by hand**, with no IaC, DLQ alarms or CI deploy yet.

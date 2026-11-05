# Notifications: tables

Every table the notification system uses: what it is for, its full schema, and how the tables
connect. For how the system works and its APIs, see [notifications.md](notifications.md).

Schema code: `src/db/schema/notifications.ts` (the six notification tables), `identity.ts`
(`users`, `memberships`, `organizations`), `enums.ts` (`portal_type`, `notification_type`,
`email_delivery_status`). How recipients are picked, and the API over
`notification_recipient_policies`, are in
[notification-recipients-guide (1).md](notification-recipients-guide%20%281%29.md).

**Contents**

1. [ER diagram](#1-er-diagram)
2. [The tables at a glance](#2-the-tables-at-a-glance)
3. [The enums](#3-the-enums)
4. [Delivery tables](#4-delivery-tables)
5. [The catalogue mirror](#5-the-catalogue-mirror)
6. [Settings and recipient choice tables](#6-settings-and-recipient-choice-tables)
7. [Identity tables the notification system reads](#7-identity-tables-the-notification-system-reads)
8. [What a delete removes](#8-what-a-delete-removes)
9. [Example: one event, row by row](#9-example-one-event-row-by-row)
10. [Migrations](#10-migrations)

---

## 1. ER diagram

![Notifications ER diagram](notifications-er-diagram.png)

### How to read it

- **Each box is a table.** The rows inside are its columns as *type · name · key · note*.
  `PK` is the primary key, `FK` a foreign key, `PK,FK` a column that is both (part of a
  composite primary key and a reference). The identity tables show only the columns the
  notification system reads; every notification table is shown in full apart from timestamps
  noted in the sections below.
- **The dashed frame at the top right holds the participant sources**: tables outside the
  notification system that record who worked on a record. Only their id and the membership
  columns the processor reads are shown ([7.4](#74-tables-read-only-to-build-a-notification)).
  `*_QUOTE_ORG_SELECTIONS` and `*_QUOTE_OFFERS` each stand for four tables, one per
  `bom_`, `assembly_`, `fab_` and `boxbuild_`. Participants that arrive on the event
  payload (a GRN's creator, an IQC task's people, a facility's manager) are not drawn: the
  processor reads no table for them.
- **`notification_event_types` sits at the bottom**, under the tables that name event types, so
  its dashed lines don't cross the foreign keys.
- **Each solid line is a foreign key**, labelled with what the relationship means.
- **Each dashed line is a logical link with no foreign key.** `event_type` columns name a row of
  `notification_event_types`, but the database does not enforce it (see
  [5.1](#51-notification_event_types)).
- The ends show cardinality:
  - `||` (two bars) — **exactly one**. The row the line points at always exists.
  - `o{` (circle and crow's foot) — **zero or many**.
  - `o|` (circle and bar) — **zero or one**. Used on `acted`, `updated_by` and the participant
    lines, whose columns are nullable and are set to NULL when the membership is deleted. Also
    on `overrides`: an event type has at most one recipient policy row.

### What each line says

**Top: who is who**

| Line | From → to | Meaning |
|---|---|---|
| `has` | `organizations` 1 → 0..n `memberships` | An org has many memberships (one per person per face). `organizations.slug = 'elecbits'` is how the processor finds Elecbits for events sent to it |
| `belongs_to` | `users` 1 → 0..n `memberships` | A person can be a member of many orgs, on either face |

**Top right: participant sources** (read only, not written by the notification system)

| Line | From → to | Meaning |
|---|---|---|
| `created` | `memberships` 0..1 → 0..n `projects` | `created_by_membership_id`: the project's creator |
| `created` | `memberships` 0..1 → 0..n `boxbuild_projects` | `created_by_membership_id`: the box build project's creator |
| `last edited` | `memberships` 0..1 → 0..n `boxbuild_sections` | `updated_by_membership_id`: the section's last editor |
| `issued` | `memberships` 0..1 → 0..n `po_pi_agreements` | `issued_by_membership_id` (PO) and `pi_issued_by_membership_id` (PI) |
| `forwarded` | `memberships` 0..1 → 0..n `*_quote_org_selections` | `selected_by_membership_id`: who forwarded the accepted quote |
| `priced` | `memberships` 0..1 → 0..n `*_quote_offers` | `quoted_by_membership_id`: who priced an offer |
| `posted` | `memberships` 0..1 → 0..n `chat_messages` | `sender_membership_id`: who wrote a message. Everyone who has posted in a thread is a participant of the next message on it |
| (unlabelled) | `*_quote_org_selections` 0..n → 0..1 `*_quote_offers` | `selected_offer_id` (FK, on delete set null): the offer that was forwarded |

**Left: the inbox**

| Line | From → to | Meaning |
|---|---|---|
| `receives` | `memberships` 1 → 0..n `notifications` | The recipient. An inbox belongs to one membership, so a person's customer and vendor inboxes never mix |
| `acted` | `memberships` 0..1 → 0..n `notifications` | Who did the thing the notification is about (`actor_membership_id`). NULL once that member is removed |
| `inbox_of` | `organizations` 1 → 0..n `notifications` | The recipient's org, copied from the membership so per-org counts need no join |
| `describes (no FK)` | `notification_event_types` → `notifications` | `notifications.event_type` names a catalogue row |

**Middle: email**

| Line | From → to | Meaning |
|---|---|---|
| `emailed` | `memberships` 1 → 0..n `email_deliveries` | One row per email sent (or to be sent) to a member |
| `describes (no FK)` | `notification_event_types` → `email_deliveries` | `email_deliveries.event_type` names a catalogue row |

**Right: settings**

| Line | From → to | Meaning |
|---|---|---|
| `switches` | `organizations` 1 → 0..n `org_notification_settings` | An org's whole-system switch, at most one per face |
| `updated_by` | `memberships` 0..1 → 0..n `org_notification_settings` | The owner who last changed it |
| `updated_by` | `memberships` 0..1 → 0..n `platform_notification_settings` | The platform owner who last changed it |
| `names (no FK)` | `notification_event_types` → `platform_notification_settings` | A row switches one event type, or a whole category when `event_type = '*'` |

**Middle: who receives each notification**

| Line | From → to | Meaning |
|---|---|---|
| `updated_by` | `memberships` 0..1 → 0..n `notification_recipient_policies` | The platform owner who last changed the choice |
| `overrides (no FK)` | `notification_event_types` 1 → 0..1 `notification_recipient_policies` | A row replaces one event type's default recipient strategies |

### The shape in one sentence

Everything hangs off `memberships`: an event produces **one `notifications` row and at most one
`email_deliveries` row per recipient membership**, both keyed by `(event_id, membership_id)`;
who those members are is decided by the event's recipient strategies, which Elecbits can
override per event in `notification_recipient_policies`; whether the rows are written at all is
decided by the two settings tables; and `notification_event_types` is a read-only description
of every event type that the code keeps in step.

There is **no events table**. `event_id` is a uuid made by `notify()` when the action happens; it
appears in both delivery tables and ties together the rows one event produced, but nothing
references it.

---

## 2. The tables at a glance

| Table | Kind | Purpose | Written by |
|---|---|---|---|
| `notifications` | Delivery | The in-app inbox: one row per recipient membership per event | Processor Lambda (insert); inbox API (`read_at`) |
| `email_deliveries` | Delivery | One row per notification email: idempotency key and outcome | Processor Lambda (insert); email Lambda (status) |
| `notification_event_types` | Catalogue | A mirror of the code catalogue, one row per event type | `npm run db:seed-notification-events` only |
| `platform_notification_settings` | Settings | Elecbits' switches per portal, per category or event type | `PATCH /platform/notification-settings`; the seed deletes stale rows |
| `org_notification_settings` | Settings | An org face's whole-system switch per channel | `PATCH /{portal}/orgs/:orgId/notification-settings` |
| `notification_recipient_policies` | Recipient choice | Elecbits' choice of recipient strategies per notification and channel; only overrides are stored | `PATCH /platform/notification-recipient-policies` |
| `memberships` | Identity | One person in one org on one face; the recipient unit | Members and invitations features |
| `users` | Identity | The person: email address and active flag | Auth |
| `organizations` | Identity | The org | Organizations feature |

---

## 3. The enums

| Enum | Values | Used by |
|---|---|---|
| `portal_type` | `customer`, `vendor`, `platform` | `notifications.portal_type`, both settings tables, `notification_event_types.actor_portal` / `recipient_portals`. Notifications exist only on `customer` and `vendor` today; no rule notifies platform staff |
| `notification_type` | `success`, `warning`, `info` | `notifications.notification_type`, `notification_event_types.notification_type`. The display tone; the client picks icon and colour from it. Closed on purpose: an unknown value would render as nothing |
| `email_delivery_status` | `queued`, `sent`, `failed` | `email_deliveries.status`. The email Lambda branches on it |

Values come from `NOTIFICATION_TYPES` and `EMAIL_DELIVERY_STATUSES` in
`src/shared/constants/constants.ts`.

`event_type` and `category` are deliberately **text, not enums**: a new event type or category is
a code change and never needs a migration.

---

## 4. Delivery tables

### 4.1 `notifications`

**Purpose:** the in-app inbox. One row per **recipient membership** per event. Per membership,
not per user or org, because one person can be a customer member of one org and a vendor member
of another, and each face has its own inbox.

Written only by the processor Lambda. The API only reads rows and sets `read_at`.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `id` | uuid | not null | `gen_random_uuid()` | **PK** | |
| `event_id` | uuid | not null | | | The event that produced it. No FK (there is no events table). Part of the idempotency key |
| `membership_id` | uuid | not null | | **FK** → `memberships.id`, on delete cascade | The recipient |
| `org_id` | uuid | not null | | **FK** → `organizations.id`, on delete cascade | The recipient's org, copied from the membership |
| `portal_type` | `portal_type` | not null | | | The recipient's face, copied from the membership |
| `event_type` | text | not null | | | e.g. `po.accepted`. Validated by the Zod event catalogue, not the DB |
| `actor_membership_id` | uuid | null | | **FK** → `memberships.id`, on delete set null | Who acted. NULL once they are removed (or, in future, for system events) |
| `title` | text | not null | | | Rendered once and frozen |
| `body` | text | not null | | | Rendered once and frozen |
| `target` | jsonb | not null | | | Where it leads: `{ kind, id, projectId?, projectType? }`. A semantic pointer, never a URL |
| `notification_type` | `notification_type` | not null | `'info'` | | Display tone, from the event's rule |
| `has_hyperlink` | boolean | not null | `false` | | Whether the client renders `target` as a link. From the rule, not inferred from `target` |
| `read_at` | timestamptz | null | | | NULL = unread |
| `created_at` | timestamptz | not null | `now()` | | |

**Constraints and indexes**

- `PRIMARY KEY (id)`
- `UNIQUE (event_id, membership_id)` — `uq_notifications_event_membership`. One row per recipient
  per event. The processor inserts `ON CONFLICT DO NOTHING` on it, which is what makes a
  redelivered SQS message harmless.
- `INDEX (membership_id, read_at, created_at)` — `idx_notifications_inbox`. Both hot reads (the
  polled unread count and the newest-first page) start from one membership, so one composite
  index serves both.

**Why frozen text:** `title`/`body` are written when the event is processed. Renaming a project
later does not rewrite what someone was already told.

**Why per-row `read_at`:** notifications are read individually and out of order, which a
"read up to X" cursor can't express.

**`target` shapes in use**

| `kind` | `id` | `projectId` | Used by |
|---|---|---|---|
| `po_pi_agreement` | the agreement id | yes | all PO/PI events |
| `boxbuild_review` | the project id | yes | box build requirements and review events |
| `boxbuild_production` | the project id | yes | box build production and rework events |
| `project` | the project id | yes | `rfq.sent`, `*.project_created` |
| `project_quotes` | the project id | yes | `*.quote_drafted / submitted / withdrawn / accepted` (box build included) |
| `project_chat` | the thread id | yes | `chat.message_sent` |
| `project_documents` | the document id | yes | `document.shared` |
| `shipment` | the shipment id | when the order has a project (not on challans) | `shipment.*` |
| `vendor_return_note` | the note id | when the note has a project | `return_note.created` |
| `order` | the order id | no | `payment.verified` |
| `org_terms` | the terms id | no | `terms.created` |
| `inward` | the inward id | no | `inward.*` |
| `grn` | the GRN id | no | `grn.*`, `iqc.tasks_generated` |
| `iqc_task` | the task id | no | IQC task events |
| `aql_plan`, `iqc_checklist` | the plan / checklist id | no | `iqc.aql_plan_created`, `iqc.checklist_*` (`checklist_deleted` has `has_hyperlink = false`) |
| `ncr`, `capa` | the NCR / CAPA id | no | `ncr.*`, `capa.*` |
| `plant`, `warehouse`, `inventory_item`, `stock_transaction`, `storage_bin` | that record's id | no | `facility.*`, `inventory.item_created`, `stock.*`, `storage.bin_created` |
| `catalogue_request`, `submission` | that record's id | no | `catalogue.request_created`, `submission.created` |

`projectType` (`projects.type`) is added by the processor whenever `projectId` is set, because
the customer portal's project routes differ per type. Rows written before it existed lack it.

### 4.2 `email_deliveries`

**Purpose:** one row per notification email, i.e. per `(event, recipient)`. Two jobs:

1. **Idempotency.** The processor inserts `ON CONFLICT DO NOTHING`, so reprocessing an event never
   creates a second row. The email Lambda claims a row before sending (`locked_until`) and skips
   one that is no longer `queued`, so a redelivered job never mails twice.
2. **Outcome.** The email Lambda marks the row `sent` with SES's message id, or `failed` with the
   error, so "did we email X about Y?" is answerable from SQL.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `id` | uuid | not null | `gen_random_uuid()` | **PK** | Travels on the email job as `deliveryId` |
| `event_id` | uuid | not null | | | No FK. Part of the idempotency key |
| `membership_id` | uuid | not null | | **FK** → `memberships.id`, on delete cascade | The recipient |
| `event_type` | text | not null | | | |
| `to_email` | text | not null | | | The address, frozen when queued (`users.email` can change later) |
| `status` | `email_delivery_status` | not null | `'queued'` | | `queued` → `sent` or `failed` |
| `attempts` | integer | not null | `0` | | Incremented by each claim. More than 1 means SES was retried |
| `ses_message_id` | text | null | | | Set on `sent` |
| `error` | text | null | | | The last error (`Name: message`). Cleared on `sent` |
| `locked_until` | timestamptz | null | | | The send lease. Only the invocation that set it (while it was NULL or expired) sends |
| `sent_at` | timestamptz | null | | | |
| `created_at`, `updated_at` | timestamptz | not null | `now()` | | |

**Constraints:** `PRIMARY KEY (id)`; `UNIQUE (event_id, membership_id)` —
`uq_email_deliveries_event_membership`.

**Life of a row**

```text
processor inserts         status=queued  attempts=0  locked_until=NULL
email Lambda claims       attempts+1, locked_until=now()+60s   (only if queued and lease free/expired)
  SES accepts             status=sent, ses_message_id, sent_at, locked_until=NULL, error=NULL
  SES retryable error     error=…, locked_until=NULL           (SQS redelivers; claimed again)
  permanent error, or     status=failed, error=…, locked_until=NULL
  attempt 5 failed
```

A lease rather than a "sending" status, so an invocation that dies mid-send frees the row just by
timing out.

The inbox row and the email row for the same recipient are independent: settings can leave a
member with one, the other, or both.

---

## 5. The catalogue mirror

### 5.1 `notification_event_types`

**Purpose:** a description of every event type: its category, whether settings can switch it
off, who acts and who hears, its display flags, where it links and which endpoints emit it.

It is a **mirror, never edited by hand**. The source is `notifications.catalogue.ts` plus each
event's rule; `npm run db:seed-notification-events` upserts every row and deletes rows code no
longer has. **Nothing at runtime reads this table** — the API, `notify()` and the processor all
read the code. It exists for reference, reporting and SQL joins.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `event_type` | text | not null | | **PK** | e.g. `pi.rejected` |
| `category` | text | not null | | | One of the 16 categories ([notifications.md §8.1](notifications.md#81-categories)) |
| `label` | text | not null | | | Name on the platform settings screen |
| `description` | text | not null | | | One-line explanation |
| `mandatory` | boolean | not null | | | Ignores every setting. `false` for every event today |
| `actor_portal` | `portal_type` | not null | | | Which face usually acts. One value even for events either face can cause (terms, chat, documents, inventory, shipments, feedback); descriptive only |
| `recipient_portals` | `portal_type[]` | not null | | | Which faces receive it |
| `notification_type` | `notification_type` | not null | | | From the rule (`info` if the rule omits it) |
| `has_hyperlink` | boolean | not null | | | From the rule |
| `target_kind` | text | not null | | | The `target.kind` its notifications carry |
| `emitted_by` | jsonb | not null | | | `[{ method, path }]` as the OpenAPI document names them |
| `synced_at` | timestamptz | not null | `now()` | | When the seed last wrote the row |

**Constraints:** `PRIMARY KEY (event_type)`. No foreign keys in or out: the delivery and settings
tables name event types as plain text, because the seed rewrites this table and
`platform_notification_settings.event_type` can be `'*'`.

**Size today:** 79 rows: 19 box build, 17 quality, 7 purchasing (PO/PI and terms), 7 inventory,
5 each for sourcing, assembly, fab and receiving, 4 logistics, 2 messages (chat and feedback), 1
each for RFQ, payments and documents.

Example query, emails sent per category last week:

```sql
SELECT t.category, count(*)
FROM email_deliveries d
JOIN notification_event_types t USING (event_type)
WHERE d.status = 'sent' AND d.sent_at > now() - interval '7 days'
GROUP BY 1;
```

---

## 6. Settings and recipient choice tables

The first two tables are switches; the third chooses who is eligible in the first place. The
recipient choice runs first (who could receive it), then the switches (which channels stay on).

The two switch tables only ever switch **off**. A missing row means everything is on, and a switch saved
with both channels on is **deleted** rather than stored, so the tables hold only what is off.

A notification goes out on a channel only if **every** switch that applies to it leaves that
channel on: the platform's category row, the platform's event row, and the recipient org face's
row. Mandatory events ignore all of them. The rule is written once, in
`notifications.settings.policy.ts` (`effectiveChannels`).

### 6.1 `platform_notification_settings`

**Purpose:** Elecbits-wide switches, per **recipient portal**, for a whole category
(`event_type = '*'`) or one event type. No org can turn one back on.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `portal_type` | `portal_type` | not null | | **PK** | The portal whose recipients it applies to. A category can be off for customers and on for vendors |
| `category` | text | not null | | **PK** | |
| `event_type` | text | not null | `'*'` | **PK** | `'*'` = the whole category; otherwise one event type in that category |
| `in_app_enabled` | boolean | not null | | | |
| `email_enabled` | boolean | not null | | | |
| `updated_by_membership_id` | uuid | null | | **FK** → `memberships.id`, on delete set null | The platform owner who changed it |
| `updated_at` | timestamptz | not null | `now()` | | |

**Constraints:** `PRIMARY KEY (portal_type, category, event_type)` —
`platform_notification_settings_portal_type_category_event_type_pk`. `'*'` rather than NULL so
both levels fit in a plain primary key.

The API refuses (422) an event type that doesn't exist, isn't in the named category, isn't
received on the named portal, or is mandatory and being switched off. The seed deletes rows whose
`event_type` (other than `'*'`) is no longer in the code.

### 6.2 `org_notification_settings`

**Purpose:** an org's switch for its **whole** notification system, per channel and per face. An
org that is both a customer and a vendor sets each side separately, because each side has its
own inbox. Orgs never switch single events or categories; only Elecbits does.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `org_id` | uuid | not null | | **PK, FK** → `organizations.id`, on delete cascade | |
| `portal_type` | `portal_type` | not null | | **PK** | The face |
| `in_app_enabled` | boolean | not null | | | |
| `email_enabled` | boolean | not null | | | |
| `updated_by_membership_id` | uuid | null | | **FK** → `memberships.id`, on delete set null | The owner who changed it |
| `updated_at` | timestamptz | not null | `now()` | | |

**Constraints:** `PRIMARY KEY (org_id, portal_type)` —
`org_notification_settings_org_id_portal_type_pk`.

The switch applies to the **recipient's** org face: an org that switches email off stops emails
to its own members, not emails about it to other orgs.

### 6.3 `notification_recipient_policies`

**Purpose:** Elecbits' choice of **who** receives one notification, per channel, as a list of
recipient strategies (`counterparty.everyone`, `myOrg.owner`, `counterparty.participants`,
`subject`, …; eight in all).
The strategies themselves are fixed in code (`RECIPIENT_STRATEGIES`); a row only picks among the
ones the event supports. Orgs never write it. Unlike the switches, it can't stop a notification:
a channel's list is never empty.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `event_type` | text | not null | | **PK** | One row per notification, e.g. `po.accepted` |
| `in_app_strategies` | text[] | null | | | The in-app strategies. NULL = the catalogue default |
| `email_strategies` | text[] | null | | | The email strategies. NULL = the catalogue default |
| `fixed_emails` | text[] | null | | | Addresses outside any org that get the rule's fixed-address email (e.g. the new-project alert). Loaded from `data/notification-recipient-policies.json` by `npm run db:seed-notification-recipient-policies`; the API never writes it, and a reset keeps a row that still has them. NULL = none |
| `updated_by_membership_id` | uuid | null | | **FK** → `memberships.id`, on delete set null | The platform owner who changed it |
| `updated_at` | timestamptz | not null | `now()` | | |

**Constraints:** `PRIMARY KEY (event_type)`; the foreign key
`notification_recipient_policies_updated_by_membership_id_memberships_id_fk`.

- **Only overrides are stored.** No row, or a NULL channel, means the default in
  `notifications.catalogue.ts`. A change that resets both channels deletes the row.
- **No portal column.** Strategies are relative to whoever acted ("counterparty", "my org"), so
  one row covers the event wherever it is heard. The API groups events by `recipientPortals` for
  display only.
- **Strategy names are plain text**, not a Postgres enum. The API checks them against the code
  on write, so adding a strategy needs no migration (`subject` and `self` were added without one).
- **No foreign key to `notification_event_types`**, because the seed rewrites that table. The
  seed does not delete rows here either. A row naming a strategy the event no longer supports is
  ignored for that channel: the processor uses the default and logs a warning, and the platform
  GET shows the default as `effective`.
- **Audit** is `updated_by_membership_id` plus an `info` log with the membership and the change.

The processor reads one row per event, by primary key (`findRecipientPolicy`). The platform API
reads all rows and writes a batch in one transaction (`notifications.recipient-policies.repository.ts`).

---

## 7. Identity tables the notification system reads

### 7.1 `memberships`

**Purpose:** the recipient unit. Every inbox row and email row hangs off one. Full schema in
`src/db/schema/identity.ts`; unique on `(user_id, org_id, portal_type)`, one owner per org face.

What the notification system reads:

| Column | Used for |
|---|---|
| `id` | The recipient key (`membership_id`), the actor (`actor_membership_id`), the settings and recipient policy audit (`updated_by_membership_id`), and the participant ids the rules read ([7.4](#74-tables-read-only-to-build-a-notification)) |
| `org_id`, `portal_type` | Which org face a membership hears for; copied onto each `notifications` row. A participant is kept only if their membership is on one of the faces receiving the event |
| `role` | The `*.owner` recipient strategies match `lower(trim(role)) = 'owner'`, the same test as the owner gate. No strategy reads any other role name or a permission |

The `subject` and `self` strategies also go through `listActiveContacts`, checked against the
actor's own org face.

### 7.2 `users`

| Column | Used for |
|---|---|
| `email` | The address an email is queued to (frozen into `email_deliveries.to_email`) |
| `full_name` | Loaded with each recipient; not printed in any notification today |
| `is_active` | Inactive users are never recipients, on either channel |

### 7.3 `organizations`

Owns memberships, inbox rows (`notifications.org_id`) and org switches. The processor reads:

| Column | Used for |
|---|---|
| `name` | The parties' names in sourcing, assembly, fab, RFQ, box build, chat, document, payment, catalogue-request and feedback notifications |
| `slug` | `findElecbitsOrgId` finds Elecbits by `slug = 'elecbits'` (`ELECBITS_ORG_SLUG`), the counterparty of feedback and catalogue requests |

### 7.4 Tables read only to build a notification

The processor also reads, never writes: `projects` (type and customer org), `sourcing_projects` /
`assembly_projects` / `fab_projects` / `boxbuild_projects` (the project name), the
`bom_` / `assembly_` / `fab_` / `boxbuild_quote_org_selections` tables (which vendor a quote
acceptance belongs to), `boxbuild_sections` (the section name), `rfq_recipients` joined to
`org_relationships` (which vendors an RFQ still reaches), and `orders` (`order_number`, the buyer
`org_id` and the seller `seller_org_id`, for `payment.verified`). Those reads are not in the
diagram.

Some of the same tables, plus a few more, also give each rule its **participants**, the members
who worked on the record. These columns are the ones the diagram's top-right frame shows:

| Table | Column | Participant | Read by |
|---|---|---|---|
| `projects` | `created_by_membership_id` | The project's creator | `findProjectContext` |
| `bom_quote_org_selections`, `assembly_quote_org_selections`, `fab_quote_org_selections` | `selected_by_membership_id` | Who forwarded each accepted quote | `findProjectContext` |
| `bom_quote_offers`, `assembly_quote_offers`, `fab_quote_offers` | `quoted_by_membership_id` (joined on `selected_offer_id`) | Who priced the forwarded offer | `findProjectContext` |
| same offer tables | `quoted_by_membership_id` where `quoted_by_org_id` = the vendor | The vendor's quoters on the project. Sourcing joins offer → `bom_quote_lines` → `bom_line_items` | `findProjectContext` |
| `boxbuild_projects` | `created_by_membership_id` | The box build project's creator | `findBoxBuildContext` |
| `boxbuild_sections` | `updated_by_membership_id` | The section's last editor | `findBoxBuildContext` |
| `boxbuild_quote_offers` | `quoted_by_membership_id` where `quoted_by_org_id` = the vendor | The vendor's quoters on the project | `findBoxBuildContext` |
| `boxbuild_quote_org_selections` ⟕ `boxbuild_quote_offers` | `selected_by_membership_id`, the offer's `quoted_by_membership_id` | The accepted quote's forwarder and quoter | `findBoxBuildContext` |
| `po_pi_agreements` | `issued_by_membership_id`, `pi_issued_by_membership_id` | The PO issuer and the PI issuer | `findPoPiParticipants` |
| `chat_messages` | `sender_membership_id`, distinct per thread | Everyone who has posted in the thread | `listThreadPosters` |

Three more kinds of participant come on the event payload, because the service already returned
them, so no table is read: a GRN's creator (`grn.issued`, `grn.cancelled`), an IQC task's
inspector, inspected-by and approved-by (IQC task events; the inspector is also the `subject` of
`iqc.task_assigned`), and a facility's manager (`facility.*`).

Every one of these columns is nullable and set to NULL when the membership is deleted. A NULL is
left out, and a participant whose user is inactive, or whose membership isn't on a receiving
face, is dropped (`listActiveContacts`).

---

## 8. What a delete removes

| Deleting | Also removes / changes |
|---|---|
| a `users` row | their memberships, and through those everything below |
| an `organizations` row | its memberships, its members' `notifications` (by `org_id` and by membership), its `org_notification_settings` rows |
| a `memberships` row | its `notifications` and `email_deliveries` rows (cascade). Sets `actor_membership_id` to NULL on notifications it caused for others, and `updated_by_membership_id` to NULL on settings and recipient policies it changed. The participant columns in the source tables are set to NULL too, so that member stops counting as a participant |
| a `notification_event_types` row | nothing (no FKs). The seed deletes the matching event-level `platform_notification_settings` rows itself. It leaves `notification_recipient_policies` rows alone; a row for an event that no longer exists is simply never read |

Nothing deletes old notifications or deliveries: both tables grow without a retention job.

---

## 9. Example: one event, row by row

Asha (vendor member `m-v1` of Volt Circuits) accepts purchase order `PO-0042` from Acme. Acme's
customer face has an owner `m-c1` and a member `m-c2`. Elecbits has switched email off for the
`purchasing` category on the customer portal.

```text
event (SQS, not a table)
  eventId=e-77  type=po.accepted  actor={ m-v1, Volt, vendor }
  payload={ agreementId=a-9, projectId=p-3, customerOrg=Acme, vendorOrg=Volt, poNumber=PO-0042 }

platform_notification_settings
  customer  purchasing  *   in_app=true  email=false

org_notification_settings
  (no row for Acme/customer → both channels on)

notification_recipient_policies
  (no row for po.accepted → the catalogue defaults)

rule po.accepted → counterparty: Acme on the customer face
                   participants (counterparty): the PO issuer, m-c2
strategies       → inApp: counterparty.everyone        email: counterparty.owner
picked           → inApp: m-c1, m-c2                   email: m-c1
actor removed    → (m-v1 is not among them)
settings         → inApp: m-c1, m-c2                   email: none (platform row)

notifications
  e-77  m-c1  org=Acme  customer  po.accepted  actor=m-v1
        "Volt Circuits accepted purchase order PO-0042"
        "The vendor will issue a proforma invoice next."
        target={ kind: po_pi_agreement, id: a-9, projectId: p-3, projectType: component_sourcing }
        success  has_hyperlink=true  read_at=NULL
  e-77  m-c2  (same)

email_deliveries
  (none — email is off for this event on the customer portal)
```

If SQS delivers `e-77` again, both inserts hit `(event_id, membership_id)` and change nothing.
When `m-c1` opens the bell and clicks the row, `read_at` is set on their row only.

Had Elecbits stored `po.accepted | in_app_strategies = {counterparty.participants}`, in-app
would have gone to `m-c2` only, the member who issued the PO. Had `m-c2` since left Acme, it
would have reached nobody: the participants strategy has no fallback.

---

## 10. Migrations

| Migration | Tables affected |
|---|---|
| `0187_add-notifications` | Created the `email_delivery_status` and `notification_type` enums, `notifications` (with `uq_notifications_event_membership` and `idx_notifications_inbox`) and `email_deliveries` (with `uq_email_deliveries_event_membership`), and their foreign keys |
| `0205_add-notification-catalogue-settings-and-recipient-policies` | Created `notification_event_types`, `org_notification_settings` (FK to `organizations`, cascade), `platform_notification_settings` (keyed on `(portal_type, category, event_type)`, so a switch can differ between customer and vendor recipients) and `notification_recipient_policies`, and the `updated_by_membership_id` foreign keys to `memberships` (on delete set null) |

On this branch these tables first came as `0188_add-notification-settings`,
`0189_platform-notification-settings-portal` and `0190_add-notification-recipient-policies`.
Merging `main` in (`e91e41d`) replaced the three with `0205`, numbered above `main`'s own
migrations; the final schema is the same. Run `npm run db:status` on an environment that applied
the old three before applying `0205` there.

`notification_event_types` rows change through the seed, never through migrations.

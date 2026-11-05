# Notifications: who receives them (recipient guide)

How `xor-enterprise-backend-demo` decides who gets each notification, how Elecbits changes that per notification, and the two platform endpoints that do it.

Branch: `feat/notification`. Commits: `6f36146` (strategies) → `c66d3c6` (participants) → `b63b499` (processor reads Elecbits' choice) → `c3b0245` (platform API) → `938f6f8` (`subject` and `self` strategies, Elecbits as a normal vendor counterparty) → `847b873` and `a4e2905` (47 more events: box build quotes and reviews, terms, chat, documents, receiving, quality, inventory, logistics, payments, feedback). The policy table is created by migration `0205_add-notification-catalogue-settings-and-recipient-policies`.

The rest of the system (tables, settings, inbox, Lambdas) is in [notifications.md](notifications.md) and [notifications-tables.md](notifications-tables.md).

---

## 0. The whole thing in one picture

```
 event (e.g. fab.quote_accepted, actor = customer member)
   │
   ▼
 rule ── states FACTS only ─────────────────────────────────────────────┐
   counterparties : the org(s) on the other side of the actor            │
   participants   : who worked on the record, per side (membership ids)  │
   subject        : the one member the event is about, if any            │
   │                                                                      │
   ▼                                                                      │
 strategies per channel ◄── Elecbits' choice (notification_recipient_policies)
   inApp: [...]  email: [...]      else the catalogue default            │
   │                                                                      │
   ▼                                                                      │
 run each strategy → combine → dedupe by membership ◄─────────────────────┘
   │
   ▼
 remove the actor (unless the channel uses `self`) → switches (Elecbits ∧ org)
   → inbox rows + email deliveries
```

**The three ideas:**
1. A **rule never decides who receives anything.** It only says which orgs are on the event, who worked on the record and who the event is about.
2. **Strategies decide**, per channel. They are fixed in code. Elecbits only chooses which ones each notification uses.
3. **Permissions and role names play no part.** An owner can't be trusted to grant a permission, and role names are free text each org invents. Only recorded facts decide.

Strategies decide who is **eligible**. The switches (`/notification-settings`) are separate and only turn channels **off**.

---

## 1. The eight strategies

Every strategy is relative to the **actor** (whoever did the action):

| | Everyone | Owner | Participants |
|---|---|---|---|
| **Counterparty**: the org(s) on the other side; an RFQ fans out to every vendor on it | `counterparty.everyone` | `counterparty.owner` | `counterparty.participants` |
| **My org**: the actor's own org and portal | `myOrg.everyone` | `myOrg.owner` | `myOrg.participants` |

Plus two about single people:

| Strategy | Who exactly |
|---|---|
| `subject` | the one member the event is about (the rule's `subject`, e.g. the inspector a task was assigned to), kept only if active and on the **actor's own** org portal |
| `self` | the actor. The **only** strategy that reaches the person who acted, e.g. a confirmation that their password changed |

| Strategy | Who exactly |
|---|---|
| `*.everyone` | every **active** member of that org portal |
| `*.owner` | the org portal's owner (there's exactly one per org portal) |
| `*.participants` | the rule's participant ids for that side, kept only if still active in that org portal. **Nobody** when none are left: there is no owner fallback |

Rules for combining:
- A channel can use **several** strategies. Their results are combined and deduplicated by membership.
- The **actor is removed** afterwards, whichever strategy picked them — except on a channel that uses `self`, where the actor is kept.
- A channel's list is **never empty.** To stop a notification, use the switches.

`self` is built but **no event supports it yet** (it is waiting for `account.*` events), so the PATCH refuses it everywhere today.

Code: `RECIPIENT_STRATEGIES` and `RECIPIENT_STRATEGY_LABELS` in `notifications.constants.ts`; `STRATEGIES` and `selectRecipients` in `notifications.recipients.ts`; the `self` exception in `processEvent` (`notifications.processor.service.ts`).

---

## 2. Counterparties: which org(s) each event is about

Elecbits is an **ordinary vendor org** here: events meant for Elecbits name the org whose slug is `elecbits` (`findElecbitsOrgId`), on its vendor face. Where an environment has no such org, those events are dropped.

**Cross-org events**

| Events | Actor | Counterparty |
|---|---|---|
| `po.issued`, `pi.accepted`, `pi.rejected` | customer | the vendor org |
| `po.accepted`, `po.rejected`, `pi.issued` | vendor | the customer org |
| `rfq.sent` | customer | the vendor it was sent to |
| `{sourcing,assembly,fab}.project_received`, `boxbuild.requirements_submitted` | customer | every vendor on the project's RFQ (active relationships only) |
| `*.quote_submitted`, `*.quote_withdrawn` (sourcing, assembly, fab, boxbuild) | vendor | the customer org |
| `*.quote_accepted` | customer | each vendor whose quote was accepted (box build: the one accepted vendor) |
| box build section, change-request, stage, run, media and rework events (13) | vendor | the customer org |
| `chat.message_sent` | either side | the other side of the thread: `toOrgId` when a customer writes to a vendor, the project's customer when a vendor writes. Elecbits' platform thread emits nothing |
| `document.shared` | either side | each org the share added, on the face it was shared with |
| `shipment.tracking_updated` | either side of the order | the other side (`otherOrgId` on `otherPortal`) |
| `shipment.status_changed` | either side of the order | the other side, plus the actor's own team by default (`BOTH_SIDES`) |
| `payment.verified` | customer | the order's seller (vendor face), plus the paying team by default (`BOTH_SIDES`) |
| `return_note.created` | customer | the vendor the goods go back to, plus the customer's team by default (`BOTH_SIDES`). A vendor not on the platform → own team only |
| `submission.created`, `catalogue.request_created` | either side | Elecbits, vendor face |

**Own-org events** (no counterparty: only the `myOrg.*` and `subject` strategies reach anyone)

| Events | Actor |
|---|---|
| `*.quote_drafted` (sourcing, assembly, fab, boxbuild) | vendor: a draft stays inside the vendor |
| `boxbuild.project_created` | customer: a new project concerns only its team until it is submitted |
| `terms.created` | customer (purchase terms) or vendor (sales terms) |
| `inward.*`, `grn.*` | customer |
| `iqc.*`, `ncr.*`, `capa.*` | customer |
| `facility.*`, `inventory.item_created`, `stock.*`, `storage.bin_created` | customer or vendor, whichever face the caller used |
| `shipment.challan_issued`, `shipment.challan_cancelled` | vendor (the seller) |

---

## 3. Participants: how they are decided

Each rule names its participants from columns that record **who did something** on the record. That happens in four steps.

**Step 1: the ids are read** — either by a context loader in `notifications.repository.ts`, or straight from the event payload when the service already returned them.

| Source | Reads | Column |
|---|---|---|
| `findProjectContext` | project creator | `projects.created_by_membership_id` |
| | who forwarded each accepted quote | `{bom,assembly,fab}_quote_org_selections.selected_by_membership_id` |
| | who priced the forwarded offer | `{bom,assembly,fab}_quote_offers.quoted_by_membership_id` (joined on `selected_offer_id`) |
| | the vendor's quoters on the project | `*_quote_offers.quoted_by_membership_id` where `quoted_by_org_id` = the vendor. Sourcing joins offer → `bom_quote_lines` → `bom_line_items` |
| `findBoxBuildContext` | project creator, the section's last editor | `boxbuild_projects.created_by_membership_id`, `boxbuild_sections.updated_by_membership_id` |
| | the vendor's quoters | `boxbuild_quote_offers.quoted_by_membership_id` where `quoted_by_org_id` = the vendor |
| | the accepted quote's forwarder and quoter | `boxbuild_quote_org_selections.selected_by_membership_id`, and `boxbuild_quote_offers.quoted_by_membership_id` joined on `selected_offer_id` |
| `findPoPiParticipants` | PO issuer, PI issuer | `po_pi_agreements.issued_by_membership_id`, `pi_issued_by_membership_id` |
| `listThreadPosters` | everyone who has posted in the chat thread | `chat_messages.sender_membership_id`, distinct |
| event payload | GRN creator | `createdByMembershipId` on `grn.*` |
| event payload | IQC task people | `people.inspectorMembershipId`, `inspectedByMembershipId`, `approvedByMembershipId` on IQC task events |
| event payload | facility manager | `managerMembershipId` on `facility.*` |

**Step 2: the rule picks which ids count, and on which side**

| Event | Side | Participants |
|---|---|---|
| `po.accepted`, `po.rejected`, `pi.issued` | counterparty (customer) | the PO issuer |
| `pi.accepted`, `pi.rejected` | counterparty (vendor) | the PI issuer |
| `*.quote_submitted`, `*.quote_withdrawn` | counterparty (customer) | the project's creator |
| `*.quote_accepted` | counterparty (accepted vendors) | the forwarder + the quoter |
| `*.quote_drafted` | my org (the vendor) | the vendor's members who priced the project |
| box build, 13 vendor review / production events | counterparty (customer) | the creator + the section's last editor (the editor only when the event names a section) |
| `chat.message_sent` | counterparty | everyone who has posted in the thread (only those on the receiving side survive step 3) |
| `grn.issued`, `grn.cancelled` | my org | the GRN's creator |
| IQC task events (`task_assigned` … `lot_putaway`, 7) | my org | the task's inspector, who inspected and who approved |
| `facility.plant_created`, `facility.warehouse_created` | my org | the facility's manager |
| everything else | none | nobody on the receiving side has acted yet, or the record names no one |

The issuer is the actor in `po.issued` and `pi.issued`. They only become a participant when the other side answers their document. Null columns, for example a deleted member's, are left out.

**The subject.** One rule also names a `subject`: `iqc.task_assigned` names the assigned inspector. The `subject` strategy checks them against the actor's own org portal, since the person an event is about belongs to the org that acted on them.

**Step 3: the strategy keeps only valid people** (`listActiveContacts(ids, faces)`)
- An id is kept only if the user is **active** and the membership is in **one of the receiving org portals** (the counterparty faces for `counterparty.participants`, the actor's own face for `myOrg.participants`, `subject` and `self`).
- Someone who left, or who belongs to an org that isn't receiving the event, is dropped. A participant can never reach past the event's parties.

**Step 4: the usual steps**
Results are combined with the channel's other strategies and deduplicated, then the actor is removed (unless the channel uses `self`) and the switches are applied.

---

## 4. What each notification can use, and its default

| Catalogue set | Events | Supported | Default |
|---|---|---|---|
| `CROSS_ORG` | 10: `po.issued`, `rfq.sent`, `{sourcing,assembly,fab}.project_received`, `boxbuild.requirements_submitted`, `document.shared`, `catalogue.request_created`, `shipment.tracking_updated`, `submission.created` | counterparty and myOrg × everyone, owner | in-app `counterparty.everyone`, email `counterparty.owner` |
| `CROSS_ORG_ON_RECORD` | 31: PO/PI responses, quote submitted/withdrawn/accepted (×4 project types), box build reviews, resets, change-request withdrawals and production, `chat.message_sent` | the above + `counterparty.participants` | same |
| `BOTH_SIDES` | 3: `return_note.created`, `shipment.status_changed`, `payment.verified` | same as `CROSS_ORG` | in-app `counterparty.everyone` + `myOrg.everyone`, email `counterparty.owner` + `myOrg.owner` |
| `OWN_ORG` | 14: `*.quote_drafted` (×4), `grn.issued`, `grn.cancelled`, IQC task events after assignment (6), `facility.plant_created`, `facility.warehouse_created` | myOrg × everyone, owner, participants | in-app `myOrg.everyone`, email `myOrg.owner` |
| `OWN_ORG_ONLY` | 20: `boxbuild.project_created`, `terms.created`, `inward.*`, `grn.created`, `iqc.tasks_generated`, `iqc.aql_plan_created`, `iqc.checklist_*`, `ncr.*`, `capa.*`, `inventory.item_created`, `stock.*`, `storage.bin_created`, `shipment.challan_*` | myOrg × everyone, owner | same as `OWN_ORG` |
| `SUBJECT_IN_ORG` | 1: `iqc.task_assigned` | `subject`, myOrg × everyone, owner, participants | in-app `subject` + `myOrg.owner`, email `subject` |

The cross-org defaults reproduce the behaviour before strategies existed. Participants are **offered**, not on by default. Every event's set is listed in [notifications.md §8.2](notifications.md#82-every-event).

Code: `recipients: { supported, defaults }` on each entry in `notifications.catalogue.ts`.

---

## 5. How Elecbits' choice is applied (processor)

```
processEvent
  → rule.prepare                                 counterparties, participants, subject
  → findRecipientPolicy(event.type)              one read by primary key
  → strategiesFor(catalogue entry, row)          per channel:
        row null / channel null          → default
        every stored name supported      → the stored list
        any stored name unsupported      → default for that channel + a warn log
  → selectRecipients(actor, counterparties, participants, subject, strategies)
  → drop the actor on every channel whose strategies don't include `self`
```

The **same `strategiesFor`** builds `effective` in the platform GET, so the screen always shows what the processor does.

---

## 6. The endpoints

All paths are under `/api/v1` and need `Authorization: Bearer <token>`. Both are platform-only; orgs can never change who receives notifications.

| # | Method | Path | Who |
|---|---|---|---|
| 9 | `GET` | `/platform/notification-recipient-policies` | any platform staff member |
| 10 | `PATCH` | `/platform/notification-recipient-policies` | the platform **owner** |

### GET `/platform/notification-recipient-policies`

**Request:** none. **200:** `NotificationRecipientPolicies`

```json
{
  "strategies": [
    {
      "key": "counterparty.participants",
      "label": "People on the record (other party)",
      "description": "Members of the other side who worked on this record, e.g. whoever issued the PO. Reaches nobody when none did."
    },
    {
      "key": "subject",
      "label": "The member it is about",
      "description": "The one member the notification concerns, e.g. the inspector a task was assigned to."
    }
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
| `strategies` | all 8 strategies with labels, for the picker (`self` included, though no event supports it yet) |
| `categories` | all 16 categories in order; `events` is empty when a category has none yet (`network`, `team`, `account`) |
| `recipientPortals` | the portal(s) whose inbox this notification lands in (`customer` / `vendor`), from the catalogue's `recipientPortals`. For grouping the screen only. Events either face can cause or receive (terms, chat, documents, inventory, return notes, shipment status, payments) list both |
| `supported` | what this notification can use; the PATCH refuses anything else |
| `default` | used when Elecbits chose nothing |
| `selected` | what Elecbits stored, per channel; `null` = the default |
| `effective` | what the processor uses. Equals `selected` unless a stored name is no longer supported, in which case that channel shows the default |

The stored choice has no customer/vendor split: strategies are relative to the actor, so one row
covers the event wherever it is heard. `recipientPortals` is enough to show customer and vendor
notifications separately without a portal column.

### PATCH `/platform/notification-recipient-policies` (platform owner)

**Body:** `UpdateNotificationRecipientPolicies`

```json
{
  "policies": [
    { "eventType": "po.accepted", "inApp": ["counterparty.participants", "counterparty.owner"] },
    { "eventType": "fab.quote_submitted", "inApp": null, "email": null }
  ]
}
```

| Field | Type | Meaning |
|---|---|---|
| `policies` | 1–100 items, each `eventType` at most once | applied **all or nothing** |
| `eventType` | string | a notification type |
| `inApp`, `email` | list \| `null` \| omitted | **list** (1–8 strategies, each once) replaces that channel's strategies; **`null`** resets it to the default; **omitted** keeps the current choice. Send at least one |

**200:** the policies after the change, the same shape as the GET.

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | an unknown strategy name, an empty or duplicate list, the same event twice, no channel, an unknown key, or an empty or oversized batch |
| 403 | `FORBIDDEN` | not platform staff, or not the platform owner |
| 422 | `NOTIFICATION_EVENT_UNKNOWN` | `eventType` isn't a notification |
| 422 | `NOTIFICATION_STRATEGY_UNSUPPORTED` | the event doesn't support a named strategy (e.g. participants on `po.issued`, `counterparty.*` on a draft or an own-team event, `subject` on anything but `iqc.task_assigned`, `self` on any event) |

On any 422, **nothing** in the batch is saved.

### Recipes

| Goal | Change |
|---|---|
| PO answers go to whoever raised the PO, plus the owner | `{ "eventType": "po.accepted", "inApp": ["counterparty.participants", "counterparty.owner"], "email": ["counterparty.participants", "counterparty.owner"] }` |
| Quotes reach only the person who created the project, by email | `{ "eventType": "fab.quote_submitted", "email": ["counterparty.participants"] }` (reaches nobody if the creator left) |
| Tell my own team when we issue a PO | `{ "eventType": "po.issued", "inApp": ["counterparty.everyone", "myOrg.everyone"] }` |
| Inspection progress only to the people on the task | `{ "eventType": "iqc.results_submitted", "inApp": ["myOrg.participants"], "email": ["myOrg.participants"] }` |
| Chat messages only to people already in the conversation, plus the owner | `{ "eventType": "chat.message_sent", "inApp": ["counterparty.participants", "counterparty.owner"] }` |
| Assignments by email to the assignee and the owner | `{ "eventType": "iqc.task_assigned", "email": ["subject", "myOrg.owner"] }` |
| Undo everything for an event | `{ "eventType": "po.accepted", "inApp": null, "email": null }` (the row is deleted) |

---

## 7. Storage

`notification_recipient_policies`, created by migration `0205_add-notification-catalogue-settings-and-recipient-policies` (it was `0190` before `main` was merged into the branch).
Column-by-column reference: [notifications-tables.md §6.3](notifications-tables.md#63-notification_recipient_policies).

| Column | |
|---|---|
| `event_type` **PK** | one row per notification |
| `in_app_strategies` `text[]` | null = default |
| `email_strategies` `text[]` | null = default |
| `updated_by_membership_id`, `updated_at` | who changed it last |

- **Only overrides are stored.** Resetting both channels deletes the row.
- **No portal column:** strategies are already relative to the actor.
- **Strategy names are plain text,** not a Postgres enum, checked against the code on write. Adding `subject` and `self` needed no migration.
- **No foreign key to `notification_event_types`:** the seed rewrites that table.
- **Audit:** `updated_by_membership_id` plus an `info` log with the membership and the changes. The codebase has no general `audit_log` table.

---

## 8. Files

| File | Holds |
|---|---|
| `notifications.constants.ts` | `RECIPIENT_STRATEGIES`, `RECIPIENT_STRATEGY_LABELS` |
| `notifications.catalogue.ts` | the six recipient sets and each event's `recipients: { supported, defaults }` |
| `rules/*.rules.ts`, `rules/project.helpers.ts`, `rules/counterparty.ts` | each event's counterparties, participants and subject |
| `rules/define.ts` | passes `subject` through `plainRule` / `contextRule` |
| `notifications.repository.ts` | context loaders (`findProjectContext`, `findBoxBuildContext`, `findPoPiParticipants`, `findProjectParties`, `listThreadPosters`, `findOrderParties`, `findOrgName`, `findElecbitsOrgId`), `listActiveContacts`, `findRecipientPolicy` |
| `notifications.recipients.ts` | `STRATEGIES`, `strategiesFor`, `selectRecipients` |
| `notifications.processor.service.ts` | reads the policy, logs stale rows, runs the strategies, keeps the actor only on a `self` channel |
| `notifications.recipient-policies.{schema,repository,dto,service,controller,routes,docs}.ts` | the platform API |
| `src/routes/platform/index.ts` | mounts it at `/notification-recipient-policies` |
| `src/db/schema/notifications.ts` | `notificationRecipientPolicies` |
| `migrations/0205_add-notification-catalogue-settings-and-recipient-policies.sql` | creates the table (with the settings and catalogue tables) and its FK to `memberships` |
| `src/shared/constants/constants.ts` | `ELECBITS_ORG_SLUG` |
| `docs/45-notification-endpoints-api.md` | endpoints #9 and #10 |

**Frontend** (`xor-enterprise-frontend-demo`):

| File | Holds |
|---|---|
| `src/services/api/platformNotificationRecipients.api.service.ts` | GET and PATCH |
| `src/types/services/api/platformNotificationRecipients.api.type.ts` | the wire shapes. Its strategy type still lists only the six original strategies |
| `src/hooks/Platform/notificationRecipients/` | `useNotificationRecipientPolicies`, `useUpdateNotificationRecipientPolicies` |
| `src/components/Platform/NotificationSettings/NotificationRecipientsPanel.component.tsx` | the "Who gets them" tab: loads, filters by portal, saves |
| `src/components/Platform/NotificationSettings/NotificationRecipientsCategoryCard.component.tsx` | one category: per event, the strategy toggles for in-app and email |
| `src/pages/Platform/NotificationSettings/NotificationSettings.page.tsx` | the tabs (`?tab=recipients`) and the Customer/Vendor switch (`?portal=vendor`) |

---

## 9. Limits and open points

- **Needs migration `0205` in every environment.** Where it hasn't run, the policy endpoints return 500 and the processor's policy read fails on every event. Deploy the migration with or before the Lambdas. An environment that applied the branch's old `0188`–`0190` already has the tables.
- **Not tested against a real database yet:** the upsert-then-delete SQL and the participant queries.
- **Not confirmed:** `boxbuild_sections.updated_by_membership_id` is assumed to be the customer's editor (vendor edits live in `boxbuild_section_vendor_specs`). The box build code that writes it hasn't been traced.
- **`self` has no event yet.** It waits for `account.*` events. `member.removed`, the other planned `subject` case, has no event yet either.
- **Events for Elecbits** (`submission.created`, `catalogue.request_created`) are dropped where no org has the slug `elecbits`.
- **Chat participants are everyone who has posted** in the thread, on the receiving side. Someone who only reads a thread is never a participant.
- **Frontend:** the platform screen is built: the "Who gets them" tab of `/platform/notification-settings`. Each toggle saves one channel of one event straight away. Choosing exactly the default again sends `null`, so the row is cleared instead of storing a copy. A channel's last strategy can't be turned off, and a channel left only on participants carries a note that it may reach nobody. Its strategy type does not include `subject` and `self` yet.

# Notifications: who receives them (recipient guide)

How `xor-enterprise-backend-demo` decides who gets each notification, how Elecbits changes that per notification, and the two platform endpoints that do it.

Branch: `feat/notification`. Commits: `6f36146` (strategies) → `c66d3c6` (participants) → `b63b499` (processor reads Elecbits' choice) → `c3b0245` (platform API). Since then: migration `0190_add-notification-recipient-policies`, `recipientPortals` on each event in the GET, and the platform screen in the frontend.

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
   │                                                                      │
   ▼                                                                      │
 strategies per channel ◄── Elecbits' choice (notification_recipient_policies)
   inApp: [...]  email: [...]      else the catalogue default            │
   │                                                                      │
   ▼                                                                      │
 run each strategy → combine → dedupe by membership ◄─────────────────────┘
   │
   ▼
 remove the actor → switches (Elecbits ∧ org) → inbox rows + email deliveries
```

**The three ideas:**
1. A **rule never decides who receives anything.** It only says which orgs are on the event and who worked on the record.
2. **Strategies decide**, per channel. They are fixed in code. Elecbits only chooses which ones each notification uses.
3. **Permissions and role names play no part.** An owner can't be trusted to grant a permission, and role names are free text each org invents. Only recorded facts decide.

Strategies decide who is **eligible**. The switches (`/notification-settings`) are separate and only turn channels **off**.

---

## 1. The six strategies

Every strategy is relative to the **actor** (whoever did the action):

| | Everyone | Owner | Participants |
|---|---|---|---|
| **Counterparty**: the org(s) on the other side; an RFQ fans out to every vendor on it | `counterparty.everyone` | `counterparty.owner` | `counterparty.participants` |
| **My org**: the actor's own org and portal | `myOrg.everyone` | `myOrg.owner` | `myOrg.participants` |

| Strategy | Who exactly |
|---|---|
| `*.everyone` | every **active** member of that org portal |
| `*.owner` | the org portal's owner (there's exactly one per org portal) |
| `*.participants` | the rule's participant ids for that side, kept only if still active in that org portal. **Nobody** when none are left: there is no owner fallback |

Rules for combining:
- A channel can use **several** strategies. Their results are combined and deduplicated by membership.
- The **actor is always removed** afterwards, whichever strategy picked them.
- A channel's list is **never empty.** To stop a notification, use the switches.

Code: `RECIPIENT_STRATEGIES` and `RECIPIENT_STRATEGY_LABELS` in `notifications.constants.ts`; `STRATEGIES` and `selectRecipients` in `notifications.recipients.ts`.

---

## 2. Counterparties: which org(s) each event is about

| Events | Actor | Counterparty |
|---|---|---|
| `po.issued`, `pi.accepted`, `pi.rejected` | customer | the vendor org |
| `po.accepted`, `po.rejected`, `pi.issued` | vendor | the customer org |
| `rfq.sent` | customer | the vendor it was sent to |
| `{sourcing,assembly,fab}.project_received`, `boxbuild.requirements_submitted` | customer | every vendor on the project's RFQ (active relationships only) |
| `*.quote_submitted`, `*.quote_withdrawn` | vendor | the customer org |
| `*.quote_accepted` | customer | each vendor whose quote was accepted |
| `*.quote_drafted` | vendor | **none**: a draft stays inside the vendor, so only `myOrg.*` applies |
| box build section, stage and rework events (9) | vendor | the customer org |

---

## 3. Participants: how they are decided

Each rule names its participants from columns that record **who did something** on the record. That happens in four steps.

**Step 1: the rule's context loader reads the ids** (`notifications.repository.ts`)

| Loader | Reads | Column |
|---|---|---|
| `findProjectContext` | project creator | `projects.created_by_membership_id` |
| | who forwarded each accepted quote | `*_quote_org_selections.selected_by_membership_id` |
| | who priced the forwarded offer | `*_quote_offers.quoted_by_membership_id` (joined on `selected_offer_id`) |
| | the vendor's quoters on the project | `*_quote_offers.quoted_by_membership_id` where `quoted_by_org_id` = the vendor. Sourcing joins offer → `bom_quote_lines` → `bom_line_items` |
| `findBoxBuildContext` | project creator, the section's last editor | `boxbuild_projects.created_by_membership_id`, `boxbuild_sections.updated_by_membership_id` |
| `findPoPiParticipants` | PO issuer, PI issuer | `po_pi_agreements.issued_by_membership_id`, `pi_issued_by_membership_id` |

**Step 2: the rule picks which ids count, and on which side**

| Event | Side | Participants |
|---|---|---|
| `po.accepted`, `po.rejected`, `pi.issued` | counterparty (customer) | the PO issuer |
| `pi.accepted`, `pi.rejected` | counterparty (vendor) | the PI issuer |
| `*.quote_submitted`, `*.quote_withdrawn` | counterparty (customer) | the project's creator |
| `*.quote_accepted` | counterparty (accepted vendors) | the forwarder + the quoter |
| `*.quote_drafted` | my org (the vendor) | the vendor's members who priced the project |
| box build, 9 vendor-action events | counterparty (customer) | the creator + the section's last editor (the editor only when the event names a section) |
| `po.issued`, `rfq.sent`, `*.project_received`, `boxbuild.requirements_submitted` | none | nobody on the receiving side has acted yet |

The issuer is the actor in `po.issued` and `pi.issued`. They only become a participant when the other side answers their document. Null columns, for example a deleted member's, are left out.

**Step 3: the strategy keeps only valid people** (`listActiveContacts(ids, faces)`)
- An id is kept only if the user is **active** and the membership is in **one of the receiving org portals**.
- Someone who left, or who belongs to an org that isn't receiving the event, is dropped. A participant can never reach past the event's parties.

**Step 4: the usual steps**
Results are combined with the channel's other strategies and deduplicated, then the actor is removed and the switches are applied.

---

## 4. What each notification can use, and its default

| Catalogue set | Events | Supported | Default |
|---|---|---|---|
| `CROSS_ORG` | 6: `po.issued`, `rfq.sent`, `*.project_received`, `boxbuild.requirements_submitted` | counterparty and myOrg × everyone, owner | in-app `counterparty.everyone`, email `counterparty.owner` |
| `CROSS_ORG_ON_RECORD` | 23: PO/PI responses, quote submitted/withdrawn/accepted, box build reviews and production | the above + `counterparty.participants` | same |
| `OWN_ORG` | 3: `*.quote_drafted` | myOrg × everyone, owner, participants | in-app `myOrg.everyone`, email `myOrg.owner` |

The defaults reproduce the behaviour before strategies existed. Participants are **offered**, not on by default.

Code: `recipients: { supported, defaults }` on each entry in `notifications.catalogue.ts`.

---

## 5. How Elecbits' choice is applied (processor)

```
processEvent
  → findRecipientPolicy(event.type)              one read by primary key
  → strategiesFor(catalogue entry, row)          per channel:
        row null / channel null          → default
        every stored name supported      → the stored list
        any stored name unsupported      → default for that channel + a warn log
  → selectRecipients(actor, counterparties, participants, strategies)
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
| `strategies` | all 6 strategies with labels, for the picker |
| `categories` | all 16 categories in order; `events` is empty when a category has none yet |
| `recipientPortals` | the portal(s) whose inbox this notification lands in (`customer` / `vendor`), from the catalogue's `recipientPortals`. For grouping the screen only |
| `supported` | what this notification can use; the PATCH refuses anything else |
| `default` | used when Elecbits chose nothing |
| `selected` | what Elecbits stored, per channel; `null` = the default |
| `effective` | what the processor uses. Equals `selected` unless a stored name is no longer supported, in which case that channel shows the default |

The stored choice has no customer/vendor split: strategies are relative to the actor. Each event
already has one recipient portal, so `recipientPortals` is enough to show customer and vendor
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
| `inApp`, `email` | list \| `null` \| omitted | **list** (1–6 strategies, each once) replaces that channel's strategies; **`null`** resets it to the default; **omitted** keeps the current choice. Send at least one |

**200:** the policies after the change, the same shape as the GET.

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | an unknown strategy name, an empty or duplicate list, the same event twice, no channel, an unknown key, or an empty or oversized batch |
| 403 | `FORBIDDEN` | not platform staff, or not the platform owner |
| 422 | `NOTIFICATION_EVENT_UNKNOWN` | `eventType` isn't a notification |
| 422 | `NOTIFICATION_STRATEGY_UNSUPPORTED` | the event doesn't support a named strategy (e.g. participants on `po.issued`, or `counterparty.*` on a draft) |

On any 422, **nothing** in the batch is saved.

### Recipes

| Goal | Change |
|---|---|
| PO answers go to whoever raised the PO, plus the owner | `{ "eventType": "po.accepted", "inApp": ["counterparty.participants", "counterparty.owner"], "email": ["counterparty.participants", "counterparty.owner"] }` |
| Quotes reach only the person who created the project, by email | `{ "eventType": "fab.quote_submitted", "email": ["counterparty.participants"] }` (reaches nobody if the creator left) |
| Tell my own team when we issue a PO | `{ "eventType": "po.issued", "inApp": ["counterparty.everyone", "myOrg.everyone"] }` |
| Undo everything for an event | `{ "eventType": "po.accepted", "inApp": null, "email": null }` (the row is deleted) |

---

## 7. Storage

`notification_recipient_policies`, created by migration `0190_add-notification-recipient-policies`.
Column-by-column reference: [notifications-tables.md §6.3](notifications-tables.md#63-notification_recipient_policies).

| Column | |
|---|---|
| `event_type` **PK** | one row per notification |
| `in_app_strategies` `text[]` | null = default |
| `email_strategies` `text[]` | null = default |
| `updated_by_membership_id`, `updated_at` | who changed it last |

- **Only overrides are stored.** Resetting both channels deletes the row.
- **No portal column:** strategies are already relative to the actor.
- **Strategy names are plain text,** not a Postgres enum, checked against the code on write. Adding a strategy needs no migration.
- **No foreign key to `notification_event_types`:** the seed rewrites that table.
- **Audit:** `updated_by_membership_id` plus an `info` log with the membership and the changes. The codebase has no general `audit_log` table.

---

## 8. Files

| File | Holds |
|---|---|
| `notifications.constants.ts` | `RECIPIENT_STRATEGIES`, `RECIPIENT_STRATEGY_LABELS` |
| `notifications.catalogue.ts` | each event's `recipients: { supported, defaults }` |
| `rules/*.rules.ts`, `rules/project.helpers.ts`, `rules/counterparty.ts` | each event's counterparties and participants |
| `notifications.repository.ts` | context loaders, `findPoPiParticipants`, `listActiveContacts`, `findRecipientPolicy` |
| `notifications.recipients.ts` | `STRATEGIES`, `strategiesFor`, `selectRecipients` |
| `notifications.processor.service.ts` | reads the policy, logs stale rows, runs the strategies |
| `notifications.recipient-policies.{schema,repository,dto,service,controller,routes,docs}.ts` | the platform API |
| `src/routes/platform/index.ts` | mounts it at `/notification-recipient-policies` |
| `src/db/schema/notifications.ts` | `notificationRecipientPolicies` |
| `migrations/0190_add-notification-recipient-policies.sql` | creates the table and its FK to `memberships` |
| `docs/45-notification-endpoints-api.md` | endpoints #9 and #10 |

**Frontend** (`xor-enterprise-frontend-demo`):

| File | Holds |
|---|---|
| `src/services/api/platformNotificationRecipients.api.service.ts` | GET and PATCH |
| `src/types/services/api/platformNotificationRecipients.api.type.ts` | the wire shapes |
| `src/hooks/Platform/notificationRecipients/` | `useNotificationRecipientPolicies`, `useUpdateNotificationRecipientPolicies` |
| `src/components/Platform/NotificationSettings/NotificationRecipientsPanel.component.tsx` | the "Who gets them" tab: loads, filters by portal, saves |
| `src/components/Platform/NotificationSettings/NotificationRecipientsCategoryCard.component.tsx` | one category: per event, the strategy toggles for in-app and email |
| `src/pages/Platform/NotificationSettings/NotificationSettings.page.tsx` | the tabs (`?tab=recipients`) and the Customer/Vendor switch (`?portal=vendor`) |

---

## 9. Limits and open points

- **Needs migration `0190` in every environment.** Where it hasn't run, the policy endpoints return 500 and the processor's policy read fails on every event. Deploy the migration with or before the Lambdas.
- **Not tested against a real database yet:** the upsert-then-delete SQL and the participant queries.
- **Not confirmed:** `boxbuild_sections.updated_by_membership_id` is assumed to be the customer's editor (vendor edits live in `boxbuild_section_vendor_specs`). The box build code that writes it hasn't been traced.
- **Strategies still to come, with their events:**
  - `subject`: the member an event is about (`iqc.task_assigned`, `member.removed`);
  - `self`: `account.*`. This one must skip removing the actor;
  - webhook events (`payment.*`) have no actor, so they need fixed sides instead of "my org".
- **Frontend:** the platform screen is built: the "Who gets them" tab of `/platform/notification-settings`. Each toggle saves one channel of one event straight away. Choosing exactly the default again sends `null`, so the row is cleared instead of storing a copy. A channel's last strategy can't be turned off, and a channel left only on participants carries a note that it may reach nobody.

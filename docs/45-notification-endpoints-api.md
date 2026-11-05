# 45 — Notification endpoints: requests and responses

The HTTP contract for every notification endpoint: the **inbox** (a member's own notifications), the **org switch** (an org's whole notification system), the **Platform switches** (categories and single events, per portal), and the **recipient policies** (who receives each notification). The schemas are the Zod schemas in `src/features/notifications/notifications.inbox.schema.ts`, `notifications.settings.schema.ts` and `notifications.recipient-policies.schema.ts`. Swagger (`/docs`) is generated from the same schemas. How settings are applied is in docs/44 §1.

All paths are under `/api/v1`. Every endpoint needs `Authorization: Bearer <token>`.

| # | Method | Path | Who can call |
|---|---|---|---|
| 1 | `GET` | `/{portal}/orgs/{orgId}/notifications` | any member of the org |
| 2 | `GET` | `/{portal}/orgs/{orgId}/notifications/unread-count` | any member |
| 3 | `POST` | `/{portal}/orgs/{orgId}/notifications/read` | any member |
| 4 | `POST` | `/{portal}/orgs/{orgId}/notifications/read-all` | any member |
| 5 | `GET` | `/{portal}/orgs/{orgId}/notification-settings` | any member |
| 6 | `PATCH` | `/{portal}/orgs/{orgId}/notification-settings` | the org **owner** |
| 7 | `GET` | `/platform/notification-settings` | any platform staff member |
| 8 | `PATCH` | `/platform/notification-settings` | the platform **owner** |
| 9 | `GET` | `/platform/notification-recipient-policies` | any platform staff member |
| 10 | `PATCH` | `/platform/notification-recipient-policies` | the platform **owner** |

`{portal}` is `customer` or `vendor`: each portal has its own inbox and its own switch. `{orgId}` is a UUID, and the caller must be a member of that org on that portal.

## Errors (every endpoint)

```json
{
  "error": { "message": "Only an owner can do this", "code": "FORBIDDEN", "details": "…optional…" },
  "requestId": "f0b1…"
}
```

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | the body or query fails validation |
| 401 | `UNAUTHORIZED` | no token, or an invalid one |
| 403 | `FORBIDDEN` | not a member of the org (or not platform staff), or not the owner where one is required |
| 422 | endpoint-specific, see #8 | the request is well formed but not allowed |

---

## Inbox

Every inbox call is the **caller's own** inbox in that org and portal. No request names a member, and another member's notification ids are ignored, not refused.

### 1. `GET /{portal}/orgs/{orgId}/notifications`: list my notifications

**Query** (all optional)

| Param | Type | Default | Notes |
|---|---|---|---|
| `unread` | `"true"` \| `"false"` | all | `true`: unread only |
| `limit` | integer 1–100 | 20 | page size |
| `offset` | integer ≥ 0 | 0 | |
| `search` | string 1–100 | – | case-insensitive, matched in the title or body |
| `from` | `YYYY-MM-DD` | – | from the start of that day, India time (IST) |
| `to` | `YYYY-MM-DD` | – | to the end of that day (IST); `from` after `to` is a 400 |
| `sort` | `newest` \| `oldest` | `newest` | by arrival |

**200 response:** `NotificationList`
```json
{
  "items": [
    {
      "id": "6f1c…",
      "type": "fab.quote_submitted",
      "title": "Vend Ltd sent a quote for Board X",
      "body": "Compare it with the other quotes and accept the one you want.",
      "target": { "kind": "project_quotes", "id": "a3d2…", "projectId": "a3d2…", "projectType": "pcb_fabrication" },
      "notificationType": "info",
      "hasHyperlink": true,
      "read": false,
      "readAt": null,
      "createdAt": "2026-10-31T09:12:44.120Z"
    }
  ],
  "pagination": { "total": 37, "limit": 20, "offset": 0 }
}
```

| Field | Type | Notes |
|---|---|---|
| `type` | string | the event type, e.g. `po.issued`: lets the client pick an icon |
| `target.kind` | string | `po_pi_agreement`, `project`, `project_quotes`, `boxbuild_review`, `boxbuild_production` |
| `target.projectType` | `component_sourcing` \| `pcb_assembly` \| `pcb_fabrication` \| `boxbuild` | optional: needed for customer-portal project links |
| `notificationType` | `info` \| `success` \| `warning` | icon and colour |
| `hasHyperlink` | boolean | render `target` as a link only when true |
| `readAt` | ISO datetime \| null | null = unread |
| `pagination.total` | integer | how many match the filters |

### 2. `GET /{portal}/orgs/{orgId}/notifications/unread-count`: the bell badge

**Request:** none. **200:**
```json
{ "unreadCount": 4 }
```

### 3. `POST /{portal}/orgs/{orgId}/notifications/read`: mark some read

**Body:** `MarkNotificationsRead`
```json
{ "ids": ["6f1c…", "92ab…"] }
```
- `ids`: 1–100 UUIDs. Ids that are already read, or not the caller's, are ignored.

**200:** `MarkNotificationsReadResult`
```json
{ "updated": 2, "unreadCount": 2 }
```
- `updated`: the rows actually changed.
- `unreadCount`: the count after the change, so the badge updates without a second call.

### 4. `POST /{portal}/orgs/{orgId}/notifications/read-all`: mark all read

**Request:** none. **200:** same shape as #3: `{ "updated": 4, "unreadCount": 0 }`.

---

## Org switch: the org's whole notification system

One switch per channel for the org's `{portal}` side; customer and vendor sides are switched separately. **Everything is on until the owner switches it off.** Mandatory notifications go out regardless. Org users can't switch single notifications or categories; only the platform can (#7, #8).

### 5. `GET /{portal}/orgs/{orgId}/notification-settings`

**Request:** none. **200:** `OrgNotificationSettings`
```json
{ "inApp": true, "email": false }
```

### 6. `PATCH /{portal}/orgs/{orgId}/notification-settings` (owner)

**Body:** `UpdateOrgNotificationSettings`. Send `inApp`, `email`, or both. A channel left out keeps its state. Unknown keys are a 400, and so is an empty body.
```json
{ "email": false }
```

**200:** the switch after the change, the same shape as #5:
```json
{ "inApp": true, "email": false }
```

| Status | When |
|---|---|
| 400 | empty body, a non-boolean value, or an unknown key |
| 403 | not a member, or not the owner |

---

## Platform switches: categories and single events, per portal

The platform switches a **whole category** or **one event**, separately for **customer** and **vendor** recipients, for every org at once. No org can turn a switch back on. **Everything is on until switched off.** A notification goes out on a channel only if the platform's category switch, the platform's event switch **and** the recipient org's switch (#6) all allow it.

### 7. `GET /platform/notification-settings`

**Request:** none. **200:** `PlatformNotificationSettings`: one list per recipient portal.
```json
{
  "customer": [
    {
      "category": "fab",
      "label": "PCB Fabrication",
      "enabled": { "inApp": true, "email": false },
      "events": [
        {
          "eventType": "fab.quote_submitted",
          "label": "Quote received",
          "description": "A vendor sent a quote on your project.",
          "mandatory": false,
          "enabled": { "inApp": true, "email": false }
        },
        { "eventType": "fab.quote_withdrawn", "label": "Quote withdrawn", "description": "…", "mandatory": false,
          "enabled": { "inApp": true, "email": false } }
      ]
    },
    { "category": "quality", "label": "Quality (IQC, NCR, CAPA)", "enabled": { "inApp": true, "email": true }, "events": [] }
  ],
  "vendor": [
    {
      "category": "fab",
      "label": "PCB Fabrication",
      "enabled": { "inApp": true, "email": true },
      "events": [
        { "eventType": "fab.project_created", "label": "PCB Fabrication project created", "description": "…", "mandatory": false,
          "enabled": { "inApp": true, "email": true } },
        { "eventType": "fab.quote_drafted", "...": "…" },
        { "eventType": "fab.quote_accepted", "...": "…" }
      ]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `customer` / `vendor` | the switches for notifications **received** on that portal. Each always lists **all 16 categories**, in the same order |
| `category`, `label` | the category key and its display name |
| `enabled` (on a category) | the category-level switch on this portal (`eventType: "*"`) |
| `events` | the category's notifications that this portal receives; **empty** when there are none yet |
| `events[].enabled` | the event's **effective** state on this portal: its own switch AND its category's |
| `events[].mandatory` | true: no switch applies, and the `PATCH` refuses to switch it off |

Categories, in order: `sourcing`, `assembly`, `fab`, `boxbuild`, `rfq`, `purchasing`, `payments`, `logistics`, `receiving`, `quality`, `inventory`, `messages`, `documents`, `network`, `team`, `account`.

### 8. `PATCH /platform/notification-settings` (platform owner)

**Body:** `UpdatePlatformNotificationSettings`: 1–100 changes, applied **all or nothing**.
```json
{
  "settings": [
    { "portalType": "customer", "category": "fab", "eventType": "*", "inApp": true, "email": false },
    { "portalType": "vendor", "category": "sourcing", "eventType": "sourcing.quote_drafted", "inApp": false, "email": false }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `portalType` | `customer` \| `vendor` | the recipients the switch applies to |
| `category` | one of the 16 categories | |
| `eventType` | `"*"` or an event type | `"*"` switches the whole category on that portal |
| `inApp`, `email` | boolean | both `true` clears the switch (back to the default "on") |

**200:** the switches after the change, the same shape as #7.

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | invalid body: an unknown category or portal, an empty list, more than 100 changes, or an unknown key |
| 403 | `FORBIDDEN` | not platform staff, or not the platform owner |
| 422 | `NOTIFICATION_EVENT_UNKNOWN` | `eventType` isn't a notification, or isn't in that `category` |
| 422 | `NOTIFICATION_EVENT_NOT_ON_PORTAL` | the event is never received on that `portalType` (e.g. `fab.quote_accepted` on `customer`) |
| 422 | `NOTIFICATION_EVENT_MANDATORY` | switching a mandatory event off |

On any 422, **nothing** in the batch is saved.

---

## Recipient policies: who receives each notification

The platform chooses, per notification and per channel, which **recipient strategies** decide who receives it. The strategies are fixed in code and are relative to whoever acted, so there is no customer/vendor split:

| Strategy | Who |
|---|---|
| `counterparty.everyone` | every active member of the org(s) on the other side |
| `counterparty.owner` | the owner of the org(s) on the other side |
| `counterparty.participants` | members of the other side who worked on the record (e.g. whoever issued the PO); nobody when none did |
| `myOrg.everyone` | every active member of the acting org |
| `myOrg.owner` | the acting org's owner |
| `myOrg.participants` | members of the acting org who worked on the record; nobody when none did |

Several strategies on one channel are combined; the person who acted is never notified. This decides who is **eligible**; the switches (#5–#8) still turn channels off.

### 9. `GET /platform/notification-recipient-policies`

**Request:** none. **200:** `NotificationRecipientPolicies`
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
| `strategies` | every strategy with its display label, for the picker |
| `categories` | all 16 categories, in the same order as #7; `events` is empty when a category has none yet |
| `supported` | the strategies this notification can use; the `PATCH` refuses any other |
| `default` | what it uses when the platform chose nothing |
| `selected` | what the platform stored, per channel; `null` = the default |
| `effective` | what is actually used. Equals `selected` unless a stored strategy is no longer supported, in which case that channel falls back to `default` |

### 10. `PATCH /platform/notification-recipient-policies` (platform owner)

**Body:** `UpdateNotificationRecipientPolicies`: 1–100 changes, applied **all or nothing**, each notification at most once.
```json
{
  "policies": [
    { "eventType": "po.accepted", "inApp": ["counterparty.participants", "counterparty.owner"] },
    { "eventType": "fab.quote_submitted", "inApp": null, "email": null }
  ]
}
```

| Field | Type | Notes |
|---|---|---|
| `eventType` | string | a notification type |
| `inApp`, `email` | strategy list \| `null` \| omitted | a list (1–6, each once) replaces the channel's strategies; `null` puts it back on the default; omitted keeps its current choice. Send at least one. An empty list is a 400: switching a notification off is done with the switches |

**200:** the policies after the change, the same shape as #9.

| Status | `code` | When |
|---|---|---|
| 400 | `BAD_REQUEST` | invalid body: an unknown strategy, an empty or duplicate list, the same notification twice, no channel, or an unknown key |
| 403 | `FORBIDDEN` | not platform staff, or not the platform owner |
| 422 | `NOTIFICATION_EVENT_UNKNOWN` | `eventType` isn't a notification |
| 422 | `NOTIFICATION_STRATEGY_UNSUPPORTED` | the notification doesn't support a named strategy (e.g. participants on `po.issued`, whose receiving side hasn't acted yet) |

On any 422, **nothing** in the batch is saved.

---

## Notes

- **Not live yet:** the settings and recipient policy tables have no migration. Until it's applied, #5–#10 return 500, and so do the processor's settings and policy reads. The inbox (#1–#4) works now.
- **Same model for email and in-app:** there's no per-event "does it email" flag. Which members receive email vs in-app is the recipient policies' choice (#9, #10; by default in-app → everyone on the other side, email → its owner); the switches above can only turn channels off.

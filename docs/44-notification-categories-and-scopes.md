# 44 — Notification categories and endpoint mapping

Status: **proposal, v1**. This document decides how every notification is grouped for settings, and maps every notifying endpoint to its events, one to one. New events have an obvious place to go from here on. It builds on docs/42 (the notification pipeline) and docs/43 (sourcing, assembly and fab events).

Source data: `xor-personal-docs/API-Notification-Email-Tracker.xlsx`, the endpoints its customer, vendor, neutral and webhook sheets mark to notify. **The platform portal is out of scope for v1** (see §6). "Wired today" comes from `notifications.catalogue.ts` at commit `b3208a6`.

## 1. Settings model (v1)

Everything is **on** until someone switches it off. There are two kinds of switch:

| Who | What they can switch | Endpoint |
|---|---|---|
| **An org** (owner) | its **whole notification system**, per channel (in-app, email), separately for its customer and vendor sides. Org users never switch single notifications or categories | `GET`/`PATCH /{customer\|vendor}/orgs/:orgId/notification-settings` with `{ inApp, email }` |
| **The platform** (its owner) | a **whole category** (`eventType: '*'`) or **one event**, separately for **customer** and **vendor** recipients, for every org at once; no org can turn it back on | `GET`/`PATCH /platform/notification-settings` with `{ settings: [{ portalType, category, eventType, inApp, email }] }` |

Email and in-app behave the same way: there is no per-event "does it email" flag. A notification goes out on a channel only if **every** switch that applies to it allows that channel: the platform's category and event switches, and the recipient org's own switch. A missing row means on. Switches only ever turn things off. Mandatory events (🔒) ignore all of them.

**The platform screen has one list per portal:** `GET /platform/notification-settings` returns `customer` and `vendor`, each with all 16 categories and, under each, the events received on that portal, with their effective state. The frontend sends the **portal, category and event type**. Request and response shapes are in docs/45.

**Scope is dropped for v1.** Each service has its own category and its own events, so "mute only fab" is a category-level switch.

## 2. Rules

1. **Each service is its own category with its own events.** `sourcing`, `assembly`, `fab` and `boxbuild` never share an event: a fab quote is `fab.quote_submitted`, not a shared `quote.submitted`. Each service's events, rules and emitter live in their own files, so one service can change without affecting another.
2. **An event is shared across services only when its endpoint is shared.** The RFQ endpoint (`/rfq/projects/:projectId`) and the PO/PI endpoints (`/po/projects/:projectId`) serve every project type, and their emitters can't tell which one. So `rfq.sent`, `po.*` and `pi.*` stay single events, in the `rfq` and `purchasing` categories.
3. **Each event belongs to exactly one category,** stored in `notifications.catalogue.ts`. Event names follow `<area>.<thing>_<past-tense verb>` (`fab.quote_submitted`, `boxbuild.stage_started`) or `<entity>.<past-tense verb>` (`po.issued`, `grn.issued`).
4. **An endpoint is identified by its method and OpenAPI path,** e.g. `PUT /vendor/orgs/{orgId}/fab/projects/{projectId}/quotes/selection`. Endpoints are only listed (in `emittedBy` and on the platform screen), never switched.
5. **`mandatory` (🔒) is for security, access and records someone must receive.** No setting can turn those off.

## 3. Sections and categories

| Section | Categories |
|---|---|
| **Services** | `sourcing`, `assembly`, `fab`, `boxbuild` |
| **Commercial** | `rfq`, `purchasing`, `payments` |
| **Operations** | `logistics`, `receiving`, `quality`, `inventory` |
| **Collaboration** | `messages`, `documents` |
| **Network & account** | `network`, `team`, `account` |

Each service category covers that service's whole flow: the project, its quotes and, for box build, its requirements review and production.

## 4. Mapping: features → endpoints → events

One row per (endpoint, event). Portal is the tree the endpoint is on. Email and From → To come from the tracker. Status:
- **Built** — wired today under the same event name.
- **Built, rename from `x`** — wired today under the shared event `x`, which this split replaces.
- **Planned** — to build.

Paths are as the tracker writes them (`/api/v1` dropped). The **Email** column is the tracker's original intent, per endpoint. In the code, email now works exactly like the inbox: every event emails unless the platform or the org switches email off, so a tracker "No" is a candidate for the platform to switch that event's email off.

Totals: **31 features**, **104 endpoints**, **112 endpoint → event rows**, **93 events** in **16 categories**. Wired today: **27 endpoints** (plus the 4 old `/component-sourcing` paths, which are stored under `/sourcing`).

### `sourcing` → `sourcing`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/sourcing/projects` | `sourcing.project_created` | `sourcing` | Yes | Customer → own org (+ fixed addresses) | Built, renamed from `sourcing.project_received` |
| Customer | PATCH | `/customer/orgs/:orgId/sourcing/projects/:projectId/selections` | `sourcing.quote_accepted` | `sourcing` | Yes | Customer → Vendor | Built, rename from `quote.accepted` |
| Vendor | POST | `/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes` | `sourcing.quote_drafted` | `sourcing` | No | Vendor → Vendor + Customer | Built, rename from `quote.drafted` |
| Vendor | PUT | `/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes/selection` | `sourcing.quote_submitted` | `sourcing` | Yes | Vendor → Customer | Built, rename from `quote.submitted` |
| Vendor | PUT | `/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes/selection` | `sourcing.quote_withdrawn` | `sourcing` | Yes | Vendor → Customer | Built, rename from `quote.withdrawn` |

### `assembly` → `assembly`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/assembly/projects` | `assembly.project_created` | `assembly` | Yes | Customer → own org (+ fixed addresses) | Built, renamed from `assembly.project_received` |
| Customer | PUT | `/customer/orgs/:orgId/assembly/projects/:projectId/quotes/selection` | `assembly.quote_accepted` | `assembly` | Yes | Customer → Vendor | Built, rename from `quote.accepted` |
| Vendor | POST | `/vendor/orgs/:orgId/assembly/projects/:projectId/quotes` | `assembly.quote_drafted` | `assembly` | No | Vendor → Vendor | Built, rename from `quote.drafted` |
| Vendor | PUT | `/vendor/orgs/:orgId/assembly/projects/:projectId/quotes/selection` | `assembly.quote_submitted` | `assembly` | Yes | Vendor → Customer | Built, rename from `quote.submitted` |
| Vendor | PUT | `/vendor/orgs/:orgId/assembly/projects/:projectId/quotes/selection` | `assembly.quote_withdrawn` | `assembly` | Yes | Vendor → Customer | Built, rename from `quote.withdrawn` |

### `fab` → `fab`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/fab/projects` | `fab.project_created` | `fab` | Yes | Customer → own org (+ fixed addresses) | Built, renamed from `fab.project_received` |
| Customer | PUT | `/customer/orgs/:orgId/fab/projects/:projectId/quotes/selection` | `fab.quote_accepted` | `fab` | Yes | Customer → Vendor | Built, rename from `quote.accepted` |
| Vendor | POST | `/vendor/orgs/:orgId/fab/projects/:projectId/quotes` | `fab.quote_drafted` | `fab` | No | Vendor → Vendor | Built, rename from `quote.drafted` |
| Vendor | PUT | `/vendor/orgs/:orgId/fab/projects/:projectId/quotes/selection` | `fab.quote_submitted` | `fab` | Yes | Vendor → Customer | Built, rename from `quote.submitted` |
| Vendor | PUT | `/vendor/orgs/:orgId/fab/projects/:projectId/quotes/selection` | `fab.quote_withdrawn` | `fab` | Yes | Vendor → Customer | Built, rename from `quote.withdrawn` |

### `boxbuild` → `boxbuild`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/boxbuild/projects` | `boxbuild.project_created` | `boxbuild` | No | Customer → Customer | Planned |
| Customer | PUT | `/customer/orgs/:orgId/boxbuild/projects/:projectId/quotes/selection` | `boxbuild.quote_accepted` | `boxbuild` | Yes | Customer → Vendor | Planned |
| Customer | POST | `/customer/orgs/:orgId/boxbuild/projects/:projectId/submit-requirements` | `boxbuild.requirements_submitted` | `boxbuild` | Yes | Customer → Vendor | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/media` | `boxbuild.media_attached` | `boxbuild` | No | Vendor → Customer | Planned |
| Vendor | PATCH | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/rework/:ticketId` | `boxbuild.rework_updated` | `boxbuild` | No | Vendor → Customer | Built (not in tracker) |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/complete` | `boxbuild.stage_completed` | `boxbuild` | No | Vendor → Customer | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/start` | `boxbuild.stage_started` | `boxbuild` | No | Vendor → Customer | Built |
| Vendor | PUT | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/status` | `boxbuild.stage_status_set` | `boxbuild` | No | Vendor → Customer | Built (not in tracker) |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/units/:unitId/runs` | `boxbuild.run_recorded` | `boxbuild` | No | Vendor → Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes` | `boxbuild.quote_drafted` | `boxbuild` | No | Vendor → Vendor | Planned |
| Vendor | PUT | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes/selection` | `boxbuild.quote_submitted` | `boxbuild` | Yes | Vendor → Customer | Planned |
| Vendor | PUT | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes/selection` | `boxbuild.quote_withdrawn` | `boxbuild` | Yes | Vendor → Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/review/approve-all` | `boxbuild.all_sections_approved` | `boxbuild` | Yes | Vendor → Customer | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/review/send-all-back` | `boxbuild.all_sections_sent_back` | `boxbuild` | Yes | Vendor → Customer | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/approve` | `boxbuild.section_approved` | `boxbuild` | No | Vendor → Customer | Built |
| Vendor | DELETE | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/change-requests/:requestId` | `boxbuild.change_request_withdrawn` | `boxbuild` | No | Vendor → Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/reject` | `boxbuild.section_rejected` | `boxbuild` | Yes | Vendor → Customer | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/request-changes` | `boxbuild.section_changes_requested` | `boxbuild` | Yes | Vendor → Customer | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/reset` | `boxbuild.section_reset` | `boxbuild` | No | Vendor → Customer | Planned |

### `rfq` → `rfq`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/rfq/projects/:projectId/recipients` | `rfq.sent` | `rfq` | Yes | Customer → Vendor | Built |

### `po` → `purchasing`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/po/projects/:projectId` | `po.issued` | `purchasing` | Yes | Customer → Vendor | Built |
| Customer | POST | `/customer/orgs/:orgId/po/projects/:projectId/pi-response` | `pi.accepted` | `purchasing` | Yes | Customer → Vendor | Built |
| Customer | POST | `/customer/orgs/:orgId/po/projects/:projectId/pi-response` | `pi.rejected` | `purchasing` | Yes | Customer → Vendor | Built |
| Vendor | POST | `/vendor/orgs/:orgId/po/projects/:projectId/pi` | `pi.issued` | `purchasing` | Yes | Vendor → Customer | Built |
| Vendor | POST | `/vendor/orgs/:orgId/po/projects/:projectId/po-response` | `po.accepted` | `purchasing` | Yes | Vendor → Customer | Built |
| Vendor | POST | `/vendor/orgs/:orgId/po/projects/:projectId/po-response` | `po.rejected` | `purchasing` | Yes | Vendor → Customer | Built |

### `terms` → `purchasing`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/terms` | `terms.created` | `purchasing` | No | Customer → Customer | Planned |

### `payments` → `payments`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/payments/verify` | `payment.verified` | `payments` | Yes | Customer → Vendor + Customer | Planned |

### `webhooks` → `payments`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Webhook | POST | `/webhooks/razorpay` | `payment.captured` | `payments` | Yes | Elecbits → Customer + Vendor | Planned |
| Webhook | POST | `/webhooks/razorpay` | `payment.failed` | `payments` | Yes | Elecbits → Customer + Vendor | Planned |
| Webhook | POST | `/webhooks/razorpay` | `payment.refunded` | `payments` | Yes | Elecbits → Customer + Vendor | Planned |

### `orders` → `logistics`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/challan` | `shipment.challan_issued` | `logistics` | No | Vendor → Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/challan/cancel` | `shipment.challan_cancelled` | `logistics` | No | Vendor → Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/events` | `shipment.tracking_updated` | `logistics` | No | Vendor → Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/transition` | `shipment.status_changed` | `logistics` | Yes | Vendor → Customer + Vendor | Planned |

### `grns` → `receiving`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/grns/:id/cancel` | `grn.cancelled` | `receiving` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/grns/:id/issue` | `grn.issued` | `receiving` | No | Customer → Customer | Planned |

### `inwards` → `receiving`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/inwards` | `inward.created` | `receiving` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/inwards/:id/discrepancies` | `inward.discrepancy_recorded` | `receiving` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/inwards/:id/grns` | `grn.created` | `receiving` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/inwards/from-order/:orderId` | `inward.created` | `receiving` | No | Customer → Customer | Planned |

### `capas` → `quality`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/capas` | `capa.raised` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/capas/:id/close` | `capa.closed` | `quality` | No | Customer → Customer | Planned |

### `iqc` → `quality`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/iqc/aql-plans` | `iqc.aql_plan_created` | `quality` | No | Customer → Customer | Planned |
| Customer | DELETE | `/customer/orgs/:orgId/iqc/checklists/:id` | `iqc.checklist_deleted` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/checklists/:id/publish` | `iqc.checklist_published` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/approve` | `iqc.task_approved` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/assign` | `iqc.task_assigned` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/putaway` | `iqc.lot_putaway` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/reject` | `iqc.task_rejected` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/request-reinspection` | `iqc.reinspection_requested` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/start` | `iqc.inspection_started` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/submit` | `iqc.results_submitted` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/generate-from-grn` | `iqc.tasks_generated` | `quality` | No | Customer → Customer | Planned |

### `ncrs` → `quality`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/ncrs` | `ncr.raised` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/ncrs/:id/close` | `ncr.closed` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/ncrs/:id/disposition` | `ncr.disposition_set` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/ncrs/from-iqc/:iqcTaskId` | `ncr.raised` | `quality` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/ncrs/return-notes` | `return_note.created` | `quality` | Yes | Customer → Vendor + Customer | Planned |

### `facilities` → `inventory`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/facilities/plants` | `facility.plant_created` | `inventory` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/facilities/warehouses` | `facility.warehouse_created` | `inventory` | No | Customer → Customer | Planned |

### `inventory` → `inventory`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/inventory/items` | `inventory.item_created` | `inventory` | No | Customer → Customer | Planned |

### `stock` → `inventory`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/stock/add` | `stock.added` | `inventory` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/stock/putaway` | `stock.putaway` | `inventory` | No | Customer → Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/stock/add` | `stock.added` | `inventory` | No | Vendor → Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/stock/putaway` | `stock.putaway` | `inventory` | No | Vendor → Vendor | Planned |

### `storage` → `inventory`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/storage/bins` | `storage.bin_created` | `inventory` | No | Customer → Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/storage/bins` | `storage.bin_created` | `inventory` | No | Vendor → Vendor | Planned |

### `projects` → `messages`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/projects/:projectId/chat/messages` | `chat.message_sent` | `messages` | No | Customer → Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/projects/:projectId/chat/messages` | `chat.message_sent` | `messages` | No | Vendor → Customer | Planned |

### `documents` → `documents`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/documents/:id/shares` | `document.shared` | `documents` | No | Customer → Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/documents/:id/shares` | `document.shared` | `documents` | No | Vendor → Customer | Planned |

### `customer-invites` → `network`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Vendor | POST | `/vendor/orgs/:orgId/customer-invites` | `partner.invite_sent` | `network` | Yes | Vendor → Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/customer-invites/:id/revoke` | `partner.invite_revoked` | `network` | Yes | Vendor → Customer | Planned |

### `enable-customer-face` → `network`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Vendor | POST | `/vendor/orgs/:orgId/enable-customer-face` | `org.face_enabled` | `network` | No | Vendor → Vendor | Planned |

### `enable-vendor-face` → `network`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/enable-vendor-face` | `org.face_enabled` | `network` | No | Customer → Customer | Planned |

### `incoming-invites` → `network`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/incoming-invites/:id/decline` | `partner.invite_declined` | `network` | No | Customer → Vendor + Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/incoming-invites/:id/finalize` | `partner.invite_accepted` | `network` | Yes | Customer → Vendor + Customer | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/incoming-invites/:id/decline` | `partner.invite_declined` | `network` | No | Vendor → Customer + Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/incoming-invites/:id/finalize` | `partner.invite_accepted` | `network` | Yes | Vendor → Customer + Vendor | Planned |

### `invites` → `network`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Neutral | POST | `/invites/:id/accept` | `partner.invite_accepted` | `network` | Yes | Invitee org → Inviter org (+ invitee org owners) | Planned |
| Neutral | POST | `/invites/:id/reject` | `partner.invite_declined` | `network` | No | Invitee → Inviter org | Planned |

### `vendor-invites` → `network`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/vendor-invites` | `partner.invite_sent` | `network` | Yes | Customer → Vendor | Planned |
| Customer | POST | `/customer/orgs/:orgId/vendor-invites/:id/revoke` | `partner.invite_revoked` | `network` | Yes | Customer → Vendor | Planned |

### `vendors` → `network`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/vendors/:id/remove` | `partner.removed` | `network` | Yes | Customer → Vendor + Customer | Planned |

### `invitations` → `team`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/invitations/:token/accept` | `member.invitation_accepted` | `team` | No | Customer → Customer | Planned |
| Customer | POST | `/customer/invitations/:token/confirm` | `member.joined` | `team` | No | Customer → Customer | Planned |
| Vendor | POST | `/vendor/invitations/:token/accept` | `member.invitation_accepted` | `team` | No | Vendor → Vendor | Planned |
| Vendor | POST | `/vendor/invitations/:token/confirm` | `member.joined` | `team` | No | Vendor → Vendor | Planned |

### `members` → `team`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | DELETE | `/customer/orgs/:orgId/members/:membershipId` | `member.removed` 🔒 | `team` | Yes | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/members/:membershipId/access/from-group` | `member.access_changed` | `team` | Yes | Customer → Customer | Planned |
| Customer | POST | `/customer/orgs/:orgId/members/:membershipId/owner` | `member.ownership_transferred` 🔒 | `team` | Yes | Customer → Customer | Planned |
| Vendor | DELETE | `/vendor/orgs/:orgId/members/:membershipId` | `member.removed` 🔒 | `team` | Yes | Vendor → Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/members/:membershipId/access/from-group` | `member.access_changed` | `team` | Yes | Vendor → Vendor | Planned |
| Vendor | POST | `/vendor/orgs/:orgId/members/:membershipId/owner` | `member.ownership_transferred` 🔒 | `team` | Yes | Vendor → Vendor | Planned |

### `auth` → `account`

| Portal | Method | Endpoint | Event | Category | Email | From → To | Status |
|---|---|---|---|---|---|---|---|
| Customer | POST | `/customer/auth/change-password` | `account.password_changed` 🔒 | `account` | Yes | Elecbits → Customer (self) | Planned |
| Customer | POST | `/customer/auth/reset-password` | `account.password_reset` 🔒 | `account` | Yes | Elecbits → Customer (self) | Planned |

## 5. Event index: each event belongs to exactly one category

✅ = endpoint wired today · 🔒 = mandatory

**Services**

| Category | Events |
|---|---|
| `sourcing` | `sourcing.project_created` ✅, `sourcing.quote_accepted` ✅, `sourcing.quote_drafted` ✅, `sourcing.quote_submitted` ✅, `sourcing.quote_withdrawn` ✅ |
| `assembly` | `assembly.project_created` ✅, `assembly.quote_accepted` ✅, `assembly.quote_drafted` ✅, `assembly.quote_submitted` ✅, `assembly.quote_withdrawn` ✅ |
| `fab` | `fab.project_created` ✅, `fab.quote_accepted` ✅, `fab.quote_drafted` ✅, `fab.quote_submitted` ✅, `fab.quote_withdrawn` ✅ |
| `boxbuild` | `boxbuild.all_sections_approved` ✅, `boxbuild.all_sections_sent_back` ✅, `boxbuild.change_request_withdrawn`, `boxbuild.media_attached`, `boxbuild.project_created`, `boxbuild.quote_accepted`, `boxbuild.quote_drafted`, `boxbuild.quote_submitted`, `boxbuild.quote_withdrawn`, `boxbuild.requirements_submitted` ✅, `boxbuild.rework_updated` ✅, `boxbuild.run_recorded`, `boxbuild.section_approved` ✅, `boxbuild.section_changes_requested` ✅, `boxbuild.section_rejected` ✅, `boxbuild.section_reset`, `boxbuild.stage_completed` ✅, `boxbuild.stage_started` ✅, `boxbuild.stage_status_set` ✅ |

**Commercial**

| Category | Events |
|---|---|
| `rfq` | `rfq.sent` ✅ |
| `purchasing` | `pi.accepted` ✅, `pi.issued` ✅, `pi.rejected` ✅, `po.accepted` ✅, `po.issued` ✅, `po.rejected` ✅, `terms.created` |
| `payments` | `payment.captured`, `payment.failed`, `payment.refunded`, `payment.verified` |

**Operations**

| Category | Events |
|---|---|
| `logistics` | `shipment.challan_cancelled`, `shipment.challan_issued`, `shipment.status_changed`, `shipment.tracking_updated` |
| `receiving` | `grn.cancelled`, `grn.created`, `grn.issued`, `inward.created`, `inward.discrepancy_recorded` |
| `quality` | `capa.closed`, `capa.raised`, `iqc.aql_plan_created`, `iqc.checklist_deleted`, `iqc.checklist_published`, `iqc.inspection_started`, `iqc.lot_putaway`, `iqc.reinspection_requested`, `iqc.results_submitted`, `iqc.task_approved`, `iqc.task_assigned`, `iqc.task_rejected`, `iqc.tasks_generated`, `ncr.closed`, `ncr.disposition_set`, `ncr.raised`, `return_note.created` |
| `inventory` | `facility.plant_created`, `facility.warehouse_created`, `inventory.item_created`, `stock.added`, `stock.putaway`, `storage.bin_created` |

**Collaboration**

| Category | Events |
|---|---|
| `messages` | `chat.message_sent` |
| `documents` | `document.shared` |

**Network & account**

| Category | Events |
|---|---|
| `network` | `org.face_enabled`, `partner.invite_accepted`, `partner.invite_declined`, `partner.invite_revoked`, `partner.invite_sent`, `partner.removed` |
| `team` | `member.access_changed`, `member.invitation_accepted`, `member.joined`, `member.ownership_transferred` 🔒, `member.removed` 🔒 |
| `account` | `account.password_changed` 🔒, `account.password_reset` 🔒 |

## 6. Notes and gaps

- **Not in the tracker but built:** box build stage `status` and `rework` emit today (marked "Built (not in tracker)" above). The tracker should mark them.
- **Platform is out of scope for v1.** Left out: every Platform-portal endpoint (god-mode project creates, platform assembly quotes, platform chat, catalogue approve/reject, vendor KYC verify/reject, platform password change), and every event addressed to Elecbits (`org.created`, `catalogue.request_submitted`, `vendor_profile.submitted`, `submission.received`). Those also need a platform inbox, which doesn't exist yet (`INBOX_PORTALS` is customer and vendor only). They'd come back as a `platform` category when that inbox is built.
- **MFA:** the tracker marks MFA as email-only with no in-app notification, so it isn't in this map. Treat it as a mandatory email outside the inbox flow.
- **Features with no notifying endpoints are omitted,** e.g. `addresses`, `billing-profiles`, `containers`, `uploads`, `uoms`, `packagings`, `permission-groups`, `notifications`. They get a category when their first event is added.

## 7. Code changes

**Done:**
- All 16 categories of §3 are in `NOTIFICATION_CATEGORIES`, with their labels; those without events yet are listed (empty) on the platform settings screen and can already be switched.
- The shared project module is split into `sourcing.*`, `assembly.*` and `fab.*` events, rules and emitters, with per-service categories (`0077075`).
- Recipients come from a recipient policy instead of permissions (`9245f39`), since replaced by recipient strategies: rules name counterparties and participants (`6f36146`, `c66d3c6`), and the platform chooses each notification's strategies (`b63b499`, `c3b0245`; docs/45 #9–#10).
- Scope is removed everywhere (`f3a080a`).
- The settings model and endpoints of §1: `org_notification_settings` is one row per org face; the settings policy combines the platform's switches with the org switch; `notifications.settings.*` holds the API.

**Not yet:**
- **Migration:** the settings, catalogue and recipient policy tables still have none. It is generated and applied when the branch is merged.
- **The frontend** settings and recipient policy screens.

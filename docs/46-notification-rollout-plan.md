# 46 — Notification rollout: every endpoint in the tracker

Status: **plan**. Source: `xor-personal-docs/API-Notification-Email-Tracker.xlsx` (4 Nov), the code catalogue, and docs/44. Each endpoint the tracker marks "Notification Enable: Yes" gets an event, a category, and a recipient shape, in the model of docs/42 §2 (counterparties, participants, recipient strategies; the platform chooses per notification, docs/45 #9–#10).

## 1. Scope and decisions

| Decision | Choice |
|---|---|
| `/platform/…` routes (11) | **Skipped.** No event has the platform as its actor |
| Notifications **to** Elecbits (4) | Delivered to **Elecbits' vendor portal** (org `ELECBITS_ORG_SLUG`), its existing inbox. No platform inbox |
| Categories | **The existing 16.** Every new event fits one |
| `boxbuild.stage_status_set`, `boxbuild.rework_updated` (tracker now says "No") | **Kept** |
| `DELETE /customer/…/uploads/:fileType` (no From → To) | **Skipped** |
| Vendor `auth/change-password` / `reset-password` (Enable cell reads "Pending") | Treated as **Yes**, like the customer ones |
| `POST /webhooks/razorpay` (`payment.captured` / `failed` / `refunded`) | **Skipped.** No event without an actor, so the pipeline keeps `actor` required |
| `mfa/disable`, `mfa/verify` (Notification No, Email Yes) | **In scope** as `account.mfa_*`: email works only alongside a notification here (docs/42 §3) |

**Totals:** 111 endpoints → **96 events**: 32 live, **64 to build**. The appendix lists every endpoint.

### 1.1 Email

Email works like the inbox: every event emails unless switched off. Where the tracker says **Email: No**, the platform switches email off for that event (a `platform_notification_settings` row, docs/45 #8) — that is configuration, not code, so it can change without a deploy. §6 lists them.

### 1.2 Recipient shapes

Every event is one of these. Defaults are what happens until the platform chooses otherwise (docs/45 #9–#10).

| Shape | Who | Default in-app | Default email | Also supported |
|---|---|---|---|---|
| **CROSS** | the org(s) across from the actor | `counterparty.everyone` | `counterparty.owner` | `myOrg.everyone`, `myOrg.owner` |
| **CROSS + record** | the same, and the rule names who worked on the record | same | same | + `counterparty.participants` |
| **OWN** | only the actor's own org | `myOrg.everyone` | `myOrg.owner` | `myOrg.participants` when the record has people |
| **BOTH** | the other side **and** the actor's own org | `counterparty.everyone` + `myOrg.everyone` | `counterparty.owner` + `myOrg.owner` | participants where recorded |
| **SUBJECT** 🆕 | the one member the event is about, plus the owner | `subject` + `myOrg.owner` | `subject` | `myOrg.everyone` |
| **SELF** 🆕 | the person who acted | `self` | `self` | — |
| **ELECBITS** 🆕 | Elecbits' vendor portal | `counterparty.everyone` | `counterparty.owner` | `myOrg.*` |

## 2. What the pipeline needs first (phase 0)

| Capability | Why | Change |
|---|---|---|
| **`subject` strategy** | `member.*`, `iqc.task_assigned` must reach the member they are about | rules return `subject: membershipId`; strategy `subject` → that member, checked active on the actor's org portal |
| **`self` strategy** | `account.*` reaches the person who acted; today the actor is always removed | strategy `self` → the actor; the processor skips actor removal for contacts picked by `self` |
| **Elecbits as a normal vendor** | the 4 "→ Elecbits" events | no special case in the pipeline: the rule loads Elecbits' org id (`ContextReader.findElecbitsOrgId`, by `ELECBITS_ORG_SLUG`) and returns `orgCounterparty(id, 'vendor')` like any vendor; it drops and logs the event where an environment has no Elecbits org |
| **Mandatory events** | `member.removed`, `member.ownership_transferred`, `account.*` 🔒 | already supported (`mandatory: true` in the catalogue): no switch applies |

## 3. Events to build, by category

**Participants** are the record's columns that say who did something (verified in `src/db/schema`); "—" means none recorded, so participants are not offered.

### `boxbuild` (9 to build; 10 live)

| Event | Endpoint | Actor → | Shape | Participants |
|---|---|---|---|---|
| `boxbuild.project_created` | C `POST /boxbuild/projects` | customer → own org (+ fixed addresses) | PROJECT_CREATED | — |
| `boxbuild.quote_drafted` | V `POST …/quotes` | vendor → own org | OWN | `boxbuild_quote_offers.quoted_by` |
| `boxbuild.quote_submitted` / `quote_withdrawn` | V `PUT …/quotes/selection` | vendor → customer | CROSS + record | project creator |
| `boxbuild.quote_accepted` | C `PUT …/quotes/selection` | customer → accepted vendor | CROSS + record | `selected_by` + `quoted_by` |
| `boxbuild.section_reset` | V `POST …/sections/:id/reset` | vendor → customer | CROSS + record | creator + section editor |
| `boxbuild.change_request_withdrawn` | V `DELETE …/change-requests/:id` | vendor → customer | CROSS + record | creator + `change_requests.created_by` |
| `boxbuild.media_attached` | V `POST …/production/media` | vendor → customer | CROSS + record | creator |
| `boxbuild.run_recorded` | V `POST …/units/:unitId/runs` | vendor → customer | CROSS + record | creator |

### `purchasing` (1)

| Event | Endpoint | Shape | Participants |
|---|---|---|---|
| `terms.created` | C `POST /terms` | OWN | — |
| `account.signed_up` | C/V `POST /auth/confirm` | SELF_ONLY (+ fixed addresses) | — |

### `payments` (1)

| Event | Endpoint | Shape | Notes |
|---|---|---|---|
| `payment.verified` | C `POST /payments/verify` | BOTH | customer (own) + vendor of the order |

### `logistics` (4)

| Event | Endpoint | Shape | Participants |
|---|---|---|---|
| `shipment.challan_issued` / `challan_cancelled` | V `POST …/challan`, `…/challan/cancel` | OWN | `shipments.created_by` |
| `shipment.tracking_updated` | V `POST …/events` | CROSS + record | `orders.created_by` (customer) |
| `shipment.status_changed` | V `POST …/transition` | BOTH | `orders.created_by`; `shipments.dispatched_by` / `received_by` |

### `receiving` (5)

| Event | Endpoint | Shape | Participants |
|---|---|---|---|
| `inward.created` | C `POST /inwards`, `/inwards/from-order/:orderId` | OWN | — |
| `inward.discrepancy_recorded` | C `POST /inwards/:id/discrepancies` | OWN | `inwards.created_by`, `verified_by` |
| `grn.created` / `grn.issued` / `grn.cancelled` | C `/inwards/:id/grns`, `/grns/:id/issue`, `/grns/:id/cancel` | OWN | `grns.created_by` |

### `quality` (17)

| Event | Endpoint | Shape | Participants |
|---|---|---|---|
| `iqc.tasks_generated` | C `POST /iqc/tasks/generate-from-grn` | OWN | — |
| `iqc.task_assigned` | C `POST /iqc/tasks/:id/assign` | **SUBJECT** (the assigned inspector) | `iqc_tasks.assigned_inspector` |
| `iqc.inspection_started` / `results_submitted` / `reinspection_requested` / `task_approved` / `task_rejected` / `lot_putaway` | C `POST /iqc/tasks/:id/{start,submit,request-reinspection,approve,reject,putaway}` | OWN | `assigned_inspector`, `inspected_by`, `manager_approved_by` |
| `iqc.aql_plan_created` | C `POST /iqc/aql-plans` | OWN | — |
| `iqc.checklist_published` / `checklist_deleted` | C `POST /iqc/checklists/:id/publish`, `DELETE /iqc/checklists/:id` | OWN | `published_by` |
| `ncr.raised` / `ncr.disposition_set` / `ncr.closed` | C `POST /ncrs`, `/ncrs/from-iqc/:id`, `/ncrs/:id/disposition`, `/ncrs/:id/close` | OWN | — (no member column on `ncrs`) |
| `capa.raised` / `capa.closed` | C `POST /capas`, `/capas/:id/close` | OWN | — |
| `return_note.created` | C `POST /ncrs/return-notes` | BOTH | `vendor_return_notes.created_by` |

### `inventory` (7)

| Event | Endpoint | Shape | Participants |
|---|---|---|---|
| `facility.plant_created` / `warehouse_created` | C `POST /facilities/{plants,warehouses}` | OWN | `manager_membership_id` |
| `inventory.item_created` | C `POST /inventory/items` | OWN | — |
| `stock.added` / `stock.putaway` | C+V `POST /stock/{add,putaway}` | OWN | — |
| `storage.bin_created` | C+V `POST /storage/bins` | OWN | — |
| `catalogue.request_created` | N `POST /orgs/:orgId/catalogue-requests` | **ELECBITS** | — |

### `messages` (2) and `documents` (1)

| Event | Endpoint | Shape | Participants |
|---|---|---|---|
| `chat.message_sent` | C+V `POST /projects/:projectId/chat/messages` | CROSS + record | everyone who has posted in the thread (`chat_messages.sender`) |
| `submission.created` | C `POST /submissions` | **ELECBITS** | — |
| `document.shared` | C+V `POST /documents/:id/shares` | CROSS + record | `documents.uploaded_by` |

### `network` (6)

| Event | Endpoints | Shape | Participants |
|---|---|---|---|
| `partner.invite_sent` / `invite_revoked` | C `/vendor-invites`, `/vendor-invites/:id/revoke`; V `/customer-invites`, `…/revoke` | CROSS (the invitee may not be on the platform yet: owner by email) | — |
| `partner.invite_accepted` | C+V `/incoming-invites/:id/finalize`; N `/invites/:id/accept` | BOTH | `org_invites.invited_by` (the inviter) |
| `partner.invite_declined` | C+V `/incoming-invites/:id/decline`; N `/invites/:id/reject` | CROSS + record | `org_invites.invited_by` |
| `partner.removed` | C `POST /vendors/:id/remove` | BOTH | — |
| `org.face_enabled` | C `/enable-vendor-face`, V `/enable-customer-face` | OWN | — |

### `team` (5)

| Event | Endpoints | Shape |
|---|---|---|
| `member.invitation_accepted` / `member.joined` | C+V `invitations/:token/{accept,confirm}` | OWN — participant: `invitations.invited_by` |
| `member.access_changed` | C+V `POST /members/:id/access/from-group` | **SUBJECT** |
| `member.removed` 🔒 | C+V `DELETE /members/:id` | **SUBJECT** (the removed member, emailed; they lose the inbox) |
| `member.ownership_transferred` 🔒 | C+V `POST /members/:id/owner` | **SUBJECT** (the new owner) + the old owner |

### `account` (6)

| Event | Endpoints | Shape |
|---|---|---|
| `account.password_changed` 🔒 / `account.password_reset` 🔒 | C+V `auth/change-password`, `auth/reset-password` | **SELF** |
| `account.mfa_enabled` 🔒 / `account.mfa_disabled` 🔒 | N `mfa/verify`, `mfa/disable` | **SELF** |
| `org.created` | C `POST /orgs` | **ELECBITS** |
| `vendor_profile.submitted` | V `POST /profile` | **ELECBITS** — participant: `vendor_profiles.membership_id` |

`account.password_reset` happens before login: the actor is identified by the email the reset is for, not a session. The rule loads that member.

## 4. Build phases

Each phase is its own change, approved before it starts, verified the way docs/45's work was (typecheck, build, the recipient snapshot, asserts per new event).

| Phase | Contents | Events |
|---|---|---|
| **0** | the pipeline capabilities of §2 — **built** | — |
| **1** | finish the commercial flows: box build (9), `terms.created`, `chat.message_sent`, `document.shared` | 12 |
| **2** | network + team + account (needs `subject`, `self`, Elecbits) | 17 |
| **3** | receiving + quality + inventory + logistics | 33 |
| **4** | `payment.verified` + `submission.created` | 2 |

Per event, a phase adds: the event schema (`events/<area>.events.ts`), the rule (`rules/<area>.rules.ts`), the emitter map (`emitters/<area>.emitter.ts`), the catalogue entry, `withNotifications` around the feature's service in its controller, and the seed sync (`npm run db:seed-notification-events`).

## 5. Open points

- **The tracker's Status column is stale:** live events (RFQ, fab, the quote flows) still read "Pending". Mark them Done.
- **`ncrs` and `capas` record no member** who raised them, so their events cannot offer participants. Adding a `raised_by_membership_id` would be a schema change, outside this plan.
- **Pre-login actors** (`account.password_reset`) and **invitees not yet on the platform** (`partner.invite_sent` to an email) need the rule to resolve the member itself; confirm per event in its phase.
- **Frontend:** every new `target.kind` (e.g. `iqc_task`, `ncr`, `grn`, `shipment`, `chat_thread`, `document`) must be mapped in `getNotificationHref`; until then the row shows as plain text.

## 6. Email off by default (tracker "Email: No")

The platform switches these off with platform settings after each phase ships:

`boxbuild.quote_drafted`, `boxbuild.section_reset`, `boxbuild.change_request_withdrawn`, `boxbuild.media_attached`, `boxbuild.run_recorded`, `terms.created`, `shipment.challan_issued`, `shipment.challan_cancelled`, `shipment.tracking_updated`, every `receiving` event, every `quality` event except `return_note.created`, every `inventory` event, `chat.message_sent`, `document.shared`, `partner.invite_declined`, `org.face_enabled`, `member.invitation_accepted`, `member.joined`, `org.created`, `vendor_profile.submitted`, `catalogue.request_created`.

The live events the tracker marks Email: No (`*.quote_drafted`, `boxbuild.section_approved`, `boxbuild.stage_*`, `boxbuild.rework_updated`) can be switched off the same way today.


## Appendix: every endpoint in scope

111 endpoints → 96 events. **Built** = live today. Email = the tracker's "Email Enable" (see §1.1).

### `sourcing`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/sourcing/projects` | `sourcing.project_created` | Yes | Built |
| Customer | PATCH | `/customer/orgs/:orgId/sourcing/projects/:projectId/selections` | `sourcing.quote_accepted` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes` | `sourcing.quote_drafted` | No | Built |
| Vendor | PUT | `/vendor/orgs/:orgId/sourcing/projects/:projectId/quotes/selection` | `sourcing.quote_submitted`, `sourcing.quote_withdrawn` | Yes | Built |

### `assembly`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/assembly/projects` | `assembly.project_created` | Yes | Built |
| Customer | PUT | `/customer/orgs/:orgId/assembly/projects/:projectId/quotes/selection` | `assembly.quote_accepted` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/assembly/projects/:projectId/quotes` | `assembly.quote_drafted` | No | Built |
| Vendor | PUT | `/vendor/orgs/:orgId/assembly/projects/:projectId/quotes/selection` | `assembly.quote_submitted`, `assembly.quote_withdrawn` | Yes | Built |

### `fab`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/fab/projects` | `fab.project_created` | Yes | Built |
| Customer | PUT | `/customer/orgs/:orgId/fab/projects/:projectId/quotes/selection` | `fab.quote_accepted` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/fab/projects/:projectId/quotes` | `fab.quote_drafted` | No | Built |
| Vendor | PUT | `/vendor/orgs/:orgId/fab/projects/:projectId/quotes/selection` | `fab.quote_submitted`, `fab.quote_withdrawn` | Yes | Built |

### `boxbuild`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/review/approve-all` | `boxbuild.all_sections_approved` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/review/send-all-back` | `boxbuild.all_sections_sent_back` | Yes | Built |
| Vendor | DELETE | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/change-requests/:requestId` | `boxbuild.change_request_withdrawn` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/media` | `boxbuild.media_attached` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/boxbuild/projects` | `boxbuild.project_created` | Yes | Built |
| Customer | PUT | `/customer/orgs/:orgId/boxbuild/projects/:projectId/quotes/selection` | `boxbuild.quote_accepted` | Yes | To build |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes` | `boxbuild.quote_drafted` | No | To build |
| Vendor | PUT | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/quotes/selection` | `boxbuild.quote_submitted`, `boxbuild.quote_withdrawn` | Yes | To build |
| Customer | POST | `/customer/orgs/:orgId/boxbuild/projects/:projectId/submit-requirements` | `boxbuild.requirements_submitted` | Yes | Built |
| Vendor | PATCH | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/rework/:ticketId` | `boxbuild.rework_updated` | No | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/units/:unitId/runs` | `boxbuild.run_recorded` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/approve` | `boxbuild.section_approved` | No | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/request-changes` | `boxbuild.section_changes_requested` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/reject` | `boxbuild.section_rejected` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/sections/:sectionId/reset` | `boxbuild.section_reset` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/complete` | `boxbuild.stage_completed` | No | Built |
| Vendor | POST | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/start` | `boxbuild.stage_started` | No | Built |
| Vendor | PUT | `/vendor/orgs/:orgId/boxbuild/projects/:projectId/production/stages/:stage/status` | `boxbuild.stage_status_set` | No | Built |

### `rfq`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/rfq/projects/:projectId/recipients` | `rfq.sent` | Yes | Built |

### `purchasing`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/po/projects/:projectId/pi-response` | `pi.accepted`, `pi.rejected` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/po/projects/:projectId/pi` | `pi.issued` | Yes | Built |
| Vendor | POST | `/vendor/orgs/:orgId/po/projects/:projectId/po-response` | `po.accepted`, `po.rejected` | Yes | Built |
| Customer | POST | `/customer/orgs/:orgId/po/projects/:projectId` | `po.issued` | Yes | Built |
| Customer | POST | `/customer/orgs/:orgId/terms` | `terms.created` | No | To build |

### `payments`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/payments/verify` | `payment.verified` | Yes | To build |

### `logistics`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/challan/cancel` | `shipment.challan_cancelled` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/challan` | `shipment.challan_issued` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/transition` | `shipment.status_changed` | Yes | To build |
| Vendor | POST | `/vendor/orgs/:orgId/orders/:orderId/shipments/:shipmentId/events` | `shipment.tracking_updated` | No | To build |

### `receiving`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/grns/:id/cancel` | `grn.cancelled` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/inwards/:id/grns` | `grn.created` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/grns/:id/issue` | `grn.issued` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/inwards` | `inward.created` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/inwards/from-order/:orderId` | `inward.created` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/inwards/:id/discrepancies` | `inward.discrepancy_recorded` | No | To build |

### `quality`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/capas/:id/close` | `capa.closed` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/capas` | `capa.raised` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/aql-plans` | `iqc.aql_plan_created` | No | To build |
| Customer | DELETE | `/customer/orgs/:orgId/iqc/checklists/:id` | `iqc.checklist_deleted` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/checklists/:id/publish` | `iqc.checklist_published` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/start` | `iqc.inspection_started` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/putaway` | `iqc.lot_putaway` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/request-reinspection` | `iqc.reinspection_requested` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/submit` | `iqc.results_submitted` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/approve` | `iqc.task_approved` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/assign` | `iqc.task_assigned` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/:id/reject` | `iqc.task_rejected` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/iqc/tasks/generate-from-grn` | `iqc.tasks_generated` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/ncrs/:id/close` | `ncr.closed` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/ncrs/:id/disposition` | `ncr.disposition_set` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/ncrs` | `ncr.raised` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/ncrs/from-iqc/:iqcTaskId` | `ncr.raised` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/ncrs/return-notes` | `return_note.created` | Yes | To build |

### `inventory`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Neutral | POST | `/orgs/:orgId/catalogue-requests` | `catalogue.request_created` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/facilities/plants` | `facility.plant_created` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/facilities/warehouses` | `facility.warehouse_created` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/inventory/items` | `inventory.item_created` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/stock/add` | `stock.added` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/stock/add` | `stock.added` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/stock/putaway` | `stock.putaway` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/stock/putaway` | `stock.putaway` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/storage/bins` | `storage.bin_created` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/storage/bins` | `storage.bin_created` | No | To build |

### `messages`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/projects/:projectId/chat/messages` | `chat.message_sent` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/projects/:projectId/chat/messages` | `chat.message_sent` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/submissions` | `submission.created` | Yes | To build |

### `documents`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/documents/:id/shares` | `document.shared` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/documents/:id/shares` | `document.shared` | No | To build |

### `network`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/enable-vendor-face` | `org.face_enabled` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/enable-customer-face` | `org.face_enabled` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/incoming-invites/:id/finalize` | `partner.invite_accepted` | Yes | To build |
| Neutral | POST | `/invites/:id/accept` | `partner.invite_accepted` | Yes | To build |
| Vendor | POST | `/vendor/orgs/:orgId/incoming-invites/:id/finalize` | `partner.invite_accepted` | Yes | To build |
| Customer | POST | `/customer/orgs/:orgId/incoming-invites/:id/decline` | `partner.invite_declined` | No | To build |
| Neutral | POST | `/invites/:id/reject` | `partner.invite_declined` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/incoming-invites/:id/decline` | `partner.invite_declined` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/vendor-invites/:id/revoke` | `partner.invite_revoked` | Yes | To build |
| Vendor | POST | `/vendor/orgs/:orgId/customer-invites/:id/revoke` | `partner.invite_revoked` | Yes | To build |
| Customer | POST | `/customer/orgs/:orgId/vendor-invites` | `partner.invite_sent` | Yes | To build |
| Vendor | POST | `/vendor/orgs/:orgId/customer-invites` | `partner.invite_sent` | Yes | To build |
| Customer | POST | `/customer/orgs/:orgId/vendors/:id/remove` | `partner.removed` | Yes | To build |

### `team`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Customer | POST | `/customer/orgs/:orgId/members/:membershipId/access/from-group` | `member.access_changed` | Yes | To build |
| Vendor | POST | `/vendor/orgs/:orgId/members/:membershipId/access/from-group` | `member.access_changed` | Yes | To build |
| Customer | POST | `/customer/invitations/:token/accept` | `member.invitation_accepted` | No | To build |
| Vendor | POST | `/vendor/invitations/:token/accept` | `member.invitation_accepted` | No | To build |
| Customer | POST | `/customer/invitations/:token/confirm` | `member.joined` | No | To build |
| Vendor | POST | `/vendor/invitations/:token/confirm` | `member.joined` | No | To build |
| Customer | POST | `/customer/orgs/:orgId/members/:membershipId/owner` | `member.ownership_transferred` | Yes | To build |
| Vendor | POST | `/vendor/orgs/:orgId/members/:membershipId/owner` | `member.ownership_transferred` | Yes | To build |
| Customer | DELETE | `/customer/orgs/:orgId/members/:membershipId` | `member.removed` | Yes | To build |
| Vendor | DELETE | `/vendor/orgs/:orgId/members/:membershipId` | `member.removed` | Yes | To build |

### `account`

| Portal | Method | Endpoint | Event(s) | Email | Status |
|---|---|---|---|---|---|
| Neutral | POST | `/mfa/disable` | `account.mfa_disabled` | Yes | To build |
| Neutral | POST | `/mfa/verify` | `account.mfa_enabled` | Yes | To build |
| Customer | POST | `/customer/auth/change-password` | `account.password_changed` | Yes | To build |
| Vendor | POST | `/vendor/auth/change-password` | `account.password_changed` | Yes | To build |
| Customer | POST | `/customer/auth/reset-password` | `account.password_reset` | Yes | To build |
| Vendor | POST | `/vendor/auth/reset-password` | `account.password_reset` | Yes | To build |
| Customer | POST | `/customer/orgs` | `org.created` | No | To build |
| Vendor | POST | `/vendor/orgs/:orgId/profile` | `vendor_profile.submitted` | No | To build |

# 42 — Notifications (in-app + email)

Status: **in progress**. PO/PI events, the processor Lambda, the email Lambda, the inbox API and the frontend bell and inbox are built. More domains are next (§7).

Last change: **inbox search, date range, sort and a 100-row page** (branch
`feat/notification-ui-improvements`). See §5a.

Scope: backend (this repo), frontend (`xor-enterprise-frontend-demo`), and AWS resources (created by hand for now).

## 1. Why

Customers, vendors and the platform act on each other's work all day (RFQs, quotes, PO/PI, box build, shipments, payments, invites), and nobody is told. This adds one pipeline:
1. Every action emits a typed event.
2. A Lambda decides who should hear about it and writes their in-app notifications.
3. A second Lambda sends the emails.
4. The frontend reads the inbox from the Node API.

Background work in this codebase is moving to **SQS + Lambda**, and notifications are the first piece built that way.

## 2. Architecture

```
API: service method succeeds
  → withNotifications (wraps the service; the service itself has no notification code)
  → notify(): stamp eventId/version/occurredAt → validate (Zod catalogue) → SQS SendMessage
                                                              │   notif-events  (+ DLQ, 5 receives)
λ notification-processor  (SQS trigger, ReportBatchItemFailures)
    rules[type]: counterparties + participants → recipient strategies per channel
      (the platform's choice, else the catalogue default; − actor, − inactive, deduped) → render
    → ONE transaction: INSERT notifications + email_deliveries  ON CONFLICT DO NOTHING
    → SendMessageBatch every still-'queued' delivery of the event
                                                              │   notif-email   (+ DLQ, 5 receives)
λ notification-email      (SQS trigger, ReportBatchItemFailures)
    claim the row (lease) → SES SendEmail → sent | failed | release + retry

Frontend → GET …/notifications/unread-count (polled) · GET …/notifications · POST …/read   [next]
```

### Reliability
| Situation | Behaviour |
|---|---|
| SQS delivers an event twice | Inserts are keyed by `(event_id, membership_id)`, so the second delivery adds nothing. |
| Processor crashes after commit, before queueing the emails | SQS redelivers the event. Jobs are read back from the deliveries still `queued`, not from the insert, so they get queued then. |
| An email job is delivered twice | The email Lambda claims the row (`status='queued'` and the lease is free) before sending. The duplicate is skipped. |
| An email Lambda invocation crashes mid-send | Its lease (`locked_until`, 60 s) expires and the redelivery claims the row. |
| SES throttles or errors | The lease is released, the record is reported as a batch-item failure and SQS retries it. Attempt 5 marks the row `failed`. |
| SES rejects the message (`MessageRejected`, sending paused…) | Marked `failed` immediately and acknowledged. |
| An invalid (poison) message | Logged at error and acknowledged. A retry can't fix it. |
| Repeated failure | After 5 receives SQS moves the message to the queue's DLQ. |
| **The API's SendMessage fails after the action commits** | **The event is lost.** This risk is accepted. The SDK retries, and `notify()` logs the full event at error so it can be replayed. `notify()` never fails the request. |

## 3. Code map

**Events (API side):** `src/features/notifications/`

| File | Holds |
|---|---|
| `events/envelope.ts` | The envelope `{ eventId, version, type, occurredAt, actor, payload }`, `defineEvent`, `EVENT_ENVELOPE_VERSION` |
| `events/<domain>.events.ts` | One domain's event schemas, e.g. `po-pi.events.ts` |
| `events/index.ts` | The catalogue: a Zod discriminated union over every domain. `NotificationEvent`, `EventOf<T>`, `NotifyInput` |
| `notify.ts` | `createNotifier()` / `notifier`. Never throws. When `NOTIF_EVENTS_QUEUE_URL` is unset it only logs |
| `withNotifications.ts` | Wraps a service: after a mapped method succeeds, builds its event(s) from `(args, result)` and calls `notify()` |
| `emitters/<domain>.emitter.ts` | `EventMap<Service>`: which method emits what, e.g. `po-pi.emitter.ts` |

**Processing (Lambda side):**

| File | Holds |
|---|---|
| `notifications.types.ts` | `Counterparty` (`org` / `rfqRecipients`), `Participants`, `RenderedNotification`, `Rule<E>` |
| `rules/<domain>.rules.ts` | The event's facts — its counterparties (the org(s) across from the actor) and participants (who worked on the record) — and what they're told: in-app text, and optionally a bespoke email. Pure: no DB access |
| `rules/index.ts` | The registry, typed as a total map over the catalogue. An event without a rule fails to compile |
| `notifications.email.ts` | `emailLayout()`, the single email layout. Escapes every line |
| `notifications.processor.service.ts` | `processEvent(event, deps)` and `emailJobSchema` |
| `notifications.email.service.ts` | `deliverEmail(job, deps)`: claim, send, classify the outcome |
| `notifications.recipients.ts` | The recipient strategies, `strategiesFor` (the platform's choice or the default) and `selectRecipients` |
| `notifications.repository.ts` | `saveForEvent`, `listQueuedDeliveries`, the context loaders, `findRecipientPolicy`, `listOrgMembers` / `listOrgOwners` / `listActiveContacts`, `claimDelivery`, `markSent`, `markFailed`, `releaseDelivery` |

**Recipient lookup:**
- A rule states only facts: its **counterparties** (the org(s) on the other side from the actor: one org, or every vendor on a project's RFQ) and its **participants** (membership ids of who worked on the record, per side).
- Each channel then runs one or more **recipient strategies** (`notifications.recipients.ts`), relative to the actor: `counterparty.*` or `myOrg.*` × `everyone` / `owner` / `participants`. Their results are combined and deduplicated by membership.
- Which strategies a notification uses: the platform's choice in `notification_recipient_policies` (set through `PATCH /platform/notification-recipient-policies`, docs/45 #9–#10), else the catalogue's default. **Default:** in-app → `counterparty.everyone`, email → `counterparty.owner`; the three drafts use `myOrg.*`. A stored strategy the event doesn't support falls back to the default for that channel, with a warning.
- Participants are checked against the receiving org's portal (`listActiveContacts`), so they never reach past the event's parties. A participants strategy that finds nobody picks nobody; there's no owner fallback.
- Permissions and role names play no part: an owner can't be trusted to grant a permission, and role names are free text each org invents.

**The Lambdas:**

| File | Holds |
|---|---|
| `src/lambdas/shared/bootstrap.ts` | A `DbClient` with `max: 1` per container, and the logger |
| `src/lambdas/notification-processor/handler.ts` | The SQS handler for the events queue |
| `src/lambdas/notification-email/handler.ts` | The SQS handler for the email queue |

**Build:** `npm run build:lambdas` produces `dist-lambda/<name>.zip`, a single ESM bundle with handler `index.handler`.

### Adding notifications to a module
1. `events/<domain>.events.ts` with `defineEvent(...)` entries, spread into `events/index.ts`.
2. `emitters/<domain>.emitter.ts` typed as `EventMap<TheService>`.
3. In that module's controller (its composition root), wrap the service: `withNotifications(createXService(...), xEvents)`. **The service itself does not change.**
4. `rules/<domain>.rules.ts`, spread into `rules/index.ts`. The compiler insists on it.

Code that has no service method to hang an event on (webhooks, crons) calls `notifier.notify()` directly.

## 4. PO/PI events (v1)
| Event | Emitted by | Notifies | Email | `notificationType` | `hasHyperlink` |
|---|---|---|---|---|---|
| `po.issued` | `issuePo` | vendor org | yes | `info` | true |
| `po.accepted` / `po.rejected` | `respondToPo` | customer org | yes | `success` / `warning` | true |
| `pi.issued` | `issuePi` | customer org | yes | `info` | true |
| `pi.accepted` / `pi.rejected` | `respondToPi` | vendor org | yes | `success` / `warning` | true |

**Email works exactly like the inbox.** Every event emails, to whoever its email strategies pick, unless the platform (a category or event switch) or the org (its whole-system switch) turns email off. There is no per-event "does it email" flag in code or in the database. A rule may write its own email; one that doesn't sends its in-app title and body through `emailLayout`. When every email recipient is switched off, no `email_deliveries` rows or email jobs are created.

**Display fields, also set per rule:**
- **`notificationType`** (`success` / `warning` / `info`; omitted means `info`): the inbox picks the icon and colour from it.
- **`hasHyperlink`** (omitted means `false`): the client renders `target` as a link only when it's `true` (see 4a).

"Notifies" is the counterparty; the event's recipient strategies pick its members. The actor is never notified. The org names and numbers in the payload are frozen at the moment of the action.

Project copies need no special handling: the payload names the org that owns the project the action happened on, so a vendor action on an Elecbits copy notifies Elecbits, never the original customer.

## 4a. Linking: how the frontend builds a notification's link
The backend never stores a URL. Each notification carries a **`target`** with enough parameters for the frontend to build the link **on the portal it's viewing**:
```json
"target": { "kind": "po_pi_agreement", "id": "<agreementId>", "projectId": "<projectId>", "projectType": "pcb_assembly" }
```
- **Where it comes from:** `kind`, `id` and `projectId` come from the rule's `render()`.
- **`projectType`** is added by the processor from `projects.type` whenever `projectId` is set, because no event payload carries it.
- **Why not a URL:** front-end route changes never break stored notifications, and the same row works on every portal.

**Frontend mapping** (helpers in `src/constants/Common/navigation/routes.constants.ts`):

| `kind` | customer portal | vendor portal | admin console |
|---|---|---|---|
| `po_pi_agreement` | `projectPoPiRoute(projectId, projectType)` → the project's PO & PI tab | `vendorPoProjectRoute(projectId)` → `/vendor/po-review/projects/:id` | `adminProjectRoute(projectId, { source: 'owned' \| 'shared', type }, { tab: 'po-pi' })` → the project's PO & PI tab (customer side as Purchases, vendor side as Sales) |

**Fallbacks:** if `projectType` is missing (rows written before it existed, or a deleted project), go to `/purchase-orders` on the customer portal, `/vendor/po-review` on the vendor portal, or the console's PO & PI list on its Purchases or Sales side.

The frontend opens every link **in a new tab**, so the list being read stays where it was.

**Adding a new `kind`:** the rule's `render()` sets the target, then add one row here and one case in the frontend resolver.

## 5. Data
- **`notifications`:** one row per recipient membership per event. Holds the frozen `title`/`body`, a semantic `target` pointer, `notification_type` (enum `success | warning | info`, default `info`), `has_hyperlink` (default false) and `read_at`. The last two came in migration `0187`. Unique on `(event_id, membership_id)`.
- **`email_deliveries`:** one row per (event, recipient). It holds:
  - `status`: `queued`, then `sent` or `failed`;
  - `attempts`, `ses_message_id`, `error`;
  - `locked_until`, the email Lambda's lease;
  - a unique key on `(event_id, membership_id)`.

## 5a. Inbox API

Mounted at `/api/v1/{customer|vendor}/orgs/:orgId/notifications`. Every route reads the caller's
own inbox (their membership in that org, on that face), so no request names a membership. Code:
`src/features/notifications/notifications.inbox.*`. Swagger: tags `Notifications (customer)` and
`Notifications (vendor)`.

| Route | Does |
|---|---|
| `GET /` | One page of the inbox, with `pagination: { total, limit, offset }` |
| `GET /unread-count` | `{ unreadCount }`. Cheap enough to poll; it drives the bell badge |
| `POST /read` | `{ ids: uuid[1..100] }` → `{ updated, unreadCount }`. Ids that aren't the caller's, or are already read, are ignored |
| `POST /read-all` | Marks every unread one read → `{ updated, unreadCount }` |

**`GET /` query parameters.** Unknown parameters are refused (400).

| Param | Default | Meaning |
|---|---|---|
| `unread` | absent | `true` keeps only unread notifications |
| `limit` | 20 | 1–100. Raised from 50 so the bell can load a full list in one request |
| `offset` | 0 | How many to skip: `offset = (page − 1) × limit` |
| `search` | absent | 1–100 characters, matched case-insensitively against the title **or** the body. `%` and `_` are matched literally, not as wildcards |
| `from` | absent | `YYYY-MM-DD`. Only notifications from the **start** of that day |
| `to` | absent | `YYYY-MM-DD`. Only notifications up to the **end** of that day |
| `sort` | `newest` | `newest` or `oldest`, by `created_at`, with `id` breaking ties so the order is stable |

- **Days are India time (IST).** `from=2026-10-26` starts at `2026-10-26T00:00:00+05:30`, and
  `to=2026-10-26` ends at `2026-10-26T23:59:59.999+05:30`, the same rule reservation hold dates
  use. Either end may be left out. `from` after `to` is a 400.
- **Filters combine**, and `pagination.total` counts what they match.
- **Paging is offset-based.** A notification that arrives while someone is on page 2 shifts the
  rows by one; the bell removes duplicate ids, and a cursor (`before=<id>`) is the fix if it ever
  matters.
- All filtering is in `notifications.inbox.repository.ts` (`matching()`), used by both the page
  and the count so the two can't disagree. The service turns the picked days into instants.

## 6. AWS resources (dev, created by hand)

| Resource | Settings |
|---|---|
| SQS `notif-events-dev` | Standard. Visibility timeout 180 s (6× the processor's 30 s timeout). Redrive to `notif-events-dlq-dev` after 5 receives |
| SQS `notif-email-dev` | Standard. Visibility timeout 90 s (6× the email Lambda's 15 s timeout). Redrive to `notif-email-dlq-dev` after 5 receives |
| λ `notification-processor-dev` | 512 MB, 30 s. SQS trigger from `notif-events-dev`: batch 10, max concurrency 2, report batch item failures |
| λ `notification-email-dev` | 256 MB, 15 s. SQS trigger from `notif-email-dev`: batch 5, max concurrency 2, report batch item failures |
| Role `notif-processor-dev-role` | `AWSLambdaBasicExecutionRole`, `AWSLambdaSQSQueueExecutionRole`, and `sqs:SendMessage` on `notif-email-dev` |
| Role `notif-email-dev-role` | `AWSLambdaBasicExecutionRole`, `AWSLambdaSQSQueueExecutionRole`, and `ses:SendEmail` |
| API identity (IAM user locally, the EC2 role in prod) | `sqs:SendMessage` on `notif-events-dev` |

**Lambda env:**
- **Both:** the DB vars (`PG*`, `PGSSL=true`), **`NODE_ENV=production`** (the dev logger's pino-pretty transport can't run from a bundle), `APP_URL`, and the Cognito vars. `env.ts` still requires the Cognito vars until it is split for Lambdas.
- **Processor:** `NOTIF_EMAIL_QUEUE_URL`.
- **Email:** `SES_FROM_EMAIL`, `SES_REGION`.

**API env:** `NOTIF_EVENTS_QUEUE_URL`, and optionally `SQS_REGION`.

**Deploy (manual):**
```
npm run build:lambdas
aws lambda update-function-code --function-name notification-processor-dev --zip-file fileb://dist-lambda/notification-processor.zip
aws lambda update-function-code --function-name notification-email-dev     --zip-file fileb://dist-lambda/notification-email.zip
```

**Production later:**
- The Lambdas in the RDS VPC behind RDS Proxy.
- A verified SES domain with DKIM, and SES production access.
- DLQ depth alarms.
- A CI deploy job.

## 7. Next
1. ~~**Inbox API**~~: built (§5a). Offset paging rather than the cursor first planned; customer and vendor only, no platform inbox yet.
2. ~~**Frontend**~~: built. The bell polls the unread count every 60 s. See the frontend's `docs/neutral/notifications.md`.
3. **More domains:** RFQ, quotes, box build, shipments, payments, invites, IQC/NCR/GRN. Move the org-invite email onto events. (The RFQ service's own email, `notifyRfqSent`, is retired: `rfq.sent` is the RFQ email.)
4. **Housekeeping:**
   - Split `env.ts` so the Lambdas stop needing the Cognito vars.
   - A CI deploy for the Lambdas.
   - SES bounce and complaint handling.
   - Per-user preferences.

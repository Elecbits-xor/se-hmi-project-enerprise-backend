# 43 — Notifications for component sourcing, PCB assembly and PCB fabrication

Status: **v1 built**. It follows the box build pattern (docs/42): payloads carry ids, and each rule is a `contextRule` that loads the names and parties it needs in the processor.

## Code map

| File | What it holds |
|---|---|
| `notifications/events/rfq.events.ts`, `rules/rfq.rules.ts`, `emitters/rfq.emitter.ts` | `rfq.sent`: its event, rule and `rfqEvents` map |
| `notifications/events/projects.events.ts` | the other 5 events |
| `notifications/rules/projects.rules.ts` | recipients, display flags and copy for those 5 events |
| `notifications/emitters/projects.emitter.ts` | one `EventMap` per service: `fabEvents`, `fabQuoteEvents`, `assemblyEvents`, `assemblyQuoteEvents`, `sourcingEvents`, `sourcingQuoteEvents` |
| `notifications/notifications.repository.ts` | `findProjectContext` (the context every rule loads) |

**Where the services are wrapped:**

| Controller | Wrapped service | Notes |
|---|---|---|
| `rfq.controller.ts` | RFQ service | only this controller, so automatic shares made through other features' RFQ service stay silent |
| `fab.controller.ts` | fab project service | the whole service |
| `fab.quote.controller.ts`, `assembly.quotes.controller.ts`, `sourcing.vendor-quotes.controller.ts` | quote services | the whole service |
| `assembly.controller.ts`, `sourcing.controller.ts` | project service | only the customer handlers use the wrapped one (`customerService`), because the platform create shares `createProject` |

**Out of scope for v1:**
- Platform (god-mode) routes.
- An admin console acting for a customer: its creates have a null creator, so they emit nothing.
- Everything services call internally:
  - the automatic share with Elecbits;
  - the copy and its RFQ;
  - mirrored quotes;
  - API- and rate-card-priced quotes.

## Where values come from

| Tag | Meaning |
|---|---|
| **ARG** | an argument of the wrapped service method |
| **RET** | the method's return value |
| **CTX** | loaded in the processor by `findProjectContext` (current at processing time, not frozen) |
| **RFQ** | the existing `listRfqVendorOrgIds` |
| **PERM** | the existing `listMembershipsWithPermission` |

`findProjectContext` returns:
- `projectType` (`projects.type`);
- `projectName` (the `name` column of `sourcing_projects` / `assembly_projects` / `fab_projects`);
- `customerOrg` (`projects.org_id` → `organizations`);
- `vendorOrg` (`organizations`, by `payload.vendorOrgId`);
- `acceptedVendorOrgs` (the type's `*_quote_org_selections.quoted_by_org_id`, for the payload's `selectionIds` within this project).

It returns null, which drops the event, when the project is gone or is not one of these three types.

**Quote permission key by project type** (`QUOTE`): `SOURCING_QUOTE`, `ASSEMBLY_QUOTE` or `FAB_QUOTE`.

## Events and rules

| Event | Endpoint → method | Emits when | Payload (source) | Recipients | Email | Type | Link |
|---|---|---|---|---|---|---|---|
| `rfq.sent` | `POST /customer/…/rfq/projects/:id/recipients` → `RfqService.sendRfq` | once per distinct `input.vendorOrgIds`; not when `membershipId` is null | `projectId`, `vendorOrgId` (ARG) | that vendor, `rfq:view` | no (`notifyRfqSent` still emails) | info | `project` |
| `project.received` | customer `POST …/{sourcing\|component-sourcing\|assembly\|fab}/projects` → `createProject` | creator membership is not null | `projectId` (RET `id`) | `rfqRecipients`, `rfq:view` (RFQ): in practice Elecbits, added in the create transaction | no | info | `project` |
| `quote.drafted` | vendor `POST …/quotes` → fab/assembly `addOfferAsVendor`, sourcing `addQuotesAsVendor` | fab/assembly: always; sourcing: `offers.length > 0` (RET) | `projectId`, `vendorOrgId` (ARG), `lineCount` (RET for sourcing, null otherwise) | the vendor's own org, `QUOTE.FORWARD` | no | info | `project_quotes` |
| `quote.submitted` | vendor `PUT …/quotes/selection` → fab/assembly `setForwardedOfferAsVendor`, sourcing `setForwardedOffersAsVendor` | fab/assembly: `input.offerId` not null (ARG); sourcing: `forwarded > 0` (RET) | `projectId`, `vendorOrgId` (ARG), `lineCount` | customer, `QUOTE.VIEW` (CTX) | **yes** | info | `project_quotes` |
| `quote.withdrawn` | the same as `quote.submitted` | fab/assembly: `input.offerId` null; sourcing: `withdrawn > 0` (RET) | the same | customer, `QUOTE.VIEW` | no | warning | `project_quotes` |
| `quote.accepted` | customer `PUT …/fab\|assembly/projects/:id/quotes/selection` → `setAcceptedQuote`; `PATCH …/sourcing/projects/:id/selections` → `setSelections` | at least one accepted selection id (RET) | `projectId` (ARG), `selectionIds` (RET) | each accepted vendor, `QUOTE.VIEW` (CTX) | **yes** | success | `project_quotes` |

The processor always removes the actor from the recipients.

`setAcceptedQuote` and `setSelections` now take `ctx: { orgId, membershipId }` as their first argument, so the event can name who acted.

## Linking (frontend `getNotificationHref`)

Each target is `{ kind, id: projectId, projectId }`, and the processor adds `projectType`. Because `kind` is free text in the inbox schema, this needed no schema change.

| `kind` | customer inbox | vendor inbox | admin console (customer / vendor tab) |
|---|---|---|---|
| `project` | `projectDetailRoute(projectId, projectType)` | `vendorRfqProjectRoute(projectId)` | `adminProjectRoute(projectId, { source: 'owned' / 'shared', type })` |
| `project_quotes` | the same + `?tab=quotes` | `vendorRfqProjectRoute(projectId)?tab=quotes` | the same + `{ tab: 'quotes' }` as `extra` |

- **Fallbacks:** without `projectType`, the customer inbox goes to `PROJECTS_ROUTE` and the admin console to `ADMIN_PROJECTS_ROUTE`.
- **Elecbits' copy:** a forward on the copy notifies Elecbits' customer portal and links to the copy itself, which is where Elecbits picks what to forward.

## Known limits

- **Withdraw with nothing forwarded:** fab/assembly `quote.withdrawn` fires on any `offerId: null`, even if nothing was forwarded.
- **Repeat accepts:** re-accepting the same vendor notifies it again.
- **Spam on re-saves:** `quote.drafted` fires on every sourcing save, revisions included.
- **Names aren't frozen:** they come from the context, so a project renamed before the event is processed shows its new name.

## Not yet

- **`quote.revised`:** needs to know whether the edited offer is the forwarded one.
- **`quote.acceptance_cleared`:** the previous vendor isn't known once the acceptance is cleared.
- **Moving `notifyRfqSent` onto `rfq.sent`.**
- **The frontend `project` / `project_quotes` cases.**

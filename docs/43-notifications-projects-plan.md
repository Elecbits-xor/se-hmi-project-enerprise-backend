# 43 — Notifications for component sourcing, PCB assembly and PCB fabrication

Status: **v1 built**. It follows the box build pattern (docs/42): payloads carry ids, and each rule is a `contextRule` that loads the names and parties it needs in the processor.

## Code map

| File | What it holds |
|---|---|
| `notifications/events/rfq.events.ts`, `rules/rfq.rules.ts`, `emitters/rfq.emitter.ts` | `rfq.sent`: its event, rule and `rfqEvents` map |
| `notifications/events/{sourcing,assembly,fab}.events.ts` | each service's 5 events (`<service>.project_created`, `quote_drafted`, `quote_submitted`, `quote_withdrawn`, `quote_accepted`) |
| `notifications/rules/{sourcing,assembly,fab}.rules.ts` | each service's counterparties, participants, display flags and copy |
| `notifications/rules/project.helpers.ts`, `rules/counterparty.ts` | shared pure helpers: context loader, link targets, wording, counterparties, participants |
| `notifications/emitters/{sourcing,assembly,fab}.emitter.ts` | one `EventMap` per service: `sourcingEvents`, `sourcingQuoteEvents`, `assemblyEvents`, `assemblyQuoteEvents`, `fabEvents`, `fabQuoteEvents` |
| `notifications/notifications.recipients.ts` | the recipient strategies: which members each channel reaches |
| `notifications/notifications.repository.ts` | `findProjectContext` (the context every rule loads, participants included), `listOrgMembers`, `listOrgOwners`, `listActiveContacts` |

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
| **STRATEGY** | the recipient strategies (`notifications.recipients.ts`): which members get it in-app and by email — the platform's choice per notification, else the catalogue default |

`findProjectContext` returns:
- `projectType` (`projects.type`);
- `projectName` (the `name` column of `sourcing_projects` / `assembly_projects` / `fab_projects`);
- `customerOrg` (`projects.org_id` → `organizations`);
- `vendorOrg` (`organizations`, by `payload.vendorOrgId`);
- `acceptedVendorOrgs` (the type's `*_quote_org_selections.quoted_by_org_id`, for the payload's `selectionIds` within this project);
- the participants: `creatorMembershipId` (`projects.created_by_membership_id`), `acceptedParticipantIds` (each accepted selection's `selected_by_membership_id` and its offer's `quoted_by_membership_id`), `vendorQuoterIds` (the payload vendor's `*_quote_offers.quoted_by_membership_id` on this project; sourcing joins offer → quote line → BOM line item).

It returns null, which drops the event, when the project is gone or is not one of these three types.

**Recipients:** a rule names the **counterparties** (the org(s) on the other side from the actor) and the **participants** (who worked on the record). The event's recipient strategies then pick the members, per channel. Default: in-app → `counterparty.everyone`, email → `counterparty.owner` (drafts: `myOrg.*`); the platform can choose others per notification (docs/45 #9–#10). Permissions play no part. The actor is always removed, and settings filter afterwards.

## Events and rules

`<service>` is `sourcing`, `assembly` or `fab`. Each service's events are in its own category.

| Event | Endpoint → method | Emits when | Payload (source) | Counterparty | Email | Type | Link |
|---|---|---|---|---|---|---|---|
| `rfq.sent` | `POST /customer/…/rfq/projects/:id/recipients` → `RfqService.sendRfq` | once per distinct `input.vendorOrgIds`; not when `membershipId` is null | `projectId`, `vendorOrgId` (ARG) | that vendor org | yes, generic text (the only RFQ email) | info | `project` |
| `<service>.project_created` | customer `POST …/{sourcing\|component-sourcing\|assembly\|fab}/projects` → `createProject` | creator membership is not null | `projectId` (RET `id`) | the creator's own org (no counterparty): the creator by email (`self`), teammates in-app; the vendor is not told | yes, the creator confirmation, plus the new-project alert to the event's fixed addresses | info | `project` |
| `<service>.quote_drafted` | vendor `POST …/quotes` → fab/assembly `addOfferAsVendor`, sourcing `addQuotesAsVendor` | fab/assembly: always; sourcing: `offers.length > 0` (RET) | `projectId`, `vendorOrgId` (ARG); sourcing also `lineCount` (RET) | none: the quoting vendor's own org, through `myOrg.*` | yes, generic text | info | `project_quotes` |
| `<service>.quote_submitted` | vendor `PUT …/quotes/selection` → fab/assembly `setForwardedOfferAsVendor`, sourcing `setForwardedOffersAsVendor` | fab/assembly: `input.offerId` not null (ARG); sourcing: `forwarded > 0` (RET) | `projectId`, `vendorOrgId` (ARG); sourcing also `lineCount` | the customer org (CTX) | yes, bespoke text | info | `project_quotes` |
| `<service>.quote_withdrawn` | the same as `quote_submitted` | fab/assembly: `input.offerId` null; sourcing: `withdrawn > 0` (RET) | the same | the customer org (CTX) | yes, generic text | warning | `project_quotes` |
| `<service>.quote_accepted` | customer `PUT …/fab\|assembly/projects/:id/quotes/selection` → `setAcceptedQuote`; `PATCH …/sourcing/projects/:id/selections` → `setSelections` | at least one accepted selection id (RET) | `projectId` (ARG), `selectionIds` (RET) | each accepted vendor org (CTX) | yes, bespoke text | success | `project_quotes` |

Which members receive it comes from the recipient strategies (STRATEGY). The participants each event offers: `quote_submitted` / `quote_withdrawn` → the project's creator; `quote_accepted` → whoever forwarded the accepted quote and whoever priced it; `quote_drafted` → the vendor's members who priced the project (its own org; it has no counterparty); `rfq.sent` and `project_created` → none. Email works like the inbox: every event emails unless switched off; "generic text" is the in-app title and body.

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

- **Withdraw with nothing forwarded:** fab/assembly `<service>.quote_withdrawn` fires on any `offerId: null`, even if nothing was forwarded.
- **Repeat accepts:** re-accepting the same vendor notifies it again.
- **Spam on re-saves:** `sourcing.quote_drafted` fires on every sourcing save, revisions included.
- **Names aren't frozen:** they come from the context, so a project renamed before the event is processed shows its new name.

## Not yet

- **`<service>.quote_revised`:** needs to know whether the edited offer is the forwarded one.
- **`<service>.quote_acceptance_cleared`:** the previous vendor isn't known once the acceptance is cleared.
- **The frontend `project` / `project_quotes` cases.**

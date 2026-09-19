# Permission hierarchy — derivation report

How the data in this directory was produced, what was left out and why, and the
judgment calls that a reviewer should check rather than assume.

Generated against the router source as of 2026-09-17.

**Files in this directory**

| File | What it is |
| --- | --- |
| `permission-hierarchy.customer.json` | The `GET /permissions/hierarchy?portalType=customer` response body. |
| `permission-hierarchy.vendor.json` | The same for `portalType=vendor`. |
| `permission-seed.json` | The same two trees flattened into the five seed tables. |
| `route-permission-map.md` | Every mounted endpoint → its permission key. |
| `report.md` | This file. |

The validator is `scripts/validate-permission-hierarchy.ts`
(`npx tsx scripts/validate-permission-hierarchy.ts`). Its output is at the end of
this report.

## Headline numbers

| | Customer | Vendor |
| --- | --- | --- |
| Groups | 46 | 33 |
| Permissions | 90 | 73 |
| Mounted endpoints covered | 116 | 92 |
| Max tree depth | 3 | 3 |

279 mounted endpoints exist in total. 208 are in scope and every one of them has a
permission; 71 are excluded (below). The seed holds 163 permissions, 79 groups,
45 group→group edges, 163 group→permission placements and 102 dependencies.

## 1. What was read, and how routes were resolved

Route definitions were extracted from every `src/**/*.routes.ts` file, then each
router export was resolved to the prefix(es) it is mounted under by reading the
composition roots directly: `src/app.ts`, `src/routes/index.ts` and
`src/routes/{customer,vendor,platform,neutral}/index.ts`.

**Every router export resolved to a mount point** — there are no orphan routers, and
nothing had to be guessed. The validator re-derives this independently and fails if a
router export appears that its mount table doesn't know, so the table can't silently
go stale.

A route **definition** is `file:line`. A definition mounted on two trees produces two
**endpoints**. This distinction matters: five routers are mounted on both the customer
and vendor trees, so their definitions each yield two endpoints.

## 2. Excluded routes (71 endpoints)

### Public / unauthenticated — 32 endpoints

Auth, MFA, invitation-token redemption and the payment webhook. These run before the
caller has an identity (or, for the webhook, with no user at all), so no permission
can gate them.

- `POST /api/v1/{customer,vendor}/auth/*` — signup, confirm, resend-code,
  forgot-password, reset-password, login, refresh, logout, change-password
  (`auth/auth.routes.ts`, mounted on both trees: 18 endpoints)
- `POST /api/v1/auth/email-lookup` (`auth/auth.lookup.routes.ts:27`)
- `POST /api/v1/mfa/{setup,verify,disable,challenge}` (`mfa/mfa.routes.ts`)
- `GET /api/v1/{customer,vendor}/invitations/:token` and
  `POST .../:token/{signup,accept,confirm}` (`invitations/invitations.routes.ts`,
  both trees: 8 endpoints) — the caller is holding a token *because* they are not yet
  a member
- `POST /api/v1/webhooks/razorpay` (`payments/payment.webhook.routes.ts:13`) —
  authenticated by provider signature, not by a user
- `GET /health`, `GET /health/ready` (`health/health.routes.ts`)

### Platform / internal admin — 30 endpoints

The whole `/api/v1/platform/**` tree. Per the resolution order in
`docs/apis.md` §7 step 1, a platform member of the platform-owner org is allowed
everything in any org; that god-mode path is deliberately *not* expressed as
member permissions, so putting these routes in a portal hierarchy would be wrong.
Includes `organizations.platform`, `projects.platform`, `chat.platform`,
`assembly.platform`, `component-sourcing.platform`, `bom.platform`,
`gerber.platform`, `pnp.platform`, `upload.platform`, `submissions.platform` and
`auth.platform`.

### Neutral, account-level (not org-scoped) — 9 endpoints

Authenticated, but they resolve nothing from an org membership, so an org-scoped
permission has nothing to key on:

- `GET|PATCH /api/v1/{customer,vendor,platform}/me` (`me/me.routes.ts:23-24`, 6
  endpoints) — the caller's own profile
- `GET /api/v1/invites`, `POST /api/v1/invites/:id/{accept,reject}`
  (`org-invites/org-invites.neutral.routes.ts`) — the cross-portal invite inbox,
  addressed to a **user** before they hold a membership in the inviting org

### In scope but ungateable — 2 endpoints

- `POST /api/v1/customer/orgs` and `POST /api/v1/vendor/orgs`
  (`organizations/organizations.routes.ts:49`) — creating the org. The caller is
  authenticated but has no membership yet, so by construction no org-scoped
  permission can gate it. Listed in `route-permission-map.md` as
  *excluded — see report.md*, and named explicitly in the validator so the coverage
  check does not demand a key for it.

### Neutral but *included* — 2 definitions, 4 permission entries

`GET /api/v1/fx/rates` (`fx/fx.routes.ts:20`) and `GET /api/v1/mpn/lookup`
(`mpn/mpn.routes.ts:21`) sit on the neutral tree but are read from inside both
portal UIs (quote pricing, part search). They are included, and each appears in
**both** hierarchies as `fx-rate:view` / `mpn:lookup`. This is the one place where a
route outside a portal tree earns a portal permission — flagged because it is a
judgment call, not something the mount structure told us.

## 3. Modules with no routes

`docs/product_architecture.md` ("Modules") lists Component Sourcing, PCB
Fabrication, PCB Assembly, Box Build, RFQ, Finance, Purchase Order and Inventory. All
eight exist as top-level groups in at least one portal. Two asymmetries:

- **PCB Fabrication, PCB Assembly, Box Build, Component Sourcing** exist on both
  sides but mean different things: the customer *creates projects and accepts
  quotes*; the vendor *builds and forwards quotes*. Hence no
  `fab-project:create` on the vendor side and no `fab-quote:create` on the customer
  side.
- **Payments** are customer-only. There is no vendor-side payment or receipt route in
  this codebase — no `payment:*` or `receipt:*` key exists for `vendor`. When
  vendor-side settlement lands it will need new keys.

Groups beyond the documented module list were added where routes exist but no module
name covers them: Design Files, Projects, Orders & Shipments (customer) /
Orders & Dispatch (vendor), Receiving & Inspection, Project Chat (vendor), Documents,
Uploads, Organization, Vendor Network / Customer Network, Vendor Profile, Reference
Data and Support. The doc's module list is not exhaustive of the shipped API surface.
There are 18 top-level groups on the customer side and 16 on the vendor side.

## 4. Old-to-new key mapping

> **Status update:** the keys have since been wired into the routes and `requireRole` is gone —
> see `PROGRESS.md` step 6. The text below describes the codebase as it was when the data was
> generated.

**There is nothing to map.** No route in this codebase calls `checkUserPermission`
(or any equivalent) — the identifier does not appear in `src/` at all. Org-scoped
routes are gated by `loadMembership` + `requireRole(...)` in
`src/middleware/authorize.ts`, i.e. by **role**, not by permission key. So:

- no existing permission keys were replaced;
- the `Current key (if any)` column in `route-permission-map.md` is `—` for every row;
- **all 208 in-scope endpoints are new ground.** Wiring these keys into the routes is
  a follow-up change, deliberately not attempted here (the task is data-only).

Worth flagging: the permission tables themselves don't exist yet either.
`src/db/schema/` has no `permissions`, `permission_groups`,
`permission_group_children`, `permission_group_permissions` or
`permission_dependencies` table — see §6.

## 5. Documentation inconsistencies

### No `:write` keys anywhere

The task asked for every place the docs still say `po:write` / `payment:write`.
**There are none.** `grep -rn "po:write\|payment:write"` across `src/`, `docs/` and
the root markdown returns nothing, and no `docs/permission-approach-architecture.md`
exists in this repo (nor any file matching `*permission*`). The `resource:action`
model, `dependsOn`, groups, and `GET /permissions/hierarchy` are **not documented
here at all** — they came from the task description. If that doc exists, it lives
outside this repository, and its `:write` lines could not be located to list.

### What the docs *do* describe is a different model

`docs/apis.md` §§4–7, `docs/db_schema.md` and `docs/product_architecture.md`
describe permissions as a `(module_key, action_key)` pair over four tables
(`modules`, `module_actions`, `role_permissions`,
`membership_permission_overrides`) — **not** `resource:action` keys in a group
hierarchy. The two models disagree on more than naming:

1. **Unit of permission.** Documented: `component_sourcing : delete`. Generated:
   `sourcing-quote:accept`. The generated keys are finer-grained and per-resource,
   not per-module.
2. **`full_access` wildcard.** `docs/apis.md:160`, `docs/db_schema.md:160`,
   `docs/system_architecture.md:85,112` and `docs/product_architecture.md:116`
   describe a `full_access` action that acts as a wildcard for its module. The
   generated model has no wildcard — a group is a UI grouping, not a grant, so
   "everything in Component Sourcing" means selecting that group's descendants.
   **These lines need updating**, and they are the closest analogue to the `:write`
   lines the task expected:
   - `docs/apis.md:156` — the standard action list (`view, create, edit, delete, approve, view_own, view_all, full_access`)
   - `docs/apis.md:160` — "`full_access` action is special… wildcard"
   - `docs/apis.md:165` — the `action_key` column comment enumerating `'full_access','view','create','edit','delete'`
   - `docs/apis.md:181`, `:213`, `:218` — role baseline and resolution order in terms of `full_access`
   - `docs/db_schema.md:156`, `:160`, `:165`, `:181`, `:213`, `:218` — same content, duplicated
   - `docs/system_architecture.md:85`, `:112` — resolver description and resolution order
   - `docs/product_architecture.md:116`, `:127`, `:133`, `:144` — module list, action list, `Component Sourcing : Delete` example, role-baseline example
3. **Action vocabulary.** The docs use `edit`; the generated keys use `update`
   (matching the HTTP verb and the task's stated vocabulary). The docs' `approve`
   survives as `boxbuild-review:approve`. Domain verbs the docs don't anticipate:
   `accept`, `forward`, `submit`, `send`, `respond`, `issue`, `cancel`, `revoke`,
   `remove`, `share`, `revoke-share`, `gate-entry`, `verify`, `transition`,
   `enable-face`, `lookup`, `upload`, `decline`, `reject`, `request-changes`,
   `reset`.
4. **Dependencies.** `dependsOn` has no counterpart in the documented model.

**Nothing in `docs/` was edited** — this task produces data and reports only.

## 6. Shared keys across portals — decision (c), with a caveat

**Applied: (c).** Keys are *not* made portal-distinct; `permissions.portalType` carries
the portal, and the intended uniqueness constraint is `(key, portal_type)`.

**The caveat the task asked me to check:** "check the actual schema" — and the actual
schema has **no `permissions` table at all**. There is no
`permissions.key` unique constraint today, because there is no `permissions` table,
no `permission_groups`, and none of the join tables. The permission layer described
in `docs/apis.md` §§4–7 has never been implemented; `src/db/schema/` jumps from
identity/tenancy straight to the feature tables. So (c) is a **recommendation for the
table when it is created**, not a description of a constraint that exists.

Why (c) rather than (a) or (b):

- **(a) is wrong on the merits.** 48 keys appear in both portals, and several mean
  materially different things. `po:view` on the customer side reads POs the org
  *issued*; on the vendor side, POs it *received*. `partner-invite:create` invites a
  vendor from one side and a customer from the other. Collapsing those into one row
  would make it impossible to grant one without the other.
- **(b) would work** but bloats every key with a prefix even where the two sides
  genuinely agree (`chat:view`, `upload:upload`, `member:view`, `address:*`,
  `billing-profile:*`, `inventory-*`), and it puts portal information in two places
  at once — the key string *and* `portalType`.

**Concrete consequence:** the same key string appears in both files, so a
`UNIQUE (key)` constraint on `permissions` **will reject this seed**. The table needs
`UNIQUE (key, portal_type)`. Permission IDs are portal-prefixed
(`perm_customer_po_view` vs `perm_vendor_po_view`) so the seed is unambiguous
regardless.

Group keys *are* portal-prefixed (`customer-purchase-orders` vs
`vendor-purchase-orders`), because the task requires group keys unique across
portals. The validator enforces that.

### The 48 keys held by both portals

Of the 163 seeded permissions, 90 are customer and 73 vendor; 48 key strings occur on
both sides, leaving 42 customer-only and 25 vendor-only.

`address:create`, `address:delete`, `address:update`, `address:view`,
`assembly-quote:view`, `billing-profile:create`, `billing-profile:delete`,
`billing-profile:update`, `billing-profile:view`, `boxbuild-project:view`,
`boxbuild-quote:view`, `boxbuild-review:view`, `chat:send`, `chat:view`,
`document:revoke-share`, `document:share`, `document:view`, `fab-quote:view`,
`fx-rate:view`, `incoming-invite:accept`, `incoming-invite:decline`,
`incoming-invite:view`, `inventory-item:create`, `inventory-item:update`,
`inventory-item:view`, `inventory-packaging:create`, `inventory-packaging:delete`,
`inventory-packaging:update`, `member-invitation:create`,
`member-invitation:revoke`, `member-invitation:view`, `member:remove`,
`member:update`, `member:view`, `mpn:lookup`, `order:view`,
`organization:enable-face`, `organization:update`, `organization:view`,
`partner-invite:create`, `partner-invite:revoke`, `partner-invite:view`, `po:view`,
`rfq:view`, `shipment:view`, `sourcing-quote:view`, `upload:delete`,
`upload:upload`.

Four of those are the asymmetric-meaning cases worth singling out:
`sourcing-quote:view`, `fab-quote:view`, `assembly-quote:view` and
`boxbuild-quote:view` mean "read the offers vendors returned" on the customer side and
"read the offers this org built" on the vendor side — the same string, two different
row sets, which is exactly why (a) fails.

## 7. Judgment calls a reviewer should check

These are the places where the key isn't dictated by the route and I chose:

1. **`grn:create` sits on an inward route.** `POST /inwards/:id/grns`
   (`inward/inward.routes.ts:110`) is handled by `grnController.create`. Keyed
   `grn:create`, not `inward:*`, because the capability being granted is *issuing a
   goods receipt note*. Its `dependsOn` includes `inward:view`.
2. **`:forward` for vendor quote selection.** The owner-only route that picks which
   internal offer reaches the customer (`PUT .../quotes/selection` on each vendor
   quote router) is `<x>-quote:forward`, not `:update` — it is a disclosure decision,
   and a shop may well let a junior build quotes but not choose what the customer
   sees.
3. **`:accept` for customer quote selection.** The mirror-image customer route
   (`PUT .../quotes/selection`) is `<x>-quote:accept`: it commits the org to a
   supplier, so it is the money decision, not an edit.
4. **Box-build review verbs are split five ways.** `approve`, `reject`,
   `request-changes`, `reset` and `view` rather than one `review:update`. The vendor
   router has 10 review routes across section-level and project-level review; several
   distinct paths collapse onto `request-changes` because they all send work back to
   the customer with comments. Worth confirming `boxbuild-review:reset` deserves to
   be separable — it clears a verdict, which is arguably an admin-only escape hatch.
5. **`shipment:transition` vs `shipment:update`.** Moving a shipment through dispatch
   states is separated from editing its contents, because "can pack a box" and "can
   declare it shipped" are different levels of trust. Three distinct vendor routes map
   to `shipment:update`.
6. **`organization:enable-face` is one key across both portals.** Enabling the org's
   second face is `organization:enable-face` in both files (customer routers at
   `organizations.routes.ts:69`, vendor at `organizations.vendor.routes.ts:19`).
   Same capability, mirrored.
7. **Packaging depends on `inventory-item:view`, not a `packaging:view`.** There is no
   standalone packaging read route — packaging is returned inline with the item — so
   the three packaging mutations depend on the item read.
8. **`receipt:view` is separate from `payment:view`.** `GET /payments/:id/receipt`
   returns a financial document; finance teams often want it readable by people who
   should not see the whole payment trail. Depends on `payment:view`.
9. **`upload:delete` depends on `upload:upload`, not a view.** There is no upload
   read route; the only way to reach a file is to have put it there or to see it via
   `document:view`.
10. **Chat is one pair of keys per portal, not per project type.** `chat:view` covers
    four routes (threads, messages, unread count) and `chat:send` the post route.
11. **`sourcing-quote:view` covers two customer routes** — the quote list and the
    per-line offer detail — because both are the same "read what vendors offered"
    capability.
12. **`inward:gate-entry` and `inward:verify` are separate from `inward:update`.**
    Gate entry and IQC sign-off are dock-floor actions with audit weight; editing the
    consignment record is clerical.

## 8. Dependencies

102 dependency edges, all within-portal and acyclic — 53 on the customer side, 49 on
the vendor side. Two patterns:

- **Mutating implies reading the same resource** — the common case, because every
  mutating route is reached from a list or detail screen and most take an `:id` the
  caller can only have obtained from a read.
- **Cross-resource, where the handler genuinely reads the other resource** —
  `payment:create` → `po:view` (a payment is posted against a PO); `rfq:send` →
  `vendor-link:view` (recipients are chosen from the linked-vendor list);
  `shipment:create` → `order:view`; `<x>-quote:create` → `rfq:view` on the vendor
  side; `<x>-quote:accept` → `<x>-project:view` on the customer side;
  `grn:create` → `inward:view`.

Keys with no dependency are pure reads, or creates that start from a blank form
(`sourcing-project:create`, `inward:create`, `billing-profile:create`,
`upload:upload`, `submission:create`, `partner-invite:create`,
`member-invitation:create`, `vendor-profile:create`, `inventory-item:create`).

## 9. Validator output

`npx tsx scripts/validate-permission-hierarchy.ts`:

```
permission hierarchy validation PASSED

  customer: 46 groups, 90 permissions, 116 endpoints covered
  vendor: 33 groups, 73 permissions, 92 endpoints covered
  routes: 279 mounted endpoints in source, 208 in-scope requiring a permission
  seed: 163 permissions, 79 groups, 45 group edges, 163 placements, 102 dependencies
```

The validator was negative-tested: injecting a nonexistent `routes` entry, a
`dependsOn` pointing at a missing key, an emptied group, a malformed key, the same
permission placed in two groups, a group key reused across portals, and a dependency
cycle each produced a non-zero exit with a named failure, including the resulting
seed/hierarchy divergence.

## 10. What this task deliberately did not do

> **Status update:** all four items below have since been done (routes wired, `requireRole`
> removed, the tables defined in migration 0090, the old docs marked superseded). 0090 is not yet
> applied to the shared database — see `PROGRESS.md`.

- **No routes, middleware or schema were modified.** Data and reports only.
- **No docs were edited.** §5 lists the lines that need updating; updating them is
  yours to approve.
- **The keys are not wired into the routes.** Nothing enforces these permissions yet;
  `requireRole` remains the live gate.
- **The permission tables don't exist.** `permission-seed.json` cannot be applied
  until they are created, with `UNIQUE (key, portal_type)` on `permissions` (§6).

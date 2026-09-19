# Permissions rollout — backend progress

Checklist for the backend steps in `permissions-implementation-plan.md`. Ticked as each lands,
with the files it touched and the decisions it forced. Read this first after a context reset:
resume at the first unticked step.

All eight steps are done and rolled out on the demo database (see "Rollout" below).

- [x] **Step 1 — Schema and migration.** Landed before this pass.
- [x] **Step 2 — Seed data.** Applied 2026-09-17: 163 permissions, 81 groups, 286 links.
- [x] **Step 3 — Resolver and middleware.**
- [x] **Step 4 — Dynamic role names.** Including the invite carrying access and make-owner.
- [x] **Step 5 — Permission APIs.**
- [x] **Step 6 — Wire keys into routes.**
- [x] **Step 7 — Backfill.** Run 2026-09-17: 1 membership granted Standard Access.
- [x] **Step 8 — Enforce.** Docs and dead code done; local `.env` set to `enforce`.

## Rollout — done 2026-09-17 (demo RDS)

1. **0090 applied.** The orphan `__drizzle_migrations` row (id 104) had already been removed by
   the time this ran, and 0090 was applied as id 105. It drops no tables, so the out-of-band
   `iqc_*` tables survive — their schema/migration drift is still open and unrelated.
2. **Seeded.** `permissions` 163, `permission_groups` 81, `permission_group_permissions` 286.
3. **Backfilled.** The one non-owner membership (vendor, `member`) now holds `standard-access`.
4. **Shadow check.** There was no real non-owner traffic to log, so the check was run directly:
   that member resolves 52 keys; of the 50 keys on routes that were open to members before,
   **0 would be denied**, and **0 owner-only keys** are granted.
5. **Enforce.** `PERMISSIONS_MODE=enforce` in the local `.env`; the built server boots, `/health` is
   200 and `/docs.json` lists the new routes. **Deployed environments read their own env** —
   set `PERMISSIONS_MODE` there (shadow first, then enforce) when this ships.

## Step 1 — Schema and migration

| File | Change |
|---|---|
| `src/db/schema/permissions.ts` | New: the 7 permission tables. |
| `src/db/schema/identity.ts` | `memberships.role` enum -> text, length check. |
| `src/db/schema/invitations.ts` | `role` enum -> text; added `group_ids`, `permission_ids`. |
| `src/db/schema/enums.ts` | Dropped the `role_type` pg enum. |
| `migrations/0090_add-permission-tables-and-dynamic-roles.sql` | Generated migration. |

## Step 2 — Seed data

| File | Change |
|---|---|
| `src/features/permissions/seed/permission-seed.json` | New: the system catalogue. |
| `src/features/permissions/seed/permission-seed.ts` | New: types + import-time validation. |
| `src/scripts/seed-permissions.ts` | New: idempotent loader (`npm run db:seed-permissions`). |
| `package.json` | Added the `db:seed-permissions` script. |

Catalogue as it stands: 163 permissions (90 customer / 73 vendor), 81 groups (47 / 34),
45 hierarchy edges, 286 group-permission links, 102 dependencies. Validation passes — no
cycles, no dangling ids, nothing crossing portals, every permission filed in a group.

Validation lives at import time in `permission-seed.ts`, not in a standalone script under
`scripts/`: importing the catalogue is what proves it coherent, so every consumer gets the
guarantee rather than only the seed CLI. `npm run typecheck` is therefore also the catalogue's
syntax check.

### (Resolved) 0090 was stranded

`npm run db:seed-permissions` currently fails with `relation "permissions" does not exist`.
The loader is fine; the tables aren't there, and **`npm run db:migrate` will not create them**.

Why: Drizzle applies only journal entries whose `when` is greater than
`max(created_at)` in `drizzle.__drizzle_migrations` (that column stores the journal's `when`,
not wall-clock). The table holds a row — `id=104`, `created_at=1789631411620`
(2026-09-17T07:50:11Z) — that matches **no** entry in `meta/_journal.json`. Migration 0090's
`when` is `1789630692823` (07:38:12Z), twelve minutes EARLIER, so 0090 is silently considered
already applied and is skipped forever. `db:migrate` exits "Migrations up to date" having done
nothing.

That orphan row is a real migration whose `.sql` and `_snapshot.json` were deleted from the
repo: diffing the live schema against `0089_snapshot.json` shows it created the six `iqc_*`
tables (`iqc_aql_plans`, `iqc_audit_logs`, `iqc_checklists`, `iqc_failure_reasons`,
`iqc_inspection_profiles`, `iqc_settings`). Those tables exist in the database but in no
`src/db/schema/` file and no migration — **pre-existing drift, unrelated to permissions, left
untouched.** Note this means `db:generate` would currently emit DROPs for them; that needs
settling on its own before anyone regenerates.

Unblocking it needs one of these, and it is a deliberate call, not a cleanup:

1. **Delete the orphan row** (`DELETE FROM drizzle.__drizzle_migrations WHERE id = 104`).
   Smallest change and reversible — the row's exact values are recorded above. Because the
   migration's file and snapshot are gone, Drizzle will never try to re-apply it, so the only
   effect is to lower `max(created_at)` back below 0090's `when`. The `iqc_*` tables survive.
2. **Reconstruct the missing migration** as `0091_add-iqc-tables.sql` (+ snapshot) from the
   live `iqc_*` DDL, so the journal and the database agree again, then let 0090 apply. Correct
   long-term, more work, and fixes the `db:generate` drift at the same time.

Option 1 was attempted and denied by the sandbox as a shared-resource change; it needs an
operator. Do NOT "fix" this by hand-editing 0090's `when` in `meta/_journal.json` — the
journal is generated (CLAUDE.md §4) and rewriting it desynchronises every other checkout.

## Step 3 — Resolver and middleware

| File | Change |
|---|---|
| `src/features/permissions/permissions.repository.ts` | The recursive CTE: `resolveKeys` (flat key set for the gate) and `resolveSources` (the provenance rows behind the audit view). |
| `src/middleware/authorize.ts` | `loadMembership` resolves `isOwner` once; `requireOwner`; `checkPermission(key)` with the `off` / `shadow` / `enforce` behaviour, memoising the resolved set on `req.permissions`. |
| `src/config/env.ts` | `PERMISSIONS_MODE`, defaulting to `off`. |

## Step 5 — Permission APIs

| File | Change |
|---|---|
| `src/features/permissions/permissions.constants.ts` | The generated permission-key -> routes map, per face, with `routeMapFor`. |
| `src/features/permissions/permissions.dto.ts` | `buildHierarchy` (rows -> nested forest) and `toEffectivePermissions` (provenance rows -> one entry per key). Pure. |
| `src/features/permissions/permissions.service.ts` | Catalogue, `/me`, stored access, the validated replace, the audit view, role names. `resolveSelection` is exported for the invite path. |
| `src/features/permissions/permissions.controller.ts` | New: narrows the membership's portal to an `OrgFace`, validates `:membershipId`. |
| `src/features/permissions/permissions.routes.ts` | New: `permissionsRoutes` (any member), `memberAccessRoutes` (owner), `roleNamesRoutes` (owner). |
| `src/features/permissions/permissions.docs.ts` | New: all six paths, registered once per `ORG_FACES` entry. |
| `src/features/permissions/index.ts` | New: the module's public surface. |
| `src/routes/customer/index.ts`, `src/routes/vendor/index.ts` | Mounted on both trees. `memberAccessRoutes` goes BEFORE `membersRoutes` on the shared `/members` prefix so a roster request doesn't run `loadMembership` twice. |
| `src/docs/openapi.ts` | `registerPermissionsDocs` wired in. |

Ten paths in `/docs.json` (five per face), typecheck and build pass. Untested against a
database: the tables still don't exist (see the 0090 block above), so nothing here has been
exercised beyond compilation and route/document enumeration.

Decisions this step forced:

- **`/roles` is its own router, not a path under `/permissions`.** A role name is a label, not
  a permission, and the plan filed the endpoint under members — but the query and its response
  schema live in the permissions module, so the router does too rather than reaching across
  features.
- **The hierarchy and `/me` are open to any member**, not owner-only. `/me` is what the
  client's `useCan` reads on every page, and the tree is what lets the UI name the missing
  permission instead of showing a bare 403.
- **`ROUTE_MAPS` is spelled out face by face** rather than derived from `ORG_FACES`, so the
  `Record<OrgFace, RouteMap>` annotation actually checks exhaustiveness instead of a cast
  asserting it.

## Step 4 — the remainder

| File | Change |
|---|---|
| `src/features/permissions/permissions.service.ts` | `resolveAcceptedAccess`: re-filters an invite's stored selection at accept, falling back to Standard Access; the Standard Access lookup extracted into `standardAccess`. |
| `src/features/invitations/invitations.service.ts` | `create` validates a non-empty selection through `resolveSelection` and stores it as sent; both accept paths pass the resolved access to the repository. Takes `permissions` as a dependency. |
| `src/features/invitations/invitations.repository.ts` | `insertReplacingPending` writes `group_ids` / `permission_ids`; `ensureMembership` writes `membership_groups` / `membership_permissions` in the accept transaction. |
| `src/features/invitations/invitations.controller.ts` | Composes the permissions service. |
| `src/features/members/members.{repository,service,controller,routes,docs}.ts` | `POST /members/:membershipId/owner`, owner-only, idempotent. |

Decisions this step forced:

- **The invite stores the selection as SENT, not expanded.** An empty selection stays empty on
  the row and becomes Standard Access at accept, so the row records what the owner chose.
- **Accept drops ids that no longer exist instead of failing.** The invitee can't fix the invite;
  refusing would strand them. If nothing survives they get Standard Access.
- **Access is written only when the accept CREATED the membership.** Someone already on that
  face keeps the access an owner gave them; a late invite must not reset it.
- **Make-owner clears stored groups and grants.** An owner isn't resolved, so the rows would lie
  dormant and revive on demotion as access nobody remembers granting. The flip side: a demoted
  owner (`PATCH` to any other role name) holds nothing until an owner grants access.

## Step 6 — Wire keys into routes

| File | Change |
|---|---|
| `src/middleware/authorize.ts` | `checkPermission(key, { legacyOwnerOnly })`; resolution and the shadow log factored into `resolveInto` / `logShadowDenial`. Owner bypass now runs before the mode check. |
| 37 `src/features/**/*.routes.ts` files | One `checkPermission` per org-scoped route, per `route-permission-map.md`. Every former `requireOwner` became `checkPermission(key, { legacyOwnerOnly: true })`, including vendor-profile's router-level gate. |
| `src/scripts/validate-route-permissions.ts` | New: `npm run validate:permissions`. |
| `src/features/inward/inward.routes.ts` | Stale `ROLES` comment. |

Decisions this step forced:

- **`legacyOwnerOnly`, not a straight swap.** `checkPermission` passes everything in `off` and
  logs-then-allows in `shadow`, so replacing `requireOwner` with a bare key would have opened
  every owner-only route to every member the moment this deployed. With the flag, those routes
  refuse non-owners in `off` and `shadow` (shadow still logs whether the grant would have
  sufficed) and hand over to the permission only in `enforce`.
- **Member, invitation, role and access management stay `requireOwner`**, as the plan says. Their
  keys (`member:*`, `member-invitation:*`) exist in the catalogue for the tree but gate nothing.
- **Neutral routes (`/fx/rates`, `/mpn/lookup`) carry no gate.** There is no org to resolve a
  membership against; their keys stay in Standard Access because they were open before.
- **Owner checks inside services were reviewed and kept.** The "author or owner may edit an
  offer" rules (assembly, boxbuild, fab, sourcing) and org-invite routing
  (`org-invites.service.ts`, `canFinalize`) are resource rules, not capability gates.
- **The validator lives in `src/scripts/`**, not `scripts/`, beside the other TS CLIs, so it
  typechecks with them. It checks: exactly one gate per org-scoped route; every key exists; every
  mapped key is used; and Standard Access equals exactly the keys of routes that were not
  owner-only. It passes (107 keys).

## Step 7 — Backfill

| File | Change |
|---|---|
| `src/scripts/backfill-permissions.ts` | New: `npm run db:backfill-permissions`. Grants Standard Access to every non-owner customer/vendor membership holding no groups and no inline grants. Idempotent; refuses to run if either face lacks the group. |
| `src/features/permissions/seed/permission-seed.json` | Already had `standard-access` per face (step 2); the validator now proves its contents. |
| `.env.example` | `PERMISSIONS_MODE`, with the rollout order. |

Pending invitations from before 0090 have empty `group_ids` / `permission_ids`, so they get
Standard Access on accept through `resolveAcceptedAccess` — no separate backfill needed.

## Step 8 — Enforce (docs + dead code)

- `requireRole` no longer exists anywhere in `src/`.
- `docs/apis.md`, `docs/db_schema.md`, `docs/product_architecture.md`,
  `docs/system_architecture.md`: the old module × action model marked superseded (report.md §5).
- `report.md` §4/§10 and `route-permission-map.md` carry status notes.
- `src/config/env.ts` and `authorize.ts` describe the modes as they now behave.
- Older feature plans (`docs/14`, `23`, `25`, `26`) still say `requireRole('owner')`; they are
  dated design records and were left as written.
- The mode stays `off`. Moving it is the operational list at the top.

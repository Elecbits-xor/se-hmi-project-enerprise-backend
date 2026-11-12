# Permissions: removed scripts

A full record of every script the permission system used to have. All five have been removed.
This page explains what each one did, step by step, so that whoever builds the replacement knows
exactly what the database used to rely on, and what guarantees a replacement should keep.

For how the permission system works today, see [permissions.md](permissions.md). For the
tables these scripts wrote, see [permissions-tables.md](permissions-tables.md).

**Contents**

1. [Summary](#1-summary)
2. [How to read the old code](#2-how-to-read-the-old-code)
3. [`db:seed-permissions`](#3-dbseed-permissions)
4. [`db:backfill-permissions`](#4-dbbackfill-permissions)
5. [`sync:permissions`](#5-syncpermissions)
6. [`validate:permissions`](#6-validatepermissions)
7. [`lib/route-scan.ts`](#7-libroute-scants)
8. [How they fitted together](#8-how-they-fitted-together)
9. [What no longer happens](#9-what-no-longer-happens)
10. [What a replacement needs to do](#10-what-a-replacement-needs-to-do)

---

## 1. Summary

| npm command | File | What it did | Wrote to | Added | Removed |
|---|---|---|---|---|---|
| `npm run db:seed-permissions` | `src/scripts/seed-permissions.ts` | Loaded `permission-seed.json` into the database | The five catalogue tables | `941662d` (2026-08-26) | After `1da9a08` (2026-11-03) |
| `npm run db:backfill-permissions` | `src/scripts/backfill-permissions.ts` | Gave Standard Access to members with no access | `membership_groups` | `0bfaa69` (2026-09-17) | After `1da9a08` (2026-11-03) |
| `npm run sync:permissions` | `src/scripts/sync-route-permissions.ts` | Found ungated routes, made keys for them, added the gates, updated the seed and constants, then ran the two scripts above | Source files, then the database through the two above | `8d45028` (2026-09-18) | npm entry `0c72a6c`, file `f523d11` (2026-10-30) |
| `npm run validate:permissions` | `src/scripts/validate-route-permissions.ts` | Checked routes, seed and `PERMISSIONS` against each other | Nothing (read-only) | `0bfaa69` (2026-09-17) | npm entry `0c72a6c`, file `f523d11` (2026-10-30) |
| (helper, no command) | `src/scripts/lib/route-scan.ts` | Scanned route source files; shared by sync and validate | Nothing | `8d45028` (2026-09-18) | `f523d11` (2026-10-30) |

`npm run db:bootstrap` (`src/scripts/bootstrap.ts`) also ran the seed and then the backfill, as
its `permissions` and `permissions-backfill` steps (added in `d64f909`, 2026-10-23). Both steps
have been taken out of it.

---

## 2. How to read the old code

The code is in git history. "Last version" is the newest commit that still has the file.

```bash
# db:seed-permissions and db:backfill-permissions (last version: 1da9a08)
git show 1da9a08:src/scripts/seed-permissions.ts
git show 1da9a08:src/scripts/backfill-permissions.ts

# sync, validate and the route scanner (last version: the commit before f523d11)
git show f523d11^:src/scripts/sync-route-permissions.ts
git show f523d11^:src/scripts/validate-route-permissions.ts
git show f523d11^:src/scripts/lib/route-scan.ts
```

To bring one back as it was: `git checkout <commit> -- <path>`, then re-add its line to
`package.json`. Sync and validate also depend on things that have since been removed (see
[5.9](#59-things-it-depended-on-that-no-longer-exist)), so they won't run unchanged.

---

## 3. `db:seed-permissions`

### 3.1 Purpose

Loaded the system permission catalogue from
`src/features/permissions/seed/permission-seed.json` into the database. The file was the source
of truth; this script made the database match it. It was meant to run on **every deploy**.

### 3.2 Command and inputs

```bash
npm run db:seed-permissions        # tsx src/scripts/seed-permissions.ts
```

- No flags.
- Input: `permissionSeed`, imported from `seed/permission-seed.ts`. Importing it runs the
  validator there (shape, duplicate ids, dangling ids, cross-face links, cycles, permissions in
  no group), so a broken file failed before any database work started.
- Database: `env.databaseUrl` and `env.ssl`, through a raw `pg` pool (max 2 connections,
  10-second connect timeout). Raw `pg` on purpose, like the other scripts: a data load shouldn't
  depend on the ORM.

### 3.3 What it did, in order

Everything ran in **one transaction** (`BEGIN` … `COMMIT`, `ROLLBACK` on any error). The seed was
turned into parallel arrays per column, and each statement used `unnest(...)` over them.

**Inserts and updates first:**

1. **`permissions`:** insert every row; on an existing id, update `key`, `resource`, `action`,
   `portal_type` and `description`.
   ```sql
   INSERT INTO permissions (id, key, resource, action, portal_type, description)
   SELECT * FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::portal_type[], $6::text[])
   ON CONFLICT (id) DO UPDATE SET key = EXCLUDED.key, resource = EXCLUDED.resource,
     action = EXCLUDED.action, portal_type = EXCLUDED.portal_type, description = EXCLUDED.description
   ```
2. **`permission_groups`:** insert every system group with `org_id` NULL; on an existing id,
   update `key`, `name`, `portal_type` and `description`.
3. **`permission_group_children`**, 4. **`permission_group_permissions`**,
   5. **`permission_dependencies`:** insert every link, `ON CONFLICT DO NOTHING`. Link rows have
   no columns besides their primary key, so there was nothing to update.

**Then deletes of what the file no longer lists:**

6. Tree links whose **parent is a system group** (`org_id IS NULL`) and that aren't in the file.
7. Group-permission links whose **group is a system group** and that aren't in the file.
8. Dependency links that aren't in the file (dependencies only exist between system
   permissions, so there was nothing org-owned to protect).
9. Permissions whose id isn't in the file: `DELETE FROM permissions WHERE id <> ALL($1)`.
10. System groups whose id isn't in the file:
    `DELETE FROM permission_groups WHERE org_id IS NULL AND id <> ALL($1)`.

Then `COMMIT`.

### 3.4 Rules it kept

- **All or nothing.** If permissions landed without their group links, the resolver would read
  that as "nobody has this access": a silent outage instead of a failed deploy.
- **Inserts before deletes.** If someone renamed a permission's id but kept its key, the insert
  hit the `(key, portal_type)` unique index and the whole run aborted. Deleting first would have
  removed the old row and, through the cascade, every member's grant of it.
- **Removing a row from the file revoked it.** Deleting a permission cascaded into
  `membership_permissions`; deleting a system group cascaded into `membership_groups`. That was
  intentional: a capability that no longer exists must stop being granted.
- **Org data was never touched.** Role templates (`org_id` set), their child groups and their
  permissions belong to the org; every delete was limited to system rows.
- **Safe to re-run.** A second run with the same file changed nothing.

### 3.5 Output

- Success: an `info` log `Permission catalogue seeded`, with `applied` (row counts from the file
  per table) and `removed` (rows deleted per table).
- Failure: a `fatal` log `Permission seed failed` and exit code 1.

---

## 4. `db:backfill-permissions`

### 4.1 Purpose

A one-time move for members who existed **before** permissions. Back then a `member` or `admin`
could use every route except the owner-only ones. The seeded `standard-access` group holds
exactly those keys, so giving it to them kept their access unchanged once permission checks were
switched on.

### 4.2 Command and inputs

```bash
npm run db:backfill-permissions    # tsx src/scripts/backfill-permissions.ts
```

- No flags. Had to run **after** `db:seed-permissions`, because it needs the group to exist.
- Used `ORG_FACES`, `OWNER_ROLE` and `STANDARD_ACCESS_GROUP_KEY` from
  `src/shared/constants/constants.ts`. Raw `pg`, like the seed.

### 4.3 What it did, in order

1. **Checked the group exists on both faces.** If either face had no system `standard-access`
   group, it stopped with: `No standard-access group for <face> — run npm run
   db:seed-permissions first`.
2. **In one transaction, inserted the grants:**
   ```sql
   INSERT INTO membership_groups (membership_id, group_id)
   SELECT m.id, g.id
   FROM memberships m
   JOIN permission_groups g
     ON g.key = 'standard-access' AND g.portal_type = m.portal_type AND g.org_id IS NULL
   WHERE m.portal_type = ANY('{customer,vendor}')
     AND lower(m.role) <> 'owner'
     AND NOT EXISTS (SELECT 1 FROM membership_groups mg WHERE mg.membership_id = m.id)
     AND NOT EXISTS (SELECT 1 FROM membership_permissions mp WHERE mp.membership_id = m.id)
   ON CONFLICT DO NOTHING
   ```
3. Logged how many members were granted.

### 4.4 Who it skipped, and why

| Skipped | Why |
|---|---|
| Owners | They bypass every check; a grant would sit unused until they were demoted, then come alive unnoticed |
| Platform memberships | That face doesn't use permissions |
| Anyone holding **any** group or inline permission | Their access was chosen by an owner or came with an invite; overwriting it with the default would widen or narrow it without anyone deciding to |

The role text (`member`, `admin`) was left as it was. On a new database there's nobody to
backfill, so it changed nothing.

### 4.5 Output

- Success: `info` log `Standard Access backfilled onto existing members`, with `granted` (rows
  inserted) and `group`.
- Failure: `fatal` log `Permission backfill failed`, exit code 1.

---

## 5. `sync:permissions`

### 5.1 Purpose

The one command to run after adding routes. It found every org-scoped route with no permission
gate, made up a permission key for it, put the gate in the route file, added the permission to
the seed, regenerated the `PERMISSIONS` constants in the backend and the frontend, checked the
result, and then updated the database.

It only ever **added**. Existing keys, groups and descriptions were never renamed or moved.

### 5.2 Command and flags

```text
npm run sync:permissions                          files, validation and the database
npm run sync:permissions -- --dry-run             print the plan, change nothing
npm run sync:permissions -- --no-db               files and validation, skip the database
npm run sync:permissions -- --frontend <path>     frontend repo (default ../xor-enterprise-frontend-demo)
```

### 5.3 Step 1: scan the routes

Used `scanRoutes()` from [`lib/route-scan.ts`](#7-libroute-scants) to list every route call in
every `features/**/*.routes.ts` file, with its gates and full mounted paths. For each route:

- **Skipped** if its router is in `UNGATED_ROUTERS`, the route is in `UNGATED_ROUTES`, or the file
  has a router-level `requireOwner`.
- Worked out which **faces** it is on: a full path starting `/api/v1/customer/orgs/:orgId` or
  `/api/v1/vendor/orgs/:orgId`.
- **No gate and no face** (not mounted under `/orgs/:orgId`): reported as "Skipped (not mounted
  under /orgs/:orgId, add to UNGATED_ROUTERS if intended)".
- **No gate, on a face:** added to the work list with a key (step 2).
- **One gate:** recorded for the route map (step 5).

### 5.4 Step 2: derive a key

The label `<file> <METHOD> <path>` was looked up in `KEY_OVERRIDES` first. If there was no
override, `deriveKey(feature, method, path)` built `resource:action`:

- **Resource:** the feature folder name, singular, plus the first static path segment, singular,
  joined with `-` (`iqc` + `/tasks` → `iqc-task`). If that segment already started with the
  feature's name, it was used alone. If the path started with an id (`/:id`), the resource was
  the feature itself.
- **Action:**
  - `GET` → `view`, always;
  - `DELETE` → `delete`;
  - otherwise the last static segment after the resource, if there was one (`/:id/approve` →
    `approve`);
  - otherwise `POST` → `create`, `PUT`/`PATCH` → `update`.
- **Action aliases** (`ACTION_ALIASES`): `toggle-active`, `activate`, `deactivate`, `enable`,
  `disable` → `update`; `generate` or `generate-…` → `create`.

`KEY_OVERRIDES` at the time it was removed:

| Route | Key |
|---|---|
| `iqc/iqc.routes.ts POST /tasks/generate-from-grn` | `iqc-task:create` |
| `facilities/storage.routes.ts GET /category-rules` | `storage-rule:view` |
| `facilities/storage.routes.ts PUT /category-rules` | `storage-rule:update` |
| `facilities/storage.routes.ts POST /category-rules/preview` | `storage-rule:update` |
| `payments/payment.vendor.routes.ts GET /project/:projectId` | `payment:view` |
| `payments/payment.vendor.routes.ts GET /receipts/:id` | `receipt:view` |

### 5.5 Step 3: add the permission to the seed

Worked on the parsed `permission-seed.json` in memory. For each new key, on each face the route is
on (skipped if the key already existed on that face):

1. **Permission row:** id `perm_<face>_<resource>_<action>` (dashes become underscores), with a
   generated description such as "Approve IQC tasks.". The words `iqc`, `aql`, `grn`, `bom`, `po`,
   `pi`, `rfq`, `pnp`, `oms`, `gst` were written in upper case (`ACRONYMS`); `update` was written
   as "edit".
2. **Group:** filed in the group that already holds other permissions of the same resource
   (ignoring Standard Access). If there was none, it created:
   - a **feature group** `<face>-<feature>` (unless the resource *is* the feature, like `grn` in
     `grn/`), named from `FEATURE_GROUP_COPY` or the folder name, and placed under the top-level
     group in `FEATURE_PARENT_GROUP` (`iqc` → `<face>-receiving`), or at the top level;
   - a **resource group** `<face>-<resource>` inside it, described like "View, create and edit
     IQC checklists.". New group ids were `grp_<key with underscores>`.
3. **Standard Access:** linked the permission to the face's `standard-access` group, because an
   ungated route was open to every member, so existing members keep exactly that access.
4. **Dependency:** for any new permission whose action isn't `view`, added a dependency on the
   same resource's `:view`, if that exists. You can't approve a task you can't open.
5. **Validation:** ran `parsePermissionSeed` on the result. Any problem threw before a single
   file was written.

### 5.6 Step 4: report, and stop if `--dry-run`

Printed:

- `Ungated org routes: N`, each as `<file> <METHOD> <path>  ->  <key>  [faces]`;
- the "Skipped (not mounted…)" list;
- `New permissions`, `New groups` and `Route map additions`, each with a `+` list.

With `--dry-run` it printed `Dry run: nothing written.` and exited 0. If there was nothing to do,
it printed `Already in sync.`

### 5.7 Step 5: write the files

1. **Seed:** wrote `permission-seed.json` back (two-space JSON), keeping the file's line endings.
2. **Route files:** inserted `checkPermission(PERMISSIONS.<RESOURCE>.<ACTION>)` straight after the
   path in each ungated route call, and added the `checkPermission` and `PERMISSIONS` imports if
   the file didn't have them.
3. **Backend `PERMISSIONS`:** regenerated the whole object in
   `src/shared/constants/permissions.ts` from the seed, grouped by resource
   (`IQC_TASK: { APPROVE: 'iqc-task:approve', … }`).
4. **Route map:** added each route to `ROUTES_BY_FACE` in
   `src/features/permissions/permissions.constants.ts`, an informational list of which routes
   each key gates.
5. **Frontend `PERMISSIONS`:** regenerated the flat `RESOURCE_ACTION: 'key'` list in
   `<frontend>/src/constants/Common/permissions/permissions.constants.ts`, one blank line between
   resources, with `// customer only` or `// vendor only` on keys that exist on one face. If the
   frontend wasn't found it printed a note and carried on.
6. Ran Prettier on every touched `.ts` file (backend and frontend) and listed the updated files.

### 5.8 Step 6: validate, then update the database

1. Ran `validate:permissions`. If it failed: `Validation failed after sync — review the changes
   above.`, exit 1.
2. Unless `--no-db`, ran in order:
   1. `npm run db:migrate`: the tables exist;
   2. `npm run db:seed-permissions`: the catalogue is in them, so members who hold Standard
      Access get the new keys immediately, through the group;
   3. `npm run db:backfill-permissions`: anyone with no access at all gets Standard Access.

   If a step failed: `<script> failed. The files are updated; fix the DB connection and re-run
   sync:permissions.`, exit 1. On success: `Permissions are in sync: routes, seed, constants,
   frontend and database.`
3. With `--no-db`: `Skipped the database (--no-db). Re-run without it to apply.`

Generated descriptions and group placement were a starting point, to be reviewed in the seed
diff.

### 5.9 Things it depended on that no longer exist

- `routeMapFor` / `ROUTES_BY_FACE` in `permissions.constants.ts` (the route map);
- the `legacyOwnerOnly` option on `checkPermission`;
- `db:seed-permissions` and `db:backfill-permissions`.

---

## 6. `validate:permissions`

### 6.1 Purpose

A read-only check that the routes use the catalogue the way the catalogue claims. The seed's own
coherence (cycles, dangling ids) is checked when it's imported; this checked the other half. It
exited 1 on any problem, so it could gate CI. `sync:permissions` ran it after every sync.

### 6.2 Command

```bash
npm run validate:permissions      # tsx src/scripts/validate-route-permissions.ts
```

No flags, no database access.

### 6.3 What it checked

**1. Every org-scoped route has exactly one gate.** For every route file not in
`UNGATED_ROUTERS`, and every route not in `UNGATED_ROUTES`:

| Situation | Error |
|---|---|
| Owner-only router (router-level `requireOwner`) that also names a key | `<route>: owner-only router also names a key` |
| Not exactly one `checkPermission` | `<route>: expected exactly one checkPermission, found N` |
| `PERMISSIONS.X.Y` isn't a defined constant | `<route>: PERMISSIONS.X.Y is not a defined key` |

**2. Standard Access holds exactly the "open" keys.** A key was **open** if a route named it
without `legacyOwnerOnly` and it isn't in `RESTRICTED_KEYS`, or if every route listed for it in
the route map is outside `/orgs/:orgId`. Per face:

| Situation | Error |
|---|---|
| The route map names a key that isn't in the seed | `<face>: route map names unknown key <key>` |
| The face has no `standard-access` group | `<face>: no standard-access group` |
| An open key is missing from Standard Access | `<face>: standard-access is missing open key <key>` |
| Standard Access grants a key that isn't open | `<face>: standard-access grants owner-only key <key>` |

`RESTRICTED_KEYS` were `stock:adjust` and `stock:reserve`: routes open to members, but whose
keys are only granted by choice, because an adjustment changes stock with no document behind it
and a reservation takes stock away from every other project.

**3. Keys agree everywhere.**

| Situation | Error |
|---|---|
| A route names a key not in the seed | `route names unknown key <key>` |
| `PERMISSIONS` has a key not in the seed | `PERMISSIONS names unknown key <key>` |
| The seed has a key not in `PERMISSIONS` | `PERMISSIONS is missing catalogue key <key>` |
| The route map lists a key no route names (except `member:*` and `member-invitation:*`, which are gated by `requireOwner`) | `<face>: <key> gates routes in the map but no route names it` |

### 6.4 Output

- Problems: `Route permission validation failed (N):` and one `- <error>` line each, exit 1.
- Clean: `Route permissions valid: N keys across the org-scoped routers.`

---

## 7. `lib/route-scan.ts`

### 7.1 Purpose

The source scanner both CLIs shared, so they could never disagree about a route. It read the
route **source code** rather than the running Express app, because a router doesn't expose its
middleware's arguments: the permission key is only visible where the route is written.

### 7.2 What it exported

| Export | Does |
|---|---|
| `srcDir`, `featuresDir`, `routesDir` | Paths to `src/`, `src/features/`, `src/routes/` |
| `UNGATED_ROUTERS` | Route files that must never carry `checkPermission` (list below) |
| `UNGATED_ROUTES` | Single routes in otherwise-gated files: `organizations/organizations.routes.ts POST /` (create an org) and `submissions/submissions.routes.ts POST /` (feedback, any member) |
| `ROUTE_CALL` | Regex for `router.get/post/put/patch/delete('path'` |
| `PERMISSION_CALL` | Regex for `checkPermission(PERMISSIONS.X.Y)` or `loadFaceMemberships(PERMISSIONS.X.Y)`, with an optional `{ legacyOwnerOnly: true }` |
| `listRouteFiles()` | Every `*.routes.ts` under `features/` |
| `featureRelative(file)` | A features-relative path with forward slashes (`iqc/iqc.routes.ts`) |
| `isUngatedRouter(relative)` | Whether a file matches `UNGATED_ROUTERS` |
| `callBody(source, start)` | The text of one call, up to its matching close paren |
| `resolveMountPrefixes()` | Every mount prefix of every router (below) |
| `scanRoutes()` | Every route with its file, method, path, offset, gates, full paths, and whether its router is owner-only |

`UNGATED_ROUTERS`: `auth/`, `me/`, `mfa/`, `fx/`, `mpn/`, every `*.platform.routes.ts`, the
neutral routes for `org-invites`, `uom`, `packaging`, `msl`, `document-kind` and
`catalogue-requests`, the payment webhook, and `permissions/` (the permission APIs gate
themselves: any member for the catalogue, `requireOwner` for access editing).

### 7.3 How it found full paths

`resolveMountPrefixes` read `src/routes/index.ts`, `src/routes/customer/index.ts`,
`src/routes/vendor/index.ts` and every feature route file. It collected every
`x.use('/path', router)` call as a parent → child link (local routers such as each portal's
`orgScoped` were told apart by file), then walked down from `apiV1` (`/api/v1`) joining the
paths. A router mounted in several places got several prefixes, which is how a route came out
with both a customer and a vendor full path.

---

## 8. How they fitted together

```text
                         permission-seed.json  ◄────────── sync:permissions (step 3: edits it)
                                 │                          │
             import + validate   │                          ├─ route files (adds checkPermission)
                                 ▼                          ├─ PERMISSIONS, backend + frontend
                         db:seed-permissions  ◄─────────────┤  (step 6)
                                 │                          │
             5 catalogue tables  ▼                          │
                         db:backfill-permissions ◄──────────┘  (step 6)
                                 │
                                 ▼
                         membership_groups (Standard Access)

     validate:permissions ── reads route files, seed, PERMISSIONS ── run by sync (step 6) and CI
     lib/route-scan.ts ───── used by sync and validate
     db:bootstrap ────────── ran db:seed-permissions, then db:backfill-permissions
```

The usual flow for a new route was: write it **ungated**, run `sync:permissions -- --no-db`,
review the seed diff, commit, and let the database steps run at merge (or run
`db:seed-permissions` on each environment).

---

## 9. What no longer happens

| Used to happen | Done by | Now |
|---|---|---|
| `permission-seed.json` loaded into each database | `db:seed-permissions` | Nothing. Seed-file changes don't reach any database |
| System rows removed from the file deleted from the database, revoking them | `db:seed-permissions` | Nothing |
| A new database got the catalogue | `db:bootstrap` → `db:seed-permissions` | A new database has empty catalogue tables, so every non-owner gets 403 on every gated route |
| Members with no access got Standard Access | `db:backfill-permissions` | Nothing |
| New routes got a key, gate, seed entry and constants automatically | `sync:permissions` | By hand ([permissions.md, 8.3](permissions.md#83-adding-a-gated-route)) |
| Routes, seed and `PERMISSIONS` checked against each other | `validate:permissions` | Nothing checks them |

---

## 10. What a replacement needs to do

At minimum, to get back what was lost:

1. **Load the catalogue** from `permission-seed.json` (already validated on import through
   `permissionSeed`), keeping the guarantees in [3.4](#34-rules-it-kept): one transaction,
   inserts before deletes, delete system rows that left the file, never touch role templates,
   safe to re-run.
2. **Run as part of setting up a new database**, so a fresh environment isn't locked out.
3. **Load before or with the deploy** that adds a gate. A gated key that isn't in the database
   refuses everyone except owners.

Optional, if wanted again:

4. A Standard Access default for members holding nothing (only matters for databases with
   members from before permissions).
5. A check that routes, the seed and `PERMISSIONS` agree, for CI.

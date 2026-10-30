# Permissions

How access control works in the XOR backend: the model, the tables, the APIs, how a request is
checked, and how to change the catalogue. This is the one reference for the permission system;
it describes the code as it is now.

Code: `src/features/permissions/`, `src/middleware/authorize.ts`, `src/db/schema/permissions.ts`.

---

## 1. The idea

The model is IAM-style. Access is made of four building blocks:

1. **Permissions.** The smallest unit, one per API capability, written `resource:action`
   (`po:create`, `iqc-task:approve`).
2. **Groups.** Named bundles of permissions. A group can include other groups, which forms a
   tree (`Receiving` → `Quality Control (IQC)` → `IQC Tasks` → `iqc-task:approve`).
3. **Dependencies.** A permission can need another to be usable (`iqc-task:approve` needs
   `iqc-task:view`). Holding one grants the other automatically.
4. **Inline permissions.** A single permission given straight to one member, for exceptions a
   whole group would over-serve (`bom:upload` without `bom:delete`).

Every org-scoped API route names the one permission it needs. On each request the caller's
**effective permissions** are resolved, and the route runs only if its permission is in that set.

```text
Route  →  required key  →  in the caller's effective set?  →  allow / 403

effective set =
    permissions of the member's groups, and of every group those include (any depth)
  ∪ the member's inline permissions
  ∪ everything those permissions depend on (any depth)
  filtered to the member's face (customer or vendor)
```

### Rules that shape everything

- **Roles are labels, not access.** `memberships.role` is free text (`admin`, `member`,
  `Procurement Lead`, ...). Access comes only from groups, inline permissions and dependencies.
  Two members with the same role name can have different access.
- **`owner` is the one exception.** An owner skips every permission check. There is exactly one
  owner per org face, and ownership moves only through the transfer action.
- **Permissions are per face.** Customer `po:view` and vendor `po:view` are different rows and
  gate different routes. A member only ever sees and holds their own face's catalogue.
- **Groups are held by reference.** Assigning a group stores a link, not a copy. Editing a group
  changes access for everyone who holds it (or a parent of it) on their next request.
- **Hierarchy and dependencies are different things.** The hierarchy is how access is organised
  and handed out. A dependency is a correctness rule on a permission and applies however the
  permission was granted.
- **Standard Access** is the default bundle. A member with nothing picked gets it. It contains
  the keys of every route that was open to all members before permissions existed, so existing
  members kept exactly the access they had.
- **The server is the only gate.** The frontend does not hide pages or buttons by permission; a
  refused request shows "Permission not granted" or a toast (section 10).

---

## 2. Tables

Schema: `src/db/schema/permissions.ts`. Seven tables in two kinds.

- **Catalogue** (what exists and how it is bundled): loaded from the seed file, except custom
  groups an org creates itself.
- **Grants** (who holds what): written by the access editor, invitations, templates and
  ownership transfer.

### 2.1 Catalogue tables

**`permissions`** — one row per capability per face.

| Column | Type | Notes |
|---|---|---|
| `id` | text PK | Fixed seed id, `perm_<face>_<resource>_<action>` |
| `key` | text | `resource:action`; what `checkPermission` checks |
| `resource`, `action` | text | The two halves, stored so the UI can group by resource |
| `portal_type` | enum | `customer` or `vendor` |
| `description` | text | Shown in the access editor |

Unique on `(key, portal_type)`.

**`permission_groups`** — named bundles.

| Column | Type | Notes |
|---|---|---|
| `id` | text PK | Seed id (`grp_...`) for system groups; generated `grp_<uuid>` for custom ones |
| `key` | text | Slug. Role templates get `custom-<slug>` |
| `name`, `description` | text | UI label and help text |
| `portal_type` | enum | Face |
| `org_id` | uuid, nullable | NULL = system group every org sees. Set = custom group (a role template) only that org sees |

Unique `NULLS NOT DISTINCT` on `(key, portal_type, org_id)`. Without `NULLS NOT DISTINCT`, two
system groups (both NULL org) could share a key and the seed upsert would have no single row to
target.

**`permission_group_children`** — the tree. `(parent_group_id, child_group_id)`, primary key on
the pair, CHECK that a group can't include itself, index on `child_group_id` for walking upward.

**`permission_group_permissions`** — the permissions a group holds **directly** (not through
children). `(group_id, permission_id)`, primary key on the pair.

**`permission_dependencies`** — `permission_id` is unusable without `depends_on_permission_id`.
Primary key on the pair, CHECK against self-dependency, index on `depends_on_permission_id`.

### 2.2 Grant tables

**`membership_groups`** — groups a member holds: `(membership_id, group_id)`. Normally only the
top-most fully ticked groups are stored.

**`membership_permissions`** — inline permissions: `(membership_id, permission_id)`. Usually
empty; see section 6.2 for when rows appear.

### 2.3 Columns on existing tables

- `memberships.role` — free text, 1 to 50 characters, trimmed. Built-in names (`owner`, `admin`,
  `member`) are stored lower-case. CHECK `memberships_role_chk`; unique index
  `memberships_one_owner_uq` allows one `owner` per `(org_id, portal_type)`.
- `invitations.role` (text), `invitations.group_ids` and `invitations.permission_ids`
  (`text[]`, default empty) — the access an invite grants on accept.

### 2.4 Relations

```text
organizations ─┐ (org_id, custom groups only)
               ▼
memberships ──► membership_groups ──► permission_groups ◄──┐
     │                                   │   ▲             │
     │                                   │   └── permission_group_children (parent → child)
     │                                   ▼
     └────────► membership_permissions ──► permissions ◄── permission_group_permissions
                                            ▲   │
                                            └───┘ permission_dependencies (needs → needed)
```

Every foreign key is `ON DELETE CASCADE`:

- deleting a member removes their grants;
- deleting a permission or group removes every grant and link to it;
- deleting an org removes its custom groups.

Deleting a row from the catalogue therefore **revokes** it everywhere.

### 2.5 Migrations

| Migration | What it did |
|---|---|
| `0094_add-permission-tables-and-dynamic-roles` | Created the seven tables, constraints, foreign keys and indexes. Changed `memberships.role` and `invitations.role` from the `role_type` enum to text and dropped the enum. Added `invitations.group_ids` / `permission_ids`. |
| `0095_single-owner-and-role-check` | Normalised existing role text. Where an org face had several owners, kept the oldest and made the rest `admin` with Standard Access. Added `memberships_role_chk` and `memberships_one_owner_uq`. |

No later migration changes these tables. Catalogue changes go through the seed (section 7), not
migrations.

---

## 3. How a request is checked

Middleware: `src/middleware/authorize.ts`. Org-scoped routes are mounted under
`/api/v1/{customer|vendor}/orgs/:orgId`.

1. **`authenticate`** — verifies the token.
2. **`loadMembership`** — loads the caller's membership in `:orgId` **on the face the route is
   mounted under**, from the database (never from the token). No row is a 403 (the same 403 for
   "no such org", "not a member" and "only on the other face", so nothing can be enumerated).
   Sets `req.membership`, including `isOwner`.
3. One gate per route:
   - **`checkPermission(PERMISSIONS.X.Y)`** — owners pass straight through with no query.
     Everyone else: `resolveKeys(membershipId, portalType)`; allowed if the key is in the
     result, otherwise a `warn` log (key, member, org, path) and 403
     `You do not have permission for this action`. Nothing is cached on the request, so two
     gates on one request each see current grants.
   - **`requireOwner`** — owner-only routers (members, invitations, access editing, role
     templates). Checks `isOwner`, no query.

Routes with no org in context carry no gate: auth, `/me`, MFA, FX, MPN lookup, platform routes,
webhooks, and the portal-neutral reference lists (units, packaging, MSL levels, catalogue
requests).

### 3.1 Resolution (`resolveKeys`)

`src/features/permissions/permissions.repository.ts`. Built entirely with the Drizzle query
builder. Drizzle has no recursive CTE, so the tree and the dependency graph are followed one level
at a time by `walk`, which keeps a visited set (that is also what stops a cycle from looping).

1. Load the member's groups (`membership_groups`) and inline grants (`membership_permissions`), in
   parallel.
2. Walk down the tree: `permission_group_children` where `parent_group_id` is in the current
   level, until no new groups appear.
3. Load the permissions those groups hold (`permission_group_permissions`), add the inline grants.
4. Walk the dependencies: `permission_dependencies` where `permission_id` is in the current level,
   until nothing new appears.
5. Return `permissions.key` for those ids, **filtered to the member's face**, so a stale grant
   pointing at the other face can't widen access.

Trade-offs of the level-by-level walk:

- A few round trips per gated request instead of one.
- The levels are separate statements, so an access edit committing in the middle of a resolve can
  be seen half-applied by that one request. The next request sees it whole.

The same walk, run backwards, powers `listMembershipsWithPermission` (who holds a key, used by
notifications) and `reachesGroup` (cycle check when editing a template).

---

## 4. APIs

All under `/api/v1/{customer|vendor}/orgs/:orgId`. Handlers are the same on both faces; the face
comes from the caller's membership. Request and response schemas are in
`permissions.schema.ts` and documented in Swagger by `permissions.docs.ts`.

### 4.1 Catalogue — any member

| Method | Path | Returns |
|---|---|---|
| `GET` | `/permissions/hierarchy` | `PermissionHierarchy`: the tree the access editor renders |
| `GET` | `/permissions/me` | `MyPermissions`: `{ isOwner, role, permissions: string[] }` |

**`GET /permissions/hierarchy`** loads, in two waves:

- the face's groups (system groups plus this org's custom ones), all its permissions, and its
  dependency edges;
- then the child edges and group-permission links for those groups.

`buildHierarchy` (`permissions.dto.ts`) turns the rows into a forest:

- groups first, then permissions, inside each group;
- a child shared by several parents appears under each of them;
- each permission node lists its `dependsOn` keys and its `routes` (from `routeMapFor`);
- `standard-access` is in `HIDDEN_GROUP_KEYS` and is not shown as a folder.

**`GET /permissions/me`** is what the frontend reads for "what can I do". An owner returns
`{ isOwner: true, role, permissions: [] }` without resolving; the client must read `isOwner`
first. Anyone else gets `resolveKeys`.

### 4.2 A member's access — owner only

| Method | Path | Body | Does |
|---|---|---|---|
| `GET` | `/members/:membershipId/access` | | The stored selection (what was ticked), not the resolved keys |
| `PUT` | `/members/:membershipId/access` | `{ groupIds, permissionIds }` | Replaces the whole selection |
| `POST` | `/members/:membershipId/access/from-group` | `{ groupId }` | Applies a role template |

All three first check that `:membershipId` is a uuid (400) and belongs to the caller's org and
face (404 otherwise, so another org's members are indistinguishable from missing ones). An owner
target is 409 `MEMBER_IS_OWNER`.

- **GET** returns `{ membershipId, role, isOwner, groupIds, permissionIds }`. A held Standard
  Access group is expanded into its permission ids, so the editor shows the real folders ticked.
- **PUT** validates every id: groups must be system groups or this org's custom ones on this
  face (400 `UNKNOWN_GROUP`), permissions must exist on this face (400 `UNKNOWN_PERMISSION`).
  Then, in one transaction, it deletes both grant tables for the member and inserts the new rows.
- **from-group** takes one of this org's role templates (404 for a system or foreign group). In
  one transaction it sets the member's role label to the template's name, guarded so it never
  renames an owner, and replaces their access with that single group. Inline permissions are
  cleared.

### 4.3 Role names — owner only

`GET /roles` returns `{ roles }`: the distinct role names members on this face already wear, plus
every role template's name, excluding `owner`. Used as suggestions in the invite dialog.

### 4.4 Role templates — owner only

A role template is a custom `permission_groups` row (`org_id` = this org). System groups never
appear here and read as 404.

| Method | Path | Body | Does |
|---|---|---|---|
| `GET` | `/permission-groups` | | This org's templates, each with its stored `groupIds` / `permissionIds` |
| `POST` | `/permission-groups` | `{ name, description?, groupIds, permissionIds }` | Creates a template assigned to nobody; 201 |
| `GET` | `/permission-groups/:groupId` | | One template |
| `PATCH` | `/permission-groups/:groupId` | `{ name?, description?, groupIds?, permissionIds? }` | Renames and/or replaces contents |
| `DELETE` | `/permission-groups/:groupId` | | Deletes an unused template; 204 |

- **Name rules:** a template's name is the role label members get, so it follows the role-name
  rules and cannot be `owner`. Names are unique per org and face, case-insensitively (409
  `ROLE_TEMPLATE_EXISTS`). The key is `custom-<slug of name>` (a random suffix if the name has
  nothing sluggable), so a template can never take a system group's key.
- **Contents:** stored as roots only, never expanded, so a template that includes a system group
  follows that group when a release changes it. An empty template stays empty.
- **PATCH:**
  - `groupIds` and `permissionIds` must be sent together; contents are replaced in full.
  - Adding a child that already contains this template is 400 `GROUP_CYCLE`.
  - A rename also renames the role label of members who hold the template **and** still wear its
    old name. A label someone changed by hand is left alone; an owner is never touched.
- **DELETE:** locks the row `FOR UPDATE`, counts holders, and refuses with 409
  `ROLE_TEMPLATE_IN_USE` (with the count) if anyone holds it. The lock stops a concurrent
  assignment from being cascaded away.

### 4.5 Related routes in other features

| Feature | Route | Effect on access |
|---|---|---|
| Invitations (owner) | `POST /invitations` `{ email, role, groupIds?, permissionIds? }` | The selection is validated now (unknown ids are 400). Nothing picked = Standard Access |
| Invitations (public) | `POST /invitations/:token/accept` | Creates the membership with the stored access. Ids deleted since the invite are dropped; if nothing survives, Standard Access |
| Members (owner) | `PATCH /members/:membershipId` `{ role }` | Changes the label only; access is unchanged. Can't change the owner's role (409 `LAST_OWNER`) |
| Members (owner) | `POST /members/:membershipId/owner` | Transfers ownership in one transaction: the old owner becomes `admin` with Standard Access; the new owner's grants are cleared (owners need none) |
| Members (owner) | `DELETE /members/:membershipId` | Removes the membership; its grants cascade away |

### 4.6 Error codes

| Code | Status | When |
|---|---|---|
| `MEMBER_IS_OWNER` | 409 | Editing an owner's access |
| `UNKNOWN_GROUP` / `UNKNOWN_PERMISSION` | 400 | An id that isn't assignable on this face |
| `ROLE_TEMPLATE_EXISTS` | 409 | Template name or key already taken |
| `GROUP_CYCLE` | 400 | A template would include itself |
| `ROLE_TEMPLATE_IN_USE` | 409 | Deleting a template someone holds |
| `STANDARD_ACCESS_MISSING` | 500 | Standard Access isn't seeded (a deploy problem, not a caller error) |

---

## 5. Code layout

`src/features/permissions/`:

| File | Holds |
|---|---|
| `permissions.routes.ts` | The four routers: `permissionsRoutes` (`/permissions`), `memberAccessRoutes` (`/members`, mounted before the members router), `roleNamesRoutes` (`/roles`), `permissionGroupsRoutes` (`/permission-groups`) |
| `permissions.controller.ts` | HTTP only: narrows the membership to an org face, checks path ids, calls the service |
| `permissions.service.ts` | Rules: hierarchy, my-permissions, member access, templates, Standard Access default, invite selection resolving |
| `permissions.repository.ts` | Every query, all through the Drizzle query builder |
| `permissions.dto.ts` | Pure mappers: `buildHierarchy`, `toPermissionGroup` |
| `permissions.schema.ts` | Zod request/response schemas, `roleNameSchema` (reused by members and invitations), docs path params |
| `permissions.docs.ts` | Swagger registration, per face |
| `permissions.types.ts` | Every type in the module |
| `permissions.constants.ts` | Every constant: `HIDDEN_GROUP_KEYS`, `TEMPLATE_KEY_PREFIX`, `GROUP_FIELDS`, key/slug patterns, `ROUTES_BY_FACE` + `routeMapFor` |
| `seed/permission-seed.json` | The system catalogue (source of truth) |
| `seed/permission-seed.ts` | Validates the seed on import (`parsePermissionSeed`) |

Elsewhere:

- `src/shared/constants/permissions.ts` — `PERMISSIONS.<RESOURCE>.<ACTION>`, the constants route
  files gate on, so a typo is a compile error.
- `src/middleware/authorize.ts` — `loadMembership`, `requireOwner`, `checkPermission`. It imports
  the repository directly, not the feature's `index.ts`, to keep Express routers out of the
  middleware's import graph.

### 5.1 Repository methods

| Method | Reads / writes | Used by |
|---|---|---|
| `resolveKeys` | walk over all seven tables | `checkPermission`, `GET /permissions/me` |
| `listMembershipsWithPermission` | reverse walk, then `memberships` ⨝ `users` | Notifications processor |
| `listPermissions`, `listGroups`, `listGroupChildren`, `listGroupPermissions`, `listDependencies` | catalogue tables | Hierarchy, template reads, Standard Access expansion |
| `findMembershipAccess` | both grant tables | `GET .../access` |
| `replaceMembershipAccess` | delete + insert both grant tables | `PUT .../access` |
| `filterAssignableGroupIds`, `filterExistingPermissionIds` | `permission_groups`, `permissions` | Every selection validation |
| `findStandardAccessGroupId` | `permission_groups` | Standard Access default and expansion |
| `listRoleNamesInUse` | `memberships` ∪ `permission_groups` | `GET /roles` |
| `countMembershipsWithGroup` | `membership_groups` | Available for delete explanations |
| `listCustomGroups`, `findCustomGroup`, `isCustomGroupNameTaken` | `permission_groups` | Template routes |
| `reachesGroup` | walk down `permission_group_children` | Template PATCH cycle check |
| `createCustomGroup`, `updateCustomGroup`, `deleteCustomGroup` | template row, its contents, role labels | Template routes |
| `assignGroupAsRole` | `memberships.role` + both grant tables | `POST .../access/from-group` |

---

## 6. Flows

### 6.1 Inviting a member

```text
Owner: POST /invitations { email, role, groupIds, permissionIds }
  → role validated (not owner); selection validated; empty selection → Standard Access
  → invitation stores role + group_ids + permission_ids
Invitee: POST /invitations/:token/accept
  → membership created with that role
  → membership_groups / membership_permissions rows from the invite
    (ids deleted since are dropped; nothing left → Standard Access)
```

### 6.2 Editing a member's access

The access editor sends the smallest selection that describes the ticks
(`checkedToSelection` in the frontend's `src/utils/permissionTree.ts`):

- a **fully ticked group** is sent as one id in `groupIds`;
- a permission ticked **only because something depends on it** is not sent (resolution adds it
  back);
- **anything else** is sent in `permissionIds`. This is the only way `membership_permissions` gets
  rows, so it is usually empty.

### 6.3 Role templates

Create a template once (`POST /permission-groups`), then apply it to members
(`POST /members/:id/access/from-group`). Members hold it by reference, so editing the template
changes all of them; renaming it renames their role label too.

### 6.4 Ownership transfer

`POST /members/:id/owner`: the target becomes `owner` (grants cleared), the old owner becomes
`admin` with Standard Access. There is never a moment with zero or two owners.

### 6.5 Notifications

Rules that notify "everyone who can do X" call `listMembershipsWithPermission(org, face, key)`:
every active member who holds the key through a group, an inline grant, or a dependency, plus the
owner.

---

## 7. The catalogue

### 7.1 Where it lives

`src/features/permissions/seed/permission-seed.json` is the source of truth for every system
permission, group, tree edge, group link and dependency. `parsePermissionSeed` validates it
whenever it is imported, which today means whenever `db:seed-permissions` runs:

- ids and keys are well formed, and `key` is exactly `resource:action`;
- no duplicate ids, and no duplicate `(key, face)`;
- no dangling ids, no self-inclusion or self-dependency;
- no cycles in the tree or the dependencies;
- nothing crosses faces;
- system groups have no org;
- every permission is in at least one group.

A broken seed stops the seed command before it writes anything.

Current size:

| Face | Permissions | Resources | Groups |
|---|---|---|---|
| customer | 165 | 67 | 76 |
| vendor | 118 | 47 | 55 |

Top-level groups follow the product areas (Component Sourcing, PCB Fabrication, PCB Assembly,
Box Build, RFQ, Purchase Orders, Finance, Inventory, Receiving & Inspection, Documents,
Organization, ...), plus Standard Access on each face. Role templates such as "Admin Head" or
"IQC Manager" are not in the seed; orgs create them.

Two code-side mirrors must be kept in step with the seed by hand:

- `PERMISSIONS` in `src/shared/constants/permissions.ts` (backend) and
  `src/constants/Common/permissions/permissions.constants.ts` (frontend);
- `ROUTES_BY_FACE` in `permissions.constants.ts` — informational, shown in the editor as "what
  this permission covers". The authoritative mapping is the `checkPermission` call in each route.

### 7.2 Loading it into the database

| Command | Does |
|---|---|
| `npm run db:seed-permissions` | Loads the seed into the five catalogue tables in one transaction. Upserts by id, then deletes system rows no longer in the file (cascading their grants away). Never touches custom groups or what owners chose for them. Safe to run on every deploy. |
| `npm run db:backfill-permissions` | Gives Standard Access to every non-owner member on an org face who holds no groups and no inline permissions. Refuses to run if Standard Access isn't seeded. Never overwrites a choice an owner made. |
| `npm run db:bootstrap` | Full setup for a new database: migrate, then the seeds (including the two above) in the right order. |

Run the seed **before or with** any deploy that gates a route on a new key. A route gated on a
key that isn't seeded yet returns 403 to everyone except owners.

### 7.3 Adding a gated route

There is no generator; do it by hand:

1. In `permission-seed.json`, for each face the route is on:
   - add a `permissions` row: id `perm_<face>_<resource>_<action>`, `key`, `resource`, `action`,
     `portalType`, `description`;
   - link it to its feature group in `permissionGroupPermissions`;
   - link it to that face's `standard-access` group if existing members should keep access
     (leave it out for owner-only style actions such as creating POs or sending RFQs);
   - for a non-view action, add a `permissionDependencies` row on the resource's `:view`.
2. Add the key to `PERMISSIONS` in the backend and the frontend constants.
3. Add the route to `ROUTES_BY_FACE` in `permissions.constants.ts`.
4. Add `checkPermission(PERMISSIONS.X.Y)` to the route, after `loadMembership`.
5. Run `npm run db:seed-permissions` on each environment before or with the deploy.

---

## 8. Frontend

`xor-enterprise-frontend-demo`:

| Piece | Where |
|---|---|
| API calls | `src/services/api/permissions.api.service.ts` (hierarchy, me, member access, from-group), `permissionGroups.api.service.ts` (templates) |
| Hooks | `src/hooks/Common/permissions/`: `useMyPermissions`, `usePermissionHierarchy`, `usePermissionGroups`, `usePermissionGroupMutations`, `usePermissionTreeState`, `useCan` |
| Access editor | `src/components/Common/Members/access/` (`MemberAccessDialog`, `PermissionTree`) |
| Role templates | `src/components/Common/Members/templates/` |
| Invite dialog | `src/components/Common/Invitations/InviteMemberDialog.component.tsx` |
| Tree logic | `src/utils/permissionTree.ts` (`checkedToSelection`, dependency locking) |
| Key constants | `src/constants/Common/permissions/permissions.constants.ts` |

The UI does **not** hide pages, menu items or buttons by permission: `useCan` and
`usePermissionGate` always allow, kept so hiding can be turned back on in one place. When the
server refuses, `axiosInstance` recognises the permission error: a refused page load shows
"Permission not granted" (`PermissionDeniedBoundary`), and a refused action shows a toast.

---

## 9. Known limits

- **Resolution costs several round trips** per gated request (section 3.1), and is not a single
  snapshot.
- **The seed, both `PERMISSIONS` files and `ROUTES_BY_FACE` are kept in step by hand.** Nothing
  checks them against each other or against the routes any more.
- **Owners can't be given a narrower set.** Owner means everything; to limit someone, they must
  not be the owner.

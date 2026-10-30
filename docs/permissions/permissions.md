# Permissions

The complete reference for access control in the XOR backend: what the system is, how it works,
every table and how they relate, every API, every file in the permissions module and what each
function does, the flows that change access, and how to change the catalogue. It describes the
code as it is now.

**Contents**

1. [High-level working](#1-high-level-working)
2. [Database](#2-database)
3. [How a request is authorised](#3-how-a-request-is-authorised)
4. [APIs](#4-apis)
5. [The permissions module, file by file](#5-the-permissions-module-file-by-file)
6. [Code outside the module](#6-code-outside-the-module)
7. [Flows](#7-flows)
8. [The catalogue: seed, loading, adding routes](#8-the-catalogue-seed-loading-adding-routes)
9. [Frontend](#9-frontend)
10. [Known limits](#10-known-limits)

---

## 1. High-level working

### 1.1 The idea

The design is IAM-style. Access is built from four pieces:

| Piece | What it is | Example |
|---|---|---|
| **Permission** | The smallest unit: one capability, written `resource:action`. Every gated API route needs exactly one. | `po:create`, `iqc-task:approve`, `bom:view` |
| **Group** | A named bundle of permissions. Groups can include other groups, forming a tree. | `Receiving & Inspection` → `Quality Control (IQC)` → `Tasks` → `iqc-task:approve` |
| **Dependency** | A permission that is useless without another. Holding the first grants the second automatically. | `iqc-task:approve` needs `iqc-task:view` |
| **Inline permission** | One permission given straight to one member, for exceptions a whole group would over-serve. | `bom:upload` without the BOM group's `bom:delete` |

A member's **effective permissions** are worked out on every gated request:

```text
effective set =
    permissions held by the member's groups, and by every group those include (any depth)
  ∪ the member's inline permissions
  ∪ everything those permissions depend on (any depth)
  — keeping only permissions on the member's face (customer or vendor)
```

The route runs only if its required key is in that set:

```text
request → authenticate → loadMembership → checkPermission(KEY) → handler
                                               │
                         owner? ── yes ────────┤ allow
                           │ no                │
                  resolve effective set        │
                  KEY in set? ── yes ──────────┘ allow
                           │ no
                          403
```

### 1.2 Rules that shape everything

- **Roles are labels, not access.** `memberships.role` is free text: `admin`, `member`,
  `Procurement Lead`, anything. Access comes only from groups, inline permissions and
  dependencies. Two members with the same role name can have different access.
- **`owner` is the one exception.** An owner skips every permission check. There is exactly one
  owner per org face, and ownership only moves through the transfer action.
- **Permissions are per face.** An org can have a customer face and a vendor face. Customer
  `po:view` and vendor `po:view` are different rows that gate different routes. A member only sees
  and holds their own face's catalogue.
- **Groups are held by reference.** Assigning a group stores a link, not a copy. Editing a group
  changes access for everyone who holds it, or holds a group that includes it, on their next
  request.
- **Hierarchy and dependencies are different things.** The hierarchy is how access is organised
  and handed out. A dependency is a correctness rule on a permission and applies however the
  permission was granted.
- **Standard Access is the default.** A member for whom nothing was picked gets the face's
  `standard-access` group. It holds the keys of every route that was open to all members before
  permissions existed, so existing members kept exactly the access they had.
- **System groups vs role templates.** System groups ship in the seed and every org sees them.
  Role templates are groups an org's owner creates; only that org sees them.
- **Only owners manage access.** Members, invitations, access editing and role templates are all
  owner-only.
- **The server is the only gate.** The frontend does not hide pages or buttons by permission; a
  refused request shows "Permission not granted" or a toast.

---

## 2. Database

Schema: `src/db/schema/permissions.ts` (the seven permission tables), `identity.ts`
(`memberships`), `invitations.ts` (`invitations`), `enums.ts` (`portal_type`).

### 2.1 The `portal_type` enum

`portal_type` = `'customer' | 'vendor' | 'platform'`. Permissions, groups and access exist only on
the two **org faces**, `customer` and `vendor` (`ORG_FACES`). Platform staff don't use
permissions.

### 2.2 The seven permission tables

Two kinds:

- **Catalogue tables** say which permissions exist and how they are bundled. System rows come from
  the seed file. Custom groups (role templates) are created through the API.
- **Grant tables** say which member holds what.

Ids of seeded rows are **fixed text** (`perm_customer_po_view`, `grp_customer_bom`), not uuids.
That lets the seed upsert by id, and lets route code refer to a permission without a lookup.

#### `permissions` (catalogue)

One row per capability per face.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | not null | | **PK.** Seed id `perm_<face>_<resource>_<action>` |
| `key` | text | not null | | `resource:action`, what route code checks |
| `resource` | text | not null | | First half of the key, stored so the UI can group by resource |
| `action` | text | not null | | Second half of the key |
| `portal_type` | `portal_type` | not null | | `customer` or `vendor` |
| `description` | text | null | | Shown in the access editor |

- **Unique** `permissions_key_portal_uq` on `(key, portal_type)`.
- Referenced by: `permission_group_permissions.permission_id`,
  `permission_dependencies.permission_id` and `.depends_on_permission_id`,
  `membership_permissions.permission_id`.

#### `permission_groups` (catalogue)

Named bundles: system groups and role templates.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | text | not null | `grp_<uuid>` (generated in app) | **PK.** Seed id for system groups (`grp_customer_bom`) |
| `key` | text | not null | | Slug. System groups use `<face>-<area>` (`customer-iqc-task`); role templates get `custom-<slug of name>` |
| `name` | text | not null | | UI label. For a template it is also the role label members get |
| `portal_type` | `portal_type` | not null | | Face |
| `org_id` | uuid | **null** | | **FK → `organizations.id`, on delete cascade.** NULL = system group every org sees; set = role template owned by that org |
| `description` | text | null | | Help text |

- **Unique** `permission_groups_key_portal_org_uq` on `(key, portal_type, org_id)`
  **NULLS NOT DISTINCT**. Without that, Postgres treats every NULL `org_id` as different, so two
  system groups could share a key and the seed's upsert would have no single row to target.
- Referenced by: `permission_group_children` (both columns), `permission_group_permissions.group_id`,
  `membership_groups.group_id`.

#### `permission_group_children` (catalogue)

The group tree: "the parent group includes the child group".

| Column | Type | Null | Notes |
|---|---|---|---|
| `parent_group_id` | text | not null | **FK → `permission_groups.id`, on delete cascade** |
| `child_group_id` | text | not null | **FK → `permission_groups.id`, on delete cascade** |

- **PK** `(parent_group_id, child_group_id)`.
- **CHECK** `pgc_no_self_include`: `parent_group_id <> child_group_id`. Longer loops (A → B → A)
  are rejected by the seed validator and the template API.
- **Index** `idx_pgc_child_group` on `child_group_id`, for walking upward (who includes this
  group?), which the primary key can't serve.

#### `permission_group_permissions` (catalogue)

The permissions a group holds **directly**. Permissions inherited through child groups are not
stored here.

| Column | Type | Null | Notes |
|---|---|---|---|
| `group_id` | text | not null | **FK → `permission_groups.id`, on delete cascade** |
| `permission_id` | text | not null | **FK → `permissions.id`, on delete cascade** |

- **PK** `(group_id, permission_id)`.

#### `permission_dependencies` (catalogue)

"`permission_id` is unusable without `depends_on_permission_id`".

| Column | Type | Null | Notes |
|---|---|---|---|
| `permission_id` | text | not null | **FK → `permissions.id`, on delete cascade.** The permission that needs something |
| `depends_on_permission_id` | text | not null | **FK → `permissions.id`, on delete cascade.** What it needs |

- **PK** `(permission_id, depends_on_permission_id)`.
- **CHECK** `pd_no_self_dependency`: the two columns differ.
- **Index** `idx_pd_depends_on` on `depends_on_permission_id`, for walking backwards (what needs
  this permission?).
- Both sides must be on the same face (checked by the seed validator).

#### `membership_groups` (grant)

Groups a member holds. Normally only the top-most fully ticked groups are stored.

| Column | Type | Null | Notes |
|---|---|---|---|
| `membership_id` | uuid | not null | **FK → `memberships.id`, on delete cascade** |
| `group_id` | text | not null | **FK → `permission_groups.id`, on delete cascade** |

- **PK** `(membership_id, group_id)`.

#### `membership_permissions` (grant)

Inline permissions on a member. Usually empty; see [7.3](#73-editing-a-members-access).

| Column | Type | Null | Notes |
|---|---|---|---|
| `membership_id` | uuid | not null | **FK → `memberships.id`, on delete cascade** |
| `permission_id` | text | not null | **FK → `permissions.id`, on delete cascade** |

- **PK** `(membership_id, permission_id)`.

### 2.3 Permission-related columns on other tables

#### `memberships`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | not null | random | **PK** |
| `user_id` | uuid | not null | | FK → `users.id`, cascade |
| `org_id` | uuid | not null | | FK → `organizations.id`, cascade |
| `portal_type` | `portal_type` | not null | | The face this membership is on |
| `role` | text | not null | `'member'` | The role **label** |

- **Unique** `memberships_user_org_portal_uq` on `(user_id, org_id, portal_type)`: one membership
  per person per org face.
- **CHECK** `memberships_role_chk`: role is 1 to 50 characters with no surrounding spaces, and the
  built-in names `owner`, `admin`, `member` must be stored lower-case (so `Owner` can't sit beside
  `owner`).
- **Unique index** `memberships_one_owner_uq` on `(org_id, portal_type)` where `role = 'owner'`:
  one owner per org face.

#### `invitations`

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `role` | text | not null | | Role label the invitee gets |
| `group_ids` | text[] | not null | `'{}'` | Groups the invitee gets on accept |
| `permission_ids` | text[] | not null | `'{}'` | Inline permissions the invitee gets on accept |
| `portal_type` | `portal_type` | not null | `'customer'` | Face of the membership created on accept |

The arrays have no foreign keys. Ids are validated when the invite is created and filtered again
when it is accepted.

### 2.4 How the tables relate

```text
                       organizations
                        │         │
              (org_id)  │         │ (org_id, NULL for system groups)
                        ▼         ▼
users ──► memberships          permission_groups ◄──────────────┐
              │   │               ▲     │    ▲                   │
              │   │               │     │    │ parent_group_id   │ child_group_id
              │   │               │     │    └── permission_group_children ──┘
              │   │      group_id │     │ group_id
              │   └──► membership_groups │
              │                         ▼
              │                permission_group_permissions
              │                         │ permission_id
              │                         ▼
              └──► membership_permissions ──► permissions ◄──┐
                       permission_id            ▲            │ depends_on_permission_id
                                                │ permission_id
                                                └── permission_dependencies
```

| Relationship | Cardinality | Through |
|---|---|---|
| Member ↔ groups | many-to-many | `membership_groups` |
| Member ↔ inline permissions | many-to-many | `membership_permissions` |
| Group ↔ child groups | many-to-many (a DAG; a child may have several parents) | `permission_group_children` |
| Group ↔ permissions | many-to-many | `permission_group_permissions` |
| Permission ↔ required permissions | many-to-many | `permission_dependencies` |
| Org → role templates | one-to-many | `permission_groups.org_id` |

**Every foreign key cascades on delete**, which is what makes deletion revoke access:

| Deleting | Also deletes |
|---|---|
| a membership | its `membership_groups` and `membership_permissions` rows |
| a permission | every group link, dependency and inline grant of it |
| a group | its tree edges, its permission links, and every member's hold on it |
| an org | its role templates, and through them everything above |

### 2.5 Example rows

```text
permissions
  perm_customer_iqc_task_view     iqc-task:view     customer
  perm_customer_iqc_task_approve  iqc-task:approve  customer

permission_groups
  grp_customer_receiving   customer-receiving   Receiving & Inspection   org_id NULL   (system)
  grp_customer_iqc         customer-iqc         Quality Control (IQC)    org_id NULL   (system)
  grp_customer_iqc_task    customer-iqc-task    Tasks                    org_id NULL   (system)
  grp_7f3c…                custom-iqc-manager   IQC Manager              org_id <org>  (role template)

permission_group_children
  grp_customer_receiving → grp_customer_iqc
  grp_customer_iqc       → grp_customer_iqc_task
  grp_7f3c…              → grp_customer_iqc        (the template includes the IQC section)

permission_group_permissions
  grp_customer_iqc_task  perm_customer_iqc_task_view
  grp_customer_iqc_task  perm_customer_iqc_task_approve

permission_dependencies
  perm_customer_iqc_task_approve → perm_customer_iqc_task_view

membership_groups
  <Ravi's membership>  grp_7f3c…                    (Ravi holds the "IQC Manager" template)
```

Ravi's effective set includes `iqc-task:view` and `iqc-task:approve`, through
template → Quality Control (IQC) → Tasks.

### 2.6 Migrations

| Migration | What it did |
|---|---|
| `0094_add-permission-tables-and-dynamic-roles` | Created the seven tables with their keys, checks, foreign keys and the two indexes. Changed `memberships.role` and `invitations.role` from the `role_type` enum to text (default `'member'`) and dropped the enum. Added `invitations.group_ids` / `permission_ids`. Added a 1–50 character check on role. |
| `0095_single-owner-and-role-check` | Cleaned existing role text (trimmed, lower-cased built-in names). Where an org face had several owners, kept the oldest and made the rest `admin` with Standard Access. Replaced the length check with `memberships_role_chk` and added `memberships_one_owner_uq`. |

No later migration changes these tables. Catalogue data changes go through the seed
([section 8](#8-the-catalogue-seed-loading-adding-routes)).

---

## 3. How a request is authorised

### 3.1 The middleware chain

Org-scoped routes are mounted under `/api/v1/{customer|vendor}/orgs/:orgId`. Gates live in
`src/middleware/authorize.ts`.

1. **`authenticate`** verifies the token and sets `req.auth`.
2. **`loadMembership`** loads the caller's membership in `:orgId` **on the face the route is
   mounted under**, from the database, never from the token. No row is a 403, with the same
   message whether the org doesn't exist, the caller isn't a member, or they're only on the other
   face, so nothing can be enumerated. Sets `req.membership` (membership id, org, face, role,
   `isOwner`, user name).
3. One gate per route:
   - **`checkPermission(PERMISSIONS.X.Y)`** for capability routes, or
   - **`requireOwner`** for owner-only routers.

Routes with no org in context have no gate: auth, `/me`, MFA, FX rates, MPN lookup, platform
routes, webhooks, and the portal-neutral reference lists (units, packaging, MSL levels,
catalogue requests).

### 3.2 `checkPermission(key)`

1. No `req.membership` → 403.
2. Owner → allowed, with no query.
3. Otherwise `resolveKeys(membershipId, portalType)` → the effective key list.
4. Key in the list → allowed.
5. Otherwise a `warn` log (required key, membership, org, face, role, method, path) and 403
   `You do not have permission for this action`.

Nothing is cached on the request. Each gate resolves again, so an access change applies to the
member's very next request.

### 3.3 `resolveKeys(membershipId, portalType)`: the effective set

`src/features/permissions/permissions.repository.ts`. Built entirely with the Drizzle query
builder. Drizzle can't write a recursive query, so the face's group-tree links and dependency
links are loaded in one query each (a few hundred rows) and followed **in memory** by
`reachable`. That keeps a resolve at three round trips however deep the tree goes.

1. **Round 1, four queries in parallel:**
   - `membership_groups` for this membership (the groups it holds);
   - `membership_permissions` for this membership (its inline permissions);
   - `loadGroupTree`: every `permission_group_children` link whose parent group is on this face;
   - `loadDependencies`: every `permission_dependencies` link whose permission is on this face.
2. **In memory, expand the groups.** `reachable(heldGroups, parent → child links)` follows the
   tree from the held groups down to every group below them. Each id is followed once, which also
   stops loops.
3. **Round 2, the groups' permissions.** One query on `permission_group_permissions` for all
   those groups (skipped if there are none).
4. **In memory, add dependencies.** Merge the group permissions with the inline ones, then
   `reachable(…, permission → depends-on links)` adds everything they need, at any depth. Empty
   at this point → return `[]`.
5. **Round 3, ids to keys, own face only.** One query on `permissions` where the id is in the set
   **and** `portal_type` is the member's face. A stale grant pointing at the other face is dropped
   here and can never widen access.

Example: Ravi holds Receiving and inline `bom:upload`. The tree is
Receiving & Inspection → Quality Control (IQC) → Tasks, and Tasks holds `iqc-task:approve`, which needs `iqc-task:view`;
`bom:upload` needs `bom:view`.

| Step | Where | Result |
|---|---|---|
| Round 1 | held groups ∥ inline grants ∥ tree links ∥ dependency links | [Receiving] ∥ [bom:upload] ∥ links ∥ links |
| In memory | expand the tree | Receiving, Quality Control (IQC), Tasks |
| Round 2 | group permissions | [iqc-task:approve] |
| In memory | add dependencies | + iqc-task:view, bom:view |
| Round 3 | ids → keys on `customer` | `iqc-task:approve`, `bom:upload`, `iqc-task:view`, `bom:view` |

Trade-offs:

- **Round trips:** three per call. Measured from a developer machine to RDS: about 85 ms per
  call, against 28 ms for the earlier single recursive SQL query (and 159 ms for the earlier
  level-by-level version). Much less from a server next to the database.
- **Not one snapshot:** each round sees the database at its own moment. If an owner edits the
  member's access mid-resolve, that one request can mix old and new access; the next request is
  correct.
- **Loads every org's template links on the face.** Only links reachable from the member's
  groups are followed, so other orgs' templates never affect the result, but the tree query grows
  with the number of templates across all orgs.

### 3.4 Other gates in `authorize.ts`

| Function | Does |
|---|---|
| `requireOwner` | Allows only the org face's owner. No query; reads `req.membership.isOwner`. Used for members, invitations, access editing and role templates. Kept separate from `checkPermission` because the owner is who hands permissions out, so gating that on a grantable permission would be circular. |
| `loadOrgMembership` | For portal-neutral routes under `/api/v1/orgs/:orgId`: membership through either face, no permission check. `checkPermission` must not follow it, because there is no single face whose grants to read. |
| `loadFaceMemberships(key)` | For the admin console (`/api/v1/admin/orgs/:orgId`), which reads both faces as one. Loads the caller's membership on each face and keeps the faces where they are owner or `resolveKeys` contains `key`. 403 if no face qualifies. Used by `documents.admin.routes.ts` with `PERMISSIONS.DOCUMENT.VIEW`. |
| `actForCustomer` | Lets the admin console create projects for a linked customer. It switches `req.membership.orgId` to the customer but keeps the caller's membership id, so permission gates still judge the caller on their own grants. |
| `loadPlatformMembership` | Platform staff routes. Not permission-resolved. |

---

## 4. APIs

All permission APIs live under `/api/v1/{customer|vendor}/orgs/:orgId`. The handlers are the
same on both faces, and the face comes from the caller's membership. Request bodies are
validated with Zod (`validateBody`); a bad body is a 400. All endpoints are documented in
Swagger at `/docs`.

### 4.1 Catalogue — any member of the org face

#### `GET /permissions/hierarchy`

The tree the access editor renders: this face's system groups plus this org's role templates, as
a forest of top-level groups.

```json
{
  "portalType": "customer",
  "groups": [
    {
      "id": "grp_customer_receiving",
      "key": "customer-receiving",
      "name": "Receiving & Inspection",
      "type": "group",
      "description": "…",
      "scope": "system",
      "orgId": null,
      "children": [
        {
          "id": "grp_customer_iqc",
          "type": "group",
          "scope": "system",
          "children": [
            {
              "id": "perm_customer_iqc_task_approve",
              "key": "iqc-task:approve",
              "name": "Approve",
              "type": "permission",
              "resource": "iqc-task",
              "action": "approve",
              "description": "Approve IQC tasks.",
              "routes": ["POST /api/v1/customer/orgs/:orgId/iqc/tasks/:id/approve"],
              "dependsOn": ["iqc-task:view"]
            }
          ]
        }
      ]
    }
  ]
}
```

- `children` mixes groups and permissions; groups come first.
- `scope` is `system` (seeded) or `custom` (a role template, `orgId` set).
- `routes` is informational, from `ROUTES_BY_FACE`.
- `dependsOn` lists keys; the editor shows them ticked and locked.
- A child with several parents appears under each one.
- Only a system parent removes a group from the top level; role templates always appear at the
  top level too.
- `standard-access` is still in the payload but is not rendered as a folder
  (`HIDDEN_GROUP_KEYS`).

#### `GET /permissions/me`

What the caller can do.

```json
{ "isOwner": false, "role": "Procurement Lead", "permissions": ["po:view", "po:create", "…"] }
```

An owner gets `{ "isOwner": true, "role": "owner", "permissions": [] }` without resolving. Read
`isOwner` first; an empty list alone means nothing.

### 4.2 A member's access — owner only

Mounted on `/members`, before the members router (they share the prefix).

| Method | Path | Body | Response |
|---|---|---|---|
| `GET` | `/members/:membershipId/access` | | `MemberAccess` |
| `PUT` | `/members/:membershipId/access` | `{ "groupIds": [], "permissionIds": [] }` | `MemberAccess` |
| `POST` | `/members/:membershipId/access/from-group` | `{ "groupId": "grp_…" }` | `MemberAccess` |

`MemberAccess`:

```json
{
  "membershipId": "uuid",
  "role": "Buyer",
  "isOwner": false,
  "groupIds": ["grp_customer_po"],
  "permissionIds": ["perm_customer_bom_upload"]
}
```

Common to all three:

- `:membershipId` must be a uuid (400 `Invalid membership id`).
- The member must belong to the caller's org and face, or it's 404 `Member not found`. 404, not
  403, so another org's members are indistinguishable from missing ones.

**GET** returns the **stored** selection (what was ticked), not the resolved keys. If the member
holds Standard Access, that group is replaced in the response by the permission ids it holds, so
the editor shows the real folders ticked.

**PUT** replaces the selection in full (an empty body removes all access):

1. Owner target → 409 `MEMBER_IS_OWNER`.
2. Standard Access in the body is expanded to its permissions, the same way as GET.
3. Every id is checked:
   - groups must be system groups or this org's templates on this face, else 400 `UNKNOWN_GROUP`;
   - permissions must exist on this face, else 400 `UNKNOWN_PERMISSION`.
4. One transaction: delete the member's rows in both grant tables, insert the new ones.
5. The response echoes the validated ids.

**POST `/access/from-group`** applies a role template:

1. Owner target → 409 `MEMBER_IS_OWNER`.
2. The group must be one of **this org's** templates on this face; a system group or another
   org's group is 404 `Role template not found`.
3. One transaction:
   - set the member's role label to the template's name, guarded so an owner is never renamed
     (if the guard trips because ownership just moved, nothing is written and it's 409);
   - delete both grant tables for the member;
   - insert one `membership_groups` row for the template.
4. Response: `{ membershipId, role: <template name>, isOwner: false, groupIds: [template id], permissionIds: [] }`.

Using `PUT .../access` with the same group id grants the same access but leaves the label alone.

### 4.3 Role names — owner only

#### `GET /roles`

```json
{ "roles": ["Buyer", "IQC Manager", "admin", "member"] }
```

The role names members on this face already wear, plus every role template's name, de-duplicated
and sorted, never including `owner`. The invite dialog uses it for suggestions.

### 4.4 Role templates — owner only

A role template is a `permission_groups` row with `org_id` = this org. System groups are never
returned here and read as 404.

| Method | Path | Body | Response |
|---|---|---|---|
| `GET` | `/permission-groups` | | `{ "groups": [PermissionGroup] }` |
| `POST` | `/permission-groups` | `{ name, description?, groupIds, permissionIds }` | 201 `PermissionGroup` |
| `GET` | `/permission-groups/:groupId` | | `PermissionGroup` |
| `PATCH` | `/permission-groups/:groupId` | `{ name?, description?, groupIds?, permissionIds? }` | `PermissionGroup` |
| `DELETE` | `/permission-groups/:groupId` | | 204 |

`PermissionGroup`:

```json
{
  "id": "grp_7f3c…",
  "key": "custom-iqc-manager",
  "name": "IQC Manager",
  "description": "",
  "groupIds": ["grp_customer_iqc"],
  "permissionIds": []
}
```

`groupIds` / `permissionIds` are the template's **direct** contents (roots only, never expanded),
so a template that includes a system group follows it when a release changes that group.

**POST**

1. The name follows the role-name rules (1–50 characters, normalised, not `owner`), because it
   becomes members' role label.
2. Name already used by another template on this face, ignoring case → 409
   `ROLE_TEMPLATE_EXISTS`.
3. The selection is validated like a member's; an empty selection stays empty (Standard Access is
   a default for people, not templates).
4. One transaction: insert the group with key `custom-<slug>`, then its child-group and permission
   links. A key clash from the unique index is also 409 `ROLE_TEMPLATE_EXISTS`. A name with
   nothing sluggable gets a random 8-character suffix instead.

**PATCH**

1. Not found → 404.
2. New name taken by another template → 409.
3. `groupIds` and `permissionIds` must be sent together (400 otherwise); contents are replaced in
   full.
4. New contents may not include the template itself or any group that already contains it → 400
   `GROUP_CYCLE`.
5. One transaction:
   - update name/key/description;
   - if renamed, also rename the role label of members who hold the template **and** still wear
     its old name (a label changed by hand, and owners, are left alone);
   - if contents were sent, delete the old links and write the new ones.

**DELETE**

One transaction: lock the template row `FOR UPDATE`, count holders, refuse with 409
`ROLE_TEMPLATE_IN_USE` (`details.memberCount`) if anyone holds it, otherwise delete it. The lock
serialises with a concurrent assignment, which would otherwise be cascaded away silently.

### 4.5 Routes in other features that change access

| Route | Gate | Effect |
|---|---|---|
| `POST /orgs/:orgId/invitations` `{ email, role, groupIds?, permissionIds? }` | owner | Role validated (not `owner`). Selection validated now (unknown ids → 400). Nothing picked → Standard Access. Stored on the invitation. |
| `GET /orgs/:orgId/invitations`, `POST /orgs/:orgId/invitations/:id/revoke` | owner | List / revoke pending invites |
| `POST /{portal}/invitations/:token/accept` | signed-in invitee | Creates the membership with the invite's role and access. Ids that no longer exist are dropped; if nothing survives, Standard Access. |
| `PATCH /orgs/:orgId/members/:membershipId` `{ role }` | owner | Changes the role **label** only; access unchanged. The owner's role can't be changed (409 `LAST_OWNER`). |
| `POST /orgs/:orgId/members/:membershipId/owner` | owner | Transfers ownership in one transaction: the old owner becomes `admin` with Standard Access; the new owner becomes `owner` and their grants are cleared. |
| `DELETE /orgs/:orgId/members/:membershipId` | owner | Removes the membership; its grants cascade away. |

### 4.6 Errors

| Code | Status | When |
|---|---|---|
| (none) | 403 `You do not have permission for this action` | `checkPermission` refused |
| (none) | 403 `Not a member of this organization` | No membership in the org on this face |
| `MEMBER_IS_OWNER` | 409 | Editing an owner's access |
| `UNKNOWN_GROUP` | 400 | A group id that isn't assignable on this face |
| `UNKNOWN_PERMISSION` | 400 | A permission id that doesn't exist on this face |
| `ROLE_TEMPLATE_EXISTS` | 409 | Template name or key already taken |
| `GROUP_CYCLE` | 400 | A template would contain itself |
| `ROLE_TEMPLATE_IN_USE` | 409 | Deleting a template someone holds |
| `STANDARD_ACCESS_MISSING` | 500 | The Standard Access group isn't seeded (a deploy problem) |

---

## 5. The permissions module, file by file

`src/features/permissions/`. Layers: routes → controller → service → repository → database, with
pure mappers in the DTO file.

### 5.1 `index.ts` — public surface

Exports the four routers (`permissionsRoutes`, `memberAccessRoutes`, `roleNamesRoutes`,
`permissionGroupsRoutes`), `registerPermissionsDocs`, and the response types. `authorize.ts`
imports the repository directly instead, so the middleware doesn't pull Express routers into its
import graph.

### 5.2 `permissions.routes.ts` — routers

| Router | Mounted at | Auth | Routes |
|---|---|---|---|
| `permissionsRoutes` | `/permissions` | `authenticate`, `loadMembership` on the router | `GET /hierarchy`, `GET /me` |
| `memberAccessRoutes` | `/members` (before `membersRoutes`) | per route: `authenticate`, `loadMembership`, `requireOwner` | `GET`/`PUT /:membershipId/access`, `POST /:membershipId/access/from-group` |
| `roleNamesRoutes` | `/roles` | per route, owner | `GET /` |
| `permissionGroupsRoutes` | `/permission-groups` | `authenticate`, `loadMembership`, `requireOwner` on the router | `GET /`, `POST /`, `GET`/`PATCH`/`DELETE /:groupId` |

`memberAccessRoutes` attaches auth per route because it shares `/members` with the roster router;
a router-level `use` would run `loadMembership` twice on every roster request. Bodies are
validated with `accessSelectionSchema`, `assignFromGroupSchema`, `createPermissionGroupSchema`,
`updatePermissionGroupSchema`.

### 5.3 `permissions.controller.ts` — HTTP only

| Function | Does |
|---|---|
| `service(req)` | Composition root: builds the service from the permissions and members repositories over `req.db` |
| `orgMembership(req)` | Returns `req.membership` narrowed to an org face (`OrgMembership`). 403 if missing; 500 if it's a platform membership (the router was mounted wrongly) |
| `membershipIdOf(req)` | `:membershipId`, checked to be a uuid (400 otherwise, instead of a Postgres cast error) |
| `groupIdOf(req)` | `:groupId`, checked to be present (group ids are text, not uuids) |
| `permissionsController.hierarchy` / `me` / `memberAccess` / `replaceMemberAccess` / `assignFromGroup` / `roleNames` / `listGroups` / `getGroup` / `createGroup` (201) / `updateGroup` / `deleteGroup` (204) | One per route: read params and validated body, call the service, send JSON |

### 5.4 `permissions.service.ts` — business rules

Built by `createPermissionsService({ repo, members })`.

| Function | Does |
|---|---|
| `templateKeyOf(name)` (module level) | Name → key: `TEMPLATE_KEY_PREFIX` + lower-kebab slug, or a random 8-character suffix if nothing sluggable |
| `getHierarchy(orgId, face)` | Five repository loads in two waves (groups, permissions, dependencies; then child edges and group permissions), then `buildHierarchy` |
| `getMyPermissions(membership)` | Owner → `{ isOwner: true, permissions: [] }`; otherwise `resolveKeys` |
| `requireMember(orgId, face, membershipId)` | The member in the caller's org and face, or 404 |
| `explodeHiddenGroups(selection, face)` | Replaces a held Standard Access group with the permission ids it holds |
| `getMemberAccess` | `requireMember` → stored access → `explodeHiddenGroups` → `MemberAccess` |
| `replaceMemberAccess` | `requireMember` → owner check → `explodeHiddenGroups` → `validateSelection` → `replaceMembershipAccess` |
| `assignFromGroup` | `requireMember` → owner check → `requireCustomGroup` → `assignGroupAsRole` (409 if it lost an ownership race) |
| `memberIsOwner()` | Builds the 409 `MEMBER_IS_OWNER` error |
| `validateSelection(selection, orgId, face)` | Filters group ids to assignable ones and permission ids to existing ones; any shortfall → 400 `UNKNOWN_GROUP` / `UNKNOWN_PERMISSION`. Returns de-duplicated ids |
| `requireCustomGroup` | One of this org's templates, or 404 |
| `withSelections(groups)` | Loads child edges and group permissions for a batch of templates and maps them with `toPermissionGroup` |
| `assertNameFree` / `templateNameTaken()` | 409 `ROLE_TEMPLATE_EXISTS` when another template on this face has the name (case-insensitive) |
| `listPermissionGroups`, `getPermissionGroup` | Template reads |
| `createPermissionGroup` | Name check → `validateSelection` → `createCustomGroup` → re-read |
| `updatePermissionGroup` | `requireCustomGroup` → name check if renamed → if contents sent: `validateSelection` and `reachesGroup` (400 `GROUP_CYCLE`) → `updateCustomGroup` → re-read |
| `deletePermissionGroup` | `deleteCustomGroup`; maps `not_found` → 404, `in_use` → 409 with the count |
| `resolveSelection` | For invitation **create**: validate (400 on unknown ids); empty → Standard Access |
| `resolveAcceptedAccess` | For invitation **accept**: drop ids that no longer exist instead of failing; empty → Standard Access |
| `standardAccess(face)` | `{ groupIds: [Standard Access id], permissionIds: [] }`, or 500 `STANDARD_ACCESS_MISSING` |
| `listRoleNames` | `listRoleNamesInUse(orgId, face, 'owner')` → `{ roles }` |

### 5.5 `permissions.repository.ts` — every query

Built by `createPermissionsRepository(db)`. Every query uses the Drizzle query builder.

**Module-level helpers**

| Helper | Does |
|---|---|
| `exactPattern(value)` | Escapes `%`, `_` and `\` so an `ILIKE` pattern matches the value exactly, ignoring case |
| `inBatches(ids, query)` | Runs `query` over `ids` in chunks of `QUERY_BATCH_SIZE`, the chunks in parallel, and joins the results, so an `IN` list stays bounded however many members an org has |
| `toEdgeMap(edges)` | Turns `[from, to]` pairs into a lookup from each id to its next ids |
| `reachable(start, edges)` | Every id reachable from `start` through the lookup, `start` included, in memory. Each id is followed once, so loops end |
| `loadGroupTree(db, face)` | One query: every `permission_group_children` link whose parent group is on the face |
| `loadDependencies(db, face)` | One query: every `permission_dependencies` link whose permission is on the face |
| `writeGroupContents(tx, groupId, childGroupIds, permissionIds)` | Inserts a template's child-group edges and direct permissions |

**Methods**

| Method | Tables | Does | Used by |
|---|---|---|---|
| `resolveKeys(membershipId, face)` | all seven | The effective key set ([3.3](#33-resolvekeysmembershipid-portaltype-the-effective-set)) | `checkPermission`, `loadFaceMemberships`, `GET /permissions/me` |
| `listMembershipsWithPermission(orgId, face, key)` | all seven + `users` | Who holds a key, member-first, in three rounds: (1) in parallel, the key's permission id, the org face's memberships, the tree links and the dependency links; in memory, the key plus every permission that depends on it; (2) in parallel and batched over the members, their users (active only, with name and email), their inline grants of those permissions, and their groups; in memory, each member's groups expanded down the tree; (3) batched, which of those groups hold one of those permissions. Returns the active members who hold such a group or inline grant, or are the owner of the org face who hold such a group, hold an implying permission inline, or are the owner | Notifications processor |
| `listPermissions(face)` | `permissions` | Every permission on the face, by key | Hierarchy |
| `listGroups(orgId, face)` | `permission_groups` | System groups plus this org's templates on the face, by name | Hierarchy |
| `listGroupChildren(groupIds)` | `permission_group_children` | Edges whose parent is in the set | Hierarchy, templates |
| `listGroupPermissions(groupIds)` | `permission_group_permissions` | Direct permissions of the groups | Hierarchy, templates, Standard Access expansion |
| `listDependencies(face)` | `permission_dependencies` ⨝ `permissions` | Every dependency edge on the face | Hierarchy |
| `findMembershipAccess(membershipId)` | both grant tables | Stored group and permission ids | `GET .../access` |
| `replaceMembershipAccess(membershipId, groupIds, permissionIds)` | both grant tables | One transaction: delete both, insert new | `PUT .../access` |
| `filterAssignableGroupIds(ids, orgId, face)` | `permission_groups` | The ids that are system groups or this org's templates on the face | Every selection check |
| `filterExistingPermissionIds(ids, face)` | `permissions` | The ids that exist on the face | Every selection check |
| `findStandardAccessGroupId(key, face)` | `permission_groups` | The system group with that key on the face | Standard Access default and expansion |
| `listRoleNamesInUse(orgId, face, ownerRole)` | `memberships` ∪ `permission_groups` | `UNION` of worn role names and template names, excluding `owner` (case-insensitive), sorted | `GET /roles` |
| `countMembershipsWithGroup(groupId)` | `membership_groups` | Holder count | Available for delete explanations |
| `listCustomGroups(orgId, face)` | `permission_groups` | This org's templates, by name | `GET /permission-groups` |
| `findCustomGroup(orgId, face, groupId)` | `permission_groups` | One template, or undefined | Template get/update, from-group |
| `isCustomGroupNameTaken(orgId, face, name, exceptId?)` | `permission_groups` | Case-insensitive exact name match (`ILIKE` with `exactPattern`) | Template create/rename |
| `reachesGroup(fromIds, targetId, face)` | `permission_group_children` | Whether `targetId` is in or below `fromIds`: loads the face's tree links, follows them in memory | Template PATCH cycle check |
| `createCustomGroup(input)` | `permission_groups` + links | One transaction; `key_taken` on a unique clash | `POST /permission-groups` |
| `updateCustomGroup(groupId, input)` | group, `memberships.role`, links | One transaction: update fields; carry a rename to members wearing the old name; replace contents | `PATCH` |
| `deleteCustomGroup(orgId, face, groupId)` | `permission_groups`, `membership_groups` | One transaction: `SELECT … FOR UPDATE`, `count()`, delete; `not_found` / `in_use` | `DELETE` |
| `assignGroupAsRole(membershipId, groupId, role, ownerRole)` | `memberships`, both grant tables | One transaction: set role (not on an owner), clear grants, insert the template | `POST .../from-group` |

### 5.6 `permissions.dto.ts` — pure mappers

No database access.

| Function | Does |
|---|---|
| `buildHierarchy(input)` | Builds the forest from loaded rows. Maps dependency edges to keys; indexes child groups and permissions per group (skipping nesting under hidden groups); removes a group from the top level only when a **system** group includes it; recurses with a per-path `seen` set so a cycle can't recurse forever; puts groups before permissions |
| `toPermissionNode(row, dependsOn, routes)` | One permission leaf: name from the action, `routes` from the route map, `dependsOn` keys |
| `titleCase(slug)` | `accept-quote` → `Accept Quote` |
| `toPermissionGroup(group, children, permissions)` | A template with its direct `groupIds` / `permissionIds` |

### 5.7 `permissions.schema.ts` — Zod schemas

| Schema | Used for |
|---|---|
| `roleNameSchema` | A typed role name: normalised, 1–50 characters, not `owner`. Also used by the members and invitations features |
| `accessSelectionSchema` | `{ groupIds, permissionIds }` (both default `[]`). PUT body; extended by invitations |
| `permissionNodeSchema`, `groupNodeSchema`, `permissionHierarchySchema` | Hierarchy response (`groupNodeSchema` is recursive) |
| `myPermissionsSchema` | `GET /permissions/me` response |
| `memberAccessSchema` | Member access responses |
| `roleNamesSchema` | `GET /roles` response |
| `createPermissionGroupSchema`, `updatePermissionGroupSchema` | Template POST / PATCH bodies (PATCH requires both id arrays together) |
| `assignFromGroupSchema` | `{ groupId }` |
| `permissionGroupSchema`, `permissionGroupListSchema` | Template responses |
| `orgIdParamSchema`, `memberParamSchema`, `groupParamSchema` | Path parameters for the Swagger docs |

### 5.8 `permissions.docs.ts` — Swagger

`registerPermissionsDocs(registry)` registers every route above once per org face
(`ORG_FACES`), because the two catalogues differ.

### 5.9 `permissions.types.ts` — every type

| Group | Types |
|---|---|
| Requests/responses (inferred from the schemas) | `AccessSelectionInput`, `PermissionNode`, `PermissionHierarchy`, `MyPermissions`, `MemberAccess`, `RoleNames`, `CreatePermissionGroupInput`, `UpdatePermissionGroupInput`, `AssignFromGroupInput`, `PermissionGroup`, `PermissionGroupList` |
| Hand-written response | `GroupNode` (recursive, so it can't be inferred) |
| Access | `AccessSelection`, `OrgMembership` |
| Rows | `PermissionDetailRow`, `GroupRow`, `PermissionHolderRow`, `GroupChildEdge`, `GroupPermissionEdge`, `DependencyEdge` |
| Repository | `EdgeMap`, `CreateCustomGroupInput`, `CreateCustomGroupOutcome`, `UpdateCustomGroupInput`, `CustomGroupChanges`, `UpdateCustomGroupOutcome`, `DeleteCustomGroupOutcome` |
| Tree building | `RouteMap`, `HierarchyInput` |
| Seed | `PermissionSeed`, `SeedPermission`, `SeedPermissionGroup` |
| Factories | `PermissionsRepository`, `PermissionsService`, `PermissionsServiceDeps` |

### 5.10 `permissions.constants.ts` — every constant

| Constant | Value / purpose |
|---|---|
| `HIDDEN_GROUP_KEYS` | `{'standard-access'}`: in the hierarchy payload but not shown as a folder |
| `TEMPLATE_KEY_PREFIX` | `'custom-'`: so a template can never take a system group's key (which would also let it be hidden) |
| `TEMPLATE_KEY_FALLBACK_LENGTH` | `8`: random suffix length for names with nothing sluggable |
| `GROUP_FIELDS` | The `permission_groups` columns template reads select |
| `QUERY_BATCH_SIZE` | `500`: most ids in one `IN` list; member-wide queries are split into batches of this size |
| `PERMISSION_KEY_PATTERN` | `resource:action`, both lower-kebab |
| `SLUG_PATTERN` | lower-kebab slug |
| `ROUTES_BY_FACE` (private) | Permission key → the routes it gates, per face. Informational; the authority is the `checkPermission` call in each route |
| `routeMapFor(face)` | `ROUTES_BY_FACE` for one face as a `Map`, built once at load |

### 5.11 `seed/permission-seed.json` and `seed/permission-seed.ts` — the catalogue

`permission-seed.json` holds five arrays: `permissions`, `permissionGroups` (system only, `orgId`
null), `permissionGroupChildren`, `permissionGroupPermissions`, `permissionDependencies`.

`permission-seed.ts`:

| Item | Does |
|---|---|
| `seedSchema` (and `seedPermissionSchema`, `seedGroupSchema`, `seedPortalType`) | Shape checks: ids non-empty, keys match `PERMISSION_KEY_PATTERN` and equal `resource:action`, slugs match `SLUG_PATTERN`, faces are org faces, groups have no org, each array non-empty |
| `findCycle(edges)` | Finds a cycle in a directed graph, or null |
| `collectSeedProblems(seed)` | Duplicate ids or `(key, face)`; dangling ids; self-inclusion or self-dependency; anything crossing faces; cycles in the tree or dependencies; permissions in no group |
| `parsePermissionSeed(raw)` | Shape check + problems; throws listing every problem |
| `permissionSeed` | The parsed, validated catalogue. Imported by `db:seed-permissions` |

---

## 6. Code outside the module

| File | Role |
|---|---|
| `src/middleware/authorize.ts` | `loadMembership`, `requireOwner`, `checkPermission`, `loadFaceMemberships`, `loadOrgMembership`, `actForCustomer` ([3.4](#34-other-gates-in-authorizets)) |
| `src/shared/constants/permissions.ts` | `PERMISSIONS.<RESOURCE>.<ACTION>` = every key, which route files gate on so a typo is a compile error. Kept in step with the seed by hand |
| `src/shared/constants/constants.ts` | `ORG_FACES`, `OWNER_ROLE`, `ADMIN_ROLE`, `MEMBER_ROLE`, `DEFAULT_ROLE_NAME` (`member`), `FORMER_OWNER_ROLE` (`admin`), `ROLE_NAME_MIN_LENGTH`/`MAX_LENGTH` (1/50), `STANDARD_ACCESS_GROUP_KEY`, `isOwnerRole`, `normaliseRoleName` |
| `src/db/schema/permissions.ts` | The seven tables |
| `src/features/members/` | Roster, role label change, ownership transfer, removal ([4.5](#45-routes-in-other-features-that-change-access)). `members.repository.findMember` is the "member of this org face" lookup the access routes use |
| `src/features/invitations/` | Invites carry `groupIds` / `permissionIds`; uses `resolveSelection` on create and `resolveAcceptedAccess` on accept |
| `src/features/notifications/` | Rules that notify "everyone who can do X" call `listMembershipsWithPermission` |
| `src/scripts/seed-permissions.ts` | `npm run db:seed-permissions` ([8.2](#82-loading-it-into-the-database)) |
| `src/scripts/backfill-permissions.ts` | `npm run db:backfill-permissions` |
| `src/scripts/bootstrap.ts` | `npm run db:bootstrap`, runs migrate then the seeds in order |
| `src/routes/customer/index.ts`, `src/routes/vendor/index.ts` | Mount the four permission routers under each face's `orgs/:orgId` tree |

---

## 7. Flows

### 7.1 A gated request

```text
POST /api/v1/customer/orgs/O/iqc/tasks/T/approve
  authenticate                      → req.auth
  loadMembership                    → membership of the user in O on customer, or 403
  checkPermission(IQC_TASK.APPROVE) → owner? allow : resolveKeys(...) contains 'iqc-task:approve'? allow : 403
  controller                        → service → repository
```

### 7.2 Inviting a member

```text
Owner   POST /orgs/O/invitations { email, role: "Buyer", groupIds: [grp_customer_po] }
          → role validated; selection validated (resolveSelection); empty → Standard Access
          → invitations row: role, group_ids, permission_ids
Invitee POST /customer/invitations/:token/accept
          → membership created with role "Buyer"
          → membership_groups / membership_permissions from the invite
            (ids deleted since are dropped; nothing left → Standard Access)
```

### 7.3 Editing a member's access

```text
Owner opens Access for a member
  GET  /members/M/access              → stored ticks (Standard Access shown as its permissions)
  ticks/unticks in the tree
  PUT  /members/M/access { groupIds, permissionIds }
          → validated → both grant tables replaced in one transaction
Member's next request resolves the new access.
```

The editor sends the **smallest** selection (`checkedToSelection` in the frontend):

- a fully ticked group → its id in `groupIds`;
- a permission ticked only because something depends on it → not sent (resolution adds it back);
- anything else → `permissionIds`. This is the only way `membership_permissions` gets rows, so it
  is usually empty.

### 7.4 Role templates

```text
Owner   POST  /permission-groups { name: "IQC Manager", groupIds: [grp_customer_iqc], permissionIds: [] }
Owner   POST  /members/M/access/from-group { groupId: <template> }
          → M.role = "IQC Manager", M holds only the template
Owner   PATCH /permission-groups/<template> { groupIds: [...], permissionIds: [...] }
          → everyone holding it gets the new contents on their next request
Owner   PATCH /permission-groups/<template> { name: "Quality Lead" }
          → members still labelled "IQC Manager" who hold it are relabelled
Owner   DELETE /permission-groups/<template>   → 409 while anyone holds it
```

### 7.5 Ownership transfer

`POST /members/M/owner`, one transaction: the current owner becomes `admin` and gets Standard
Access; M becomes `owner` and their grants are cleared (owners need none). The one-owner index
guarantees there is never a moment with two owners.

### 7.6 Notifications

A rule that targets "everyone who can approve IQC tasks" calls
`listMembershipsWithPermission(org, face, 'iqc-task:approve')`. It returns every active member who
holds that key through a group (at any depth), an inline grant, or a dependency, plus the owner.

---

## 8. The catalogue: seed, loading, adding routes

### 8.1 What's in it

`src/features/permissions/seed/permission-seed.json` is the single source of truth for system
permissions, groups and their links.

| Face | Permissions | Resources | Groups |
|---|---|---|---|
| customer | 165 | 67 | 76 |
| vendor | 118 | 47 | 55 |

Top-level groups follow the product areas: Component Sourcing, PCB Fabrication, PCB Assembly,
Box Build, RFQ, Purchase Orders, Finance, Inventory, Receiving & Inspection, Documents,
Organization, Facilities, Reference Data and others, plus Standard Access on each face. Role
templates such as "Admin Head" or "IQC Manager" are **not** in the seed; orgs create them.

Three things must be kept in step with the seed **by hand**:

1. `PERMISSIONS` in `src/shared/constants/permissions.ts` (backend);
2. `PERMISSIONS` in the frontend's `src/constants/Common/permissions/permissions.constants.ts`;
3. `ROUTES_BY_FACE` in `permissions.constants.ts`.

Nothing checks these against each other or against the routes.

### 8.2 Loading it into the database

| Command | Does |
|---|---|
| `npm run db:seed-permissions` | Validates the seed (`parsePermissionSeed`), then in **one transaction**: upserts permissions and system groups by id; inserts tree edges, group links and dependencies (ignoring ones that exist); deletes system rows that are no longer in the file. Deleting a permission or group cascades its grants away, so removing it from the file revokes it. Custom groups, and what owners chose for them, are never touched. Inserts run before deletes, so renaming an id while keeping its key fails on the unique index instead of silently re-granting nothing. Safe to run on every deploy. |
| `npm run db:backfill-permissions` | Gives Standard Access to every non-owner member on an org face who holds no groups and no inline permissions. Stops if Standard Access isn't seeded. Never overwrites an owner's choice. |
| `npm run db:bootstrap` | Full setup for a new database: migrations, then the seeds (including the two above) in dependency order. |

A route gated on a key that isn't seeded yet returns 403 to everyone except owners, so seed
**before or with** the deploy that adds the gate.

### 8.3 Adding a gated route

1. In `permission-seed.json`, for each face the route is on:
   - add a `permissions` row: id `perm_<face>_<resource>_<action>`, `key`, `resource`, `action`,
     `portalType`, `description`;
   - link it to its feature group in `permissionGroupPermissions`;
   - link it to that face's `standard-access` group if existing members should keep access
     (leave it out for owner-only style actions such as creating POs or sending RFQs);
   - for a non-view action, add a `permissionDependencies` row on the resource's `:view`.
2. Add the key to `PERMISSIONS` in the backend and the frontend.
3. Add the route to `ROUTES_BY_FACE` in `permissions.constants.ts`.
4. Add `checkPermission(PERMISSIONS.X.Y)` to the route, after `loadMembership`.
5. Run `npm run db:seed-permissions` on each environment before or with the deploy.

---

## 9. Frontend

`xor-enterprise-frontend-demo`:

| Piece | Where | Does |
|---|---|---|
| API | `src/services/api/permissions.api.service.ts` | hierarchy, me, member access GET/PUT, from-group |
| API | `src/services/api/permissionGroups.api.service.ts` | template list/get/create/update/delete |
| Hooks | `src/hooks/Common/permissions/query/` | `useMyPermissions`, `usePermissionHierarchy`, `usePermissionGroups` |
| Hooks | `src/hooks/Common/permissions/mutation/` | `usePermissionGroupMutations`, `invalidateTemplateQueries` |
| Hooks | `src/hooks/Common/permissions/usePermissionTreeState.ts` | Tick state of the editor tree |
| Hooks | `src/hooks/Common/permissions/useCan.ts` | `useCan`, `usePermissionGate` (always allow; see below) |
| Access editor | `src/components/Common/Members/access/` | `MemberAccessDialog`, `PermissionTree` |
| Role templates | `src/components/Common/Members/templates/` | `RoleTemplatesManager`, `RoleTemplateDialog`, `TemplatePicker` |
| Invite | `src/components/Common/Invitations/InviteMemberDialog.component.tsx` | Role, template or custom access on invite |
| Tree logic | `src/utils/permissionTree.ts` | Indexing, dependency locking, `checkedToSelection` |
| Keys | `src/constants/Common/permissions/permissions.constants.ts` | Flat `RESOURCE_ACTION: 'key'` list |

The UI does **not** hide pages, menu items or buttons by permission. `useCan` and
`usePermissionGate` always allow; they are kept so hiding can be turned back on in one place.
When the server refuses, `axiosInstance` recognises the permission error: a refused page load
shows "Permission not granted" (`PermissionDeniedBoundary`), and a refused action shows a toast.

---

## 10. Known limits

- **Resolution costs three round trips** per gated request and is not a single snapshot
  ([3.3](#33-resolvekeysmembershipid-portaltype-the-effective-set)).
- **The seed, both `PERMISSIONS` files and `ROUTES_BY_FACE` are kept in step by hand.** Nothing
  checks them against each other or against the routes.
- **An owner can't be given less than everything.** To limit someone, they must not be the owner.
- **Invitation arrays have no foreign keys.** Stale ids are filtered on accept rather than
  prevented.

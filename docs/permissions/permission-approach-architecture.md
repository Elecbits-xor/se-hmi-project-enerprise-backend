# XOR Permission System

## 1. Approach

The permission model follows an AWS IAM-style design with four building blocks:

1. **Per-API permissions**: the smallest unit, written as `resource:action` (for example `bom:upload`).
2. **Managed permission groups** (managed policies): reusable, named bundles of permissions. A group can also **include other groups**, which forms a hierarchy (for example `Procurement` → `Purchase Orders` → `po:view`).
3. **Permission dependencies**: a permission can require other permissions to be usable (for example `po:create` requires `po:view`). Required permissions are granted automatically.
4. **Inline permissions** (inline policies): individual permissions attached directly to one membership, outside any group.

Every API route declares the permission it needs. When a request comes in, we resolve the membership's **effective permissions** and check whether the required permission is in that set. If it is, the request goes through. If not, it gets a 403.

```text
API Route  →  Required Permission  →  In effective permissions?  →  Allow / Deny

Effective permissions =
    (permissions of assigned groups + all their child groups, recursively)
  ∪ inline permissions
  ∪ everything those permissions depend on, recursively
```

Example:

```ts
router.post(
  "/projects/:projectId/bom/upload",
  authenticate,
  loadMembership,
  checkUserPermission(PERMISSIONS.BOM_UPLOAD),
  bomController.uploadBom,
);
```

What decides access:

- **`permissions` table** holds the list of permissions that exist, per portal.
- **The route code** says which permission that API needs.
- **`membership_groups`** assigns groups to a membership.
- **`permission_group_children`** says which groups include which other groups.
- **`permission_group_permissions`** says which permissions each group contains directly.
- **`permission_dependencies`** says which permissions require which other permissions.
- **`membership_permissions`** gives a membership its inline permissions.

The API-to-permission mapping lives in the route code itself, so no extra table is needed for it.

### Per-API permissions

Each permission is a `resource:action` pair, using actions that match what the route does:

- `component-sourcing:create`, `component-sourcing:update`, `component-sourcing:delete`
- `pcb-fab:create`
- `bom:view`, `bom:upload`, `bom:delete`
- `po:view`, `po:create`, `po:update`
- `payment:view`, `payment:create`

Several routes may share one key when they are the same capability (list and get-by-id both use `po:view`), but one route never needs two keys.

Permissions are **portal-scoped**. The customer portal's `po:view` and the vendor portal's `po:view` are different rows with different routes, so a permission is unique on `(key, portal_type)`.

### Managed permission groups

Picking permissions one by one for every user gets repetitive, so related permissions are bundled into **feature groups** in the `permission_groups` table.

- **System groups** are available to every org. Their `org_id` is empty (`NULL`).
- **Custom groups** are created by an org owner for their own org. Their `org_id` is set to that org, so only that org can see and use them.

Groups are assigned **by reference** through the `membership_groups` table. Permissions are **not copied** into the membership. If a group changes, every membership that has it (directly or through a parent group) is affected the next time permissions are resolved.

### Group hierarchy

A group can include other groups through `permission_group_children`. Selecting a parent group gives everything in all of its descendants.

```text
Procurement                     ← parent group
├── Purchase Orders             ← child group
│   ├── po:view
│   ├── po:create
│   └── po:update
└── Payments                    ← child group
    ├── payment:view
    └── payment:create
```

A group's children can be groups, permissions, or both. There is no depth limit, but **cycles are not allowed** (`A → B → A`), and a group can never include itself.

### Permission dependencies

A dependency is a permission-to-permission rule, stored in `permission_dependencies`:

```text
po:create      → requires po:view
payment:create → requires payment:view, po:view
bom:upload     → requires bom:view
```

If a membership gets `po:create` from any source (group or inline), it also gets `po:view`. Dependencies are resolved recursively and must not form cycles.

**Hierarchy and dependencies are separate concepts.** The hierarchy is how owners organize and assign access. Dependencies are a correctness rule on permissions, and they apply regardless of where the permission came from. Don't use groups to represent dependencies.

### Inline permissions

For individual exceptions, an owner can attach a permission directly to a membership through `membership_permissions`. For example, giving Sarah `bom:upload` without the whole BOM group (which would also include `bom:delete`).

### Dynamic role names

`memberships.role` becomes free text. When the owner adds a member (by invitation) or edits one, they can type **any role name**, such as `Procurement Lead`, `Finance Team` or `QC Inspector`.

- The role name is a **label**. It shows what the person does in the org.
- Access never comes from the role name. It comes from groups, inline permissions and dependencies.
- Two members can share a role name and still have different access.
- The UI suggests role names already used in the org, so names stay consistent. It doesn't force them.
- Existing `member` and `admin` values stay as they are and simply become labels.

**Adding a member:**

```text
Owner opens "Invite member"
   ↓
Enters email + role name (free text, e.g. "Procurement Lead")
   ↓
Picks groups and extra permissions (optional)
   ↓
POST /orgs/:orgId/invitations  { email, role, groupIds, permissionIds }
   ↓
Invitation stores role + selected access
   ↓
Invitee accepts
   ↓
memberships.role = "Procurement Lead"
membership_groups / membership_permissions rows created from the invitation
```

If the owner picks no groups or permissions, the new member gets the portal's `Standard Access` group.

**Role name rules:**

- Trim spaces and collapse repeated spaces. Length is 1 to 50 characters.
- Built-in names `owner`, `admin` and `member` are stored lower-case whatever case was typed (`Admin` → `admin`). Custom names keep their casing.
- `owner` is reserved. Any case or spacing variant (`Owner`, ` OWNER `) is rejected in invitations and in role changes.
- A member becomes owner only through the dedicated "make owner" action, which **transfers** ownership: it stores exactly `owner` on the target and demotes the current owner to `admin` with Standard Access.
- There is **one owner per org face** (`memberships_one_owner_uq`, migration 0095). The owner cannot be renamed or removed until ownership is transferred.

### Owner role

`owner` is the one reserved role name. **Owners skip the permission check completely**, so they can call every API without any groups or inline permissions. `admin`, `member` and custom roles get no special treatment: their access comes only from groups and permissions.

---

## 2. Schemas & Tables

### `memberships` (existing, updated)

The `role` column changes from a fixed enum to free text.

| Column | Type | Notes |
|---|---|---|
| `id` | uuid | Primary key |
| `user_id` | uuid | FK → `users.id` |
| `org_id` | uuid | FK → `organizations.id` |
| `portal_type` | portal_type | `customer`, `vendor` or `platform` |
| `role` | text | **Changed:** was `role_type` enum (`member`, `admin`, `owner`), now any role name the owner types (1 to 50 chars). `owner` is reserved. |

```ts
export const memberships = pgTable(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull().references(() => users.id),
    orgId: uuid('org_id').notNull().references(() => organizations.id),
    portalType: portalType('portal_type').notNull(),
    role: text('role').notNull().default('member'), // label only; 'owner' is reserved
  },
  (t) => [unique('memberships_user_org_portal_uq').on(t.userId, t.orgId, t.portalType)],
);
```

```sql
-- Migration: role_type enum → text (memberships and invitations)
ALTER TABLE memberships ALTER COLUMN role DROP DEFAULT;
ALTER TABLE memberships ALTER COLUMN role TYPE text USING role::text;
ALTER TABLE memberships ALTER COLUMN role SET DEFAULT 'member';
ALTER TABLE memberships ADD CONSTRAINT memberships_role_len_chk
  CHECK (char_length(role) BETWEEN 1 AND 50);

ALTER TABLE invitations ALTER COLUMN role TYPE text USING role::text;

DROP TYPE role_type;

-- Migration 0095: built-in names lower-case, one owner per org face.
-- (Replaces memberships_role_len_chk; existing duplicate owners are demoted to admin first.)
ALTER TABLE memberships ADD CONSTRAINT memberships_role_chk CHECK (
  char_length(role) BETWEEN 1 AND 50
  AND role = btrim(role)
  AND (lower(role) NOT IN ('owner', 'admin', 'member') OR role IN ('owner', 'admin', 'member'))
);
CREATE UNIQUE INDEX memberships_one_owner_uq ON memberships (org_id, portal_type) WHERE role = 'owner';
```

### `invitations` (existing, updated)

The invitation carries the role name and the access the owner picked, so the membership is created with both on accept.

| Column | Type | Notes |
|---|---|---|
| `role` | text | **Changed:** free-text role name. Never `owner`. |
| `group_ids` | text[] | **New:** groups to assign on accept. Default `{}`. |
| `permission_ids` | text[] | **New:** inline permissions to assign on accept. Default `{}`. |

```ts
role: text('role').notNull(),
groupIds: text('group_ids').array().notNull().default(sql`'{}'::text[]`),
permissionIds: text('permission_ids').array().notNull().default(sql`'{}'::text[]`),
```

IDs are re-validated on accept, because a group may have been deleted after the invite was sent.

### `permissions`

The list of all individual permissions, per portal.

| Column | Type | Notes |
|---|---|---|
| `id` | text | Primary key, stable readable ID, e.g. `perm_customer_po_view` |
| `key` | text | `resource:action`, e.g. `po:view` |
| `resource` | text | e.g. `po` |
| `action` | text | e.g. `view` |
| `portal_type` | portal_type | `customer` or `vendor` |
| `description` | text | What the permission allows |

```ts
export const permissions = pgTable(
  'permissions',
  {
    id: text('id').primaryKey(), // stable seed ID
    key: text('key').notNull(),  // `${resource}:${action}`
    resource: text('resource').notNull(),
    action: text('action').notNull(),
    portalType: portalType('portal_type').notNull(),
    description: text('description'),
  },
  (t) => [unique('permissions_key_portal_uq').on(t.key, t.portalType)],
);
```

System permissions and groups use stable text IDs (instead of random UUIDs) so the seed can be re-run safely. Custom groups created by owners can use generated IDs.

### `permission_groups`

Reusable managed groups. One row per group.

| Column | Type | Notes |
|---|---|---|
| `id` | text | Primary key, e.g. `grp_procurement` |
| `key` | text | Group key, e.g. `procurement` |
| `name` | text | UI label, e.g. `Procurement` |
| `portal_type` | portal_type | `customer` or `vendor` |
| `org_id` | uuid, nullable | `NULL` = system group; set = custom group for that org |
| `description` | text | What the group is for |

```ts
export const permissionGroups = pgTable(
  'permission_groups',
  {
    id: text('id').primaryKey().$defaultFn(() => `grp_${createId()}`),
    key: text('key').notNull(),
    name: text('name').notNull(),
    portalType: portalType('portal_type').notNull(),
    orgId: uuid('org_id').references(() => organizations.id), // NULL = system group
    description: text('description'),
  },
  (t) => [
    unique('permission_groups_uq').on(t.key, t.portalType, t.orgId).nullsNotDistinct(),
  ],
);
```

`nullsNotDistinct()` makes sure two system groups can't share the same key and portal, because a plain unique constraint treats every `NULL` `org_id` as different.

### `permission_group_children` (hierarchy)

Which groups include which other groups.

| Column | Type | Notes |
|---|---|---|
| `parent_group_id` | text | FK → `permission_groups.id` |
| `child_group_id` | text | FK → `permission_groups.id` |

```ts
export const permissionGroupChildren = pgTable(
  'permission_group_children',
  {
    parentGroupId: text('parent_group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
    childGroupId: text('child_group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.parentGroupId, t.childGroupId] }),
    check('pgc_no_self_include', sql`${t.parentGroupId} <> ${t.childGroupId}`),
  ],
);
```

The check constraint blocks direct self-inclusion. Longer cycles are blocked in the service layer (see section 6).

### `permission_group_permissions`

Permissions a group contains **directly**. Many-to-many: one group has many permissions, and one permission can belong to many groups.

| Column | Type | Notes |
|---|---|---|
| `group_id` | text | FK → `permission_groups.id` |
| `permission_id` | text | FK → `permissions.id` |

```ts
export const permissionGroupPermissions = pgTable(
  'permission_group_permissions',
  {
    groupId: text('group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
    permissionId: text('permission_id').notNull().references(() => permissions.id),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.permissionId] })],
);
```

### `permission_dependencies`

Which permissions require which other permissions. Both sides must belong to the same portal.

| Column | Type | Notes |
|---|---|---|
| `permission_id` | text | FK → `permissions.id`, the permission being granted |
| `depends_on_permission_id` | text | FK → `permissions.id`, the permission it requires |

```ts
export const permissionDependencies = pgTable(
  'permission_dependencies',
  {
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
    dependsOnPermissionId: text('depends_on_permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.permissionId, t.dependsOnPermissionId] }),
    check('pd_no_self_dependency', sql`${t.permissionId} <> ${t.dependsOnPermissionId}`),
  ],
);
```

### `membership_groups`

Assigns groups to memberships **by reference**. Usually only the top-most selected groups are stored.

| Column | Type | Notes |
|---|---|---|
| `membership_id` | uuid | FK → `memberships.id` |
| `group_id` | text | FK → `permission_groups.id` |

```ts
export const membershipGroups = pgTable(
  'membership_groups',
  {
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    groupId: text('group_id')
      .notNull()
      .references(() => permissionGroups.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.membershipId, t.groupId] })],
);
```

### `membership_permissions`

Inline permissions assigned directly to a membership.

| Column | Type | Notes |
|---|---|---|
| `membership_id` | uuid | FK → `memberships.id` |
| `permission_id` | text | FK → `permissions.id` |

```ts
export const membershipPermissions = pgTable(
  'membership_permissions',
  {
    membershipId: uuid('membership_id')
      .notNull()
      .references(() => memberships.id, { onDelete: 'cascade' }),
    permissionId: text('permission_id')
      .notNull()
      .references(() => permissions.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.membershipId, t.permissionId] })],
);
```

### Example data

All rows below are for the customer portal.

**permissions**

| id | key |
|---|---|
| perm_customer_po_view | po:view |
| perm_customer_po_create | po:create |
| perm_customer_po_update | po:update |
| perm_customer_payment_view | payment:view |
| perm_customer_payment_create | payment:create |
| perm_customer_bom_view | bom:view |
| perm_customer_bom_upload | bom:upload |
| perm_customer_bom_delete | bom:delete |
| perm_customer_component_sourcing_create | component-sourcing:create |

**permission_groups**

| id | key | name | org_id |
|---|---|---|---|
| grp_procurement | procurement | Procurement | NULL |
| grp_purchase_orders | purchase-orders | Purchase Orders | NULL |
| grp_payments | payments | Payments | NULL |
| grp_bom | bom | BOM | NULL |
| grp_abc_buyer_kit | buyer-kit | Buyer Kit | org_abc |

- `procurement`, `purchase-orders`, `payments` and `bom` are system groups available to every customer org.
- `buyer-kit` is a custom group created by the owner of `org_abc`. It includes the system group `purchase-orders`.

**permission_group_children**

| parent_group_id | child_group_id |
|---|---|
| grp_procurement | grp_purchase_orders |
| grp_procurement | grp_payments |
| grp_abc_buyer_kit | grp_purchase_orders |

**permission_group_permissions**

| group_id | permission_id |
|---|---|
| grp_purchase_orders | perm_customer_po_view |
| grp_purchase_orders | perm_customer_po_create |
| grp_purchase_orders | perm_customer_po_update |
| grp_payments | perm_customer_payment_view |
| grp_payments | perm_customer_payment_create |
| grp_bom | perm_customer_bom_view |
| grp_bom | perm_customer_bom_upload |
| grp_bom | perm_customer_bom_delete |

`grp_procurement` has no permissions of its own; it only includes child groups.

**permission_dependencies**

| permission (key) | depends on (key) |
|---|---|
| po:create | po:view |
| po:update | po:view |
| payment:create | payment:view |
| payment:create | po:view |
| bom:upload | bom:view |
| bom:delete | bom:view |

**memberships**

| id | user | org_id | role |
|---|---|---|---|
| m0 | Owner | org_abc | owner |
| m1 | John | org_abc | Procurement Lead |
| m2 | Sarah | org_abc | Buyer |

**membership_groups**

| membership_id | group_id |
|---|---|
| m1 | grp_procurement |
| m1 | grp_bom |
| m2 | grp_abc_buyer_kit |

**membership_permissions** (inline)

| membership_id | permission_id |
|---|---|
| m1 | perm_customer_component_sourcing_create |
| m2 | perm_customer_bom_upload |

**Effective permissions**

| Membership | Groups (expanded) | Inline | Implied by dependencies | Effective |
|---|---|---|---|---|
| m0 (Owner) | — | — | — | Everything (check skipped) |
| m1 (John) | procurement → purchase-orders, payments; bom | `component-sourcing:create` | — (already present) | `po:view`, `po:create`, `po:update`, `payment:view`, `payment:create`, `bom:view`, `bom:upload`, `bom:delete`, `component-sourcing:create` |
| m2 (Sarah) | buyer-kit → purchase-orders | `bom:upload` | `bom:view` | `po:view`, `po:create`, `po:update`, `bom:upload`, `bom:view` |

Sarah can upload a BOM and view BOMs (implied by `bom:upload`), but she can't delete one or make payments.

To list the groups an org can use:

```sql
SELECT id, key, name, description
FROM permission_groups
WHERE portal_type = :portalType
  AND (org_id IS NULL OR org_id = :orgId);
```

### How the tables relate

```mermaid
erDiagram
  users ||--o{ memberships : has
  organizations ||--o{ memberships : has
  organizations |o--o{ permission_groups : custom_groups
  memberships ||--o{ membership_groups : assigned
  permission_groups ||--o{ membership_groups : assigned_to
  permission_groups ||--o{ permission_group_children : parent
  permission_groups ||--o{ permission_group_children : child
  permission_groups ||--o{ permission_group_permissions : contains
  permissions ||--o{ permission_group_permissions : included_in
  permissions ||--o{ permission_dependencies : requires
  permissions ||--o{ permission_dependencies : required_by
  memberships ||--o{ membership_permissions : inline
  permissions ||--o{ membership_permissions : granted
```

```text
Membership
   |
   ├── membership_groups                          ← managed (by reference)
   |       └── permission_groups
   |               ├── permission_group_children  ← child groups (recursive)
   |               └── permission_group_permissions
   |                       └── permissions
   |
   └── membership_permissions                     ← inline
           └── permissions

permissions
   └── permission_dependencies                    ← implied permissions (recursive)
```

---

## 3. High-Level Architecture

```mermaid
flowchart LR
  Client[Frontend] -->|Request + JWT| Auth[authenticate]
  Auth --> Mem[loadMembership]
  Mem --> Check[checkUserPermission]
  Check -->|role = owner| Controller[Controller]
  Check -->|Has permission| Controller
  Check -->|Missing permission| Deny[403 Forbidden]

  Mem --> DB[(memberships<br/>membership_groups<br/>permission_group_children<br/>permission_group_permissions<br/>permission_dependencies<br/>membership_permissions<br/>permissions)]
```

1. **Frontend** sends the request with the Cognito token.
2. **authenticate** verifies the token and identifies the user.
3. **loadMembership** finds the user's membership for this org and portal, then resolves its effective permissions: expand groups recursively, add inline permissions, add dependencies recursively, deduplicate.
4. **checkUserPermission** lets owners straight through. For everyone else, it checks whether the route's required permission is in the effective set.
5. **Controller** runs only if the check passes.

### Resolution order

```text
Assigned groups
      ↓
Expand child groups recursively
      ↓
Collect permissions from every resolved group
      ↓
Add inline permissions
      ↓
Add dependencies recursively
      ↓
Deduplicate
      ↓
Effective permission set  →  checkUserPermission(requiredKey)
```

### Managing groups and permissions

This happens when the owner sets up users or groups, not on every request.

```mermaid
flowchart LR
  Owner[Owner] -->|GET hierarchy| Tree[Permission tree UI]
  Tree -->|Select groups| MG[(membership_groups)]
  Tree -->|Select extra permissions| MP[(membership_permissions)]
  Owner -->|Create custom group| PG[(permission_groups<br/>with owner's org_id)]
  PG --> PGC[(permission_group_children)]
  PG --> PGP[(permission_group_permissions)]
  MG -.references.-> PG
```

1. The owner opens a user's permissions. The frontend loads the tree from `GET /permissions/hierarchy`.
2. The owner ticks groups. Ticking a parent visually ticks all its descendants, and dependencies show as auto-included.
3. The frontend sends only the selected group IDs. A row is added to `membership_groups` per group; nothing is expanded or copied.
4. Extra single permissions are saved as inline rows in `membership_permissions`.
5. To make a custom group, the owner picks a name, child groups and permissions. It's saved with the owner's `org_id`.
6. Editing a group changes access for every membership that has that group or any parent that includes it.
7. Detaching a parent group removes everything inherited through its children, unless the same permission still arrives through another path.

### Route mapping

| API | Required Permission |
|---|---|
| `GET /projects/:projectId/po` | `po:view` |
| `POST /projects/:projectId/po` | `po:create` |
| `PATCH /po/:poId` | `po:update` |
| `GET /projects/:projectId/payments` | `payment:view` |
| `POST /po/:poId/payments` | `payment:create` |
| `GET /projects/:projectId/bom` | `bom:view` |
| `POST /projects/:projectId/bom/upload` | `bom:upload` |
| `DELETE /bom/:bomId` | `bom:delete` |
| `POST /projects/:projectId/component-sourcing` | `component-sourcing:create` |
| `POST /projects/:projectId/pcb-fab` | `pcb-fab:create` |

---

## 4. How the Middleware Works

The middleware reads `memberships.role` (to spot owners) and resolves effective permissions from groups (with hierarchy), inline permissions and dependencies. `checkUserPermission` itself doesn't know where a permission came from; it only checks a flat set.

### Step 1: Permission constants

Permission keys are kept as constants so routes don't use raw strings.

```ts
export const PERMISSIONS = {
  PO_VIEW: 'po:view',
  PO_CREATE: 'po:create',
  PO_UPDATE: 'po:update',
  PAYMENT_VIEW: 'payment:view',
  PAYMENT_CREATE: 'payment:create',
  BOM_VIEW: 'bom:view',
  BOM_UPLOAD: 'bom:upload',
  BOM_DELETE: 'bom:delete',
  COMPONENT_SOURCING_CREATE: 'component-sourcing:create',
  COMPONENT_SOURCING_UPDATE: 'component-sourcing:update',
  COMPONENT_SOURCING_DELETE: 'component-sourcing:delete',
  PCB_FAB_CREATE: 'pcb-fab:create',
} as const;

export type PermissionKey = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];
```

### Step 2: Permission resolution query

One recursive query does all four steps. `UNION` (not `UNION ALL`) deduplicates, and it also stops the recursion if bad data ever creates a loop.

```sql
WITH RECURSIVE
-- 1. Assigned groups + all descendants
resolved_groups AS (
  SELECT mg.group_id
  FROM membership_groups mg
  WHERE mg.membership_id = :membershipId

  UNION

  SELECT pgc.child_group_id
  FROM permission_group_children pgc
  JOIN resolved_groups rg ON rg.group_id = pgc.parent_group_id
),

-- 2. Group permissions + inline permissions + dependencies
resolved_permissions AS (
  SELECT base.permission_id
  FROM (
    SELECT pgp.permission_id
    FROM permission_group_permissions pgp
    JOIN resolved_groups rg ON rg.group_id = pgp.group_id

    UNION

    SELECT mp.permission_id
    FROM membership_permissions mp
    WHERE mp.membership_id = :membershipId
  ) base

  UNION

  SELECT pd.depends_on_permission_id
  FROM permission_dependencies pd
  JOIN resolved_permissions rp ON rp.permission_id = pd.permission_id
)

SELECT p.key
FROM resolved_permissions rp
JOIN permissions p ON p.id = rp.permission_id
WHERE p.portal_type = :portalType;
```

The final `portal_type` filter is a safety net; write-time validation already prevents cross-portal rows.

### Step 3: `loadMembership` resolves effective permissions

It finds the membership, runs the resolution query, and attaches the result to the request. Owners skip the query.

```ts
export const loadMembership: RequestHandler = async (req, _res, next) => {
  const membership = await repo.findMembership(req.auth.userId, orgId, portalType);
  if (!membership) throw createError(403, 'Not a member of this organization');

  const keys =
    membership.role === 'owner'
      ? []
      : await repo.findEffectivePermissionKeys(membership.id, membership.portalType);

  req.membership = {
    membershipId: membership.id,
    orgId: membership.orgId,
    portalType: membership.portalType,
    role: membership.role,
    permissions: new Set(keys),
  };
  next();
};
```

### Step 4: `checkUserPermission` checks the key

This is unchanged by the hierarchy and dependency features.

```ts
export const checkUserPermission =
  (permission: PermissionKey): RequestHandler =>
  (req, _res, next) => {
    if (!req.membership) throw createError(403, 'No organization membership');

    // Owners are not checked
    if (req.membership.role === 'owner') return next();

    if (!req.membership.permissions.has(permission)) {
      throw createError(403, 'You do not have permission for this action');
    }
    next();
  };
```

### Walkthrough

**John (`m1`) calls `POST /po/:poId/payments`** (needs `payment:create`):

1. `resolved_groups`: `grp_procurement` → `grp_purchase_orders`, `grp_payments`; plus `grp_bom`.
2. Group permissions include `payment:create` from `grp_payments`.
3. Allowed.

**Sarah (`m2`) calls `GET /projects/:projectId/bom`** (needs `bom:view`):

1. `resolved_groups`: `grp_abc_buyer_kit` → `grp_purchase_orders`.
2. Group permissions: `po:view`, `po:create`, `po:update`. Inline: `bom:upload`.
3. Dependencies: `bom:upload` → `bom:view`.
4. `bom:view` is in the set, so the request is allowed.

**Sarah calls `DELETE /bom/:bomId`** (needs `bom:delete`). It isn't reachable through any path, so she gets **403**.

**The `org_abc` owner removes `grp_purchase_orders` from `buyer-kit`.** Sarah's next `POST /projects/:projectId/po` returns **403**, with no change to her membership rows. John is unaffected, because he still reaches `grp_purchase_orders` through `grp_procurement`.

**The owner (`m0`)** can call any API; `checkUserPermission` sees `role = owner` and skips the check.

---

## 5. APIs & JSON Shapes

### Endpoints

```http
GET    /permissions/hierarchy?portalType={customer|vendor}
GET    /memberships/:membershipId/effective-permissions
PUT    /memberships/:membershipId/groups
POST   /memberships/:membershipId/permissions
DELETE /memberships/:membershipId/permissions/:permissionId

POST   /permission-groups                         (create custom group)
PATCH  /permission-groups/:groupId                (rename, set children and permissions)
DELETE /permission-groups/:groupId
```

All of these are owner-only.

Member and role endpoints (existing routes, updated):

```http
POST   /orgs/:orgId/invitations                    { email, role, groupIds?, permissionIds? }
PATCH  /orgs/:orgId/members/:membershipId          { role }        (rename role; not "owner")
POST   /orgs/:orgId/members/:membershipId/owner                     (make owner)
GET    /orgs/:orgId/roles                                           (role names in use, for suggestions)
```

### Permission hierarchy response

Returns system groups plus the org's custom groups for that portal, as a nested tree. `children` can hold both groups and permissions. A child group that is shared by several parents appears under each of them.

```json
{
  "api": { "method": "GET", "endpoint": "/permissions/hierarchy?portalType=customer" },
  "portalType": "customer",
  "groups": [
    {
      "id": "grp_procurement",
      "key": "procurement",
      "name": "Procurement",
      "type": "group",
      "description": "Quotes, purchase orders and payments.",
      "scope": "system",
      "orgId": null,
      "children": [
        {
          "id": "grp_purchase_orders",
          "key": "purchase-orders",
          "name": "Purchase Orders",
          "type": "group",
          "description": "Raise and track purchase orders.",
          "scope": "system",
          "orgId": null,
          "children": [
            {
              "id": "perm_customer_po_view",
              "key": "po:view",
              "name": "View Purchase Orders",
              "type": "permission",
              "resource": "po",
              "action": "view",
              "description": "View purchase orders.",
              "routes": ["GET /projects/:projectId/po"],
              "dependsOn": []
            },
            {
              "id": "perm_customer_po_create",
              "key": "po:create",
              "name": "Raise Purchase Order",
              "type": "permission",
              "resource": "po",
              "action": "create",
              "description": "Raise a purchase order.",
              "routes": ["POST /projects/:projectId/po"],
              "dependsOn": ["po:view"]
            }
          ]
        }
      ]
    }
  ]
}
```

Node types:

```ts
type HierarchyResponse = {
  api: { method: 'GET'; endpoint: string };
  portalType: 'customer' | 'vendor';
  groups: GroupNode[];
};

type GroupNode = {
  id: string;
  key: string;
  name: string;
  type: 'group';
  description: string;
  scope: 'system' | 'custom';
  orgId: string | null;
  children: (GroupNode | PermissionNode)[];
};

type PermissionNode = {
  id: string;
  key: string;           // resource:action
  name: string;
  type: 'permission';
  resource: string;
  action: string;
  description: string;
  routes: string[];      // informational
  dependsOn: string[];   // permission keys in the same portal
};
```

Only top-level groups appear in `groups`, meaning groups that aren't a child of any other visible group.

### Assigning groups

The frontend sends the groups the owner selected. The backend replaces the membership's group set.

```http
PUT /memberships/m2/groups
```

```json
{ "groupIds": ["grp_abc_buyer_kit"] }
```

If the owner ticks a parent, send only the parent. If the owner ticks only some children of a parent, send those child groups instead.

### Effective permissions ("why does this user have access?")

For the admin UI and for debugging. Informational only; it doesn't replace `checkUserPermission`.

```json
{
  "membershipId": "m2",
  "permissions": [
    {
      "key": "po:create",
      "sources": [
        { "type": "group", "path": ["grp_abc_buyer_kit", "grp_purchase_orders"] }
      ]
    },
    {
      "key": "po:view",
      "sources": [
        { "type": "group", "path": ["grp_abc_buyer_kit", "grp_purchase_orders"] },
        { "type": "dependency", "requiredBy": "po:create" }
      ]
    },
    {
      "key": "bom:upload",
      "sources": [{ "type": "inline" }]
    },
    {
      "key": "bom:view",
      "sources": [{ "type": "dependency", "requiredBy": "bom:upload" }]
    }
  ]
}
```

### Seed data file

System permissions, groups, hierarchy and dependencies live in `permission-seed.json`, one array per table:

```json
{
  "permissions": [
    { "id": "perm_customer_po_view", "key": "po:view", "resource": "po", "action": "view", "portalType": "customer", "description": "View purchase orders." }
  ],
  "permissionGroups": [
    { "id": "grp_procurement", "key": "procurement", "name": "Procurement", "portalType": "customer", "orgId": null, "description": "Quotes, purchase orders and payments." }
  ],
  "permissionGroupChildren": [
    { "parentGroupId": "grp_procurement", "childGroupId": "grp_purchase_orders" }
  ],
  "permissionGroupPermissions": [
    { "groupId": "grp_purchase_orders", "permissionId": "perm_customer_po_view" }
  ],
  "permissionDependencies": [
    { "permissionId": "perm_customer_po_create", "dependsOnPermissionId": "perm_customer_po_view" }
  ]
}
```

---

## 6. Implementation Details

### Suggested module layout

```text
src/modules/permissions/
├── permissions.constants.ts      PERMISSIONS keys
├── permissions.schema.ts         Drizzle tables above
├── permissions.repo.ts           resolution query, tree loaders, cycle checks
├── permissions.service.ts        hierarchy builder, group/assignment logic, validation
├── permissions.controller.ts     endpoints from section 5
├── permissions.routes.ts
├── middleware/
│   ├── loadMembership.ts
│   └── checkUserPermission.ts
└── seed/
    ├── permission-seed.json
    └── seedPermissions.ts
```

### Dynamic role names

- Replace the `ROLES` enum type with `type RoleName = string` and `OWNER_ROLE = 'owner'`.
- Add `isOwner(membership)` and a `requireOwner` middleware. Use them instead of `requireRole('owner')`.
- One Zod `roleNameSchema`: trim, collapse spaces, 1 to 50 chars, reject `owner` in any case. Use it in the invitation and member-rename schemas.
- Response schemas that use `z.enum(ROLES)` (me, members, invitations, organizations, auth, org-invites) become `z.string()`.
- Last-owner guard: counts `role = 'owner'`, same as today.
- `GET /orgs/:orgId/roles` returns distinct role names in that org and portal, sorted by use count.
- Accepting an invitation creates the membership, then the group and permission rows, in one transaction.

### Migration order

1. Convert `memberships.role` and `invitations.role` from enum to text, and add `invitations.group_ids` and `invitations.permission_ids`.
2. Create `permissions` (with `portal_type`), `permission_groups`, `permission_group_children`, `permission_group_permissions`, `permission_dependencies`, `membership_groups`, `membership_permissions`.
3. Run the seed.
4. Backfill existing `admin` and `member` memberships by assigning them suitable system groups. Otherwise they lose all access, because they have no rows yet.

### Seeding

- `seedPermissions.ts` reads `permission-seed.json` and upserts every array inside one transaction, using `onConflictDoUpdate` on the stable IDs.
- For link tables, delete system rows that are no longer in the file, so removals are applied too. Never touch custom groups (`org_id IS NOT NULL`).
- Before writing, validate the file: key format, same portal on both sides of every link, no hierarchy cycles, no dependency cycles.
- At app startup, check that every value in `PERMISSIONS` exists in `permissions`. Fail fast if one is missing, otherwise that route would be unreachable for everyone except owners.

### Building the hierarchy response

1. Load the portal's groups (`org_id IS NULL OR org_id = :orgId`), their child links, group-permission links, permissions and dependencies. That's five simple queries, not one per node.
2. Build maps in memory: `groupId → childGroupIds`, `groupId → permissions`, `permissionId → dependsOn keys`.
3. Top-level groups are those that aren't a child of any loaded group.
4. Build each subtree recursively from the maps. Use a visited set on the current path as a guard against corrupt data.

### Write-time validation

**Adding a child group (`parent → child`):**

- Both groups have the same `portal_type`.
- Scope: a system parent can only include system groups. A custom parent can include system groups or groups from its own org.
- No cycle. Reject if `parent` is already a descendant of `child`:

```sql
WITH RECURSIVE descendants AS (
  SELECT child_group_id AS id
  FROM permission_group_children
  WHERE parent_group_id = :childId

  UNION

  SELECT pgc.child_group_id
  FROM permission_group_children pgc
  JOIN descendants d ON pgc.parent_group_id = d.id
)
SELECT 1 FROM descendants WHERE id = :parentId LIMIT 1;  -- any row → reject
```

**Adding a dependency (`permission → dependsOn`):** same portal on both sides, and no cycle. Use the same query shape on `permission_dependencies`.

**Adding a permission to a group:** the permission's `portal_type` matches the group's.

**Assigning a group or inline permission to a membership:**

- `portal_type` matches the membership's.
- For groups: `org_id IS NULL OR org_id = membership.org_id`, so an owner can't use another org's custom group.
- The caller is the owner of that membership's org.

**Custom groups:** owners can only create, edit or delete groups with their own `org_id`. System groups change only through the seed.

**Deleting a group:** cascades remove its links. Before deleting, return which parent groups include it and how many memberships lose access, so the UI can warn the owner.

**Wrap every multi-row write** (group update, replacing a membership's groups) in a transaction.

### Frontend behaviour

- Render the tree from `GET /permissions/hierarchy`.
- Ticking a group ticks all of its descendants (display only).
- A parent shows as partially ticked when only some descendants are ticked.
- When a permission with `dependsOn` is ticked, show the required permissions as ticked and locked, with a hint such as "required by po:create".
- On save, send the smallest set of selected groups plus any individually ticked permissions (as inline).
- Use `GET /memberships/:id/effective-permissions` to show the final access and where each permission comes from.
- Hiding buttons in the UI is a convenience only. The backend always enforces access.

### Effective-permissions endpoint

Run the same data loads as the hierarchy builder, then walk from the membership's assigned groups and inline permissions, recording the path for each permission reached. Add dependency sources last. Merge sources for permissions reached through more than one path.

### Performance and caching

- The recursive query runs once per request and is fast at typical org sizes, given the primary keys above plus an index on `permission_group_children(child_group_id)` and `permission_dependencies(depends_on_permission_id)`.
- If it becomes a hotspot, cache the effective key set per membership (in memory or Redis) with a short TTL. Invalidate it whenever any of these change: `membership_groups`, `membership_permissions`, `permission_group_children`, `permission_group_permissions`, `permission_dependencies`.
- Changing a shared group affects many memberships, so invalidate by version (for example bump a global permissions version) rather than tracking every affected membership.

### Resource scoping

A permission says the user may perform an action **in their org**. It doesn't prove the target resource belongs to that org. Every controller or repository query for a resource (project, PO, BOM) must also filter by `req.membership.orgId` and return 404 on a mismatch.

### Testing checklist

- Resolution: direct group, nested group, inline, dependency, dependency of a dependency, permission reached through two paths.
- Removing a child from a parent revokes access for memberships that only had it through that parent.
- Cycle rejection for both groups and dependencies.
- Cross-portal and cross-org assignment is rejected.
- Owner bypass.
- Role names: free text saved and returned; `owner` variants rejected; access unchanged by renaming a role.
- Invitation with groups: accepted member gets exactly those groups; with none, gets `Standard Access`.
- Seed is idempotent (running it twice gives the same database).
- Startup check fails when a `PERMISSIONS` key is missing from the database.

---

## 7. Rules Summary

1. Route code is the source of truth for API → permission mapping.
2. Permissions are `resource:action` and unique per `(key, portal_type)`.
3. Groups are assigned by reference; permissions are never copied onto memberships.
4. Group hierarchy lives in `permission_group_children`. No depth limit; no cycles; no self-inclusion.
5. Permission dependencies live in `permission_dependencies`. They're resolved recursively; no cycles.
6. Hierarchy and dependencies are separate relationships.
7. System groups have `org_id = NULL`; custom groups have the org's `org_id`. System groups can only include system groups.
8. All links (group children, group permissions, dependencies, assignments) must stay within one portal.
9. Resolution deduplicates, because a permission can arrive through several paths.
10. Editing a group changes access for every membership with that group or any parent including it.
11. Inline permissions are for exceptions and don't need to belong to a group.
12. Owners bypass permission checks completely.
13. Role names are free text labels chosen by the owner. They never grant access. `owner` is reserved.
14. The frontend tree is for display and selection; the backend always enforces access.
15. Don't create permissions for UI pages; create them for protected API routes.
16. Resource queries must still be scoped to the membership's org.

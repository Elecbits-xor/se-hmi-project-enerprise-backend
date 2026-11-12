# Permissions: tables

Every table the permission system uses: what it is for, its full schema, and how the tables
connect. For how the system works and its APIs, see [permissions.md](permissions.md).

Schema code: `src/db/schema/permissions.ts` (the seven permission tables), `identity.ts`
(`users`, `memberships`), `invitations.ts` (`invitations`), `enums.ts` (`portal_type`).

**Contents**

1. [ER diagram](#1-er-diagram)
2. [The tables at a glance](#2-the-tables-at-a-glance)
3. [The `portal_type` enum](#3-the-portal_type-enum)
4. [Catalogue tables](#4-catalogue-tables)
5. [Grant tables](#5-grant-tables)
6. [Identity tables the permission system reads](#6-identity-tables-the-permission-system-reads)
7. [`invitations`](#7-invitations)
8. [What a delete removes](#8-what-a-delete-removes)
9. [Example: one member's access, row by row](#9-example-one-members-access-row-by-row)
10. [Migrations](#10-migrations)
11. [Removed scripts that wrote these tables](#11-removed-scripts-that-wrote-these-tables)

---

## 1. ER diagram

![Permissions ER diagram](permissions-er-diagram.png)

### How to read it

- **Each box is a table.** The rows inside are its columns as *type · name · key · note*.
  `PK` is the primary key, `FK` a foreign key, `PK,FK` a column that is both (part of a
  composite primary key and a reference). The diagram shows the columns that matter for
  permissions only; timestamps and other columns are listed in the sections below.
- **Each line is a foreign key**, labelled with what the relationship means. The ends show
  cardinality:
  - `||` (two bars) — **exactly one**. The row the foreign key points at always exists.
  - `o{` (circle and crow's foot) — **zero or many**. A row may have none, one or many rows on
    that side.
  - `o|` (circle and bar) — **zero or one**. Used on `owns`, because `permission_groups.org_id`
    is nullable: a group belongs to one org, or to none (a system group).

### What each line says

**Top: who is who**

| Line | From → to | Meaning |
|---|---|---|
| `has` | `organizations` 1 → 0..n `memberships` | An org has many memberships (one per person per face) |
| `belongs_to` | `users` 1 → 0..n `memberships` | A person can be a member of many orgs, on either face |
| `owns` | `organizations` 0..1 → 0..n `permission_groups` | An org owns its role templates. System groups have no org (`org_id` NULL) |

**Bottom left: the catalogue (what exists and how it is bundled)**

| Line | From → to | Meaning |
|---|---|---|
| `parent` | `permission_groups` 1 → 0..n `permission_group_children` | The group that includes another |
| `child` | `permission_groups` 1 → 0..n `permission_group_children` | The group that is included. Together, `parent` and `child` make the group tree. A group can have many children and many parents |
| `contains` | `permission_groups` 1 → 0..n `permission_group_permissions` | A group holds permissions directly |
| `included_in` | `permissions` 1 → 0..n `permission_group_permissions` | A permission can be held by many groups |
| `has_dependency` | `permissions` 1 → 0..n `permission_dependencies` | The permission that needs another (`permission_id`) |
| `depends_on` | `permissions` 1 → 0..n `permission_dependencies` | The permission that is needed (`depends_on_permission_id`) |

**Bottom middle: the grants (who holds what)**

| Line | From → to | Meaning |
|---|---|---|
| `assigned` | `memberships` 1 → 0..n `membership_groups` | A member is assigned groups |
| `granted` | `permission_groups` 1 → 0..n `membership_groups` | A group can be granted to many members |
| `assigned` | `memberships` 1 → 0..n `membership_permissions` | A member is assigned single permissions |
| `granted` | `permissions` 1 → 0..n `membership_permissions` | A permission can be granted directly to many members |

### The shape in one sentence

The five bottom tables are all **link tables**: each is just two foreign keys forming its primary
key. That makes every relationship in the system **many-to-many**: groups ↔ groups (the tree),
groups ↔ permissions, permissions ↔ permissions (dependencies), members ↔ groups and
members ↔ permissions. A member's access is found by starting at `memberships` and following the
lines down: their groups, those groups' child groups, the permissions in all of them, their
direct permissions, and the dependencies of all of those.

---

## 2. The tables at a glance

| Table | Kind | Purpose | Written by |
|---|---|---|---|
| `permissions` | Catalogue | Every capability that exists, per face | Seed file (no loading script at the moment, see [11](#11-removed-scripts-that-wrote-these-tables)) |
| `permission_groups` | Catalogue | Named bundles: system groups and org role templates | Seed (system), API (templates) |
| `permission_group_children` | Catalogue | The group tree | Seed, template API |
| `permission_group_permissions` | Catalogue | Which permissions each group holds directly | Seed, template API |
| `permission_dependencies` | Catalogue | Which permission needs which | Seed |
| `membership_groups` | Grant | Which groups each member holds | Access editor, invitations, ownership transfer |
| `membership_permissions` | Grant | Single permissions given directly to a member | Access editor, invitations |
| `memberships` | Identity | One person in one org on one face; holds the role label | Members and invitations features |
| `users` | Identity | The person: email, name, active flag | Auth |
| `organizations` | Identity | The org; owns role templates | Organizations feature |
| `invitations` | Related | A pending invite, with the access it will grant | Invitations feature |

---

## 3. The `portal_type` enum

`portal_type` = `'customer' | 'vendor' | 'platform'`.

Permissions, groups and access exist only on the two **org faces**, `customer` and `vendor`
(`ORG_FACES`). The same key on the two faces is two different rows, because it gates different
routes. `platform` is for XOR staff, who don't use permissions.

---

## 4. Catalogue tables

The catalogue says **what can be granted**. System rows (`perm_…`, `grp_…` ids, `org_id` NULL)
come only from `src/features/permissions/seed/permission-seed.json`. The script that loaded that
file into the database has been removed and a replacement is still to be decided (see
[permissions.md, 8.2](permissions.md#82-loading-it-into-the-database)). Role templates (`org_id` set) are created through the
`/permission-groups` API.

Seeded rows have **fixed text ids** instead of uuids, so the seed can upsert by id and code can
name a permission without a lookup.

### 4.1 `permissions`

**Purpose:** the list of every capability, one row per capability per face. Every gated route
names exactly one of these keys.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `id` | text | not null | | **PK** | `perm_<face>_<resource>_<action>`, e.g. `perm_customer_po_view` |
| `key` | text | not null | | | `resource:action`, e.g. `po:view`. What `checkPermission` checks |
| `resource` | text | not null | | | First half of the key (`po`). Stored so the UI can group by resource |
| `action` | text | not null | | | Second half of the key (`view`) |
| `portal_type` | `portal_type` | not null | | | `customer` or `vendor` |
| `description` | text | null | | | Shown in the access editor, e.g. "View purchase orders." |

**Constraints**

- `PRIMARY KEY (id)`
- `UNIQUE (key, portal_type)` — `permissions_key_portal_uq`. One row per key per face.

**Referenced by:** `permission_group_permissions.permission_id`,
`permission_dependencies.permission_id`, `permission_dependencies.depends_on_permission_id`,
`membership_permissions.permission_id`. All cascade on delete.

**Size today:** 165 customer + 118 vendor = 283 rows.

### 4.2 `permission_groups`

**Purpose:** named bundles of permissions and other groups. Two kinds share the table:

- **System groups** (`org_id` NULL): ship in the seed and every org sees them. They mirror the
  product areas (Purchase Orders, Inventory, Receiving & Inspection, …) plus Standard Access, the
  default bundle.
- **Role templates** (`org_id` set): created by an org's owner, seen only by that org. A
  template's name is also the role label members get when it's applied.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `id` | text | not null | `grp_<uuid>` (set by the app) | **PK** | Seed id for system groups, e.g. `grp_customer_iqc_task` |
| `key` | text | not null | | | Slug. System: `<face>-<area>` (`customer-iqc-task`). Templates: `custom-<slug of name>` |
| `name` | text | not null | | | UI label ("Tasks", "IQC Manager") |
| `portal_type` | `portal_type` | not null | | | Face |
| `org_id` | uuid | **null** | | **FK** → `organizations.id`, on delete cascade | NULL = system group; set = that org's template |
| `description` | text | null | | | Help text |

**Constraints**

- `PRIMARY KEY (id)`
- `UNIQUE NULLS NOT DISTINCT (key, portal_type, org_id)` — `permission_groups_key_portal_org_uq`.
  `NULLS NOT DISTINCT` is what makes this work for system groups: normally Postgres treats every
  NULL as different, so two system groups (both `org_id` NULL) could share a key, and the seed's
  upsert would have no single row to target.

**Referenced by:** `permission_group_children.parent_group_id` and `.child_group_id`,
`permission_group_permissions.group_id`, `membership_groups.group_id`. All cascade on delete.

**Size today:** 76 customer + 55 vendor system groups, plus any templates orgs have created.

### 4.3 `permission_group_children`

**Purpose:** the group tree. Each row says "the parent group includes the child group". Holding
the parent means holding everything below it, at any depth. A child can have several parents
(for example a section included by a system area and by a role template).

| Column | Type | Null | Key | Notes |
|---|---|---|---|---|
| `parent_group_id` | text | not null | **PK, FK** → `permission_groups.id`, on delete cascade | The including group |
| `child_group_id` | text | not null | **PK, FK** → `permission_groups.id`, on delete cascade | The included group |

**Constraints and indexes**

- `PRIMARY KEY (parent_group_id, child_group_id)` — no duplicate links.
- `CHECK (parent_group_id <> child_group_id)` — `pgc_no_self_include`. A group can't include
  itself. Longer loops (A → B → A) are rejected by the seed validator and by the template API
  (`GROUP_CYCLE`).
- `INDEX (child_group_id)` — `idx_pgc_child_group`. For walking upward ("which groups include
  this one?"), which the primary key (parent first) can't serve.

### 4.4 `permission_group_permissions`

**Purpose:** the permissions a group holds **directly**. Permissions a group gets through its
child groups are not stored here; they're found by walking the tree. Many groups hold nothing
directly and only include other groups.

| Column | Type | Null | Key | Notes |
|---|---|---|---|---|
| `group_id` | text | not null | **PK, FK** → `permission_groups.id`, on delete cascade | |
| `permission_id` | text | not null | **PK, FK** → `permissions.id`, on delete cascade | |

**Constraints:** `PRIMARY KEY (group_id, permission_id)`.

A permission usually appears twice here: once in its feature group and once in Standard Access.

### 4.5 `permission_dependencies`

**Purpose:** correctness rules between permissions: "`permission_id` is unusable without
`depends_on_permission_id`". Whoever holds the first, from any source, automatically holds the
second. Typically every non-view action depends on its resource's `view`
(`iqc-task:approve` → `iqc-task:view`). Dependencies can chain.

| Column | Type | Null | Key | Notes |
|---|---|---|---|---|
| `permission_id` | text | not null | **PK, FK** → `permissions.id`, on delete cascade | The permission that needs something |
| `depends_on_permission_id` | text | not null | **PK, FK** → `permissions.id`, on delete cascade | What it needs |

**Constraints and indexes**

- `PRIMARY KEY (permission_id, depends_on_permission_id)`
- `CHECK (permission_id <> depends_on_permission_id)` — `pd_no_self_dependency`.
- `INDEX (depends_on_permission_id)` — `idx_pd_depends_on`. For walking backwards ("what
  needs this permission?").
- Both sides must be on the same face, and there must be no loops. Both are checked by the seed
  validator.

Dependencies are **not** groups: a group is how access is organised and handed out, a dependency
is a rule that applies however a permission was granted.

---

## 5. Grant tables

The grant tables say **who holds what**. They store only what an owner picked. Nothing is
expanded or copied: descendants of a held group and dependencies are worked out on every
request.

### 5.1 `membership_groups`

**Purpose:** the groups a member holds. Usually the top-most fully ticked groups, Standard
Access, or a single role template given through an invitation. Because it stores a reference,
editing a group changes the access of everyone who holds it. Applying a template from the access
editor does not add a row for the template: it saves a copy of the template's ticks, which does
not follow later edits to it.

| Column | Type | Null | Key | Notes |
|---|---|---|---|---|
| `membership_id` | uuid | not null | **PK, FK** → `memberships.id`, on delete cascade | |
| `group_id` | text | not null | **PK, FK** → `permission_groups.id`, on delete cascade | A system group or one of the org's templates |

**Constraints:** `PRIMARY KEY (membership_id, group_id)`.

**Written by:** `PUT /members/:id/access`, accepting an
invitation, and ownership transfer (the former owner gets Standard Access).

### 5.2 `membership_permissions`

**Purpose:** single permissions given straight to one member, for exceptions a whole group would
over-serve (`bom:upload` without `bom:delete`).

| Column | Type | Null | Key | Notes |
|---|---|---|---|---|
| `membership_id` | uuid | not null | **PK, FK** → `memberships.id`, on delete cascade | |
| `permission_id` | text | not null | **PK, FK** → `permissions.id`, on delete cascade | |

**Constraints:** `PRIMARY KEY (membership_id, permission_id)`.

**Usually empty.** The access editor sends a fully ticked group as one group id, and leaves out
permissions that are only ticked because something depends on them. A row only appears when an
owner ticks some, but not all, of a group's permissions.

---

## 6. Identity tables the permission system reads

### 6.1 `memberships`

**Purpose:** one person in one org on one face. It's what every grant hangs off, and it carries
the **role label**.

| Column | Type | Null | Default | Key | Notes |
|---|---|---|---|---|---|
| `id` | uuid | not null | random | **PK** | |
| `user_id` | uuid | not null | | **FK** → `users.id`, on delete cascade | |
| `org_id` | uuid | not null | | **FK** → `organizations.id`, on delete cascade | |
| `portal_type` | `portal_type` | not null | | | The face this membership is on |
| `role` | text | not null | `'member'` | | Free-text label: `owner`, `admin`, `member` or anything custom |
| `created_at`, `updated_at` | timestamptz | not null | `now()` | | |

**Constraints and indexes**

- `UNIQUE (user_id, org_id, portal_type)` — `memberships_user_org_portal_uq`. One membership
  per person per org face.
- `CHECK memberships_role_chk` — role is 1 to 50 characters with no surrounding spaces, and the
  built-in names `owner`, `admin`, `member` must be stored lower-case (so `Owner` can never sit
  beside `owner`).
- `UNIQUE INDEX (org_id, portal_type) WHERE role = 'owner'` — `memberships_one_owner_uq`. One
  owner per org face.
- `INDEX (org_id, portal_type)` — `idx_memberships_org_portal`; `INDEX (user_id)` —
  `idx_memberships_user`.

The role grants nothing by itself, with one exception: `owner` skips every permission check.

### 6.2 `users`

**Purpose:** the person. The permission system reads it to find notification recipients
(`email`, `full_name`) and to skip deactivated people (`is_active`).

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | not null | random | **PK** |
| `email` | text | not null | | Unique |
| `cognito_sub` | text | null | | Unique; links to the Cognito identity |
| `password_hash` | text | null | | Unused under Cognito |
| `full_name` | text | null | | |
| `is_active` | boolean | not null | `true` | Inactive users get no notifications |
| `email_verified_at` | timestamptz | null | | |
| `created_at`, `updated_at` | timestamptz | not null | `now()` | |

### 6.3 `organizations`

**Purpose:** the org. In the permission system it only matters as the owner of role templates
(`permission_groups.org_id`) and of memberships. Deleting an org deletes its memberships and
templates, and through them every grant.

---

## 7. `invitations`

**Purpose:** a pending invite. It carries the access the person will get when they accept, so it
belongs to the permission flow even though it isn't in the diagram.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | not null | random | **PK** |
| `org_id` | uuid | not null | | **FK** → `organizations.id`, on delete cascade |
| `email` | text | not null | | Invitee, stored lower-cased |
| `role` | text | not null | | Role label they'll get |
| `group_ids` | text[] | not null | `'{}'` | Groups they'll get |
| `permission_ids` | text[] | not null | `'{}'` | Single permissions they'll get |
| `portal_type` | `portal_type` | not null | `'customer'` | Face of the membership created on accept |
| `token_hash` | text | not null | | Unique; sha256 of the invite token |
| `status` | enum | not null | `'pending'` | `pending`, `accepted` or `revoked` |
| `invited_by_membership_id` | uuid | null | | FK → `memberships.id`, on delete set null |
| `expires_at` | timestamptz | not null | | |
| `accepted_at` | timestamptz | null | | |
| `created_at`, `updated_at` | timestamptz | not null | `now()` | |

**Indexes:** `idx_invitations_org`, `idx_invitations_email`, and a unique index on
`(org_id, email, portal_type)` while `status = 'pending'` (one open invite per person per face).

`group_ids` and `permission_ids` are arrays, so they have **no foreign keys**. The ids are
checked when the invite is created; on accept, any that no longer exist are dropped, and if
nothing is left the person gets Standard Access. On accept they become rows in
`membership_groups` / `membership_permissions`.

---

## 8. What a delete removes

Every foreign key in the permission tables is `ON DELETE CASCADE`, so deleting a row removes
everything that points at it. This is how removing something from the catalogue **revokes** it.

| Deleting | Also removes |
|---|---|
| a `users` row | their memberships, and through those all their grants |
| an `organizations` row | its memberships and role templates, and everything below both |
| a `memberships` row | its `membership_groups` and `membership_permissions` rows |
| a `permissions` row | its `permission_group_permissions`, `permission_dependencies` (both sides) and `membership_permissions` rows |
| a `permission_groups` row | its `permission_group_children` rows (as parent and as child), its `permission_group_permissions` rows and every `membership_groups` row holding it |

The template API refuses to delete a template while anyone holds it (`ROLE_TEMPLATE_IN_USE`), so
the cascade doesn't silently take access away there.

---

## 9. Example: one member's access, row by row

Ravi is a member of org O on the customer face. He was invited with the org's "IQC Manager"
template, so he holds it by reference.

```text
memberships                 m1   user=Ravi   org=O   customer   role='IQC Manager'

membership_groups           m1 → grp_7f3c…                       (IQC Manager)

permission_groups           grp_7f3c…              custom-iqc-manager   IQC Manager             org=O
                            grp_customer_iqc       customer-iqc         Quality Control (IQC)   org=NULL
                            grp_customer_iqc_task  customer-iqc-task    Tasks                   org=NULL

permission_group_children   grp_7f3c…        → grp_customer_iqc
                            grp_customer_iqc → grp_customer_iqc_task

permission_group_permissions
                            grp_customer_iqc_task → perm_customer_iqc_task_view
                            grp_customer_iqc_task → perm_customer_iqc_task_approve

permission_dependencies     perm_customer_iqc_task_approve → perm_customer_iqc_task_view

permissions                 perm_customer_iqc_task_view     iqc-task:view     customer
                            perm_customer_iqc_task_approve  iqc-task:approve  customer
```

Following the diagram's lines from `memberships`:

1. `membership_groups` → Ravi holds `grp_7f3c…`.
2. `permission_group_children` → it includes Quality Control (IQC), which includes Tasks.
3. `permission_group_permissions` → Tasks holds `iqc-task:view` and `iqc-task:approve`. The
   template and Quality Control (IQC) hold nothing directly.
4. `membership_permissions` → nothing for Ravi.
5. `permission_dependencies` → `approve` needs `view`, which he already has.
6. `permissions` → keys on the customer face: `iqc-task:view`, `iqc-task:approve`.

If the owner later adds the Checklists section to the template (one new
`permission_group_children` row), Ravi gets it on his next request, with no change to his own rows.

---

## 10. Migrations

| Migration | Tables affected |
|---|---|
| `0094_add-permission-tables-and-dynamic-roles` | Created all seven permission tables with their keys, checks, foreign keys and the two indexes. Changed `memberships.role` and `invitations.role` from the `role_type` enum to text (default `'member'`) and dropped the enum. Added `invitations.group_ids` and `invitations.permission_ids`. Added a 1–50 character check on the role. |
| `0095_single-owner-and-role-check` | Cleaned existing role text. Where an org face had several owners, kept the oldest and made the rest `admin` with Standard Access (rows in `membership_groups`). Replaced the length check with `memberships_role_chk` and added `memberships_one_owner_uq`. |

No later migration changes these tables. System rows change through the seed, not migrations.

---

## 11. Removed scripts that wrote these tables

These scripts have been removed. Nothing writes the system catalogue rows today; a replacement
is still to be decided. Full behaviour is in
[removed-scripts.md](removed-scripts.md).

| Script | Tables it wrote | How |
|---|---|---|
| `db:seed-permissions` | `permissions`, `permission_groups` (system rows only), `permission_group_children`, `permission_group_permissions`, `permission_dependencies` | One transaction: upsert by id, insert links, then delete system rows and system-owned links no longer in `permission-seed.json`. Never touched role templates or their links. Its deletes cascaded into `membership_groups` and `membership_permissions`, which is how removing something from the file revoked it |
| `db:backfill-permissions` | `membership_groups` | Added the face's `standard-access` group for every non-owner customer or vendor member holding no groups and no inline permissions |
| `sync:permissions` | Through the two above | Edited `permission-seed.json` and route files, then (unless `--no-db`) ran `db:migrate`, `db:seed-permissions` and `db:backfill-permissions` |
| `validate:permissions` | None | Read-only check of routes against the seed and `PERMISSIONS` |
| `lib/route-scan.ts` | None | Route-source scanner shared by `sync:permissions` and `validate:permissions` |

`db:bootstrap` used to run `db:seed-permissions` and `db:backfill-permissions` on a new database;
it no longer does, so a new database starts with these catalogue tables empty.

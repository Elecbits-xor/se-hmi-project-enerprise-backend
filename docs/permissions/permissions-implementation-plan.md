# Permissions Implementation Plan

Rolls out the permission model described in `docs/permissions/permission-approach-architecture.md`: groups, group hierarchy, permission dependencies, inline permissions, and **dynamic role names**. The data comes from the generated files in `docs/permissions/`.

## Files in `docs/permissions/` (backend repo)

| File | Purpose |
|---|---|
| `permission-approach-architecture.md` | The model. It is the source of truth for tables, resolution, APIs and rules. |
| `permissions-implementation-plan.md` | This file: what to build, in which order, and in which files. |
| `permission-hierarchy.customer.json` | Customer hierarchy response and tree |
| `permission-hierarchy.vendor.json` | Vendor hierarchy response and tree |
| `permission-seed.json` | Flat seed rows for the permission tables |
| `route-permission-map.md` | Every in-scope route mapped to its permission key |
| `report.md` | How the data was generated, what was excluded, and judgment calls |

Copy this plan into the frontend repo at `docs/permissions/` as well.

## Where we start

| Area | Today |
|---|---|
| Backend gate | `loadMembership` + `requireRole('owner')` in `src/middleware/authorize.ts`. There is no permission check. |
| Roles | `role_type` enum `member / admin / owner` on `memberships` and `invitations`. `ROLES` and `INVITABLE_ROLES` are used in Zod schemas. |
| Adding members | Owner invites with `member` or `admin`, and accepting the invite creates the membership. |
| Permission tables | None |
| Owner-only routes | 20 route files use `requireRole('owner')`. A few services and controllers also check for owner. |
| Frontend gate | 19 components check `role === 'owner'`. The sidebar and account menu use `requiresOwner`. The role picker uses the fixed `MEMBER_ROLES`. |
| Generated data | 163 permissions, 79 groups, 45 group links, 102 dependencies, 208 routes |

## Key decisions

1. **Role names are free text.** The owner types any role name when inviting or editing a member. The role name is a label only and never grants access.
2. **`owner` is the one reserved role.** Owners bypass every check. Making someone owner is a separate action, and the last-owner guard stays.
3. **Access is picked when inviting.** The invite stores the role name plus the chosen groups and permissions. If none are picked, the member gets `Standard Access`.
4. **Permissions are unique on `(key, portal_type)`.**
5. **Safe rollout.** `PERMISSIONS_MODE` moves from `off` to `shadow` (log denials only) to `enforce`.
6. **Keep today's access.** Existing `member` and `admin` users keep their role text as a label and get `Standard Access`.
7. **Owner-only management.** Only owners can invite, rename roles and change access.
8. **Org-scoped endpoints** live under `/api/v1/{customer|vendor}/orgs/:orgId/...`.

---

## Backend steps

### Step 1: Schema and migration

| Change | Where |
|---|---|
| New tables: `permissions`, `permission_groups`, `permission_group_children`, `permission_group_permissions`, `permission_dependencies`, `membership_groups`, `membership_permissions` | `src/db/schema/permissions.ts`, exported from `src/db/schema/index.ts` |
| `memberships.role`: enum to `text`, default `'member'`, check that the length is 1 to 50 | `src/db/schema/identity.ts` |
| `invitations.role`: enum to `text`. Add `group_ids text[]` and `permission_ids text[]`, both defaulting to `{}`. | `src/db/schema/invitations.ts` |
| Remove the `roleType` pg enum | `src/db/schema/enums.ts` |
| Generate the migration (casts with `USING role::text`, then drops `role_type`) | `npm run db:generate` produces `migrations/0090_*.sql` |

### Step 2: Seed data

| Change | Where |
|---|---|
| Copy the JSON files | `src/features/permissions/seed/` |
| Validator | `scripts/validate-permission-hierarchy.ts` (restore it if missing) |
| Idempotent seed: upsert by ID, remove system rows that are no longer in the file, never touch custom groups | `src/scripts/seed-permissions.ts`, plus `"db:seed-permissions"` in `package.json` |

### Step 3: Resolver and middleware (shadow)

| Change | Where |
|---|---|
| Recursive CTE that resolves effective keys | `src/features/permissions/permissions.repository.ts` |
| `resolveEffectivePermissions(membershipId, portalType)` | `permissions.service.ts` |
| `checkPermission(key)`: owner bypass, per-request cache, behaviour follows `PERMISSIONS_MODE` | `src/middleware/authorize.ts` |
| `permissions?: Set<string>` on the membership context | `src/shared/types/*` |
| `PERMISSIONS_MODE` | `src/config/env.ts`, `.env.example` |
| Typed `PERMISSIONS` constants and a startup check that each exists in the DB | `src/features/permissions/permissions.constants.ts`, `permissions.startup.ts` |

### Step 4: Dynamic role names

| Change | Where |
|---|---|
| Replace the `ROLES` enum type with `RoleName = string`, `OWNER_ROLE = 'owner'` and `isOwner()`. Remove `INVITABLE_ROLES`. | `src/shared/constants/constants.ts` |
| `roleNameSchema`: trim, collapse spaces, 1 to 50 chars, reject `owner` in any case | `src/shared/zod.ts` or `src/features/members/members.schema.ts` |
| Invite body becomes `{ email, role: roleNameSchema, groupIds?, permissionIds? }` | `invitations.schema.ts`, `invitations.service.ts`, `invitations.repository.ts` |
| On accept, in one transaction: create the membership with the role text, then add `membership_groups` and `membership_permissions` from the invite. IDs are re-validated; if there are none, use `Standard Access`. | `invitations.service.ts`, `invitations.repository.ts` |
| `PATCH /members/:membershipId { role }` renames the role (never to `owner`). New `POST /members/:membershipId/owner` makes someone owner. Last-owner guard unchanged. | `members.routes.ts`, `members.schema.ts`, `members.service.ts`, `members.repository.ts` |
| `GET /orgs/:orgId/roles`: distinct role names in use, for suggestions | `members.routes.ts` (owner only) |
| Response schemas: `z.enum(ROLES)` becomes `z.string()` | `me.schema.ts`, `members.schema.ts`, `invitations.schema.ts`, `organizations.schema.ts`, `auth.schema.ts`, `org-invites.schema.ts` |
| `requireRole('owner')` becomes `requireOwner`. Replace the `Role` type in `requireRole`. | `src/middleware/authorize.ts` and its callers |
| Swagger updates | `members.docs.ts`, `invitations.docs.ts` |

### Step 5: Permission APIs

| Endpoint | Gate |
|---|---|
| `GET /orgs/:orgId/permissions/hierarchy` | any member |
| `GET /orgs/:orgId/permissions/me` returns `{ isOwner, role, permissions[] }` | any member |
| `GET` and `PUT /orgs/:orgId/members/:membershipId/access` with `{ groupIds, permissionIds }` | owner |
| `GET /orgs/:orgId/members/:membershipId/effective-permissions` | owner |

| Change | Where |
|---|---|
| Feature module: routes, controller, service, repository, schema, dto, docs | `src/features/permissions/` |
| Write validation: portal, org scope, IDs exist, transaction | `permissions.service.ts` |
| Mount on both trees | `src/routes/customer/index.ts`, `src/routes/vendor/index.ts` |

### Step 6: Wire keys into routes

| Change | Where |
|---|---|
| Add `checkPermission(KEY)` to every in-scope route in `route-permission-map.md` | `src/features/**/*.routes.ts` |
| Replace `requireRole('owner')` / `requireOwner` with the mapped key. Member, invite, role and access management stay `requireOwner`. | the 20 owner-gated route files |
| Review owner checks inside services and controllers | `org-invites.service.ts`, `members.controller.ts`, `organizations.controller.ts`, `invitations.controller.ts` |
| Validator fails if a route has zero or more than one check, or if the key differs from the map | `scripts/validate-permission-hierarchy.ts` |

### Step 7: Backfill

| Change | Where |
|---|---|
| `Standard Access` system group per portal: all permissions except those on routes that were owner-only | seed |
| Assign it to existing non-owner memberships. Role text stays (`member`, `admin`). | `src/scripts/backfill-permissions.ts` |
| Pending invitations with no access get `Standard Access` on accept | `invitations.service.ts` |

### Step 8: Enforce

| Change | Where |
|---|---|
| Run in `shadow`, review the logs, then switch to `enforce` | env |
| Remove dead `requireRole` code and update the old role and permission docs (`report.md` §5) | `authorize.ts`, `docs/` |

---

## Frontend steps

### Step 1: API layer

| Change | Where |
|---|---|
| Permission types (hierarchy, me, access, effective) | `src/types/services/api/permissions.api.type.ts` |
| Permission API service | `src/services/api/permissions.api.service.ts` |
| `PERMISSIONS` key constants | `src/constants/Common/permissions/permissions.constants.ts` |
| Role becomes `string`; invite body becomes `{ email, role, groupIds?, permissionIds? }`; roles list type | `auth.api.type.ts`, `members.api.type.ts`, `invitations.api.type.ts`, `members.api.service.ts`, `invitations.api.service.ts` |

### Step 2: Permission state

| Change | Where |
|---|---|
| `useMyPermissions()` keyed by portal and org, refetched on org switch | `src/hooks/Common/permissions/query/useMyPermissions.ts` |
| `useCan(key \| key[])`: owner returns true, otherwise any-of | `src/hooks/Common/permissions/useCan.ts` |
| `<Can>` wrapper | `src/components/Common/Permissions/Can.component.tsx` |

### Step 3: Dynamic role names

| Change | Where |
|---|---|
| Remove the fixed `MEMBER_ROLES`, `MEMBER_ROLE_META` and `MEMBER_ROLE_OPTIONS`. Keep only an owner badge. | `src/constants/Common/members/members.constants.ts`, `invitations.constants.ts` |
| `RoleNameField`: free-text input with suggestions from `GET /roles`, validated with the same rules | `src/components/Common/Members/RoleNameField.component.tsx`, `src/hooks/Common/members/query/useOrgRoles.ts` |
| Invite dialog: email, role name, and an optional "Access" step (tree from frontend step 5) | `InviteMemberDialog.component.tsx`, `InvitationsManager.component.tsx` |
| Member row: show the role name, inline rename, and a separate "Make owner" action with confirm | `MembersTable.component.tsx`, `MembersManager.component.tsx` |
| Role filter built from roles in use | `members.data.ts` |

### Step 4: Replace owner checks

| Change | Where |
|---|---|
| `role === 'owner'` becomes `useCan('<key>')` | the 19 components |
| `requiresOwner` becomes `requiresPermission?: string \| string[]` (Team stays owner-only) | sidebar, account menu and search constants, types and components |
| Page guard | `src/providers/PermissionRoute.guard.tsx`, `AppRoutes.tsx` |
| Toast on 403 `PERMISSION_DENIED` | `src/utils/axiosInstance.ts` |

### Step 5: Member access editor

| Change | Where |
|---|---|
| `PermissionTree`: expand/collapse, tri-state checkboxes, locked dependencies, search | `src/components/Common/Members/access/PermissionTree.component.tsx` |
| Access dialog for existing members (GET/PUT access) | `MemberAccessDialog.component.tsx` |
| "Why does this user have access?" | `EffectivePermissions.component.tsx` |
| Reuse the tree in the invite dialog | `InviteMemberDialog.component.tsx` |
| Hooks | `src/hooks/Common/members/query/useMemberAccess.ts` |

Save rules: send the smallest set of fully checked groups, plus checked permissions they don't cover. Dependencies are never sent. No em dashes in UI strings.

---

## Rollout order

```text
BE 1-5  →  FE 1-3  →  BE 6-7 (shadow)  →  FE 4-5  →  BE 8 (enforce)
```

## Done when

- The backend typecheck and validator pass, and every in-scope route has exactly one key.
- An owner can invite someone as "Procurement Lead" with chosen groups, and the member gets exactly that access.
- Renaming a role changes nothing about access, and `owner` can't be typed as a role name.
- Running in shadow mode shows no unexpected denials for backfilled users.

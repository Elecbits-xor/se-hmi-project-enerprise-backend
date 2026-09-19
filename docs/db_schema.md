# XOR for Enterprise — Base Database Schema

PostgreSQL. This is the **base architecture only** — the foundation you set up first.
It contains identity, tenancy, the dynamic permission system, the customer↔vendor
relationship layer, and audit. Business/feature tables (projects, quotations, purchase
orders, work orders, notifications, etc.) are intentionally **not** here; they get added
later on top of this base without changing any of it.

The schema is organized in three layers:

1. **Identity & tenancy** — who the people and companies are, and how they belong.
2. **Permissions** — a fully dynamic, module-based access system.
3. **Relationships & audit** — how customer and vendor orgs connect, and who-did-what.

Guiding principle: **structure is fixed, data is dynamic.** Modules, actions, role
defaults, overrides, and relationships are all rows you insert — never schema you alter.
New functionality is added as new tables that *reference* this base, never as a rewrite
of it.

---

## Conventions

- Primary keys are `uuid` via `gen_random_uuid()`.
- Every table carries `created_at` / `updated_at` as `timestamptz`.
- Prefer **status enums + soft state changes** over hard `DELETE` so history and audit survive.
- Enums that are part of the *structure* (portal, role) are PG enums. Enums that are *data the product manages* (modules, actions) are tables.

```sql
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE portal_type        AS ENUM ('customer', 'vendor', 'platform');
CREATE TYPE role_type          AS ENUM ('member', 'admin', 'super_admin');
CREATE TYPE membership_status  AS ENUM ('active', 'invited', 'suspended');
```

---

# LAYER 1 — IDENTITY & TENANCY

## 1. `organizations`

**What it is.** One row per company on the platform — Paytm, Bolt Electronics, Elecbits.

**Why it exists.** It's the tenant boundary. Almost everything in the system is owned by, or scoped to, an org. It's the anchor that memberships, relationships, and permissions hang from.

**The key design decision.** An org is **not** inherently "a customer" or "a vendor." A company can buy and sell at the same time, so customer-ness and vendor-ness are *not* labels stored on the org. They are **derived from which portals the org has memberships on**. We cache that derivation in two boolean flags purely for fast directory queries — but the source of truth is always the memberships. This is what lets one org wear both faces without the schema fighting us later.

`is_platform_owner` is the single flag that marks Elecbits. It's how the authorization layer recognizes god-mode without any special-case table.

```sql
CREATE TABLE organizations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL,
  slug                  text NOT NULL UNIQUE,          -- normalized name; dedupe key on signup
  is_platform_owner     boolean NOT NULL DEFAULT false,-- true only for Elecbits
  is_customer_capable   boolean NOT NULL DEFAULT false,-- derived cache from memberships
  is_vendor_capable     boolean NOT NULL DEFAULT false,-- derived cache from memberships
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);
```

> `slug` is the normalized (lowercased, trimmed) org name. Signup dedupe keys off `slug` so "Paytm" and "paytm" resolve to the same org. The capability flags flip whenever a membership is created/removed: the org's first `portal='vendor'` membership sets `is_vendor_capable = true`, etc.

---

## 2. `users`

**What it is.** One row per human, identified globally by email.

**Why it exists.** A person is a single identity regardless of how many companies or portals they touch. Login is global: you authenticate once as a user, then act through one of your memberships. This is what makes "one human who is a customer in Org A and a vendor in Org B" work without duplicate accounts. If someone signs up with an email that already exists, attach a new membership to the existing user rather than create a duplicate.

**Why it has no org or role columns.** Deliberately. A user is portal-agnostic and org-agnostic on its own. *Belonging* lives entirely in `memberships`. Keeping the user clean is what allows the same person to hold many memberships across the platform.

> Note on Case 1 (super admin directly creates a member): the super admin creates this `users` row with a `password_hash` they set, then a `memberships` row — no invite link involved. Force a password reset on first login.

```sql
CREATE TABLE users (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email             text NOT NULL UNIQUE,    -- global login identity
  password_hash     text,                    -- null if SSO-only
  full_name         text,
  is_active         boolean NOT NULL DEFAULT true,
  must_reset_password boolean NOT NULL DEFAULT false, -- true when super admin set a temp password
  email_verified_at timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now()
);
```

---

## 3. `memberships`

**What it is.** The link between a user and an org, on a specific portal, with a specific role. The single most important table in the schema.

**Why it exists.** It expresses three things at once that must never be conflated:
- **Which company** you belong to (`org_id`)
- **Which face** of that company you are (`portal` — customer, vendor, or platform)
- **What rank** you hold there (`role` — member, admin, super_admin)

Because `portal` lives here and not on the org, one org can have customer-side and vendor-side memberships simultaneously — that's the whole mechanism behind a company that both buys and sells. It's also what makes notification/alert scoping automatic: "notify the customer-side admins" is just a query filtered by `portal='customer'`, so vendor-side people are never wrongly pulled in.

**Why role lives here, not on the user.** The same human can be a super_admin in one org and a plain member in another. Rank is a property of the *membership*, not the person.

**First-super-admin rule** (application logic): on signup, if no active super_admin exists for that `(org_id, portal)`, the new member becomes super_admin; otherwise they're a member.

**Last-super-admin protection** (application logic): you cannot remove or suspend the last active super_admin of an `(org_id, portal)` — they must promote someone first. Multiple super_admins are allowed, so a super_admin can promote a backup and even step down.

```sql
CREATE TABLE memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  portal      portal_type NOT NULL,
  role        role_type NOT NULL DEFAULT 'member',
  status      membership_status NOT NULL DEFAULT 'active',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, org_id, portal)              -- one membership per user per org per face
);

CREATE INDEX idx_memberships_org_portal ON memberships(org_id, portal);
CREATE INDEX idx_memberships_user        ON memberships(user_id);
```

> `UNIQUE (user_id, org_id, portal)` means a user can be *both* customer-side and vendor-side in the same org (two rows, different portal), but only one membership per face. Elecbits members use `portal='platform'`.

---

# LAYER 2 — PERMISSIONS (fully dynamic)

Two **catalog** tables (what *exists*) and two **grant** tables (who *gets* what). Nothing here is hardcoded; adding a module, an action, or a default is an insert.

## 4. `modules`

> **Superseded.** Sections 4–7 (`modules`, `module_actions`, `role_permissions`, `membership_permission_overrides`, the `full_access` wildcard and the `role_type` enum) describe a design that never shipped. Permissions are `resource:action` keys filed in a group hierarchy with dependencies, granted per membership through groups and inline grants; roles are free-text labels and only `owner` carries meaning. See `docs/permissions/permission-approach-architecture.md` (model) and `docs/permissions/route-permission-map.md` (which key gates which route). Kept for history.

**What it is.** The functional areas of the product — Component Sourcing, PCB Fabrication, PCB Assembly, Box Build, and any future ones.

**Why it exists.** Permissions are scoped per module. Storing modules as rows rather than hardcoding them means adding "Box Build" or any new module later is a single insert — no schema change, no deploy. First half of what makes the permission system future-proof.

```sql
CREATE TABLE modules (
  key         text PRIMARY KEY,          -- 'component_sourcing', 'pcb_fabrication', 'box_build'
  name        text NOT NULL,             -- 'Component Sourcing'
  sort_order  int NOT NULL DEFAULT 0,    -- display order in the matrix UI
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);
```

---

## 5. `module_actions`

**What it is.** The actions available *within* a module — the columns of your permission matrix. The common ones (view, create, edit, delete, approve, view_own, view_all, full_access) apply to every module; the extras (import_bom, send_rfq_multi, generate_dpr…) belong to specific modules.

**Why it exists.** Different modules have different capabilities. Defining actions per module — as data — means each module can have its own action list, and you can add a new action to any module without touching code. Second half of the dynamic permission design.

**The `full_access` action is special.** The resolver treats it as a **wildcard** for its module: granting `full_access` on Component Sourcing means the person can do every action in Component Sourcing, present or future, without enumerating them. `is_extra` distinguishes the standard grid columns from the "More Permission Categories" list.

```sql
CREATE TABLE module_actions (
  module_key  text NOT NULL REFERENCES modules(key) ON DELETE CASCADE,
  action_key  text NOT NULL,             -- 'full_access','view','create','edit','delete',
                                         -- 'approve','view_own','view_all','import_bom', ...
  label       text NOT NULL,             -- human label, e.g. 'Import BOM (Excel/CSV/ERP)'
  is_extra    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (module_key, action_key)
);
```

> A **permission** is the pair `(module_key, action_key)` — e.g. `component_sourcing : delete`. That pair is the unit everything below references.

---

## 6. `role_permissions`

**What it is.** The **default** permission set for each role, per portal. The baseline template.

**Why it exists.** You don't want to assign permissions one person at a time. This table says, once, "any customer-side member can view and create in Component Sourcing; any admin gets full_access." Every member then *inherits* their role's rows automatically — a new member needs zero per-person setup to be useful. One row here covers everyone of that role.

**How rows get there.** You seed them in a migration at build time (same as seeding modules). They can also be edited later via an admin screen. They are not auto-generated — they exist because someone deliberately set the baseline.

**super_admin** is special-cased in the resolver to hold everything, so you don't have to enumerate its rows (you may if you prefer explicitness).

```sql
CREATE TABLE role_permissions (
  role        role_type   NOT NULL,
  portal      portal_type NOT NULL,
  module_key  text        NOT NULL,
  action_key  text        NOT NULL,
  PRIMARY KEY (role, portal, module_key, action_key),
  FOREIGN KEY (module_key, action_key)
    REFERENCES module_actions(module_key, action_key) ON DELETE CASCADE
);
```

---

## 7. `membership_permission_overrides`

**What it is.** Per-person exceptions to the role baseline. Each row tunes one specific member up (grant) or down (revoke) on one permission.

**Why it exists.** This is the "super admin decides what each member can do" layer. Roles give the group its default; this table holds only the *differences* for an individual. A super admin can grant a plain member delete rights in one module, or revoke a permission their role would normally include. Because each permission is a separate row, a member can hold any number of overrides — no limit on how many permissions a person can have.

**Resolution order** — the rule the entire authorization layer obeys:

```
1. Elecbits platform member (org.is_platform_owner && portal='platform')  -> ALLOW everything, any org
2. role == 'super_admin'                                                  -> ALLOW everything (own org)
3. explicit override on exact (module, action)                            -> use its effect (grant/revoke)
4. override or role-default of full_access on that module                 -> ALLOW (wildcard)
5. role default for that exact (module, action)                           -> ALLOW
6. otherwise                                                              -> DENY
```

The exact-action override is checked *before* the full_access wildcard, so a super admin can grant someone full access to a module yet still revoke one specific action. Final access = role baseline, **plus** the member's grants, **minus** the member's revokes.

```sql
CREATE TYPE override_effect AS ENUM ('grant', 'revoke');

CREATE TABLE membership_permission_overrides (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  module_key    text NOT NULL,
  action_key    text NOT NULL,
  effect        override_effect NOT NULL,
  granted_by    uuid REFERENCES memberships(id) ON DELETE SET NULL,  -- audit: who set it
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (membership_id, module_key, action_key),
  FOREIGN KEY (module_key, action_key)
    REFERENCES module_actions(module_key, action_key) ON DELETE CASCADE
);
```

---

# LAYER 3 — RELATIONSHIPS & AUDIT

## 8. `org_relationships`

**What it is.** The business link between a customer org and a vendor org. Many-to-many: one customer has many vendors, one vendor has many customers.

**Why it exists.** Membership says "this user belongs to this org" — it says nothing about which *other* companies an org does business with. That cross-company link has nowhere else to live. This table is the only place that records "Paytm (as customer) works with Bolt (as vendor)," and it's what scopes all shared-data visibility once feature tables are added. Because customers and vendors are different companies, `customer_org_id` and `vendor_org_id` point to two different orgs.

**Two ways a link forms:**

- **Both already registered (directory + confirm).** One side picks the other from the directory → row with `status='pending'`. The other side's super_admin/admin gets an email and must **confirm** → `status='active'` (or reject). `initiated_by_portal` records who started it, so the *other* side is the confirmer.
- **New counterparty via onboarding link (auto-active).** The customer generates a signup link carrying its org id (see `relationship_invite_links`). When the new vendor signs up through it, a relationship is created **directly as `active`** — no acceptance needed. `initiated_by_portal` still records the initiator.

Either side can later remove an active link → `status='removed'`. An org can't link to itself — enforced by the CHECK — but an org being both customer- and vendor-capable is fine (those are links to *other* orgs).

```sql
CREATE TYPE relationship_status AS ENUM ('pending', 'active', 'rejected', 'removed');

CREATE TABLE org_relationships (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_org_id       uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  vendor_org_id         uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  status                relationship_status NOT NULL DEFAULT 'pending',
  initiated_by_portal   portal_type NOT NULL,
  confirmed_by          uuid REFERENCES memberships(id) ON DELETE SET NULL,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (customer_org_id, vendor_org_id),
  CHECK (customer_org_id <> vendor_org_id)
);

CREATE INDEX idx_rel_customer ON org_relationships(customer_org_id, status);
CREATE INDEX idx_rel_vendor   ON org_relationships(vendor_org_id, status);
```

---

## 9. `relationship_invite_links`

**What it is.** A shareable signup link an org generates to onboard a brand-new counterparty (e.g. a customer onboarding a vendor that isn't on the platform yet).

**Why it exists.** This is the case where the counterparty does **not** exist yet, so there's nothing to pick from a directory and no email to send a per-person invite to. The org generates a link containing a token; the token resolves to the **inviting org**. When someone signs up through that link, they create their **own new org** (their company) on the portal specified, and the system **auto-creates an active `org_relationships` row** between the new org and the inviting org — no acceptance step. The inviting org's super admins are then notified.

This is distinct from `org_relationships` (which links two *existing* orgs and usually needs confirmation) — here the link both triggers a fresh signup *and* establishes the relationship in one motion.

**Key fields:**
- `inviting_org_id` — the org that owns the link and becomes the counterparty in the auto-created relationship.
- `invitee_portal` — which portal the *new* org signs up on. Customer onboarding a vendor → `'vendor'`; vendor onboarding a customer → `'customer'`. This also tells the system which side of the new relationship each org takes.
- `token` — goes in the link's query param (store hashed); resolves back to this row.
- `max_uses` / `use_count` / `expires_at` — control reuse and lifetime. Null `max_uses`/`expires_at` = unlimited / never expires.

```sql
CREATE TABLE relationship_invite_links (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inviting_org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  invitee_portal      portal_type NOT NULL,        -- portal the NEW org signs up on ('vendor' | 'customer')
  token               text NOT NULL UNIQUE,        -- store hashed; carried in link query param
  created_by          uuid REFERENCES memberships(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'active', -- 'active' | 'disabled'
  max_uses            int,                          -- null = unlimited
  use_count           int NOT NULL DEFAULT 0,
  expires_at          timestamptz,                  -- null = never expires
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_rel_links_org ON relationship_invite_links(inviting_org_id, status);
```

**Signup-via-link flow (customer onboarding a new vendor):**
1. Paytm super admin generates a link → row with `inviting_org_id = Paytm`, `invitee_portal = 'vendor'`. Link is `…/signup?rel_token=<token>`.
2. Bolt opens it and signs up → creates **new org Bolt** + user + vendor-side **super_admin** membership.
3. Token resolves to Paytm, so the system auto-creates `org_relationships` with `customer_org_id = Paytm`, `vendor_org_id = Bolt`, `status = 'active'`, `initiated_by_portal = 'customer'`.
4. Paytm's customer-side super admins are notified (email + in-app once that feature exists).
5. `use_count++`; if it exceeds `max_uses` or is past `expires_at`, the link stops working.

Reverse direction (vendor onboarding a new customer): `inviting_org_id = vendor`, `invitee_portal = 'customer'`, and the auto-created relationship flips which org is customer vs vendor.

> Cases that do **not** use this table: a super admin directly creating a teammate with email+password (that's a direct `users` + `memberships` write, no link), and linking two *already-registered* orgs (that's `org_relationships` pending→confirm).

---

## 10. `audit_log`

**What it is.** An append-only record of every consequential action.

**Why it exists.** For a B2B enterprise product, "who did what" is mandatory — especially for Elecbits' god-mode actions on customer/vendor orgs, which must be transparent rather than silent. Log permission changes, role changes, relationship add/remove, link generation, member creation, and every platform act-as. The `diff jsonb` captures before/after so you can reconstruct exactly what changed.

```sql
CREATE TABLE audit_log (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_membership_id uuid REFERENCES memberships(id) ON DELETE SET NULL,
  actor_user_id       uuid REFERENCES users(id) ON DELETE SET NULL,  -- survives membership deletion
  org_id              uuid REFERENCES organizations(id) ON DELETE SET NULL,  -- org acted upon
  action              text NOT NULL,            -- 'permission.grant','role.change','relationship.remove', ...
  target_type         text NOT NULL,            -- 'membership','org_relationship','invite_link', ...
  target_id           uuid,
  diff                jsonb NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_audit_org   ON audit_log(org_id, created_at);
CREATE INDEX idx_audit_actor ON audit_log(actor_user_id, created_at);
```

> We store both `actor_membership_id` and `actor_user_id`. The membership tells you the org/portal/role they acted as; the user ID survives even if that membership is later deleted, so the trail is never lost.

---

# Why this base is extensible

- **Identity is decoupled from rank and from belonging.** Users hold no org/role; memberships hold those. New portals, new org capabilities, or a person being in many orgs need no change to the base.
- **Permissions are pure data.** Modules, actions, role defaults, and overrides are rows. Any new feature = a new module + actions inserted, then referenced by new feature tables. The resolver never changes.
- **Feature tables slot in on top.** When you add projects, quotations, purchase orders, work orders, notifications, etc., each follows one pattern: an `owner_org_id` (and, for shared objects, both customer/vendor org IDs), a `created_by` membership, a status enum, and gating by a module in the permission layer. None of that touches Layers 1–3.
- **Relationships and visibility are orthogonal to permissions.** The relationship decides *what data crosses between two orgs*; each org's own permission system decides *which of its people see that data*. Two independent gates — evolve either without disturbing the other.
- **Soft-state + audit everywhere.** Status enums and the audit log mean you add history and traceability to new features for free by following the same convention.

## Table summary

| # | Table | Layer | Purpose |
|---|---|---|---|
| 1 | organizations | Identity | The company / tenant |
| 2 | users | Identity | The global human |
| 3 | memberships | Identity | User ↔ org ↔ portal ↔ role (the core) |
| 4 | modules | Permissions | Functional areas (dynamic) |
| 5 | module_actions | Permissions | Actions per module (dynamic) |
| 6 | role_permissions | Permissions | Default permissions per role |
| 7 | membership_permission_overrides | Permissions | Per-person grants/revokes |
| 8 | org_relationships | Relationships | Customer ↔ vendor business link |
| 9 | relationship_invite_links | Relationships | Signup link that onboards a new counterparty + auto-links |
| 10 | audit_log | Audit | Who-did-what, incl. Elecbits act-as |

## Added later (not in this base)

Projects, project–vendor invites, quotations, purchase orders, work orders, NCRs, BOMs, notifications, and other feature tables. Each is built on top of the base using the patterns above — no changes to the ten tables here.
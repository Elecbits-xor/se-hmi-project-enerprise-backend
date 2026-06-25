-- =============================================================================
-- 0001_init — XOR for Enterprise base schema (Layers 1–3)
--
-- Source of truth for the base architecture. Hand-written raw SQL so it stays
-- ORM-agnostic: the migration runner uses plain `pg`, and swapping the ORM
-- never touches this file. Idempotent where practical (IF NOT EXISTS).
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- --- Structural enums --------------------------------------------------------
DO $$ BEGIN
  CREATE TYPE portal_type AS ENUM ('customer', 'vendor', 'platform');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE role_type AS ENUM ('member', 'admin', 'super_admin');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE membership_status AS ENUM ('active', 'invited', 'suspended');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE override_effect AS ENUM ('grant', 'revoke');
EXCEPTION WHEN duplicate_object THEN null; END $$;

DO $$ BEGIN
  CREATE TYPE relationship_status AS ENUM ('pending', 'active', 'rejected', 'removed');
EXCEPTION WHEN duplicate_object THEN null; END $$;

-- =============================================================================
-- LAYER 1 — IDENTITY & TENANCY
-- =============================================================================

-- 1. organizations
CREATE TABLE IF NOT EXISTS organizations (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name                  text NOT NULL,
  slug                  text NOT NULL UNIQUE,
  is_platform_owner     boolean NOT NULL DEFAULT false,
  is_customer_capable   boolean NOT NULL DEFAULT false,
  is_vendor_capable     boolean NOT NULL DEFAULT false,
  created_at            timestamptz NOT NULL DEFAULT now(),
  updated_at            timestamptz NOT NULL DEFAULT now()
);

-- 2. users
CREATE TABLE IF NOT EXISTS users (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email               text NOT NULL UNIQUE,
  password_hash       text,
  full_name           text,
  is_active           boolean NOT NULL DEFAULT true,
  must_reset_password boolean NOT NULL DEFAULT false,
  email_verified_at   timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);

-- 3. memberships
CREATE TABLE IF NOT EXISTS memberships (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  portal      portal_type NOT NULL,
  role        role_type NOT NULL DEFAULT 'member',
  status      membership_status NOT NULL DEFAULT 'active',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, org_id, portal)
);

CREATE INDEX IF NOT EXISTS idx_memberships_org_portal ON memberships(org_id, portal);
CREATE INDEX IF NOT EXISTS idx_memberships_user        ON memberships(user_id);

-- =============================================================================
-- LAYER 2 — PERMISSIONS (fully dynamic)
-- =============================================================================

-- 4. modules
CREATE TABLE IF NOT EXISTS modules (
  key         text PRIMARY KEY,
  name        text NOT NULL,
  sort_order  int NOT NULL DEFAULT 0,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- 5. module_actions
CREATE TABLE IF NOT EXISTS module_actions (
  module_key  text NOT NULL REFERENCES modules(key) ON DELETE CASCADE,
  action_key  text NOT NULL,
  label       text NOT NULL,
  is_extra    boolean NOT NULL DEFAULT false,
  PRIMARY KEY (module_key, action_key)
);

-- 6. role_permissions
CREATE TABLE IF NOT EXISTS role_permissions (
  role        role_type   NOT NULL,
  portal      portal_type NOT NULL,
  module_key  text        NOT NULL,
  action_key  text        NOT NULL,
  PRIMARY KEY (role, portal, module_key, action_key),
  FOREIGN KEY (module_key, action_key)
    REFERENCES module_actions(module_key, action_key) ON DELETE CASCADE
);

-- 7. membership_permission_overrides
CREATE TABLE IF NOT EXISTS membership_permission_overrides (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  membership_id uuid NOT NULL REFERENCES memberships(id) ON DELETE CASCADE,
  module_key    text NOT NULL,
  action_key    text NOT NULL,
  effect        override_effect NOT NULL,
  granted_by    uuid REFERENCES memberships(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (membership_id, module_key, action_key),
  FOREIGN KEY (module_key, action_key)
    REFERENCES module_actions(module_key, action_key) ON DELETE CASCADE
);

-- =============================================================================
-- LAYER 3 — RELATIONSHIPS & AUDIT
-- =============================================================================

-- 8. org_relationships
CREATE TABLE IF NOT EXISTS org_relationships (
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

CREATE INDEX IF NOT EXISTS idx_rel_customer ON org_relationships(customer_org_id, status);
CREATE INDEX IF NOT EXISTS idx_rel_vendor   ON org_relationships(vendor_org_id, status);

-- 9. relationship_invite_links
CREATE TABLE IF NOT EXISTS relationship_invite_links (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inviting_org_id     uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  invitee_portal      portal_type NOT NULL,
  token               text NOT NULL UNIQUE,
  created_by          uuid REFERENCES memberships(id) ON DELETE SET NULL,
  status              text NOT NULL DEFAULT 'active',
  max_uses            int,
  use_count           int NOT NULL DEFAULT 0,
  expires_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_rel_links_org ON relationship_invite_links(inviting_org_id, status);

-- 10. audit_log
CREATE TABLE IF NOT EXISTS audit_log (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_membership_id uuid REFERENCES memberships(id) ON DELETE SET NULL,
  actor_user_id       uuid REFERENCES users(id) ON DELETE SET NULL,
  org_id              uuid REFERENCES organizations(id) ON DELETE SET NULL,
  action              text NOT NULL,
  target_type         text NOT NULL,
  target_id           uuid,
  diff                jsonb NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_org   ON audit_log(org_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_actor ON audit_log(actor_user_id, created_at);

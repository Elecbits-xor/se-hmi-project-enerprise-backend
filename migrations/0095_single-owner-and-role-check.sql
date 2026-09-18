-- Hand-written. `drizzle-kit generate` also re-emitted the IQC tables (0090–0093 shipped
-- without snapshots), so only the memberships changes are kept here; 0095_snapshot.json is the
-- regenerated, complete schema.
--
-- memberships.role stays TEXT: `owner`, `admin`, `member`, or any custom label. Two rules are
-- added: built-in names are stored lower-case, and each org face has at most one owner.

-- 1. Normalise existing data so the new check can be added.
--    Trim and collapse whitespace; lower-case any spelling of a built-in name ('Member' was
--    the app's previous default role name).
UPDATE "memberships"
   SET "role" = regexp_replace(btrim("role"), '\s+', ' ', 'g')
 WHERE "role" <> regexp_replace(btrim("role"), '\s+', ' ', 'g');--> statement-breakpoint
UPDATE "memberships"
   SET "role" = lower("role")
 WHERE lower("role") IN ('owner', 'admin', 'member') AND "role" <> lower("role");--> statement-breakpoint
UPDATE "invitations"
   SET "role" = lower(btrim("role"))
 WHERE lower(btrim("role")) IN ('admin', 'member') AND "role" <> lower(btrim("role"));--> statement-breakpoint

-- 2. One owner per org face. Where several exist today, the longest-standing owner keeps the
--    role and the rest become `admin` with the portal's Standard Access group (the same default
--    any member with no picked access gets), so nobody is locked out when enforcement is on.
WITH "demoted" AS (
  UPDATE "memberships" m
     SET "role" = 'admin', "updated_at" = now()
    FROM (
      SELECT "id",
             row_number() OVER (PARTITION BY "org_id", "portal_type" ORDER BY "created_at", "id") AS rn
        FROM "memberships"
       WHERE "role" = 'owner'
    ) ranked
   WHERE m."id" = ranked."id" AND ranked.rn > 1
  RETURNING m."id", m."portal_type"
)
INSERT INTO "membership_groups" ("membership_id", "group_id")
SELECT d."id", g."id"
  FROM "demoted" d
  JOIN "permission_groups" g
    ON g."key" = 'standard-access' AND g."portal_type" = d."portal_type" AND g."org_id" IS NULL
ON CONFLICT DO NOTHING;--> statement-breakpoint

-- 3. Constraints.
ALTER TABLE "memberships" DROP CONSTRAINT "memberships_role_len_chk";--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_chk" CHECK (char_length("memberships"."role") BETWEEN 1 AND 50 AND "memberships"."role" = btrim("memberships"."role") AND (lower("memberships"."role") NOT IN ('owner', 'admin', 'member') OR "memberships"."role" IN ('owner', 'admin', 'member')));--> statement-breakpoint
CREATE UNIQUE INDEX "memberships_one_owner_uq" ON "memberships" USING btree ("org_id","portal_type") WHERE "memberships"."role" = 'owner';

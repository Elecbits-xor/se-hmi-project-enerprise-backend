-- Custom (hand-written): a data backfill drizzle-kit cannot generate.
--
-- cs_projects predates the `projects` supertype, so its rows have ids that exist
-- nowhere else. The next migration turns cs_projects.id into a FK onto
-- projects(id, org_id); that constraint cannot be added while those parents are
-- missing. Give every existing cs project its supertype row first, reusing the
-- SAME id so no id changes and nothing referencing cs_projects.id has to move.
--
-- ON CONFLICT DO NOTHING keeps this idempotent and safe on a database where the
-- supertype rows were already created by hand.
INSERT INTO "projects" ("id", "org_id", "type", "created_by_membership_id", "created_at", "updated_at")
SELECT "id", "org_id", 'component_sourcing', "created_by_membership_id", "created_at", "updated_at"
FROM "cs_projects"
ON CONFLICT ("id") DO NOTHING;

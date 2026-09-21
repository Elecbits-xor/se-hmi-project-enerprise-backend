-- Stamp every existing section verdict with the version it stands against.
--
-- 0090 added `reviewed_version` as a nullable column. Before versioning there were no vendor
-- copies, so every existing verdict was given against the section as it stands today: setting it
-- to the section's current version makes none of them read as out of date the day this ships.
--
-- Hand-written because drizzle-kit generates schema diffs, not data changes. Additive and
-- idempotent: a second run matches no rows.
UPDATE "boxbuild_section_reviews" AS r
SET "reviewed_version" = s."version"
FROM "boxbuild_sections" AS s
WHERE s."id" = r."section_id" AND r."reviewed_version" IS NULL;

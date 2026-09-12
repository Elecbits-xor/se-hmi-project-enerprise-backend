-- Custom (hand-written): a data backfill drizzle-kit cannot generate.
--
-- Box build now opens the RFQ to elecbits (the platform default vendor) the moment
-- requirements are submitted — see `submitRequirements` in boxbuild.repository.ts. Projects
-- submitted BEFORE that landed never got the row, so elecbits is missing from their recipient
-- list and the customer had to add it by hand in the Send RFQ dialog. This writes the row those
-- projects would have got.
--
-- Only submitted projects: a project still in `PROJECT_CREATED` is a shell whose sections are
-- unfilled, and raising its RFQ early is exactly what the submit-time seeding avoids.
--
-- `invited_by_membership_id` is the project's creator — the member who would have submitted it.
-- Left NULL if that membership is gone (the column is ON DELETE SET NULL anyway).
--
-- Idempotent: `uq_rfq_recipients_project_vendor` turns a re-run, or a project whose owner
-- already added elecbits manually, into a no-op. A no-op too on a database with no elecbits
-- org (a bare dev DB), where the join finds nothing.
INSERT INTO "rfq_recipients" ("project_id", "org_id", "vendor_org_id", "invited_by_membership_id")
SELECT bp."id", bp."org_id", e."id", bp."created_by_membership_id"
FROM "boxbuild_projects" bp
CROSS JOIN (SELECT "id" FROM "organizations" WHERE "slug" = 'elecbits') e
WHERE bp."phase" = 'REQUIREMENTS_SUBMITTED'
  -- Never share a project with its own org: elecbits raising a box build project of its own
  -- would otherwise become a recipient of it.
  AND bp."org_id" <> e."id"
ON CONFLICT ON CONSTRAINT "uq_rfq_recipients_project_vendor" DO NOTHING;

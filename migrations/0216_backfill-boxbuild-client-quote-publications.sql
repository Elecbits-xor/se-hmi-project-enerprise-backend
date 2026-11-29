-- Every quote published before the history existed becomes revision 1 of its history: the copy
-- the customer is reading now, as the publish that put it there would have recorded it. Live
-- feedback stays on the quote row, where the current revision's feedback is kept.
--
-- Withdrawn quotes have no published copy left to record and are skipped. Idempotent: a second
-- run meets the (quote_id, revision_no) unique constraint and inserts nothing.
INSERT INTO "boxbuild_client_quote_publications" (
  "quote_id",
  "project_id",
  "vendor_org_id",
  "revision_no",
  "source_revision",
  "title",
  "data",
  "published_at",
  "published_by_membership_id"
)
SELECT
  "id",
  "project_id",
  "vendor_org_id",
  1,
  "published_revision",
  "published_title",
  "published_data",
  "published_at",
  "published_by_membership_id"
FROM "boxbuild_client_quotes"
WHERE "published_data" IS NOT NULL
ON CONFLICT ("quote_id", "revision_no") DO NOTHING;

-- Custom (hand-written): a data move drizzle-kit cannot generate.
--
-- The previous migration created `document_shares`; the next drops `documents.project_id`.
-- A document then reaches a project only through a share row, so every link that exists
-- today has to be written as one before the column goes, or those files silently fall off
-- their projects.
--
-- Both statements write SELF-shares — the owner sharing the file with itself, on its own
-- face — which is exactly the row a customer's own upload to a project writes. Nothing is
-- shared with a vendor: no link below ever granted a vendor sight of a file.
--
-- Idempotent: `uq_document_shares_document_project_audience` turns a re-run, or a file both
-- statements find, into a no-op.

-- 1. Files attached through `documents.project_id`. `documents_project_fk` guaranteed the
-- document's org IS the project's customer org, so each attached row maps to exactly one
-- self-share on the face it was filed under.
INSERT INTO "document_shares" (
  "document_id", "shared_by_org_id", "project_id", "shared_with_org_id",
  "shared_with_portal", "shared_by_membership_id", "created_at", "updated_at"
)
SELECT d."id", d."org_id", d."project_id", d."org_id",
       d."portal_type", d."uploaded_by_membership_id", d."created_at", d."updated_at"
FROM "documents" d
WHERE d."project_id" IS NOT NULL
ON CONFLICT ON CONSTRAINT "uq_document_shares_document_project_audience" DO NOTHING;
--> statement-breakpoint

-- 2. Box build requirement attachments. These were never attached through `project_id`:
-- an attachment is uploaded before the section naming it is saved, and the section payload
-- was the only link. Section saves now self-share every file they name, so saved sections
-- get the same rows. A file reference can sit at any depth of a payload (a stage's
-- dropzones, Component Sourcing's `bomSets`), hence the recursive jsonpath. A reference to a
-- document that is missing, another org's, or filed under another face is skipped — the
-- section save refuses those now, and sharing one would hand a file across a boundary.
INSERT INTO "document_shares" (
  "document_id", "shared_by_org_id", "project_id", "shared_with_org_id",
  "shared_with_portal", "shared_by_membership_id"
)
SELECT DISTINCT d."id", d."org_id", s."project_id", d."org_id",
       d."portal_type", d."uploaded_by_membership_id"
FROM "boxbuild_sections" s
CROSS JOIN LATERAL jsonb_path_query(s."data", 'lax $.**.documentId') AS ref("value")
JOIN "documents" d
  ON jsonb_typeof(ref."value") = 'string'
 AND d."id"::text = ref."value" #>> '{}'
 AND d."org_id" = s."org_id"
 AND d."portal_type" = 'customer'
ON CONFLICT ON CONSTRAINT "uq_document_shares_document_project_audience" DO NOTHING;

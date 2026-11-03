-- The `label` global kind, the `shipping_label` role, and the files that should already have
-- carried one (docs/46, decisions 7, 8 and 9).
--
-- HAND-EXTENDED past what `drizzle-kit generate` produced, which is the single ALTER TYPE below.
-- The rest is DATA, which drizzle cannot emit, and it has to ride in this migration rather than a
-- seed script for the reason migrations/0174 gives for the original fifteen kinds: a kind row is
-- what `generatedKindSnapshot` looks up on every generate, so it must exist by the time the code
-- that names it is running. Idempotent throughout — kinds are also platform-managed, and an admin
-- creating "Label" through the UI derives the identical code via `documentKindCodeOf`, so the row
-- may already be there.
--
-- The new enum value is added here and USED nowhere in this file on purpose: Postgres refuses a
-- new enum value in the same transaction that created it, and drizzle runs each migration file in
-- one transaction. The CHECK that names `shipping_label` is therefore in 0203, not here.
ALTER TYPE "public"."shipment_document_kind" ADD VALUE 'shipping_label';--> statement-breakpoint

-- One kind for BOTH label generators, not `shipping_label` and `carton_label`: they are the same
-- genus — a sticker that identifies physical goods — and one kind means one filter returns every
-- label in the system, which is the point. Separating the two later is a filter on the owning
-- record, not a second kind.
INSERT INTO "global_document_kinds" ("code", "name", "description") VALUES
  ('label', 'Label', 'Carton, shipping and identification labels.')
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint

-- The receiving labels already filed as Other, re-filed under the kind that now exists.
--
-- `kind_snapshot` is a SNAPSHOT, so changing `GENERATED_DOCUMENT_KIND_CODES.grnLabels` only
-- affects FUTURE renders and the existing rows would be missed by the new filter. Rewriting them
-- is safe here and nowhere else: a label is a regenerable artefact, not evidence of anything, so
-- re-filing it rewrites no history — which is the opposite of the reason the snapshot exists,
-- namely to stop a renamed kind rewriting what a signed PO was filed as.
UPDATE "documents" AS d
SET "kind_snapshot" = jsonb_build_object('id', k."id", 'code', k."code", 'name', k."name"),
    "updated_at" = now()
FROM "global_document_kinds" k
WHERE k."code" = 'label'
  AND d."filekey" LIKE 'grn-labels/%'
  AND ("kind_snapshot" IS NULL OR "kind_snapshot"->>'code' = 'other');--> statement-breakpoint

-- Decision 9: the two taxonomies must agree, and on live data 12 of 14 rows do not.
--
-- The attach path records only the ROLE and takes whatever kind the general file dialog gave the
-- upload, which defaults to Other — so nothing has ever said that a tax invoice is `commercial`.
-- `shipmentDocumentKindFix` now fills that at attach; this is the same rule applied to the rows
-- already there.
--
-- FILL A GAP, NEVER OVERWRITE A DECISION: only a missing or `other` snapshot is touched. A kind
-- the uploader deliberately chose keeps it.
--
-- Note what this CANNOT reach. Four generated challan rows have no `document_id` at all — they
-- were numbered and never rendered — so there is no file to re-file. docs/46 counts them among
-- the nine it expected to fix; they are not fixable here, and they will take the right kind on
-- the day they are finally rendered.
UPDATE "documents" AS d
SET "kind_snapshot" = jsonb_build_object('id', k."id", 'code', k."code", 'name', k."name"),
    "updated_at" = now()
FROM "shipment_documents" sd, "global_document_kinds" k
WHERE sd."document_id" = d."id"
  AND k."code" = CASE sd."kind"::text
                   WHEN 'delivery_challan' THEN 'commercial'
                   WHEN 'e_way_bill'       THEN 'commercial'
                   WHEN 'tax_invoice'      THEN 'commercial'
                 END
  AND (d."kind_snapshot" IS NULL OR d."kind_snapshot"->>'code' = 'other');

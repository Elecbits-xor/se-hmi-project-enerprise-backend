-- Custom (hand-written): a data move drizzle-kit cannot generate.
--
-- The previous migration gave `boxbuild_projects` its three BOM columns. Until now the
-- same three lists lived inside every board's `componentProcurement` section payload,
-- so a project with four boards held four copies of one document. Move them up, then
-- take them out of the payloads.
--
-- The second half is not tidiness. `componentProcurementSchema` is a `strictObject`, so
-- once the keys are gone from the schema an old row that still carries them is refused
-- with a 400 the moment the customer re-saves that section — the fields have to leave
-- the stored payload at the same time they leave the schema.
--
-- Idempotent in both halves: the lift only fills a column still sitting at its `[]`
-- default, and the strip only touches rows the keys are actually still in. `version` is
-- deliberately NOT bumped — that counter tells a reviewer the customer changed their
-- answers, and nobody changed anything here; the answers only moved.

-- Lift: per project, the first non-empty list wins, lowest board index first. Boards
-- disagreeing is possible in principle (nothing stopped a customer uploading a different
-- file per board) but not meaningful — there was only ever one BOM to describe, and the
-- copies of it that were never filled in are the ones to skip.
UPDATE "boxbuild_projects" p
SET "electronic_bom_files" = src."value"
FROM (
  SELECT DISTINCT ON (s."project_id")
         s."project_id",
         s."data" -> 'electronicBomFiles' AS "value"
  FROM "boxbuild_sections" s
  WHERE s."section" = 'componentProcurement'
    AND jsonb_typeof(s."data" -> 'electronicBomFiles') = 'array'
    AND jsonb_array_length(s."data" -> 'electronicBomFiles') > 0
  ORDER BY s."project_id", s."board_index" NULLS FIRST
) AS src
WHERE p."id" = src."project_id"
  AND jsonb_array_length(p."electronic_bom_files") = 0;
--> statement-breakpoint
UPDATE "boxbuild_projects" p
SET "electro_mechanical_bom_file" = src."value"
FROM (
  SELECT DISTINCT ON (s."project_id")
         s."project_id",
         s."data" -> 'electroMechanicalBomFile' AS "value"
  FROM "boxbuild_sections" s
  WHERE s."section" = 'componentProcurement'
    AND jsonb_typeof(s."data" -> 'electroMechanicalBomFile') = 'array'
    AND jsonb_array_length(s."data" -> 'electroMechanicalBomFile') > 0
  ORDER BY s."project_id", s."board_index" NULLS FIRST
) AS src
WHERE p."id" = src."project_id"
  AND jsonb_array_length(p."electro_mechanical_bom_file") = 0;
--> statement-breakpoint
UPDATE "boxbuild_projects" p
SET "customer_electronic_bom_files" = src."value"
FROM (
  SELECT DISTINCT ON (s."project_id")
         s."project_id",
         s."data" -> 'customerElectronicBomFiles' AS "value"
  FROM "boxbuild_sections" s
  WHERE s."section" = 'componentProcurement'
    AND jsonb_typeof(s."data" -> 'customerElectronicBomFiles') = 'array'
    AND jsonb_array_length(s."data" -> 'customerElectronicBomFiles') > 0
  ORDER BY s."project_id", s."board_index" NULLS FIRST
) AS src
WHERE p."id" = src."project_id"
  AND jsonb_array_length(p."customer_electronic_bom_files") = 0;
--> statement-breakpoint
-- Strip. The `<>` guard rather than the `?|` containment operator: `?` is a placeholder
-- to the driver that runs this, and quoting round it is a trap the next person would
-- have to rediscover. Subtracting the keys and comparing is the same predicate.
UPDATE "boxbuild_sections"
SET "data" = "data" - 'electronicBomFiles' - 'electroMechanicalBomFile' - 'customerElectronicBomFiles'
WHERE "section" = 'componentProcurement'
  AND "data" - 'electronicBomFiles' - 'electroMechanicalBomFile' - 'customerElectronicBomFiles' <> "data";

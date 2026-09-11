-- Custom (hand-written): a data move drizzle-kit cannot generate.
--
-- Component Sourcing is no longer per-board. One form covers the product, and the BOM
-- files live in that payload as `bomSets` (an array of electronics + electro-mechanical
-- pairs) rather than as three flat lists on the project. The project still holds a
-- mirror of those pairs so GET project can return them without joining the section.
--
-- Three things happen, in this order:
--   1. The three BOM columns collapse into `bom_sets`.
--   2. Each project's first board-scoped `componentProcurement` row is promoted to
--      project-scoped (board_index NULL) so the unique index that now applies still
--      holds, and leftover per-board copies are dropped.
--   3. `bomSets` is injected into those payloads from the new column, because the
--      section schema is a `strictObject` and a re-save of an old row that still
--      lacked the key would otherwise 400.
--
-- Idempotent in every half: the lift only fills a column still at its `[]` default,
-- the promotion skips a project that already has a project-scoped row, the strip
-- only deletes board-scoped leftovers, and the inject only touches payloads that
-- do not already carry `bomSets`. `version` is deliberately NOT bumped — nobody
-- changed their answers; the answers only moved.

ALTER TABLE "boxbuild_projects" ADD COLUMN "bom_sets" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
UPDATE "boxbuild_projects"
SET "bom_sets" = jsonb_build_array(jsonb_build_object(
  'electronicBomFiles', "electronic_bom_files",
  'electroMechanicalBomFile', "electro_mechanical_bom_file",
  'customerElectronicBomFiles', "customer_electronic_bom_files"
))
WHERE "electronic_bom_files" <> '[]'::jsonb
   OR "electro_mechanical_bom_file" <> '[]'::jsonb
   OR "customer_electronic_bom_files" <> '[]'::jsonb;
--> statement-breakpoint
-- Promote the lowest-index board-scoped Component Sourcing row to project-scoped.
-- A project that already has a NULL board_index row is left alone — that is the
-- destination shape, and overwriting it would throw away a later save.
UPDATE "boxbuild_sections" s
SET "board_index" = NULL
FROM (
  SELECT DISTINCT ON ("project_id") "id"
  FROM "boxbuild_sections"
  WHERE "section" = 'componentProcurement'
    AND "board_index" IS NOT NULL
  ORDER BY "project_id", "board_index"
) keep
WHERE s."id" = keep."id"
  AND NOT EXISTS (
    SELECT 1
    FROM "boxbuild_sections" other
    WHERE other."project_id" = s."project_id"
      AND other."section" = 'componentProcurement'
      AND other."board_index" IS NULL
  );
--> statement-breakpoint
DELETE FROM "boxbuild_sections"
WHERE "section" = 'componentProcurement'
  AND "board_index" IS NOT NULL;
--> statement-breakpoint
-- Subtracting the key and comparing is the "key is absent" predicate. The `?`
-- containment operator is a placeholder to the driver that runs this, and quoting
-- round it is a trap the previous backfill already documented.
UPDATE "boxbuild_sections" s
SET "data" = s."data" || jsonb_build_object('bomSets', p."bom_sets")
FROM "boxbuild_projects" p
WHERE s."project_id" = p."id"
  AND s."section" = 'componentProcurement'
  AND s."board_index" IS NULL
  AND s."data" - 'bomSets' = s."data";
--> statement-breakpoint
ALTER TABLE "boxbuild_projects" DROP COLUMN "electronic_bom_files";
--> statement-breakpoint
ALTER TABLE "boxbuild_projects" DROP COLUMN "electro_mechanical_bom_file";
--> statement-breakpoint
ALTER TABLE "boxbuild_projects" DROP COLUMN "customer_electronic_bom_files";

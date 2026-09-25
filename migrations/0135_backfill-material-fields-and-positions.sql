-- Give every column 0136 is about to make NOT NULL a value for the rows that already exist, and
-- retire the `item_types` table the enum replaced.
--
-- Hand-written on purpose: this is a DATA migration, and there is no schema diff to generate it
-- from. Every statement is idempotent, so a re-run is a no-op.

-- The three supply forms the legacy enum had that the `global_packagings` master lacks. Codes are
-- derived from the name exactly as packaging.ts does it ('Cut Tape' -> pkg-cut-tape), and the
-- symbol is the name lower-cased, so these are indistinguishable from seeded rows.
INSERT INTO "global_packagings" ("code", "name", "symbol", "description")
VALUES
  ('pkg-cut-tape', 'Cut Tape', 'cut tape', 'A length cut from a reel'),
  ('pkg-partial-reel', 'Partial Reel', 'partial reel', 'A reel that is not full'),
  ('pkg-bulk', 'Bulk', 'bulk', 'Loose, with no carrier')
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint

-- Identity: every existing material is named. `description` is preferred where somebody wrote
-- one, then the MPN, then the material code — which always exists, so `name` cannot end up empty.
UPDATE "materials" m
   SET "name" = COALESCE(NULLIF(BTRIM(m."description"), ''), m."mpn", m."material_code")
 WHERE m."name" IS NULL;
--> statement-breakpoint

-- WHAT KIND of thing, mapped from the `item_types` row each material pointed at.
--
-- The mapping is LOSSY and deliberately so: the table carried ten per-org codes and the enum has
-- three, so RESISTOR, CAPACITOR, IC, MODULE, CONNECTOR, WIRE, PASTE, MECHANICAL and GEN all
-- become `component`. Only PCB has a home of its own. Nothing maps to `enclosure` — no existing
-- row was one, and inventing that would be a guess rather than a migration.
--
-- Guarded on the column existing, because a database created after this change has no
-- `item_type_id` to read and must still be migratable.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
              WHERE table_name = 'materials' AND column_name = 'item_type_id') THEN
    EXECUTE $q$
      UPDATE "materials" m
         SET "item_type" = CASE
               WHEN (SELECT t."code" FROM "item_types" t WHERE t."id" = m."item_type_id") = 'PCB'
                 THEN 'pcb'::"material_item_type"
               ELSE 'component'::"material_item_type"
             END
       WHERE m."item_type" IS NULL
    $q$;
  END IF;
END $$;
--> statement-breakpoint

-- Anything still unset — a row that never had a type at all — is a component.
UPDATE "materials" SET "item_type" = 'component' WHERE "item_type" IS NULL;
--> statement-breakpoint

-- Pieces, because that is what the unitless integer this model replaces was counting.
UPDATE "materials"
   SET "base_uom_id" = (SELECT "id" FROM "global_uoms" WHERE "code" = 'uom-pieces')
 WHERE "base_uom_id" IS NULL;
--> statement-breakpoint

-- Repoint the packaging columns at the master. `tape_and_reel` maps to the existing 'Reel' row;
-- the other seven map one-to-one onto codes derived from their names.
UPDATE "material_packagings" p
   SET "packaging_id" = (
         SELECT g."id" FROM "global_packagings" g WHERE g."code" = CASE p."packaging"
           WHEN 'cut_tape'      THEN 'pkg-cut-tape'
           WHEN 'tape_and_reel' THEN 'pkg-reel'
           WHEN 'partial_reel'  THEN 'pkg-partial-reel'
           WHEN 'tray'          THEN 'pkg-tray'
           WHEN 'tube'          THEN 'pkg-tube'
           WHEN 'bulk'          THEN 'pkg-bulk'
           WHEN 'bag'           THEN 'pkg-bag'
           WHEN 'box'           THEN 'pkg-box'
         END
       )
 WHERE p."packaging_id" IS NULL AND p."packaging" IS NOT NULL;
--> statement-breakpoint

UPDATE "grn_lines" l
   SET "packaging_id" = (
         SELECT g."id" FROM "global_packagings" g WHERE g."code" = CASE l."packaging"
           WHEN 'cut_tape'      THEN 'pkg-cut-tape'
           WHEN 'tape_and_reel' THEN 'pkg-reel'
           WHEN 'partial_reel'  THEN 'pkg-partial-reel'
           WHEN 'tray'          THEN 'pkg-tray'
           WHEN 'tube'          THEN 'pkg-tube'
           WHEN 'bulk'          THEN 'pkg-bulk'
           WHEN 'bag'           THEN 'pkg-bag'
           WHEN 'box'           THEN 'pkg-box'
         END
       )
 WHERE l."packaging_id" IS NULL AND l."packaging" IS NOT NULL;
--> statement-breakpoint

-- A packaging row with no form cannot satisfy the NOT NULL in 0136, and 'bulk' is what the
-- receiving path already defaulted an unstated form to.
UPDATE "material_packagings"
   SET "packaging_id" = (SELECT "id" FROM "global_packagings" WHERE "code" = 'pkg-bulk')
 WHERE "packaging_id" IS NULL;
--> statement-breakpoint

-- `lots` and `stock_movements` are created empty by 0134, so there is nothing to fill in them.
-- These two exist so the migration is still correct if replayed against a database that holds rows.
UPDATE "lots" SET "lot_code_key" = LOWER(BTRIM("lot_code")) WHERE "lot_code_key" IS NULL;
--> statement-breakpoint

UPDATE "stock_movements" m
   SET "position_id" = (
         SELECT p."id" FROM "stock_positions" p
          WHERE p."org_id" = m."org_id" AND p."material_id" = m."material_id"
            AND p."bin_id" = m."bin_id"
            AND p."lot_id" IS NOT DISTINCT FROM m."lot_id"
            AND p."quality_state" = m."quality_state"
       )
 WHERE m."position_id" IS NULL;
--> statement-breakpoint

-- The table the enum replaced, and the column that pointed at it. Dropped LAST, because the
-- item_type mapping above reads both.
ALTER TABLE "materials" DROP COLUMN IF EXISTS "item_type_id";
--> statement-breakpoint

DROP TABLE IF EXISTS "item_types";

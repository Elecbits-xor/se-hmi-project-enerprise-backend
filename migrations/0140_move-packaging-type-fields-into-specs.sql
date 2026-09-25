-- A distributor SKU and a reel quantity are component form facts, not columns every material has.
UPDATE "material_packagings" AS mp
SET "specs" = mp."specs"
  || CASE
       WHEN m."item_type" = 'component' AND mp."supplier_part_number" IS NOT NULL
         THEN jsonb_build_object('supplierPartNumber', mp."supplier_part_number")
       ELSE '{}'::jsonb
     END
  || CASE
       WHEN m."item_type" = 'component' AND mp."typical_quantity" IS NOT NULL
         THEN jsonb_build_object('typicalQuantity', mp."typical_quantity")
       ELSE '{}'::jsonb
     END
FROM "materials" AS m
WHERE m."id" = mp."material_id"
  AND (mp."supplier_part_number" IS NOT NULL OR mp."typical_quantity" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "material_packagings" DROP CONSTRAINT "inventory_packagings_typical_qty_chk";--> statement-breakpoint
ALTER TABLE "material_packagings" DROP COLUMN "typical_quantity";--> statement-breakpoint
ALTER TABLE "material_packagings" DROP COLUMN "supplier_part_number";
-- Copy the column into the component spec before it is dropped. A board or enclosure has no MPN.
UPDATE "materials"
SET "specs" = "specs" || jsonb_build_object('mpn', "mpn")
WHERE "item_type" = 'component' AND "mpn" IS NOT NULL AND NOT ("specs" ? 'mpn');--> statement-breakpoint
DROP INDEX "uq_inventory_items_org_mpn";--> statement-breakpoint
DROP INDEX "idx_inventory_items_mpn_key";--> statement-breakpoint
DROP INDEX "idx_inventory_items_mpn_trgm";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_materials_org_spec_mpn" ON "materials" USING btree ("org_id",(lower("specs"->>'mpn'))) WHERE "materials"."item_type" = 'component' AND ("materials"."specs"->>'mpn') IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_inventory_items_spec_mpn_trgm" ON "materials" USING gin (("specs"->>'mpn') gin_trgm_ops);--> statement-breakpoint
ALTER TABLE "materials" DROP COLUMN "mpn_key";--> statement-breakpoint
ALTER TABLE "materials" DROP COLUMN "mpn";
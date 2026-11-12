DROP INDEX "uq_materials_org_spec_mpn";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_materials_org_component" ON "materials" USING btree ("org_id","component_id") WHERE "materials"."component_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_materials_org_spec_mpn" ON "materials" USING btree ("org_id",(lower("specs"->>'mpn'))) WHERE ("materials"."specs"->>'mpn') IS NOT NULL;
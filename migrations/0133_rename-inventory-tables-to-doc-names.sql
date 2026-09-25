ALTER TABLE "inventory_item_packagings" RENAME TO "material_packagings";--> statement-breakpoint
ALTER TABLE "inventory_items" RENAME TO "materials";--> statement-breakpoint
ALTER TABLE "material_packagings" RENAME COLUMN "inventory_item_id" TO "material_id";--> statement-breakpoint
ALTER TABLE "materials" RENAME COLUMN "internal_part_number" TO "material_code";--> statement-breakpoint
ALTER TABLE "materials" RENAME COLUMN "internal_part_number_key" TO "material_code_key";--> statement-breakpoint
ALTER TABLE "material_packagings" DROP CONSTRAINT "uq_inventory_packagings_item_packaging";--> statement-breakpoint
ALTER TABLE "materials" DROP CONSTRAINT "uq_inventory_items_org_internal_pn";--> statement-breakpoint
ALTER TABLE "inventory_item_events" DROP CONSTRAINT "inventory_item_events_item_fk";
--> statement-breakpoint
ALTER TABLE "material_packagings" DROP CONSTRAINT "inventory_item_packagings_item_fk";
--> statement-breakpoint
ALTER TABLE "materials" DROP CONSTRAINT "inventory_items_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "materials" DROP CONSTRAINT "inventory_items_component_id_components_id_fk";
--> statement-breakpoint
ALTER TABLE "materials" DROP CONSTRAINT "inventory_items_created_by_membership_id_memberships_id_fk";
--> statement-breakpoint
DROP INDEX "idx_inventory_packagings_item";--> statement-breakpoint
DROP INDEX "idx_inventory_packagings_in_stock";--> statement-breakpoint
DROP INDEX "idx_inventory_items_internal_pn_trgm";--> statement-breakpoint
ALTER TABLE "inventory_item_events" ADD CONSTRAINT "inventory_item_events_item_fk" FOREIGN KEY ("inventory_item_id","org_id") REFERENCES "public"."materials"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD CONSTRAINT "inventory_item_packagings_item_fk" FOREIGN KEY ("material_id","org_id") REFERENCES "public"."materials"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "materials_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "materials_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "materials_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inventory_packagings_item" ON "material_packagings" USING btree ("material_id");--> statement-breakpoint
CREATE INDEX "idx_inventory_packagings_in_stock" ON "material_packagings" USING btree ("org_id","stock") WHERE "material_packagings"."stock" > 0;--> statement-breakpoint
CREATE INDEX "idx_inventory_items_internal_pn_trgm" ON "materials" USING gin ("material_code" gin_trgm_ops);--> statement-breakpoint
ALTER TABLE "material_packagings" ADD CONSTRAINT "uq_inventory_packagings_item_packaging" UNIQUE("material_id","packaging");--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "uq_inventory_items_org_internal_pn" UNIQUE("org_id","material_code_key");
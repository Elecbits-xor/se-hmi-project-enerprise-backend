ALTER TABLE "bom_line_items" ALTER COLUMN "raw_mpn" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "cs_projects" ADD COLUMN "bom_type" text DEFAULT 'electrical' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "item_name" text;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "uom_id" uuid;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "packaging_id" uuid;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_uom_id_global_uoms_id_fk" FOREIGN KEY ("uom_id") REFERENCES "public"."global_uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_packaging_id_global_packagings_id_fk" FOREIGN KEY ("packaging_id") REFERENCES "public"."global_packagings"("id") ON DELETE restrict ON UPDATE no action;
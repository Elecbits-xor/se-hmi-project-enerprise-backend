DROP INDEX "idx_bom_line_items_file";--> statement-breakpoint
DROP INDEX "idx_bom_line_items_project_status";--> statement-breakpoint
ALTER TABLE "bom_line_items" ALTER COLUMN "quantity" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "attempts" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_bom_line_items_file_status" ON "bom_line_items" USING btree ("bom_file_id","enrichment_status");--> statement-breakpoint
ALTER TABLE "components" DROP COLUMN "family";--> statement-breakpoint
ALTER TABLE "components" DROP COLUMN "series";--> statement-breakpoint
ALTER TABLE "components" DROP COLUMN "package_case";
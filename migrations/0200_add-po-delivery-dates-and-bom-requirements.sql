ALTER TABLE "po_pi_agreements" ADD COLUMN "required_delivery_date" date;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "committed_delivery_date" date;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "date_code_max_age_months" integer;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "min_shelf_life_remaining_pct" integer;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "coc_required" boolean DEFAULT false NOT NULL;
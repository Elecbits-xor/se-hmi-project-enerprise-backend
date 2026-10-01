ALTER TYPE "public"."enrichment_status" ADD VALUE 'awaiting_quote';--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD COLUMN "origin_line_id" uuid;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "mirrored_from_offer_id" uuid;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_origin_line_id_bom_line_items_id_fk" FOREIGN KEY ("origin_line_id") REFERENCES "public"."bom_line_items"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_mirrored_from_offer_id_bom_quote_offers_id_fk" FOREIGN KEY ("mirrored_from_offer_id") REFERENCES "public"."bom_quote_offers"("id") ON DELETE set null ON UPDATE no action;
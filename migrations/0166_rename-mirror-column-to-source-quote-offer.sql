ALTER TABLE "bom_quote_offers" RENAME COLUMN "mirrored_from_offer_id" TO "source_quote_offer_id";--> statement-breakpoint
ALTER TABLE "bom_quote_offers" DROP CONSTRAINT "bom_quote_offers_mirrored_from_offer_id_bom_quote_offers_id_fk";
--> statement-breakpoint
DROP INDEX "uq_bom_quote_offers_mirror";--> statement-breakpoint
DROP INDEX "uq_bom_quote_offers_api_source";--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_source_quote_offer_id_bom_quote_offers_id_fk" FOREIGN KEY ("source_quote_offer_id") REFERENCES "public"."bom_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_bom_quote_offer_source_offer" ON "bom_quote_offers" USING btree ("source_quote_offer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_bom_quote_offers_api_source" ON "bom_quote_offers" USING btree ("quote_line_id","quoted_by_org_id","source") WHERE "bom_quote_offers"."quoted_by_membership_id" IS NULL AND "bom_quote_offers"."source_quote_offer_id" IS NULL;
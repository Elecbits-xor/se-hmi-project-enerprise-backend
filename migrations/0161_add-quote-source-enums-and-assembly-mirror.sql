CREATE TYPE "public"."assembly_quote_source" AS ENUM('vendor', 'ghp', 'offline_vendor');--> statement-breakpoint
CREATE TYPE "public"."fab_quote_source" AS ENUM('jlcpcb', 'vendor', 'offline_vendor');--> statement-breakpoint
DROP INDEX "uq_fab_quote_offer_api_source";--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ALTER COLUMN "source" SET DATA TYPE "public"."fab_quote_source" USING "source"::"public"."fab_quote_source";--> statement-breakpoint
ALTER TABLE "assembly_quote_offers" ADD COLUMN "source" "assembly_quote_source" DEFAULT 'vendor' NOT NULL;--> statement-breakpoint
ALTER TABLE "assembly_quote_offers" ADD COLUMN "source_quote_offer_id" uuid;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD COLUMN "source_quote_offer_id" uuid;--> statement-breakpoint
ALTER TABLE "assembly_quote_offers" ADD CONSTRAINT "assembly_quote_offers_source_quote_offer_id_assembly_quote_offers_id_fk" FOREIGN KEY ("source_quote_offer_id") REFERENCES "public"."assembly_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD CONSTRAINT "fab_quote_offers_source_quote_offer_id_fab_quote_offers_id_fk" FOREIGN KEY ("source_quote_offer_id") REFERENCES "public"."fab_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_assembly_quote_offer_api_source" ON "assembly_quote_offers" USING btree ("assembly_quote_id","quoted_by_org_id","source") WHERE "assembly_quote_offers"."quoted_by_membership_id" IS NULL AND "assembly_quote_offers"."source_quote_offer_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_assembly_quote_offer_source_offer" ON "assembly_quote_offers" USING btree ("source_quote_offer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_fab_quote_offer_source_offer" ON "fab_quote_offers" USING btree ("source_quote_offer_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_fab_quote_offer_api_source" ON "fab_quote_offers" USING btree ("fab_quote_id","quoted_by_org_id","source") WHERE "fab_quote_offers"."quoted_by_membership_id" IS NULL AND "fab_quote_offers"."source_quote_offer_id" IS NULL;
CREATE TYPE "public"."offer_reason" AS ENUM('out_of_stock', 'not_found', 'auth_error', 'token_error', 'rate_limited', 'server_error', 'timeout');--> statement-breakpoint
ALTER TABLE "bom_quote_offers" DROP CONSTRAINT "bom_quote_offers_component_id_components_id_fk";
--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ALTER COLUMN "component_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "reason" "offer_reason";--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE set null ON UPDATE no action;
CREATE TYPE "public"."offer_source" AS ENUM('digikey', 'mouser');--> statement-breakpoint
ALTER TABLE "components" ALTER COLUMN "primary_source" SET DATA TYPE "public"."offer_source" USING "primary_source"::"public"."offer_source";--> statement-breakpoint
ALTER TABLE "supplier_offers" ALTER COLUMN "source" SET DATA TYPE "public"."offer_source" USING "source"::"public"."offer_source";--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ALTER COLUMN "source" SET DATA TYPE "public"."offer_source" USING "source"::"public"."offer_source";
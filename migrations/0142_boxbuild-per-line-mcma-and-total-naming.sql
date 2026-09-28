ALTER TABLE "boxbuild_quote_lines" RENAME COLUMN "cost_amount" TO "total_sourced_cost";--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" RENAME COLUMN "margin_amount" TO "total_margin";--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" RENAME COLUMN "total_amount" TO "total_quoted_amount";--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" DROP CONSTRAINT "boxbuild_quote_lines_margin_non_negative";--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" DROP CONSTRAINT "boxbuild_quote_lines_amounts_non_negative";--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" DROP CONSTRAINT "boxbuild_quote_lines_total_derived";--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" ADD COLUMN "total_landed_cost" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" DROP COLUMN "margin_bps";--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" DROP COLUMN "tax_code";--> statement-breakpoint
-- HAND-ADDED, and the only line in this file drizzle-kit did not write.
--
-- `total_landed_cost` arrives defaulted to 0, and the two CHECKs below would then fail on every
-- one of the 108 existing rows: 0 is not >= their sourced cost, and their quoted amount is
-- sourced + margin, not 0 + margin. A backfill is not expressible in the drizzle schema, so
-- regenerating produces this same file — the fix has to live here. Precedent: migration 0127.
--
-- Copying sourced into landed is correct ONLY because box build applies no MCMA uplifts, which
-- is the same reason the column can be introduced at all (note 62 §2). Component sourcing and
-- fabrication DO have uplifts: their landed figures must be computed, never copied. Do not
-- reuse this line for them.
--
-- It changes no schema, so the generated snapshot still describes the result exactly.
UPDATE "boxbuild_quote_lines" SET "total_landed_cost" = "total_sourced_cost";
--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" ADD CONSTRAINT "boxbuild_quote_lines_landed_covers_sourced" CHECK ("boxbuild_quote_lines"."total_landed_cost" >= "boxbuild_quote_lines"."total_sourced_cost");--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" ADD CONSTRAINT "boxbuild_quote_lines_amounts_non_negative" CHECK ("boxbuild_quote_lines"."total_sourced_cost" >= 0 AND "boxbuild_quote_lines"."total_landed_cost" >= 0 AND "boxbuild_quote_lines"."total_margin" >= 0 AND "boxbuild_quote_lines"."total_quoted_amount" >= 0);--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" ADD CONSTRAINT "boxbuild_quote_lines_total_derived" CHECK ("boxbuild_quote_lines"."total_quoted_amount" = "boxbuild_quote_lines"."total_landed_cost" + "boxbuild_quote_lines"."total_margin");
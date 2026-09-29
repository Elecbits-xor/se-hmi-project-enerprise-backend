ALTER TABLE "bom_quote_offers" RENAME COLUMN "unit_price" TO "sourced_unit_cost";--> statement-breakpoint
ALTER TABLE "bom_quote_offers" RENAME COLUMN "landed_unit_price" TO "landed_unit_cost";--> statement-breakpoint
ALTER TABLE "bom_quote_offers" RENAME COLUMN "packaging" TO "supplier_packaging";--> statement-breakpoint
DROP INDEX "idx_bom_quote_offers_line_price";--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "tax_rate_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "uom" jsonb;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "tax_code" text;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "description" text;--> statement-breakpoint
CREATE INDEX "idx_bom_quote_offers_line_price" ON "bom_quote_offers" USING btree ("quote_line_id","sourced_unit_cost");--> statement-breakpoint
-- HAND-ADDED. `tax_rate_bps` splits the OUTPUT GST charged on a sale away from `igst_percent`,
-- the IMPORT IGST we pay at customs and reclaim as input tax credit. Until now one column did
-- both jobs and checkout billed the import rate — which produced the right number only while the
-- two rates happened to match.
--
-- Existing rows bill forward unchanged: whatever `igst_percent` was charging becomes
-- `tax_rate_bps`, converted percent -> bps. The column default of 0 is NOT sufficient on its own,
-- because offers written since migration 0149 carry a real 18.00 and would silently drop to no
-- tax at all.
--
-- `igst_percent` is left as it is rather than cleared: it is now a genuine fact about the import,
-- and on these rows it is also the evidence of what was billed.
UPDATE "bom_quote_offers"
SET "tax_rate_bps" = round("igst_percent" * 100)::integer
WHERE "tax_rate_bps" <> round("igst_percent" * 100)::integer;--> statement-breakpoint
-- The unit, the tax code and the description a line was always supplying but never recorded.
--
-- A component-sourcing line now describes its supply the way a box build, assembly or fabrication
-- line does, so the four share one editor. These are the values those fields would have had all
-- along: the count unit (a distributor sells pieces), the part's classified HSN code, and the
-- catalogue's own description.
--
-- Only rows that resolve to a catalogue part get a tax code or a description; a line nothing ever
-- resolved keeps nulls, which is the honest answer rather than a borrowed one.
UPDATE "bom_quote_offers" AS o
SET "uom" = (
      SELECT jsonb_build_object(
               'id', u."id", 'code', u."code", 'name', u."name",
               'symbol', u."symbol", 'category', u."category")
        FROM "global_uoms" u
       WHERE u."code" = 'uom-numbers' AND u."status" = 'active'
       LIMIT 1
    ),
    "tax_code" = c."hsn_code",
    "description" = c."description"
FROM "components" c
WHERE c."id" = o."component_id";--> statement-breakpoint
-- A line with no resolved part still gets the unit — it is still priced in pieces.
UPDATE "bom_quote_offers"
SET "uom" = (
      SELECT jsonb_build_object(
               'id', u."id", 'code', u."code", 'name', u."name",
               'symbol', u."symbol", 'category', u."category")
        FROM "global_uoms" u
       WHERE u."code" = 'uom-numbers' AND u."status" = 'active'
       LIMIT 1
    )
WHERE "uom" IS NULL;--> statement-breakpoint
-- Refuse to leave any row billing a different rate than it billed a moment ago.
DO $$
DECLARE moved integer;
BEGIN
  SELECT count(*) INTO moved
  FROM "bom_quote_offers"
  WHERE "tax_rate_bps" IS DISTINCT FROM round("igst_percent" * 100)::integer;
  IF moved > 0 THEN
    RAISE EXCEPTION 'cs tax split would change the tax on % existing offer(s)', moved;
  END IF;
END $$;

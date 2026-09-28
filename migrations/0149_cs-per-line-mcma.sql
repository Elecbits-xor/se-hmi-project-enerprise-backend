ALTER TABLE "bom_quote_offers" ADD COLUMN "freight" numeric(14, 6) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "insurance" numeric(14, 6) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "basic_customs_duty_pct" numeric(6, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "sws_percent" numeric(6, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "inland" numeric(14, 6) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "margin_bps" integer DEFAULT 1500 NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "igst_percent" numeric(6, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "landed_unit_price" numeric(14, 6);--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "quoted_unit_price" numeric(14, 6);--> statement-breakpoint
-- HAND-ADDED. The columns above default for NEW offers; these rows already exist and were
-- already quoted, so they are backfilled to mean "priced exactly as they were".
--
-- `margin_bps` deliberately does NOT take the 15% default here. Every one of these offers was
-- shown to a customer, and some were ordered, at the distributor's price with no markup at all
-- (component-sourcing.checkout charged `unit_price × quantity` and snapshotted zero tax). A 15%
-- backfill would silently revalue quotes that have already been accepted and billed.
--
-- The duty rates stay 0 for the same reason: these were not landed, they were passed through.
--
-- So landed = quoted = unit_price, and the arithmetic reproduces the figure on record. A
-- re-quote picks up the real defaults; history stays what it was.
--
-- The cast is lossless BY CONSTRUCTION, not by luck: `unit_price` is an unconstrained numeric
-- and the distributors publish 5dp on high-volume passives, which is exactly why the columns
-- above are numeric(14, 6) rather than the (14, 4) this migration first carried. The guard two
-- statements down fails the migration rather than let a price be rounded silently.
UPDATE "bom_quote_offers"
SET "margin_bps"        = 0,
    "landed_unit_price" = "unit_price",
    "quoted_unit_price" = "unit_price"
WHERE "unit_price" IS NOT NULL
  AND "quoted_unit_price" IS NULL;--> statement-breakpoint
-- A not-found / out-of-stock offer has no unit_price, so it gets no landed or quoted figure —
-- null is the honest answer there, not zero. But it must not keep the 15% column default
-- either: nothing about these rows was ever marked up, and a margin sitting on a row with no
-- price is a number waiting to be believed.
UPDATE "bom_quote_offers"
SET "margin_bps" = 0
WHERE "unit_price" IS NULL;--> statement-breakpoint
-- Refuse to leave a revalued quote behind. If any existing row's quoted price no longer equals
-- the price it was quoted at, the money columns are too narrow for what the distributors
-- publish and this migration must fail loudly instead of rounding someone's order.
DO $$
DECLARE moved integer;
BEGIN
  SELECT count(*) INTO moved
  FROM "bom_quote_offers"
  WHERE "unit_price" IS NOT NULL
    AND "quoted_unit_price" IS DISTINCT FROM "unit_price";
  IF moved > 0 THEN
    RAISE EXCEPTION 'cs-per-line-mcma backfill would revalue % existing offer(s)', moved;
  END IF;
END $$;

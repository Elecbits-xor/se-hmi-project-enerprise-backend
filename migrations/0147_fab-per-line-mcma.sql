ALTER TABLE "fab_quote_attempts" ADD COLUMN "provider_adjustments" jsonb;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD COLUMN "provider_adjustments" jsonb;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD COLUMN "tax_rate_bps" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD COLUMN "tax_amount" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
-- HAND-ADDED below. Everything above is drizzle-kit's; none of this is expressible in the
-- schema, so regenerating produces the same four lines and the backfill has to live here.
-- Precedent: 0142, 0143, 0144. It changes no schema, so the snapshot still describes the result.
--
-- `cost_breakdown` stops being a single keyed object of eight fixed names and becomes an ARRAY
-- of priced lines, the shape assembly and box build already use. Every offer written before this
-- is in the old shape, and the new readers multiply `quantity × quotedUnitPrice` — so an
-- unconverted row is a 500 on the vendor sheet, which is how the equivalent box build change was
-- found (0143).
--
-- The conversion is LOSSLESS, and that is the whole design of it:
--
--   one line, quantity 1, so `quantity × quotedUnitPrice` IS the stored subtotal
--     sourcedUnitCost = pcbCost
--     freight         = freightShipping
--     insurance       = insurance
--     inland          = deliveryFee + platformFee + antiDumpingDuty
--     BCD / SWS       = 0            -- never captured before; inventing a tariff would be a lie
--     landedUnitCost  = the four above, summed
--     quotedUnitPrice = landed + margin
--
-- `marginBps` is recovered as `margin / landed`, which is a rounded rate — so the RATE is an
-- approximation while the stored `quotedUnitPrice` stays exact. That ordering matters: a reader
-- recomputing from the rate may land a paisa out, but nothing re-prices these rows, and the
-- money they were quoted at is preserved to the paisa.
--
-- The three offers on this database were checked first: Σ of the seven amounts equals
-- `subtotal_amount` exactly, and `subtotal + gstPct%` equals `total_amount` exactly, on all
-- three. Quantity 1 rather than the project's board count because the old breakdown was a
-- WHOLE-RUN figure, not a per-board one — dividing it would invent a unit price that was never
-- quoted.
--
-- The unit is the real `uom-numbers` catalogue entry: the old shape had no unit at all, and a
-- nullable one would put a legacy branch in every reader and both UIs permanently. Same choice
-- as 0143 and 0144.
UPDATE "fab_quote_offers"
SET
  "cost_breakdown" = jsonb_build_array(
    jsonb_build_object(
      'uom', jsonb_build_object(
        'id', 'c4bbbb02-6dd9-41c2-9871-155dfc02cc8f',
        'code', 'uom-numbers',
        'name', 'Numbers',
        'symbol', 'nos',
        'category', 'quantity'
      ),
      'packaging', NULL,
      'label', 'Bare boards',
      'quantity', 1,
      'sourcedUnitCost', to_char(COALESCE(("cost_breakdown"->>'pcbCost')::numeric, 0), 'FM999999999999990.00'),
      'freight', to_char(COALESCE(("cost_breakdown"->>'freightShipping')::numeric, 0), 'FM999999999999990.00'),
      'insurance', to_char(COALESCE(("cost_breakdown"->>'insurance')::numeric, 0), 'FM999999999999990.00'),
      'basicCustomsDutyPct', 0,
      'socialWelfareSurchargePct', 0,
      'inland', to_char(
        COALESCE(("cost_breakdown"->>'deliveryFee')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'platformFee')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'antiDumpingDuty')::numeric, 0),
        'FM999999999999990.00'
      ),
      'landedUnitCost', to_char(
        COALESCE(("cost_breakdown"->>'pcbCost')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'freightShipping')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'insurance')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'deliveryFee')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'platformFee')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'antiDumpingDuty')::numeric, 0),
        'FM999999999999990.00'
      ),
      -- margin / landed, in bps. Zero when the landed cost is zero: a rate off a zero base has
      -- no meaning, and the quoted price below still carries the money.
      'marginBps', CASE
        WHEN (
          COALESCE(("cost_breakdown"->>'pcbCost')::numeric, 0)
            + COALESCE(("cost_breakdown"->>'freightShipping')::numeric, 0)
            + COALESCE(("cost_breakdown"->>'insurance')::numeric, 0)
            + COALESCE(("cost_breakdown"->>'deliveryFee')::numeric, 0)
            + COALESCE(("cost_breakdown"->>'platformFee')::numeric, 0)
            + COALESCE(("cost_breakdown"->>'antiDumpingDuty')::numeric, 0)
        ) > 0
        THEN round(
          COALESCE(("cost_breakdown"->>'margin')::numeric, 0) * 10000 / (
            COALESCE(("cost_breakdown"->>'pcbCost')::numeric, 0)
              + COALESCE(("cost_breakdown"->>'freightShipping')::numeric, 0)
              + COALESCE(("cost_breakdown"->>'insurance')::numeric, 0)
              + COALESCE(("cost_breakdown"->>'deliveryFee')::numeric, 0)
              + COALESCE(("cost_breakdown"->>'platformFee')::numeric, 0)
              + COALESCE(("cost_breakdown"->>'antiDumpingDuty')::numeric, 0)
          )
        )::int
        ELSE 0
      END,
      -- Exact: landed + margin, which equals the stored subtotal at quantity 1.
      'quotedUnitPrice', to_char(
        COALESCE(("cost_breakdown"->>'pcbCost')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'freightShipping')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'insurance')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'deliveryFee')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'platformFee')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'antiDumpingDuty')::numeric, 0)
          + COALESCE(("cost_breakdown"->>'margin')::numeric, 0),
        'FM999999999999990.00'
      ),
      'taxCode', NULL,
      'amortization', false
    )
  ),
  -- The GST was inside `total_amount` and nowhere else. It gets its own rate and amount now, so
  -- `total = subtotal + tax` holds and checkout can read the tax instead of inferring it from
  -- the gap between the two figures.
  "tax_rate_bps" = (COALESCE(("cost_breakdown"->>'gstPct')::numeric, 0) * 100)::int,
  "tax_amount" = "total_amount" - "subtotal_amount"
-- Only rows still in the old shape, so re-running is a no-op rather than a reset.
WHERE jsonb_typeof("cost_breakdown") = 'object';

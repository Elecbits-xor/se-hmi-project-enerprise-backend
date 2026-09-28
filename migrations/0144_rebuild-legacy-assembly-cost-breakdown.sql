-- Data-only migration. Assembly's cost lines live entirely inside `assembly_quote_offers.
-- cost_breakdown` jsonb, so per-line MCMA changed no COLUMN and drizzle-kit generates nothing
-- for it ("No schema changes, nothing to migrate"). What it does change is the SHAPE of every
-- sub-line: the old one is `{ unitType, label, quantity, unitCost, amortization }` and the new
-- one carries `uom`, `packaging`, `sourcedUnitCost`, `landedUnitCost`, `marginBps`,
-- `quotedUnitPrice`. The customer DTO reads `quotedUnitPrice` and multiplies it by `quantity`,
-- so a legacy offer left in the old shape is a 500 on the compare list.
--
-- Precedent: `0143`, which did the same for box build. Hand-written because there is no schema
-- delta for `db:generate` to express, and it changes no schema itself, so the snapshot beside it
-- still describes the result exactly.
--
-- `marginBps` is set to ZERO on every rebuilt line, and `sourcedUnitCost` = `landedUnitCost` =
-- `quotedUnitPrice` = the old `unitCost`. That is not a guess: before this change assembly had
-- no margin concept at all, so `unitCost` WAS the figure the customer was charged. Recovering a
-- rate is therefore impossible AND unnecessary — there was never a markup hidden inside a line.
--
-- Consequently the stored `subtotal_amount` / `total_amount` are left untouched and remain
-- exactly right: with a zero markup, Σ quantity × quotedUnitPrice is the same sum as the old
-- Σ quantity × unitCost. Verified against all three offers before this was written.
--
-- ONE OFFER KEEPS AN ITEMISED MARKUP. The Balwaan trace priced its markup as its own cost line,
-- "Elecbits margin 15%" at ₹88,723, because typing it as a line was the only way to charge one.
-- It is left exactly as it is. Folding it into the three real lines would hide it as MCMA
-- intends, but it is 15.33% of them rather than 15%, so redistributing it would shift the
-- offer's total away from what was actually quoted and sent. A quote already issued is a
-- commercial document; rewriting one to look tidier is worse than an ugly row. New offers put
-- the markup on the line, where the customer never sees it.
--
-- The UNIT is the one thing not recoverable. Legacy lines carry a free-text `unitType`
-- ("assembly_smt", "bom_components", "pcb_fabrication", "margin") that predates the global
-- catalogue and has no id — and those are CHARGE TYPES, not units, so there is nothing to map
-- them onto faithfully. All of them become the real `uom-numbers` entry, as `0143` did: the
-- quantities are counts of boards, the `label` already says what the charge is, and the
-- alternative — a nullable uom — would put a legacy branch in every reader and both UIs
-- permanently.
UPDATE "assembly_quote_offers" AS o
SET "cost_breakdown" = rebuilt.lines
FROM (
  SELECT
    src.id,
    jsonb_agg(
      jsonb_build_object(
        'uom', jsonb_build_object(
          'id', 'c4bbbb02-6dd9-41c2-9871-155dfc02cc8f',
          'code', 'uom-numbers',
          'name', 'Numbers',
          'symbol', 'nos',
          'category', 'quantity'
        ),
        'packaging', NULL,
        'label', src.line->>'label',
        'quantity', (src.line->>'quantity')::int,
        -- Rendered to exactly two places, the form the pricing engine emits and the Zod money
        -- schema accepts: a legacy 13.7 becomes "13.70".
        'sourcedUnitCost', to_char((src.line->>'unitCost')::numeric, 'FM999999999999990.00'),
        'landedUnitCost', to_char((src.line->>'unitCost')::numeric, 'FM999999999999990.00'),
        'marginBps', 0,
        'quotedUnitPrice', to_char((src.line->>'unitCost')::numeric, 'FM999999999999990.00'),
        'amortization', COALESCE((src.line->>'amortization')::boolean, false)
      )
      -- Ordinality preserved: the sheet's line order is the order the vendor typed, and
      -- jsonb_agg without it is free to reorder.
      ORDER BY src.ord
    ) AS lines
  FROM (
    SELECT o2.id, line, ord
    FROM "assembly_quote_offers" o2,
         jsonb_array_elements(o2."cost_breakdown") WITH ORDINALITY AS t(line, ord)
    -- Only rows still in the old shape, so re-running this is a no-op rather than a reset of
    -- every margin to zero.
    WHERE NOT (line ? 'quotedUnitPrice')
  ) AS src
  GROUP BY src.id
) AS rebuilt
WHERE o.id = rebuilt.id;

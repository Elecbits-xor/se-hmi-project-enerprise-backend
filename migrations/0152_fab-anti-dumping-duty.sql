-- Data-only migration. No DDL: `cost_breakdown` is jsonb, so swapping keys inside it is a data
-- change and `db:generate` has nothing to diff.
--
-- Fabrication stops collecting basic customs duty and the social welfare surcharge, and collects
-- ANTI-DUMPING DUTY instead — a rate on the assessable (CIF) value, 30% on a JLCPCB-sourced
-- board and typed by hand otherwise.
--
-- Why fabrication carries fewer rates than component sourcing, which keeps BCD and SWS: the
-- difference is the classifier. Component sourcing resolves every part to an HSN code and reads
-- both rates from `hsn_import_rules`, so they cost nothing to populate and are correct per part.
-- Fabrication has no classifier — every rate there is typed by a human — so a rate that was left
-- at zero on every real quote made the form longer without making a price more accurate.
--
-- THE CONVERSION PRESERVES WHAT WAS QUOTED. BCD and SWS were both rates on the assessable value
-- by the time this runs (SWS as points, BCD directly), so the duty they levied together is a
-- single rate on the same base:
--
--     old duty = bcd% × assessable  +  swsOnDuty% × (bcd% × assessable)
--              = (bcd + bcd × swsOnDuty/100)% × assessable
--     new duty = antiDumpingDuty% × assessable
--
-- so setting `antiDumpingDuty = bcd + bcd × swsOnDuty / 100` reproduces the exact same landed
-- figure. On the rows here that is 10% BCD + 10%-of-duty SWS -> 11, and 0 + 0 -> 0.
--
-- It is deliberately NOT set to 30. Thirty per cent is the rate for a JLCPCB board quoted from
-- now on; applying it to quotes already given would revalue them, which is the one thing a
-- backfill must never do. The stored money is not recomputed at all — `landedUnitCost`,
-- `quotedUnitPrice` and the offer totals are what was actually quoted and stay exactly as they
-- are, the same posture migrations 0143 and 0149 took.
UPDATE "fab_quote_offers" AS o
SET "cost_breakdown" = converted.lines
FROM (
  SELECT
    src.id,
    jsonb_agg(
      -- Drop both old rates, add the single one, and keep every other field of the line intact.
      (l - 'basicCustomsDutyPct' - 'socialWelfareSurchargePct')
        || jsonb_build_object(
             'antiDumpingDuty',
             -- Trailing zeros stripped so the value reads as a number, not "11.000000".
             trim_scale(
               round(
                 COALESCE((l ->> 'basicCustomsDutyPct')::numeric, 0)
                   + COALESCE((l ->> 'basicCustomsDutyPct')::numeric, 0)
                     * COALESCE((l ->> 'socialWelfareSurchargePct')::numeric, 0)
                     / 100,
                 6
               )
             )
           )
      ORDER BY ord
    ) AS lines
  FROM "fab_quote_offers" src,
       LATERAL jsonb_array_elements(src."cost_breakdown") WITH ORDINALITY AS t(l, ord)
  -- Only rows still carrying the old shape. A second run finds none, so this is idempotent
  -- rather than re-deriving an already-converted rate from keys that are no longer there.
  WHERE src."cost_breakdown" IS NOT NULL
    AND jsonb_typeof(src."cost_breakdown") = 'array'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(src."cost_breakdown") AS e
      WHERE e ? 'basicCustomsDutyPct' OR e ? 'socialWelfareSurchargePct'
    )
  GROUP BY src.id
) AS converted
WHERE o.id = converted.id;
--> statement-breakpoint
-- Refuse to leave the table half-converted. A partial conversion would price some lines on one
-- duty model and some on another, and the two produce different money.
DO $$
DECLARE stale integer; missing integer;
BEGIN
  SELECT count(*) INTO stale
  FROM "fab_quote_offers" o, jsonb_array_elements(o."cost_breakdown") l
  WHERE l ? 'basicCustomsDutyPct' OR l ? 'socialWelfareSurchargePct';

  SELECT count(*) INTO missing
  FROM "fab_quote_offers" o, jsonb_array_elements(o."cost_breakdown") l
  WHERE NOT (l ? 'antiDumpingDuty');

  IF stale > 0 OR missing > 0 THEN
    RAISE EXCEPTION
      'fab anti-dumping conversion incomplete: % line(s) still carry a removed rate, % line(s) have no antiDumpingDuty',
      stale, missing;
  END IF;
END $$;

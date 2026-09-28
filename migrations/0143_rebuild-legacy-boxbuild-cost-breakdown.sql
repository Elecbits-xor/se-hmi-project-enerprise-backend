-- Data-only migration. `0142` renamed the COLUMNS but left `cost_breakdown` jsonb in its old
-- shape, so every sub-line saved before it lacks `uom`, `sourcedUnitCost`, `landedUnitCost`,
-- `marginBps` and `quotedUnitPrice`. The customer DTO multiplies `quantity × quotedUnitPrice`,
-- so reading any such quote is a 500 — which is how this was found.
--
-- Everything is recoverable except the UNIT. Old sub-lines carry the free text `unitType`
-- ("per_unit"), which predates the global catalogue and has no id. They are mapped to the real
-- `uom-numbers` entry: "per_unit" and "Numbers" mean the same thing, and the alternative — a
-- nullable uom — would put a legacy branch in every reader and both UIs permanently.
--
-- The margin RATE is recovered per category as `total_margin / total_sourced_cost`. It was a
-- single category-wide markup before this change, so one rate per category is exactly right;
-- there is no lost per-sub-line variation to reconstruct.
--
-- The stored category totals are NOT recomputed. They are what was actually quoted, and the
-- rebuilt sub-lines are a reconstruction beneath them — so a legacy breakdown may differ from
-- its category total by a paisa or two of rounding. New quotes reconcile exactly.
UPDATE "boxbuild_quote_lines" AS l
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
        'label', elem->>'label',
        'quantity', (elem->>'quantity')::int,
        'sourcedUnitCost', elem->>'unitCost',
        -- Box build applies no MCMA uplifts, so landed IS sourced. See note 62 §2.
        'landedUnitCost', elem->>'unitCost',
        'marginBps', src.bps,
        'quotedUnitPrice', to_char(
          round((elem->>'unitCost')::numeric * (1 + src.bps / 10000.0), 2),
          'FM9999999999990.00'
        ),
        'amortization', COALESCE((elem->>'amortization')::boolean, false)
      )
      -- `note` became `description` on the sub-line, because the category row already has a
      -- `note` of its own. Carried over only when the old row actually had one.
      || CASE WHEN elem ? 'note' AND elem->>'note' IS NOT NULL
              THEN jsonb_build_object('description', elem->>'note')
              ELSE '{}'::jsonb END
      ORDER BY ord
    ) AS lines
  FROM (
    SELECT
      q.id,
      q.cost_breakdown,
      CASE WHEN q.total_sourced_cost::numeric = 0 THEN 0
           ELSE round(q.total_margin::numeric / q.total_sourced_cost::numeric * 10000)
      END AS bps
    FROM "boxbuild_quote_lines" q
    WHERE q.cost_breakdown IS NOT NULL
      AND jsonb_path_exists(q.cost_breakdown, '$[*] ? (!exists(@.quotedUnitPrice))')
  ) AS src
  CROSS JOIN LATERAL jsonb_array_elements(src.cost_breakdown) WITH ORDINALITY AS t(elem, ord)
  GROUP BY src.id, src.bps
) AS rebuilt
WHERE l.id = rebuilt.id;

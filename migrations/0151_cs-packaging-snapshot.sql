ALTER TABLE "bom_quote_offers" ADD COLUMN "packaging" jsonb;--> statement-breakpoint
-- HAND-ADDED. `packaging` is now the CATALOGUE snapshot; the supplier's own wording moved to
-- `supplier_packaging` in 0150. Two different facts that shared one word: the snapshot says which
-- catalogue form this is, the supplier string says which orderable variation the price and MOQ
-- were frozen against.
--
-- Resolved best-effort, exactly as the application resolves a freshly fetched line: case-folded,
-- with the abbreviation distributors append stripped ("Cut Tape (CT)") and the trademark marks
-- they decorate with removed ("Digi-Reel®"), matched against name, code and symbol, plus the two
-- industry spellings of a reel.
--
-- A label that matches nothing stays NULL, and that is correct rather than lossy: "Each" is a
-- unit and not a packaging at all, and the supplier's original is still on the row either way. A
-- confident-looking wrong match would put the buyer's name on a packaging they did not agree to.
UPDATE "bom_quote_offers" AS o
SET "packaging" = jsonb_build_object('id', p."id", 'code', p."code", 'name', p."name")
FROM "global_packagings" p
WHERE p."status" = 'active'
  AND o."supplier_packaging" IS NOT NULL
  AND o."packaging" IS NULL
  AND regexp_replace(
        regexp_replace(lower(o."supplier_packaging"), '[®™]', '', 'g'),
        '\s*\([^)]*\)\s*$', ''
      ) = ANY (
        ARRAY[
          lower(p."name"),
          lower(p."code"),
          lower(coalesce(p."symbol", ''))
        ]
        ||
        -- The aliases the application carries, kept in step with jlcpcb-style provider wording.
        CASE p."code"
          WHEN 'pkg-reel' THEN ARRAY['tape & reel', 'tape and reel', 'digi-reel', 'digireel']
          ELSE ARRAY[]::text[]
        END
      );

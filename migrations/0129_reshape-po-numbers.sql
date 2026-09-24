-- Custom (scaffolded with `db:generate --custom`): a data move drizzle-kit cannot generate.
--
-- Note 52 §2, step 6. The PO numbers issued under the old counter read `PO/2026-27/0023`; every
-- one issued since 0127 reads `PO-2026-27-00024`. One column cannot go on meaning two shapes —
-- a buyer sorting their POs would get two interleaved series, and anyone matching on the format
-- would have to accept both for ever. So the old ones are reshaped, once, while there are 41.
--
-- This is a PURE RESHAPE, and that is only true because the series stayed on the financial year:
--
--     PO/2026-27/0023   ->   PO-2026-27-00023
--     ^^^ ^^^^^^^ ^^^^        same series, same number, wider padding
--
-- Nothing is re-bucketed, nothing is re-ordered, no number changes its position in its series,
-- and the mapping is one-to-one in both directions. Had the series moved to the calendar year
-- this would instead have been a genuine renumbering, with POs raised between January and March
-- colliding against those raised from April.
--
-- THREE columns hold a PO number, and the third needs care:
--
--   po_pi_agreements.po_number  (+ po_number_key)   41 rows — the document itself
--   orders.po_number                                32 rows — frozen at checkout
--   inwards.po_number                               87 rows, of which only 13 are OURS
--
-- `inwards.po_number` is documented as "Customer PO reference (external or manual)" and holds
-- whatever the gate typed: `PO-2026-7089`, `PO-OFFLINE-7704`, `PO-AUTO-7296`, and even a handful
-- of order numbers (`ORD/2026-27/0006`). None of those are ours to rewrite. Every statement below
-- therefore matches the EXACT shape the old allocator produced and nothing else — which is also
-- what makes the whole migration idempotent: after it runs, no row matches the pattern any more.

-- 1. The agreements. `po_number_key` is recomputed rather than reshaped separately, so it cannot
--    drift from the number it is the normalized form of.
--
--    No intermediate uniqueness violation is possible on `uq_po_pi_org_po_number`: the old shape
--    contains '/' and the new one does not, so the two value sets are disjoint and no row can
--    collide with a row that has not been rewritten yet.
UPDATE po_pi_agreements
SET po_number = 'PO-'
      || substring(po_number from 4 for 7)
      || '-' || lpad(substring(po_number from 12 for 4), 5, '0'),
    po_number_key = lower(
      'PO-' || substring(po_number from 4 for 7)
            || '-' || lpad(substring(po_number from 12 for 4), 5, '0')
    ),
    updated_at = now()
WHERE po_number ~ '^PO/[0-9]{4}-[0-9]{2}/[0-9]{4}$';
--> statement-breakpoint

-- 2. The orders, which froze the number at checkout. These are a COPY of the agreement's number,
--    not a second source of it, so they move with it or the order stops naming a real document.
UPDATE orders
SET po_number = 'PO-'
      || substring(po_number from 4 for 7)
      || '-' || lpad(substring(po_number from 12 for 4), 5, '0'),
    updated_at = now()
WHERE po_number ~ '^PO/[0-9]{4}-[0-9]{2}/[0-9]{4}$';
--> statement-breakpoint

-- 3. The receipts — only the 13 that carry a number this platform generated. The pattern is the
--    filter; everything a human typed at the gate is left exactly as typed.
UPDATE inwards
SET po_number = 'PO-'
      || substring(po_number from 4 for 7)
      || '-' || lpad(substring(po_number from 12 for 4), 5, '0'),
    updated_at = now()
WHERE po_number ~ '^PO/[0-9]{4}-[0-9]{2}/[0-9]{4}$';

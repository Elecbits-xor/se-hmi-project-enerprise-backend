-- Custom (scaffolded with `db:generate --custom`): a data move drizzle-kit cannot generate.
--
-- 0126 gave the agreement a PI number, and the PO allocator moved off `po_number_sequences` onto
-- `org_code_sequences` (kind 'po'). Two things have to happen before that table can be dropped.
--
-- 1. CARRY THE PO COUNTERS ACROSS. Without this the shared counter starts at 1 for every buyer,
--    and the next PO issued would be numbered 00001 while PO/2026-27/0023 already exists — two
--    live documents claiming the first PO of the year. The counters move verbatim: same org, same
--    financial-year series, same next_value, so the very next number continues the buyer's series.
--
-- 2. NUMBER THE PIs ALREADY ISSUED. 39 agreements reached pi_issued before the PI had a number.
--    Left null they are documents that cannot be referenced, while every PI issued from now on
--    carries one — the same column meaning two things depending on when it happened, which is the
--    condition 0098 was written to end for the PO.
--
-- Numbers are assigned in the order the PIs were actually issued, per VENDOR, per financial year,
-- so the series reads as a history rather than as whatever order the rows were stored in. The
-- financial year is computed the way `financialYear` computes it (turns on 1 April), and in UTC
-- rather than local time, which is how every one of these rows was originally stamped.
--
-- Idempotent throughout: re-running assigns nothing new, and the counters only ever move up.

-- 1. Carry each buyer's PO counter onto the shared table. `prefix` is taken from the constant the
--    allocator now seeds with ('PO-'), NOT from the old row's 'PO/': the stored prefix is what the
--    next number is printed with, and the next number is to be in the new shape.
INSERT INTO org_code_sequences (org_id, kind, series, next_value, prefix, updated_at)
SELECT s.org_id, 'po'::org_code_sequence_kind, s.series, s.next_value, 'PO-', now()
FROM po_number_sequences s
ON CONFLICT (org_id, kind, series) DO UPDATE
  -- greatest(), never a plain overwrite: if a PO has already been issued through the new path on
  -- this counter, rolling it back to the old table's value would re-hand a number already printed.
  SET next_value = greatest(org_code_sequences.next_value, excluded.next_value),
      updated_at = now();
--> statement-breakpoint

-- 2. Number every PI that was issued before the column existed, per vendor, per financial year, in
--    the order they were issued. `pi_issued_at` is null on rows that never got past po_accepted;
--    those are skipped and will be numbered when their PI is issued.
WITH to_number AS (
  SELECT a.id,
         a.vendor_org_id,
         CASE
           WHEN EXTRACT(MONTH FROM a.pi_issued_at AT TIME ZONE 'UTC') >= 4
             THEN EXTRACT(YEAR FROM a.pi_issued_at AT TIME ZONE 'UTC')
           ELSE EXTRACT(YEAR FROM a.pi_issued_at AT TIME ZONE 'UTC') - 1
         END::int AS fy_start,
         row_number() OVER (
           PARTITION BY a.vendor_org_id,
             CASE
               WHEN EXTRACT(MONTH FROM a.pi_issued_at AT TIME ZONE 'UTC') >= 4
                 THEN EXTRACT(YEAR FROM a.pi_issued_at AT TIME ZONE 'UTC')
               ELSE EXTRACT(YEAR FROM a.pi_issued_at AT TIME ZONE 'UTC') - 1
             END
           ORDER BY a.pi_issued_at, a.id
         ) AS seq
  FROM po_pi_agreements a
  WHERE a.pi_issued_at IS NOT NULL
    AND a.pi_number IS NULL
),
numbered AS (
  SELECT id,
         vendor_org_id,
         fy_start,
         'PI-'
           || fy_start || '-' || lpad(((fy_start + 1) % 100)::text, 2, '0')
           || '-' || lpad(seq::text, 5, '0') AS pi_number,
         seq
  FROM to_number
)
UPDATE po_pi_agreements a
SET pi_number = n.pi_number,
    pi_number_key = lower(btrim(n.pi_number)),
    updated_at = now()
FROM numbered n
WHERE a.id = n.id;
--> statement-breakpoint

-- 3. Seed each vendor's PI counter to what step 2 handed out, so the next PI issued continues the
--    series instead of colliding with a backfilled number.
INSERT INTO org_code_sequences (org_id, kind, series, next_value, prefix, updated_at)
SELECT a.vendor_org_id,
       'pi'::org_code_sequence_kind,
       split_part(a.pi_number, '-', 2) || '-' || split_part(a.pi_number, '-', 3),
       max(split_part(a.pi_number, '-', 4)::bigint),
       'PI-',
       now()
FROM po_pi_agreements a
WHERE a.pi_number IS NOT NULL
GROUP BY a.vendor_org_id, 2, 3
ON CONFLICT (org_id, kind, series) DO UPDATE
  SET next_value = greatest(org_code_sequences.next_value, excluded.next_value),
      updated_at = now();

-- Custom (scaffolded with `db:generate --custom`): a data move drizzle-kit cannot generate.
--
-- 0097 added the PO number; every agreement raised before it has none, and so does every order
-- placed against one. Left alone, the receipt at a buyer's gate would keep quoting the order
-- number for old deliveries and the real PO for new ones — the same column meaning two things
-- depending on when the order happened.
--
-- Numbers are assigned in the order the POs were actually issued, per buyer, per financial year,
-- so the series reads as a history rather than as whatever order the rows were stored in.
-- Idempotent throughout: re-running assigns nothing new, and the counter only ever moves up.

-- 1. Number the agreements that have none. The financial year is computed in UTC to match
-- `financialYear()` in the application, which uses getUTCMonth/getUTCFullYear — reading these
-- timestamps in the server's local zone would put an early-April PO in the previous year.
WITH fy AS (
  SELECT a.id,
         a.customer_org_id,
         coalesce(a.po_issued_at, a.created_at) AS issued_at,
         (CASE
            WHEN extract(month from (coalesce(a.po_issued_at, a.created_at) at time zone 'UTC')) >= 4
            THEN extract(year from (coalesce(a.po_issued_at, a.created_at) at time zone 'UTC'))
            ELSE extract(year from (coalesce(a.po_issued_at, a.created_at) at time zone 'UTC')) - 1
          END)::int AS start_year
  FROM "po_pi_agreements" a
  WHERE a."po_number" IS NULL
), numbered AS (
  SELECT fy.id,
         fy.start_year::text || '-' || lpad(((fy.start_year + 1) % 100)::text, 2, '0') AS series,
         row_number() OVER (
           PARTITION BY fy.customer_org_id, fy.start_year
           ORDER BY fy.issued_at, fy.id
         ) AS rn
  FROM fy
)
UPDATE "po_pi_agreements" a
SET "po_number" = 'PO/' || n.series || '/' || lpad(n.rn::text, 4, '0'),
    "po_number_key" = lower(trim('PO/' || n.series || '/' || lpad(n.rn::text, 4, '0')))
FROM numbered n
WHERE a."id" = n."id" AND a."po_number" IS NULL;
--> statement-breakpoint

-- 2. Move each buyer's counter past what was just handed out, so the next live allocation cannot
-- reissue a number this backfill used. Derived from the numbers themselves rather than from the
-- CTE above, so it is correct even if step 1 assigned nothing on a re-run. GREATEST never lowers
-- a counter that is already ahead.
INSERT INTO "po_number_sequences" ("org_id", "series", "next_value", "prefix")
SELECT a."customer_org_id",
       split_part(a."po_number", '/', 2) AS series,
       max(split_part(a."po_number", '/', 3)::int) AS next_value,
       'PO/'
FROM "po_pi_agreements" a
WHERE a."po_number" IS NOT NULL
GROUP BY 1, 2
ON CONFLICT ("org_id", "series") DO UPDATE
SET "next_value" = GREATEST("po_number_sequences"."next_value", excluded."next_value"),
    "updated_at" = now();
--> statement-breakpoint

-- 3. Stamp the PO onto the orders placed against each agreement. `(project_id, seller_org_id)` is
-- the only link between the two — an order carries no agreement id — and it is unique on the
-- agreement side (`uq_po_pi_project_vendor`), so this matches at most one row per order.
UPDATE "orders" o
SET "po_number" = a."po_number"
FROM "po_pi_agreements" a
WHERE a."project_id" = o."project_id"
  AND a."vendor_org_id" = o."seller_org_id"
  AND a."po_number" IS NOT NULL
  AND o."po_number" IS NULL;

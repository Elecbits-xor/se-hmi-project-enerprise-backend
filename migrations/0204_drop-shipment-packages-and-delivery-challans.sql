-- HAND-ORDERED. `drizzle-kit` generated these five statements; the order below is not the order
-- it emitted, and the generated form CANNOT RUN. Same reason as 0047 and 0081.
--
-- What it emitted was:
--
--   DROP TABLE "delivery_challans" CASCADE;
--   ALTER TABLE "shipment_documents" DROP CONSTRAINT "..._delivery_challans_id_fk";
--   ALTER TABLE "shipment_documents" DROP COLUMN "delivery_challan_id";
--
-- CASCADE drops the dependent foreign key along with the table, so by the time the explicit
-- DROP CONSTRAINT runs there is nothing left to drop and Postgres raises
--   constraint "shipment_documents_delivery_challan_id_delivery_challans_id_fk" ... does not exist
-- which fails the whole migration. Verified against a local copy of the shared database before
-- this file was reordered.
--
-- Taking the dependency down first makes the table drop ordinary, which is why CASCADE is also
-- gone: nothing depends on `delivery_challans` once the column above is removed (checked on the
-- shared database — that FK was its only dependent), and a bare DROP TABLE then FAILS LOUDLY if
-- someone adds a new reference to it before this ships, where CASCADE would silently destroy it.
--
-- WHAT THIS REMOVES, and why it is safe to remove it now rather than with 0203:
--
--   `delivery_challans`                      retired onto `shipment_documents` by 0203
--   `shipment_documents.delivery_challan_id` the pointer into it
--   `shipments.packages`                     superseded by `box_count` / `total_weight_kg` (0201)
--
-- ALL THREE ARE STILL READ BY THE PREVIOUS RELEASE. This migration must not reach a database
-- until the code that stopped reading them is fully rolled out, and `shipments.packages` must
-- not be dropped until `db:backfill-shipment-box-count` has run — the jsonb is the only source
-- for the counts and weights that backfill copies.

ALTER TABLE "shipment_documents" DROP CONSTRAINT "shipment_documents_delivery_challan_id_delivery_challans_id_fk";--> statement-breakpoint
ALTER TABLE "shipment_documents" DROP COLUMN "delivery_challan_id";--> statement-breakpoint
ALTER TABLE "delivery_challans" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "delivery_challans";--> statement-breakpoint
ALTER TABLE "shipments" DROP COLUMN "packages";

ALTER TABLE "shipment_documents" DROP CONSTRAINT "uq_shipment_documents_shipment_kind";--> statement-breakpoint
ALTER TABLE "shipment_documents" DROP CONSTRAINT "shipment_documents_source_shape";--> statement-breakpoint
ALTER TABLE "shipment_documents" DROP CONSTRAINT "shipment_documents_generated_kind";--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD COLUMN "cancel_reason" text;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "challan_purpose" "delivery_challan_purpose";--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "challan_notes" text;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_shipment_documents_live_shipment_kind" ON "shipment_documents" USING btree ("shipment_id","kind") WHERE "shipment_documents"."cancelled_at" IS NULL;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_cancel_pair" CHECK (("shipment_documents"."cancelled_at" IS NULL) = ("shipment_documents"."cancel_reason" IS NULL));--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_source_shape" CHECK ("shipment_documents"."source" = 'generated' OR "shipment_documents"."document_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_generated_kind" CHECK ("shipment_documents"."source" = 'uploaded' OR "shipment_documents"."kind"::text IN ('delivery_challan', 'shipping_label'));--> statement-breakpoint

-- ---------------------------------------------------------------------------
-- HAND-WRITTEN BELOW THIS LINE (docs/46 decision 10). Everything above is what
-- `drizzle-kit generate` emitted; everything below is DATA and a TRIGGER, neither of which
-- drizzle can express. It rides in this migration rather than a script because the columns above
-- are useless until it has run and the rows it recreates cannot be rebuilt once
-- `delivery_challans` is dropped by B2 — the same reason migrations/0174 carries its own
-- backfill. Idempotent throughout, so a re-run after a partial failure is safe.
-- ---------------------------------------------------------------------------

-- 1. The challan's intent moves onto the consignment. From the LIVE challan only: one
--    consignment, one challan intent, and a voided one's purpose is not what the consignment
--    currently means.
UPDATE "shipments" s
SET "challan_purpose" = dc."purpose",
    "challan_notes"   = dc."notes",
    "updated_at"      = now()
FROM "delivery_challans" dc
WHERE dc."shipment_id" = s."id"
  AND dc."cancelled_at" IS NULL
  AND s."challan_purpose" IS NULL;--> statement-breakpoint

-- 2. The number and the date move onto the row that already points at the challan. `doc_number`
--    is null on all seven generated rows today; the number is read through the join, which is
--    the join B2 removes.
UPDATE "shipment_documents" sd
SET "doc_number" = dc."challan_number",
    "doc_date"   = dc."challan_date",
    "updated_at" = now()
FROM "delivery_challans" dc
WHERE dc."id" = sd."delivery_challan_id"
  AND sd."doc_number" IS NULL;--> statement-breakpoint

-- 3. THE VOIDED CHALLANS HAVE NO ROW AT ALL. Cancelling deleted it, because `(shipment_id, kind)`
--    was unconditionally unique and a re-issue needed the slot. The partial index above is what
--    lets them exist beside the live one, so they are recreated here — five rows, three of which
--    had a rendered PDF that went out to somebody.
--
--    Without this the void trail is lost with the table: two consignments have three challans
--    each, and "what happened to EL-DC-26-0005" would have no answer.
--
--    `created_at` / `created_by_membership_id` take the challan's `issued_at` / `issued_by`,
--    which decision 10 records as already equivalent. The file is matched by `filekey`, so a
--    voided challan's PDF stays reachable from the consignment's paperwork.
INSERT INTO "shipment_documents" (
  "org_id", "shipment_id", "kind", "source", "document_id", "delivery_challan_id",
  "doc_number", "doc_date", "cancelled_at", "cancel_reason",
  "created_by_membership_id", "created_at", "updated_at"
)
SELECT dc."org_id", dc."shipment_id", 'delivery_challan', 'generated', d."id", dc."id",
       dc."challan_number", dc."challan_date", dc."cancelled_at", dc."cancel_reason",
       dc."issued_by_membership_id", dc."issued_at", now()
FROM "delivery_challans" dc
LEFT JOIN "documents" d
  ON d."filekey" = dc."document_key" AND d."org_id" = dc."org_id"
WHERE dc."cancelled_at" IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM "shipment_documents" sd WHERE sd."delivery_challan_id" = dc."id"
  );--> statement-breakpoint

-- 4. Refuse to delete a consignment that carries a document WE issued (decision 10, question 4).
--
--    A service-level check cannot do this: a cascade reaching `shipments` from another table
--    deletes the row without the service ever running, and `shipment_documents.shipment_id` is
--    CASCADE — so a deleted consignment would silently take its numbered challan with it and
--    leave an unexplained gap in a series an auditor reads end to end.
--
--    An FK cannot be conditional, and the condition is the whole point: UPLOADED rows still
--    cascade, because an attached file is just an attachment. A numbered document is not.
--
--    The cost is that this surfaces as a database exception rather than a friendly 409, so the
--    delete path catches `restrict_violation` and translates it.
CREATE OR REPLACE FUNCTION shipments_block_delete_with_generated_docs() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM shipment_documents
    WHERE shipment_id = OLD.id AND source = 'generated'
  ) THEN
    RAISE EXCEPTION 'shipment % carries an issued document and cannot be deleted', OLD.id
      USING ERRCODE = 'restrict_violation';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint

DROP TRIGGER IF EXISTS "trg_shipments_block_delete_with_generated_docs" ON "shipments";--> statement-breakpoint

CREATE TRIGGER "trg_shipments_block_delete_with_generated_docs"
  BEFORE DELETE ON "shipments"
  FOR EACH ROW EXECUTE FUNCTION shipments_block_delete_with_generated_docs();

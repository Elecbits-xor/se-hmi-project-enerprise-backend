ALTER TABLE "shipment_items" DROP CONSTRAINT "shipment_items_inspection_consistent";--> statement-breakpoint
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_inspection_consistent" CHECK (("shipment_items"."received_qty" IS NULL AND "shipment_items"."accepted_qty" IS NULL AND "shipment_items"."rejected_qty" IS NULL)
          OR ("shipment_items"."received_qty" IS NOT NULL AND "shipment_items"."accepted_qty" IS NULL AND "shipment_items"."rejected_qty" IS NULL
              AND "shipment_items"."received_qty" >= 0 AND "shipment_items"."received_qty" <= "shipment_items"."quantity")
          OR ("shipment_items"."received_qty" IS NOT NULL AND "shipment_items"."accepted_qty" IS NOT NULL AND "shipment_items"."rejected_qty" IS NOT NULL
              AND "shipment_items"."received_qty" >= 0 AND "shipment_items"."accepted_qty" >= 0 AND "shipment_items"."rejected_qty" >= 0
              AND "shipment_items"."accepted_qty" + "shipment_items"."rejected_qty" = "shipment_items"."received_qty"
              AND "shipment_items"."received_qty" <= "shipment_items"."quantity"));
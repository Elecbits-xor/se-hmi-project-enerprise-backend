-- Dispatch (docs/28): shipments, shipment_items, shipment_events, plus the order status split.
--
-- HAND-WRITTEN, replacing what `drizzle-kit generate` produced, which could not run. Three of its
-- statements would have failed against this database:
--
--   1. `ALTER TYPE service_type ADD VALUE 'boxbuild'` — already applied by 0080. drizzle emitted it
--      because migrations/meta/0080_snapshot.json does not record that value; the snapshot is stale,
--      so the diff was computed against a baseline that does not match the database. Dropped here.
--   2. `DROP TYPE order_status` — refused while uq_active_order_per_project_seller exists, because
--      that partial index's predicate casts to the type. It is now dropped first and recreated after.
--   3. `... USING status::order_status` — every existing row holds 'awaiting_payment', which is not
--      in the new five-value type. The rows are mapped to 'open' while the column is text (§3.1).
--
-- The whole file runs in one transaction (drizzle's migrator), so a failure leaves nothing behind.

CREATE TYPE "public"."order_closed_reason" AS ENUM('completed', 'short_closed', 'superseded');--> statement-breakpoint
CREATE TYPE "public"."order_fulfilment_status" AS ENUM('unfulfilled', 'partially_dispatched', 'dispatched', 'partially_delivered', 'delivered', 'partially_received', 'received');--> statement-breakpoint
CREATE TYPE "public"."order_payment_status" AS ENUM('unpaid', 'partially_paid', 'paid');--> statement-breakpoint
CREATE TYPE "public"."order_release_rule" AS ENUM('on_delivery', 'before_dispatch');--> statement-breakpoint
CREATE TYPE "public"."shipment_event_source" AS ENUM('vendor', 'carrier', 'customer', 'platform');--> statement-breakpoint
CREATE TYPE "public"."shipment_item_resolution" AS ENUM('pending_replacement', 'replaced', 'pending_credit', 'written_off');--> statement-breakpoint
CREATE TYPE "public"."shipment_status" AS ENUM('draft', 'ready_to_dispatch', 'dispatched', 'delivered', 'received', 'returned', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."shipment_tracking_status" AS ENUM('not_dispatched', 'picked_up', 'in_transit', 'out_for_delivery', 'delivery_attempted', 'delayed', 'exception', 'delivered', 'returned_to_origin');--> statement-breakpoint

-- Adding a value is allowed inside a transaction on PG 12+; USING it in the same transaction is
-- not, and nothing here does. 'boxbuild' is deliberately NOT re-added to service_type (note 1).
ALTER TYPE "public"."number_sequence_kind" ADD VALUE 'shipment';--> statement-breakpoint

CREATE TABLE "shipment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"code" text NOT NULL,
	"source" "shipment_event_source" NOT NULL,
	"description" text NOT NULL,
	"location" text,
	"occurred_at" timestamp with time zone NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor_membership_id" uuid,
	"external_event_id" text,
	"raw_payload" jsonb,
	CONSTRAINT "uq_shipment_events_external" UNIQUE("shipment_id","source","external_event_id")
);
--> statement-breakpoint
CREATE TABLE "shipment_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"shipment_id" uuid NOT NULL,
	"order_item_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"quantity" integer NOT NULL,
	"shipped_mpn" text,
	"manufacturer" text,
	"date_code" text,
	"lot_number" text,
	"country_of_origin" text,
	"packaging" text,
	"received_qty" integer,
	"accepted_qty" integer,
	"rejected_qty" integer,
	"rejection_reason" text,
	"resolution" "shipment_item_resolution",
	"replacement_of_shipment_item_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_shipment_items_shipment_line" UNIQUE("shipment_id","order_item_id"),
	CONSTRAINT "shipment_items_quantity_positive" CHECK ("shipment_items"."quantity" > 0),
	CONSTRAINT "shipment_items_inspection_consistent" CHECK (("shipment_items"."received_qty" IS NULL AND "shipment_items"."accepted_qty" IS NULL AND "shipment_items"."rejected_qty" IS NULL)
          OR ("shipment_items"."received_qty" IS NOT NULL AND "shipment_items"."accepted_qty" IS NOT NULL AND "shipment_items"."rejected_qty" IS NOT NULL
              AND "shipment_items"."received_qty" >= 0 AND "shipment_items"."accepted_qty" >= 0 AND "shipment_items"."rejected_qty" >= 0
              AND "shipment_items"."accepted_qty" + "shipment_items"."rejected_qty" = "shipment_items"."received_qty"
              AND "shipment_items"."received_qty" <= "shipment_items"."quantity"))
);
--> statement-breakpoint
CREATE TABLE "shipments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"seller_org_id" uuid NOT NULL,
	"shipment_number" text NOT NULL,
	"status" "shipment_status" DEFAULT 'draft' NOT NULL,
	"tracking_status" "shipment_tracking_status" DEFAULT 'not_dispatched' NOT NULL,
	"ship_to_snapshot" jsonb NOT NULL,
	"ship_from_snapshot" jsonb,
	"carrier" text,
	"tracking_number" text,
	"tracking_url" text,
	"e_way_bill_number" text,
	"e_way_bill_generated_at" timestamp with time zone,
	"e_way_bill_valid_until" timestamp with time zone,
	"packages" jsonb,
	"cancel_reason" text,
	"return_reason" text,
	"note" text,
	"ready_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"expected_delivery_at" timestamp with time zone,
	"delivered_at" timestamp with time zone,
	"received_at" timestamp with time zone,
	"cancelled_at" timestamp with time zone,
	"returned_at" timestamp with time zone,
	"last_tracked_at" timestamp with time zone,
	"created_by_membership_id" uuid,
	"dispatched_by_membership_id" uuid,
	"delivered_by_membership_id" uuid,
	"received_by_membership_id" uuid,
	"cancelled_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "shipments_shipment_number_unique" UNIQUE("shipment_number")
);
--> statement-breakpoint

ALTER TABLE "order_items" ADD COLUMN "cancelled_quantity" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "payment_status" "order_payment_status" DEFAULT 'unpaid' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "fulfilment_status" "order_fulfilment_status" DEFAULT 'unfulfilled' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "release_rule" "order_release_rule" DEFAULT 'on_delivery' NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "closed_reason" "order_closed_reason";--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "held_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "hold_reason" text;--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- The status rebuild (docs/28 §3.1, §13.3). Order matters throughout.
-- ---------------------------------------------------------------------------------------------

-- The index predicate casts to order_status, so it pins the type. Drop it first, recreate it last.
DROP INDEX IF EXISTS "uq_active_order_per_project_seller";--> statement-breakpoint

-- The default is also typed, and would block the type drop.
ALTER TABLE "orders" ALTER COLUMN "status" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "status" SET DATA TYPE text USING "status"::text;--> statement-breakpoint

-- MONEY first, while the old values are still readable — but derived from `amount_paid`, not from
-- the old status. amount_paid is the source of truth, and it is also right for a cancelled or
-- expired order that had been part-paid, which the old status could not describe.
UPDATE "orders" SET "payment_status" = (CASE
    WHEN "total_amount" > 0 AND "amount_paid" >= "total_amount" THEN 'paid'
    WHEN "amount_paid" > 0 THEN 'partially_paid'
    ELSE 'unpaid'
  END)::"public"."order_payment_status";--> statement-breakpoint

-- LIFECYCLE second. All four dead values meant the same thing about the agreement — it is running.
-- `fulfilment_status` needs no backfill: nothing has ever shipped, so the 'unfulfilled' default is
-- already correct for every row.
UPDATE "orders" SET "status" = 'open'
  WHERE "status" IN ('awaiting_payment', 'partially_paid', 'paid', 'fulfilled');--> statement-breakpoint

DROP TYPE "public"."order_status";--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('draft', 'open', 'closed', 'cancelled', 'expired');--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "status" SET DATA TYPE "public"."order_status" USING "status"::"public"."order_status";--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "status" SET DEFAULT 'draft';--> statement-breakpoint

-- Same predicate as before: 'closed' still holds the slot, one live order per (project, seller) (D10).
CREATE UNIQUE INDEX "uq_active_order_per_project_seller" ON "orders" USING btree ("project_id","seller_org_id") WHERE "status" NOT IN ('cancelled', 'expired');--> statement-breakpoint

-- ---------------------------------------------------------------------------------------------
-- Foreign keys, unique constraints and indexes.
-- ---------------------------------------------------------------------------------------------

ALTER TABLE "shipment_events" ADD CONSTRAINT "shipment_events_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_events" ADD CONSTRAINT "shipment_events_actor_membership_id_memberships_id_fk" FOREIGN KEY ("actor_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "uq_order_items_id_order" UNIQUE("id","order_id");--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "uq_orders_id_org_seller" UNIQUE("id","org_id","seller_org_id");--> statement-breakpoint
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_replacement_of_shipment_item_id_shipment_items_id_fk" FOREIGN KEY ("replacement_of_shipment_item_id") REFERENCES "public"."shipment_items"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_order_item_fk" FOREIGN KEY ("order_item_id","order_id") REFERENCES "public"."order_items"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_dispatched_by_membership_id_memberships_id_fk" FOREIGN KEY ("dispatched_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_delivered_by_membership_id_memberships_id_fk" FOREIGN KEY ("delivered_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_received_by_membership_id_memberships_id_fk" FOREIGN KEY ("received_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_cancelled_by_membership_id_memberships_id_fk" FOREIGN KEY ("cancelled_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_fk" FOREIGN KEY ("order_id","org_id","seller_org_id") REFERENCES "public"."orders"("id","org_id","seller_org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_shipment_events_shipment" ON "shipment_events" USING btree ("shipment_id","occurred_at");--> statement-breakpoint
CREATE INDEX "idx_shipment_items_shipment" ON "shipment_items" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "idx_shipment_items_order_item" ON "shipment_items" USING btree ("order_item_id");--> statement-breakpoint
CREATE INDEX "idx_shipments_order" ON "shipments" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_shipments_project" ON "shipments" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_shipments_seller_status" ON "shipments" USING btree ("seller_org_id","status");--> statement-breakpoint
CREATE INDEX "idx_shipments_org_status" ON "shipments" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_shipments_tracking_active" ON "shipments" USING btree ("tracking_status","last_tracked_at") WHERE "shipments"."status" = 'dispatched';

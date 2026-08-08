CREATE TYPE "public"."address_type" AS ENUM('shipping');--> statement-breakpoint
CREATE TYPE "public"."installment_kind" AS ENUM('financial', 'milestone');--> statement-breakpoint
CREATE TYPE "public"."installment_status" AS ENUM('pending', 'awaiting_payment', 'paid', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."line_type" AS ENUM('service', 'fee', 'shipping', 'discount', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."number_sequence_kind" AS ENUM('order');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('draft', 'awaiting_payment', 'partially_paid', 'paid', 'fulfilled', 'cancelled', 'expired');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('razorpay');--> statement-breakpoint
CREATE TYPE "public"."payment_status" AS ENUM('created', 'pending', 'authorized', 'captured', 'failed', 'cancelled', 'refunded', 'partially_refunded');--> statement-breakpoint
CREATE TYPE "public"."service_type" AS ENUM('component_sourcing');--> statement-breakpoint
CREATE TABLE "addresses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"type" "address_type" NOT NULL,
	"label" text,
	"line1" text NOT NULL,
	"line2" text,
	"city" text,
	"state" text,
	"state_code" text,
	"postal_code" text,
	"country" char(2),
	"contact_name" text,
	"contact_phone" text,
	"details" jsonb,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "billing_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"legal_name" text NOT NULL,
	"trade_name" text,
	"tax_id" text,
	"tax_id_type" text,
	"line1" text,
	"line2" text,
	"city" text,
	"state" text,
	"state_code" text,
	"postal_code" text,
	"country" char(2),
	"email" text,
	"phone" text,
	"is_default" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "order_installments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"label" text,
	"kind" "installment_kind" NOT NULL,
	"amount" bigint NOT NULL,
	"status" "installment_status" DEFAULT 'pending' NOT NULL,
	"due_date" date,
	"settled_payment_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_order_installments_seq" UNIQUE("order_id","sequence")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"installment_id" uuid,
	"line_type" "line_type" NOT NULL,
	"service_type" "service_type",
	"ref_type" text,
	"ref_id" uuid,
	"name" text NOT NULL,
	"description" text,
	"tax_code" text,
	"quantity" integer NOT NULL,
	"unit" text,
	"unit_amount" bigint NOT NULL,
	"gross_amount" bigint NOT NULL,
	"discount_amount" bigint DEFAULT 0 NOT NULL,
	"taxable_amount" bigint NOT NULL,
	"tax_rate_bps" integer DEFAULT 0 NOT NULL,
	"tax_amount" bigint DEFAULT 0 NOT NULL,
	"tax_components" jsonb,
	"line_total" bigint NOT NULL,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid,
	"order_number" text NOT NULL,
	"status" "order_status" DEFAULT 'draft' NOT NULL,
	"currency" char(3) DEFAULT 'INR' NOT NULL,
	"subtotal_amount" bigint NOT NULL,
	"discount_amount" bigint DEFAULT 0 NOT NULL,
	"tax_amount" bigint NOT NULL,
	"tax_summary" jsonb,
	"rounding_amount" bigint DEFAULT 0 NOT NULL,
	"total_amount" bigint NOT NULL,
	"amount_paid" bigint DEFAULT 0 NOT NULL,
	"place_of_supply" text,
	"seller_tax_id" text,
	"seller_tax_id_type" text,
	"buyer_tax_id" text,
	"buyer_tax_id_type" text,
	"billing_snapshot" jsonb,
	"shipping_snapshot" jsonb,
	"notes" jsonb,
	"expires_at" timestamp with time zone,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orders_order_number_unique" UNIQUE("order_number")
);
--> statement-breakpoint
CREATE TABLE "payment_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"payment_id" uuid,
	"provider" "payment_provider" NOT NULL,
	"dedupe_key" text NOT NULL,
	"event_type" text NOT NULL,
	"signature_verified" boolean DEFAULT false NOT NULL,
	"raw_payload" jsonb,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_events_dedupe_key_unique" UNIQUE("dedupe_key")
);
--> statement-breakpoint
CREATE TABLE "payments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"installment_id" uuid NOT NULL,
	"provider" "payment_provider" NOT NULL,
	"amount" bigint NOT NULL,
	"currency" char(3) DEFAULT 'INR' NOT NULL,
	"status" "payment_status" DEFAULT 'created' NOT NULL,
	"provider_order_id" text,
	"provider_payment_id" text,
	"idempotency_key" text NOT NULL,
	"method" text,
	"error_code" text,
	"error_description" text,
	"amount_refunded" bigint DEFAULT 0 NOT NULL,
	"captured_at" timestamp with time zone,
	"notes" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payments_provider_order_id_unique" UNIQUE("provider_order_id"),
	CONSTRAINT "payments_provider_payment_id_unique" UNIQUE("provider_payment_id"),
	CONSTRAINT "payments_idempotency_key_unique" UNIQUE("idempotency_key")
);
--> statement-breakpoint
CREATE TABLE "number_sequences" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "number_sequence_kind" NOT NULL,
	"series" text NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_number_sequences" UNIQUE("kind","series")
);
--> statement-breakpoint
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "billing_profiles" ADD CONSTRAINT "billing_profiles_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_installments" ADD CONSTRAINT "order_installments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_installment_id_order_installments_id_fk" FOREIGN KEY ("installment_id") REFERENCES "public"."order_installments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_project_id_cs_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."cs_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_events" ADD CONSTRAINT "payment_events_payment_id_payments_id_fk" FOREIGN KEY ("payment_id") REFERENCES "public"."payments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payments" ADD CONSTRAINT "payments_installment_id_order_installments_id_fk" FOREIGN KEY ("installment_id") REFERENCES "public"."order_installments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_addresses_org_type" ON "addresses" USING btree ("org_id","type");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_addresses_default" ON "addresses" USING btree ("org_id","type") WHERE is_default;--> statement-breakpoint
CREATE INDEX "idx_billing_profiles_org" ON "billing_profiles" USING btree ("org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_billing_profiles_default" ON "billing_profiles" USING btree ("org_id") WHERE is_default;--> statement-breakpoint
CREATE INDEX "idx_order_items_order" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_orders_org" ON "orders" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_orders_project" ON "orders" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_payment_events_payment" ON "payment_events" USING btree ("payment_id");--> statement-breakpoint
CREATE INDEX "idx_payments_order" ON "payments" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_active_payment_per_installment" ON "payments" USING btree ("installment_id") WHERE "payments"."status" in ('created', 'pending', 'authorized');
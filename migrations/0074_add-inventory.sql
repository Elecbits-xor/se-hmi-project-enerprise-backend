CREATE TYPE "public"."component_packaging" AS ENUM('cut_tape', 'tape_and_reel', 'partial_reel', 'tray', 'tube', 'bulk', 'bag', 'box');--> statement-breakpoint
CREATE TABLE "inventory_item_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inventory_item_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"created_by_membership_id" uuid,
	"details" jsonb,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inventory_item_packagings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inventory_item_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"packaging" "component_packaging" NOT NULL,
	"supplier_part_number" text,
	"stock" integer DEFAULT 0 NOT NULL,
	"moq" integer,
	"lead_time_days" integer,
	"currency" char(3) NOT NULL,
	"price_breaks" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inventory_packagings_item_packaging" UNIQUE("inventory_item_id","packaging")
);
--> statement-breakpoint
CREATE TABLE "inventory_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"component_id" uuid,
	"mpn_key" text NOT NULL,
	"mpn" text NOT NULL,
	"manufacturer" text,
	"internal_part_number" text NOT NULL,
	"internal_part_number_key" text NOT NULL,
	"description" text,
	"location" text,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inventory_items_org_mpn" UNIQUE("org_id","mpn_key"),
	CONSTRAINT "uq_inventory_items_org_internal_pn" UNIQUE("org_id","internal_part_number_key"),
	CONSTRAINT "uq_inventory_items_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "inventory_part_number_sequences" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text DEFAULT 'IPN-' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "inventory_item_events" ADD CONSTRAINT "inventory_item_events_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_item_events" ADD CONSTRAINT "inventory_item_events_item_fk" FOREIGN KEY ("inventory_item_id","org_id") REFERENCES "public"."inventory_items"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_item_packagings" ADD CONSTRAINT "inventory_item_packagings_item_fk" FOREIGN KEY ("inventory_item_id","org_id") REFERENCES "public"."inventory_items"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inventory_part_number_sequences" ADD CONSTRAINT "inventory_part_number_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inventory_item_events_item" ON "inventory_item_events" USING btree ("inventory_item_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_inventory_item_events_org" ON "inventory_item_events" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_inventory_packagings_item" ON "inventory_item_packagings" USING btree ("inventory_item_id");--> statement-breakpoint
CREATE INDEX "idx_inventory_packagings_org" ON "inventory_item_packagings" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_inventory_packagings_in_stock" ON "inventory_item_packagings" USING btree ("org_id","stock") WHERE "inventory_item_packagings"."stock" > 0;--> statement-breakpoint
CREATE INDEX "idx_inventory_items_org" ON "inventory_items" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_inventory_items_component" ON "inventory_items" USING btree ("component_id");--> statement-breakpoint
CREATE INDEX "idx_inventory_items_mpn_key" ON "inventory_items" USING btree ("mpn_key");--> statement-breakpoint
CREATE INDEX "idx_inventory_items_mpn_trgm" ON "inventory_items" USING gin ("mpn" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_inventory_items_internal_pn_trgm" ON "inventory_items" USING gin ("internal_part_number" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_inventory_items_description_trgm" ON "inventory_items" USING gin ("description" gin_trgm_ops);
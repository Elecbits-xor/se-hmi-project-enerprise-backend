CREATE TYPE "public"."stock_reservation_action" AS ENUM('reserved', 'increased', 'decreased', 'released', 'auto_released', 'consumed');--> statement-breakpoint
CREATE TYPE "public"."stock_reservation_status" AS ENUM('active', 'released', 'consumed');--> statement-breakpoint
CREATE TABLE "stock_reservation_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"reservation_id" uuid NOT NULL,
	"action" "stock_reservation_action" NOT NULL,
	"quantity_before" bigint NOT NULL,
	"quantity_after" bigint NOT NULL,
	"note" text,
	"membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_reservation_events_quantity_chk" CHECK ("stock_reservation_events"."quantity_before" >= 0 AND "stock_reservation_events"."quantity_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_reservations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"material_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"quantity" bigint NOT NULL,
	"status" "stock_reservation_status" DEFAULT 'active' NOT NULL,
	"hold_until" date,
	"note" text,
	"created_by_membership_id" uuid,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"released_at" timestamp with time zone,
	CONSTRAINT "uq_stock_reservations_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "stock_reservations_quantity_chk" CHECK ("stock_reservations"."quantity" >= 0),
	CONSTRAINT "stock_reservations_active_quantity_chk" CHECK ("stock_reservations"."status" <> 'active' OR "stock_reservations"."quantity" > 0),
	CONSTRAINT "stock_reservations_released_at_chk" CHECK (("stock_reservations"."status" = 'active') = ("stock_reservations"."released_at" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "stock_reservation_events" ADD CONSTRAINT "stock_reservation_events_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_events" ADD CONSTRAINT "stock_reservation_events_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservation_events" ADD CONSTRAINT "stock_reservation_events_reservation_fk" FOREIGN KEY ("reservation_id","org_id") REFERENCES "public"."stock_reservations"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_reservations" ADD CONSTRAINT "stock_reservations_item_fk" FOREIGN KEY ("material_id","org_id") REFERENCES "public"."materials"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_stock_reservation_events_reservation" ON "stock_reservation_events" USING btree ("reservation_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_stock_reservations_active" ON "stock_reservations" USING btree ("org_id","material_id","project_id") WHERE "stock_reservations"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_stock_reservations_active_item" ON "stock_reservations" USING btree ("org_id","material_id") WHERE "stock_reservations"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_stock_reservations_active_project" ON "stock_reservations" USING btree ("org_id","project_id") WHERE "stock_reservations"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_stock_reservations_active_hold" ON "stock_reservations" USING btree ("hold_until") WHERE "stock_reservations"."status" = 'active' AND "stock_reservations"."hold_until" IS NOT NULL;
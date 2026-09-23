CREATE TYPE "public"."container_status" AS ENUM('active', 'disabled');--> statement-breakpoint
ALTER TYPE "public"."org_code_sequence_kind" ADD VALUE 'container';--> statement-breakpoint
CREATE TABLE "containers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"container_type_id" uuid NOT NULL,
	"container_code" text NOT NULL,
	"container_code_key" text NOT NULL,
	"name" text,
	"current_bin_id" uuid,
	"capacity_quantity" numeric(14, 3),
	"capacity_uom_id" uuid,
	"is_esd_protected" boolean DEFAULT false NOT NULL,
	"allows_mixed_items" boolean DEFAULT false NOT NULL,
	"note" text,
	"status" "container_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_containers_org_code" UNIQUE("org_id","container_code_key"),
	CONSTRAINT "uq_containers_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "containers_capacity_chk" CHECK (num_nonnulls("containers"."capacity_quantity", "containers"."capacity_uom_id") <> 1
        AND ("containers"."capacity_quantity" IS NULL OR "containers"."capacity_quantity" > 0))
);
--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_container_type_id_packagings_id_fk" FOREIGN KEY ("container_type_id") REFERENCES "public"."packagings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_capacity_uom_id_uoms_id_fk" FOREIGN KEY ("capacity_uom_id") REFERENCES "public"."uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_current_bin_fk" FOREIGN KEY ("current_bin_id","org_id") REFERENCES "public"."bins"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_containers_org_status" ON "containers" USING btree ("org_id","status","container_type_id");--> statement-breakpoint
CREATE INDEX "idx_containers_current_bin" ON "containers" USING btree ("current_bin_id");
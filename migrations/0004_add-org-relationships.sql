CREATE TYPE "public"."relationship_status" AS ENUM('pending', 'active', 'removed');--> statement-breakpoint
CREATE TABLE "org_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"customer_org_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"status" "relationship_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_relationships_customer_vendor_uq" UNIQUE("customer_org_id","vendor_org_id"),
	CONSTRAINT "org_relationships_no_self_link" CHECK ("org_relationships"."customer_org_id" <> "org_relationships"."vendor_org_id")
);
--> statement-breakpoint
ALTER TABLE "org_relationships" ADD CONSTRAINT "org_relationships_customer_org_id_organizations_id_fk" FOREIGN KEY ("customer_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_relationships" ADD CONSTRAINT "org_relationships_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_org_rel_customer" ON "org_relationships" USING btree ("customer_org_id");--> statement-breakpoint
CREATE INDEX "idx_org_rel_vendor" ON "org_relationships" USING btree ("vendor_org_id");
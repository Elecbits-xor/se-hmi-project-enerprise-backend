CREATE TYPE "public"."org_terms_kind" AS ENUM('purchase', 'sales');--> statement-breakpoint
CREATE TYPE "public"."org_terms_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "org_terms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" "org_terms_kind" NOT NULL,
	"title" text NOT NULL,
	"effective_date" date,
	"content" text NOT NULL,
	"is_default" boolean DEFAULT false NOT NULL,
	"status" "org_terms_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_terms_title_chk" CHECK (char_length("org_terms"."title") BETWEEN 1 AND 200 AND "org_terms"."title" = btrim("org_terms"."title")),
	CONSTRAINT "org_terms_content_chk" CHECK (char_length("org_terms"."content") BETWEEN 1 AND 20000)
);
--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "buyer_terms_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "seller_terms_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "org_terms" ADD CONSTRAINT "org_terms_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_terms" ADD CONSTRAINT "org_terms_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_org_terms_default" ON "org_terms" USING btree ("org_id","kind") WHERE "org_terms"."is_default" AND "org_terms"."status" = 'active';--> statement-breakpoint
CREATE INDEX "idx_org_terms_org_kind_status" ON "org_terms" USING btree ("org_id","kind","status");
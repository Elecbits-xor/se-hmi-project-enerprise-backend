CREATE TYPE "public"."submission_kind" AS ENUM('consult', 'feedback');--> statement-breakpoint
CREATE TYPE "public"."submission_status" AS ENUM('open', 'closed');--> statement-breakpoint
CREATE TABLE "submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by_membership_id" uuid,
	"kind" "submission_kind" NOT NULL,
	"category" text,
	"message" text NOT NULL,
	"metadata" jsonb,
	"status" "submission_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "submissions" ADD CONSTRAINT "submissions_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_submissions_org" ON "submissions" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_submissions_org_kind" ON "submissions" USING btree ("org_id","kind");
CREATE TABLE "notification_recipient_policies" (
	"event_type" text PRIMARY KEY NOT NULL,
	"in_app_strategies" text[],
	"email_strategies" text[],
	"updated_by_membership_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "notification_recipient_policies" ADD CONSTRAINT "notification_recipient_policies_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;
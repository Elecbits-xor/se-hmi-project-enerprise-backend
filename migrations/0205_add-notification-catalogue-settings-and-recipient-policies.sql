CREATE TABLE "notification_event_types" (
	"event_type" text PRIMARY KEY NOT NULL,
	"category" text NOT NULL,
	"label" text NOT NULL,
	"description" text NOT NULL,
	"mandatory" boolean NOT NULL,
	"actor_portal" "portal_type" NOT NULL,
	"recipient_portals" "portal_type"[] NOT NULL,
	"notification_type" "notification_type" NOT NULL,
	"has_hyperlink" boolean NOT NULL,
	"target_kind" text NOT NULL,
	"emitted_by" jsonb NOT NULL,
	"synced_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notification_recipient_policies" (
	"event_type" text PRIMARY KEY NOT NULL,
	"in_app_strategies" text[],
	"email_strategies" text[],
	"updated_by_membership_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "org_notification_settings" (
	"org_id" uuid NOT NULL,
	"portal_type" "portal_type" NOT NULL,
	"in_app_enabled" boolean NOT NULL,
	"email_enabled" boolean NOT NULL,
	"updated_by_membership_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_notification_settings_org_id_portal_type_pk" PRIMARY KEY("org_id","portal_type")
);
--> statement-breakpoint
CREATE TABLE "platform_notification_settings" (
	"portal_type" "portal_type" NOT NULL,
	"category" text NOT NULL,
	"event_type" text DEFAULT '*' NOT NULL,
	"in_app_enabled" boolean NOT NULL,
	"email_enabled" boolean NOT NULL,
	"updated_by_membership_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "platform_notification_settings_portal_type_category_event_type_pk" PRIMARY KEY("portal_type","category","event_type")
);
--> statement-breakpoint
ALTER TABLE "notification_recipient_policies" ADD CONSTRAINT "notification_recipient_policies_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_notification_settings" ADD CONSTRAINT "org_notification_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_notification_settings" ADD CONSTRAINT "org_notification_settings_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "platform_notification_settings" ADD CONSTRAINT "platform_notification_settings_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;
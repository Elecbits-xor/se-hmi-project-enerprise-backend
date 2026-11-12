CREATE TABLE "project_schedule_item_assignees" (
	"item_id" uuid NOT NULL,
	"membership_id" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_schedule_item_assignees_pk" PRIMARY KEY("item_id","membership_id")
);
--> statement-breakpoint
CREATE TABLE "project_schedule_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"schedule_id" uuid NOT NULL,
	"name" text NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_schedule_items_dates" CHECK ("project_schedule_items"."end_date" >= "project_schedule_items"."start_date"),
	CONSTRAINT "project_schedule_items_name_not_blank" CHECK (btrim("project_schedule_items"."name") <> '')
);
--> statement-breakpoint
CREATE TABLE "project_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"versions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_project_schedules_project_vendor" UNIQUE("project_id","vendor_org_id"),
	CONSTRAINT "project_schedules_versions_is_array" CHECK (jsonb_typeof("project_schedules"."versions") = 'array'),
	CONSTRAINT "project_schedules_versions_max" CHECK (jsonb_array_length("project_schedules"."versions") <= 5)
);
--> statement-breakpoint
ALTER TABLE "project_schedule_item_assignees" ADD CONSTRAINT "project_schedule_item_assignees_item_id_project_schedule_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."project_schedule_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedule_item_assignees" ADD CONSTRAINT "project_schedule_item_assignees_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedule_items" ADD CONSTRAINT "project_schedule_items_schedule_id_project_schedules_id_fk" FOREIGN KEY ("schedule_id") REFERENCES "public"."project_schedules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedule_items" ADD CONSTRAINT "project_schedule_items_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD CONSTRAINT "project_schedules_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_schedules" ADD CONSTRAINT "project_schedules_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_project_schedule_item_assignees_membership" ON "project_schedule_item_assignees" USING btree ("membership_id");--> statement-breakpoint
CREATE INDEX "idx_project_schedule_items_schedule" ON "project_schedule_items" USING btree ("schedule_id","start_date");
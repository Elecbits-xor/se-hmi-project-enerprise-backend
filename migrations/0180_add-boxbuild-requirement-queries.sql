CREATE TABLE "boxbuild_requirement_queries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"detail" text,
	"category" text,
	"section" text,
	"board_index" integer,
	"slot_key" text,
	"target_path" text,
	"response_kind" text DEFAULT 'text_or_file' NOT NULL,
	"is_blocking" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"answer_text" text,
	"answer_files" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"answered_at" timestamp with time zone,
	"answered_by_membership_id" uuid,
	"review_note" text,
	"resolved_at" timestamp with time zone,
	"resolved_by_membership_id" uuid,
	"created_by_membership_id" uuid,
	"created_by_org_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boxbuild_requirement_queries_slot_note_address" CHECK ("boxbuild_requirement_queries"."kind" <> 'slot_note' OR ("boxbuild_requirement_queries"."section" IS NOT NULL AND "boxbuild_requirement_queries"."slot_key" IS NOT NULL)),
	CONSTRAINT "boxbuild_requirement_queries_board_index_range" CHECK ("boxbuild_requirement_queries"."board_index" IS NULL OR "boxbuild_requirement_queries"."board_index" BETWEEN 1 AND 4)
);
--> statement-breakpoint
CREATE TABLE "boxbuild_requirement_query_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"query_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"actor_membership_id" uuid,
	"actor_org_id" uuid,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_queries" ADD CONSTRAINT "boxbuild_requirement_queries_answered_by_membership_id_memberships_id_fk" FOREIGN KEY ("answered_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_queries" ADD CONSTRAINT "boxbuild_requirement_queries_resolved_by_membership_id_memberships_id_fk" FOREIGN KEY ("resolved_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_queries" ADD CONSTRAINT "boxbuild_requirement_queries_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_queries" ADD CONSTRAINT "boxbuild_requirement_queries_created_by_org_id_organizations_id_fk" FOREIGN KEY ("created_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_queries" ADD CONSTRAINT "boxbuild_requirement_queries_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_query_events" ADD CONSTRAINT "boxbuild_requirement_query_events_actor_membership_id_memberships_id_fk" FOREIGN KEY ("actor_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_query_events" ADD CONSTRAINT "boxbuild_requirement_query_events_actor_org_id_organizations_id_fk" FOREIGN KEY ("actor_org_id") REFERENCES "public"."organizations"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_requirement_query_events" ADD CONSTRAINT "boxbuild_requirement_query_events_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_boxbuild_requirement_queries_slot_note" ON "boxbuild_requirement_queries" USING btree ("project_id","section",coalesce("board_index", 0),"slot_key") WHERE "boxbuild_requirement_queries"."kind" = 'slot_note';--> statement-breakpoint
CREATE INDEX "idx_boxbuild_requirement_queries_project" ON "boxbuild_requirement_queries" USING btree ("project_id","kind","sort_order");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_requirement_queries_org" ON "boxbuild_requirement_queries" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_requirement_query_events_query" ON "boxbuild_requirement_query_events" USING btree ("query_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_requirement_query_events_project" ON "boxbuild_requirement_query_events" USING btree ("project_id","created_at");
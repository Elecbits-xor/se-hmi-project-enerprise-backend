ALTER TYPE "public"."project_type" ADD VALUE 'pcb_fabrication';--> statement-breakpoint
ALTER TYPE "public"."service_type" ADD VALUE 'pcb_fabrication';--> statement-breakpoint
CREATE TABLE "fab_quote_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fab_quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"quoted_by_org_id" uuid NOT NULL,
	"quoted_by_membership_id" uuid,
	"source" text NOT NULL,
	"request_params" jsonb,
	"response" jsonb,
	"currency" char(3) NOT NULL,
	"cost_breakdown" jsonb NOT NULL,
	"subtotal_amount" numeric(14, 2) NOT NULL,
	"total_amount" numeric(14, 2) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_fab_quote_offer_member" UNIQUE("fab_quote_id","quoted_by_membership_id")
);
--> statement-breakpoint
CREATE TABLE "fab_quote_org_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fab_quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"quoted_by_org_id" uuid NOT NULL,
	"selected_by_membership_id" uuid,
	"selected_offer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_fab_quote_org_selection" UNIQUE("fab_quote_id","quoted_by_org_id")
);
--> statement-breakpoint
CREATE TABLE "fab_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"accepted_org_selection_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_fab_quotes_project" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "fab_projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by_membership_id" uuid,
	"name" text NOT NULL,
	"description" text,
	"base_material" text NOT NULL,
	"pcb_quantity" integer NOT NULL,
	"build_type" text,
	"order_preferences" jsonb NOT NULL,
	"pcb_specification" jsonb NOT NULL,
	"testing_quality_and_identification" jsonb NOT NULL,
	"electrical_and_surface" jsonb NOT NULL,
	"edge_and_mechanical" jsonb,
	"vias_and_drill" jsonb,
	"packaging_and_handling" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_fab_projects_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD CONSTRAINT "fab_quote_offers_fab_quote_id_fab_quotes_id_fk" FOREIGN KEY ("fab_quote_id") REFERENCES "public"."fab_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD CONSTRAINT "fab_quote_offers_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD CONSTRAINT "fab_quote_offers_quoted_by_membership_id_memberships_id_fk" FOREIGN KEY ("quoted_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_offers" ADD CONSTRAINT "fab_quote_offers_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."fab_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_org_selections" ADD CONSTRAINT "fab_quote_org_selections_fab_quote_id_fab_quotes_id_fk" FOREIGN KEY ("fab_quote_id") REFERENCES "public"."fab_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_org_selections" ADD CONSTRAINT "fab_quote_org_selections_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_org_selections" ADD CONSTRAINT "fab_quote_org_selections_selected_by_membership_id_memberships_id_fk" FOREIGN KEY ("selected_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_org_selections" ADD CONSTRAINT "fab_quote_org_selections_selected_offer_id_fab_quote_offers_id_fk" FOREIGN KEY ("selected_offer_id") REFERENCES "public"."fab_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_org_selections" ADD CONSTRAINT "fab_quote_org_selections_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."fab_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quotes" ADD CONSTRAINT "fab_quotes_accepted_org_selection_id_fab_quote_org_selections_id_fk" FOREIGN KEY ("accepted_org_selection_id") REFERENCES "public"."fab_quote_org_selections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quotes" ADD CONSTRAINT "fab_quotes_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."fab_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_projects" ADD CONSTRAINT "fab_projects_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_projects" ADD CONSTRAINT "fab_projects_project_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_fab_quote_offer_api_source" ON "fab_quote_offers" USING btree ("fab_quote_id","quoted_by_org_id","source") WHERE "fab_quote_offers"."quoted_by_membership_id" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_fab_quote_offers_quote" ON "fab_quote_offers" USING btree ("fab_quote_id");--> statement-breakpoint
CREATE INDEX "idx_fab_quote_offers_quoted_by_org" ON "fab_quote_offers" USING btree ("quoted_by_org_id");--> statement-breakpoint
CREATE INDEX "idx_fab_quote_org_selections_quote" ON "fab_quote_org_selections" USING btree ("fab_quote_id");--> statement-breakpoint
CREATE INDEX "idx_fab_quotes_org" ON "fab_quotes" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_fab_projects_org" ON "fab_projects" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_fab_projects_org_material" ON "fab_projects" USING btree ("org_id","base_material");--> statement-breakpoint
CREATE INDEX "idx_fab_projects_name_trgm" ON "fab_projects" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_fab_projects_description_trgm" ON "fab_projects" USING gin ("description" gin_trgm_ops);
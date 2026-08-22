CREATE TABLE "assembly_quote_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assembly_quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"quoted_by_org_id" uuid NOT NULL,
	"quoted_by_membership_id" uuid,
	"currency" char(3) NOT NULL,
	"boards_count" integer NOT NULL,
	"cost_breakdown" jsonb NOT NULL,
	"subtotal_amount" numeric(14, 2) NOT NULL,
	"total_amount" numeric(14, 2) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_assembly_quote_offer_member" UNIQUE("assembly_quote_id","quoted_by_membership_id")
);
--> statement-breakpoint
CREATE TABLE "assembly_quote_org_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"assembly_quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"quoted_by_org_id" uuid NOT NULL,
	"selected_by_membership_id" uuid,
	"selected_offer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_assembly_quote_org_selection" UNIQUE("assembly_quote_id","quoted_by_org_id")
);
--> statement-breakpoint
CREATE TABLE "assembly_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"accepted_org_selection_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_assembly_quotes_project" UNIQUE("project_id")
);
--> statement-breakpoint
ALTER TABLE "assembly_quote_offers" ADD CONSTRAINT "assembly_quote_offers_assembly_quote_id_assembly_quotes_id_fk" FOREIGN KEY ("assembly_quote_id") REFERENCES "public"."assembly_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_offers" ADD CONSTRAINT "assembly_quote_offers_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_offers" ADD CONSTRAINT "assembly_quote_offers_quoted_by_membership_id_memberships_id_fk" FOREIGN KEY ("quoted_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_offers" ADD CONSTRAINT "assembly_quote_offers_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."assembly_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_org_selections" ADD CONSTRAINT "assembly_quote_org_selections_assembly_quote_id_assembly_quotes_id_fk" FOREIGN KEY ("assembly_quote_id") REFERENCES "public"."assembly_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_org_selections" ADD CONSTRAINT "assembly_quote_org_selections_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_org_selections" ADD CONSTRAINT "assembly_quote_org_selections_selected_by_membership_id_memberships_id_fk" FOREIGN KEY ("selected_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_org_selections" ADD CONSTRAINT "assembly_quote_org_selections_selected_offer_id_assembly_quote_offers_id_fk" FOREIGN KEY ("selected_offer_id") REFERENCES "public"."assembly_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quote_org_selections" ADD CONSTRAINT "assembly_quote_org_selections_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."assembly_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quotes" ADD CONSTRAINT "assembly_quotes_accepted_org_selection_id_assembly_quote_org_selections_id_fk" FOREIGN KEY ("accepted_org_selection_id") REFERENCES "public"."assembly_quote_org_selections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_quotes" ADD CONSTRAINT "assembly_quotes_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."assembly_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_assembly_quote_offers_quote" ON "assembly_quote_offers" USING btree ("assembly_quote_id");--> statement-breakpoint
CREATE INDEX "idx_assembly_quote_offers_quoted_by_org" ON "assembly_quote_offers" USING btree ("quoted_by_org_id");--> statement-breakpoint
CREATE INDEX "idx_assembly_quote_org_selections_quote" ON "assembly_quote_org_selections" USING btree ("assembly_quote_id");--> statement-breakpoint
CREATE INDEX "idx_assembly_quotes_org" ON "assembly_quotes" USING btree ("org_id");
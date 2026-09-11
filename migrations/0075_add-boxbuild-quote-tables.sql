CREATE TYPE "public"."box_build_line_kind" AS ENUM('component_procurement', 'pcb_fabrication', 'pcb_assembly', 'firmware_programming', 'enclosure_manufacturing', 'product_assembly', 'testing_validation', 'packaging_logistics');--> statement-breakpoint
CREATE TABLE "boxbuild_quote_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"offer_id" uuid NOT NULL,
	"line_kind" "box_build_line_kind" NOT NULL,
	"cost_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"margin_bps" integer DEFAULT 0 NOT NULL,
	"margin_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total_amount" numeric(14, 2) NOT NULL,
	"tax_code" text,
	"cost_breakdown" jsonb,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_quote_lines_offer_kind" UNIQUE("offer_id","line_kind"),
	CONSTRAINT "boxbuild_quote_lines_amounts_non_negative" CHECK ("boxbuild_quote_lines"."cost_amount" >= 0 AND "boxbuild_quote_lines"."margin_amount" >= 0 AND "boxbuild_quote_lines"."total_amount" >= 0),
	CONSTRAINT "boxbuild_quote_lines_total_derived" CHECK ("boxbuild_quote_lines"."total_amount" = "boxbuild_quote_lines"."cost_amount" + "boxbuild_quote_lines"."margin_amount"),
	CONSTRAINT "boxbuild_quote_lines_margin_non_negative" CHECK ("boxbuild_quote_lines"."margin_bps" >= 0)
);
--> statement-breakpoint
CREATE TABLE "boxbuild_quote_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"boxbuild_quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"quoted_by_org_id" uuid NOT NULL,
	"quoted_by_membership_id" uuid,
	"currency" char(3) NOT NULL,
	"total_units" integer NOT NULL,
	"boards_count" integer NOT NULL,
	"subtotal_amount" numeric(14, 2) NOT NULL,
	"tax_rate_bps" integer DEFAULT 0 NOT NULL,
	"tax_amount" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total_amount" numeric(14, 2) NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_quote_offer_member" UNIQUE("boxbuild_quote_id","quoted_by_membership_id"),
	CONSTRAINT "boxbuild_quote_offers_basis_positive" CHECK ("boxbuild_quote_offers"."total_units" > 0 AND "boxbuild_quote_offers"."boards_count" > 0),
	CONSTRAINT "boxbuild_quote_offers_tax_rate_bps_range" CHECK ("boxbuild_quote_offers"."tax_rate_bps" BETWEEN 0 AND 10000),
	CONSTRAINT "boxbuild_quote_offers_total_derived" CHECK ("boxbuild_quote_offers"."total_amount" = "boxbuild_quote_offers"."subtotal_amount" + "boxbuild_quote_offers"."tax_amount"),
	CONSTRAINT "boxbuild_quote_offers_amounts_non_negative" CHECK ("boxbuild_quote_offers"."subtotal_amount" >= 0 AND "boxbuild_quote_offers"."tax_amount" >= 0 AND "boxbuild_quote_offers"."total_amount" >= 0)
);
--> statement-breakpoint
CREATE TABLE "boxbuild_quote_org_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"boxbuild_quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"quoted_by_org_id" uuid NOT NULL,
	"selected_by_membership_id" uuid,
	"selected_offer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_quote_org_selection" UNIQUE("boxbuild_quote_id","quoted_by_org_id")
);
--> statement-breakpoint
CREATE TABLE "boxbuild_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"accepted_org_selection_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_quotes_project" UNIQUE("project_id")
);
--> statement-breakpoint
ALTER TABLE "boxbuild_quote_lines" ADD CONSTRAINT "boxbuild_quote_lines_offer_id_boxbuild_quote_offers_id_fk" FOREIGN KEY ("offer_id") REFERENCES "public"."boxbuild_quote_offers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_offers" ADD CONSTRAINT "boxbuild_quote_offers_boxbuild_quote_id_boxbuild_quotes_id_fk" FOREIGN KEY ("boxbuild_quote_id") REFERENCES "public"."boxbuild_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_offers" ADD CONSTRAINT "boxbuild_quote_offers_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_offers" ADD CONSTRAINT "boxbuild_quote_offers_quoted_by_membership_id_memberships_id_fk" FOREIGN KEY ("quoted_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_offers" ADD CONSTRAINT "boxbuild_quote_offers_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_org_selections" ADD CONSTRAINT "boxbuild_quote_org_selections_boxbuild_quote_id_boxbuild_quotes_id_fk" FOREIGN KEY ("boxbuild_quote_id") REFERENCES "public"."boxbuild_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_org_selections" ADD CONSTRAINT "boxbuild_quote_org_selections_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_org_selections" ADD CONSTRAINT "boxbuild_quote_org_selections_selected_by_membership_id_memberships_id_fk" FOREIGN KEY ("selected_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_org_selections" ADD CONSTRAINT "boxbuild_quote_org_selections_selected_offer_id_boxbuild_quote_offers_id_fk" FOREIGN KEY ("selected_offer_id") REFERENCES "public"."boxbuild_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quote_org_selections" ADD CONSTRAINT "boxbuild_quote_org_selections_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quotes" ADD CONSTRAINT "boxbuild_quotes_accepted_org_selection_id_boxbuild_quote_org_selections_id_fk" FOREIGN KEY ("accepted_org_selection_id") REFERENCES "public"."boxbuild_quote_org_selections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_quotes" ADD CONSTRAINT "boxbuild_quotes_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_quote_offers_quote" ON "boxbuild_quote_offers" USING btree ("boxbuild_quote_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_quote_offers_quoted_by_org" ON "boxbuild_quote_offers" USING btree ("quoted_by_org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_quote_org_selections_quote" ON "boxbuild_quote_org_selections" USING btree ("boxbuild_quote_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_quotes_org" ON "boxbuild_quotes" USING btree ("org_id");
ALTER TYPE "public"."offer_source" ADD VALUE 'vendor';--> statement-breakpoint
CREATE TABLE "bom_quote_org_selections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bom_line_item_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"quoted_by_org_id" uuid NOT NULL,
	"selected_by_membership_id" uuid,
	"selected_offer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_bom_quote_org_selection" UNIQUE("bom_line_item_id","quoted_by_org_id")
);
--> statement-breakpoint
ALTER TABLE "bom_quote_lines" DROP CONSTRAINT "bom_quote_lines_selected_offer_id_bom_quote_offers_id_fk";
--> statement-breakpoint
ALTER TABLE "bom_quote_lines" ADD COLUMN "accepted_org_selection_id" uuid;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "quoted_by_org_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "quoted_by_membership_id" uuid;--> statement-breakpoint
ALTER TABLE "bom_quote_org_selections" ADD CONSTRAINT "bom_quote_org_selections_bom_line_item_id_bom_line_items_id_fk" FOREIGN KEY ("bom_line_item_id") REFERENCES "public"."bom_line_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_org_selections" ADD CONSTRAINT "bom_quote_org_selections_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_org_selections" ADD CONSTRAINT "bom_quote_org_selections_selected_by_membership_id_memberships_id_fk" FOREIGN KEY ("selected_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_org_selections" ADD CONSTRAINT "bom_quote_org_selections_selected_offer_id_bom_quote_offers_id_fk" FOREIGN KEY ("selected_offer_id") REFERENCES "public"."bom_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_org_selections" ADD CONSTRAINT "bom_quote_org_selections_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_bom_quote_org_selections_line" ON "bom_quote_org_selections" USING btree ("bom_line_item_id");--> statement-breakpoint
CREATE INDEX "idx_bom_quote_org_selections_project_org" ON "bom_quote_org_selections" USING btree ("project_id","quoted_by_org_id");--> statement-breakpoint
ALTER TABLE "bom_quote_lines" ADD CONSTRAINT "bom_quote_lines_accepted_org_selection_id_bom_quote_org_selections_id_fk" FOREIGN KEY ("accepted_org_selection_id") REFERENCES "public"."bom_quote_org_selections"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_quoted_by_org_id_organizations_id_fk" FOREIGN KEY ("quoted_by_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_quoted_by_membership_id_memberships_id_fk" FOREIGN KEY ("quoted_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_bom_quote_offers_quoted_by" ON "bom_quote_offers" USING btree ("quote_line_id","quoted_by_org_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_bom_quote_offers_member" ON "bom_quote_offers" USING btree ("quote_line_id","quoted_by_membership_id") WHERE "bom_quote_offers"."quoted_by_membership_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_bom_quote_offers_api_source" ON "bom_quote_offers" USING btree ("quote_line_id","quoted_by_org_id","source") WHERE "bom_quote_offers"."quoted_by_membership_id" IS NULL;--> statement-breakpoint
ALTER TABLE "bom_quote_lines" DROP COLUMN "selected_offer_id";
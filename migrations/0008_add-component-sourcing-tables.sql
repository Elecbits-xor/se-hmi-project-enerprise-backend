CREATE TYPE "public"."enrichment_status" AS ENUM('pending', 'fetching', 'sourced', 'no_source', 'failed');--> statement-breakpoint
CREATE TABLE "components" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"mpn_key" text NOT NULL,
	"mpn" text NOT NULL,
	"manufacturer" text NOT NULL,
	"primary_source" text,
	"description" text,
	"detailed_description" text,
	"category" text,
	"family" text,
	"series" text,
	"package_case" text,
	"lifecycle_status" text,
	"datasheet_url" text,
	"image_url" text,
	"product_url" text,
	"rohs_status" text,
	"reach_status" text,
	"eccn" text,
	"htsus_code" text,
	"last_enriched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "components_mpn_key_unique" UNIQUE("mpn_key")
);
--> statement-breakpoint
CREATE TABLE "supplier_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"component_id" uuid NOT NULL,
	"source" text NOT NULL,
	"supplier_part_number" text,
	"currency" text,
	"unit_price" numeric,
	"price_breaks" jsonb,
	"stock" integer,
	"moq" integer,
	"lead_time_days" integer,
	"packaging" text,
	"raw" jsonb,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_supplier_offers_component_source" UNIQUE("component_id","source")
);
--> statement-breakpoint
CREATE TABLE "bom_line_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bom_file_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid,
	"component_id" uuid,
	"raw_mpn" text NOT NULL,
	"manufacturer_hint" text,
	"description_hint" text,
	"quantity" integer,
	"enrichment_status" "enrichment_status" DEFAULT 'pending' NOT NULL,
	"error" text,
	"last_enriched_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bom_quote_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"bom_line_item_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"selected_offer_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "bom_quote_offers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_line_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"component_id" uuid NOT NULL,
	"source" text NOT NULL,
	"source_ref_id" uuid,
	"quantity" integer NOT NULL,
	"currency" text,
	"unit_price" numeric,
	"price_breaks" jsonb,
	"stock" integer,
	"moq" integer,
	"lead_time_days" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "supplier_offers" ADD CONSTRAINT "supplier_offers_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_bom_file_id_bom_files_id_fk" FOREIGN KEY ("bom_file_id") REFERENCES "public"."bom_files"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_project_id_cs_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."cs_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_lines" ADD CONSTRAINT "bom_quote_lines_bom_line_item_id_bom_line_items_id_fk" FOREIGN KEY ("bom_line_item_id") REFERENCES "public"."bom_line_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_lines" ADD CONSTRAINT "bom_quote_lines_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_lines" ADD CONSTRAINT "bom_quote_lines_selected_offer_id_bom_quote_offers_id_fk" FOREIGN KEY ("selected_offer_id") REFERENCES "public"."bom_quote_offers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_quote_line_id_bom_quote_lines_id_fk" FOREIGN KEY ("quote_line_id") REFERENCES "public"."bom_quote_lines"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD CONSTRAINT "bom_quote_offers_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_components_mpn" ON "components" USING btree ("mpn");--> statement-breakpoint
CREATE INDEX "idx_components_manufacturer" ON "components" USING btree ("manufacturer");--> statement-breakpoint
CREATE INDEX "idx_supplier_offers_component" ON "supplier_offers" USING btree ("component_id");--> statement-breakpoint
CREATE INDEX "idx_supplier_offers_expires" ON "supplier_offers" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "idx_bom_line_items_file" ON "bom_line_items" USING btree ("bom_file_id");--> statement-breakpoint
CREATE INDEX "idx_bom_line_items_component" ON "bom_line_items" USING btree ("component_id");--> statement-breakpoint
CREATE INDEX "idx_bom_line_items_org" ON "bom_line_items" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_bom_line_items_project_status" ON "bom_line_items" USING btree ("project_id","enrichment_status");--> statement-breakpoint
CREATE INDEX "idx_bom_line_items_claim" ON "bom_line_items" USING btree ("created_at") WHERE "bom_line_items"."enrichment_status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_bom_quote_lines_line" ON "bom_quote_lines" USING btree ("bom_line_item_id");--> statement-breakpoint
CREATE INDEX "idx_bom_quote_lines_org" ON "bom_quote_lines" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_bom_quote_offers_line" ON "bom_quote_offers" USING btree ("quote_line_id");--> statement-breakpoint
CREATE INDEX "idx_bom_quote_offers_line_price" ON "bom_quote_offers" USING btree ("quote_line_id","unit_price");--> statement-breakpoint
CREATE INDEX "idx_bom_quote_offers_component" ON "bom_quote_offers" USING btree ("component_id");--> statement-breakpoint
CREATE INDEX "idx_bom_quote_offers_org" ON "bom_quote_offers" USING btree ("org_id");
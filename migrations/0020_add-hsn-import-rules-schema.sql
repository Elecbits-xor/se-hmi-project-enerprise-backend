CREATE TABLE "hsn_import_rules" (
	"hsn_code" char(8) PRIMARY KEY NOT NULL,
	"description" text NOT NULL,
	"embed_text" text NOT NULL,
	"embedding" vector(1024) NOT NULL,
	"exclusions" text[] DEFAULT '{}' NOT NULL,
	"bcd_percent" numeric(6, 2),
	"sws_percent" numeric(6, 2),
	"igst_percent" numeric(6, 2),
	"search_tsv" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', "embed_text")) STORED,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "idx_hsn_search" ON "hsn_import_rules" USING gin ("search_tsv");--> statement-breakpoint
CREATE INDEX "idx_hsn_heading" ON "hsn_import_rules" USING btree (substr("hsn_code", 1, 4));
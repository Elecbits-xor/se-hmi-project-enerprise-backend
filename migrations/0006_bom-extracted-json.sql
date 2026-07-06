ALTER TABLE "bom_files" ADD COLUMN "extracted_bom" jsonb;--> statement-breakpoint
ALTER TABLE "bom_files" ADD COLUMN "updated_bom" jsonb;--> statement-breakpoint
ALTER TABLE "bom_files" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;
ALTER TABLE "boxbuild_projects" ADD COLUMN "electronic_bom_files" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD COLUMN "electro_mechanical_bom_file" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD COLUMN "customer_electronic_bom_files" jsonb DEFAULT '[]'::jsonb NOT NULL;
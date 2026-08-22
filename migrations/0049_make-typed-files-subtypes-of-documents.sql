ALTER TABLE "documents" ADD CONSTRAINT "uq_documents_id_org" UNIQUE("id","org_id");
--> statement-breakpoint
ALTER TABLE "bom_files" ALTER COLUMN "id" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "gerber_files" ALTER COLUMN "id" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "pnp_files" ALTER COLUMN "id" DROP DEFAULT;
--> statement-breakpoint
ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_document_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "gerber_files" ADD CONSTRAINT "gerber_files_document_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "pnp_files" ADD CONSTRAINT "pnp_files_document_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE cascade ON UPDATE no action;

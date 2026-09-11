ALTER TABLE "documents" DROP CONSTRAINT "documents_project_fk";
--> statement-breakpoint
DROP INDEX "idx_documents_project";--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "project_id";
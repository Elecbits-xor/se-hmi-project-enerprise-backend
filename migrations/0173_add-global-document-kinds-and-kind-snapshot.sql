CREATE TYPE "public"."document_kind_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "global_document_kinds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" "document_kind_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_global_document_kinds_code" UNIQUE("code"),
	CONSTRAINT "global_document_kinds_code_chk" CHECK ("global_document_kinds"."code" ~ '^[a-z0-9]+(_[a-z0-9]+)*$' AND char_length("global_document_kinds"."code") <= 40),
	CONSTRAINT "global_document_kinds_name_chk" CHECK (char_length("global_document_kinds"."name") BETWEEN 1 AND 60 AND "global_document_kinds"."name" = btrim("global_document_kinds"."name")),
	CONSTRAINT "global_document_kinds_description_chk" CHECK ("global_document_kinds"."description" IS NULL OR char_length("global_document_kinds"."description") <= 300)
);
--> statement-breakpoint
ALTER TABLE "documents" ADD COLUMN "kind_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "global_document_kinds" ADD CONSTRAINT "global_document_kinds_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_global_document_kinds_name_lower" ON "global_document_kinds" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "idx_global_document_kinds_status" ON "global_document_kinds" USING btree ("status");--> statement-breakpoint
CREATE INDEX "idx_documents_kind_code" ON "documents" USING btree (("kind_snapshot"->>'code'));
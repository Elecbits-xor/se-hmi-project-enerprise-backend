DROP INDEX "idx_documents_org";--> statement-breakpoint
-- Backfilled as customer: every existing row was uploaded through the customer tree (the
-- only one mounted until now), including the god-mode uploads, which put BOMs in for
-- customers. Without a default this ADD fails outright on a non-empty table.
ALTER TABLE "documents" ADD COLUMN "portal_type" "portal_type" DEFAULT 'customer' NOT NULL;--> statement-breakpoint
-- Then take the default away: from here every insert must state the face. Leaving it is how
-- a vendor upload would silently file itself on the customer side. The end state matches the
-- drizzle snapshot, which records no default.
ALTER TABLE "documents" ALTER COLUMN "portal_type" DROP DEFAULT;--> statement-breakpoint
CREATE INDEX "idx_documents_org_portal" ON "documents" USING btree ("org_id","portal_type");
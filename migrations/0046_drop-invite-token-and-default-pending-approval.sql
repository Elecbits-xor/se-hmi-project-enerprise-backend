ALTER TABLE "org_invites" DROP CONSTRAINT "org_invites_token_hash_unique";--> statement-breakpoint
ALTER TABLE "org_relationships" ALTER COLUMN "status" SET DEFAULT 'pending_approval';--> statement-breakpoint
CREATE INDEX "idx_org_invites_selected_org" ON "org_invites" USING btree ("selected_org_id");--> statement-breakpoint
ALTER TABLE "org_invites" DROP COLUMN "token_hash";
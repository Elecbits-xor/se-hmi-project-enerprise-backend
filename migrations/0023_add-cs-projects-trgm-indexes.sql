-- Hand-added line (drizzle-kit cannot emit CREATE EXTENSION): pg_trgm must exist
-- before the gin_trgm_ops indexes below can be declared. The indexes themselves are
-- drizzle-generated and stay under its diffing. Same split rationale as 0019/vector.
CREATE EXTENSION IF NOT EXISTS pg_trgm;--> statement-breakpoint
CREATE INDEX "idx_cs_projects_name_trgm" ON "cs_projects" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_cs_projects_description_trgm" ON "cs_projects" USING gin ("description" gin_trgm_ops);
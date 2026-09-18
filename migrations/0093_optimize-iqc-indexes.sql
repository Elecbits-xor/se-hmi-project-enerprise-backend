-- Enforce 1 task per GRN line per org (prevents concurrency races on task creation)
CREATE UNIQUE INDEX IF NOT EXISTS "uq_iqc_tasks_org_grn_line" ON "iqc_tasks" ("org_id", "grn_line_id");
--> statement-breakpoint
-- Optimize task board summary aggregation (index-only scan on org_id, status, quality_hold)
CREATE INDEX IF NOT EXISTS "idx_iqc_tasks_org_status_hold" ON "iqc_tasks" ("org_id", "status", "quality_hold");
--> statement-breakpoint
-- Optimize filtering by assigned inspector
CREATE INDEX IF NOT EXISTS "idx_iqc_tasks_org_inspector" ON "iqc_tasks" ("org_id", "assigned_inspector_membership_id");
--> statement-breakpoint
-- Optimize active checklist resolution for materialKind
CREATE INDEX IF NOT EXISTS "idx_iqc_checklists_lookup" ON "iqc_checklists" ("org_id", "material_kind", "is_active", "version" DESC);

CREATE TABLE "iqc_number_sequences" (
	"org_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "iqc_number_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action,
	CONSTRAINT "pk_iqc_number_sequences" PRIMARY KEY("org_id","entity_type")
);
--> statement-breakpoint
CREATE INDEX "idx_iqc_number_sequences_org" ON "iqc_number_sequences" USING btree ("org_id");
--> statement-breakpoint

-- Backfill general failure reason counters for existing orgs
INSERT INTO "iqc_number_sequences" ("org_id", "entity_type", "next_value", "prefix", "updated_at")
SELECT
    org_id,
    'failure_reason:general' AS entity_type,
    COUNT(*) AS next_value,
    'FR-GEN-' AS prefix,
    now()
FROM "iqc_failure_reasons"
WHERE "material_kind" IS NULL
GROUP BY org_id
ON CONFLICT ("org_id", "entity_type") DO NOTHING;
--> statement-breakpoint

-- Backfill component failure reason counters for existing orgs
INSERT INTO "iqc_number_sequences" ("org_id", "entity_type", "next_value", "prefix", "updated_at")
SELECT
    org_id,
    'failure_reason:component' AS entity_type,
    COUNT(*) AS next_value,
    'FR-C-' AS prefix,
    now()
FROM "iqc_failure_reasons"
WHERE "material_kind" = 'component'
GROUP BY org_id
ON CONFLICT ("org_id", "entity_type") DO NOTHING;
--> statement-breakpoint

-- Backfill PCB failure reason counters for existing orgs
INSERT INTO "iqc_number_sequences" ("org_id", "entity_type", "next_value", "prefix", "updated_at")
SELECT
    org_id,
    'failure_reason:pcb' AS entity_type,
    COUNT(*) AS next_value,
    'FR-P-' AS prefix,
    now()
FROM "iqc_failure_reasons"
WHERE "material_kind" = 'pcb'
GROUP BY org_id
ON CONFLICT ("org_id", "entity_type") DO NOTHING;
--> statement-breakpoint

-- Backfill solder paste failure reason counters for existing orgs
INSERT INTO "iqc_number_sequences" ("org_id", "entity_type", "next_value", "prefix", "updated_at")
SELECT
    org_id,
    'failure_reason:solder_paste' AS entity_type,
    COUNT(*) AS next_value,
    'FR-S-' AS prefix,
    now()
FROM "iqc_failure_reasons"
WHERE "material_kind" = 'solder_paste'
GROUP BY org_id
ON CONFLICT ("org_id", "entity_type") DO NOTHING;
--> statement-breakpoint

-- Backfill checklist counters for existing orgs
INSERT INTO "iqc_number_sequences" ("org_id", "entity_type", "next_value", "prefix", "updated_at")
SELECT
    org_id,
    'checklist:' || "material_kind" AS entity_type,
    COUNT(*) AS next_value,
    'CL-' || UPPER(SUBSTRING("material_kind"::text FROM 1 FOR 4)) || '-' AS prefix,
    now()
FROM "iqc_checklists"
GROUP BY org_id, "material_kind"
ON CONFLICT ("org_id", "entity_type") DO NOTHING;
--> statement-breakpoint

-- Backfill AQL plan counters for existing orgs
INSERT INTO "iqc_number_sequences" ("org_id", "entity_type", "next_value", "prefix", "updated_at")
SELECT
    org_id,
    'aql_plan' AS entity_type,
    COUNT(*) AS next_value,
    'AQL-' AS prefix,
    now()
FROM "iqc_aql_plans"
GROUP BY org_id
ON CONFLICT ("org_id", "entity_type") DO NOTHING;

-- Every existing report's affected quantity and project, read the way a new report reads them
-- when it is raised: the inspection's failed count, and the receipt's project or else the
-- project of the order it was received against.
--
-- A data migration rather than a script because the next migration makes `affected_qty`
-- NOT NULL, and that cannot apply until every row has one. A report whose inspection has since
-- been deleted has no failed count left to read, so it records 0. Idempotent: only rows with no
-- quantity yet are touched.
UPDATE "ncrs" AS n
SET "affected_qty" = coalesce(t."failed_qty", 0),
    "project_id" = coalesce(i."project_id", o."project_id")
FROM "ncrs" AS src
LEFT JOIN "iqc_tasks" AS t ON t."id" = src."iqc_task_id"
LEFT JOIN "grn_lines" AS gl ON gl."id" = t."grn_line_id"
LEFT JOIN "inward_lines" AS il ON il."id" = gl."inward_line_id"
LEFT JOIN "inwards" AS i ON i."id" = il."inward_id"
LEFT JOIN "orders" AS o ON o."id" = i."order_id"
WHERE n."id" = src."id"
  AND n."affected_qty" IS NULL;

-- Consult submissions are retired; submissions are feedback only from here on.
--
-- A data migration rather than part of the schema change after it, because that next migration
-- drops `submissions.kind`, and `kind` is the only thing that says which rows were consults: the
-- delete has to run while the column still exists.
DELETE FROM "submissions" WHERE "kind" = 'consult';

-- NOTE: the two ADD VALUE statements carry IF NOT EXISTS, which drizzle-kit does not emit.
-- This is the one hand-edit in the change, and it is deliberate.
--
-- An earlier numbering of this migration was applied to the shared database and then partially
-- reverted from outside the migration chain: the `series` column was dropped, but the two enum
-- values were not, because postgres cannot drop an enum label. The database therefore already
-- holds `po` and `pi` while having no `series`, and a bare ADD VALUE would fail on a type that
-- already has them.
--
-- IF NOT EXISTS changes nothing about the schema this migration produces — the snapshot beside it
-- stays exact, which is the reason generated SQL is normally left alone — and it makes the
-- statement idempotent, so it is equally correct against a fresh database.

ALTER TYPE "public"."org_code_sequence_kind" ADD VALUE IF NOT EXISTS 'po';--> statement-breakpoint
ALTER TYPE "public"."org_code_sequence_kind" ADD VALUE IF NOT EXISTS 'pi';--> statement-breakpoint
ALTER TABLE "org_code_sequences" ADD COLUMN "series" text DEFAULT '' NOT NULL;
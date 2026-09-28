-- `IF NOT EXISTS` added by hand. This migration arrived from another branch and failed on this
-- database with `enum label "ncr" already exists`: the label had been added out of band, so the
-- journal said unapplied while Postgres said otherwise, and nothing after it could apply.
--
-- `ADD VALUE IF NOT EXISTS` is a no-op where the label is present and identical to the original
-- where it is absent, so this is the same migration on a clean database and a working one here.
-- Nothing else about it is changed.
ALTER TYPE "public"."stock_source_kind" ADD VALUE IF NOT EXISTS 'ncr' BEFORE 'manual';--> statement-breakpoint
ALTER TYPE "public"."stock_transaction_kind" ADD VALUE IF NOT EXISTS 'return_to_vendor' BEFORE 'issue_to_project';--> statement-breakpoint
ALTER TYPE "public"."stock_transaction_kind" ADD VALUE IF NOT EXISTS 'rework' BEFORE 'issue_to_project';--> statement-breakpoint
ALTER TYPE "public"."stock_transaction_kind" ADD VALUE IF NOT EXISTS 'sorting' BEFORE 'issue_to_project';

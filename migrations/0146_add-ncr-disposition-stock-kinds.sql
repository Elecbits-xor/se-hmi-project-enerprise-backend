ALTER TYPE "public"."stock_source_kind" ADD VALUE 'ncr' BEFORE 'manual';--> statement-breakpoint
ALTER TYPE "public"."stock_transaction_kind" ADD VALUE 'return_to_vendor' BEFORE 'issue_to_project';--> statement-breakpoint
ALTER TYPE "public"."stock_transaction_kind" ADD VALUE 'rework' BEFORE 'issue_to_project';--> statement-breakpoint
ALTER TYPE "public"."stock_transaction_kind" ADD VALUE 'sorting' BEFORE 'issue_to_project';
ALTER TYPE "public"."org_code_sequence_kind" ADD VALUE 'stock_transaction';--> statement-breakpoint
ALTER TABLE "organizations" ADD COLUMN "short_code" text;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_stock_transactions_no" ON "stock_transactions" USING btree ("org_id","transaction_no") WHERE "stock_transactions"."transaction_no" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_short_code_unique" UNIQUE("short_code");--> statement-breakpoint
ALTER TABLE "organizations" ADD CONSTRAINT "organizations_short_code_chk" CHECK ("organizations"."short_code" IS NULL OR "organizations"."short_code" ~ '^[A-Z0-9]{2}$');
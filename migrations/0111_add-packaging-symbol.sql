ALTER TABLE "packagings" ADD COLUMN "symbol" text NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_packagings_symbol_lower" ON "packagings" USING btree (lower("symbol"));--> statement-breakpoint
ALTER TABLE "packagings" ADD CONSTRAINT "packagings_symbol_chk" CHECK (char_length("packagings"."symbol") BETWEEN 1 AND 60 AND "packagings"."symbol" = btrim("packagings"."symbol"));
DROP INDEX "idx_bom_quote_lines_line";--> statement-breakpoint
ALTER TABLE "bom_quote_lines" ADD CONSTRAINT "uq_bom_quote_lines_line" UNIQUE("bom_line_item_id");
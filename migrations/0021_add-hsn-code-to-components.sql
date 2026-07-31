ALTER TABLE "components" ADD COLUMN "hsn_code" char(8);--> statement-breakpoint
CREATE INDEX "idx_components_hsn" ON "components" USING btree ("hsn_code");
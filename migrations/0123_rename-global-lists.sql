ALTER TABLE "packagings" RENAME TO "global_packagings";--> statement-breakpoint
ALTER TABLE "uoms" RENAME TO "global_uoms";--> statement-breakpoint
ALTER TABLE "global_packagings" DROP CONSTRAINT "uq_packagings_code";--> statement-breakpoint
ALTER TABLE "global_uoms" DROP CONSTRAINT "uq_uoms_code";--> statement-breakpoint
ALTER TABLE "global_uoms" DROP CONSTRAINT "uq_uoms_symbol";--> statement-breakpoint
ALTER TABLE "global_packagings" DROP CONSTRAINT "packagings_code_chk";--> statement-breakpoint
ALTER TABLE "global_packagings" DROP CONSTRAINT "packagings_name_chk";--> statement-breakpoint
ALTER TABLE "global_packagings" DROP CONSTRAINT "packagings_symbol_chk";--> statement-breakpoint
ALTER TABLE "global_uoms" DROP CONSTRAINT "uoms_code_chk";--> statement-breakpoint
ALTER TABLE "global_uoms" DROP CONSTRAINT "uoms_name_chk";--> statement-breakpoint
ALTER TABLE "global_uoms" DROP CONSTRAINT "uoms_symbol_chk";--> statement-breakpoint
ALTER TABLE "catalogue_requests" DROP CONSTRAINT "catalogue_requests_uom_id_uoms_id_fk";
--> statement-breakpoint
ALTER TABLE "catalogue_requests" DROP CONSTRAINT "catalogue_requests_packaging_id_packagings_id_fk";
--> statement-breakpoint
ALTER TABLE "containers" DROP CONSTRAINT "containers_container_type_id_packagings_id_fk";
--> statement-breakpoint
ALTER TABLE "containers" DROP CONSTRAINT "containers_capacity_uom_id_uoms_id_fk";
--> statement-breakpoint
ALTER TABLE "global_packagings" DROP CONSTRAINT "packagings_created_by_membership_id_memberships_id_fk";
--> statement-breakpoint
ALTER TABLE "global_uoms" DROP CONSTRAINT "uoms_created_by_membership_id_memberships_id_fk";
--> statement-breakpoint
DROP INDEX "uq_packagings_name_lower";--> statement-breakpoint
DROP INDEX "uq_packagings_symbol_lower";--> statement-breakpoint
DROP INDEX "idx_packagings_status";--> statement-breakpoint
DROP INDEX "uq_uoms_name_lower";--> statement-breakpoint
DROP INDEX "idx_uoms_status_category";--> statement-breakpoint
ALTER TABLE "catalogue_requests" ADD CONSTRAINT "catalogue_requests_uom_id_global_uoms_id_fk" FOREIGN KEY ("uom_id") REFERENCES "public"."global_uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_requests" ADD CONSTRAINT "catalogue_requests_packaging_id_global_packagings_id_fk" FOREIGN KEY ("packaging_id") REFERENCES "public"."global_packagings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_container_type_id_global_packagings_id_fk" FOREIGN KEY ("container_type_id") REFERENCES "public"."global_packagings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "containers" ADD CONSTRAINT "containers_capacity_uom_id_global_uoms_id_fk" FOREIGN KEY ("capacity_uom_id") REFERENCES "public"."global_uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "global_packagings" ADD CONSTRAINT "global_packagings_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "global_uoms" ADD CONSTRAINT "global_uoms_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_global_packagings_name_lower" ON "global_packagings" USING btree (lower("name"));--> statement-breakpoint
CREATE UNIQUE INDEX "uq_global_packagings_symbol_lower" ON "global_packagings" USING btree (lower("symbol"));--> statement-breakpoint
CREATE INDEX "idx_global_packagings_status" ON "global_packagings" USING btree ("status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_global_uoms_name_lower" ON "global_uoms" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "idx_global_uoms_status_category" ON "global_uoms" USING btree ("status","category");--> statement-breakpoint
ALTER TABLE "global_packagings" ADD CONSTRAINT "uq_global_packagings_code" UNIQUE("code");--> statement-breakpoint
ALTER TABLE "global_uoms" ADD CONSTRAINT "uq_global_uoms_code" UNIQUE("code");--> statement-breakpoint
ALTER TABLE "global_uoms" ADD CONSTRAINT "uq_global_uoms_symbol" UNIQUE("symbol");--> statement-breakpoint
ALTER TABLE "global_packagings" ADD CONSTRAINT "global_packagings_code_chk" CHECK ("global_packagings"."code" ~ '^pkg-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("global_packagings"."code") <= 52);--> statement-breakpoint
ALTER TABLE "global_packagings" ADD CONSTRAINT "global_packagings_name_chk" CHECK (char_length("global_packagings"."name") BETWEEN 1 AND 60 AND "global_packagings"."name" = btrim("global_packagings"."name"));--> statement-breakpoint
ALTER TABLE "global_packagings" ADD CONSTRAINT "global_packagings_symbol_chk" CHECK (char_length("global_packagings"."symbol") BETWEEN 1 AND 60 AND "global_packagings"."symbol" = btrim("global_packagings"."symbol"));--> statement-breakpoint
ALTER TABLE "global_uoms" ADD CONSTRAINT "global_uoms_code_chk" CHECK ("global_uoms"."code" ~ '^uom-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("global_uoms"."code") <= 52);--> statement-breakpoint
ALTER TABLE "global_uoms" ADD CONSTRAINT "global_uoms_name_chk" CHECK (char_length("global_uoms"."name") BETWEEN 1 AND 60 AND "global_uoms"."name" = btrim("global_uoms"."name"));--> statement-breakpoint
ALTER TABLE "global_uoms" ADD CONSTRAINT "global_uoms_symbol_chk" CHECK (char_length("global_uoms"."symbol") BETWEEN 1 AND 16 AND "global_uoms"."symbol" = btrim("global_uoms"."symbol"));
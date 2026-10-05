CREATE TYPE "public"."inward_package_condition" AS ENUM('good', 'damaged', 'wet', 'opened');--> statement-breakpoint
CREATE TYPE "public"."inward_photo_kind" AS ENUM('driver', 'vehicle', 'package');--> statement-breakpoint
CREATE TYPE "public"."inward_vehicle_type" AS ENUM('truck', 'mini_truck', 'tempo', 'van', 'two_wheeler', 'courier', 'hand_delivery', 'other');--> statement-breakpoint
CREATE TABLE "inward_photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"inward_id" uuid NOT NULL,
	"kind" "inward_photo_kind" NOT NULL,
	"document_id" uuid NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inward_photos_inward_document" UNIQUE("inward_id","document_id")
);
--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "vehicle_type" "inward_vehicle_type";--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "driver_name" text;--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "driver_phone" text;--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "package_condition" "inward_package_condition";--> statement-breakpoint
ALTER TABLE "inward_photos" ADD CONSTRAINT "inward_photos_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_photos" ADD CONSTRAINT "inward_photos_inward_id_inwards_id_fk" FOREIGN KEY ("inward_id") REFERENCES "public"."inwards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_photos" ADD CONSTRAINT "inward_photos_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_photos" ADD CONSTRAINT "inward_photos_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_photos" ADD CONSTRAINT "inward_photos_inward_org_fk" FOREIGN KEY ("inward_id","org_id") REFERENCES "public"."inwards"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_photos" ADD CONSTRAINT "inward_photos_document_org_fk" FOREIGN KEY ("document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inward_photos_inward" ON "inward_photos" USING btree ("inward_id");
CREATE TYPE "public"."catalogue_kind" AS ENUM('uom', 'packaging');--> statement-breakpoint
CREATE TYPE "public"."catalogue_request_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
DROP TABLE "uom_requests" CASCADE;
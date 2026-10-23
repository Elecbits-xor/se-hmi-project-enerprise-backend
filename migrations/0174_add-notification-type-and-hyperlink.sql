CREATE TYPE "public"."notification_type" AS ENUM('success', 'warning', 'info');--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "notification_type" "notification_type" DEFAULT 'info' NOT NULL;--> statement-breakpoint
ALTER TABLE "notifications" ADD COLUMN "has_hyperlink" boolean DEFAULT false NOT NULL;
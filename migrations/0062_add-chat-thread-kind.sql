CREATE TYPE "public"."chat_thread_kind" AS ENUM('customer_vendor', 'platform_customer', 'platform_vendor');--> statement-breakpoint
ALTER TABLE "chat_threads" DROP CONSTRAINT "uq_chat_threads_project_vendor";--> statement-breakpoint
ALTER TABLE "chat_threads" ALTER COLUMN "vendor_org_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_threads" ADD COLUMN "platform_org_id" uuid;--> statement-breakpoint
ALTER TABLE "chat_threads" ADD COLUMN "thread_kind" "chat_thread_kind" DEFAULT 'customer_vendor' NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_platform_org_id_organizations_id_fk" FOREIGN KEY ("platform_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chat_threads_customer_vendor" ON "chat_threads" USING btree ("project_id","vendor_org_id") WHERE "chat_threads"."thread_kind" = 'customer_vendor';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chat_threads_platform_customer" ON "chat_threads" USING btree ("project_id","platform_org_id") WHERE "chat_threads"."thread_kind" = 'platform_customer';--> statement-breakpoint
CREATE UNIQUE INDEX "uq_chat_threads_platform_vendor" ON "chat_threads" USING btree ("project_id","vendor_org_id","platform_org_id") WHERE "chat_threads"."thread_kind" = 'platform_vendor';--> statement-breakpoint
CREATE INDEX "idx_chat_threads_platform" ON "chat_threads" USING btree ("platform_org_id");
-- Custom migration (schema/chat.ts changed enough that drizzle-kit's plain diff isn't safe here):
--   1. chat_threads.project_id gets its own FK (previously relied solely on the composite below,
--      which Postgres skips once customer_org_id is NULL — see chat.ts for the full reasoning).
--   2. chat_threads.customer_org_id becomes nullable (NULL for platform_vendor).
--   3. chat_threads.initiated_org_id is added — NOT NULL, but the table may already have rows and
--      there is no sensible default, so it is added nullable, backfilled, then locked down. A
--      straight `ADD COLUMN ... NOT NULL` here would either fail against existing rows or force an
--      interactive "provide a default?" prompt from drizzle-kit's own generator — hence --custom.
--   4. chat_thread_reads is created.
-- Order matters throughout: nullability changes and the standalone FK first, then the new nullable
-- column, then the backfill, then NOT NULL + its FK last, once every row is guaranteed to satisfy it.

--> statement-breakpoint
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_project_id_projects_id_fk"
  FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "chat_threads" ALTER COLUMN "customer_org_id" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "chat_threads" ADD COLUMN "initiated_org_id" uuid;
--> statement-breakpoint
-- Backfill from each thread's earliest message — whichever org spoke first initiated it.
UPDATE "chat_threads" AS t
SET "initiated_org_id" = first_msg.sender_org_id
FROM (
  SELECT DISTINCT ON (thread_id) thread_id, sender_org_id
  FROM "chat_messages"
  ORDER BY thread_id, created_at ASC, id ASC
) AS first_msg
WHERE t.id = first_msg.thread_id
  AND t."initiated_org_id" IS NULL;
--> statement-breakpoint
-- Defensive only: a thread is created lazily BY its first message, so one with zero messages
-- shouldn't exist. Covers it anyway so the NOT NULL below can never fail on an orphaned row.
UPDATE "chat_threads"
SET "initiated_org_id" = COALESCE("customer_org_id", "vendor_org_id", "platform_org_id")
WHERE "initiated_org_id" IS NULL;
--> statement-breakpoint
ALTER TABLE "chat_threads" ALTER COLUMN "initiated_org_id" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "chat_threads" ADD CONSTRAINT "chat_threads_initiated_org_id_organizations_id_fk"
  FOREIGN KEY ("initiated_org_id") REFERENCES "public"."organizations"("id") ON DELETE CASCADE;
--> statement-breakpoint
CREATE TABLE "chat_thread_reads" (
  "thread_id" uuid NOT NULL,
  "membership_id" uuid NOT NULL,
  "last_read_message_id" uuid,
  "last_read_at" timestamp with time zone NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  CONSTRAINT "chat_thread_reads_thread_id_membership_id_pk" PRIMARY KEY("thread_id","membership_id")
);
--> statement-breakpoint
ALTER TABLE "chat_thread_reads" ADD CONSTRAINT "chat_thread_reads_thread_id_chat_threads_id_fk"
  FOREIGN KEY ("thread_id") REFERENCES "public"."chat_threads"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "chat_thread_reads" ADD CONSTRAINT "chat_thread_reads_membership_id_memberships_id_fk"
  FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "chat_thread_reads" ADD CONSTRAINT "chat_thread_reads_last_read_message_id_chat_messages_id_fk"
  FOREIGN KEY ("last_read_message_id") REFERENCES "public"."chat_messages"("id") ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX "idx_chat_thread_reads_membership" ON "chat_thread_reads" USING btree ("membership_id");

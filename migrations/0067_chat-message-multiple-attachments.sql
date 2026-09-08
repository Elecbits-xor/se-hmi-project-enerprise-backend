ALTER TABLE "chat_messages" DROP CONSTRAINT "chat_messages_not_empty";--> statement-breakpoint
ALTER TABLE "chat_messages" DROP CONSTRAINT "chat_messages_attachment_document_id_documents_id_fk";
--> statement-breakpoint
ALTER TABLE "chat_messages" ADD COLUMN "attachment_document_ids" uuid[] DEFAULT ARRAY[]::uuid[] NOT NULL;--> statement-breakpoint
UPDATE "chat_messages" SET "attachment_document_ids" = ARRAY["attachment_document_id"] WHERE "attachment_document_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "chat_messages" DROP COLUMN "attachment_document_id";--> statement-breakpoint
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_not_empty" CHECK ("chat_messages"."body" IS NOT NULL OR array_length("chat_messages"."attachment_document_ids", 1) > 0);
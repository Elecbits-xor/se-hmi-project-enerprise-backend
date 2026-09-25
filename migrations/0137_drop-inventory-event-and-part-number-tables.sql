ALTER TYPE "public"."org_code_sequence_kind" ADD VALUE 'material';--> statement-breakpoint
DROP TABLE "inventory_item_events" CASCADE;--> statement-breakpoint
DROP TABLE "inventory_part_number_sequences" CASCADE;
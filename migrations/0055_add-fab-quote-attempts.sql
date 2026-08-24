CREATE TABLE "fab_quote_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"fab_quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"source" text NOT NULL,
	"reason" text NOT NULL,
	"request_params" jsonb,
	"response" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "fab_quote_attempts" ADD CONSTRAINT "fab_quote_attempts_fab_quote_id_fab_quotes_id_fk" FOREIGN KEY ("fab_quote_id") REFERENCES "public"."fab_quotes"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fab_quote_attempts" ADD CONSTRAINT "fab_quote_attempts_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."fab_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_fab_quote_attempts_quote" ON "fab_quote_attempts" USING btree ("fab_quote_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_fab_quote_attempts_org" ON "fab_quote_attempts" USING btree ("org_id");
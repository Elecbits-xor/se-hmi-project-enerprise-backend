CREATE TABLE "fx_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_currency" char(3) NOT NULL,
	"to_currency" char(3) NOT NULL,
	"rate" numeric(18, 8) NOT NULL,
	"as_of" date NOT NULL,
	"source" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"raw" jsonb,
	CONSTRAINT "uq_fx_rates_pair_day" UNIQUE("from_currency","to_currency","as_of")
);
--> statement-breakpoint
CREATE INDEX "idx_fx_rates_pair_as_of" ON "fx_rates" USING btree ("from_currency","to_currency","as_of");
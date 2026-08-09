CREATE TABLE "pnp_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid,
	"uploaded_by_membership_id" uuid,
	"filename" text NOT NULL,
	"filetype" text NOT NULL,
	"filelocation" text NOT NULL,
	"filekey" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pnp_files_filekey_unique" UNIQUE("filekey")
);
--> statement-breakpoint
ALTER TABLE "pnp_files" ADD CONSTRAINT "pnp_files_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pnp_files" ADD CONSTRAINT "pnp_files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pnp_files" ADD CONSTRAINT "pnp_files_uploaded_by_membership_id_memberships_id_fk" FOREIGN KEY ("uploaded_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_pnp_files_org" ON "pnp_files" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_pnp_files_project" ON "pnp_files" USING btree ("project_id");
CREATE TABLE "membership_groups" (
	"membership_id" uuid NOT NULL,
	"group_id" text NOT NULL,
	CONSTRAINT "membership_groups_membership_id_group_id_pk" PRIMARY KEY("membership_id","group_id")
);
--> statement-breakpoint
CREATE TABLE "membership_permissions" (
	"membership_id" uuid NOT NULL,
	"permission_id" text NOT NULL,
	CONSTRAINT "membership_permissions_membership_id_permission_id_pk" PRIMARY KEY("membership_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "permission_dependencies" (
	"permission_id" text NOT NULL,
	"depends_on_permission_id" text NOT NULL,
	CONSTRAINT "permission_dependencies_permission_id_depends_on_permission_id_pk" PRIMARY KEY("permission_id","depends_on_permission_id"),
	CONSTRAINT "pd_no_self_dependency" CHECK ("permission_dependencies"."permission_id" <> "permission_dependencies"."depends_on_permission_id")
);
--> statement-breakpoint
CREATE TABLE "permission_group_children" (
	"parent_group_id" text NOT NULL,
	"child_group_id" text NOT NULL,
	CONSTRAINT "permission_group_children_parent_group_id_child_group_id_pk" PRIMARY KEY("parent_group_id","child_group_id"),
	CONSTRAINT "pgc_no_self_include" CHECK ("permission_group_children"."parent_group_id" <> "permission_group_children"."child_group_id")
);
--> statement-breakpoint
CREATE TABLE "permission_group_permissions" (
	"group_id" text NOT NULL,
	"permission_id" text NOT NULL,
	CONSTRAINT "permission_group_permissions_group_id_permission_id_pk" PRIMARY KEY("group_id","permission_id")
);
--> statement-breakpoint
CREATE TABLE "permission_groups" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"portal_type" "portal_type" NOT NULL,
	"org_id" uuid,
	"description" text,
	CONSTRAINT "permission_groups_key_portal_org_uq" UNIQUE NULLS NOT DISTINCT("key","portal_type","org_id")
);
--> statement-breakpoint
CREATE TABLE "permissions" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"resource" text NOT NULL,
	"action" text NOT NULL,
	"portal_type" "portal_type" NOT NULL,
	"description" text,
	CONSTRAINT "permissions_key_portal_uq" UNIQUE("key","portal_type")
);
--> statement-breakpoint
-- Hand-adjusted from the generated output: the existing DEFAULT is 'member'::role_type, so it
-- must be dropped before the column changes type (Postgres will not re-cast a default of the
-- old type), and the conversion is spelled with an explicit USING cast rather than relying on
-- an implicit enum -> text conversion. Re-applied straight after, now as a text literal.
ALTER TABLE "memberships" ALTER COLUMN "role" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "role" SET DATA TYPE text USING "role"::text;--> statement-breakpoint
ALTER TABLE "memberships" ALTER COLUMN "role" SET DEFAULT 'member';--> statement-breakpoint
ALTER TABLE "invitations" ALTER COLUMN "role" SET DATA TYPE text USING "role"::text;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "group_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "invitations" ADD COLUMN "permission_ids" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "membership_groups" ADD CONSTRAINT "membership_groups_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_groups" ADD CONSTRAINT "membership_groups_group_id_permission_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."permission_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_permissions" ADD CONSTRAINT "membership_permissions_membership_id_memberships_id_fk" FOREIGN KEY ("membership_id") REFERENCES "public"."memberships"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "membership_permissions" ADD CONSTRAINT "membership_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_dependencies" ADD CONSTRAINT "permission_dependencies_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_dependencies" ADD CONSTRAINT "permission_dependencies_depends_on_permission_id_permissions_id_fk" FOREIGN KEY ("depends_on_permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_group_children" ADD CONSTRAINT "permission_group_children_parent_group_id_permission_groups_id_fk" FOREIGN KEY ("parent_group_id") REFERENCES "public"."permission_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_group_children" ADD CONSTRAINT "permission_group_children_child_group_id_permission_groups_id_fk" FOREIGN KEY ("child_group_id") REFERENCES "public"."permission_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_group_permissions" ADD CONSTRAINT "permission_group_permissions_group_id_permission_groups_id_fk" FOREIGN KEY ("group_id") REFERENCES "public"."permission_groups"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_group_permissions" ADD CONSTRAINT "permission_group_permissions_permission_id_permissions_id_fk" FOREIGN KEY ("permission_id") REFERENCES "public"."permissions"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "permission_groups" ADD CONSTRAINT "permission_groups_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_pd_depends_on" ON "permission_dependencies" USING btree ("depends_on_permission_id");--> statement-breakpoint
CREATE INDEX "idx_pgc_child_group" ON "permission_group_children" USING btree ("child_group_id");--> statement-breakpoint
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_len_chk" CHECK (char_length("memberships"."role") BETWEEN 1 AND 50);--> statement-breakpoint
DROP TYPE "public"."role_type";
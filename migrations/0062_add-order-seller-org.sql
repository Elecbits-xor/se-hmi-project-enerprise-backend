ALTER TABLE "orders" DROP CONSTRAINT "orders_project_id_projects_id_fk";
--> statement-breakpoint
DROP INDEX "uq_active_order_per_project";--> statement-breakpoint
ALTER TABLE "orders" ALTER COLUMN "project_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "seller_org_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_seller_org_id_organizations_id_fk" FOREIGN KEY ("seller_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_active_order_per_project_seller" ON "orders" USING btree ("project_id","seller_org_id") WHERE "orders"."status" not in ('cancelled', 'expired');
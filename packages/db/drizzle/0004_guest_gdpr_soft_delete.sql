ALTER TABLE "guests" ADD COLUMN "deleted_at" timestamp (6) with time zone;--> statement-breakpoint
CREATE INDEX "idx_guests_org_deleted_at" ON "guests" USING btree ("org_id","deleted_at");
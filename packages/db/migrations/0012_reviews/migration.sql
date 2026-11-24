-- MGT-13 / UI-38 / CUS-05: generalised post-visit reviews (in-app + imported channels).
CREATE TABLE "reviews" (
    "id" uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    "branch_id" uuid NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
    "order_id" uuid REFERENCES "orders"("id") ON DELETE SET NULL,
    "guest_id" uuid REFERENCES "guests"("id") ON DELETE SET NULL,
    "rating" int NOT NULL CHECK ("rating" BETWEEN 1 AND 5),
    "comment" text,
    "channel" text NOT NULL DEFAULT 'in_app'
        CHECK ("channel" IN ('in_app','google','yelp','tripadvisor')),
    "status" text NOT NULL DEFAULT 'new'
        CHECK ("status" IN ('new','replied','recovered','closed')),
    "recovery_note" text,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX "idx_reviews_order" ON "reviews" ("order_id")
    WHERE "order_id" IS NOT NULL;
CREATE INDEX "idx_reviews_branch_created" ON "reviews" ("branch_id", "created_at" DESC);

ALTER TABLE "reviews" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "reviews_tenant_scope" ON "reviews"
    USING ("branch_id" = ANY (rms_current_branch_ids()))
    WITH CHECK ("branch_id" = ANY (rms_current_branch_ids()));

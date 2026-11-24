-- A.2 (CUS-04): merchant-owned payment QR codes. No gateway, no card data - the
-- restaurant uploads its bKash/Nagad/bank QR and staff confirms receipt.
CREATE TABLE "branch_payment_methods" (
    "id" uuid PRIMARY KEY DEFAULT rms_uuid_v7(),
    "branch_id" uuid NOT NULL REFERENCES "branches"("id") ON DELETE CASCADE,
    "label" text NOT NULL,
    "account_name" text,
    "account_number" text,
    "note" text,
    "qr_image" text NOT NULL,
    "is_active" boolean NOT NULL DEFAULT true,
    "sort" int NOT NULL DEFAULT 0,
    "created_at" timestamptz NOT NULL DEFAULT now(),
    "updated_at" timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX "idx_branch_payment_methods_branch"
    ON "branch_payment_methods" ("branch_id", "sort");

-- A guest claim carries the reference they see in their banking app so staff can
-- match it before capturing.
ALTER TABLE "payments" ADD COLUMN "customer_reference" text;
ALTER TABLE "payments" ADD COLUMN "claimed_at" timestamptz;

ALTER TABLE "branch_payment_methods" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "branch_payment_methods_tenant_scope" ON "branch_payment_methods"
    USING ("branch_id" = ANY (rms_current_branch_ids()))
    WITH CHECK ("branch_id" = ANY (rms_current_branch_ids()));

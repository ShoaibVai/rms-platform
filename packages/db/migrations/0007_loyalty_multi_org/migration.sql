-- MGT-12 / ADR-004: loyalty accounts are keyed per organization, and the points
-- ledger carries org_id so RLS can scope it directly.
--
-- `guest_id` as the sole PK (plus the now-redundant UNIQUE (org_id, guest_id))
-- encoded the wrong shape: the account key ignored the org that owns the guest,
-- and the ledger's tenancy was only implied through a join. The composite key and
-- the org_id column make both explicit.

ALTER TABLE "loyalty_transactions" ADD COLUMN "org_id" uuid;

UPDATE "loyalty_transactions" t
SET "org_id" = a."org_id"
FROM "loyalty_accounts" a
WHERE a."guest_id" = t."account_id";

ALTER TABLE "loyalty_transactions" ALTER COLUMN "org_id" SET NOT NULL;

ALTER TABLE "loyalty_transactions" DROP CONSTRAINT "loyalty_transactions_account_id_fkey";
-- The redundant unique is the new primary key; drop both old keys first.
ALTER TABLE "loyalty_accounts" DROP CONSTRAINT "loyalty_accounts_org_id_guest_id_key";
ALTER TABLE "loyalty_accounts" DROP CONSTRAINT "loyalty_accounts_pkey";
ALTER TABLE "loyalty_accounts" ADD CONSTRAINT "loyalty_accounts_pkey" PRIMARY KEY ("org_id", "guest_id");

ALTER TABLE "loyalty_transactions"
  ADD CONSTRAINT "loyalty_transactions_org_id_fkey"
  FOREIGN KEY ("org_id") REFERENCES "organizations"("id");
ALTER TABLE "loyalty_transactions"
  ADD CONSTRAINT "fk_loyalty_transactions_account"
  FOREIGN KEY ("org_id", "account_id")
  REFERENCES "loyalty_accounts"("org_id", "guest_id") ON DELETE CASCADE;

-- RLS no longer needs a join: the ledger carries its org.
DROP POLICY "loyalty_transactions_tenant_scope" ON "loyalty_transactions";
CREATE POLICY "loyalty_transactions_tenant_scope" ON "loyalty_transactions"
  USING (org_id = rms_current_org_id())
  WITH CHECK (org_id = rms_current_org_id());

-- ADR-008: order numbers are a per-branch *daily* sequence.
--
-- The original key (branch_id, order_no) had no day component, so the second
-- business day restarted the counter at 0001 and collided with the previous
-- day's rows. The day is now stored explicitly (branch-local, set by the API
-- from the branch timezone) and part of the unique key.
--
-- Expand-only: the column is additive and the old index is replaced, never the
-- data. Existing rows get CURRENT_DATE; the API always writes the column.

ALTER TABLE "orders" ADD COLUMN "business_date" date NOT NULL DEFAULT CURRENT_DATE;

DROP INDEX "idx_orders_no_daily";

CREATE UNIQUE INDEX "idx_orders_business_day" ON "orders"("branch_id", "business_date", "order_no");

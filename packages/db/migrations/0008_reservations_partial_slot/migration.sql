-- MGT-05: the double-booking guard was wrong by construction.
--
-- UNIQUE (branch_id, table_id, slot) treated NULL table_id as distinct (so any
-- number of unassigned reservations could share a slot) and ignored status (so a
-- cancelled/no-show row blocked that slot forever). Live reservations only.

ALTER TABLE "reservations" DROP CONSTRAINT "reservations_branch_id_table_id_slot_key";
CREATE UNIQUE INDEX "idx_reservations_table_slot" ON "reservations"("branch_id", "table_id", "slot")
  WHERE "status" IN ('pending', 'confirmed') AND "table_id" IS NOT NULL;

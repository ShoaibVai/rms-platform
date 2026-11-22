-- ADR-007: webhook_events is an inbox, not a "seen" marker.
--
-- Previously the row was inserted before settlement and never updated, so a
-- handler that failed after claiming the event made every provider retry look
-- like a duplicate - the settlement event was silently lost. The row now tracks
-- pending/processed/failed, attempts and the last error, so a retry can re-claim
-- a failed event while a processed one stays idempotent.

ALTER TABLE "webhook_events" ADD COLUMN "status" text NOT NULL DEFAULT 'pending';
ALTER TABLE "webhook_events" ADD COLUMN "attempts" int NOT NULL DEFAULT 0;
ALTER TABLE "webhook_events" ADD COLUMN "last_error" text;
ALTER TABLE "webhook_events" ADD COLUMN "processed_at" timestamptz;

ALTER TABLE "webhook_events"
  ADD CONSTRAINT "webhook_events_status_check"
  CHECK ("status" IN ('pending', 'processed', 'failed'));

-- Rows that existed under the old semantics were treated as consumed.
UPDATE "webhook_events" SET "status" = 'processed', "processed_at" = "received_at", "attempts" = 1;

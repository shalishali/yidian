-- Apply once with the old service stopped and a database backup available.
-- Legacy counters remain untouched and are not considered verified.
BEGIN TRANSACTION;
ALTER TABLE "product" ADD COLUMN "browseCollectedAt" TEXT;
ALTER TABLE "product" ADD COLUMN "wantCollectedAt" TEXT;
COMMIT;

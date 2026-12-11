ALTER TABLE "follow_ups"
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'SENT',
  ADD COLUMN IF NOT EXISTS "lease_expires_at" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "follow_ups_status_lease_expires_at_idx"
  ON "follow_ups" ("status", "lease_expires_at");

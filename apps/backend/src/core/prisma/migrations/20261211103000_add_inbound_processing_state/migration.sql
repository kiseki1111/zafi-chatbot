ALTER TABLE "messages"
  ADD COLUMN IF NOT EXISTS "processing_state" TEXT,
  ADD COLUMN IF NOT EXISTS "processing_updated_at" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "messages_processing_state_processing_updated_at_idx"
  ON "messages" ("processing_state", "processing_updated_at");

-- Backfill recent legacy customer messages that have no later bot reply.
UPDATE "messages" inbound
SET "processing_state" = 'QUEUED',
    "processing_updated_at" = CURRENT_TIMESTAMP
WHERE inbound."sender_type" = 'customer'
  AND inbound."processing_state" IS NULL
  AND inbound."created_at" >= CURRENT_TIMESTAMP - INTERVAL '15 minutes'
  AND EXISTS (
    SELECT 1
    FROM "conversations" conv
    WHERE conv."id" = inbound."conversation_id"
      AND conv."mode" = 'bot'
      AND conv."instance_name" NOT LIKE 'asisten-%'
      AND conv."instance_name" <> 'CLI_TEST_SESSION'
      AND conv."instance_name" NOT ILIKE '%test-video%'
      AND conv."instance_name" NOT ILIKE '%silent%'
      AND conv."instance_name" NOT ILIKE '%manual-only%'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM "messages" outbound
    WHERE outbound."conversation_id" = inbound."conversation_id"
      AND outbound."sender_type" = 'bot'
      AND outbound."created_at" >= inbound."created_at"
  );

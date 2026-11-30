ALTER TABLE "hris_assistant_messages"
    ADD COLUMN IF NOT EXISTS "message_type" VARCHAR(20) NOT NULL DEFAULT 'text',
    ADD COLUMN IF NOT EXISTS "media_url" TEXT;

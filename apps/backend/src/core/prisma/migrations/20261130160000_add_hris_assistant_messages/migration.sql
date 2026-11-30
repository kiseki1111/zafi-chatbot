CREATE TABLE IF NOT EXISTS "hris_assistant_messages" (
    "id" TEXT NOT NULL,
    "tenant_id" TEXT NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "sender" VARCHAR(20) NOT NULL,
    "content" TEXT NOT NULL,
    "tool_calls" JSONB,
    "source" VARCHAR(20) NOT NULL DEFAULT 'whatsapp',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "hris_assistant_messages_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "hris_assistant_messages_tenant_id_phone_created_at_idx"
    ON "hris_assistant_messages"("tenant_id", "phone", "created_at");

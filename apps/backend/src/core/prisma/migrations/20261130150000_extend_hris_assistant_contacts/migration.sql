-- Ensure hris_assistant_contacts has all metadata columns for Whitelist Nomor WA
ALTER TABLE "hris_assistant_contacts"
    ADD COLUMN IF NOT EXISTS "nik" VARCHAR(50),
    ADD COLUMN IF NOT EXISTS "department" VARCHAR(100),
    ADD COLUMN IF NOT EXISTS "position" VARCHAR(100),
    ADD COLUMN IF NOT EXISTS "is_registered_on_wa" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS "note" TEXT,
    ADD COLUMN IF NOT EXISTS "last_active_at" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

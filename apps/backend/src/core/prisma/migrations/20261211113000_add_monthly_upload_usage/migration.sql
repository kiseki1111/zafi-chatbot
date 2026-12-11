CREATE TABLE IF NOT EXISTS "upload_usages" (
  "tenant_id" TEXT NOT NULL,
  "period_start" TIMESTAMP(3) NOT NULL,
  "bytes_used" BIGINT NOT NULL DEFAULT 0,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "upload_usages_pkey" PRIMARY KEY ("tenant_id", "period_start"),
  CONSTRAINT "upload_usages_tenant_id_fkey"
    FOREIGN KEY ("tenant_id") REFERENCES "tenants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "upload_usages_period_start_idx"
  ON "upload_usages" ("period_start");

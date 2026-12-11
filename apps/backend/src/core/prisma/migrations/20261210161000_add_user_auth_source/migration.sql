DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AuthSource') THEN
        CREATE TYPE "AuthSource" AS ENUM ('LEGACY_LOCAL', 'LOCAL_BYPASS', 'CONSOLE');
    END IF;
END
$$;

ALTER TABLE "users"
    ADD COLUMN IF NOT EXISTS "auth_source" "AuthSource" NOT NULL DEFAULT 'LEGACY_LOCAL';

UPDATE "users"
SET "auth_source" = 'CONSOLE'
WHERE COALESCE("password", '') = ''
  AND "auth_source" = 'LEGACY_LOCAL';

UPDATE "users"
SET "auth_source" = 'LOCAL_BYPASS'
WHERE LOWER("email") = 'superadmin@umkm.id'
  AND "role" = 'superadmin'
  AND COALESCE("password", '') <> ''
  AND "auth_source" = 'LEGACY_LOCAL';

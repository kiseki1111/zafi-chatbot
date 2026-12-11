-- The original auth_source migration may already be recorded in deployed databases.
-- Keep this forward-only migration so the existing local superadmin is tagged too.
UPDATE "users"
SET "auth_source" = 'LOCAL_BYPASS'
WHERE LOWER("email") = 'superadmin@umkm.id'
  AND "role" = 'superadmin'
  AND COALESCE("password", '') <> ''
  AND "auth_source" = 'LEGACY_LOCAL';

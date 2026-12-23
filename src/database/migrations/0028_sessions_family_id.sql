-- #814/#818: sessions gain the refresh-token rotation family so a whole
-- refresh chain maps to one row, revocation can burn the family, and stale
-- rows can be pruned. Existing rows keep NULL family_id (no backfill) and
-- remain revocable/blacklistable exactly as before.
ALTER TABLE "sessions"
  ADD COLUMN IF NOT EXISTS "family_id" varchar(64);
-- One row per refresh family (NULLs are exempt from uniqueness in Postgres,
-- so pre-migration rows coexist). Backs SessionService.refreshSession's
-- one-row-per-login collapse (#818).
CREATE UNIQUE INDEX IF NOT EXISTS "idx_sessions_family_id"
  ON "sessions" ("family_id");
CREATE INDEX IF NOT EXISTS "idx_sessions_user_family_id"
  ON "sessions" ("user_id", "family_id");

-- #806: attribute admin mutations to the admin who made them.
-- actor_id was previously only present (for credit operations) inside the
-- JSONB `fields` payload, where it can't be indexed or filtered cheaply.
-- No FK to users: an audit row has to outlive whatever happens to the
-- account it names. Existing rows are left NULL (no backfill).
ALTER TABLE "audit_logs"
  ADD COLUMN IF NOT EXISTS "actor_id" uuid;

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_id_created_at
  ON audit_logs (actor_id, created_at);

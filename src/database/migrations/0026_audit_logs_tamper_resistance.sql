-- Enforce append-only semantics on audit_logs and add hash-chaining columns
-- so any row mutation, deletion, or reordering is detectable.

ALTER TABLE "audit_logs"
  ADD COLUMN IF NOT EXISTS "sequence_number" BIGSERIAL NOT NULL,
  ADD COLUMN IF NOT EXISTS "prev_hash" VARCHAR(64),
  ADD COLUMN IF NOT EXISTS "row_hash" VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_audit_logs_sequence_number
  ON audit_logs (sequence_number);

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation()
RETURNS TRIGGER AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only: % operations are not permitted', TG_OP
    USING ERRCODE = '42501';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_audit_logs_append_only ON audit_logs;

CREATE TRIGGER trg_audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW
  EXECUTE FUNCTION prevent_audit_log_mutation();

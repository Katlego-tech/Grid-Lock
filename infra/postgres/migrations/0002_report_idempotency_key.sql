-- 0002_report_idempotency_key.sql -- Report.idempotency_key: docs/design/domain-model.md section 3
-- (T047), rules in docs/design/ingest.md section 4.3.
--
-- The client's Idempotency-Key header on POST /api/reports, stored on the report so that a phone's
-- retry after a lost response resolves to the first report instead of creating a second one (which
-- the verifier would count as corroboration that never happened).
--
-- UNIQUE is what makes a concurrent retry resolve to one row: INSERT ... ON CONFLICT
-- (idempotency_key) DO NOTHING blocks on the unique index until the first transaction ends.
-- NULL (no header) is allowed many times, because Postgres treats NULLs as distinct in a UNIQUE
-- constraint: two requests without a key are two reports, as before.
--
-- Additive only: nullable, no default, no backfill. Applied by infra/postgres/migrate.sh inside
-- its own transaction, so no BEGIN/COMMIT here.

ALTER TABLE reports ADD COLUMN idempotency_key uuid UNIQUE;

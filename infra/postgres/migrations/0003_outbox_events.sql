-- 0003_outbox_events.sql -- ingest-api's transactional outbox: docs/design/ingest.md
-- sections 3, 4.1 and 5.2.
--
-- OutboxEvent is private to ingest-api (it is not in domain-model.md), so the infra test
-- suite checks this table against ingest.md's own class diagram, both directions. A column
-- that is not in that diagram does not belong here -- change the document first.
--
-- Applied by infra/postgres/migrate.sh, which wraps each file in one transaction and
-- records it in schema_migrations. So no BEGIN/COMMIT here.
--
--   * a row is committed together with its report and is never given up on: there is no
--     FAILED status (ingest.md invariant 4), only PENDING until the broker confirms
--   * PUBLISHED is final (section 5.2 draws no transition out of it, and nothing about a
--     published row changes afterwards), and a row is
--     PUBLISHED exactly when it has a published_at
--   * outbox rows are never deleted: they are the record of what was announced

CREATE TYPE outbox_status AS ENUM ('PENDING', 'PUBLISHED');

CREATE TABLE outbox_events (
    id             uuid PRIMARY KEY,
    event_type     text NOT NULL CHECK (event_type ~ '[^[:space:]]'),
    payload        jsonb NOT NULL,
    status         outbox_status NOT NULL DEFAULT 'PENDING',
    attempt_count  integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
    created_at     timestamptz NOT NULL DEFAULT now(),
    published_at   timestamptz,
    last_error     text,
    CHECK ((status = 'PUBLISHED') = (published_at IS NOT NULL))
);

-- The sweep: the oldest PENDING rows first. Published rows are not in the index.
CREATE INDEX outbox_events_pending_ix ON outbox_events (created_at) WHERE status = 'PENDING';

CREATE FUNCTION outbox_events_guard() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.status = 'PUBLISHED' THEN
        RAISE EXCEPTION 'outbox_events %: a PUBLISHED row is final', OLD.id
            USING ERRCODE = 'check_violation';
    END IF;
    IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
        RAISE EXCEPTION 'outbox_events rows are never deleted'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER outbox_events_final_published
    BEFORE UPDATE ON outbox_events
    FOR EACH ROW EXECUTE FUNCTION outbox_events_guard();

CREATE TRIGGER outbox_events_never_deleted
    BEFORE DELETE ON outbox_events
    FOR EACH ROW EXECUTE FUNCTION outbox_events_guard();

CREATE TRIGGER outbox_events_never_truncated
    BEFORE TRUNCATE ON outbox_events
    FOR EACH STATEMENT EXECUTE FUNCTION outbox_events_guard();

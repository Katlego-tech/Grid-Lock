# Design — `ingest-api`

**Status:** `agreed` (Katlego, 2026-09-29) · **Owner:** Katlego (Gemini; revised by Claude) ·
**Tasks:** `T002` · **Spec:** `US1`, `US5` · **Domain model:** [domain-model.md](domain-model.md)

---

## 1. What this covers

`ingest-api` is GridLock's front door. It:

1. Accepts reports on `POST /api/reports`, validates them, commits them to PostgreSQL and returns
   `202` with a `report_id` in **≤ 200ms p95**, before any AI runs.
2. Guarantees that `report.received` reaches RabbitMQ even when the broker is down, through a
   transactional outbox — the ack is never traded for the publish.
3. Serves the responder queue (`GET /api/queue`): the ranked `active` group and the `needs_review`
   group, which also holds reports nobody has triaged yet.
4. Serves report detail (`GET /api/reports/{id}`) and the two acknowledge actions — one report,
   or every open report in an incident.

It does **not** cover triage (`triage.md`), corroboration (`verification.md`), the reporter app's
offline queue and GPS handling (`reporter-app.md`), or the console's components
(`responder-console.md`).

---

## 2. Reference material

| Kind | Where |
| --- | --- |
| Shared domain model | [domain-model.md](domain-model.md) §3 (`Report`, invariants), §4 (failure table), §5 (report lifecycle), §6 (HTTP + AMQP contracts, delivery semantics) |
| User stories | `US1` (submit and get an immediate ack), `US5` (ranked responder queue) |
| Governing rules | Never lose a report: persist before publish, ack before triage. Budgets: ack ≤ 200ms p95; submit → visible in the queue ≤ 5s. |
| Schema contracts | `packages/contracts/gridlock_contracts/` (`Tier`, `ReportState`, `LocationConfidence`, `QueueItem`) |

---

## 3. Domain model

`Report` and `QueueItem` are exactly as in domain-model §3/§6 and are imported from `contracts`,
never re-declared. `OutboxEvent` is private to this service.

```mermaid
classDiagram
    class Report {
        +UUID id
        +str description
        +Optional~Coordinates~ reported_coords
        +Optional~str~ reported_landmark
        +Optional~str~ category_hint
        +ReportState state
        +datetime received_at
        +Optional~UUID~ incident_id
        +str source_channel
        +Optional~UUID~ idempotency_key
    }

    class OutboxEvent {
        +UUID id
        +str event_type
        +dict payload
        +OutboxStatus status
        +int attempt_count
        +datetime created_at
        +Optional~datetime~ published_at
        +Optional~str~ last_error
    }

    class OutboxStatus {
        <<enumeration>>
        PENDING
        PUBLISHED
    }

    class Coordinates {
        +float lat
        +float lon
    }

    Report "1" --> "0..1" Coordinates : reported_coords
    Report "1" --> "1" OutboxEvent : announced by
    OutboxEvent "1" --> "1" OutboxStatus : status
```

### Invariants

1. **Verbatim description.** `description` is stored exactly as submitted — no trimming, case
   changes or spell-correction. Validation *reads* `description.strip()` to reject blank input but
   never writes the stripped value.
2. **Server time only.** `received_at` is set by `ingest-api` (`datetime.now(timezone.utc)`) when
   the request is processed. The request has no timestamp field, so there is nothing to trust.
3. **One transaction.** `INSERT Report(state=RECEIVED)` and `INSERT OutboxEvent(status=PENDING)`
   commit together or not at all.
4. **An outbox row is never given up on.** There is no `FAILED` status: a safety report that could
   not be published keeps retrying. `attempt_count` and `last_error` exist for alerting — a
   `PENDING` row older than 60s raises an alert — not for abandoning it.
5. **Idempotency.** A request with an `Idempotency-Key` creates at most one report. A second request
   with the same key and the same body returns the first report's `202` and writes nothing; with a
   different body it is a `422` and writes nothing (§4.3).

---

## 4. Flow and the outbox

### 4.1 Submit: happy path and broker-down path

The fast path publishes inline, so a healthy broker gets the message in milliseconds; the sweep is
the guarantee. Both can publish the same row — that is accepted, because delivery is at-least-once
and every consumer is idempotent on `report_id` (domain-model §6).

```mermaid
sequenceDiagram
    autonumber
    participant C as Reporter client
    participant API as ingest-api
    participant P as Publisher (long-lived channel)
    participant DB as PostgreSQL
    participant MQ as RabbitMQ (exchange gridlock)
    participant SW as Outbox sweep (background task)

    C->>API: POST /api/reports {description, coords?, landmark?, category_hint?} + Idempotency-Key?
    Note over API: Step 1 — validate (≤ 2ms)
    alt description blank/whitespace or > 2000 chars, bad coords, or Idempotency-Key not a UUID
        API-->>C: 422 (nothing persisted, nothing published)
        Note over API: stop
    end

    Note over API,DB: Step 2 — one transaction (≤ 35ms p95, 100ms statement timeout)
    API->>DB: INSERT reports (state='RECEIVED', received_at=now)
    API->>DB: INSERT outbox (event_type='report.received', status='PENDING')
    API->>DB: COMMIT

    Note over API,MQ: Step 3 — fast-path publish (hard timeout 50ms)
    API->>P: is the channel open?
    alt channel open and confirm arrives within 50ms
        P->>MQ: publish report.received (publisher confirm)
        MQ-->>P: basic.ack
        API->>DB: UPDATE outbox SET status='PUBLISHED', published_at=now WHERE id=:id AND status='PENDING'
        API-->>C: 202 {report_id, received_at}
    else channel closed, confirm times out, or AMQP error
        Note over API: No reconnect attempt on the request path — reconnecting is the publisher's background job
        API->>DB: UPDATE outbox SET attempt_count=attempt_count+1, last_error=:err WHERE id=:id
        API-->>C: 202 {report_id, received_at}
    end

    Note over SW,MQ: Step 4 — sweep, every 1s
    loop while the service runs
        SW->>DB: claim ≤ 100 PENDING rows older than 2s (FOR UPDATE SKIP LOCKED)
        alt rows found and channel open
            SW->>MQ: publish each (publisher confirm)
            MQ-->>SW: basic.ack
            SW->>DB: UPDATE outbox SET status='PUBLISHED', published_at=now
        else broker still down
            SW->>DB: UPDATE outbox SET attempt_count=attempt_count+1, last_error=:err
        end
    end
```

The sweep skips rows younger than 2s so that it does not normally race the fast path for a row the
fast path is still publishing. That shrinks the duplicate window; it does not close it, and nothing
depends on it being closed.

### 4.2 Ack budget (p95 ≤ 200ms)

| Step | Operation | p95 target | Guard |
| --- | --- | --- | --- |
| 1 | Pydantic validation | 2ms | — |
| 2 | Pool checkout + two INSERTs + COMMIT | 35ms | 100ms statement timeout |
| 3 | Channel check + publish + confirm | 20ms | 50ms hard timeout |
| 3 | Outbox status UPDATE | 10ms | 100ms statement timeout |
| — | **Replay of a keyed request** (§4.3): one INSERT that does nothing + one indexed lookup by key. No broker call, no outbox write, so it holds with the broker down | ≈ 15ms | 100ms statement timeout |
| — | **Total, POST → 202** | **≈ 70ms** | worst case with every guard hit ≈ 250ms, which is why each guard is a *timeout*, not a retry |

The 202 is returned before the sweep or any downstream consumer runs. US1's measurement is taken
with triage stopped.

### 4.3 Idempotent submit (`Idempotency-Key`)

A phone that loses the response to a submit retries it, and the retry must return the first report,
not create a second one: the verifier would count the pair as corroboration that never happened.
The client sends `Idempotency-Key: <uuid>` (reporter-app §4.1); the keyed path is below. A request
with no header takes §4.1 unchanged.

```mermaid
sequenceDiagram
    autonumber
    participant C as Reporter client
    participant API as ingest-api
    participant DB as PostgreSQL

    C->>API: POST /api/reports {...} + Idempotency-Key K
    alt K is not a valid UUID
        API-->>C: 422 (nothing persisted, nothing published)
    end

    Note over API,DB: First request with K
    API->>DB: INSERT reports (..., idempotency_key=K) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, received_at
    DB-->>API: one row
    API->>DB: INSERT outbox (event_type='report.received', status='PENDING')
    API->>DB: COMMIT
    Note over API: publish as in 4.1
    API-->>C: 202 {report_id, received_at}

    Note over API,DB: Replay of K (the response was lost)
    API->>DB: INSERT reports (...) ON CONFLICT (idempotency_key) DO NOTHING RETURNING id, received_at
    DB-->>API: no row
    API->>DB: SELECT id, received_at, (stored fields IS NOT DISTINCT FROM this body) FROM reports WHERE idempotency_key=K
    alt same body
        API-->>C: 202 {first report_id, ORIGINAL received_at} (no outbox row, no publish)
    else different body
        API-->>C: 422 (nothing written)
    end

    Note over API,DB: Concurrent request with K while the first transaction is open
    API->>DB: INSERT reports (...) ON CONFLICT DO NOTHING (blocks on the unique index)
    alt first transaction commits
        DB-->>API: no row, then the SELECT above sees the committed first row
        API-->>C: 202 {first report_id, ORIGINAL received_at} or 422 as above
    else first transaction rolls back
        DB-->>API: one row, this request is now the first
    end
```

Rules:

- **Header.** `Idempotency-Key: <uuid>`, optional. The accepted form is the hyphenated
  8-4-4-4-12 hex form only (`xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx`), in any letter case and of any
  UUID version; the app sends a v4. Anything else is a `422` with nothing persisted or published,
  including the forms some UUID parsers also accept: braced (`{...}`), `urn:uuid:...`, and 32 hex
  digits without hyphens. It is a header,
  not a body field, so the §6.2 models do not change.
- **Storage.** `Report.idempotency_key`, a nullable `uuid` column with a `UNIQUE` constraint
  (migration `0002_report_idempotency_key.sql`). It is kept as long as the report row; there is no
  expiry. No header leaves it `NULL`, and `NULL` is allowed many times, so two identical requests
  without a key make two reports, as today.
- **Mechanism.** `INSERT INTO reports (...) VALUES (...) ON CONFLICT (idempotency_key) DO NOTHING
  RETURNING id, received_at`. A row returned means this request is the first: insert the outbox row
  in the same transaction, commit, publish as in §4.1. No row returned means the key exists: read
  the existing row by key, write nothing (no outbox row), and answer with the first report's `202`
  or a `422`.
- **Replay answer.** The first report's `report_id` and its original `received_at`, not the time of
  the retry.
- **Body comparison.** Done on the normalised values the server stores, through the same path as the
  first request, never on raw JSON or raw floats. The compared fields are `description` (stored
  verbatim, invariant 1, so compared exactly: the server never trims it), `reported_landmark` and
  `category_hint` (both as stored) and `reported_coords`. Coordinates are compared after the same
  `geography(Point, 4326)` construction the INSERT uses, on the stored value, with both sides cast
  to `geometry`: `reported_coords::geometry IS NOT DISTINCT FROM (<the INSERT's point
  expression>)::geometry`. The cast is lossless for a 4326 point and keeps the SRID. (PostGIS has
  no `ST_AsEWKB(geography)`, so comparing the EWKB of the two geography values does not run.)
  Every comparison uses `IS NOT DISTINCT FROM`, so `NULL` equals `NULL`. Nothing the server derives
  is compared: `id`, `state`, `received_at`, `incident_id`, `source_channel`.
- **Same key, different body.** `422`, nothing written. The phone treats any `4xx` as "not
  accepted" and keeps the text (reporter-app §4.1).
- **Isolation.** Postgres default `READ COMMITTED`. A concurrent request with the same key blocks on
  the unique index until the first transaction ends. If the first commits, the waiter's INSERT does
  nothing and its following SELECT, a new statement with a new snapshot, sees the committed row. If
  the first rolled back, the waiter's INSERT proceeds and it becomes the first. So there is no "in
  flight" `409` case.
- **Scope.** The key is global, not per reporter. That is acceptable because reporters are anonymous
  (SPEC non-goal: identity verification of reporters; reporter-app §1 and §10: no reporter
  accounts). Holding a key reveals only that report's `report_id` and `received_at`, and only to
  someone who also sends the identical body, since a different body gets `422`. A client-chosen
  UUIDv4 (122 random bits) is the only credential involved. If reporters are ever identified, the
  key must become scoped to the reporter.
- **Client rule.** The key is minted once, when the `PendingSubmission` is saved on the phone (state
  `Saved`), and reused unchanged for every retry of that saved submission. Any edit to the content,
  for example after `Rejected` with the text kept and edited, creates a new `PendingSubmission` and
  so a new key. Without this an edited retry would get `422` and look rejected.

---

## 5. State

### 5.1 Report — the transitions `ingest-api` performs

Domain-model §5 is the full machine. `ingest-api` performs only these:

```mermaid
stateDiagram-v2
    [*] --> RECEIVED : POST /api/reports
    RECEIVED --> ACKNOWLEDGED : POST /api/reports/{id}/acknowledge
    TRIAGED --> ACKNOWLEDGED : POST /api/reports/{id}/acknowledge
    NEEDS_REVIEW --> ACKNOWLEDGED : POST /api/reports/{id}/acknowledge
```

`POST /api/incidents/{id}/acknowledge` performs the same transitions for every open report in the
incident, in one statement — it is not a new transition.

`RESOLVED` has no endpoint yet (domain-model §10), so this service cannot reach it.

Acknowledge is one guarded statement, so two responders racing get one `200` and one `409`:

```sql
UPDATE reports SET state = 'ACKNOWLEDGED'
 WHERE id = :id AND state IN ('RECEIVED', 'TRIAGED', 'NEEDS_REVIEW')
RETURNING state;
```

No row returned → `404` if the id does not exist, otherwise `409` (it is `ACKNOWLEDGED` or
`RESOLVED`).

The incident version is the same statement over the incident's reports, so a card is one action
that either takes everything still open or reports that someone else already did:

```sql
UPDATE reports SET state = 'ACKNOWLEDGED'
 WHERE incident_id = :incident_id AND state IN ('RECEIVED', 'TRIAGED', 'NEEDS_REVIEW')
RETURNING id;
```

No rows → `404` if the incident does not exist, otherwise `409`.

### 5.2 OutboxEvent

```mermaid
stateDiagram-v2
    [*] --> PENDING : committed with its Report
    PENDING --> PENDING : publish failed (attempt_count + 1)
    PENDING --> PUBLISHED : broker confirm received
    PUBLISHED --> [*]
```

---

## 6. Contracts

### 6.1 HTTP

Exactly domain-model §6; restated here with the codes this service returns.

| Method | Path | Request | Response |
| --- | --- | --- | --- |
| `POST` | `/api/reports` | `ReportCreateRequest`, header `Idempotency-Key?: UUID` (§4.3) | `202 ReportCreateResponse` · same key + same body → the first report's `202` · `422` on invalid input, a non-UUID key, or a reused key with a different body |
| `GET` | `/api/queue` | `?state=active\|needs_review` (default `active`), `?limit=` 1..200 (default 50) | `200 {items: QueueItem[]}` · `422` on an unknown `state` or out-of-range `limit` |
| `GET` | `/api/reports/{id}` | — | `200 ReportDetail` · `404` |
| `POST` | `/api/reports/{id}/acknowledge` | — | `200 ReportAcknowledgeResponse {state: "ACKNOWLEDGED"}` · `404` · `409` |
| `POST` | `/api/incidents/{id}/acknowledge` | — | `200 IncidentAcknowledgeResponse {state: "ACKNOWLEDGED", report_ids: UUID[]}` · `404` · `409` |

### 6.2 Payloads

The `Idempotency-Key` is a header, not a body field, so none of the models below change.

```python
# These models live in packages/contracts/gridlock_contracts/models.py. ingest-api imports
# them and never re-declares them; the text below is the spec they implement.
from gridlock_contracts.models import (
    Coordinates,
    QueueItem,
    QueueResponse,
    ReportAcknowledgeResponse,
    IncidentAcknowledgeResponse,
    ReportCreateRequest,
    ReportCreateResponse,
    ReportDetail,
)

class ReportCreateRequest(ContractModel):
    description: NonBlankText = Field(..., min_length=1, max_length=2000)  # original, unstripped — it is evidence
    coords: Coordinates | None = None
    landmark: str | None = Field(None, max_length=200)
    category_hint: str | None = Field(None, max_length=100)

class ReportCreateResponse(ContractModel):
    report_id: UUID
    received_at: AwareDatetime

class QueueResponse(ContractModel):
    items: list[QueueItem]

class ReportAcknowledgeResponse(ContractModel):
    state: Literal["ACKNOWLEDGED"]

class IncidentAcknowledgeResponse(ContractModel):
    state: Literal["ACKNOWLEDGED"]
    report_ids: list[UUID]

# Not a contract: a query parameter, so it stays in ingest-api.
QueueState = Literal["active", "needs_review"]
```

`ReportDetail` (also in `gridlock_contracts.models`) is the `QueueItem` fields plus
`reported_coords`, `reported_landmark`, `category_hint`, `evidence`, `resolved_coords`, `model_id`
and `prompt_version` — every one a column that already exists in domain-model §3. When no
`triage_results` row exists (a `RECEIVED` report, or one acknowledged before triage), `tier`,
`reason`, `grid_cell`, `resolved_coords`, `model_id`, `prompt_version`, `failure_reason` and
`evidence` are `null`, and `location_confidence` is `UNKNOWN`, derived as in the queue query, not
stored. `failure_reason` stays `null` here: the queue's `'not yet triaged'` is a presentation rule
of the needs-review query and is not repeated in the detail. Once a result exists, it is a success
(`tier` and `reason`) or a failure (`failure_reason`), never both (`triage_success_xor_failure`),
and `evidence` is the stored array: `[]` when nothing was retrieved, failed triages included. `GET /api/reports/{id}` is responder-facing full detail; the console is
its only consumer for now. A reporter-facing lookup is undesigned (reporter-app.md §10) and, if
designed, gets its own shape.

What the contracts deliberately leave out:

- **`422` bodies.** Clients branch on the status code of a `422` and never parse its body.
- **Acknowledge requests.** Both acknowledge calls carry no body.
- **`Idempotency-Key`.** A request header (a UUID, specified with T047), not a body field.

### 6.3 Queue queries

`corroboration_count` is computed here, at read time, per domain-model §3 — there is no stored
counter to read.

```sql
-- state=active: triaged, not yet taken, grouped by incident (domain-model §6 "Queue grouping")
WITH open AS (
  SELECT r.id AS report_id, r.incident_id, tr.tier, tr.reason, tr.grid_cell,
         tr.location_confidence, r.state, r.received_at, r.description, tr.failure_reason,
         COALESCE(r.incident_id, r.id) AS group_id,
         CASE tr.tier WHEN 'CRITICAL_DISPATCH' THEN 1 WHEN 'URGENT' THEN 2
                      WHEN 'ADVISORY' THEN 3 WHEN 'MONITOR' THEN 4 END AS tier_rank,
         CASE WHEN r.incident_id IS NULL THEN 1
              ELSE (SELECT COUNT(*) FROM reports x WHERE x.incident_id = r.incident_id)
         END AS corroboration_count
    FROM reports r
    JOIN triage_results tr ON tr.report_id = r.id
   WHERE r.state = 'TRIAGED'
), keyed AS (
  SELECT o.*, MIN(tier_rank)   OVER g AS group_tier,
              MIN(received_at) OVER g AS group_oldest
    FROM open o WINDOW g AS (PARTITION BY group_id)
), ranked AS (
  SELECT k.*, DENSE_RANK() OVER (ORDER BY group_tier, corroboration_count DESC,
                                          group_oldest, group_id) AS group_rank
    FROM keyed k
)
SELECT report_id, incident_id, tier, reason, corroboration_count, grid_cell,
       location_confidence, state, received_at, description, failure_reason
  FROM ranked
 WHERE group_rank <= :limit
 ORDER BY group_rank, tier_rank, received_at;

-- state=needs_review: failed triage, plus anything still untriaged after the 5s budget
SELECT r.id AS report_id, r.incident_id, NULL AS tier, NULL AS reason,
       CASE WHEN r.incident_id IS NULL THEN 1
            ELSE (SELECT COUNT(*) FROM reports x WHERE x.incident_id = r.incident_id)
       END AS corroboration_count,
       tr.grid_cell, COALESCE(tr.location_confidence, 'UNKNOWN') AS location_confidence,
       r.state, r.received_at, r.description,
       COALESCE(tr.failure_reason, 'not yet triaged') AS failure_reason
  FROM reports r
  LEFT JOIN triage_results tr ON tr.report_id = r.id
 WHERE r.state = 'NEEDS_REVIEW'
    OR (r.state = 'RECEIVED' AND r.received_at < now() - interval '5 seconds')
 ORDER BY r.received_at ASC
 LIMIT :limit;
```

Indexes: `reports (state, received_at)`, `reports (incident_id)`, `triage_results (report_id)` unique.

### 6.4 AMQP publication

Routing key `report.received` on exchange `gridlock`; payload exactly as domain-model §6:

```json
{
  "report_id": "UUID string",
  "description": "verbatim text",
  "reported_coords": {"lat": -26.2361, "lon": 27.9068},
  "reported_landmark": "text or null",
  "category_hint": "text or null",
  "received_at": "2026-09-29T12:00:00.000000Z"
}
```

`reported_coords` is `null` when the request had none.

---

## 7. Structure

| Path | New? | Responsibility |
| --- | --- | --- |
| `services/ingest-api/pyproject.toml` | new | Pinned deps: FastAPI, uvicorn, aio-pika, psycopg, pydantic, `gridlock-contracts` |
| `services/ingest-api/src/gridlock_ingest/app.py` | new | App lifecycle: starts the publisher and the outbox sweep, error handlers |
| `services/ingest-api/src/gridlock_ingest/database.py` | new | Connection pool |
| `services/ingest-api/src/gridlock_ingest/repository.py` | new | Report + outbox inserts, guarded acknowledge, the two queue queries |
| `services/ingest-api/src/gridlock_ingest/publisher.py` | new | One long-lived channel with confirms; reconnects in the background, never on a request |
| `services/ingest-api/src/gridlock_ingest/outbox.py` | new | The sweep task |
| `services/ingest-api/src/gridlock_ingest/routes/reports.py` | new | `POST /api/reports`, `GET /api/reports/{id}`, acknowledge |
| `services/ingest-api/src/gridlock_ingest/routes/incidents.py` | new | `POST /api/incidents/{id}/acknowledge` |
| `services/ingest-api/src/gridlock_ingest/routes/queue.py` | new | `GET /api/queue` |
| `services/ingest-api/tests/test_ingest.py` | new | Validation, persistence, ack budget |
| `services/ingest-api/tests/test_outbox_resilience.py` | new | Broker-down, recovery, duplicate-publish tolerance |
| `services/ingest-api/tests/test_queue.py` | new | Ordering at every tie, the needs-review group, acknowledge races |

---

## 8. Decisions and alternatives

| Decision | Chosen | Rejected, and why |
| --- | --- | --- |
| Broker-down durability | Transactional outbox | Publish-only: a dead broker means either a 5xx (report lost to the reporter) or a silently dropped message. |
| Outbox trigger | Inline fast path + 1s sweep | Sweep only: adds up to 1s to every report on the happy path, eating the 5s end-to-end budget. |
| Duplicate publishes | Accepted; consumers idempotent | Exactly-once via distributed locking between fast path and sweep: more moving parts to protect a property the consumers can provide cheaply. |
| Giving up on a row | Never (`FAILED` removed) | A terminal failed state for an unpublished safety report is a report lost with extra steps. |
| Untriaged reports | Shown in `needs_review` after 5s, by query | A sweeper writing a `STALE` state — a second process that can itself be down. |
| Corroboration in the queue | `COUNT(*)` at read time | Reading a stored counter the verifier maintains: it can drift from the rows it claims to count. |
| Pagination | `limit` only | `offset`/`total`: not in the agreed contract, and a queue of open safety reports is read from the top. Add via domain-model first if a real need appears. |
| Key storage | Nullable `UNIQUE` column on `reports`, kept with the row | A separate `idempotency_keys` table with a TTL and a body hash: more moving parts, and a key that expires while the phone retries forever (reporter-app §8 "Retry: forever") is exactly the duplicate this closes. |
| Same key, different body | `422` (the IETF httpapi `Idempotency-Key` draft's code for this) | `409`: equally a `4xx` to the client, but `409` is the draft's code for a request still in flight, which this design cannot produce. |
| Key scope | Global | Per reporter: there is no reporter identity to scope by (SPEC non-goals). |

Deviations from the locked stack: none.

---

## 9. How this is verified

1. **Ack budget (US1).** 100 sequential valid submits with triage stopped; p95 of POST → 202 ≤ 200ms.
2. **Broker down (US1).** Stop RabbitMQ; submit; assert `202`, a `RECEIVED` report and a `PENDING`
   outbox row. Start RabbitMQ; within 5s assert the message is on the triage queue and the row is
   `PUBLISHED`.
3. **No reconnect on the request path.** With the broker down, 20 submits each complete in ≤ 200ms.
4. **Duplicate publish tolerated.** Force the fast path and the sweep to publish the same row; assert
   two messages and no error — idempotency is proved on the consumer side (`triage.md` §9).
5. **Validation.** Empty, whitespace-only and 2001-character descriptions, and an unknown field, each
   return `422` with no report and no outbox row. A description with leading spaces is stored with
   them.
6. **Queue ordering (US5).** Seed all four tiers with corroboration counts 1/3/5 and staggered times;
   assert tier → count → age at every tie, including US5's three-report scenario.
7. **Grouping.** An incident whose open reports are `URGENT` and `ADVISORY` ranks as `URGENT`, its
   reports come back contiguous with the `URGENT` one first, and `limit=1` returns the whole
   incident, not one report of it.
8. **Incident acknowledge.** Acknowledges every open report in one call; a second call → `409`; a
   report acknowledged on its own beforehand is left alone and not in `report_ids`.
9. **Needs review holds untriaged reports.** A `RECEIVED` report 6s old appears in `needs_review`
   with `failure_reason = "not yet triaged"`; one 2s old does not appear in either group.
10. **Acknowledge.** From `RECEIVED`, `TRIAGED`, `NEEDS_REVIEW` → `200`; from `ACKNOWLEDGED` or
   `RESOLVED` → `409`; unknown id → `404`; two concurrent calls → exactly one `200`.
11. **Idempotency (T048).** Same key twice → same `report_id` and `received_at`, one report row, one
    outbox row, one publish. Two concurrent requests with one key → one row, both get the same `202`.
    No key → two reports. Same key with a different description, or different coords, landmark or
    `category_hint` → `422` and nothing written. A non-UUID header → `422` and nothing written. A
    replay with the broker down answers within 200ms (§4.2). A key whose first transaction rolled
    back can be used again.

---

## 10. Open questions

- [ ] **Resolve action** — `ACKNOWLEDGED → RESOLVED` has no endpoint. Decided with the console
      (domain-model §10).
- [ ] **Outbox alert destination** — "a `PENDING` row older than 60s raises an alert" needs
      somewhere to send it. Belongs with `infra` (T012).

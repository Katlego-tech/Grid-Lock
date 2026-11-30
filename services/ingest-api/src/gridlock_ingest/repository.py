"""The SQL: a report and its outbox row together, and the outbox's state changes."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from typing import Any, LiteralString

from psycopg import AsyncConnection
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool

from gridlock_contracts.messages import ReportReceived
from gridlock_contracts.models import QueueItem

OUTBOX_ERROR_LIMIT = 1000


@dataclass(frozen=True)
class PendingEvent:
    id: uuid.UUID
    event_type: str
    payload: dict[str, Any]


def _error_text(error: BaseException) -> str:
    return f"{type(error).__name__}: {error}"[:OUTBOX_ERROR_LIMIT]


async def _statement_timeout(conn: AsyncConnection[Any], milliseconds: int) -> None:
    await conn.execute("SELECT set_config('statement_timeout', %s, true)", (str(milliseconds),))


async def insert_report_with_outbox(
    pool: AsyncConnectionPool,
    *,
    outbox_id: uuid.UUID,
    event: ReportReceived,
    body: bytes,
    statement_timeout_ms: int,
    pool_timeout: float,
) -> None:
    """INSERT the report (RECEIVED) and its outbox row (PENDING) in one transaction.

    Commits both or neither (ingest.md invariant 3). The id and the time come from the caller,
    so the row, the outbox payload and the response all carry the same ones (invariant 2)."""
    coords = event.reported_coords
    async with pool.connection(timeout=pool_timeout) as conn, conn.transaction():
        await _statement_timeout(conn, statement_timeout_ms)
        await conn.execute(
            """
            INSERT INTO reports (id, description, reported_coords, reported_landmark,
                                 category_hint, state, received_at)
            VALUES (%(id)s, %(description)s,
                    ST_SetSRID(ST_MakePoint(%(lon)s::float8, %(lat)s::float8), 4326)::geography,
                    %(landmark)s, %(hint)s, 'RECEIVED', %(received_at)s)
            """,
            {
                "id": event.report_id,
                "description": event.description,
                "lon": coords.lon if coords else None,
                "lat": coords.lat if coords else None,
                "landmark": event.reported_landmark,
                "hint": event.category_hint,
                "received_at": event.received_at,
            },
        )
        await conn.execute(
            "INSERT INTO outbox_events (id, event_type, payload) VALUES (%s, %s, %s)",
            (outbox_id, event.routing_key, Jsonb(json.loads(body))),
        )


async def mark_published(conn: AsyncConnection[Any], outbox_id: uuid.UUID) -> bool:
    """PENDING -> PUBLISHED. False if the row was already published by the other path."""
    cursor = await conn.execute(
        "UPDATE outbox_events SET status = 'PUBLISHED', published_at = now()"
        " WHERE id = %s AND status = 'PENDING'",
        (outbox_id,),
    )
    return cursor.rowcount == 1


async def record_failure(
    conn: AsyncConnection[Any], outbox_ids: list[uuid.UUID], error: BaseException
) -> None:
    """A publish failed: count the attempt and keep why. The row stays PENDING."""
    await conn.execute(
        "UPDATE outbox_events SET attempt_count = attempt_count + 1, last_error = %s"
        " WHERE id = ANY(%s) AND status = 'PENDING'",
        (_error_text(error), outbox_ids),
    )


async def claim_pending(
    conn: AsyncConnection[Any], *, batch_size: int, min_age: float
) -> list[PendingEvent]:
    """Lock up to `batch_size` PENDING rows older than `min_age` seconds, oldest first.

    SKIP LOCKED: a second sweeper (another replica) takes different rows instead of waiting."""
    cursor = await conn.execute(
        """
        SELECT id, event_type, payload FROM outbox_events
         WHERE status = 'PENDING' AND created_at < now() - make_interval(secs => %s)
         ORDER BY created_at
         LIMIT %s
           FOR UPDATE SKIP LOCKED
        """,
        (min_age, batch_size),
    )
    return [PendingEvent(*row) for row in await cursor.fetchall()]


# ingest.md section 6.3, as written; only the parameter style (:limit -> %(limit)s) differs.
_ACTIVE_QUEUE_SQL = """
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
 WHERE group_rank <= %(limit)s
 ORDER BY group_rank, tier_rank, received_at
"""

_NEEDS_REVIEW_QUEUE_SQL = """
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
 LIMIT %(limit)s
"""


async def _queue(
    pool: AsyncConnectionPool, query: LiteralString, limit: int, pool_timeout: float
) -> list[QueueItem]:
    async with (
        pool.connection(timeout=pool_timeout) as conn,
        conn.cursor(row_factory=dict_row) as cursor,
    ):
        await cursor.execute(query, {"limit": limit})
        return [QueueItem.model_validate(row) for row in await cursor.fetchall()]


async def active_queue(
    pool: AsyncConnectionPool, limit: int, pool_timeout: float
) -> list[QueueItem]:
    """Triaged reports, grouped by incident and ranked; `limit` counts groups."""
    return await _queue(pool, _ACTIVE_QUEUE_SQL, limit, pool_timeout)


async def needs_review_queue(
    pool: AsyncConnectionPool, limit: int, pool_timeout: float
) -> list[QueueItem]:
    """Failed triage, plus anything untriaged past the 5s budget; oldest first, not grouped."""
    return await _queue(pool, _NEEDS_REVIEW_QUEUE_SQL, limit, pool_timeout)

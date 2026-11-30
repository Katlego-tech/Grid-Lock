"""The SQL: a report and its outbox row together, and the outbox's state changes."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from typing import Any, LiteralString

from psycopg import AsyncConnection
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool

from gridlock_contracts.messages import ReportReceived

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


_REPORT_DETAIL_SQL: LiteralString = """
SELECT r.id AS report_id,
       r.incident_id,
       tr.tier::text AS tier,
       tr.reason,
       CASE WHEN r.incident_id IS NULL THEN 1
            ELSE (SELECT count(*) FROM reports o WHERE o.incident_id = r.incident_id)
       END AS corroboration_count,
       tr.grid_cell::text AS grid_cell,
       COALESCE(tr.location_confidence::text, 'UNKNOWN') AS location_confidence,
       r.state::text AS state,
       r.received_at,
       r.description,
       tr.failure_reason,
       CASE WHEN r.reported_coords IS NULL THEN NULL
            ELSE jsonb_build_object('lat', ST_Y(r.reported_coords::geometry),
                                    'lon', ST_X(r.reported_coords::geometry))
       END AS reported_coords,
       r.reported_landmark,
       r.category_hint,
       tr.evidence,
       CASE WHEN tr.resolved_coords IS NULL THEN NULL
            ELSE jsonb_build_object('lat', ST_Y(tr.resolved_coords::geometry),
                                    'lon', ST_X(tr.resolved_coords::geometry))
       END AS resolved_coords,
       tr.model_id,
       tr.prompt_version
  FROM reports r
  LEFT JOIN triage_results tr ON tr.report_id = r.id
 WHERE r.id = %s
"""


async def get_report_detail(
    pool: AsyncConnectionPool,
    report_id: uuid.UUID,
    *,
    statement_timeout_ms: int,
    pool_timeout: float,
) -> dict[str, Any] | None:
    """One report with its triage result if it has one, as the ReportDetail fields; None if unknown.

    "Untriaged" is the absence of a triage_results row, not state = RECEIVED."""
    async with pool.connection(timeout=pool_timeout) as conn, conn.transaction():
        await _statement_timeout(conn, statement_timeout_ms)
        cursor = await conn.execute(_REPORT_DETAIL_SQL, (report_id,))
        row = await cursor.fetchone()
        if row is None:
            return None
        names = [column.name for column in cursor.description or ()]
        return dict(zip(names, row, strict=True))

"""The SQL: a report and its outbox row together, and the outbox's state changes."""

from __future__ import annotations

import json
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Any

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


@dataclass(frozen=True)
class Created:
    """This request was the first: the report and its outbox row are committed."""


@dataclass(frozen=True)
class Replay:
    """The key already had a report. Nothing was written. `same_body` is the database's answer."""

    report_id: uuid.UUID
    received_at: datetime
    same_body: bool


InsertOutcome = Created | Replay

# The one point expression: the INSERT stores it, and the replay compares against it.
_POINT = "ST_SetSRID(ST_MakePoint(%(lon)s::float8, %(lat)s::float8), 4326)::geography"

_INSERT_REPORT = f"""
INSERT INTO reports (id, description, reported_coords, reported_landmark,
                     category_hint, state, received_at, idempotency_key)
VALUES (%(id)s, %(description)s, {_POINT},
        %(landmark)s, %(hint)s, 'RECEIVED', %(received_at)s, %(key)s)
ON CONFLICT (idempotency_key) DO NOTHING
RETURNING id, received_at
"""

# Stored (normalised) values against what this request would have stored, NULL-safe.
_SELECT_REPLAY = f"""
SELECT id, received_at,
       description IS NOT DISTINCT FROM %(description)s::text
       AND reported_landmark IS NOT DISTINCT FROM %(landmark)s::text
       AND category_hint IS NOT DISTINCT FROM %(hint)s::text
       AND ST_AsEWKB(reported_coords::geometry) IS NOT DISTINCT FROM ST_AsEWKB({_POINT}::geometry)
  FROM reports WHERE idempotency_key = %(key)s
"""


async def insert_report_with_outbox(
    pool: AsyncConnectionPool,
    *,
    outbox_id: uuid.UUID,
    event: ReportReceived,
    body: bytes,
    statement_timeout_ms: int,
    pool_timeout: float,
    idempotency_key: uuid.UUID | None = None,
) -> InsertOutcome:
    """INSERT the report (RECEIVED) and its outbox row (PENDING) in one transaction.

    Commits both or neither (ingest.md invariant 3). The id and the time come from the caller,
    so the row, the outbox payload and the response all carry the same ones (invariant 2).

    With a key (section 4.3) a key that already has a report writes nothing and returns Replay:
    the INSERT does nothing and the lookup is a new statement, so under READ COMMITTED it sees a
    concurrent first request's row once that commits."""
    coords = event.reported_coords
    params = {
        "id": event.report_id,
        "description": event.description,
        "lon": coords.lon if coords else None,
        "lat": coords.lat if coords else None,
        "landmark": event.reported_landmark,
        "hint": event.category_hint,
        "received_at": event.received_at,
        "key": idempotency_key,
    }
    async with pool.connection(timeout=pool_timeout) as conn, conn.transaction():
        await _statement_timeout(conn, statement_timeout_ms)
        cursor = await conn.execute(_INSERT_REPORT, params)  # type: ignore[arg-type]
        if await cursor.fetchone() is None:
            cursor = await conn.execute(_SELECT_REPLAY, params)  # type: ignore[arg-type]
            row = await cursor.fetchone()
            if row is None:  # unreachable: the key conflicted, and rows are never deleted
                raise RuntimeError("idempotency key conflicted but no report holds it")
            return Replay(*row)
        await conn.execute(
            "INSERT INTO outbox_events (id, event_type, payload) VALUES (%s, %s, %s)",
            (outbox_id, event.routing_key, Jsonb(json.loads(body))),
        )
    return Created()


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

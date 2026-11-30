"""Getting committed outbox rows onto the broker: the fast path and the sweep.

Both can publish the same row, and that is accepted: delivery is at-least-once and every
consumer is idempotent on report_id (ingest.md section 4.1). An outbox row is never given up
on (invariant 4): a failed attempt is counted and kept, and the sweep tries again.
"""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from typing import Any

from psycopg import AsyncConnection
from psycopg_pool import AsyncConnectionPool

from gridlock_contracts.messages import decode, encode
from gridlock_ingest import repository
from gridlock_ingest.config import Settings
from gridlock_ingest.publisher import Publisher, PublisherUnavailable, PublishFailed

log = logging.getLogger(__name__)


async def _timed(conn: AsyncConnection[Any], milliseconds: int) -> None:
    await conn.execute("SELECT set_config('statement_timeout', %s, true)", (str(milliseconds),))


async def publish_now(
    pool: AsyncConnectionPool,
    publisher: Publisher,
    settings: Settings,
    *,
    outbox_id: uuid.UUID,
    routing_key: str,
    body: bytes,
) -> None:
    """The fast path, after the report is committed. Never raises: the ack is not traded for
    the publish, so whatever goes wrong here is recorded on the row (or logged) and the sweep
    finishes the job."""
    try:
        await publisher.publish(routing_key, body, message_id=str(outbox_id))
    except Exception as exc:
        log.warning("fast-path publish of %s failed: %s", outbox_id, exc)
        await _record(pool, settings, outbox_id, exc)
        return
    try:
        async with (
            pool.connection(timeout=settings.pool_timeout) as conn,
            conn.transaction(),
        ):
            await _timed(conn, settings.statement_timeout_ms)
            await repository.mark_published(conn, outbox_id)
    except Exception:
        # Published but not marked: the sweep will publish it once more. A duplicate, not a loss.
        log.exception("could not mark outbox row %s PUBLISHED", outbox_id)


async def _record(
    pool: AsyncConnectionPool, settings: Settings, outbox_id: uuid.UUID, error: BaseException
) -> None:
    try:
        async with (
            pool.connection(timeout=settings.pool_timeout) as conn,
            conn.transaction(),
        ):
            await _timed(conn, settings.statement_timeout_ms)
            await repository.record_failure(conn, [outbox_id], error)
    except Exception:
        log.exception("could not record the failed publish of outbox row %s", outbox_id)


async def sweep_once(
    pool: AsyncConnectionPool, publisher: Publisher, *, batch_size: int, min_age: float
) -> int:
    """Claim, publish and mark up to `batch_size` old PENDING rows in one transaction.

    Publishes in order and stops at the first failure, recording the attempt on every row it
    did not get to. Returns how many rows it published."""
    published = 0
    async with pool.connection() as conn, conn.transaction():
        rows = await repository.claim_pending(conn, batch_size=batch_size, min_age=min_age)
        for index, row in enumerate(rows):
            try:
                # Re-encoded through the contract, so the body is exactly what the fast path sends.
                event = decode(row.event_type, json.dumps(row.payload).encode())
                routing_key, body = encode(event)
            except Exception as exc:
                # A row that cannot become a message fails alone: it must not hold up the rows
                # behind it, and it is never dropped (it stays PENDING for a person to see).
                log.error("outbox row %s cannot be encoded: %s", row.id, exc)
                await repository.record_failure(conn, [row.id], exc)
                continue
            try:
                await publisher.publish(routing_key, body, message_id=str(row.id))
            except (PublisherUnavailable, PublishFailed) as exc:
                log.warning("sweep could not publish %s: %s", row.id, exc)
                await repository.record_failure(conn, [r.id for r in rows[index:]], exc)
                break
            await repository.mark_published(conn, row.id)
            published += 1
    return published


async def run_sweep(pool: AsyncConnectionPool, publisher: Publisher, settings: Settings) -> None:
    """The sweep loop: once per interval, for as long as the service runs."""
    while True:
        try:
            count = await sweep_once(
                pool,
                publisher,
                batch_size=settings.sweep_batch_size,
                min_age=settings.sweep_min_age,
            )
            if count:
                log.info("sweep published %d outbox row(s)", count)
        except asyncio.CancelledError:
            raise
        except Exception:
            log.exception("outbox sweep failed; trying again next interval")
        await asyncio.sleep(settings.sweep_interval)

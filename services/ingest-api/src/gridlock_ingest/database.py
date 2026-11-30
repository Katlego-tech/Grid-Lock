"""The connection pool."""

from __future__ import annotations

from psycopg import AsyncConnection
from psycopg.rows import TupleRow
from psycopg_pool import AsyncConnectionPool

from gridlock_ingest.config import Settings


async def open_pool(settings: Settings) -> AsyncConnectionPool:
    pool: AsyncConnectionPool[AsyncConnection[TupleRow]] = AsyncConnectionPool(
        settings.database_url,
        min_size=1,
        max_size=settings.pool_max_size,
        kwargs={"connect_timeout": int(settings.connect_timeout)},
        timeout=30,  # the sweep may wait; the request path asks for settings.pool_timeout
        open=False,
    )
    await pool.open(wait=True, timeout=30)
    return pool

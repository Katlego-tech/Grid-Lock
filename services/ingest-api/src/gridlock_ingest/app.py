"""The FastAPI app: opens the pool, starts the publisher and the outbox sweep, stops them."""

from __future__ import annotations

import asyncio
import contextlib
import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager
from dataclasses import dataclass

from fastapi import FastAPI
from psycopg_pool import AsyncConnectionPool
from starlette.types import Receive, Scope, Send

from gridlock_ingest import outbox
from gridlock_ingest.config import Settings
from gridlock_ingest.database import open_pool
from gridlock_ingest.publisher import Publisher
from gridlock_ingest.routes import incidents, reports

log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Services:
    settings: Settings
    pool: AsyncConnectionPool
    publisher: Publisher


def create_app(settings: Settings) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncGenerator[None]:
        pool = await open_pool(settings)
        publisher = Publisher(settings)
        publisher.start()
        sweep = asyncio.create_task(
            outbox.run_sweep(pool, publisher, settings), name="outbox-sweep"
        )
        app.state.services = Services(settings, pool, publisher)
        try:
            yield
        finally:
            sweep.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await sweep
            await publisher.stop()
            await pool.close()

    app = FastAPI(title="GridLock ingest-api", lifespan=lifespan)
    app.include_router(reports.router)
    app.include_router(incidents.router)

    @app.get("/healthz", include_in_schema=False)
    async def healthz() -> dict[str, str]:
        return {"status": "ok"}

    return app


def _app_from_env() -> FastAPI:
    logging.basicConfig(level=logging.INFO)
    return create_app(Settings.from_env())


class _LazyApp:
    """`uvicorn gridlock_ingest.app:app` reads the environment when the first request or
    lifespan event arrives, not at import, so importing this module needs no settings."""

    def __init__(self) -> None:
        self._app: FastAPI | None = None

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if self._app is None:
            self._app = _app_from_env()
        await self._app(scope, receive, send)


app = _LazyApp()

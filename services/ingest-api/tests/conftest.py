"""Fixtures: a real PostgreSQL (PostGIS) migrated by migrate.sh, and a real RabbitMQ broker.

Nothing is mocked: the guarantee under test is that a report survives a dead broker, and only
a real broker that really stops and restarts can show it. Docker must be running; if it is not,
these fixtures error -- they do not skip.

The Postgres image is built from infra/postgres/Dockerfile and migrated with
infra/postgres/migrate.sh, exactly as docker compose does. The broker is rabbitmq:4.1-management
with infra/rabbitmq/definitions.json loaded through the management API. Its ports are fixed for
the whole session, so the publisher's URL is still valid after the broker is stopped and started.
"""

from __future__ import annotations

import asyncio
import base64
import json
import socket
import time
import urllib.request
import uuid
from collections.abc import AsyncGenerator, AsyncIterator, Callable, Iterator
from contextlib import AbstractAsyncContextManager, asynccontextmanager
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, LiteralString, cast

import aio_pika
import httpx
import psycopg
import pytest
import pytest_asyncio
from fastapi import FastAPI
from psycopg import sql
from testcontainers.core.container import DockerContainer
from testcontainers.core.image import DockerImage
from testcontainers.core.wait_strategies import LogMessageWaitStrategy

from gridlock_ingest.app import create_app
from gridlock_ingest.config import Settings

REPO = Path(__file__).resolve().parents[3]
POSTGRES_DIR = REPO / "infra" / "postgres"
INIT_SQL = POSTGRES_DIR / "init.sql"
MIGRATIONS = POSTGRES_DIR / "migrations"
MIGRATE_SH = POSTGRES_DIR / "migrate.sh"
DEFINITIONS = REPO / "infra" / "rabbitmq" / "definitions.json"

POSTGRES_TEST_TAG = "gridlock/postgres:ingest-test"
RABBITMQ_IMAGE = "rabbitmq:4.1-management"
QUEUE = "triage.report_received"
BROKER_USER, BROKER_PASSWORD = "gridlock", "gridlock-test"
DB_PASSWORD = "gridlock-test"


def _free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


# --------------------------------------------------------------- Postgres ---


@dataclass(frozen=True)
class PostgresServer:
    container: DockerContainer
    host: str
    port: int

    @property
    def admin_dsn(self) -> str:
        return f"postgresql://postgres:{DB_PASSWORD}@{self.host}:{self.port}/postgres"

    def dsn(self, dbname: str) -> str:
        return f"postgresql://postgres:{DB_PASSWORD}@{self.host}:{self.port}/{dbname}"


def _wait_for_postgres(dsn: str, timeout_s: float = 60.0) -> None:
    deadline = time.monotonic() + timeout_s
    while True:
        try:
            with psycopg.connect(dsn, connect_timeout=3):
                return
        except psycopg.OperationalError:
            if time.monotonic() > deadline:
                raise
            time.sleep(0.5)


@pytest.fixture(scope="session")
def postgres_server() -> Iterator[PostgresServer]:
    with DockerImage(path=POSTGRES_DIR, tag=POSTGRES_TEST_TAG, clean_up=False) as image:
        container = (
            DockerContainer(str(image))
            .with_env("POSTGRES_PASSWORD", DB_PASSWORD)
            .with_exposed_ports(5432)
            .with_volume_mapping(str(MIGRATIONS), "/migrations", "ro")
            .with_volume_mapping(str(MIGRATE_SH), "/migrate.sh", "ro")
            .waiting_for(LogMessageWaitStrategy("database system is ready to accept connections"))
        )
        with container:
            server = PostgresServer(
                container,
                container.get_container_host_ip(),
                int(container.get_exposed_port(5432)),
            )
            _wait_for_postgres(server.admin_dsn)
            yield server


@pytest.fixture
def database_url(postgres_server: PostgresServer) -> Iterator[str]:
    """A new database, set up as compose sets one up (init.sql, then migrate.sh), per test.

    The reports and outbox tables refuse DELETE and TRUNCATE by design, so tests do not clean
    up rows: each gets an empty database and drops it afterwards."""
    dbname = f"ingest_test_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(postgres_server.admin_dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(dbname)))
    dsn = postgres_server.dsn(dbname)
    try:
        with psycopg.connect(dsn, autocommit=True) as conn:
            conn.execute(cast(LiteralString, INIT_SQL.read_text(encoding="utf-8")))
        code, raw = postgres_server.container.exec(
            ["env", "PGUSER=postgres", f"PGDATABASE={dbname}", "sh", "/migrate.sh"]
        )
        output = raw.decode(errors="replace") if isinstance(raw, bytes) else ""
        assert code == 0, f"migrate.sh failed ({code}):\n{output}"
        yield dsn
    finally:
        with psycopg.connect(postgres_server.admin_dsn, autocommit=True) as admin:
            admin.execute(
                sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(dbname))
            )


# --------------------------------------------------------------- RabbitMQ ---


class Broker:
    """A RabbitMQ container that can be stopped and started again on the same ports."""

    def __init__(self, container: DockerContainer, host: str, amqp_port: int, api_port: int):
        self._container = container
        self.amqp_url = f"amqp://{BROKER_USER}:{BROKER_PASSWORD}@{host}:{amqp_port}/%2F"
        self._api_url = f"http://{host}:{api_port}"

    def _api(self, method: str, path: str, body: bytes | None = None) -> None:
        req = urllib.request.Request(f"{self._api_url}{path}", data=body, method=method)
        token = base64.b64encode(f"{BROKER_USER}:{BROKER_PASSWORD}".encode()).decode()
        req.add_header("Authorization", f"Basic {token}")
        req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=10) as resp:
            resp.read()

    def load_definitions(self) -> None:
        self._api("POST", "/api/definitions", DEFINITIONS.read_bytes())

    @property
    def running(self) -> bool:
        wrapped = self._container.get_wrapped_container()
        assert wrapped is not None
        wrapped.reload()
        return wrapped.status == "running"

    async def stop(self) -> None:
        wrapped = self._container.get_wrapped_container()
        assert wrapped is not None
        await asyncio.to_thread(wrapped.stop, timeout=10)

    async def start(self) -> None:
        """Start the same container again and wait until it accepts AMQP."""
        wrapped = self._container.get_wrapped_container()
        assert wrapped is not None
        await asyncio.to_thread(wrapped.start)
        await self.wait_ready()

    async def wait_ready(self, timeout_s: float = 90.0) -> None:
        deadline = time.monotonic() + timeout_s
        while True:
            try:
                connection = await aio_pika.connect(self.amqp_url, timeout=3)
                try:
                    channel = await connection.channel()
                    await channel.get_queue(QUEUE, ensure=True)
                finally:
                    await connection.close()
                return
            except Exception:
                if time.monotonic() > deadline:
                    raise
                await asyncio.sleep(0.5)

    async def purge(self) -> None:
        connection = await aio_pika.connect(self.amqp_url, timeout=10)
        try:
            channel = await connection.channel()
            queue = await channel.get_queue(QUEUE, ensure=True)
            await queue.purge()
        finally:
            await connection.close()

    async def messages(
        self, count: int, timeout_s: float
    ) -> list[aio_pika.abc.AbstractIncomingMessage]:
        """Take messages off the triage queue until `count` have arrived or the time is up."""
        deadline = time.monotonic() + timeout_s
        taken: list[aio_pika.abc.AbstractIncomingMessage] = []
        connection = await aio_pika.connect(self.amqp_url, timeout=10)
        try:
            channel = await connection.channel()
            queue = await channel.get_queue(QUEUE, ensure=True)
            while len(taken) < count and time.monotonic() < deadline:
                got = await queue.get(no_ack=True, fail=False)
                if got is None:
                    await asyncio.sleep(0.05)
                else:
                    taken.append(got)
        finally:
            await connection.close()
        return taken


@pytest.fixture(scope="session")
def _broker_container() -> Iterator[Broker]:
    amqp_port, api_port = _free_port(), _free_port()
    container = (
        DockerContainer(RABBITMQ_IMAGE)
        .with_env("RABBITMQ_DEFAULT_USER", BROKER_USER)
        .with_env("RABBITMQ_DEFAULT_PASS", BROKER_PASSWORD)
        .with_bind_ports(5672, amqp_port)
        .with_bind_ports(15672, api_port)
    )
    with container:
        broker = Broker(container, container.get_container_host_ip(), amqp_port, api_port)
        deadline = time.monotonic() + 120
        while True:  # the management API answers once the broker has booted
            try:
                broker.load_definitions()
                break
            except Exception:
                if time.monotonic() > deadline:
                    raise
                time.sleep(1)
        yield broker


@pytest_asyncio.fixture
async def broker(_broker_container: Broker) -> AsyncIterator[Broker]:
    """The broker, running, with an empty triage queue; running again after the test."""
    if not _broker_container.running:
        await _broker_container.start()
    await _broker_container.wait_ready()
    await _broker_container.purge()
    try:
        yield _broker_container
    finally:
        if not _broker_container.running:
            await _broker_container.start()


# -------------------------------------------------------------------- app ---

# Short sweep timings so a test does not sit through the production defaults; the broker-down
# test overrides them back to the defaults it is specified with (ingest.md section 9.2).
FAST: dict[str, Any] = {"sweep_interval": 0.2, "sweep_min_age": 0.5}

RunningApp = Callable[..., AbstractAsyncContextManager[httpx.AsyncClient]]


@pytest.fixture
def running_app(database_url: str, broker: Broker) -> RunningApp:
    """A factory: `async with running_app(**settings) as client` runs the app, lifespan and all."""

    @asynccontextmanager
    async def run(
        wait_for_publisher: bool = True, **overrides: Any
    ) -> AsyncGenerator[httpx.AsyncClient]:
        base = Settings(
            database_url=database_url,
            amqp_url=broker.amqp_url,
            publish_timeout=1.0,
            statement_timeout_ms=2000,
            reconnect_initial=0.2,
            reconnect_max=1.0,
            **FAST,
        )
        app: FastAPI = create_app(replace(base, **overrides))
        async with app.router.lifespan_context(app):
            if wait_for_publisher:
                await app.state.services.publisher.wait_connected(30)
            transport = httpx.ASGITransport(app=app)
            async with httpx.AsyncClient(transport=transport, base_url="http://ingest") as client:
                yield client

    return run


@pytest_asyncio.fixture
async def client(running_app: RunningApp) -> AsyncIterator[httpx.AsyncClient]:
    async with running_app() as c:
        yield c


# ------------------------------------------------------------------ rows ---


@dataclass(frozen=True)
class Db:
    dsn: str

    def one(self, query: str, *params: object) -> tuple[Any, ...] | None:
        with psycopg.connect(self.dsn) as conn:
            return conn.execute(cast(LiteralString, query), params).fetchone()

    def all(self, query: str, *params: object) -> list[tuple[Any, ...]]:
        with psycopg.connect(self.dsn) as conn:
            return conn.execute(cast(LiteralString, query), params).fetchall()

    def execute(self, query: str, *params: object) -> None:
        with psycopg.connect(self.dsn) as conn:
            conn.execute(cast(LiteralString, query), params)


@pytest.fixture
def db(database_url: str) -> Db:
    return Db(database_url)


def json_loads(body: bytes) -> dict[str, Any]:
    return cast(dict[str, Any], json.loads(body))

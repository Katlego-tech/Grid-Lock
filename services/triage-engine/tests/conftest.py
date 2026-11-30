"""Fixtures: a real RabbitMQ broker with the GridLock topology, and a real migrated PostgreSQL.

Nothing is mocked: dead-lettering after the delivery limit happens inside the broker, so
only a broker can prove it. Docker must be running; if it is not, the fixture errors (it
never skips -- a check that did not run is a failed check).

The Postgres image is built from infra/postgres/Dockerfile and migrated with
infra/postgres/migrate.sh, as docker compose does.
"""

from __future__ import annotations

import base64
import contextlib
import json
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, LiteralString, cast

import psycopg
import pytest
from psycopg import sql
from testcontainers.core.container import DockerContainer
from testcontainers.core.image import DockerImage
from testcontainers.core.wait_strategies import HttpWaitStrategy, LogMessageWaitStrategy

REPO = Path(__file__).resolve().parents[3]
POSTGRES_DIR = REPO / "infra" / "postgres"
INIT_SQL = POSTGRES_DIR / "init.sql"
MIGRATIONS = POSTGRES_DIR / "migrations"
MIGRATE_SH = POSTGRES_DIR / "migrate.sh"
DEFINITIONS = REPO / "infra" / "rabbitmq" / "definitions.json"
POSTGRES_TEST_TAG = "gridlock/postgres:triage-test"
DB_PASSWORD = "gridlock-test"
RABBITMQ_IMAGE = "rabbitmq:4.1-management"  # kept in step with docker-compose.yml

QUEUE = "triage.report_received"
DLQ = "gridlock.dlq"
TRIAGED_QUEUE = "verifier.report_triaged"


@dataclass(frozen=True)
class Broker:
    amqp_url: str
    api_url: str
    user: str
    password: str

    def api(self, method: str, path: str, body: bytes | None = None) -> object:
        """Call the management HTTP API and return the decoded JSON (or None)."""
        req = urllib.request.Request(f"{self.api_url}{path}", data=body, method=method)
        token = base64.b64encode(f"{self.user}:{self.password}".encode()).decode()
        req.add_header("Authorization", f"Basic {token}")
        req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read()
        return json.loads(raw) if raw else None

    def queue_counts(self, queue: str) -> tuple[int, int]:
        """(messages_ready, messages_unacknowledged) as the broker reports them."""
        name = urllib.parse.quote(queue, safe="")
        info = cast("dict[str, int]", self.api("GET", f"/api/queues/%2F/{name}"))
        return info.get("messages_ready", 0), info.get("messages_unacknowledged", 0)


@pytest.fixture(scope="session")
def broker() -> Iterator[Broker]:
    """A broker with definitions.json loaded exactly as docker-compose loads it."""
    user, password = "gridlock", "gridlock-test"
    container = (
        DockerContainer(RABBITMQ_IMAGE)
        .with_env("RABBITMQ_DEFAULT_USER", user)
        .with_env("RABBITMQ_DEFAULT_PASS", password)
        .with_exposed_ports(5672, 15672)
        .waiting_for(
            HttpWaitStrategy(15672, "/api/overview")
            .with_basic_credentials(user, password)
            .for_status_code(200)
            .with_startup_timeout(120)
        )
    )
    with container:
        host = container.get_container_host_ip()
        b = Broker(
            f"amqp://{user}:{password}@{host}:{container.get_exposed_port(5672)}/%2F",
            f"http://{host}:{container.get_exposed_port(15672)}",
            user,
            password,
        )
        b.api("POST", "/api/definitions", DEFINITIONS.read_bytes())
        yield b


@pytest.fixture
def clean_broker(broker: Broker) -> Broker:
    """The broker with both queues empty, so no test sees another's messages."""
    for queue in (QUEUE, DLQ, TRIAGED_QUEUE):
        name = urllib.parse.quote(queue, safe="")
        with contextlib.suppress(urllib.error.HTTPError):
            broker.api("DELETE", f"/api/queues/%2F/{name}/contents")
    deadline = time.monotonic() + 10
    while any(broker.queue_counts(q) != (0, 0) for q in (QUEUE, DLQ, TRIAGED_QUEUE)):
        assert time.monotonic() < deadline, "queues did not empty"
        time.sleep(0.2)
    return broker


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
    """A new database per test, set up as compose sets one up (init.sql, then migrate.sh).

    reports and triage_results refuse DELETE and TRUNCATE by design, so tests do not clean
    up rows: each gets an empty database and drops it afterwards."""
    dbname = f"triage_test_{uuid.uuid4().hex[:12]}"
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

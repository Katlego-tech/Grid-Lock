"""POST /api/reports against a real Postgres and a real RabbitMQ (ingest.md sections 3, 4.1, 6)."""

from __future__ import annotations

import time
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from uuid import UUID

import psycopg
import pytest
from psycopg import sql

from conftest import AppClient, Broker, Db, PostgresServer, RunningApp
from gridlock_contracts.messages import ReportReceived, decode
from gridlock_contracts.models import Coordinates


async def test_a_report_is_stored_acknowledged_and_published(
    client: AppClient, db: Db, broker: Broker
) -> None:
    description = "  Burst water main flooding the road outside the clinic  "
    response = await client.post(
        "/api/reports",
        json={
            "description": description,
            "coords": {"lat": -26.2361, "lon": 27.9068},
            "landmark": "Soweto clinic",
            "category_hint": "water",
        },
    )

    assert response.status_code == 202
    body = response.json()
    assert set(body) == {"report_id", "received_at"}
    report_id = UUID(body["report_id"])
    received_at = datetime.fromisoformat(body["received_at"])
    assert received_at.tzinfo is not None
    assert abs((datetime.now(UTC) - received_at).total_seconds()) < 30

    reports = db.all(
        "SELECT id, description, ST_Y(reported_coords::geometry), ST_X(reported_coords::geometry),"
        " reported_landmark, category_hint, state::text, received_at, source_channel FROM reports"
    )
    assert reports == [
        (
            report_id,
            description,  # verbatim: the leading and trailing spaces are evidence
            -26.2361,
            27.9068,
            "Soweto clinic",
            "water",
            "RECEIVED",
            received_at,
            "web",
        )
    ]

    outbox = db.all(
        "SELECT id, event_type, status::text, attempt_count, published_at IS NOT NULL"
        " FROM outbox_events"
    )
    assert len(outbox) == 1
    assert outbox[0][1:] == ("report.received", "PUBLISHED", 0, True)

    (message,) = await broker.messages(1, timeout_s=5)
    assert message.routing_key == "report.received"
    assert message.content_type == "application/json"
    assert message.message_id == str(outbox[0][0])
    assert message.delivery_mode == 2
    assert decode("report.received", message.body) == ReportReceived(
        report_id=report_id,
        description=description,
        reported_coords=Coordinates(lat=-26.2361, lon=27.9068),
        reported_landmark="Soweto clinic",
        category_hint="water",
        received_at=received_at,
    )


async def test_the_outbox_payload_is_the_published_message(client: AppClient, db: Db) -> None:
    response = await client.post("/api/reports", json={"description": "Pothole on Main Road"})
    assert response.status_code == 202

    row = db.one("SELECT payload FROM outbox_events")
    assert row is not None
    payload = ReportReceived.model_validate(row[0])
    assert str(payload.report_id) == response.json()["report_id"]
    assert payload.received_at == datetime.fromisoformat(response.json()["received_at"])


async def test_optional_fields_may_be_absent_or_explicitly_null(
    client: AppClient, db: Db, broker: Broker
) -> None:
    """The mobile app sends coords and landmark as explicit null and never sends category_hint."""
    response = await client.post(
        "/api/reports", json={"description": "Streetlight out", "coords": None, "landmark": None}
    )
    assert response.status_code == 202

    row = db.one(
        "SELECT reported_coords IS NULL, reported_landmark IS NULL, category_hint IS NULL"
        " FROM reports"
    )
    assert row == (True, True, True)

    (message,) = await broker.messages(1, timeout_s=5)
    received = decode("report.received", message.body)
    assert isinstance(received, ReportReceived)
    assert received.reported_coords is None
    assert received.reported_landmark is None
    assert received.category_hint is None


async def test_each_report_gets_its_own_id_and_outbox_row(client: AppClient, db: Db) -> None:
    first = await client.post("/api/reports", json={"description": "Fallen tree"})
    second = await client.post("/api/reports", json={"description": "Fallen tree"})

    assert first.json()["report_id"] != second.json()["report_id"]
    rows = db.all("SELECT count(*), count(DISTINCT id) FROM outbox_events")
    assert rows == [(2, 2)]


@pytest.fixture
def bare_database_url(postgres_server: PostgresServer) -> Iterator[str]:
    """A database with no tables at all: any insert into it fails."""
    dbname = f"bare_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(postgres_server.admin_dsn, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(dbname)))
    try:
        yield postgres_server.dsn(dbname)
    finally:
        with psycopg.connect(postgres_server.admin_dsn, autocommit=True) as admin:
            admin.execute(
                sql.SQL("DROP DATABASE IF EXISTS {} WITH (FORCE)").format(sql.Identifier(dbname))
            )


async def test_when_the_insert_fails_nothing_is_acknowledged_or_published(
    running_app: RunningApp, bare_database_url: str, db: Db, broker: Broker
) -> None:
    async with running_app(database_url=bare_database_url) as client:
        response = await client.post("/api/reports", json={"description": "Water in the street"})

        assert response.status_code >= 500
        assert "report_id" not in response.text
    assert db.all("SELECT id FROM reports") == []
    assert db.all("SELECT id FROM outbox_events") == []
    assert await broker.messages(1, timeout_s=1.0) == []


async def test_a_pool_that_cannot_give_a_connection_fails_fast_not_after_30_seconds(
    running_app: RunningApp, db: Db
) -> None:
    async with running_app(pool_max_size=1, pool_timeout=0.1) as client:
        async with client.services.pool.connection():  # hold the pool's only connection
            started = time.monotonic()
            response = await client.post("/api/reports", json={"description": "Gas smell"})
            elapsed = time.monotonic() - started

        assert response.status_code >= 500
        assert elapsed < 2.0, f"the request waited {elapsed:.1f}s for a connection"
    assert db.all("SELECT id FROM reports") == []


async def test_healthz_answers_from_the_database_and_not_the_broker(
    running_app: RunningApp, broker: Broker
) -> None:
    async with running_app() as client:
        assert (await client.get("/healthz")).status_code == 200

        await broker.stop()
        try:
            assert (await client.get("/healthz")).status_code == 200, (
                "accepting reports with the broker down is the design; health must agree"
            )
        finally:
            await broker.start()


async def test_healthz_is_503_when_the_database_cannot_be_reached(running_app: RunningApp) -> None:
    async with (
        running_app(pool_max_size=1, pool_timeout=0.1) as client,
        client.services.pool.connection(),
    ):
        response = await client.get("/healthz")
    assert response.status_code == 503

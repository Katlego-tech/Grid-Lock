"""POST /api/reports against a real Postgres and a real RabbitMQ (ingest.md sections 3, 4.1, 6)."""

from __future__ import annotations

from datetime import UTC, datetime
from uuid import UUID

import httpx

from conftest import Broker, Db
from gridlock_contracts.messages import ReportReceived, decode
from gridlock_contracts.models import Coordinates


async def test_a_report_is_stored_acknowledged_and_published(
    client: httpx.AsyncClient, db: Db, broker: Broker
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


async def test_the_outbox_payload_is_the_published_message(
    client: httpx.AsyncClient, db: Db
) -> None:
    response = await client.post("/api/reports", json={"description": "Pothole on Main Road"})
    assert response.status_code == 202

    row = db.one("SELECT payload FROM outbox_events")
    assert row is not None
    payload = ReportReceived.model_validate(row[0])
    assert str(payload.report_id) == response.json()["report_id"]
    assert payload.received_at == datetime.fromisoformat(response.json()["received_at"])


async def test_optional_fields_may_be_absent_or_explicitly_null(
    client: httpx.AsyncClient, db: Db, broker: Broker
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


async def test_each_report_gets_its_own_id_and_outbox_row(
    client: httpx.AsyncClient, db: Db
) -> None:
    first = await client.post("/api/reports", json={"description": "Fallen tree"})
    second = await client.post("/api/reports", json={"description": "Fallen tree"})

    assert first.json()["report_id"] != second.json()["report_id"]
    rows = db.all("SELECT count(*), count(DISTINCT id) FROM outbox_events")
    assert rows == [(2, 2)]

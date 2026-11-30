"""Bad submissions get 422 and leave nothing behind (ingest.md section 3 invariants 1 and 2,
section 6.2, section 9.5).

The rules live in the shared ReportCreateRequest (gridlock_contracts); these tests prove the
route applies them before anything is stored or published, against a real Postgres and a real
RabbitMQ.
"""

from __future__ import annotations

import asyncio
from typing import Any
from uuid import UUID

import pytest

from conftest import AppClient, Broker, Db
from gridlock_contracts.messages import ReportReceived, decode

JSON = {"content-type": "application/json"}

# name -> the request's keyword arguments: a JSON body, or raw bytes.
BAD: dict[str, dict[str, Any]] = {
    "empty description": {"json": {"description": ""}},
    "whitespace-only description": {"json": {"description": " \t\n  "}},
    "2001-character description": {"json": {"description": "x" * 2001}},
    "unknown field": {"json": {"description": "Pothole", "severity": "high"}},
    "latitude 91": {"json": {"description": "Pothole", "coords": {"lat": 91, "lon": 28}}},
    "longitude 181": {"json": {"description": "Pothole", "coords": {"lat": -26, "lon": 181}}},
    "201-character landmark": {"json": {"description": "Pothole", "landmark": "l" * 201}},
    "101-character category_hint": {"json": {"description": "Pothole", "category_hint": "c" * 101}},
    "not JSON": {"content": b"description=Pothole", "headers": JSON},
    "missing description": {"json": {"landmark": "Soweto clinic"}},
    "null description": {"json": {"description": None}},
}


@pytest.mark.parametrize("case", list(BAD))
async def test_a_bad_submission_is_422_and_nothing_is_stored(
    client: AppClient, db: Db, case: str
) -> None:
    response = await client.post("/api/reports", **BAD[case])

    assert response.status_code == 422
    assert "report_id" not in response.text
    assert db.all("SELECT id FROM reports") == []
    assert db.all("SELECT id FROM outbox_events") == []


async def test_no_bad_submission_ever_reaches_the_queue(
    client: AppClient, db: Db, broker: Broker
) -> None:
    for kwargs in BAD.values():
        assert (await client.post("/api/reports", **kwargs)).status_code == 422

    # Long enough for several sweeps (every 0.2s here, rows older than 0.5s): had anything
    # been committed as PENDING, it would be on the queue by now. Read it over AMQP.
    await asyncio.sleep(2.0)
    assert await broker.messages(1, timeout_s=1.0) == []
    assert db.all("SELECT id FROM reports") == []
    assert db.all("SELECT id FROM outbox_events") == []


async def test_a_good_report_after_bad_ones_is_the_only_one_stored_and_published(
    client: AppClient, db: Db, broker: Broker
) -> None:
    for kwargs in BAD.values():
        await client.post("/api/reports", **kwargs)
    good = await client.post("/api/reports", json={"description": "Burst pipe"})

    assert good.status_code == 202
    assert db.all("SELECT id FROM reports") == [(UUID(good.json()["report_id"]),)]
    (message,) = await broker.messages(1, timeout_s=5)
    received = decode("report.received", message.body)
    assert isinstance(received, ReportReceived)
    assert str(received.report_id) == good.json()["report_id"]
    assert await broker.messages(1, timeout_s=1.0) == []


async def test_a_description_with_leading_spaces_is_stored_with_them(
    client: AppClient, db: Db, broker: Broker
) -> None:
    description = "   leading, trailing and  inner  spaces   "
    response = await client.post("/api/reports", json={"description": description})

    assert response.status_code == 202
    assert db.one("SELECT description FROM reports") == (description,)
    (message,) = await broker.messages(1, timeout_s=5)
    received = decode("report.received", message.body)
    assert isinstance(received, ReportReceived)
    assert received.description == description


async def test_a_2000_character_description_is_accepted(client: AppClient, db: Db) -> None:
    description = "x" * 2000
    response = await client.post("/api/reports", json={"description": description})

    assert response.status_code == 202
    assert db.one("SELECT description FROM reports") == (description,)


async def test_the_limits_themselves_are_accepted(client: AppClient, db: Db) -> None:
    response = await client.post(
        "/api/reports",
        json={
            "description": "Pothole",
            "coords": {"lat": 90, "lon": -180},
            "landmark": "l" * 200,
            "category_hint": "c" * 100,
        },
    )

    assert response.status_code == 202
    assert db.one("SELECT length(reported_landmark), length(category_hint) FROM reports") == (
        200,
        100,
    )


async def test_explicit_nulls_for_the_optional_fields_are_accepted(
    client: AppClient, db: Db
) -> None:
    response = await client.post(
        "/api/reports",
        json={"description": "Pothole", "coords": None, "landmark": None, "category_hint": None},
    )

    assert response.status_code == 202
    assert db.one(
        "SELECT reported_coords IS NULL, reported_landmark IS NULL, category_hint IS NULL"
        " FROM reports"
    ) == (True, True, True)

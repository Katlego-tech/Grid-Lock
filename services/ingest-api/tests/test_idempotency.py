"""Idempotency-Key on POST /api/reports (ingest.md section 4.3, invariant 5, section 9 item 11)."""

from __future__ import annotations

import asyncio
import time
import uuid
from datetime import UTC, datetime

import psycopg
import pytest

from conftest import AppClient, Broker, Db, RunningApp
from gridlock_contracts.messages import ReportReceived, encode
from gridlock_contracts.models import Coordinates
from gridlock_ingest import repository

FIRST_UUID = "6f1c2a52-8d4b-4c0e-9a57-3b1d2e7f4a10"
BODY: dict[str, object] = {
    "description": "Burst water main outside the clinic",
    "coords": {"lat": -26.2361, "lon": 27.9068},
    "landmark": "Soweto clinic",
    "category_hint": "water",
}


def _headers(key: str | None = FIRST_UUID) -> dict[str, str]:
    return {} if key is None else {"Idempotency-Key": key}


async def _nothing_written(db: Db, broker: Broker, reports: int = 0) -> None:
    """Only `reports` rows exist, and nothing more is on the queue (earlier messages were taken)."""
    assert db.one("SELECT count(*) FROM reports") == (reports,)
    assert db.one("SELECT count(*) FROM outbox_events") == (reports,)
    assert await broker.messages(1, timeout_s=1.0) == []


async def test_the_same_key_twice_returns_the_first_report(
    client: AppClient, db: Db, broker: Broker
) -> None:
    first = await client.post("/api/reports", json=BODY, headers=_headers())
    second = await client.post("/api/reports", json=BODY, headers=_headers())

    assert first.status_code == 202
    assert second.status_code == 202
    assert second.json() == first.json()  # report_id and the ORIGINAL received_at
    assert db.one("SELECT count(*), count(idempotency_key) FROM reports") == (1, 1)
    assert db.one("SELECT count(*) FROM outbox_events") == (1,)
    messages = await broker.messages(2, timeout_s=2.0)
    assert len(messages) == 1


async def test_no_key_still_makes_two_reports(client: AppClient, db: Db) -> None:
    a = await client.post("/api/reports", json=BODY)
    b = await client.post("/api/reports", json=BODY)

    assert a.json()["report_id"] != b.json()["report_id"]
    assert db.one("SELECT count(*), count(idempotency_key) FROM reports") == (2, 0)


@pytest.mark.parametrize(
    "changed",
    [
        {"description": "Burst water main outside the clinic "},
        {"coords": {"lat": -26.2362, "lon": 27.9068}},
        {"coords": None},
        {"landmark": "Soweto hospital"},
        {"landmark": None},
        {"category_hint": "power"},
        {"category_hint": None},
    ],
    ids=[
        "description",
        "coords",
        "coords-vs-null",
        "landmark",
        "landmark-null",
        "hint",
        "hint-null",
    ],
)
async def test_the_same_key_with_a_different_body_is_422_and_writes_nothing(
    client: AppClient, db: Db, broker: Broker, changed: dict[str, object]
) -> None:
    first = await client.post("/api/reports", json=BODY, headers=_headers())
    assert first.status_code == 202
    assert len(await broker.messages(1, timeout_s=5.0)) == 1

    second = await client.post("/api/reports", json={**BODY, **changed}, headers=_headers())

    assert second.status_code == 422
    assert "report_id" not in second.text
    await _nothing_written(db, broker, reports=1)
    assert db.one("SELECT description FROM reports") == (BODY["description"],)


async def test_a_null_to_value_difference_is_422_too(client: AppClient, db: Db) -> None:
    sparse = {"description": "Gas smell"}
    assert (await client.post("/api/reports", json=sparse, headers=_headers())).status_code == 202
    again = await client.post("/api/reports", json={**sparse, "landmark": "x"}, headers=_headers())
    assert again.status_code == 422
    assert db.one("SELECT count(*) FROM reports") == (1,)


async def test_the_same_coordinates_spelled_differently_are_the_same_body(
    client: AppClient, db: Db
) -> None:
    raw_a = b'{"description": "Fallen tree", "coords": {"lat": -26.2, "lon": 27.90}}'
    raw_b = b'{"description": "Fallen tree", "coords": {"lat": -26.20, "lon": 2.790E1}}'
    ctype = {"Content-Type": "application/json"}
    first = await client.post("/api/reports", content=raw_a, headers={**ctype, **_headers()})
    second = await client.post("/api/reports", content=raw_b, headers={**ctype, **_headers()})

    assert first.status_code == 202
    assert second.status_code == 202
    assert second.json() == first.json()
    assert db.one("SELECT count(*) FROM reports") == (1,)


@pytest.mark.parametrize(
    "bad", ["not-a-uuid", "", "12345", FIRST_UUID + "0", "{" + FIRST_UUID + "}"]
)
async def test_a_non_uuid_key_is_422_and_writes_nothing(
    client: AppClient, db: Db, broker: Broker, bad: str
) -> None:
    response = await client.post("/api/reports", json=BODY, headers=_headers(bad))

    assert response.status_code == 422
    await _nothing_written(db, broker)


async def test_an_uppercase_key_is_the_same_key_as_its_lowercase_form(
    client: AppClient, db: Db
) -> None:
    first = await client.post("/api/reports", json=BODY, headers=_headers(FIRST_UUID))
    second = await client.post("/api/reports", json=BODY, headers=_headers(FIRST_UUID.upper()))

    assert second.status_code == 202
    assert second.json() == first.json()
    assert db.one("SELECT count(*) FROM reports") == (1,)


async def test_two_concurrent_requests_with_one_key_make_one_report(
    client: AppClient, db: Db, broker: Broker
) -> None:
    responses = await asyncio.gather(
        *(client.post("/api/reports", json=BODY, headers=_headers()) for _ in range(2))
    )

    assert [r.status_code for r in responses] == [202, 202]
    assert responses[0].json() == responses[1].json()
    assert db.one("SELECT count(*) FROM reports") == (1,)
    assert db.one("SELECT count(*) FROM outbox_events") == (1,)
    assert len(await broker.messages(2, timeout_s=2.0)) == 1


def _event() -> tuple[ReportReceived, bytes]:
    event = ReportReceived(
        report_id=uuid.uuid4(),
        description=str(BODY["description"]),
        reported_coords=Coordinates(lat=-26.2361, lon=27.9068),
        reported_landmark="Soweto clinic",
        category_hint="water",
        received_at=datetime.now(UTC),
    )
    return event, encode(event)[1]


async def _insert(client: AppClient, key: uuid.UUID) -> repository.InsertOutcome:
    event, body = _event()
    return await repository.insert_report_with_outbox(
        client.services.pool,
        outbox_id=uuid.uuid4(),
        event=event,
        body=body,
        statement_timeout_ms=5000,
        pool_timeout=5.0,
        idempotency_key=key,
    )


async def test_a_waiter_blocks_on_the_unique_index_until_the_first_commits(
    client: AppClient, database_url: str, db: Db
) -> None:
    key = uuid.UUID(FIRST_UUID)
    first_id = uuid.uuid4()
    first_at = datetime.now(UTC)
    async with await psycopg.AsyncConnection.connect(database_url) as holder:
        await holder.execute(
            "INSERT INTO reports (id, description, state, received_at, idempotency_key)"
            " VALUES (%s, %s, 'RECEIVED', %s, %s)",
            (first_id, BODY["description"], first_at, key),
        )
        # the holder's transaction is open and uncommitted; the second request must wait
        waiter = asyncio.create_task(_insert(client, key))
        await asyncio.sleep(0.7)
        assert not waiter.done(), "the second request did not block on the unique index"
        await holder.commit()
    outcome = await asyncio.wait_for(waiter, 5)

    assert isinstance(outcome, repository.Replay)
    assert outcome.report_id == first_id
    assert outcome.received_at == first_at
    assert db.one("SELECT count(*) FROM reports") == (1,)
    assert db.one("SELECT count(*) FROM outbox_events") == (0,)


async def test_a_key_whose_first_transaction_rolled_back_can_be_used_again(
    client: AppClient, database_url: str, db: Db
) -> None:
    key = uuid.UUID(FIRST_UUID)
    async with await psycopg.AsyncConnection.connect(database_url) as holder:
        await holder.execute(
            "INSERT INTO reports (id, description, state, received_at, idempotency_key)"
            " VALUES (%s, 'lost', 'RECEIVED', now(), %s)",
            (uuid.uuid4(), key),
        )
        waiter = asyncio.create_task(_insert(client, key))
        await asyncio.sleep(0.5)
        assert not waiter.done()
        await holder.rollback()
    outcome = await asyncio.wait_for(waiter, 5)

    assert isinstance(outcome, repository.Created)  # the waiter became the first
    assert db.one("SELECT count(*) FROM reports") == (1,)
    again = await client.post("/api/reports", json=BODY, headers=_headers())
    assert again.status_code == 202
    assert db.one("SELECT count(*) FROM reports") == (1,)


async def test_a_rolled_back_request_leaves_its_key_free(
    client: AppClient, database_url: str, db: Db
) -> None:
    with psycopg.connect(database_url) as conn:
        conn.execute(
            "INSERT INTO reports (id, description, state, received_at, idempotency_key)"
            " VALUES (%s, 'lost', 'RECEIVED', now(), %s)",
            (uuid.uuid4(), FIRST_UUID),
        )
        conn.rollback()
    response = await client.post("/api/reports", json=BODY, headers=_headers())
    assert response.status_code == 202
    assert db.one("SELECT count(*) FROM reports") == (1,)


async def test_a_replay_with_the_broker_down_answers_202_within_200ms(
    running_app: RunningApp, db: Db, broker: Broker
) -> None:
    async with running_app() as client:
        first = await client.post("/api/reports", json=BODY, headers=_headers())
        assert first.status_code == 202
        await broker.stop()
        try:
            await client.post("/api/reports", json=BODY, headers=_headers())  # warm the pool
            started = time.perf_counter()
            replay = await client.post("/api/reports", json=BODY, headers=_headers())
            elapsed = time.perf_counter() - started
        finally:
            await broker.start()

    print(f"replay with the broker down: {elapsed * 1000:.1f} ms")
    assert replay.status_code == 202
    assert replay.json() == first.json()
    assert elapsed < 0.2, f"replay took {elapsed * 1000:.0f} ms"
    assert db.one("SELECT count(*) FROM outbox_events") == (1,)

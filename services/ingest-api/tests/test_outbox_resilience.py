"""The outbox: a report survives a dead broker (ingest.md sections 4.1 and 9.2 to 9.4)."""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import Callable
from datetime import UTC, datetime

from conftest import Broker, Db, RunningApp
from gridlock_contracts.messages import ReportReceived, decode, encode
from gridlock_ingest.config import Settings
from gridlock_ingest.database import open_pool
from gridlock_ingest.outbox import sweep_once
from gridlock_ingest.publisher import Publisher


def _insert_raw_pending(db: Db, payload: str, *, age_s: float) -> uuid.UUID:
    """A PENDING outbox row with this exact payload text, `age_s` old."""
    outbox_id = uuid.uuid4()
    db.execute(
        "INSERT INTO outbox_events (id, event_type, payload, created_at)"
        " VALUES (%s, 'report.received', %s::jsonb, now() - make_interval(secs => %s))",
        outbox_id,
        payload,
        age_s,
    )
    return outbox_id


def _insert_pending(db: Db, *, age_s: float = 10.0) -> tuple[uuid.UUID, ReportReceived]:
    """A report and its PENDING outbox row, as the transaction leaves them, `age_s` old."""
    received_at = datetime.now(UTC)
    event = ReportReceived(
        report_id=uuid.uuid4(),
        description="Crashed truck blocking the N1",
        reported_landmark=None,
        category_hint=None,
        received_at=received_at,
    )
    _, body = encode(event)
    outbox_id = uuid.uuid4()
    db.execute(
        "INSERT INTO reports (id, description, received_at) VALUES (%s, %s, %s)",
        event.report_id,
        event.description,
        received_at,
    )
    db.execute(
        "INSERT INTO outbox_events (id, event_type, payload, created_at)"
        " VALUES (%s, 'report.received', %s::jsonb, now() - make_interval(secs => %s))",
        outbox_id,
        body.decode(),
        age_s,
    )
    return outbox_id, event


async def test_a_report_submitted_while_the_broker_is_down_still_reaches_the_queue(
    running_app: RunningApp, db: Db, broker: Broker
) -> None:
    # Production sweep timings (1s interval, rows older than 2s): the 5s budget is for them.
    async with running_app(sweep_interval=1.0, sweep_min_age=2.0) as client:
        await broker.stop()

        response = await client.post(
            "/api/reports", json={"description": "Gas leak near the school"}
        )

        assert response.status_code == 202
        report_id = uuid.UUID(response.json()["report_id"])
        assert db.one("SELECT state::text FROM reports WHERE id = %s", report_id) == ("RECEIVED",)
        row = db.one("SELECT status::text, attempt_count, last_error FROM outbox_events")
        assert row is not None
        assert row[0] == "PENDING"
        assert row[1] >= 1
        assert row[2]

        await broker.start()
        started = time.monotonic()
        (message,) = await broker.messages(1, timeout_s=5)
        assert time.monotonic() - started <= 5
        received = decode("report.received", message.body)
        assert isinstance(received, ReportReceived)
        assert received.report_id == report_id

        published = None
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            published = db.one("SELECT status::text, published_at IS NOT NULL FROM outbox_events")
            if published == ("PUBLISHED", True):
                break
            await asyncio.sleep(0.05)
        assert published == ("PUBLISHED", True)


async def test_the_sweep_publishes_a_row_left_pending_by_a_crash(
    running_app: RunningApp, db: Db, broker: Broker
) -> None:
    """The process died between COMMIT and publish: the row is committed, nothing was sent."""
    outbox_id, event = _insert_pending(db)

    async with running_app():
        (message,) = await broker.messages(1, timeout_s=5)
        assert decode("report.received", message.body) == event
        assert message.message_id == str(outbox_id)
        await _wait_published(db, outbox_id)


async def test_a_young_row_is_left_to_the_fast_path(
    running_app: RunningApp, db: Db, broker: Broker
) -> None:
    outbox_id, _ = _insert_pending(db, age_s=0.0)

    async with running_app(sweep_min_age=30.0):
        assert await broker.messages(1, timeout_s=1.5) == []
        row = db.one("SELECT status::text FROM outbox_events WHERE id = %s", outbox_id)
        assert row == ("PENDING",)


async def test_publishing_the_same_row_twice_is_tolerated(
    database_url: str, broker: Broker, db: Db
) -> None:
    """The fast path publishes, then loses its race to mark the row; the sweep publishes it
    again. Two messages, no error, the row ends PUBLISHED (ingest.md section 9.4)."""
    outbox_id, event = _insert_pending(db)
    settings = Settings(
        database_url=database_url,
        amqp_url=broker.amqp_url,
        publish_timeout=2.0,
        reconnect_initial=0.2,
        reconnect_max=1.0,
    )
    publisher = Publisher(settings)
    publisher.start()
    pool = await open_pool(settings)
    try:
        await publisher.wait_connected(30)
        routing_key, body = encode(event)
        await publisher.publish(routing_key, body, message_id=str(outbox_id))  # fast path

        published = await sweep_once(pool, publisher, batch_size=100, min_age=0.0)  # the sweep
        assert published == 1

        again = await sweep_once(pool, publisher, batch_size=100, min_age=0.0)
        assert again == 0  # now PUBLISHED: it is not claimed a third time
    finally:
        await publisher.stop()
        await pool.close()

    messages = await broker.messages(2, timeout_s=5)
    assert [decode("report.received", m.body) for m in messages] == [event, event]
    assert db.one("SELECT status::text FROM outbox_events") == ("PUBLISHED",)


async def test_a_down_broker_does_not_hold_up_the_request(
    running_app: RunningApp, broker: Broker
) -> None:
    async with running_app() as client:
        await broker.stop()
        await _wait_until(lambda: not client.services.publisher.is_open)
        for _ in range(3):
            started = time.monotonic()
            response = await client.post("/api/reports", json={"description": "Power line down"})
            elapsed = time.monotonic() - started
            assert response.status_code == 202
            assert elapsed < 1.0, f"the ack took {elapsed:.2f}s with the broker down"
        await broker.start()


async def _wait_until(done: Callable[[], bool], timeout_s: float = 10.0) -> None:
    deadline = time.monotonic() + timeout_s
    while not done():
        assert time.monotonic() < deadline, "gave up waiting"
        await asyncio.sleep(0.05)


async def _wait_published(db: Db, outbox_id: uuid.UUID, timeout_s: float = 5.0) -> None:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        row = db.one("SELECT status::text FROM outbox_events WHERE id = %s", outbox_id)
        if row == ("PUBLISHED",):
            return
        await asyncio.sleep(0.05)
    raise AssertionError(f"outbox row {outbox_id} was not marked PUBLISHED within {timeout_s}s")


async def test_a_message_the_broker_cannot_route_is_not_marked_published(
    running_app: RunningApp, db: Db, broker: Broker
) -> None:
    """The broker accepts it and hands it straight back (basic.return) because no queue is
    bound for the key. That is not a delivery: the row stays PENDING until the binding is back."""
    await broker.unbind_triage_queue()
    async with running_app() as client:
        response = await client.post("/api/reports", json={"description": "Sinkhole on 5th Ave"})

        assert response.status_code == 202
        row = db.one("SELECT status::text, attempt_count, last_error FROM outbox_events")
        assert row is not None
        assert row[0] == "PENDING"
        assert row[1] >= 1
        assert row[2]
        assert db.one("SELECT state::text FROM reports") == ("RECEIVED",)

        await broker.bind_triage_queue()
        (message,) = await broker.messages(1, timeout_s=5)
        received = decode("report.received", message.body)
        assert isinstance(received, ReportReceived)
        assert str(received.report_id) == response.json()["report_id"]
        await _wait_published(db, uuid.UUID(str(db.all("SELECT id FROM outbox_events")[0][0])))


async def test_a_row_that_cannot_be_encoded_does_not_block_the_rows_behind_it(
    running_app: RunningApp, db: Db, broker: Broker
) -> None:
    poison_id = _insert_raw_pending(db, '{"report_id": "not-a-uuid"}', age_s=30.0)
    good_id, event = _insert_pending(db, age_s=10.0)

    async with running_app():
        (message,) = await broker.messages(1, timeout_s=5)
        assert decode("report.received", message.body) == event
        await _wait_published(db, good_id)

        row = db.one(
            "SELECT status::text, attempt_count, last_error FROM outbox_events WHERE id = %s",
            poison_id,
        )
        assert row is not None
        assert row[0] == "PENDING"
        assert row[1] >= 1
        assert row[2]

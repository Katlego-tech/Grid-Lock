"""T033: delivery is at-least-once, so a report can arrive twice and never be triaged twice.

Real Postgres and RabbitMQ. A fake chain counts model calls; a tap bound to the outgoing
routing key sees every publish.
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

import aio_pika
import pytest
from amqp_helpers import (
    amqp_ready,
    assert_empty,
    fetch_dead_letters,
    publish,
    wait_for_ready,
    wait_until,
)
from conftest import DLQ, QUEUE, TRIAGED_QUEUE, Broker, Db
from test_consumer import (
    Behaviour,
    RateLimitError,
    StubChain,
    answer,
    result_rows,
    seed,
    state_of,
    take,
    triaging,
    wait_for_state,
)

from gridlock_contracts.messages import EXCHANGE, ReportReceived, ReportTriaged, decode
from gridlock_contracts.models import Coordinates
from gridlock_triage.chain import TriageChainInput, TriageChainOutput
from gridlock_triage.consumer import Handler
from gridlock_triage.repository import Repository


@asynccontextmanager
async def tap(broker: Broker, routing_key: str) -> AsyncGenerator[list[bytes]]:
    """Every body published to exchange `gridlock` under `routing_key`, from now on."""
    seen: list[bytes] = []
    connection = await aio_pika.connect_robust(broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        queue = await channel.declare_queue(exclusive=True, auto_delete=True)
        await queue.bind(EXCHANGE, routing_key)

        async def collect(message: aio_pika.abc.AbstractIncomingMessage) -> None:
            async with message.process():
                seen.append(message.body)

        await queue.consume(collect)
        yield seen


async def fails(_: TriageChainInput) -> TriageChainOutput:
    raise RateLimitError("provider said no")


# ---------------------------------------------------------- idempotency ---


@pytest.mark.parametrize(
    ("behaviour", "routing_key", "state"),
    [(answer, "report.triaged", "TRIAGED"), (fails, "report.needs_review", "NEEDS_REVIEW")],
)
async def test_the_same_message_twice_is_one_row_one_model_call_two_identical_publishes(
    clean_broker: Broker,
    database_url: str,
    db: Db,
    behaviour: Behaviour,
    routing_key: str,
    state: str,
) -> None:
    report = seed(db)
    chain = StubChain(behaviour)
    async with (
        tap(clean_broker, routing_key) as published,
        triaging(clean_broker, database_url, chain),
    ):
        await publish(clean_broker, report)
        await wait_until(lambda: len(published) == 1, timeout=20)
        await publish(clean_broker, report)  # the outbox republishes what the fast path sent
        await wait_until(lambda: len(published) == 2, timeout=20)
    assert len(chain.inputs) == 1  # no second model call
    assert len(result_rows(db, report)) == 1  # no second row
    assert state_of(db, report) == state
    assert published[0] == published[1]  # every field of the outcome is the same
    await assert_empty(clean_broker, QUEUE)
    await assert_empty(clean_broker, DLQ)


async def test_a_redelivered_success_republishes_the_stored_fields(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    report = seed(db)
    async with triaging(clean_broker, database_url, StubChain()):
        await publish(clean_broker, report)
        await wait_for_state(db, report, "TRIAGED")
        await publish(clean_broker, report)
        await wait_until(lambda: result_rows(db, report) != [], timeout=20)
    first, second = await take(clean_broker, TRIAGED_QUEUE)
    assert first.body == second.body
    sent = decode("report.triaged", second.body)
    assert isinstance(sent, ReportTriaged)
    assert sent.report_id == report.report_id


async def test_a_redelivered_gps_report_republishes_the_same_cell_and_coordinates(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    coords = Coordinates(lat=-26.2041, lon=28.0473)
    report = seed(db, coords)
    chain = StubChain()
    async with (
        tap(clean_broker, "report.triaged") as published,
        triaging(clean_broker, database_url, chain),
    ):
        await publish(clean_broker, report)
        await wait_until(lambda: len(published) == 1, timeout=20)
        await publish(clean_broker, report)
        await wait_until(lambda: len(published) == 2, timeout=20)
    assert len(chain.inputs) == 1
    assert published[0] == published[1]
    first = decode("report.triaged", published[0])
    again = decode("report.triaged", published[1])
    assert isinstance(first, ReportTriaged)
    assert isinstance(again, ReportTriaged)
    assert first.grid_cell is not None
    assert first.resolved_coords is not None
    assert (again.grid_cell, again.resolved_coords) == (first.grid_cell, first.resolved_coords)
    assert first.resolved_coords == coords


async def test_a_report_acknowledged_first_keeps_its_state_and_still_gets_a_result(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    """triage.md section 3 invariant 6: the result is stored, the state stays ACKNOWLEDGED."""
    report = seed(db)
    db.execute(
        "UPDATE reports SET state = 'ACKNOWLEDGED' WHERE id = %s AND state = 'RECEIVED'",
        report.report_id,
    )
    chain = StubChain()
    async with triaging(clean_broker, database_url, chain):
        await publish(clean_broker, report)
        await wait_until(lambda: len(result_rows(db, report)) == 1, timeout=20)
    assert len(chain.inputs) == 1
    assert state_of(db, report) == "ACKNOWLEDGED"
    await assert_empty(clean_broker, QUEUE)  # acked
    await assert_empty(clean_broker, DLQ)
    (message,) = await take(clean_broker, TRIAGED_QUEUE)  # the stored outcome is published
    sent = decode("report.triaged", message.body)
    assert isinstance(sent, ReportTriaged)
    assert sent.report_id == report.report_id


async def test_commit_then_publish_failure_is_republished_on_redelivery_without_the_model(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    report = seed(db)
    chain = StubChain()
    connection = await aio_pika.connect_robust(clean_broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        verifier = await channel.get_queue(TRIAGED_QUEUE, ensure=False)
        await verifier.unbind(EXCHANGE, "report.triaged")  # the publish will be returned
        attempts: list[str] = []

        def wrap(handler: Handler) -> Handler:
            async def around(message: ReportReceived) -> None:
                attempts.append("delivery")
                try:
                    await handler(message)
                except Exception:
                    await verifier.bind(EXCHANGE, "report.triaged")  # fixed before the redelivery
                    raise

            return around

        try:
            async with triaging(clean_broker, database_url, chain, wrap=wrap):
                await publish(clean_broker, report)
                await wait_until(lambda: len(attempts) >= 2, timeout=20)
                await wait_for_ready(clean_broker, TRIAGED_QUEUE, 1)
                await asyncio.sleep(1.5)  # no third delivery
        finally:
            await verifier.bind(EXCHANGE, "report.triaged")
    assert len(attempts) == 2  # failed publish, then the redelivery that succeeded
    assert len(chain.inputs) == 1  # the model was asked once
    assert len(result_rows(db, report)) == 1
    assert state_of(db, report) == "TRIAGED"
    await assert_empty(clean_broker, QUEUE)
    await assert_empty(clean_broker, DLQ)
    (message,) = await take(clean_broker, TRIAGED_QUEUE)
    sent = decode("report.triaged", message.body)
    assert isinstance(sent, ReportTriaged)
    assert sent.report_id == report.report_id


# -------------------------------------------------------- failure routes ---


async def test_a_database_that_is_down_nacks_and_dead_letters_on_exactly_the_third_delivery(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    report = seed(db)
    chain = StubChain()
    dead_repository = await Repository.open(database_url)
    await dead_repository.close()  # every query now fails, as with the database gone
    deliveries: list[int] = []
    dlq_before_third: list[int] = []

    def wrap(handler: Handler) -> Handler:
        async def around(message: ReportReceived) -> None:
            deliveries.append(1)
            if len(deliveries) == 3:
                dlq_before_third.append(await amqp_ready(clean_broker, DLQ))
            await handler(message)

        return around

    async with triaging(clean_broker, database_url, chain, repository=dead_repository, wrap=wrap):
        await publish(clean_broker, report)
        await wait_for_ready(clean_broker, DLQ, 1)
        await asyncio.sleep(1.5)  # a 4th delivery would show here
    assert len(deliveries) == 3
    assert dlq_before_third == [0]  # not in the DLQ after 2 deliveries
    assert chain.inputs == []  # the lookup comes first: no model call without the database
    await assert_empty(clean_broker, QUEUE)
    (dead,) = await fetch_dead_letters(clean_broker)
    assert json.loads(dead.body)["report_id"] == str(report.report_id)
    x_death = dead.headers.get("x-death")
    assert isinstance(x_death, list)
    assert len(x_death) == 1
    entry = x_death[0]
    assert isinstance(entry, dict)
    assert (entry.get("queue"), entry.get("reason"), entry.get("count")) == (
        QUEUE,
        "delivery_limit",
        1,
    )
    assert db.all("SELECT 1 FROM triage_results") == []


@pytest.mark.parametrize("body", [b"not json at all", b'{"report_id": "nope"}', b"{}"])
async def test_a_malformed_payload_is_rejected_without_requeue_on_the_first_delivery(
    clean_broker: Broker, database_url: str, body: bytes
) -> None:
    chain = StubChain()
    deliveries: list[int] = []

    def wrap(handler: Handler) -> Handler:
        async def around(message: ReportReceived) -> None:
            deliveries.append(1)
            await handler(message)

        return around

    async with triaging(clean_broker, database_url, chain, wrap=wrap):
        connection = await aio_pika.connect_robust(clean_broker.amqp_url)
        async with connection:
            channel = await connection.channel()
            exchange = await channel.get_exchange(EXCHANGE, ensure=False)
            await exchange.publish(aio_pika.Message(body), routing_key="report.received")
        await wait_for_ready(clean_broker, DLQ, 1)
        await asyncio.sleep(1.0)
    assert deliveries == [] and chain.inputs == []
    await assert_empty(clean_broker, QUEUE)
    (dead,) = await fetch_dead_letters(clean_broker)
    assert dead.body == body
    x_death = dead.headers.get("x-death")
    assert isinstance(x_death, list)
    entry = x_death[0]
    assert isinstance(entry, dict)
    assert entry.get("reason") == "rejected"  # on the first delivery, not delivery_limit


async def test_an_unrelated_second_report_is_still_triaged(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    """Idempotency is per report_id: another report is not mistaken for a duplicate."""
    one, two = seed(db), seed(db)
    chain = StubChain()
    async with triaging(clean_broker, database_url, chain):
        await publish(clean_broker, one)
        await publish(clean_broker, two)
        await wait_for_state(db, one, "TRIAGED")
        await wait_for_state(db, two, "TRIAGED")
    assert len(chain.inputs) == 2

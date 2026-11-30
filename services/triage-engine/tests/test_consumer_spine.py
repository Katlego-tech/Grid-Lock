"""T021: `report.received` is consumed with manual ack, and dead-letters after 3 attempts.

A real broker with infra/rabbitmq/definitions.json loaded: the queue is quorum with
x-delivery-limit 2, dead-lettering to gridlock.dlq (domain-model.md sections 4 and 6).
"Submitting a report" here is publishing the ReportReceived ingest-api publishes, with the
same encode(), to exchange `gridlock`.
"""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Callable
from datetime import UTC, datetime

import aio_pika
from aio_pika.abc import AbstractIncomingMessage
from conftest import DLQ, QUEUE, Broker

from gridlock_contracts.messages import EXCHANGE, ReportReceived, encode
from gridlock_triage.consumer import Consumer, noop_handler


def make_report() -> ReportReceived:
    return ReportReceived(
        report_id=uuid.uuid4(),
        description="men breaking through my back gate, 14 Sisulu Street",
        reported_coords=None,
        reported_landmark="Sisulu Street",
        category_hint=None,
        received_at=datetime.now(UTC),
    )


async def publish(broker: Broker, report: ReportReceived) -> bytes:
    routing_key, body = encode(report)
    connection = await aio_pika.connect_robust(broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        exchange = await channel.get_exchange(EXCHANGE, ensure=False)
        await exchange.publish(
            aio_pika.Message(body, content_type="application/json", delivery_mode=2),
            routing_key=routing_key,
        )
    return body


async def wait_until(predicate: Callable[[], bool], timeout: float = 15.0) -> None:
    deadline = asyncio.get_running_loop().time() + timeout
    while not predicate():
        assert asyncio.get_running_loop().time() < deadline, "condition not reached in time"
        await asyncio.sleep(0.1)


async def amqp_ready(broker: Broker, queue: str) -> int:
    """Messages ready in `queue`, by passive declare over AMQP (always current, unlike the
    management API's counts). Unacked messages of a closed connection are back in ready."""
    connection = await aio_pika.connect_robust(broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        declared = await channel.declare_queue(queue, passive=True)
        return declared.declaration_result.message_count or 0


async def wait_for_ready(broker: Broker, queue: str, expected: int) -> None:
    loop = asyncio.get_running_loop()
    deadline = loop.time() + 15
    while await amqp_ready(broker, queue) != expected:
        assert loop.time() < deadline, f"{queue} never reached {expected} ready"
        await asyncio.sleep(0.1)


async def assert_empty(broker: Broker, queue: str) -> None:
    """Nothing in `queue`: declared count is 0 and a basic.get finds nothing."""
    assert await amqp_ready(broker, queue) == 0
    connection = await aio_pika.connect_robust(broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        declared = await channel.declare_queue(queue, passive=True)
        assert await declared.get(no_ack=True, fail=False) is None


async def fetch_dead_letters(broker: Broker) -> list[AbstractIncomingMessage]:
    connection = await aio_pika.connect_robust(broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        queue = await channel.get_queue(DLQ, ensure=False)
        found: list[AbstractIncomingMessage] = []
        while (message := await queue.get(no_ack=True, fail=False)) is not None:
            found.append(message)
        return found


class Recorder:
    """A handler that records every delivery and raises while `fail_first` says to."""

    def __init__(self, fail_first: int | None = None) -> None:
        self.fail_first = fail_first  # None: always raise
        self.calls: list[ReportReceived] = []

    async def __call__(self, message: ReportReceived) -> None:
        self.calls.append(message)
        if self.fail_first is None or len(self.calls) <= self.fail_first:
            raise RuntimeError("handler failed on purpose")


class Succeeding(Recorder):
    def __init__(self) -> None:
        super().__init__(fail_first=0)


async def test_published_report_is_consumed_and_acked(clean_broker: Broker) -> None:
    handler = Succeeding()
    report = make_report()
    async with Consumer(clean_broker.amqp_url, handler=handler):
        await publish(clean_broker, report)
        await wait_until(lambda: len(handler.calls) >= 1)
    # The consumer is stopped, so its connection is closed: anything it had not acked would
    # be back in the queue by now.
    assert handler.calls == [report]
    await assert_empty(clean_broker, QUEUE)
    await assert_empty(clean_broker, DLQ)


async def test_default_handler_is_the_declared_noop_stub(clean_broker: Broker) -> None:
    assert noop_handler.__doc__ is not None
    assert "Declared stub (T021): replaced by T030 (#36)" in noop_handler.__doc__
    assert await noop_handler(make_report()) is None

    async with Consumer(clean_broker.amqp_url) as consumer:
        assert consumer.handler is noop_handler
        await publish(clean_broker, make_report())
        await wait_until(lambda: clean_broker.queue_counts(QUEUE) == (0, 0), timeout=20)
        await asyncio.sleep(0.5)
    await assert_empty(clean_broker, QUEUE)
    await assert_empty(clean_broker, DLQ)


async def test_failing_handler_dead_letters_after_exactly_three_attempts(
    clean_broker: Broker,
) -> None:
    handler = Recorder()  # always raises
    report = make_report()
    async with Consumer(clean_broker.amqp_url, handler=handler):
        body = await publish(clean_broker, report)
        await wait_for_ready(clean_broker, DLQ, 1)
        await asyncio.sleep(2)  # long enough for a 4th delivery, if there were one
    assert len(handler.calls) == 3
    assert all(call == report for call in handler.calls)
    await assert_empty(clean_broker, QUEUE)

    dead = await fetch_dead_letters(clean_broker)
    assert len(dead) == 1
    assert dead[0].body == body
    assert json.loads(dead[0].body)["report_id"] == str(report.report_id)
    x_death = dead[0].headers.get("x-death")
    assert isinstance(x_death, list)
    assert len(x_death) == 1
    entry = x_death[0]
    assert isinstance(entry, dict)
    assert entry.get("queue") == QUEUE
    assert entry.get("reason") == "delivery_limit"
    assert entry.get("exchange") == EXCHANGE


async def test_success_on_the_third_attempt_is_acked_and_not_dead_lettered(
    clean_broker: Broker,
) -> None:
    handler = Recorder(fail_first=2)
    report = make_report()
    async with Consumer(clean_broker.amqp_url, handler=handler):
        await publish(clean_broker, report)
        await wait_until(lambda: len(handler.calls) >= 3)
        await asyncio.sleep(2)  # a 4th delivery would show here
    assert len(handler.calls) == 3
    await assert_empty(clean_broker, QUEUE)
    await assert_empty(clean_broker, DLQ)


async def test_stop_lets_an_in_flight_handler_finish_and_ack(clean_broker: Broker) -> None:
    started = asyncio.Event()
    finished = asyncio.Event()
    calls: list[ReportReceived] = []

    async def slow(message: ReportReceived) -> None:
        calls.append(message)
        started.set()
        await asyncio.sleep(0.5)
        finished.set()

    consumer = Consumer(clean_broker.amqp_url, handler=slow)
    await consumer.start()
    await publish(clean_broker, make_report())
    await asyncio.wait_for(started.wait(), 15)
    await consumer.stop()  # the handler is still sleeping
    assert finished.is_set()
    assert len(calls) == 1
    await assert_empty(clean_broker, QUEUE)  # acked, not returned for redelivery
    await assert_empty(clean_broker, DLQ)

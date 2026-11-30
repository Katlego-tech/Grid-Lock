"""T021: `report.received` is consumed with manual ack, and dead-letters after 3 attempts.

A real broker with infra/rabbitmq/definitions.json loaded: the queue is quorum with
x-delivery-limit 2, dead-lettering to gridlock.dlq (domain-model.md sections 4 and 6).
"Submitting a report" here is publishing the ReportReceived ingest-api publishes, with the
same encode(), to exchange `gridlock`.
"""

from __future__ import annotations

import asyncio
import json

from amqp_helpers import (
    assert_empty,
    fetch_dead_letters,
    make_report,
    publish,
    wait_for_ready,
    wait_until,
)
from conftest import DLQ, QUEUE, Broker

from gridlock_contracts.messages import EXCHANGE, ReportReceived
from gridlock_triage.consumer import Consumer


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

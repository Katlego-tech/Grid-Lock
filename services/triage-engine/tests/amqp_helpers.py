"""AMQP helpers shared by the consumer tests.

Queue state is read over AMQP (a passive declare is always current); the management API's
counts refresh only every few seconds, so they cannot prove "acked" or "nothing there".
"""

from __future__ import annotations

import asyncio
import uuid
from collections.abc import Callable
from datetime import UTC, datetime

import aio_pika
from aio_pika.abc import AbstractIncomingMessage
from conftest import DLQ, Broker

from gridlock_contracts.messages import EXCHANGE, ReportReceived, encode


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

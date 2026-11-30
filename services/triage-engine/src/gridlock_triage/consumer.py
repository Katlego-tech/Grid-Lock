"""Consume `report.received` from the broker with manual ack (triage.md section 4).

The queue and its delivery limit belong to infra/rabbitmq/definitions.json; the consumer
only looks the queue up. A failed delivery is nacked with requeue, and the quorum queue
dead-letters it to gridlock.dlq on the third failed delivery (domain-model.md section 4).
A requeued delivery counts toward that limit, including one handed back because the process
restarted mid-handler.

Handlers run concurrently, up to the prefetch count, and no ordering is assumed; making a
handler idempotent per report_id is the handler's job (T030/T033), not the consumer's.
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import sys
from collections.abc import Awaitable, Callable
from types import TracebackType
from typing import Self

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractQueue, AbstractRobustConnection

from gridlock_contracts.messages import ReportReceived, decode

logger = logging.getLogger(__name__)

QUEUE = "triage.report_received"
PREFETCH = 10
STOP_TIMEOUT = 5.0

Handler = Callable[[ReportReceived], Awaitable[None]]


async def noop_handler(message: ReportReceived) -> None:
    """Declared stub (T021): replaced by T030 (#36). Does nothing with the report."""
    return None


class Consumer:
    """Delivers each `report.received` message to a handler, acking only on success.

    stop() cancels the consumer, waits up to `stop_timeout` seconds for handlers already
    running to finish and ack, and only then closes the connection.
    """

    def __init__(
        self,
        amqp_url: str,
        handler: Handler = noop_handler,
        queue: str = QUEUE,
        prefetch: int = PREFETCH,
        stop_timeout: float = STOP_TIMEOUT,
    ) -> None:
        self.amqp_url = amqp_url
        self.handler = handler
        self.queue = queue
        self.prefetch = prefetch
        self.stop_timeout = stop_timeout
        self._connection: AbstractRobustConnection | None = None
        self._queue: AbstractQueue | None = None
        self._consumer_tag: str | None = None
        self._in_flight: set[asyncio.Task[object]] = set()

    async def start(self) -> None:
        connection = await aio_pika.connect_robust(self.amqp_url)
        try:
            channel = await connection.channel()
            await channel.set_qos(prefetch_count=self.prefetch)
            queue = await channel.declare_queue(self.queue, passive=True)
            self._consumer_tag = await queue.consume(self._on_message, no_ack=False)
            self._queue = queue
        except BaseException:
            await connection.close()
            raise
        self._connection = connection
        logger.info("consuming %s", self.queue)

    async def stop(self) -> None:
        connection, self._connection = self._connection, None
        queue, tag = self._queue, self._consumer_tag
        self._queue = self._consumer_tag = None
        if connection is not None:
            if queue is not None and tag is not None:
                await queue.cancel(tag)  # no new deliveries; running handlers continue
            if self._in_flight:
                _, pending = await asyncio.wait(self._in_flight, timeout=self.stop_timeout)
                if pending:
                    logger.warning("closing with %d handler(s) still running", len(pending))
            await connection.close()
            logger.info("stopped consuming %s", self.queue)

    async def __aenter__(self) -> Self:
        await self.start()
        return self

    async def __aexit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        await self.stop()

    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        task = asyncio.current_task()
        if task is not None:
            self._in_flight.add(task)
        try:
            await self._deliver(message)
        finally:
            if task is not None:
                self._in_flight.discard(task)

    async def _deliver(self, message: AbstractIncomingMessage) -> None:
        try:
            payload = decode(message.routing_key or "", message.body)
            if not isinstance(payload, ReportReceived):
                raise TypeError(f"unexpected payload {type(payload).__name__}")
            await self.handler(payload)
        except Exception:
            logger.exception("delivery failed, requeueing (redelivered=%s)", message.redelivered)
            await message.nack(requeue=True)
            return
        await message.ack()


async def run(amqp_url: str) -> None:
    """Consume until SIGINT or SIGTERM."""
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    async with Consumer(amqp_url):
        await stop.wait()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    amqp_url = os.environ.get("GRIDLOCK_AMQP_URL")
    if not amqp_url:
        sys.exit("GRIDLOCK_AMQP_URL is required, e.g. amqp://user:pass@host:5672/%2F")
    try:
        asyncio.run(run(amqp_url))
    except (OSError, aio_pika.exceptions.AMQPError) as error:
        sys.exit(f"cannot consume from {QUEUE}: {error!r}")


if __name__ == "__main__":
    main()

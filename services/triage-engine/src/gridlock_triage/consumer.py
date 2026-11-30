"""Consume `report.received` from the broker with manual ack (triage.md section 4).

The queue and its delivery limit belong to infra/rabbitmq/definitions.json; the consumer
only looks the queue up. A failed delivery is nacked with requeue, and the quorum queue
dead-letters it to gridlock.dlq on the third failed delivery (domain-model.md section 4).
A requeued delivery counts toward that limit, including one handed back because the process
restarted mid-handler.

Handlers run concurrently, up to the prefetch count, and no ordering is assumed; making a
handler idempotent per report_id is the handler's job (T033), not the consumer's.

TriageHandler is the section 4 flow: model call, one transaction, publish, and only then
does the consumer ack. `python -m gridlock_triage.consumer` wires it to a model chosen by
environment variables, and refuses to start (exit 78) while none is configured.
"""

from __future__ import annotations

import asyncio
import logging
import os
import signal
import sys
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from types import TracebackType
from typing import Self

import aio_pika
import psycopg
import psycopg_pool
from aio_pika.abc import (
    AbstractExchange,
    AbstractIncomingMessage,
    AbstractQueue,
    AbstractRobustConnection,
)
from aiormq.abc import DeliveredMessage
from langchain.chat_models import init_chat_model
from langchain_core.language_models import BaseChatModel

from gridlock_contracts.enums import LocationConfidence
from gridlock_contracts.messages import (
    EXCHANGE,
    Message,
    ReportNeedsReview,
    ReportReceived,
    ReportTriaged,
    decode,
    encode,
)
from gridlock_contracts.models import EvidenceChunk
from gridlock_triage.chain import (
    InvalidModelOutput,
    LangChainTriageChain,
    TriageChain,
    TriageChainInput,
    TriageChainOutput,
)
from gridlock_triage.prompt_loader import load_prompt
from gridlock_triage.repository import Repository, TriageRecord

logger = logging.getLogger(__name__)

QUEUE = "triage.report_received"
PREFETCH = 10
STOP_TIMEOUT = 5.0
MODEL_TIMEOUT = 2.4  # seconds, triage.md section 4
PUBLISH_TIMEOUT = 5.0
EX_CONFIG = 78  # sysexits.h: configuration error

Handler = Callable[[ReportReceived], Awaitable[None]]


class Consumer:
    """Delivers each `report.received` message to a handler, acking only on success.

    stop() cancels the consumer, waits up to `stop_timeout` seconds for handlers already
    running to finish and ack, and only then closes the connection.
    """

    def __init__(
        self,
        amqp_url: str,
        handler: Handler,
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
        except (ValueError, KeyError, TypeError):
            # A poison message: retrying cannot fix it. Straight to gridlock.dlq (triage.md
            # section 4), on the first delivery rather than the third.
            logger.exception(
                "malformed payload on %s, rejecting without requeue", message.routing_key
            )
            await message.reject(requeue=False)
            return
        try:
            await self.handler(payload)
        except Exception:
            logger.exception("delivery failed, requeueing (redelivered=%s)", message.redelivered)
            await message.nack(requeue=True)
            return
        await message.ack()


class PublishFailed(RuntimeError):
    """The broker did not confirm the message, or handed it back unrouted."""


class Publisher:
    """Publishes to exchange `gridlock` on a channel with publisher confirms.

    The exchange and its bindings belong to infra/rabbitmq/definitions.json; this only looks
    the exchange up. `on_return_raises` turns a mandatory message that no queue took into an
    error instead of a silent drop.
    """

    def __init__(self, amqp_url: str, confirm_timeout: float = PUBLISH_TIMEOUT) -> None:
        self.amqp_url = amqp_url
        self.confirm_timeout = confirm_timeout
        self._connection: AbstractRobustConnection | None = None
        self._exchange: AbstractExchange | None = None

    async def start(self) -> None:
        connection = await aio_pika.connect_robust(self.amqp_url)
        try:
            channel = await connection.channel(publisher_confirms=True, on_return_raises=True)
            self._exchange = await channel.get_exchange(EXCHANGE, ensure=True)
        except BaseException:
            await connection.close()
            raise
        self._connection = connection

    async def stop(self) -> None:
        connection, self._connection = self._connection, None
        self._exchange = None
        if connection is not None:
            await connection.close()

    async def publish(self, payload: Message, *, mandatory: bool) -> None:
        """Publish and wait for the broker's confirm. Raises PublishFailed otherwise.

        mandatory=True for a message with a bound queue (a return means it reached nobody);
        mandatory=False for one with no consumer by design (report.needs_review).
        """
        exchange = self._exchange
        if exchange is None:
            raise PublishFailed("the publisher is not started")
        routing_key, body = encode(payload)
        message = aio_pika.Message(
            body, content_type="application/json", delivery_mode=aio_pika.DeliveryMode.PERSISTENT
        )
        try:
            async with asyncio.timeout(self.confirm_timeout):
                confirmation = await exchange.publish(message, routing_key, mandatory=mandatory)
        except TimeoutError:
            raise PublishFailed(f"no broker confirm within {self.confirm_timeout}s") from None
        except Exception as exc:
            raise PublishFailed(f"{type(exc).__name__}: {exc}") from exc
        if isinstance(confirmation, DeliveredMessage):
            raise PublishFailed(f"{routing_key} was returned: no queue is bound for it")


@dataclass(frozen=True)
class Location:
    confidence: LocationConfidence
    evidence: list[EvidenceChunk] = field(default_factory=lambda: [])


async def locate(message: ReportReceived) -> Location:
    """Where the report is, as far as retrieval can show.

    Declared stub (T030): replaced by T032 (#37). It always takes the rag-unreachable path of
    triage.md section 4: UNKNOWN, no grid cell, no coordinates, no evidence, even when the
    report carries GPS coordinates.
    """
    return Location(LocationConfidence.UNKNOWN)


@dataclass(frozen=True)
class _Failed:
    failure_reason: str


class TriageHandler:
    """triage.md section 4: model call, one transaction, publish. The consumer then acks.

    A model failure is a result, not an error: it is recorded as a failure shape, the report
    goes to NEEDS_REVIEW, and the delivery is acked (no retry storm). A database or publish
    error is raised so that the consumer nacks and the delivery limit dead-letters it.
    """

    def __init__(
        self,
        chain: TriageChain,
        repository: Repository,
        publisher: Publisher,
        model_timeout: float = MODEL_TIMEOUT,
    ) -> None:
        self.chain = chain
        self.repository = repository
        self.publisher = publisher
        self.model_timeout = model_timeout

    async def __call__(self, message: ReportReceived) -> None:
        stored = await self.repository.find(message.report_id)  # first: before locate and model
        if stored is not None:
            logger.info("report %s already has a result; re-publishing it", message.report_id)
            await self._publish(stored)
            return
        location = await locate(message)
        data = TriageChainInput(
            description=message.description,
            reported_landmark=message.reported_landmark,
            category_hint=message.category_hint,
            evidence=location.evidence,
        )
        outcome = await self._ask_model(data)
        triaged_at = datetime.now(UTC)
        tier = None if isinstance(outcome, _Failed) else outcome.tier
        reason = None if isinstance(outcome, _Failed) else outcome.reason
        failure_reason = outcome.failure_reason if isinstance(outcome, _Failed) else None
        record = TriageRecord(
            report_id=message.report_id,
            model_id=self.chain.model_id,
            prompt_version=self.chain.prompt_version,
            location_confidence=location.confidence,
            triaged_at=triaged_at,
            tier=tier,
            reason=reason,
            failure_reason=failure_reason,
            evidence=location.evidence,
        )
        moved = await self.repository.record(record)  # committed before anything is published
        if not moved:
            logger.info(
                "report %s was no longer RECEIVED; stored its result, state unchanged",
                message.report_id,
            )
        await self._publish(record)

    async def _publish(self, record: TriageRecord) -> None:
        """The outcome of a stored or just-stored result, built the same way every time."""
        if record.tier is None:
            # No queue is bound for report.needs_review in the MVP (domain-model.md section 6),
            # so it is not mandatory: a return would nack and dead-letter every failure.
            await self.publisher.publish(
                ReportNeedsReview(
                    report_id=record.report_id,
                    failure_reason=record.failure_reason or "",
                    triaged_at=record.triaged_at,
                ),
                mandatory=False,
            )
        else:
            await self.publisher.publish(
                ReportTriaged(
                    report_id=record.report_id,
                    tier=record.tier,
                    grid_cell=record.grid_cell,
                    resolved_coords=record.resolved_coords,
                    location_confidence=record.location_confidence,
                    triaged_at=record.triaged_at,
                ),
                mandatory=True,
            )

    async def _ask_model(self, data: TriageChainInput) -> TriageChainOutput | _Failed:
        """The chain's answer, or the failure_reason of triage.md section 6.4."""
        scope = asyncio.timeout(self.model_timeout)
        try:
            async with scope:
                output = await self.chain.atriage(data)
        except InvalidModelOutput as exc:
            return _Failed(f"invalid model output: {exc.raw}")
        except Exception as exc:
            if scope.expired():  # our deadline passed, whatever the provider made of the cancel
                return _Failed("model timed out")
            return _Failed(f"model error: {type(exc).__name__}")  # class name, never the message
        if not output.reason.strip() or "\x00" in output.reason:
            # The chain checks length only. A reason the database would refuse is not a reason.
            return _Failed(f"invalid model output: {output.model_dump_json()}")
        return output


def build_chain(provider: str, model_id: str) -> TriageChain:
    """The chain around the configured chat model, or exit non-zero if it cannot be built."""
    try:
        model: BaseChatModel = init_chat_model(model=model_id, model_provider=provider)
    except ImportError as exc:
        sys.exit(f"triage model provider {provider!r} is not installed: {exc}")
    except Exception as exc:
        sys.exit(f"cannot build triage model {provider}/{model_id}: {type(exc).__name__}: {exc}")
    return LangChainTriageChain(model=model, model_id=model_id, prompt=load_prompt())


async def run(amqp_url: str, database_url: str, chain: TriageChain) -> None:
    """Consume until SIGINT or SIGTERM."""
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, stop.set)
    repository = await Repository.open(database_url, max_size=PREFETCH)
    publisher = Publisher(amqp_url)
    try:
        await publisher.start()
        async with Consumer(amqp_url, TriageHandler(chain, repository, publisher)):
            await stop.wait()
    finally:
        await publisher.stop()
        await repository.close()


def main() -> None:
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s %(message)s")
    provider = os.environ.get("GRIDLOCK_TRIAGE_MODEL_PROVIDER", "").strip()
    model_id = os.environ.get("GRIDLOCK_TRIAGE_MODEL_ID", "").strip()
    if not provider or not model_id:
        # Before any connection: messages stay in the queue, untouched, until a model exists.
        logger.error(
            "triage model not configured: GRIDLOCK_TRIAGE_MODEL_PROVIDER/GRIDLOCK_TRIAGE_MODEL_ID "
            "are chosen by T035; not consuming"
        )
        sys.exit(EX_CONFIG)
    amqp_url = os.environ.get("GRIDLOCK_AMQP_URL")
    if not amqp_url:
        sys.exit("GRIDLOCK_AMQP_URL is required, e.g. amqp://user:pass@host:5672/%2F")
    database_url = os.environ.get("GRIDLOCK_DATABASE_URL")
    if not database_url:
        sys.exit("GRIDLOCK_DATABASE_URL is required, e.g. postgresql://user:pass@host:5432/db")
    chain = build_chain(provider, model_id)
    try:
        asyncio.run(run(amqp_url, database_url, chain))
    except (OSError, aio_pika.exceptions.AMQPError, psycopg.Error, psycopg_pool.PoolTimeout) as err:
        sys.exit(f"cannot consume from {QUEUE}: {err!r}")


if __name__ == "__main__":
    main()

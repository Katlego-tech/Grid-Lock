"""T030: a report is triaged for real, with a stub chain, against real Postgres and RabbitMQ.

Each test seeds a RECEIVED report the way ingest-api does, publishes its ReportReceived, and
reads what the consumer left behind: the triage_results row, the report's state, the outgoing
message, and (over AMQP, after the consumer has stopped) whether the delivery was acked.
"""

from __future__ import annotations

import asyncio
import time
import uuid
from collections.abc import AsyncGenerator, Awaitable, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

import aio_pika
import pytest
from aio_pika.abc import AbstractIncomingMessage
from amqp_helpers import (
    amqp_ready,
    assert_empty,
    publish,
    wait_for_ready,
    wait_until,
)
from conftest import DLQ, QUEUE, TRIAGED_QUEUE, Broker, Db

from gridlock_contracts.enums import LocationConfidence, Tier
from gridlock_contracts.messages import EXCHANGE, ReportReceived, ReportTriaged, decode
from gridlock_contracts.models import Coordinates
from gridlock_triage import consumer as consumer_module
from gridlock_triage.chain import InvalidModelOutput, TriageChainInput, TriageChainOutput
from gridlock_triage.consumer import (
    EX_CONFIG,
    MODEL_TIMEOUT,
    Consumer,
    Publisher,
    TriageHandler,
)
from gridlock_triage.repository import Repository

MODEL_ID = "stub-model-1"
PROMPT_VERSION = "triage_v1-test"
Behaviour = Callable[[TriageChainInput], Awaitable[TriageChainOutput]]


async def answer(_: TriageChainInput) -> TriageChainOutput:
    return TriageChainOutput(tier=Tier.URGENT, reason="Forced entry in progress at a neighbour's")


class StubChain:
    """A TriageChain for tests: runs `behaviour` and records when each call started."""

    model_id = MODEL_ID
    prompt_version = PROMPT_VERSION

    def __init__(self, behaviour: Behaviour = answer) -> None:
        self.behaviour = behaviour
        self.inputs: list[TriageChainInput] = []
        self.started_at: list[float] = []

    async def atriage(self, data: TriageChainInput) -> TriageChainOutput:
        self.inputs.append(data)
        self.started_at.append(time.monotonic())
        return await self.behaviour(data)


class RateLimitError(Exception):
    """Named like a provider's exception, carrying a message that must never be stored."""


SECRET = "request_id=req_abc prompt=men with a gun"


def seed(db: Db, coords: Coordinates | None = None, *, state: str = "RECEIVED") -> ReportReceived:
    """A report row as ingest-api inserts it, and the ReportReceived it publishes."""
    report = ReportReceived(
        report_id=uuid.uuid4(),
        description="men breaking through my back gate, 14 Sisulu Street",
        reported_coords=coords,
        reported_landmark="Sisulu Street",
        category_hint=None,
        received_at=datetime.now(UTC),
    )
    point = (
        "ST_SetSRID(ST_MakePoint(%s::float8, %s::float8), 4326)::geography"
        if coords
        else "NULL::geography"
    )
    params: list[Any] = [report.report_id, report.description]
    if coords:
        params += [coords.lon, coords.lat]
    params += [report.reported_landmark, report.received_at]
    db.execute(
        f"INSERT INTO reports (id, description, reported_coords, reported_landmark, state,"
        f" received_at) VALUES (%s, %s, {point}, %s, 'RECEIVED', %s)",
        *params,
    )
    if state != "RECEIVED":
        db.execute("UPDATE reports SET state = %s WHERE id = %s", state, report.report_id)
    return report


def state_of(db: Db, report: ReportReceived) -> str:
    row = db.one("SELECT state FROM reports WHERE id = %s", report.report_id)
    assert row is not None
    return str(row[0])


def result_rows(db: Db, report: ReportReceived) -> list[tuple[Any, ...]]:
    return db.all(
        "SELECT tier, reason, model_id, prompt_version, location_confidence, evidence,"
        " grid_cell, resolved_coords, failure_reason, triaged_at"
        " FROM triage_results WHERE report_id = %s",
        report.report_id,
    )


async def wait_for_state(db: Db, report: ReportReceived, state: str) -> None:
    await wait_until(lambda: state_of(db, report) == state, timeout=20)


@dataclass
class Running:
    chain: StubChain
    handler_done_at: list[float]


@asynccontextmanager
async def triaging(
    broker: Broker,
    database_url: str,
    chain: StubChain,
    *,
    publisher: Publisher | None = None,
) -> AsyncGenerator[Running]:
    """The whole pipeline: repository, publisher, TriageHandler, Consumer."""
    repository = await Repository.open(database_url)
    publisher = publisher or Publisher(broker.amqp_url)
    await publisher.start()
    handler = TriageHandler(chain, repository, publisher)
    done: list[float] = []

    async def timed(message: ReportReceived) -> None:
        try:
            await handler(message)
        finally:
            done.append(time.monotonic())

    try:
        async with Consumer(broker.amqp_url, handler=timed):
            yield Running(chain, done)
    finally:
        await publisher.stop()
        await repository.close()


async def take(broker: Broker, queue: str, timeout: float = 10.0) -> list[AbstractIncomingMessage]:
    """Everything that arrives on `queue` within `timeout` seconds, taken with basic.get."""
    connection = await aio_pika.connect_robust(broker.amqp_url)
    found: list[AbstractIncomingMessage] = []
    async with connection:
        channel = await connection.channel()
        declared = await channel.get_queue(queue, ensure=False)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            got = await declared.get(no_ack=True, fail=False)
            if got is None:
                if found:
                    break
                await asyncio.sleep(0.1)
            else:
                found.append(got)
    return found


# ------------------------------------------------------------- success ---


async def test_valid_output_is_persisted_triaged_published_and_acked(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    # GPS present on purpose: no rag-index is configured, so GPS alone locates the report.
    report = seed(db, Coordinates(lat=-26.2041, lon=28.0473))
    chain = StubChain()
    async with triaging(clean_broker, database_url, chain):
        await publish(clean_broker, report)
        await wait_for_state(db, report, "TRIAGED")
    await assert_empty(clean_broker, QUEUE)
    await assert_empty(clean_broker, DLQ)

    assert len(chain.inputs) == 1
    assert chain.inputs[0].description == report.description
    assert chain.inputs[0].reported_landmark == "Sisulu Street"
    assert chain.inputs[0].evidence == []

    rows = result_rows(db, report)
    assert len(rows) == 1
    tier, reason, model_id, prompt_version, confidence, evidence, cell, point, failure, at = rows[0]
    assert (tier, model_id, prompt_version) == ("URGENT", MODEL_ID, PROMPT_VERSION)
    assert reason == "Forced entry in progress at a neighbour's"
    assert (confidence, evidence, cell, failure) == ("EXACT", [], "89bcc352cb3ffff", None)
    assert point is not None
    stored = db.all(
        "SELECT ST_Y(resolved_coords::geometry), ST_X(resolved_coords::geometry)"
        " FROM triage_results WHERE report_id = %s",
        report.report_id,
    )
    assert stored == [(pytest.approx(-26.2041), pytest.approx(28.0473))]
    assert abs(datetime.now(UTC) - at) < timedelta(minutes=1)

    (message,) = await take(clean_broker, TRIAGED_QUEUE)
    sent = decode(message.routing_key or "", message.body)
    assert isinstance(sent, ReportTriaged)
    assert (sent.report_id, sent.tier) == (report.report_id, Tier.URGENT)
    assert sent.location_confidence is LocationConfidence.EXACT
    assert sent.grid_cell == "89bcc352cb3ffff"
    assert sent.resolved_coords == Coordinates(lat=-26.2041, lon=28.0473)
    assert sent.triaged_at == at


# ------------------------------------------------------------ failures ---


async def assert_needs_review(
    broker: Broker, db: Db, report: ReportReceived, failure_reason: str
) -> None:
    assert state_of(db, report) == "NEEDS_REVIEW"
    rows = result_rows(db, report)
    assert len(rows) == 1
    tier, reason, model_id, prompt_version, confidence, evidence, cell, point, failure, _ = rows[0]
    assert (tier, reason) == (None, None)
    assert failure == failure_reason
    assert (model_id, prompt_version) == (MODEL_ID, PROMPT_VERSION)
    assert (confidence, evidence, cell, point) == ("UNKNOWN", [], None, None)
    # Acked, not requeued and not dead-lettered; the needs_review message needed no queue.
    await assert_empty(broker, QUEUE)
    await assert_empty(broker, DLQ)
    assert await amqp_ready(broker, TRIAGED_QUEUE) == 0


async def test_a_model_that_sleeps_past_2_4_seconds_times_out(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    async def slow(_: TriageChainInput) -> TriageChainOutput:
        await asyncio.sleep(3.5)
        return await answer(_)

    assert MODEL_TIMEOUT == 2.4
    report = seed(db)
    chain = StubChain(slow)
    async with triaging(clean_broker, database_url, chain) as running:
        await publish(clean_broker, report)
        await wait_for_state(db, report, "NEEDS_REVIEW")
        await wait_until(lambda: len(running.handler_done_at) == 1)
        elapsed = running.handler_done_at[0] - chain.started_at[0]
    print(f"\nmeasured: model call started -> handler done = {elapsed:.3f}s (limit 2.4s)")
    assert 2.4 <= elapsed <= 3.2
    await assert_needs_review(clean_broker, db, report, "model timed out")


async def test_invalid_model_output_keeps_the_raw_text_and_no_tier(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    raw = '{"tier": "HIGH", "reason": "x"}'

    async def invalid(_: TriageChainInput) -> TriageChainOutput:
        raise InvalidModelOutput(raw)

    report = seed(db)
    async with triaging(clean_broker, database_url, StubChain(invalid)):
        await publish(clean_broker, report)
        await wait_for_state(db, report, "NEEDS_REVIEW")
    await assert_needs_review(clean_broker, db, report, f"invalid model output: {raw}")


@pytest.mark.parametrize("reason", ["     ", "a reason with a NUL \x00 inside"])
async def test_a_blank_or_nul_reason_is_invalid_model_output_not_a_database_error(
    clean_broker: Broker, database_url: str, db: Db, reason: str
) -> None:
    output = TriageChainOutput(tier=Tier.URGENT, reason=reason)  # passes the chain's own checks

    async def returns_it(_: TriageChainInput) -> TriageChainOutput:
        return output

    report = seed(db)
    chain = StubChain(returns_it)
    async with triaging(clean_broker, database_url, chain):
        await publish(clean_broker, report)
        await wait_for_state(db, report, "NEEDS_REVIEW")
    assert len(chain.inputs) == 1  # one model call, not three dead-lettered attempts
    await assert_needs_review(
        clean_broker, db, report, f"invalid model output: {output.model_dump_json()}"
    )


async def test_our_deadline_wins_even_if_the_provider_turns_the_cancel_into_an_error(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    async def swallows_cancel(_: TriageChainInput) -> TriageChainOutput:
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            raise RuntimeError("client closed the request") from None
        return await answer(_)

    report = seed(db)
    async with triaging(clean_broker, database_url, StubChain(swallows_cancel)):
        await publish(clean_broker, report)
        await wait_for_state(db, report, "NEEDS_REVIEW")
    await assert_needs_review(clean_broker, db, report, "model timed out")


async def test_a_provider_error_stores_the_class_name_and_never_the_message(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    async def failing(_: TriageChainInput) -> TriageChainOutput:
        raise RateLimitError(SECRET)

    report = seed(db)
    async with triaging(clean_broker, database_url, StubChain(failing)):
        await publish(clean_broker, report)
        await wait_for_state(db, report, "NEEDS_REVIEW")
    await assert_needs_review(clean_broker, db, report, "model error: RateLimitError")
    assert db.one("SELECT 1 FROM triage_results WHERE failure_reason LIKE %s", "%req_abc%") is None


async def test_a_providers_own_timeout_error_is_a_model_error_not_a_timeout(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    async def failing(_: TriageChainInput) -> TriageChainOutput:
        raise TimeoutError(SECRET)

    report = seed(db)
    async with triaging(clean_broker, database_url, StubChain(failing)):
        await publish(clean_broker, report)
        await wait_for_state(db, report, "NEEDS_REVIEW")
    await assert_needs_review(clean_broker, db, report, "model error: TimeoutError")


# ----------------------------------------------- DB and publish errors ---


async def test_a_missing_report_row_nacks_to_the_dlq_after_three_attempts(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    report = seed(db)
    ghost = report.model_copy(update={"report_id": uuid.uuid4()})  # no such row: FK refuses
    chain = StubChain()
    async with triaging(clean_broker, database_url, chain):
        await publish(clean_broker, ghost)
        await wait_for_ready(clean_broker, DLQ, 1)
        await asyncio.sleep(1.5)  # a 4th delivery would show here
    assert len(chain.inputs) == 3
    assert db.all("SELECT 1 FROM triage_results") == []
    await assert_empty(clean_broker, QUEUE)
    assert await amqp_ready(clean_broker, TRIAGED_QUEUE) == 0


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
    assert len(result_rows(db, report)) == 1
    assert state_of(db, report) == "ACKNOWLEDGED"
    await assert_empty(clean_broker, QUEUE)  # acked
    await assert_empty(clean_broker, DLQ)
    (message,) = await take(clean_broker, TRIAGED_QUEUE)  # the stored outcome is published
    sent = decode(message.routing_key or "", message.body)
    assert isinstance(sent, ReportTriaged)
    assert sent.report_id == report.report_id


async def test_an_unroutable_report_triaged_is_a_publish_failure_not_an_ack(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    report = seed(db)
    connection = await aio_pika.connect_robust(clean_broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        verifier = await channel.get_queue(TRIAGED_QUEUE, ensure=False)
        await verifier.unbind(EXCHANGE, "report.triaged")
        try:
            async with triaging(clean_broker, database_url, StubChain()):
                await publish(clean_broker, report)
                await wait_for_ready(clean_broker, DLQ, 1)  # nacked, then dead-lettered
        finally:
            await verifier.bind(EXCHANGE, "report.triaged")
    # The result was committed before the publish; the failed publish is why it was nacked.
    assert state_of(db, report) == "TRIAGED"
    assert len(result_rows(db, report)) == 1
    await assert_empty(clean_broker, QUEUE)


async def test_result_is_committed_before_the_message_is_published(
    clean_broker: Broker, database_url: str, db: Db
) -> None:
    report = seed(db)
    seen: list[tuple[str, int]] = []
    arrived = asyncio.Event()

    async def subscriber(message: AbstractIncomingMessage) -> None:
        async with message.process():
            seen.append((state_of(db, report), len(result_rows(db, report))))
            arrived.set()

    connection = await aio_pika.connect_robust(clean_broker.amqp_url)
    async with connection:
        channel = await connection.channel()
        verifier = await channel.get_queue(TRIAGED_QUEUE, ensure=False)
        tag = await verifier.consume(subscriber)
        async with triaging(clean_broker, database_url, StubChain()):
            await publish(clean_broker, report)
            await asyncio.wait_for(arrived.wait(), 20)
        await verifier.cancel(tag)
    assert seen == [("TRIAGED", 1)]
    await assert_empty(clean_broker, QUEUE)


# ------------------------------------------------------ start-up config ---


@pytest.fixture
def env(monkeypatch: pytest.MonkeyPatch, clean_broker: Broker, database_url: str) -> None:
    monkeypatch.setenv("GRIDLOCK_AMQP_URL", clean_broker.amqp_url)
    monkeypatch.setenv("GRIDLOCK_DATABASE_URL", database_url)
    monkeypatch.delenv("GRIDLOCK_TRIAGE_MODEL_PROVIDER", raising=False)
    monkeypatch.delenv("GRIDLOCK_TRIAGE_MODEL_ID", raising=False)


@pytest.mark.parametrize(
    ("provider", "model_id"),
    [(None, None), ("", ""), ("openai", None), (None, "some-model"), ("openai", "  ")],
)
async def test_an_unconfigured_model_exits_78_and_leaves_the_queue_untouched(
    env: None,
    clean_broker: Broker,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    provider: str | None,
    model_id: str | None,
) -> None:
    if provider is not None:
        monkeypatch.setenv("GRIDLOCK_TRIAGE_MODEL_PROVIDER", provider)
    if model_id is not None:
        monkeypatch.setenv("GRIDLOCK_TRIAGE_MODEL_ID", model_id)
    await publish(clean_broker, make_received())
    with pytest.raises(SystemExit) as exit_info:
        consumer_module.main()
    assert exit_info.value.code == EX_CONFIG == 78
    assert "triage model not configured" in caplog.text
    assert await amqp_ready(clean_broker, QUEUE) == 1  # not consumed, not nacked
    await assert_empty_dlq(clean_broker)
    (left,) = await take(clean_broker, QUEUE, timeout=3)
    assert not left.redelivered  # never delivered to the consumer, so not even requeued


async def test_unconfigured_wins_over_unreachable_services(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setenv("GRIDLOCK_AMQP_URL", "amqp://nobody:nothing@127.0.0.1:1/%2F")
    monkeypatch.setenv("GRIDLOCK_DATABASE_URL", "postgresql://nobody@127.0.0.1:1/nothing")
    monkeypatch.delenv("GRIDLOCK_TRIAGE_MODEL_PROVIDER", raising=False)
    monkeypatch.delenv("GRIDLOCK_TRIAGE_MODEL_ID", raising=False)
    with pytest.raises(SystemExit) as exit_info:
        consumer_module.main()
    assert exit_info.value.code == 78
    assert "triage model not configured" in caplog.text


async def assert_empty_dlq(broker: Broker) -> None:
    assert await amqp_ready(broker, DLQ) == 0


def make_received() -> ReportReceived:
    return ReportReceived(
        report_id=uuid.uuid4(),
        description="someone is breaking into the empty house next door",
        reported_coords=None,
        reported_landmark=None,
        category_hint=None,
        received_at=datetime.now(UTC),
    )


async def test_a_missing_provider_package_exits_non_zero_before_consuming(
    env: None, clean_broker: Broker, monkeypatch: pytest.MonkeyPatch
) -> None:
    def missing(**_: object) -> object:
        raise ImportError("Initializing ChatOpenAI requires the langchain-openai package")

    monkeypatch.setattr(consumer_module, "init_chat_model", missing)
    monkeypatch.setenv("GRIDLOCK_TRIAGE_MODEL_PROVIDER", "openai")
    monkeypatch.setenv("GRIDLOCK_TRIAGE_MODEL_ID", "some-model")
    await publish(clean_broker, make_received())
    with pytest.raises(SystemExit) as exit_info:
        consumer_module.main()
    assert exit_info.value.code not in (0, None, EX_CONFIG)
    assert await amqp_ready(clean_broker, QUEUE) == 1


async def test_an_unsupported_provider_exits_non_zero_before_consuming(
    env: None, clean_broker: Broker, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("GRIDLOCK_TRIAGE_MODEL_PROVIDER", "no-such-provider")
    monkeypatch.setenv("GRIDLOCK_TRIAGE_MODEL_ID", "some-model")
    await publish(clean_broker, make_received())
    with pytest.raises(SystemExit) as exit_info:
        consumer_module.main()
    assert exit_info.value.code not in (0, None, EX_CONFIG)
    assert await amqp_ready(clean_broker, QUEUE) == 1

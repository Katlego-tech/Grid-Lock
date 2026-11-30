"""The 200ms ack budget, measured over a real socket against real containers (ingest.md
sections 4.1, 4.2, 9.1 and 9.3).

The service runs as it does in production: a uvicorn process reading its settings from the
environment, with every tunable at its production default (50ms publish timeout, 100ms
statement timeout, 100ms pool wait). Nothing in this file loosens a timeout. The client is a
separate process on a real TCP socket, so the numbers include the socket and the JSON.
"""

from __future__ import annotations

import asyncio
import os
import statistics
import sys
import time
from collections.abc import AsyncIterator

import httpx
import pytest_asyncio

from conftest import Broker, Db, free_port

ACK_BUDGET_S = 0.200


class Server:
    def __init__(self, process: asyncio.subprocess.Process, base_url: str) -> None:
        self.process = process
        self.base_url = base_url


@pytest_asyncio.fixture
async def server(database_url: str, broker: Broker) -> AsyncIterator[Server]:
    port = free_port()
    env = {
        **os.environ,
        "GRIDLOCK_DATABASE_URL": database_url,
        "GRIDLOCK_AMQP_URL": broker.amqp_url,
    }
    process = await asyncio.create_subprocess_exec(
        sys.executable,
        "-m",
        "uvicorn",
        "gridlock_ingest.app:app",
        "--host",
        "127.0.0.1",
        "--port",
        str(port),
        "--log-level",
        "warning",
        env=env,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        deadline = time.monotonic() + 30
        async with httpx.AsyncClient(base_url=base_url) as probe:
            while True:
                try:
                    if (await probe.get("/healthz")).status_code == 200:
                        break
                except httpx.TransportError:
                    pass
                assert process.returncode is None, "uvicorn exited during startup"
                assert time.monotonic() < deadline, "uvicorn did not start"
                await asyncio.sleep(0.1)
        yield Server(process, base_url)
    finally:
        if process.returncode is None:
            process.terminate()
        await process.wait()


async def _submit(client: httpx.AsyncClient, n: int) -> tuple[float, int]:
    started = time.perf_counter()
    response = await client.post("/api/reports", json={"description": f"Water main burst #{n}"})
    return time.perf_counter() - started, response.status_code


async def _warm_up(client: httpx.AsyncClient, db: Db, broker: Broker) -> None:
    """Submit until the service has its broker channel (a PUBLISHED row proves it) and its
    first database connection, let the sweep finish any row the warm-up left PENDING, and empty
    the queue. The submits it takes are not part of any measurement."""
    deadline = time.monotonic() + 30
    while True:
        await _submit(client, 0)
        row = db.one("SELECT count(*) FROM outbox_events WHERE status = 'PUBLISHED'")
        if row is not None and row[0] >= 1:
            break
        assert time.monotonic() < deadline, "the service never connected to the broker"
        await asyncio.sleep(0.2)
    while True:
        row = db.one("SELECT count(*) FROM outbox_events WHERE status = 'PENDING'")
        if row is not None and row[0] == 0:
            break
        assert time.monotonic() < deadline, "the warm-up left rows PENDING"
        await asyncio.sleep(0.2)
    await broker.purge()


def _percentile(values: list[float], p: float) -> float:
    ordered = sorted(values)
    return ordered[min(len(ordered) - 1, int(p * len(ordered)))]


async def test_100_sequential_submits_hold_the_budget(
    server: Server, db: Db, broker: Broker
) -> None:
    async with httpx.AsyncClient(base_url=server.base_url) as client:
        await _warm_up(client, db, broker)
        results = [await _submit(client, n) for n in range(1, 101)]

    times = [t for t, _ in results]
    p50, p95, worst = statistics.median(times), _percentile(times, 0.95), max(times)
    print(
        f"\nack, broker up, 100 submits: p50={p50 * 1000:.1f}ms p95={p95 * 1000:.1f}ms "
        f"max={worst * 1000:.1f}ms"
    )
    assert {code for _, code in results} == {202}
    assert p95 <= ACK_BUDGET_S


async def test_a_dead_broker_still_gets_20_acks_in_budget_and_all_20_arrive_after_restart(
    server: Server, db: Db, broker: Broker
) -> None:
    async with httpx.AsyncClient(base_url=server.base_url) as client:
        await _warm_up(client, db, broker)
        await broker.stop()
        await asyncio.sleep(1.0)  # the service notices the connection is gone

        results = [await _submit(client, n) for n in range(1, 21)]

    times = [t for t, _ in results]
    print(
        f"\nack, broker down, 20 submits: p50={statistics.median(times) * 1000:.1f}ms "
        f"max={max(times) * 1000:.1f}ms"
    )
    assert {code for _, code in results} == {202}
    assert all(t <= ACK_BUDGET_S for t in times), f"slowest ack {max(times) * 1000:.0f}ms"
    pending = db.one("SELECT count(*) FROM outbox_events WHERE status = 'PENDING'")
    assert pending is not None
    assert pending[0] == 20

    # Down long enough for the reconnect backoff to have grown to its cap: the worst case.
    await asyncio.sleep(8.0)
    await broker.start()
    started = time.monotonic()
    deadline = started + 5.0
    while True:
        row = db.one("SELECT count(*) FROM outbox_events WHERE status = 'PENDING'")
        assert row is not None
        if row[0] == 0:
            break
        assert time.monotonic() < deadline, f"{row[0]} rows still PENDING 5s after restart"
        await asyncio.sleep(0.05)
    print(f"\nall 20 PUBLISHED {time.monotonic() - started:.2f}s after the broker accepted AMQP")

    messages = await broker.messages(20, timeout_s=5.0)
    assert len(messages) == 20

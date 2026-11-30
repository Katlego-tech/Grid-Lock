"""Fixtures: a real RabbitMQ broker with the GridLock topology loaded.

Nothing is mocked: dead-lettering after the delivery limit happens inside the broker, so
only a broker can prove it. Docker must be running; if it is not, the fixture errors (it
never skips -- a check that did not run is a failed check).
"""

from __future__ import annotations

import base64
import contextlib
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path
from typing import cast

import pytest
from testcontainers.core.container import DockerContainer
from testcontainers.core.wait_strategies import HttpWaitStrategy

REPO = Path(__file__).resolve().parents[3]
DEFINITIONS = REPO / "infra" / "rabbitmq" / "definitions.json"
RABBITMQ_IMAGE = "rabbitmq:4.1-management"  # kept in step with docker-compose.yml

QUEUE = "triage.report_received"
DLQ = "gridlock.dlq"


@dataclass(frozen=True)
class Broker:
    amqp_url: str
    api_url: str
    user: str
    password: str

    def api(self, method: str, path: str, body: bytes | None = None) -> object:
        """Call the management HTTP API and return the decoded JSON (or None)."""
        req = urllib.request.Request(f"{self.api_url}{path}", data=body, method=method)
        token = base64.b64encode(f"{self.user}:{self.password}".encode()).decode()
        req.add_header("Authorization", f"Basic {token}")
        req.add_header("Content-Type", "application/json")
        with urllib.request.urlopen(req, timeout=10) as resp:
            raw = resp.read()
        return json.loads(raw) if raw else None

    def queue_counts(self, queue: str) -> tuple[int, int]:
        """(messages_ready, messages_unacknowledged) as the broker reports them."""
        name = urllib.parse.quote(queue, safe="")
        info = cast("dict[str, int]", self.api("GET", f"/api/queues/%2F/{name}"))
        return info.get("messages_ready", 0), info.get("messages_unacknowledged", 0)


@pytest.fixture(scope="session")
def broker() -> Iterator[Broker]:
    """A broker with definitions.json loaded exactly as docker-compose loads it."""
    user, password = "gridlock", "gridlock-test"
    container = (
        DockerContainer(RABBITMQ_IMAGE)
        .with_env("RABBITMQ_DEFAULT_USER", user)
        .with_env("RABBITMQ_DEFAULT_PASS", password)
        .with_exposed_ports(5672, 15672)
        .waiting_for(
            HttpWaitStrategy(15672, "/api/overview")
            .with_basic_credentials(user, password)
            .for_status_code(200)
            .with_startup_timeout(120)
        )
    )
    with container:
        host = container.get_container_host_ip()
        b = Broker(
            f"amqp://{user}:{password}@{host}:{container.get_exposed_port(5672)}/%2F",
            f"http://{host}:{container.get_exposed_port(15672)}",
            user,
            password,
        )
        b.api("POST", "/api/definitions", DEFINITIONS.read_bytes())
        yield b


@pytest.fixture
def clean_broker(broker: Broker) -> Broker:
    """The broker with both queues empty, so no test sees another's messages."""
    for queue in (QUEUE, DLQ):
        name = urllib.parse.quote(queue, safe="")
        with contextlib.suppress(urllib.error.HTTPError):
            broker.api("DELETE", f"/api/queues/%2F/{name}/contents")
    deadline = time.monotonic() + 10
    while broker.queue_counts(QUEUE) != (0, 0) or broker.queue_counts(DLQ) != (0, 0):
        assert time.monotonic() < deadline, "queues did not empty"
        time.sleep(0.2)
    return broker

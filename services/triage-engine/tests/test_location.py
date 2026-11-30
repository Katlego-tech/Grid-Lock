"""T032: location comes from GPS or from rag-index's RetrievalResult, never from the model.

The rag-index is a real HTTP server on a local port (http.server in a thread) answering with the
real RetrievalResult JSON. Nothing in the code under test is mocked.
"""

from __future__ import annotations

import json
import threading
import time
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

import pytest

from gridlock_contracts.enums import LocationConfidence
from gridlock_contracts.messages import ReportReceived
from gridlock_contracts.models import Coordinates, EvidenceChunk, RetrievalResult
from gridlock_triage.location import locate
from gridlock_triage.rag_client import RagClient

GPS = Coordinates(lat=-26.2041, lon=28.0473)
GPS_CELL = "89bcc352cb3ffff"
LANDMARK = Coordinates(lat=-26.1076, lon=28.0567)
LANDMARK_CELL = "89bcc350e67ffff"


def chunk(text: str, similarity: float = 0.9) -> EvidenceChunk:
    return EvidenceChunk(landmark_id=uuid.uuid4(), text=text, similarity=similarity)


class Rag:
    """What the stub answers, and what it was asked."""

    def __init__(self) -> None:
        self.status = 200
        self.delay = 0.0
        self.body: bytes = b"{}"
        self.requests: list[dict[str, Any]] = []

    def answer(self, result: RetrievalResult) -> None:
        self.body = result.model_dump_json().encode()


@pytest.fixture
def rag() -> Iterator[tuple[Rag, str]]:
    state = Rag()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            length = int(self.headers.get("Content-Length", "0"))
            state.requests.append({"path": self.path, "body": json.loads(self.rfile.read(length))})
            time.sleep(state.delay)
            try:
                self.send_response(state.status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(state.body)))
                self.end_headers()
                self.wfile.write(state.body)
            except OSError:  # the client gave up on a slow answer
                pass

        def log_message(self, format: str, *args: Any) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        yield state, f"http://127.0.0.1:{server.server_address[1]}"
    finally:
        server.shutdown()
        server.server_close()


def report(coords: Coordinates | None = None) -> ReportReceived:
    return ReportReceived(
        report_id=uuid.uuid4(),
        description="men breaking through my back gate",
        reported_coords=coords,
        reported_landmark="near the Sisulu Street shops",
        category_hint=None,
        received_at=datetime.now(UTC),
    )


RESOLVED = RetrievalResult(
    status=LocationConfidence.RESOLVED,
    grid_cell=LANDMARK_CELL,
    resolved_coords=LANDMARK,
    evidence=[chunk("Sisulu Street shopping centre")],
)


async def test_resolved_is_copied_verbatim(rag: tuple[Rag, str]) -> None:
    state, url = rag
    state.answer(RESOLVED)
    found = await locate(report(), RagClient(url))
    assert found.confidence is LocationConfidence.RESOLVED
    assert found.grid_cell == LANDMARK_CELL
    assert found.resolved_coords == LANDMARK
    assert found.evidence == RESOLVED.evidence


async def test_the_request_carries_description_and_landmark(rag: tuple[Rag, str]) -> None:
    state, url = rag
    state.answer(RESOLVED)
    message = report()
    await locate(message, RagClient(url))
    assert state.requests == [
        {
            "path": "/internal/rag/retrieve",
            "body": {
                "description": message.description,
                "reported_landmark": message.reported_landmark,
            },
        }
    ]


async def test_ambiguous_has_no_cell_and_keeps_both_chunks(rag: tuple[Rag, str]) -> None:
    state, url = rag
    both = [chunk("Sisulu Street, Soweto", 0.81), chunk("Sisulu Street, Pretoria", 0.8)]
    state.answer(
        RetrievalResult(
            status=LocationConfidence.AMBIGUOUS, grid_cell=None, resolved_coords=None, evidence=both
        )
    )
    found = await locate(report(), RagClient(url))
    assert found.confidence is LocationConfidence.AMBIGUOUS
    assert found.grid_cell is None
    assert found.resolved_coords is None
    assert found.evidence == both


async def test_unknown_from_rag_is_unknown(rag: tuple[Rag, str]) -> None:
    state, url = rag
    state.answer(
        RetrievalResult(
            status=LocationConfidence.UNKNOWN, grid_cell=None, resolved_coords=None, evidence=[]
        )
    )
    found = await locate(report(), RagClient(url))
    assert found.confidence is LocationConfidence.UNKNOWN
    assert (found.grid_cell, found.resolved_coords, found.evidence) == (None, None, [])


async def test_a_slow_rag_is_unknown_within_the_budget(rag: tuple[Rag, str]) -> None:
    state, url = rag
    state.answer(RESOLVED)
    state.delay = 1.0
    started = time.monotonic()
    found = await locate(report(), RagClient(url))
    elapsed = time.monotonic() - started
    assert elapsed < 0.45
    assert found.confidence is LocationConfidence.UNKNOWN
    assert (found.grid_cell, found.resolved_coords, found.evidence) == (None, None, [])


async def test_a_slow_rag_does_not_take_gps_away(rag: tuple[Rag, str]) -> None:
    state, url = rag
    state.answer(RESOLVED)
    state.delay = 1.0
    started = time.monotonic()
    found = await locate(report(GPS), RagClient(url))
    assert time.monotonic() - started < 0.45
    assert found.confidence is LocationConfidence.EXACT
    assert found.grid_cell == GPS_CELL
    assert found.resolved_coords == GPS
    assert found.evidence == []


async def test_gps_wins_over_a_landmark_resolving_elsewhere(rag: tuple[Rag, str]) -> None:
    state, url = rag
    state.answer(RESOLVED)
    found = await locate(report(GPS), RagClient(url))
    assert found.confidence is LocationConfidence.EXACT
    assert found.grid_cell == GPS_CELL != LANDMARK_CELL
    assert found.resolved_coords == GPS
    assert found.evidence == RESOLVED.evidence  # triage.md invariant 3: retrieval is for evidence


async def test_gps_keeps_every_chunk_of_an_ambiguous_answer(rag: tuple[Rag, str]) -> None:
    state, url = rag
    both = [chunk("Sisulu Street, Soweto", 0.81), chunk("Sisulu Street, Pretoria", 0.8)]
    state.answer(
        RetrievalResult(
            status=LocationConfidence.AMBIGUOUS, grid_cell=None, resolved_coords=None, evidence=both
        )
    )
    found = await locate(report(GPS), RagClient(url))
    assert found.confidence is LocationConfidence.EXACT
    assert found.grid_cell == GPS_CELL
    assert found.evidence == both


async def test_a_refused_connection_is_unknown() -> None:
    found = await locate(report(), RagClient("http://127.0.0.1:1"))
    assert found.confidence is LocationConfidence.UNKNOWN
    assert (found.grid_cell, found.resolved_coords, found.evidence) == (None, None, [])


async def test_a_refused_connection_still_gives_gps() -> None:
    found = await locate(report(GPS), RagClient("http://127.0.0.1:1"))
    assert (found.confidence, found.grid_cell, found.evidence) == (
        LocationConfidence.EXACT,
        GPS_CELL,
        [],
    )


async def test_a_500_is_unknown(rag: tuple[Rag, str]) -> None:
    state, url = rag
    state.status = 500
    state.answer(RESOLVED)  # a body that would resolve, behind a failing status
    found = await locate(report(), RagClient(url))
    assert found.confidence is LocationConfidence.UNKNOWN
    assert (found.grid_cell, found.resolved_coords, found.evidence) == (None, None, [])


@pytest.mark.parametrize(
    "body",
    [
        b"not json",
        b"{}",
        b'{"status": "EXACT", "grid_cell": "89bcc350e67ffff", "resolved_coords":'
        b' {"lat": -26.1, "lon": 28.0}, "evidence": []}',
        b'{"status": "RESOLVED", "grid_cell": null, "resolved_coords": null, "evidence": []}',
        b'{"status": "UNKNOWN", "grid_cell": "89bcc350e67ffff", "resolved_coords": null,'
        b' "evidence": []}',
    ],
)
async def test_a_body_that_is_not_a_retrieval_result_is_unknown(
    rag: tuple[Rag, str], body: bytes
) -> None:
    state, url = rag
    state.body = body
    found = await locate(report(), RagClient(url))
    assert found.confidence is LocationConfidence.UNKNOWN
    assert (found.grid_cell, found.resolved_coords, found.evidence) == (None, None, [])


async def test_an_unset_url_is_unreachable() -> None:
    found = await locate(report(), RagClient(None))
    assert found.confidence is LocationConfidence.UNKNOWN
    assert (found.grid_cell, found.resolved_coords, found.evidence) == (None, None, [])
    gps = await locate(report(GPS), RagClient(""))
    assert (gps.confidence, gps.grid_cell) == (LocationConfidence.EXACT, GPS_CELL)

"""GET /api/reports/{id} against a real Postgres (ingest.md sections 6.1 and 6.2)."""

from __future__ import annotations

import json
import uuid
from typing import Any
from uuid import UUID

import httpx

from conftest import Db
from gridlock_contracts.geo import cell_for
from gridlock_contracts.models import ReportDetail

LAT, LON = -26.2361, 27.9068
DESCRIPTION = "  Burst water main flooding the road outside the clinic  "
TRIAGE_FIELDS = (
    "tier",
    "reason",
    "grid_cell",
    "resolved_coords",
    "model_id",
    "prompt_version",
    "failure_reason",
    "evidence",
)


def _chunks() -> list[dict[str, Any]]:
    return [
        {
            "landmark_id": str(uuid.uuid4()),
            "text": "Soweto Clinic, Vilakazi St",
            "similarity": 0.91,
        },
        {"landmark_id": str(uuid.uuid4()), "text": "Soweto Clinic annex", "similarity": 0.88},
    ]


async def _submit(client: httpx.AsyncClient, **extra: Any) -> UUID:
    response = await client.post("/api/reports", json={"description": DESCRIPTION, **extra})
    assert response.status_code == 202
    report_id = UUID(response.json()["report_id"])
    assert report_id.version == 4  # random: an id nobody can walk through
    return report_id


async def _get(client: httpx.AsyncClient, report_id: UUID) -> ReportDetail:
    response = await client.get(f"/api/reports/{report_id}")
    assert response.status_code == 200
    return ReportDetail.model_validate(response.json())


def _insert_result(
    db: Db,
    report_id: UUID,
    *,
    confidence: str,
    tier: str | None = "URGENT",
    reason: str | None = "Water main burst",
    failure_reason: str | None = None,
    evidence: list[dict[str, Any]],
    resolved: bool = False,
) -> None:
    db.execute(
        """
        INSERT INTO triage_results (report_id, tier, reason, evidence, grid_cell, resolved_coords,
                                    location_confidence, model_id, prompt_version, failure_reason)
        VALUES (%s, %s, %s, %s::jsonb, %s,
                CASE WHEN %s THEN ST_SetSRID(ST_MakePoint(%s, %s), 4326)::geography END,
                %s, 'model-x', 'p1', %s)
        """,
        report_id,
        tier,
        reason,
        json.dumps(evidence),
        cell_for(LAT, LON) if resolved else None,
        resolved,
        LON,
        LAT,
        confidence,
        failure_reason,
    )


def _set_state(db: Db, report_id: UUID, state: str) -> None:
    db.execute("UPDATE reports SET state = %s WHERE id = %s", state, report_id)


def _assert_untriaged(detail: ReportDetail, state: str) -> None:
    assert detail.state.value == state
    for name in TRIAGE_FIELDS:
        assert getattr(detail, name) is None, name
    assert detail.location_confidence.value == "UNKNOWN"
    assert detail.corroboration_count == 1
    assert detail.incident_id is None


async def test_a_submitted_report_is_found_by_its_id(client: httpx.AsyncClient) -> None:
    report_id = await _submit(
        client,
        coords={"lat": LAT, "lon": LON},
        landmark="Soweto clinic",
        category_hint="water",
    )

    detail = await _get(client, report_id)

    assert detail.report_id == report_id
    assert detail.description == DESCRIPTION  # verbatim, spaces included
    assert detail.reported_coords is not None
    assert (detail.reported_coords.lat, detail.reported_coords.lon) == (LAT, LON)
    assert detail.reported_landmark == "Soweto clinic"
    assert detail.category_hint == "water"
    assert detail.received_at.tzinfo is not None
    _assert_untriaged(detail, "RECEIVED")


async def test_optional_fields_submitted_as_null_come_back_null(client: httpx.AsyncClient) -> None:
    report_id = await _submit(client, coords=None, landmark=None, category_hint=None)

    detail = await _get(client, report_id)

    assert detail.reported_coords is None
    assert detail.reported_landmark is None
    assert detail.category_hint is None
    _assert_untriaged(detail, "RECEIVED")


async def test_a_success_result_is_shown(client: httpx.AsyncClient, db: Db) -> None:
    report_id = await _submit(client, coords={"lat": LAT, "lon": LON})
    evidence = _chunks()
    _insert_result(db, report_id, confidence="EXACT", evidence=evidence, resolved=True)
    _set_state(db, report_id, "TRIAGED")

    detail = await _get(client, report_id)

    assert detail.state.value == "TRIAGED"
    assert detail.tier is not None and detail.tier.value == "URGENT"
    assert detail.reason == "Water main burst"
    assert detail.failure_reason is None
    assert detail.grid_cell == cell_for(LAT, LON)
    assert detail.location_confidence.value == "EXACT"
    assert detail.resolved_coords is not None
    assert (detail.resolved_coords.lat, detail.resolved_coords.lon) == (LAT, LON)
    assert detail.model_id == "model-x"
    assert detail.prompt_version == "p1"
    assert detail.evidence is not None
    assert [str(e.landmark_id) for e in detail.evidence] == [c["landmark_id"] for c in evidence]
    assert [e.text for e in detail.evidence] == [c["text"] for c in evidence]


async def test_a_failed_triage_shows_why(client: httpx.AsyncClient, db: Db) -> None:
    report_id = await _submit(client)
    _insert_result(
        db,
        report_id,
        confidence="UNKNOWN",
        tier=None,
        reason=None,
        failure_reason="model timed out",
        evidence=[],
    )
    _set_state(db, report_id, "NEEDS_REVIEW")

    detail = await _get(client, report_id)

    assert detail.state.value == "NEEDS_REVIEW"
    assert detail.failure_reason == "model timed out"
    assert detail.tier is None and detail.reason is None
    assert detail.evidence == []
    assert detail.model_id == "model-x"
    assert detail.location_confidence.value == "UNKNOWN"


async def test_a_failed_triage_keeps_the_evidence_it_retrieved(
    client: httpx.AsyncClient, db: Db
) -> None:
    report_id = await _submit(client)
    evidence = _chunks()
    _insert_result(
        db,
        report_id,
        confidence="AMBIGUOUS",
        tier=None,
        reason=None,
        failure_reason="model timed out",
        evidence=evidence,
    )
    _set_state(db, report_id, "NEEDS_REVIEW")

    detail = await _get(client, report_id)

    assert detail.failure_reason == "model timed out"
    assert detail.tier is None and detail.reason is None
    assert detail.evidence is not None
    assert [str(e.landmark_id) for e in detail.evidence] == [c["landmark_id"] for c in evidence]


async def test_acknowledged_after_triage_keeps_the_result(
    client: httpx.AsyncClient, db: Db
) -> None:
    report_id = await _submit(client, coords={"lat": LAT, "lon": LON})
    _insert_result(db, report_id, confidence="EXACT", evidence=_chunks(), resolved=True)
    _set_state(db, report_id, "TRIAGED")
    _set_state(db, report_id, "ACKNOWLEDGED")

    detail = await _get(client, report_id)

    assert detail.state.value == "ACKNOWLEDGED"
    assert detail.tier is not None and detail.tier.value == "URGENT"
    assert detail.model_id == "model-x"
    assert detail.evidence is not None and len(detail.evidence) == 2


async def test_an_ambiguous_location_has_no_cell_or_point(
    client: httpx.AsyncClient, db: Db
) -> None:
    report_id = await _submit(client)
    _insert_result(db, report_id, confidence="AMBIGUOUS", evidence=_chunks())
    _set_state(db, report_id, "TRIAGED")

    detail = await _get(client, report_id)

    assert detail.location_confidence.value == "AMBIGUOUS"
    assert detail.grid_cell is None
    assert detail.resolved_coords is None
    assert detail.evidence is not None and len(detail.evidence) == 2


async def test_acknowledged_before_triage_is_still_untriaged(
    client: httpx.AsyncClient, db: Db
) -> None:
    report_id = await _submit(client)
    _set_state(db, report_id, "ACKNOWLEDGED")

    _assert_untriaged(await _get(client, report_id), "ACKNOWLEDGED")


async def test_corroboration_counts_reports_of_the_incident(
    client: httpx.AsyncClient, db: Db
) -> None:
    ids = [await _submit(client) for _ in range(3)]
    incident_id = uuid.uuid4()
    db.execute(
        "INSERT INTO incidents (id, grid_cell, peak_tier, report_count, opened_at, last_report_at)"
        " VALUES (%s, %s, 'URGENT', 3, now(), now())",
        incident_id,
        cell_for(LAT, LON),
    )
    for report_id in ids:
        db.execute("UPDATE reports SET incident_id = %s WHERE id = %s", incident_id, report_id)

    detail = await _get(client, ids[0])

    assert detail.incident_id == incident_id
    assert detail.corroboration_count == 3


async def test_an_unknown_id_is_404(client: httpx.AsyncClient) -> None:
    await _submit(client)  # a real report exists; a different id must still miss

    response = await client.get(f"/api/reports/{uuid.uuid4()}")

    assert response.status_code == 404
    assert response.json() == {"detail": "report not found"}  # the route's own answer


async def test_a_malformed_id_is_422(client: httpx.AsyncClient) -> None:
    response = await client.get("/api/reports/not-a-uuid")
    assert response.status_code == 422

"""POST /api/reports/{id}/acknowledge and /api/incidents/{id}/acknowledge (ingest.md 5.1, 6.1)."""

from __future__ import annotations

import asyncio
import uuid
from datetime import UTC, datetime

import httpx
import psycopg
import pytest

from conftest import Db
from gridlock_contracts.geo import cell_for

ACK = "ACKNOWLEDGED"
REPORT_SQL = (
    "UPDATE reports SET state = 'ACKNOWLEDGED'"
    " WHERE id = %s AND state IN ('RECEIVED', 'TRIAGED', 'NEEDS_REVIEW') RETURNING state"
)


def seed_report(db: Db, state: str = "RECEIVED") -> uuid.UUID:
    report_id = uuid.uuid4()
    db.execute(
        "INSERT INTO reports (id, description, state, received_at)"
        " VALUES (%s, 'Water main burst', 'RECEIVED', now())",
        report_id,
    )
    if state == "TRIAGED":
        db.execute(
            "INSERT INTO triage_results (report_id, tier, reason, location_confidence,"
            " model_id, prompt_version) VALUES (%s, 'URGENT', 'flooding', 'UNKNOWN', 'm', 'v1')",
            report_id,
        )
        db.execute("UPDATE reports SET state = 'TRIAGED' WHERE id = %s", report_id)
    elif state == "NEEDS_REVIEW":
        db.execute(
            "INSERT INTO triage_results (report_id, failure_reason, location_confidence,"
            " model_id, prompt_version) VALUES (%s, 'model timed out', 'UNKNOWN', 'm', 'v1')",
            report_id,
        )
        db.execute("UPDATE reports SET state = 'NEEDS_REVIEW' WHERE id = %s", report_id)
    elif state in ("ACKNOWLEDGED", "RESOLVED"):
        db.execute("UPDATE reports SET state = 'ACKNOWLEDGED' WHERE id = %s", report_id)
        if state == "RESOLVED":
            db.execute("UPDATE reports SET state = 'RESOLVED' WHERE id = %s", report_id)
    return report_id


def state_of(db: Db, report_id: uuid.UUID) -> str:
    row = db.one("SELECT state::text FROM reports WHERE id = %s", report_id)
    assert row is not None
    return str(row[0])


def seed_incident(db: Db, report_ids: list[uuid.UUID]) -> uuid.UUID:
    incident_id = uuid.uuid4()
    now = datetime.now(UTC)
    db.execute(
        "INSERT INTO incidents (id, grid_cell, peak_tier, report_count, opened_at, last_report_at)"
        " VALUES (%s, %s, 'URGENT', %s, %s, %s)",
        incident_id,
        cell_for(-26.2361, 27.9068),
        len(report_ids),
        now,
        now,
    )
    for report_id in report_ids:
        db.execute("UPDATE reports SET incident_id = %s WHERE id = %s", incident_id, report_id)
    return incident_id


@pytest.mark.parametrize("state", ["RECEIVED", "TRIAGED", "NEEDS_REVIEW"])
async def test_an_open_report_is_acknowledged(
    client: httpx.AsyncClient, db: Db, state: str
) -> None:
    report_id = seed_report(db, state)
    response = await client.post(f"/api/reports/{report_id}/acknowledge")
    assert response.status_code == 200
    assert response.json() == {"state": ACK}
    assert state_of(db, report_id) == ACK


@pytest.mark.parametrize("state", ["ACKNOWLEDGED", "RESOLVED"])
async def test_a_closed_report_is_409_and_unchanged(
    client: httpx.AsyncClient, db: Db, state: str
) -> None:
    report_id = seed_report(db, state)
    response = await client.post(f"/api/reports/{report_id}/acknowledge")
    assert response.status_code == 409
    assert state_of(db, report_id) == state


async def test_unknown_report_is_404_and_malformed_id_is_422(client: httpx.AsyncClient) -> None:
    assert (await client.post(f"/api/reports/{uuid.uuid4()}/acknowledge")).status_code == 404
    assert (await client.post("/api/reports/not-a-uuid/acknowledge")).status_code == 422


async def test_two_concurrent_calls_one_wins(client: httpx.AsyncClient, db: Db) -> None:
    report_id = seed_report(db)
    results = await asyncio.gather(
        *(client.post(f"/api/reports/{report_id}/acknowledge") for _ in range(2))
    )
    assert sorted(r.status_code for r in results) == [200, 409]
    assert state_of(db, report_id) == ACK


async def test_two_connections_racing_the_guarded_statement_one_wins(
    client: httpx.AsyncClient, db: Db
) -> None:
    """The ASGI client may serialise; two real connections cannot."""
    report_id = seed_report(db)

    async def take(barrier: asyncio.Barrier) -> bool:
        async with await psycopg.AsyncConnection.connect(db.dsn) as conn:
            await barrier.wait()
            cursor = await conn.execute(REPORT_SQL, (report_id,))  # type: ignore[arg-type]
            return await cursor.fetchone() is not None

    barrier = asyncio.Barrier(2)
    won = await asyncio.gather(take(barrier), take(barrier))
    assert sorted(won) == [False, True]
    assert (await client.post(f"/api/reports/{report_id}/acknowledge")).status_code == 409


async def test_incident_acknowledge_takes_every_open_report(
    client: httpx.AsyncClient, db: Db
) -> None:
    open_ids = [seed_report(db, s) for s in ("RECEIVED", "TRIAGED", "NEEDS_REVIEW")]
    already = seed_report(db)
    other = seed_report(db)
    incident_id = seed_incident(db, [*open_ids, already])
    db.execute("UPDATE reports SET state = 'ACKNOWLEDGED' WHERE id = %s", already)

    response = await client.post(f"/api/incidents/{incident_id}/acknowledge")
    assert response.status_code == 200
    body = response.json()
    assert body["state"] == ACK
    assert sorted(body["report_ids"]) == sorted(str(i) for i in open_ids)
    assert all(state_of(db, i) == ACK for i in open_ids)
    assert state_of(db, other) == "RECEIVED"

    assert (await client.post(f"/api/incidents/{incident_id}/acknowledge")).status_code == 409


async def test_unknown_incident_is_404_and_malformed_is_422(client: httpx.AsyncClient) -> None:
    assert (await client.post(f"/api/incidents/{uuid.uuid4()}/acknowledge")).status_code == 404
    assert (await client.post("/api/incidents/nope/acknowledge")).status_code == 422


async def test_triage_result_after_acknowledge_keeps_the_state(
    client: httpx.AsyncClient, db: Db
) -> None:
    report_id = seed_report(db)
    assert (await client.post(f"/api/reports/{report_id}/acknowledge")).status_code == 200
    db.execute(
        "INSERT INTO triage_results (report_id, tier, reason, location_confidence,"
        " model_id, prompt_version) VALUES (%s, 'URGENT', 'flooding', 'UNKNOWN', 'm', 'v1')",
        report_id,
    )
    db.execute(
        "UPDATE reports SET state = 'TRIAGED' WHERE id = %s AND state = 'RECEIVED'", report_id
    )
    assert state_of(db, report_id) == ACK
    assert db.one("SELECT count(*) FROM triage_results WHERE report_id = %s", report_id) == (1,)

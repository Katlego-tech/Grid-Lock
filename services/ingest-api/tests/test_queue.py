"""GET /api/queue against a real Postgres (ingest.md sections 6.1-6.3 and 9 items 6, 7, 9).

Reports are seeded with SQL, honestly: inserted RECEIVED with an explicit past received_at,
then moved through the lifecycle the database's triggers enforce (a triage_results row first,
then the state change). Nothing here writes a stored corroboration count; there is none.
"""

from __future__ import annotations

import uuid
from datetime import UTC, datetime, timedelta

import httpx
import psycopg
import pytest

from conftest import Db
from gridlock_contracts.geo import cell_for
from gridlock_contracts.models import QueueItem, QueueResponse

LAT, LON = -26.2361, 27.9068
CELL = cell_for(LAT, LON)


def uid(n: int) -> uuid.UUID:
    return uuid.UUID(int=n)


class Seed:
    """One transaction's worth of seeded rows; `T0` is the clock every age is measured from."""

    def __init__(self, conn: psycopg.Connection) -> None:
        self.conn = conn
        self.t0 = datetime.now(UTC)

    def _insert(self, report_id: uuid.UUID, age_s: float) -> None:
        self.conn.execute(
            "INSERT INTO reports (id, description, state, received_at)"
            " VALUES (%s, %s, 'RECEIVED', %s)",
            (report_id, f"description {report_id}", self.t0 - timedelta(seconds=age_s)),
        )

    def incident(self, incident_id: uuid.UUID, peak_tier: str = "URGENT") -> uuid.UUID:
        self.conn.execute(
            "INSERT INTO incidents (id, grid_cell, peak_tier, report_count, opened_at,"
            " last_report_at) VALUES (%s, %s, %s, 1, now(), now())",
            (incident_id, CELL, peak_tier),
        )
        return incident_id

    def _link(self, report_id: uuid.UUID, incident_id: uuid.UUID | None) -> None:
        if incident_id is not None:
            self.conn.execute(
                "UPDATE reports SET incident_id = %s WHERE id = %s", (incident_id, report_id)
            )

    def received(self, report_id: uuid.UUID, age_s: float) -> uuid.UUID:
        self._insert(report_id, age_s)
        return report_id

    def triaged(
        self,
        report_id: uuid.UUID,
        tier: str,
        age_s: float,
        incident_id: uuid.UUID | None = None,
        *,
        located: bool = False,
    ) -> uuid.UUID:
        self._insert(report_id, age_s)
        self.conn.execute(
            "INSERT INTO triage_results (report_id, tier, reason, model_id, prompt_version,"
            " location_confidence, grid_cell) VALUES (%s, %s, %s, 'm', 'p1', %s, %s)",
            (
                report_id,
                tier,
                f"reason {tier}",
                "EXACT" if located else "UNKNOWN",
                CELL if located else None,
            ),
        )
        self.conn.execute("UPDATE reports SET state = 'TRIAGED' WHERE id = %s", (report_id,))
        self._link(report_id, incident_id)
        return report_id

    def failed(self, report_id: uuid.UUID, age_s: float, reason: str) -> uuid.UUID:
        self._insert(report_id, age_s)
        self.conn.execute(
            "INSERT INTO triage_results (report_id, failure_reason, model_id, prompt_version,"
            " location_confidence) VALUES (%s, %s, 'm', 'p1', 'UNKNOWN')",
            (report_id, reason),
        )
        self.conn.execute("UPDATE reports SET state = 'NEEDS_REVIEW' WHERE id = %s", (report_id,))
        return report_id

    def acknowledge(self, report_id: uuid.UUID) -> None:
        self.conn.execute("UPDATE reports SET state = 'ACKNOWLEDGED' WHERE id = %s", (report_id,))


async def get_queue(client: httpx.AsyncClient, **params: object) -> list[QueueItem]:
    response = await client.get("/api/queue", params={k: str(v) for k, v in params.items()})
    assert response.status_code == 200, response.text
    return QueueResponse.model_validate(response.json()).items


def ids(items: list[QueueItem]) -> list[uuid.UUID]:
    return [i.report_id for i in items]


async def test_us5_critical_then_urgent_with_more_corroboration_then_older_urgent(
    client: httpx.AsyncClient, db: Db
) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident)
        urgent_older = s.triaged(uid(1), "URGENT", 600)  # URGENT, corroboration 1, oldest
        u3a = s.triaged(uid(2), "URGENT", 300, incident)
        u3b = s.triaged(uid(3), "URGENT", 200, incident)
        u3c = s.triaged(uid(4), "URGENT", 100, incident)
        critical = s.triaged(uid(5), "CRITICAL_DISPATCH", 10)  # newest

    items = await get_queue(client)

    assert ids(items) == [critical, u3a, u3b, u3c, urgent_older]
    assert [i.corroboration_count for i in items] == [1, 3, 3, 3, 1]
    assert items[0].tier == "CRITICAL_DISPATCH"


async def test_tier_outranks_corroboration(client: httpx.AsyncClient, db: Db) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident, "ADVISORY")
        big = [s.triaged(uid(n), "ADVISORY", 500 - n, incident) for n in (1, 2, 3)]
        monitor_big = s.incident(uid(901), "MONITOR")
        mon = [s.triaged(uid(n), "MONITOR", 900 - n, monitor_big) for n in (11, 12, 13, 14)]
        urgent = s.triaged(uid(21), "URGENT", 1)

    assert ids(await get_queue(client)) == [urgent, *big, *mon]


async def test_corroboration_outranks_age(client: httpx.AsyncClient, db: Db) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident)
        old_single = s.triaged(uid(1), "URGENT", 900)
        pair = [
            s.triaged(uid(2), "URGENT", 20, incident),
            s.triaged(uid(3), "URGENT", 10, incident),
        ]

    assert ids(await get_queue(client)) == [*pair, old_single]


async def test_age_outranks_group_id(client: httpx.AsyncClient, db: Db) -> None:
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        newer_low_id = s.triaged(uid(1), "URGENT", 100)
        older_high_id = s.triaged(uid(9), "URGENT", 200)

    assert ids(await get_queue(client)) == [older_high_id, newer_low_id]


async def test_group_id_is_the_last_tiebreak(client: httpx.AsyncClient, db: Db) -> None:
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        high = s.triaged(uid(9), "URGENT", 100)  # same tier, count and received_at
        low = s.triaged(uid(1), "URGENT", 100)

    assert ids(await get_queue(client)) == [low, high]


async def test_incident_ranks_by_its_highest_tier_and_stays_contiguous(
    client: httpx.AsyncClient, db: Db
) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident)
        advisory = s.triaged(uid(1), "ADVISORY", 800, incident)  # older, lower tier
        urgent = s.triaged(uid(2), "URGENT", 100, incident)
        other_urgent = s.triaged(uid(3), "URGENT", 700)  # a singleton, older than the incident
        other_advisory = s.triaged(uid(4), "ADVISORY", 900)

    items = await get_queue(client)

    # The incident (count 2) ranks URGENT, above the singleton URGENT (count 1), its URGENT
    # report first even though the ADVISORY one is older, and nothing is interleaved.
    assert ids(items) == [urgent, advisory, other_urgent, other_advisory]
    assert [i.incident_id for i in items[:2]] == [incident, incident]
    assert ids(await get_queue(client, limit=1)) == [urgent, advisory]
    assert ids(await get_queue(client, limit=2)) == [urgent, advisory, other_urgent]


async def test_within_a_group_equal_tiers_go_oldest_first(
    client: httpx.AsyncClient, db: Db
) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident)
        newer = s.triaged(uid(1), "URGENT", 10, incident)
        older = s.triaged(uid(2), "URGENT", 50, incident)

    assert ids(await get_queue(client)) == [older, newer]


async def test_corroboration_counts_every_report_of_the_incident_and_is_1_without_one(
    client: httpx.AsyncClient, db: Db
) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident)
        shown = s.triaged(uid(1), "URGENT", 100, incident)
        taken = s.triaged(uid(2), "URGENT", 90, incident)
        review = s.failed(uid(3), 80, "model unavailable")
        conn.execute("UPDATE reports SET incident_id = %s WHERE id = %s", (incident, review))
        s.acknowledge(taken)
        alone = s.triaged(uid(4), "ADVISORY", 70)

    items = await get_queue(client)

    by_id = {i.report_id: i for i in items}
    assert set(by_id) == {shown, alone}  # the acknowledged one is in neither group
    assert by_id[shown].corroboration_count == 3  # all reports of the incident, whatever state
    assert by_id[alone].corroboration_count == 1
    assert by_id[alone].incident_id is None
    assert [i.corroboration_count for i in await get_queue(client, state="needs_review")] == [3]


async def test_a_triaged_item_carries_its_triage_fields(client: httpx.AsyncClient, db: Db) -> None:
    with psycopg.connect(db.dsn) as conn:
        report = Seed(conn).triaged(uid(1), "URGENT", 100, located=True)

    (item,) = await get_queue(client)

    assert item.report_id == report
    assert item.tier == "URGENT"
    assert item.reason == "reason URGENT"
    assert item.grid_cell == CELL
    assert item.location_confidence == "EXACT"
    assert item.state == "TRIAGED"
    assert item.failure_reason is None
    assert item.description == f"description {report}"


async def test_a_received_report_over_5s_old_needs_review_as_not_yet_triaged(
    client: httpx.AsyncClient, db: Db
) -> None:
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        stale = s.received(uid(1), 6)
        s.received(uid(2), 2)  # still inside the budget: in neither group

    assert await get_queue(client) == []
    (item,) = await get_queue(client, state="needs_review")
    assert item.report_id == stale
    assert item.state == "RECEIVED"
    assert item.failure_reason == "not yet triaged"
    assert item.tier is None
    assert item.reason is None
    assert item.location_confidence == "UNKNOWN"
    assert item.grid_cell is None
    assert item.corroboration_count == 1


async def test_needs_review_shows_the_failure_reason_oldest_first_and_is_not_grouped(
    client: httpx.AsyncClient, db: Db
) -> None:
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        newer = s.failed(uid(1), 100, "model returned malformed JSON")
        older = s.failed(uid(2), 300, "model unavailable")
        stale = s.received(uid(3), 200)
        s.triaged(uid(4), "CRITICAL_DISPATCH", 400)  # active, not needs_review

    items = await get_queue(client, state="needs_review")

    assert ids(items) == [older, stale, newer]
    assert [i.failure_reason for i in items] == [
        "model unavailable",
        "not yet triaged",
        "model returned malformed JSON",
    ]
    assert all(i.tier is None and i.reason is None for i in items)
    assert [i.report_id for i in await get_queue(client, state="needs_review", limit=1)] == [older]


async def test_acknowledged_reports_are_in_neither_group(client: httpx.AsyncClient, db: Db) -> None:
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.acknowledge(s.received(uid(1), 60))
        s.acknowledge(s.triaged(uid(2), "URGENT", 60))
        s.acknowledge(s.failed(uid(3), 60, "model unavailable"))

    assert await get_queue(client) == []
    assert await get_queue(client, state="needs_review") == []


async def test_limit_counts_groups_not_reports(client: httpx.AsyncClient, db: Db) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident)
        trio = [s.triaged(uid(n), "URGENT", 100 + n, incident) for n in (1, 2, 3)]
        single = s.triaged(uid(4), "ADVISORY", 10)

    assert ids(await get_queue(client, limit=1)) == trio[::-1]
    assert ids(await get_queue(client, limit=2)) == [*trio[::-1], single]


@pytest.mark.parametrize(
    "params",
    [{"state": "bogus"}, {"limit": 0}, {"limit": 201}, {"limit": "many"}, {"state": ""}],
)
async def test_bad_parameters_are_422(client: httpx.AsyncClient, params: dict[str, object]) -> None:
    response = await client.get("/api/queue", params={k: str(v) for k, v in params.items()})
    assert response.status_code == 422


@pytest.mark.parametrize("limit", [1, 200])
async def test_the_limit_bounds_are_accepted(client: httpx.AsyncClient, limit: int) -> None:
    assert await get_queue(client, limit=limit) == []


async def test_defaults_are_active_and_50_groups(client: httpx.AsyncClient, db: Db) -> None:
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        for n in range(1, 53):
            s.triaged(uid(n), "URGENT", 1000 - n)
        s.failed(uid(100), 500, "model unavailable")  # needs_review, not in the default

    items = await get_queue(client)

    assert ids(items) == [uid(n) for n in range(1, 51)]  # the 50 oldest, in order
    assert all(i.state == "TRIAGED" for i in items)


async def test_an_acknowledged_member_no_longer_lifts_its_incident_but_still_counts(
    client: httpx.AsyncClient, db: Db
) -> None:
    incident = uid(900)
    with psycopg.connect(db.dsn) as conn:
        s = Seed(conn)
        s.incident(incident, "CRITICAL_DISPATCH")
        taken = s.triaged(uid(1), "CRITICAL_DISPATCH", 300, incident)
        s.acknowledge(taken)
        advisory = s.triaged(uid(2), "ADVISORY", 200, incident)
        urgent = s.triaged(uid(3), "URGENT", 100)

    items = await get_queue(client)

    # The incident ranks by its open reports only: ADVISORY, below the singleton URGENT.
    assert ids(items) == [urgent, advisory]
    assert items[1].corroboration_count == 2  # the acknowledged member still counts

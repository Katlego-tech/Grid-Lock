"""The triage engine's SQL: one transaction writes a result and moves the report.

docs/design/triage.md section 4, domain-model.md section 3. The result row goes in first (the
database's trigger refuses TRIAGED or NEEDS_REVIEW without it), then the guarded
`UPDATE reports SET state = :new WHERE id = :id AND state = 'RECEIVED'`. If that update
matches nothing because a responder acknowledged the report first (triage.md section 3,
invariant 6), the result is still stored and the state stays as it is. A report that does not
exist fails at the insert (foreign key), and the transaction is rolled back.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Self
from uuid import UUID

from psycopg import AsyncConnection
from psycopg.rows import TupleRow
from psycopg.types.json import Jsonb
from psycopg_pool import AsyncConnectionPool

from gridlock_contracts.enums import LocationConfidence, ReportState, Tier
from gridlock_contracts.models import Coordinates, EvidenceChunk


@dataclass(frozen=True)
class TriageRecord:
    """A TriageResult in one of its two shapes: a tier and reason, or a failure_reason."""

    report_id: UUID
    model_id: str
    prompt_version: str
    location_confidence: LocationConfidence
    triaged_at: datetime
    tier: Tier | None = None
    reason: str | None = None
    failure_reason: str | None = None
    evidence: list[EvidenceChunk] = field(default_factory=lambda: [])
    grid_cell: str | None = None
    resolved_coords: Coordinates | None = None

    @property
    def new_state(self) -> ReportState:
        return ReportState.TRIAGED if self.tier is not None else ReportState.NEEDS_REVIEW


_INSERT = """
    INSERT INTO triage_results (report_id, tier, reason, evidence, location_confidence,
                                model_id, prompt_version, triaged_at, failure_reason,
                                grid_cell, resolved_coords)
    VALUES (%(report_id)s, %(tier)s::tier, %(reason)s, %(evidence)s,
            %(location_confidence)s::location_confidence, %(model_id)s, %(prompt_version)s,
            %(triaged_at)s, %(failure_reason)s, %(grid_cell)s,
            CASE WHEN %(lon)s::float8 IS NULL THEN NULL
                 ELSE ST_SetSRID(ST_MakePoint(%(lon)s::float8, %(lat)s::float8), 4326)::geography
            END)
"""

_FIND = """
    SELECT tier, reason, evidence, location_confidence, model_id, prompt_version, triaged_at,
           failure_reason, grid_cell,
           ST_Y(resolved_coords::geometry), ST_X(resolved_coords::geometry)
      FROM triage_results WHERE report_id = %s
"""

_MOVE = """
    UPDATE reports SET state = %(new_state)s::report_state
     WHERE id = %(report_id)s AND state = 'RECEIVED'
"""


class Repository:
    def __init__(self, pool: AsyncConnectionPool[AsyncConnection[TupleRow]]) -> None:
        self._pool = pool

    @classmethod
    async def open(cls, database_url: str, *, max_size: int = 4, timeout: float = 10.0) -> Self:
        pool: AsyncConnectionPool[AsyncConnection[TupleRow]] = AsyncConnectionPool(
            database_url,
            min_size=1,
            max_size=max_size,
            kwargs={"connect_timeout": 5},
            timeout=timeout,
            open=False,
        )
        await pool.open(wait=True, timeout=30)
        return cls(pool)

    async def close(self) -> None:
        await self._pool.close()

    async def record(self, result: TriageRecord) -> bool:
        """Write the result and move the report, in one transaction, or raise.

        Returns whether the report moved; False means it was no longer RECEIVED (acknowledged
        first), and the result was stored anyway."""
        async with self._pool.connection() as conn, conn.transaction():
            await conn.execute(
                _INSERT,
                {
                    "report_id": result.report_id,
                    "tier": result.tier.value if result.tier else None,
                    "reason": result.reason,
                    "evidence": Jsonb([c.model_dump(mode="json") for c in result.evidence]),
                    "location_confidence": result.location_confidence.value,
                    "model_id": result.model_id,
                    "prompt_version": result.prompt_version,
                    "triaged_at": result.triaged_at,
                    "failure_reason": result.failure_reason,
                    "grid_cell": result.grid_cell,
                    "lat": result.resolved_coords.lat if result.resolved_coords else None,
                    "lon": result.resolved_coords.lon if result.resolved_coords else None,
                },
            )
            moved = await conn.execute(
                _MOVE, {"new_state": result.new_state.value, "report_id": result.report_id}
            )
            return moved.rowcount == 1

    async def find(self, report_id: UUID) -> TriageRecord | None:
        """The stored result for `report_id`, or None. Redelivery's idempotency check."""
        async with self._pool.connection() as conn:
            cursor = await conn.execute(_FIND, (report_id,))
            row = await cursor.fetchone()
        if row is None:
            return None
        tier, reason, evidence, confidence, model_id, version, at, failure, cell, lat, lon = row
        return TriageRecord(
            report_id=report_id,
            model_id=model_id,
            prompt_version=version,
            location_confidence=LocationConfidence(confidence),
            triaged_at=at.astimezone(UTC),
            tier=Tier(tier) if tier is not None else None,
            reason=reason,
            failure_reason=failure,
            evidence=[EvidenceChunk.model_validate(chunk) for chunk in evidence],
            grid_cell=cell,
            resolved_coords=Coordinates(lat=lat, lon=lon) if lat is not None else None,
        )

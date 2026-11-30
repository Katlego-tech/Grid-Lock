"""Where a report is: decided by rules, never by the model (triage.md section 3, invariant 3).

GPS coordinates make it EXACT and the cell comes from `cell_for`. Otherwise the answer is
rag-index's RetrievalResult, copied as it came. When rag-index does not answer, the report is
UNKNOWN with no cell, no coordinates and no evidence. Retrieval runs even when there is GPS,
for its evidence only: it cannot move the report.
"""

from __future__ import annotations

from dataclasses import dataclass, field

from gridlock_contracts.enums import LocationConfidence
from gridlock_contracts.geo import cell_for
from gridlock_contracts.messages import ReportReceived
from gridlock_contracts.models import Coordinates, EvidenceChunk
from gridlock_triage.rag_client import RagClient


@dataclass(frozen=True)
class Location:
    confidence: LocationConfidence
    grid_cell: str | None = None
    resolved_coords: Coordinates | None = None
    evidence: list[EvidenceChunk] = field(default_factory=lambda: [])


async def locate(message: ReportReceived, rag: RagClient) -> Location:
    result = await rag.retrieve(message.description, message.reported_landmark)
    evidence = result.evidence if result is not None else []
    coords = message.reported_coords
    if coords is not None:
        return Location(
            LocationConfidence.EXACT,
            grid_cell=cell_for(coords.lat, coords.lon),
            resolved_coords=coords,
            evidence=evidence,
        )
    if result is None:
        return Location(LocationConfidence.UNKNOWN)
    return Location(result.status, result.grid_cell, result.resolved_coords, result.evidence)

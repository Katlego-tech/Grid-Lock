"""The value types and HTTP payloads of docs/design/domain-model.md sections 3 and 6.

Every model refuses a field it does not declare (extra="forbid"): a misspelt field raises
rather than being dropped, so two services cannot silently disagree about a payload. The
location rules -- an AMBIGUOUS or UNKNOWN location carries no cell and no coordinates --
are checked here as well as in the database, so a bad payload fails where it is built,
not three hops later.
"""

from __future__ import annotations

from typing import Annotated, Literal
from uuid import UUID

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field, model_validator

from gridlock_contracts import geo
from gridlock_contracts.enums import LocationConfidence, ReportState, Tier


class ContractModel(BaseModel):
    """Base for every contract: unknown fields and non-finite numbers are refused.

    A field with a default is still always present in what a model sends, so its JSON
    Schema marks it required: a TypeScript client never has to guess it might be missing.
    """

    model_config = ConfigDict(
        extra="forbid", allow_inf_nan=False, json_schema_serialization_defaults_required=True
    )


def _canonical_cell(value: str) -> str:
    if not geo.is_cell(value):
        raise ValueError(f"{value!r} is not a lowercase H3 resolution-9 cell")
    return value


def _not_blank(value: str) -> str:
    if not value.strip():
        raise ValueError("must contain more than whitespace")
    return value  # the original, unstripped: text a person wrote is evidence


GridCell = Annotated[str, AfterValidator(_canonical_cell)]
"""An H3 resolution-9 cell, as gridlock_contracts.geo.cell_for returns it."""

NonBlankText = Annotated[str, AfterValidator(_not_blank)]

UNRESOLVED = frozenset({LocationConfidence.AMBIGUOUS, LocationConfidence.UNKNOWN})
"""Location outcomes that must carry neither a cell nor coordinates (domain-model section 3)."""


def refuse_unresolved_location(confidence: LocationConfidence, **location: object) -> None:
    """Raise if an AMBIGUOUS or UNKNOWN outcome carries any of the named location fields."""
    if confidence in UNRESOLVED:
        present = [name for name, value in location.items() if value is not None]
        if present:
            raise ValueError(
                f"{', '.join(present)} must be null when the location is {confidence.value}: "
                "an unresolved location is never given a place"
            )


def require_location(confidence: LocationConfidence, **location: object) -> None:
    """Raise if an EXACT or RESOLVED outcome is missing any of the named location fields."""
    missing = [name for name, value in location.items() if value is None]
    if missing:
        raise ValueError(
            f"{', '.join(missing)} is required when the location is {confidence.value}"
        )


class Coordinates(ContractModel):
    """A WGS84 point. Off-globe values are refused here: PostGIS would quietly move them."""

    lat: float = Field(..., ge=-90, le=90)
    lon: float = Field(..., ge=-180, le=180)


class EvidenceChunk(ContractModel):
    """One retrieved landmark chunk, exactly as the model saw it (rag.md invariant 7)."""

    landmark_id: UUID
    text: NonBlankText
    similarity: float


class RetrievalResult(ContractModel):
    """rag-index's answer to POST /internal/rag/retrieve (rag.md sections 3 and 7)."""

    status: LocationConfidence  # RESOLVED | AMBIGUOUS | UNKNOWN — never EXACT (rag never sees GPS)
    grid_cell: GridCell | None  # non-null only when status == RESOLVED
    resolved_coords: Coordinates | None  # non-null only when status == RESOLVED
    evidence: list[EvidenceChunk]  # [] when UNKNOWN; every competing match when AMBIGUOUS

    @model_validator(mode="after")
    def _follows_the_decision_rule(self) -> RetrievalResult:
        if self.status is LocationConfidence.EXACT:
            raise ValueError("rag-index never returns EXACT: it never sees device GPS")
        location = {"grid_cell": self.grid_cell, "resolved_coords": self.resolved_coords}
        refuse_unresolved_location(self.status, **location)
        if self.status is LocationConfidence.RESOLVED:
            require_location(self.status, **location)
            if not self.evidence:
                raise ValueError("evidence must hold the match that resolved the location")
        if self.status is LocationConfidence.UNKNOWN and self.evidence:
            raise ValueError("evidence must be empty when nothing matched (UNKNOWN)")
        return self


class QueueItem(ContractModel):
    """Exactly what the console renders; no extra fields, no fewer (domain-model section 6)."""

    report_id: UUID
    incident_id: UUID | None  # groups the console's cards; None = a group of one
    tier: Tier | None  # None when not yet triaged, or triage failed
    reason: str | None  # None when not yet triaged, or triage failed
    corroboration_count: int = Field(..., ge=1)  # derived: COUNT of reports sharing incident_id
    grid_cell: GridCell | None
    location_confidence: LocationConfidence  # UNKNOWN when not yet triaged
    state: ReportState
    received_at: AwareDatetime
    description: str  # verbatim
    failure_reason: str | None  # triage failure, or "not yet triaged" for a stale RECEIVED

    @model_validator(mode="after")
    def _never_places_an_unresolved_report(self) -> QueueItem:
        refuse_unresolved_location(self.location_confidence, grid_cell=self.grid_cell)
        return self


class ReportCreateRequest(ContractModel):
    """The POST /api/reports body (ingest.md section 6.2); optional fields stay optional."""

    description: NonBlankText = Field(..., min_length=1, max_length=2000)
    coords: Coordinates | None = None
    landmark: str | None = Field(None, max_length=200)
    category_hint: str | None = Field(None, max_length=100)


class ReportCreateResponse(ContractModel):
    """The 202 body of POST /api/reports, and its Idempotency-Key replay (ingest.md section 6.2)."""

    report_id: UUID
    received_at: AwareDatetime


class QueueResponse(ContractModel):
    """The 200 body of GET /api/queue (ingest.md section 6.2)."""

    items: list[QueueItem]


class ReportDetail(QueueItem):
    """The 200 body of GET /api/reports/{id} (ingest.md section 6.2): responder-facing.

    Every QueueItem field plus seven. "Untriaged" means no triage result exists (also for a
    report acknowledged before triage): then tier, reason, grid_cell, resolved_coords,
    model_id, prompt_version, failure_reason and evidence are null, and location_confidence
    is UNKNOWN, derived as in the queue rather than stored. Once a result exists, evidence is
    the stored array -- [] if nothing was retrieved, failed triages included.
    """

    reported_coords: Coordinates | None
    reported_landmark: str | None
    category_hint: str | None
    evidence: list[EvidenceChunk] | None
    resolved_coords: Coordinates | None
    model_id: NonBlankText | None
    prompt_version: NonBlankText | None

    @model_validator(mode="after")
    def _is_triaged_or_not_never_half(self) -> ReportDetail:
        result = (self.model_id, self.prompt_version, self.evidence)
        if any(value is None for value in result) and any(v is not None for v in result):
            raise ValueError(
                "model_id, prompt_version and evidence are all set (a triage result exists) "
                "or all null (none does)"
            )
        if self.model_id is None:
            triage = {
                "tier": self.tier,
                "reason": self.reason,
                "grid_cell": self.grid_cell,
                "resolved_coords": self.resolved_coords,
                "failure_reason": self.failure_reason,
            }
            present = [name for name, value in triage.items() if value is not None]
            if present or self.location_confidence is not LocationConfidence.UNKNOWN:
                raise ValueError(
                    "with no triage result, every triage field is null and location_confidence "
                    f"is UNKNOWN; got {', '.join(present) or self.location_confidence.value}"
                )
        else:
            # 0001_init.sql triage_success_xor_failure: tier + reason, or failure_reason.
            success = self.tier is not None and self.reason is not None
            failure = self.tier is None and self.reason is None
            if not (success and self.failure_reason is None) and not (
                failure and self.failure_reason is not None
            ):
                raise ValueError(
                    "a triage result is a success (tier and reason) or a failure "
                    "(failure_reason), never both or neither"
                )
        refuse_unresolved_location(self.location_confidence, resolved_coords=self.resolved_coords)
        return self


class ReportAcknowledgeResponse(ContractModel):
    """The 200 body of POST /api/reports/{id}/acknowledge (domain-model section 6)."""

    state: Literal[ReportState.ACKNOWLEDGED]


class IncidentAcknowledgeResponse(ContractModel):
    """The 200 body of POST /api/incidents/{id}/acknowledge (domain-model section 6)."""

    state: Literal[ReportState.ACKNOWLEDGED]
    report_ids: list[UUID]

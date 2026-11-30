"""gridlock_contracts against docs/design/domain-model.md section 6 (and rag.md section 7).

Every payload round-trips through JSON unchanged, an unknown or misspelt field is refused
rather than dropped, and the location rules that keep an invented place out of the system
hold in the models themselves -- not only in the database behind them.
"""

from __future__ import annotations

import json
import math
import re
import uuid
from datetime import UTC, datetime
from typing import Any

import pytest
from pydantic import BaseModel, ValidationError

from gridlock_contracts import geo, messages
from gridlock_contracts.enums import LocationConfidence, ReportState, Tier
from gridlock_contracts.models import (
    Coordinates,
    EvidenceChunk,
    IncidentAcknowledgeResponse,
    QueueItem,
    QueueResponse,
    ReportAcknowledgeResponse,
    ReportCreateRequest,
    ReportCreateResponse,
    ReportDetail,
    RetrievalResult,
)

# The issue's reference point: Vilakazi Street, Orlando West.
LAT, LON = -26.2361, 27.9068
CELL = "89bcc3cc96bffff"
RECEIVED_AT = datetime(2026, 9, 29, 12, 0, tzinfo=UTC)
TRIAGED_AT = datetime(2026, 9, 29, 12, 0, 3, tzinfo=UTC)


def _chunk(**overrides: Any) -> dict[str, Any]:
    chunk: dict[str, Any] = {
        "landmark_id": str(uuid.uuid4()),
        "text": "Spar Vilakazi (Vilakazi Spar) — supermarket, Vilakazi Street, Orlando West",
        "similarity": 0.81,
    }
    chunk.update(overrides)
    return chunk


def _queue_item(**overrides: Any) -> dict[str, Any]:
    item: dict[str, Any] = {
        "report_id": str(uuid.uuid4()),
        "incident_id": None,
        "tier": "URGENT",
        "reason": "Reporter describes a break-in in progress at the Spar on Vilakazi.",
        "corroboration_count": 1,
        "grid_cell": CELL,
        "location_confidence": "RESOLVED",
        "state": "TRIAGED",
        "received_at": "2026-09-29T12:00:00Z",
        "description": "break-in at the Spar on Vilakazi",
        "failure_reason": None,
    }
    item.update(overrides)
    return item


# Each payload in section 6, as a JSON-shaped dict that is valid.
VALID: dict[type[BaseModel], dict[str, Any]] = {
    Coordinates: {"lat": LAT, "lon": LON},
    EvidenceChunk: _chunk(),
    RetrievalResult: {
        "status": "RESOLVED",
        "grid_cell": CELL,
        "resolved_coords": {"lat": LAT, "lon": LON},
        "evidence": [_chunk()],
    },
    QueueItem: _queue_item(),
    ReportCreateRequest: {
        "description": "break-in at the Spar on Vilakazi",
        "coords": {"lat": LAT, "lon": LON},
        "landmark": "Vilakazi Spar",
        "category_hint": "crime",
    },
    ReportCreateResponse: {
        "report_id": str(uuid.uuid4()),
        "received_at": "2026-09-29T12:00:00.000000Z",
    },
    QueueResponse: {"items": [_queue_item(), _queue_item(incident_id=str(uuid.uuid4()))]},
    ReportDetail: {
        **_queue_item(),
        "reported_coords": None,
        "reported_landmark": "Vilakazi Spar",
        "category_hint": None,
        "evidence": [_chunk()],
        "resolved_coords": {"lat": LAT, "lon": LON},
        "model_id": "a-model",
        "prompt_version": "triage-v1",
    },
    ReportAcknowledgeResponse: {"state": "ACKNOWLEDGED"},
    IncidentAcknowledgeResponse: {
        "state": "ACKNOWLEDGED",
        "report_ids": [str(uuid.uuid4()), str(uuid.uuid4())],
    },
    messages.ReportReceived: {
        "report_id": str(uuid.uuid4()),
        "description": "break-in at the Spar on Vilakazi",
        "reported_coords": {"lat": LAT, "lon": LON},
        "reported_landmark": None,
        "category_hint": None,
        "received_at": "2026-09-29T12:00:00.000000Z",
    },
    messages.ReportTriaged: {
        "report_id": str(uuid.uuid4()),
        "tier": "URGENT",
        "grid_cell": CELL,
        "resolved_coords": {"lat": LAT, "lon": LON},
        "location_confidence": "RESOLVED",
        "triaged_at": "2026-09-29T12:00:03.000000Z",
    },
    messages.ReportNeedsReview: {
        "report_id": str(uuid.uuid4()),
        "failure_reason": "invalid model output: HIGH",
        "triaged_at": "2026-09-29T12:00:03.000000Z",
    },
    messages.IncidentUpdated: {
        "incident_id": str(uuid.uuid4()),
        "grid_cell": CELL,
        "report_count": 3,
        "peak_tier": "URGENT",
    },
}
MODELS = list(VALID)


# --- enums --------------------------------------------------------------------------------


def test_the_enums_are_exactly_section_6_in_order() -> None:
    assert [t.value for t in Tier] == ["MONITOR", "ADVISORY", "URGENT", "CRITICAL_DISPATCH"]
    assert [s.value for s in ReportState] == [
        "RECEIVED",
        "TRIAGED",
        "NEEDS_REVIEW",
        "ACKNOWLEDGED",
        "RESOLVED",
    ]
    assert [c.value for c in LocationConfidence] == ["EXACT", "RESOLVED", "AMBIGUOUS", "UNKNOWN"]


@pytest.mark.parametrize("raw", ["HIGH", "URGENT!", "urgent", "", "CRITICAL"])
def test_a_tier_outside_the_four_is_refused_never_coerced(raw: str) -> None:
    with pytest.raises(ValueError):
        Tier(raw)
    with pytest.raises(ValidationError):
        QueueItem.model_validate(_queue_item(tier=raw))


# --- every payload ------------------------------------------------------------------------


@pytest.mark.parametrize("model", MODELS, ids=lambda m: m.__name__)
def test_each_payload_round_trips_through_json_unchanged(model: type[BaseModel]) -> None:
    parsed = model.model_validate(VALID[model])
    again = model.model_validate_json(parsed.model_dump_json())
    assert again == parsed
    assert json.loads(again.model_dump_json()) == json.loads(parsed.model_dump_json())


@pytest.mark.parametrize("model", MODELS, ids=lambda m: m.__name__)
def test_an_unknown_field_is_refused_not_dropped(model: type[BaseModel]) -> None:
    with pytest.raises(ValidationError, match=r"extra_forbidden|Extra inputs"):
        model.model_validate({**VALID[model], "priority": "high"})


@pytest.mark.parametrize("model", MODELS, ids=lambda m: m.__name__)
def test_a_misspelt_field_is_refused_not_dropped(model: type[BaseModel]) -> None:
    valid = VALID[model]
    first = next(iter(valid))
    typo = {(f"{k}s" if k == first else k): v for k, v in valid.items()}
    with pytest.raises(ValidationError):
        model.model_validate(typo)


# --- coordinates and cells ----------------------------------------------------------------


def test_cell_for_is_h3_resolution_9_as_lowercase_hex() -> None:
    assert geo.cell_for(LAT, LON) == CELL


@pytest.mark.parametrize(
    ("lat", "lon"),
    [(91.0, 0.0), (-95.0, 28.0), (0.0, 181.0), (0.0, -180.5), (math.nan, 0.0), (0.0, math.inf)],
)
def test_cell_for_refuses_a_point_that_is_not_on_the_globe(lat: float, lon: float) -> None:
    """h3 itself returns a real-looking cell for lat 91 or -95 -- an invented location."""
    with pytest.raises(ValueError):
        geo.cell_for(lat, lon)


@pytest.mark.parametrize(
    "coords",
    [
        {"lat": 91, "lon": 0},
        {"lat": -90.0001, "lon": 0},
        {"lat": 0, "lon": 180.5},
        {"lat": "NaN", "lon": 0},
        {"lat": 0, "lon": "Infinity"},
        {"lat": LAT},
    ],
)
def test_coordinates_off_the_globe_are_refused(coords: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        Coordinates.model_validate(coords)


def test_coordinates_on_the_edges_of_the_globe_are_accepted() -> None:
    Coordinates(lat=90, lon=180)
    Coordinates(lat=-90, lon=-180)


@pytest.mark.parametrize(
    "cell",
    [
        "89BCC3CC96BFFFF",  # h3 accepts upper case; the column it is grouped by must not
        "8abcc3cc96bffff",  # a real cell, wrong resolution
        "89bcc3cc96bfff",  # truncated
        " 89bcc3cc96bffff",
        "Orlando West",
        "",
    ],
)
def test_a_grid_cell_must_be_a_lowercase_h3_res9_cell(cell: str) -> None:
    assert not geo.is_cell(cell)
    with pytest.raises(ValidationError):
        messages.IncidentUpdated.model_validate(
            {**VALID[messages.IncidentUpdated], "grid_cell": cell}
        )


# --- evidence -----------------------------------------------------------------------------


@pytest.mark.parametrize(
    "chunk",
    [
        _chunk(text=""),
        _chunk(text="   "),
        _chunk(landmark_id="spar-vilakazi"),
        _chunk(similarity="NaN"),
    ],
)
def test_malformed_evidence_is_refused(chunk: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        EvidenceChunk.model_validate(chunk)


# --- RetrievalResult: rag.md invariants 1-3 -----------------------------------------------


def test_retrieval_never_reports_exact() -> None:
    """rag-index never sees GPS; EXACT is decided by triage-engine."""
    with pytest.raises(ValidationError, match="EXACT"):
        RetrievalResult.model_validate({**VALID[RetrievalResult], "status": "EXACT"})


@pytest.mark.parametrize("status", ["AMBIGUOUS", "UNKNOWN"])
@pytest.mark.parametrize("field", ["grid_cell", "resolved_coords"])
def test_an_unresolved_retrieval_carries_no_location(status: str, field: str) -> None:
    payload: dict[str, Any] = {
        "status": status,
        "grid_cell": None,
        "resolved_coords": None,
        "evidence": [_chunk(), _chunk()] if status == "AMBIGUOUS" else [],
    }
    RetrievalResult.model_validate(payload)
    located = {**payload, field: VALID[RetrievalResult][field]}
    with pytest.raises(ValidationError, match=field):
        RetrievalResult.model_validate(located)


@pytest.mark.parametrize("field", ["grid_cell", "resolved_coords"])
def test_a_resolved_retrieval_carries_its_location(field: str) -> None:
    with pytest.raises(ValidationError, match=field):
        RetrievalResult.model_validate({**VALID[RetrievalResult], field: None})


def test_a_resolved_retrieval_shows_the_match_that_placed_it() -> None:
    with pytest.raises(ValidationError, match="evidence"):
        RetrievalResult.model_validate({**VALID[RetrievalResult], "evidence": []})


def test_an_unknown_retrieval_has_no_evidence() -> None:
    with pytest.raises(ValidationError, match="evidence"):
        RetrievalResult.model_validate(
            {
                "status": "UNKNOWN",
                "grid_cell": None,
                "resolved_coords": None,
                "evidence": [_chunk()],
            }
        )


def test_an_ambiguous_retrieval_keeps_every_candidate_in_order() -> None:
    first, second = _chunk(similarity=0.78), _chunk(similarity=0.76)
    result = RetrievalResult.model_validate(
        {
            "status": "AMBIGUOUS",
            "grid_cell": None,
            "resolved_coords": None,
            "evidence": [first, second],
        }
    )
    assert [str(c.landmark_id) for c in result.evidence] == [
        first["landmark_id"],
        second["landmark_id"],
    ]


# --- QueueItem ----------------------------------------------------------------------------


def test_queue_item_has_exactly_the_section_6_fields() -> None:
    assert list(QueueItem.model_fields) == [
        "report_id",
        "incident_id",
        "tier",
        "reason",
        "corroboration_count",
        "grid_cell",
        "location_confidence",
        "state",
        "received_at",
        "description",
        "failure_reason",
    ]


@pytest.mark.parametrize("count", [0, -1])
def test_corroboration_count_is_at_least_one(count: int) -> None:
    with pytest.raises(ValidationError, match="corroboration_count"):
        QueueItem.model_validate(_queue_item(corroboration_count=count))


@pytest.mark.parametrize("confidence", ["AMBIGUOUS", "UNKNOWN"])
def test_a_queue_item_with_an_unresolved_location_carries_no_cell(confidence: str) -> None:
    with pytest.raises(ValidationError, match="grid_cell"):
        QueueItem.model_validate(_queue_item(location_confidence=confidence))


def test_a_stale_received_report_is_a_valid_queue_item() -> None:
    item = QueueItem.model_validate(
        _queue_item(
            tier=None,
            reason=None,
            grid_cell=None,
            location_confidence="UNKNOWN",
            state="RECEIVED",
            failure_reason="not yet triaged",
        )
    )
    assert item.tier is None and item.state is ReportState.RECEIVED


def test_the_description_is_kept_verbatim() -> None:
    raw = "  Two men  jumped the wall at no. 12\n— white Polo, no plates  "
    assert QueueItem.model_validate(_queue_item(description=raw)).description == raw


def test_a_timestamp_without_a_timezone_is_refused() -> None:
    with pytest.raises(ValidationError, match="received_at"):
        QueueItem.model_validate(_queue_item(received_at="2026-09-29T12:00:00"))


# --- HTTP bodies: domain-model section 6 (ingest.md section 6.2) ---------------------------


def _request(**overrides: Any) -> dict[str, Any]:
    return {**VALID[ReportCreateRequest], **overrides}


@pytest.mark.parametrize("description", ["", " ", "   ", "\n\t ", "\u00a0\u2003", "x" * 2001])
def test_a_report_description_that_is_blank_or_oversize_is_refused(description: str) -> None:
    with pytest.raises(ValidationError, match="description"):
        ReportCreateRequest.model_validate(_request(description=description))


def test_a_2000_character_description_is_accepted() -> None:
    assert (
        len(ReportCreateRequest.model_validate(_request(description="x" * 2000)).description)
        == 2000
    )


def test_the_report_description_is_kept_unstripped() -> None:
    raw = "  Two men  jumped the wall at no. 12\n  "
    request = ReportCreateRequest.model_validate(_request(description=raw))
    assert request.description == raw
    assert json.loads(request.model_dump_json())["description"] == raw


def test_a_request_with_only_a_description_is_valid() -> None:
    request = ReportCreateRequest.model_validate({"description": "power line down"})
    assert request.coords is None
    assert request.landmark is None
    assert request.category_hint is None


def test_the_request_fields_are_exactly_the_ones_the_docs_state() -> None:
    assert list(ReportCreateRequest.model_fields) == [
        "description",
        "coords",
        "landmark",
        "category_hint",
    ]


@pytest.mark.parametrize(
    ("field", "limit"),
    [("landmark", 200), ("category_hint", 100)],
)
def test_landmark_and_category_hint_stop_at_their_limit(field: str, limit: int) -> None:
    ReportCreateRequest.model_validate(_request(**{field: "x" * limit}))
    with pytest.raises(ValidationError, match=field):
        ReportCreateRequest.model_validate(_request(**{field: "x" * (limit + 1)}))


@pytest.mark.parametrize("coords", [{"lat": 91, "lon": 0}, {"lat": 0, "lon": -180.5}, {"lat": LAT}])
def test_request_coordinates_off_the_globe_are_refused(coords: dict[str, Any]) -> None:
    with pytest.raises(ValidationError, match="coords"):
        ReportCreateRequest.model_validate(_request(coords=coords))


def test_a_create_response_needs_a_timezone_and_a_uuid() -> None:
    valid = VALID[ReportCreateResponse]
    with pytest.raises(ValidationError, match="received_at"):
        ReportCreateResponse.model_validate({**valid, "received_at": "2026-09-29T12:00:00"})
    with pytest.raises(ValidationError, match="report_id"):
        ReportCreateResponse.model_validate({**valid, "report_id": "not-a-uuid"})


@pytest.mark.parametrize("model", [ReportAcknowledgeResponse, IncidentAcknowledgeResponse])
@pytest.mark.parametrize("state", ["TRIAGED", "RESOLVED", "RECEIVED", "acknowledged", "", None])
def test_an_acknowledge_response_states_nothing_but_acknowledged(
    model: type[BaseModel], state: str | None
) -> None:
    with pytest.raises(ValidationError, match="state"):
        model.model_validate({**VALID[model], "state": state})


@pytest.mark.parametrize("model", [ReportAcknowledgeResponse, IncidentAcknowledgeResponse])
def test_an_acknowledge_response_always_says_acknowledged_on_the_wire(
    model: type[BaseModel],
) -> None:
    parsed = model.model_validate(VALID[model])
    assert json.loads(parsed.model_dump_json())["state"] == "ACKNOWLEDGED"


def test_an_incident_acknowledge_response_lists_uuids() -> None:
    parsed = IncidentAcknowledgeResponse.model_validate(VALID[IncidentAcknowledgeResponse])
    assert all(isinstance(r, uuid.UUID) for r in parsed.report_ids)
    with pytest.raises(ValidationError, match="report_ids"):
        IncidentAcknowledgeResponse.model_validate(
            {**VALID[IncidentAcknowledgeResponse], "report_ids": ["spar-vilakazi"]}
        )
    with pytest.raises(ValidationError, match="report_ids"):
        IncidentAcknowledgeResponse.model_validate({"state": "ACKNOWLEDGED"})


def test_a_queue_response_holds_real_queue_items() -> None:
    parsed = QueueResponse.model_validate(VALID[QueueResponse])
    assert all(isinstance(item, QueueItem) for item in parsed.items)
    assert QueueResponse.model_validate({"items": []}).items == []


def test_a_queue_response_refuses_an_item_that_places_an_unknown_location() -> None:
    bad = _queue_item(location_confidence="UNKNOWN")  # still carries CELL
    with pytest.raises(ValidationError, match="grid_cell"):
        QueueResponse.model_validate({"items": [bad]})


def _untriaged_detail(**overrides: Any) -> dict[str, Any]:
    # No triage_results row: every triage field null, location_confidence the derived UNKNOWN.
    detail: dict[str, Any] = {
        **_queue_item(
            tier=None,
            reason=None,
            grid_cell=None,
            location_confidence="UNKNOWN",
            state="RECEIVED",
            failure_reason=None,
        ),
        "reported_coords": {"lat": LAT, "lon": LON},
        "reported_landmark": None,
        "category_hint": None,
        "evidence": None,
        "resolved_coords": None,
        "model_id": None,
        "prompt_version": None,
    }
    detail.update(overrides)
    return detail


def test_report_detail_is_the_queue_item_fields_plus_the_seven_the_docs_state() -> None:
    extra = {
        "reported_coords",
        "reported_landmark",
        "category_hint",
        "evidence",
        "resolved_coords",
        "model_id",
        "prompt_version",
    }
    assert set(ReportDetail.model_fields) == set(QueueItem.model_fields) | extra


def test_an_untriaged_report_detail_has_every_triage_field_null() -> None:
    parsed = ReportDetail.model_validate(_untriaged_detail())
    assert parsed.evidence is None and parsed.model_id is None and parsed.prompt_version is None
    assert parsed.location_confidence is LocationConfidence.UNKNOWN


def test_an_acknowledged_before_triage_report_detail_is_still_untriaged() -> None:
    assert ReportDetail.model_validate(_untriaged_detail(state="ACKNOWLEDGED")).tier is None


def test_a_failed_triage_keeps_whatever_evidence_it_retrieved() -> None:
    failed: dict[str, Any] = {
        **_untriaged_detail(state="NEEDS_REVIEW", failure_reason="model timed out"),
        "evidence": [],
        "model_id": "a-model",
        "prompt_version": "triage-v1",
    }
    assert ReportDetail.model_validate(failed).evidence == []
    with_chunk = {**failed, "evidence": [_chunk()]}
    assert len(ReportDetail.model_validate(with_chunk).evidence or []) == 1


@pytest.mark.parametrize(
    "overrides",
    [
        {"model_id": "a-model"},  # one of the pair without the other
        {"prompt_version": "triage-v1"},
        {"model_id": "a-model", "prompt_version": "triage-v1"},  # a result, but no evidence
        {"evidence": []},  # evidence without a result
        {"model_id": " ", "prompt_version": "triage-v1", "evidence": []},  # blank id
    ],
)
def test_a_report_detail_is_either_triaged_or_not_never_half(overrides: dict[str, Any]) -> None:
    with pytest.raises(ValidationError):
        ReportDetail.model_validate(_untriaged_detail(**overrides))


@pytest.mark.parametrize(
    "overrides",
    [
        {"tier": "URGENT", "reason": "a reason"},
        {"location_confidence": "RESOLVED", "grid_cell": CELL},
        {"failure_reason": "not yet triaged"},
        {"resolved_coords": {"lat": LAT, "lon": LON}, "location_confidence": "EXACT"},
    ],
)
def test_an_untriaged_report_detail_carries_no_triage_field(overrides: dict[str, Any]) -> None:
    with pytest.raises(ValidationError, match="no triage result"):
        ReportDetail.model_validate(_untriaged_detail(**overrides))


def _triaged(**overrides: Any) -> dict[str, Any]:
    return {**VALID[ReportDetail], **overrides}


def test_a_triaged_report_detail_may_have_retrieved_nothing() -> None:
    assert ReportDetail.model_validate(_triaged(evidence=[])).evidence == []


@pytest.mark.parametrize(
    "overrides",
    [
        {"failure_reason": "model timed out"},  # success and failure at once
        {"tier": None, "reason": None},  # neither
        {"tier": None},  # half a success
    ],
)
def test_a_triage_result_is_a_success_or_a_failure_never_both(overrides: dict[str, Any]) -> None:
    # 0001_init.sql triage_success_xor_failure
    with pytest.raises(ValidationError, match="success"):
        ReportDetail.model_validate(_triaged(**overrides))


@pytest.mark.parametrize("confidence", ["AMBIGUOUS", "UNKNOWN"])
def test_an_unresolved_report_detail_carries_no_resolved_coordinates(confidence: str) -> None:
    detail = {
        **VALID[ReportDetail],
        "location_confidence": confidence,
        "grid_cell": None,
        "resolved_coords": {"lat": LAT, "lon": LON},
    }
    with pytest.raises(ValidationError, match="resolved_coords"):
        ReportDetail.model_validate(detail)


# --- messages: routing and the report.triaged location rule --------------------------------


def test_each_routing_key_names_its_payload() -> None:
    assert messages.EXCHANGE == "gridlock"
    assert {key: model.__name__ for key, model in messages.PAYLOADS.items()} == {
        "report.received": "ReportReceived",
        "report.triaged": "ReportTriaged",
        "report.needs_review": "ReportNeedsReview",
        "incident.updated": "IncidentUpdated",
    }


@pytest.mark.parametrize(
    "model",
    [m for m in MODELS if m in messages.PAYLOADS.values()],
    ids=lambda m: m.__name__,
)
def test_encode_then_decode_returns_the_same_message(model: type[messages.Message]) -> None:
    message = model.model_validate(VALID[model])
    routing_key, body = messages.encode(message)
    assert routing_key == model.routing_key
    assert messages.decode(routing_key, body) == message


def test_the_wire_body_is_the_payload_itself_with_no_wrapper() -> None:
    message = messages.ReportNeedsReview.model_validate(VALID[messages.ReportNeedsReview])
    _key, body = messages.encode(message)
    assert set(json.loads(body)) == {"report_id", "failure_reason", "triaged_at"}


def test_decode_refuses_an_unknown_routing_key() -> None:
    with pytest.raises(KeyError, match=re.escape("report.recieved")):
        messages.decode("report.recieved", b"{}")


def test_decode_refuses_a_body_sent_under_the_wrong_key() -> None:
    _key, body = messages.encode(
        messages.ReportNeedsReview.model_validate(VALID[messages.ReportNeedsReview])
    )
    with pytest.raises(ValidationError):
        messages.decode("report.triaged", body)


@pytest.mark.parametrize("confidence", ["AMBIGUOUS", "UNKNOWN"])
@pytest.mark.parametrize("field", ["grid_cell", "resolved_coords"])
def test_a_triaged_message_never_invents_a_location(confidence: str, field: str) -> None:
    payload = {
        **VALID[messages.ReportTriaged],
        "location_confidence": confidence,
        "grid_cell": None,
        "resolved_coords": None,
    }
    messages.ReportTriaged.model_validate(payload)
    with pytest.raises(ValidationError, match=field):
        messages.ReportTriaged.model_validate(
            {**payload, field: VALID[messages.ReportTriaged][field]}
        )


@pytest.mark.parametrize("confidence", ["EXACT", "RESOLVED"])
@pytest.mark.parametrize("field", ["grid_cell", "resolved_coords"])
def test_a_located_triaged_message_carries_its_location(confidence: str, field: str) -> None:
    payload = {**VALID[messages.ReportTriaged], "location_confidence": confidence, field: None}
    with pytest.raises(ValidationError, match=field):
        messages.ReportTriaged.model_validate(payload)


def test_a_received_message_without_coordinates_is_valid() -> None:
    message = messages.ReportReceived.model_validate(
        {**VALID[messages.ReportReceived], "reported_coords": None}
    )
    assert message.reported_coords is None
    assert json.loads(message.model_dump_json())["reported_coords"] is None


@pytest.mark.parametrize("description", ["", "   ", "x" * 2001])
def test_a_received_message_carries_a_real_description(description: str) -> None:
    with pytest.raises(ValidationError, match="description"):
        messages.ReportReceived.model_validate(
            {**VALID[messages.ReportReceived], "description": description}
        )


def test_timestamps_survive_the_wire_as_utc() -> None:
    message = messages.ReportTriaged.model_validate(VALID[messages.ReportTriaged])
    assert message.triaged_at == TRIAGED_AT
    received = messages.ReportReceived.model_validate(VALID[messages.ReportReceived])
    assert received.received_at == RECEIVED_AT

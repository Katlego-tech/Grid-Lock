"""POST /api/reports (domain-model.md section 6, ingest.md sections 4.1 and 6)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Request
from starlette.status import HTTP_202_ACCEPTED, HTTP_404_NOT_FOUND, HTTP_409_CONFLICT

from gridlock_contracts.enums import ReportState
from gridlock_contracts.messages import ReportReceived, encode
from gridlock_contracts.models import (
    ReportAcknowledgeResponse,
    ReportCreateRequest,
    ReportCreateResponse,
)
from gridlock_ingest import outbox, repository

router = APIRouter()


@router.post("/api/reports", status_code=HTTP_202_ACCEPTED)
async def create_report(payload: ReportCreateRequest, request: Request) -> ReportCreateResponse:
    services = request.app.state.services
    # Server-made, once, and carried unchanged into the row, the message and the response.
    event = ReportReceived(
        report_id=uuid.uuid4(),
        description=payload.description,  # verbatim
        reported_coords=payload.coords,
        reported_landmark=payload.landmark,
        category_hint=payload.category_hint,
        received_at=datetime.now(UTC),
    )
    routing_key, body = encode(event)
    outbox_id = uuid.uuid4()

    # If this fails the request errors: nothing was acknowledged, so nothing is promised.
    await repository.insert_report_with_outbox(
        services.pool,
        outbox_id=outbox_id,
        event=event,
        body=body,
        statement_timeout_ms=services.settings.statement_timeout_ms,
        pool_timeout=services.settings.pool_timeout,
    )

    # Committed. From here the answer is 202 whatever the broker does.
    await outbox.publish_now(
        services.pool,
        services.publisher,
        services.settings,
        outbox_id=outbox_id,
        routing_key=routing_key,
        body=body,
    )
    return ReportCreateResponse(report_id=event.report_id, received_at=event.received_at)


@router.post("/api/reports/{report_id}/acknowledge")
async def acknowledge_report(report_id: uuid.UUID, request: Request) -> ReportAcknowledgeResponse:
    services = request.app.state.services
    taken = await repository.acknowledge_report(
        services.pool,
        report_id,
        statement_timeout_ms=services.settings.statement_timeout_ms,
        pool_timeout=services.settings.pool_timeout,
    )
    if taken is None:
        raise HTTPException(HTTP_404_NOT_FOUND, "no such report")
    if not taken:
        raise HTTPException(HTTP_409_CONFLICT, "report is already acknowledged or resolved")
    return ReportAcknowledgeResponse(state=ReportState.ACKNOWLEDGED)

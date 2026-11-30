"""POST /api/reports (domain-model.md section 6, ingest.md sections 4.1 and 6)."""

from __future__ import annotations

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, HTTPException, Request
from starlette.status import HTTP_202_ACCEPTED, HTTP_404_NOT_FOUND

from gridlock_contracts.messages import ReportReceived, encode
from gridlock_contracts.models import ReportCreateRequest, ReportCreateResponse, ReportDetail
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


@router.get("/api/reports/{report_id}")
async def get_report(report_id: uuid.UUID, request: Request) -> ReportDetail:
    services = request.app.state.services
    row = await repository.get_report_detail(
        services.pool,
        report_id,
        statement_timeout_ms=services.settings.statement_timeout_ms,
        pool_timeout=services.settings.pool_timeout,
    )
    if row is None:
        raise HTTPException(status_code=HTTP_404_NOT_FOUND, detail="report not found")
    return ReportDetail.model_validate(row)

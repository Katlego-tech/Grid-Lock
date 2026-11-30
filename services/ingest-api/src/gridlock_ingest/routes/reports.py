"""POST /api/reports (domain-model.md section 6, ingest.md sections 4.1 and 6)."""

from __future__ import annotations

import re
import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Header, HTTPException, Request
from starlette.status import HTTP_202_ACCEPTED, HTTP_422_UNPROCESSABLE_CONTENT

from gridlock_contracts.messages import ReportReceived, encode
from gridlock_contracts.models import ReportCreateRequest, ReportCreateResponse
from gridlock_ingest import outbox, repository

router = APIRouter()

_UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)


def _idempotency_key(raw: str | None) -> uuid.UUID | None:
    """The header as a UUID (any version, any case); None when absent. Anything else is a 422."""
    if raw is None:
        return None
    if not _UUID.fullmatch(raw):
        raise HTTPException(HTTP_422_UNPROCESSABLE_CONTENT, "Idempotency-Key must be a UUID")
    return uuid.UUID(raw)


@router.post("/api/reports", status_code=HTTP_202_ACCEPTED)
async def create_report(
    payload: ReportCreateRequest,
    request: Request,
    idempotency_key: str | None = Header(default=None),
) -> ReportCreateResponse:
    key = _idempotency_key(idempotency_key)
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
    outcome = await repository.insert_report_with_outbox(
        services.pool,
        outbox_id=outbox_id,
        event=event,
        body=body,
        statement_timeout_ms=services.settings.statement_timeout_ms,
        pool_timeout=services.settings.pool_timeout,
        idempotency_key=key,
    )

    if isinstance(outcome, repository.Replay):
        # The key has a report: no outbox row, no publish, no broker call (ingest.md section 4.3).
        if not outcome.same_body:
            raise HTTPException(
                HTTP_422_UNPROCESSABLE_CONTENT, "Idempotency-Key was used with a different body"
            )
        return ReportCreateResponse(report_id=outcome.report_id, received_at=outcome.received_at)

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

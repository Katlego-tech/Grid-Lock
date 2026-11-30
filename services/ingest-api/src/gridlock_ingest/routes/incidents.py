"""POST /api/incidents/{id}/acknowledge (ingest.md sections 5.1 and 6.1)."""

from __future__ import annotations

import uuid

from fastapi import APIRouter, HTTPException, Request
from starlette.status import HTTP_404_NOT_FOUND, HTTP_409_CONFLICT

from gridlock_contracts.enums import ReportState
from gridlock_contracts.models import IncidentAcknowledgeResponse
from gridlock_ingest import repository

router = APIRouter()


@router.post("/api/incidents/{incident_id}/acknowledge")
async def acknowledge_incident(
    incident_id: uuid.UUID, request: Request
) -> IncidentAcknowledgeResponse:
    services = request.app.state.services
    ids = await repository.acknowledge_incident(
        services.pool,
        incident_id,
        statement_timeout_ms=services.settings.statement_timeout_ms,
        pool_timeout=services.settings.pool_timeout,
    )
    if ids is None:
        raise HTTPException(HTTP_404_NOT_FOUND, "no such incident")
    if not ids:
        raise HTTPException(HTTP_409_CONFLICT, "no open report in this incident")
    return IncidentAcknowledgeResponse(state=ReportState.ACKNOWLEDGED, report_ids=ids)

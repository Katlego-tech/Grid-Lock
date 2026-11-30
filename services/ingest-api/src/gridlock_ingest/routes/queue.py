"""GET /api/queue (domain-model.md section 6 "Queue grouping", ingest.md sections 6.1-6.3).

The order and grouping come out of the SQL; the console renders them as they arrive."""

from __future__ import annotations

from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request

from gridlock_contracts.models import QueueResponse
from gridlock_ingest import repository

router = APIRouter()

# Not a contract: a query parameter, so it stays in ingest-api (ingest.md section 6.2).
QueueState = Literal["active", "needs_review"]


@router.get("/api/queue")
async def get_queue(
    request: Request,
    state: QueueState = "active",
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
) -> QueueResponse:
    services = request.app.state.services
    pool, pool_timeout = services.pool, services.settings.pool_timeout
    if state == "active":
        items = await repository.active_queue(pool, limit, pool_timeout)
    else:
        items = await repository.needs_review_queue(pool, limit, pool_timeout)
    return QueueResponse(items=items)

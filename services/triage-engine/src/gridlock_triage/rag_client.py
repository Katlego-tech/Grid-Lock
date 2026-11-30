"""The rag-index client: POST /internal/rag/retrieve with a 300 ms budget.

docs/design/triage.md sections 3 and 4, domain-model.md section 6. Every way this can go wrong
(no URL, refused connection, timeout, non-200, a body that is not a RetrievalResult) comes back
as None: the caller treats "rag-index did not answer" as one case, never as an error.
"""

from __future__ import annotations

import asyncio
import logging

import httpx
from pydantic import ValidationError

from gridlock_contracts.models import RetrievalResult

RETRIEVE_PATH = "/internal/rag/retrieve"
RETRIEVE_TIMEOUT = 0.3  # seconds, triage.md invariant 4

logger = logging.getLogger(__name__)


class RagClient:
    def __init__(self, base_url: str | None, timeout: float = RETRIEVE_TIMEOUT) -> None:
        self.base_url = (base_url or "").strip().rstrip("/")
        self.timeout = timeout

    async def retrieve(
        self, description: str, reported_landmark: str | None
    ) -> RetrievalResult | None:
        """rag-index's RetrievalResult, or None when it is unset, unreachable, slow or wrong."""
        if not self.base_url:
            return None
        payload = {"description": description, "reported_landmark": reported_landmark}
        try:
            # One deadline for the whole exchange: httpx's own timeouts apply per phase.
            async with asyncio.timeout(self.timeout), httpx.AsyncClient() as client:
                response = await client.post(self.base_url + RETRIEVE_PATH, json=payload)
            if response.status_code != 200:
                logger.warning("rag-index answered HTTP %s", response.status_code)
                return None
            return RetrievalResult.model_validate_json(response.content)
        except TimeoutError:
            logger.warning("rag-index did not answer within %ss", self.timeout)
        except httpx.HTTPError as exc:
            logger.warning("rag-index unreachable: %s", type(exc).__name__)
        except (ValidationError, ValueError) as exc:
            logger.warning("rag-index sent an invalid RetrievalResult: %s", type(exc).__name__)
        return None

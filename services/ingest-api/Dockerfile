# ingest-api: POST /api/reports, the outbox, the publisher.
#
# Build context is the repository root (docker-compose.yml sets it), because the service is a
# member of the uv workspace and installs from the one lockfile, uv.lock, the same versions the
# tests ran against. Base and uv are pinned by digest; bump them deliberately.
#   docker build -f services/ingest-api/Dockerfile .
FROM ghcr.io/astral-sh/uv:0.11.32@sha256:df4cae8f3a96d175e2e5f992e597550000edbe78fdc2594d5cd8de1a217f504c AS uv

FROM python:3.13-slim@sha256:168d3a5d10f2152f8e8d77b6843ac82c22a846cfefeef7afdf9aa630404e82a7

COPY --from=uv /uv /usr/local/bin/uv

ENV UV_PROJECT_ENVIRONMENT=/opt/venv \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PATH="/opt/venv/bin:$PATH"

WORKDIR /app

# uv reads every workspace member's manifest; only ingest-api and its contracts are installed.
COPY pyproject.toml uv.lock ./
COPY infra/pyproject.toml infra/pyproject.toml
COPY services/triage-engine/pyproject.toml services/triage-engine/pyproject.toml
COPY packages/contracts packages/contracts
COPY services/ingest-api services/ingest-api

RUN uv sync --frozen --no-dev --no-editable --package gridlock-ingest

RUN useradd --system --uid 10001 --no-create-home ingest
USER ingest

EXPOSE 8000
CMD ["uvicorn", "gridlock_ingest.app:app", "--host", "0.0.0.0", "--port", "8000"]

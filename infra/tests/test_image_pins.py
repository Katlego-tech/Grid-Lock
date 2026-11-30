"""Every image docker compose pulls is pinned by digest, and the suite tests the same images.

A tag such as `rabbitmq:4.1-management` moves when upstream publishes a patch, so two
machines running the same commit can get different brokers. The Postgres image is built
from infra/postgres/Dockerfile, whose base is pinned by digest there; everything pulled
is pinned here.
"""

from __future__ import annotations

import re
from pathlib import Path

import conftest

COMPOSE = Path(__file__).resolve().parents[2] / "docker-compose.yml"
LOCAL_BUILD = "gridlock/"  # images compose builds from this repo, never pulls


def _images() -> list[str]:
    text = COMPOSE.read_text(encoding="utf-8")
    return re.findall(r"^\s+image:\s*(\S+)", text, flags=re.M)


def test_compose_names_images() -> None:
    assert _images(), "no image: lines found in docker-compose.yml"


def test_every_pulled_image_is_pinned_by_digest() -> None:
    loose = [
        image
        for image in _images()
        if not image.startswith(LOCAL_BUILD) and not re.search(r"@sha256:[0-9a-f]{64}$", image)
    ]
    assert not loose, f"pulled images without a digest pin: {loose}"


def test_the_suite_runs_the_broker_compose_runs() -> None:
    assert conftest.RABBITMQ_IMAGE in _images()

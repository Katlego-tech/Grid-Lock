"""Every Python dependency in the workspace is pinned to one exact version.

The project's rule is "every dependency pinned to an exact version". uv.lock pins what is
installed, but a `>=` range in a manifest lets the next `uv lock` move it silently, so the
manifests are held to `==` too. A workspace member (no version, resolved from the repo) is
the one exception.
"""

from __future__ import annotations

import re
import tomllib
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
PATTERNS = ("infra/pyproject.toml", "packages/*/pyproject.toml", "services/*/pyproject.toml")
MANIFESTS = sorted(p for pattern in PATTERNS for p in ROOT.glob(pattern))


def _requirements(manifest: Path) -> list[str]:
    data = tomllib.loads(manifest.read_text(encoding="utf-8"))
    reqs = list(data.get("project", {}).get("dependencies", []))
    for group in data.get("dependency-groups", {}).values():
        reqs.extend(r for r in group if isinstance(r, str))
    reqs.extend(data.get("build-system", {}).get("requires", []))
    return reqs


def _workspace_members(manifest: Path) -> set[str]:
    data = tomllib.loads(manifest.read_text(encoding="utf-8"))
    sources = data.get("tool", {}).get("uv", {}).get("sources", {})
    return {name for name, src in sources.items() if src.get("workspace")}


def test_manifests_found() -> None:
    assert ROOT / "infra" / "pyproject.toml" in MANIFESTS


@pytest.mark.parametrize("manifest", MANIFESTS, ids=lambda p: str(p.relative_to(ROOT)))
def test_every_dependency_is_pinned_exactly(manifest: Path) -> None:
    members = _workspace_members(manifest)
    loose = []
    for req in _requirements(manifest):
        name = re.match(r"[A-Za-z0-9_.-]+", req)
        assert name, f"unparseable requirement {req!r}"
        if name.group(0) in members:
            continue
        if not re.fullmatch(r"[A-Za-z0-9_.-]+(\[[A-Za-z0-9_,.-]+\])?==[A-Za-z0-9_.+-]+", req):
            loose.append(req)
    assert not loose, f"{manifest.relative_to(ROOT)}: not pinned with ==: {loose}"

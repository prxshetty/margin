"""Regressions for model discovery in the Settings picker.

`opencode models` emits hundreds of lines; `opencode-go/...` entries start
around line 125. Truncating the parsed list at 100 hid those models from the
(searchable) dropdown entirely.
"""
import subprocess
from types import SimpleNamespace

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.routers import harnesses

client = TestClient(app)

GO_MODEL = "opencode-go/claude-sonnet-4-5"
GO_NAME = "Anthropic Claude Sonnet 4.5"


@pytest.fixture(autouse=True)
def clear_models_cache():
    harnesses._models_cache.clear()
    yield
    harnesses._models_cache.clear()


def _models_text(count: int) -> str:
    """Progress chatter plus `count` models, with a Go model at position 101."""
    lines = ["Fetching available models...", ""]
    lines += [f"provider/model-{i:03d} Model {i}" for i in range(100)]
    lines.append(f"{GO_MODEL} {GO_NAME}")
    lines += [f"provider/model-{i:03d} Model {i}" for i in range(100, count)]
    return "\n".join(lines)


@pytest.fixture
def fake_opencode(monkeypatch):
    """Make the discovery endpoint run a fake CLI that records invocations."""
    def install(text: str, returncode: int = 0, error: Exception | None = None):
        calls = []

        def run(*args, **kwargs):
            calls.append((args, kwargs))
            if error is not None:
                raise error
            return subprocess.CompletedProcess(args, returncode, text, "")

        monkeypatch.setattr(harnesses, "_resolve_harness_exe", lambda *a: "/fake/opencode")
        monkeypatch.setattr(harnesses.subprocess, "run", run)
        return calls

    return install


def test_parse_models_output_keeps_models_beyond_position_100():
    models = harnesses._parse_models_output(_models_text(130))

    assert len(models) == 131
    assert models[100] == {"id": GO_MODEL, "name": GO_NAME}
    assert models[-1]["id"] == "provider/model-129"


def test_parse_models_output_skips_progress_chatter():
    text = "Fetching available models...\n\nLoading providers...\nprovider/model-1 Model 1\n"
    assert harnesses._parse_models_output(text) == [{"id": "provider/model-1", "name": "Model 1"}]


def test_models_endpoint_returns_models_beyond_position_100(fake_opencode):
    calls = fake_opencode(_models_text(130))

    res = client.get("/api/harnesses/opencode/models")

    assert res.status_code == 200
    data = res.json()
    assert data["manual"] is False
    ids = [m["id"] for m in data["models"]]
    assert GO_MODEL in ids
    assert ids[-1] == "provider/model-129"
    assert "Fetching" not in ids
    assert calls[0][0][0] == ["/fake/opencode", "models"]
    assert calls[0][1]["timeout"] == 15


def test_models_endpoint_caches_successful_result(fake_opencode):
    calls = fake_opencode(_models_text(120))

    first = client.get("/api/harnesses/opencode/models").json()
    second = client.get("/api/harnesses/opencode/models").json()

    assert first == second
    assert len(calls) == 1


def test_models_cache_expires_after_ttl(fake_opencode, monkeypatch):
    clock = [1000.0]
    monkeypatch.setattr(harnesses, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    calls = fake_opencode(_models_text(120))

    client.get("/api/harnesses/opencode/models")
    clock[0] += harnesses._MODELS_TTL_SECONDS
    client.get("/api/harnesses/opencode/models")

    assert len(calls) == 2


def test_models_cache_is_keyed_by_executable(fake_opencode, monkeypatch):
    calls = fake_opencode(_models_text(120))

    client.get("/api/harnesses/opencode/models")
    monkeypatch.setattr(harnesses, "_resolve_harness_exe", lambda *a: "/other/opencode")
    client.get("/api/harnesses/opencode/models")

    assert len(calls) == 2


@pytest.mark.parametrize("failure", [
    {"returncode": 1, "text": ""},
    {"text": "", "error": subprocess.TimeoutExpired("opencode", 15)},
])
def test_models_failure_is_not_cached(fake_opencode, failure):
    calls = fake_opencode(**failure)

    for _ in range(2):
        assert client.get("/api/harnesses/opencode/models").json() == {"models": [], "manual": True}

    assert len(calls) == 2

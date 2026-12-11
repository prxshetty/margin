"""CORS: only local UI origins (and Tauri) may call the API."""
from fastapi.testclient import TestClient

from api.main import app

client = TestClient(app)


def _preflight(origin: str):
    return client.options(
        "/api/workspace/status",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
        },
    )


def test_localhost_dev_origin_allowed():
    res = _preflight("http://localhost:15173")
    assert res.status_code == 200, res.text
    assert res.headers.get("access-control-allow-origin") == "http://localhost:15173"


def test_loopback_origin_allowed():
    res = _preflight("http://127.0.0.1:5173")
    assert res.status_code == 200, res.text
    assert res.headers.get("access-control-allow-origin") == "http://127.0.0.1:5173"


def test_tauri_origin_allowed():
    res = _preflight("tauri://localhost")
    assert res.status_code == 200, res.text
    assert res.headers.get("access-control-allow-origin") == "tauri://localhost"


def test_remote_origin_rejected():
    res = _preflight("https://evil.example")
    assert res.headers.get("access-control-allow-origin") != "https://evil.example"
    assert res.headers.get("access-control-allow-origin") is None


def test_lookalike_origin_rejected():
    # Suffix tricks must not sneak past the regex.
    res = _preflight("http://localhost.evil.example")
    assert res.headers.get("access-control-allow-origin") is None

"""Commit endpoint: file-scoped git commit with a required message."""
import subprocess

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.services.file_storage import storage

client = TestClient(app)


@pytest.fixture
def git_workspace(tmp_path, monkeypatch):
    ws = tmp_path / "workspace"
    ws.mkdir()
    subprocess.run(["git", "init", "-q"], cwd=str(ws), check=True, capture_output=True)
    monkeypatch.setattr(storage, "workspace_dir", ws)
    yield ws


def _git(ws, *args):
    return subprocess.run(
        ["git", *args], cwd=str(ws), capture_output=True, text=True, check=True
    )


def test_commit_new_file_creates_head(git_workspace):
    doc = git_workspace / "chapter.md"
    doc.write_text("first version\n", encoding="utf-8")

    res = client.post(
        "/api/workspace/commit",
        json={"path": "chapter.md", "message": "Add chapter"},
    )

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["success"] is True and body["is_git"] is True
    assert body["commit"]
    assert _git(git_workspace, "log", "-1", "--pretty=%s").stdout.strip() == "Add chapter"
    assert _git(git_workspace, "status", "--porcelain", "--", "chapter.md").stdout.strip() == ""


def test_commit_second_change_updates_head(git_workspace):
    doc = git_workspace / "chapter.md"
    doc.write_text("first version\n", encoding="utf-8")
    client.post("/api/workspace/commit", json={"path": "chapter.md", "message": "Add chapter"})

    doc.write_text("second version\n", encoding="utf-8")
    res = client.post(
        "/api/workspace/commit",
        json={"path": "chapter.md", "message": "Revise chapter"},
    )

    assert res.status_code == 200, res.text
    assert _git(git_workspace, "show", "HEAD:chapter.md").stdout == "second version\n"
    assert _git(git_workspace, "log", "-1", "--pretty=%s").stdout.strip() == "Revise chapter"


def test_commit_requires_message(git_workspace):
    (git_workspace / "chapter.md").write_text("text\n", encoding="utf-8")
    res = client.post(
        "/api/workspace/commit",
        json={"path": "chapter.md", "message": "  "},
    )
    assert res.status_code == 400
    assert "message" in res.json()["detail"].lower()


def test_commit_rejects_non_git_workspace(tmp_path, monkeypatch):
    ws = tmp_path / "plain"
    ws.mkdir()
    (ws / "chapter.md").write_text("text\n", encoding="utf-8")
    monkeypatch.setattr(storage, "workspace_dir", ws)

    res = client.post(
        "/api/workspace/commit",
        json={"path": "chapter.md", "message": "Add chapter"},
    )
    assert res.status_code == 400
    assert "Git workspace" in res.json()["detail"]

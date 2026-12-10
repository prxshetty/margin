"""Unstage endpoint: removes the index/shadow baseline, never the working copy."""
import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.services import git_service
from api.services.file_storage import storage

client = TestClient(app)


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    ws = tmp_path / "workspace"
    ws.mkdir()
    monkeypatch.setattr(storage, "workspace_dir", ws)
    yield ws


def test_unstage_removes_shadow_baseline_but_keeps_the_document(workspace, monkeypatch):
    doc = workspace / "chapter.md"
    doc.write_text("working copy text\n", encoding="utf-8")
    shadow = workspace / ".margin-shadow" / "chapter.md"
    shadow.parent.mkdir(parents=True, exist_ok=True)
    shadow.write_text("staged text\n", encoding="utf-8")
    monkeypatch.setattr(storage, "is_git_repo", lambda: False)

    res = client.post("/api/workspace/unstage", json={"path": "chapter.md"})

    assert res.status_code == 200
    assert res.json() == {"success": True, "is_git": False, "path": "chapter.md"}
    assert not shadow.exists()
    assert doc.read_text(encoding="utf-8") == "working copy text\n"


def test_unstage_git_delegates_to_git_service_without_rewriting_the_file(workspace, monkeypatch):
    doc = workspace / "chapter.md"
    doc.write_text("working copy text\n", encoding="utf-8")
    monkeypatch.setattr(storage, "is_git_repo", lambda: True)
    calls = []
    monkeypatch.setattr(
        git_service,
        "_unstage_git_path",
        lambda root, rel: calls.append((root, rel)),
    )

    res = client.post("/api/workspace/unstage", json={"path": "chapter.md"})

    assert res.status_code == 200
    assert res.json()["is_git"] is True
    assert calls == [(workspace.resolve(), "chapter.md")]
    assert doc.read_text(encoding="utf-8") == "working copy text\n"


def _git(ws, *args):
    import subprocess as sp
    return sp.run(["git", *args], cwd=str(ws), capture_output=True, text=True, check=True)


def test_unstage_is_idempotent_for_fully_untracked_file(workspace):
    """Nothing staged (not in HEAD, not in index): 200 no-op, file intact."""
    _git(workspace, "init", "-q")
    _git(workspace, "config", "user.email", "t@example.com")
    _git(workspace, "config", "user.name", "T")
    doc = workspace / "chapter.md"
    doc.write_text("untracked text\n", encoding="utf-8")

    res = client.post("/api/workspace/unstage", json={"path": "chapter.md"})

    assert res.status_code == 200, res.text
    assert res.json()["is_git"] is True
    assert doc.read_text(encoding="utf-8") == "untracked text\n"


def test_unstage_staged_new_file_returns_it_to_untracked(workspace):
    """Real git: staging a new file then unstaging removes the index entry."""
    _git(workspace, "init", "-q")
    _git(workspace, "config", "user.email", "t@example.com")
    _git(workspace, "config", "user.name", "T")
    doc = workspace / "chapter.md"
    doc.write_text("new text\n", encoding="utf-8")
    _git(workspace, "add", "--", "chapter.md")
    assert _git(workspace, "ls-files", "--stage", "--", "chapter.md").stdout.strip()

    res = client.post("/api/workspace/unstage", json={"path": "chapter.md"})

    assert res.status_code == 200, res.text
    assert not _git(workspace, "ls-files", "--stage", "--", "chapter.md").stdout.strip()
    assert doc.read_text(encoding="utf-8") == "new text\n"


def test_unstage_rejects_non_markdown_files(workspace):
    (workspace / "notes.txt").write_text("hello", encoding="utf-8")
    res = client.post("/api/workspace/unstage", json={"path": "notes.txt"})
    assert res.status_code == 400

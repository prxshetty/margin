"""Git safety: literal pathspecs and workspace-scoped commits.

Regression tests for two review findings on PR #15:
- Filenames containing glob characters (`*`, `[`) must never act as
  pathspecs that hit sibling files.
- Commit-all must not sweep in changes staged elsewhere in a parent repo
  when the workspace is a subfolder of it.
"""
import subprocess
import sys

import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.services.file_storage import storage

client = TestClient(app)


def _git(cwd, *args):
    return subprocess.run(
        ["git", *args], cwd=str(cwd), capture_output=True, text=True, check=True
    )


@pytest.fixture
def parent_repo(tmp_path, monkeypatch):
    """A git repo whose `ws/` subfolder is the Margin workspace."""
    repo = tmp_path / "repo"
    ws = repo / "ws"
    ws.mkdir(parents=True)
    _git(repo, "init", "-q", "-b", "main")
    _git(repo, "config", "user.email", "t@example.com")
    _git(repo, "config", "user.name", "Tester")
    if sys.platform != "win32":  # NTFS forbids '*' in filenames
        (ws / "ch*.md").write_text("glob file v1\n", encoding="utf-8")
    (ws / "ch1.md").write_text("sibling v1\n", encoding="utf-8")
    (ws / "Draft [v2].md").write_text("draft v1\n", encoding="utf-8")
    (ws / "Draft v.md").write_text("draft sibling v1\n", encoding="utf-8")
    (repo / "outside.md").write_text("outside v1\n", encoding="utf-8")
    _git(repo, "add", "-A")
    _git(repo, "commit", "-qm", "initial")
    monkeypatch.setattr(storage, "workspace_dir", ws)
    return repo, ws


@pytest.mark.skipif(sys.platform == "win32", reason="NTFS forbids '*' in filenames")
def test_stage_glob_filename_only_stages_itself(parent_repo):
    repo, ws = parent_repo
    (ws / "ch*.md").write_text("glob file v2\n", encoding="utf-8")
    (ws / "ch1.md").write_text("sibling v2\n", encoding="utf-8")

    res = client.post("/api/workspace/stage", json={"path": "ch*.md"})
    assert res.status_code == 200, res.text

    staged = [p for p in _git(repo, "diff", "--cached", "--name-only", "-z").stdout.split("\0") if p]
    assert staged == ["ws/ch*.md"]


def test_stage_bracket_filename_only_stages_itself(parent_repo):
    repo, ws = parent_repo
    (ws / "Draft [v2].md").write_text("draft v2\n", encoding="utf-8")
    # As a glob, "[v2]" matches the single char in this sibling's name.
    (ws / "Draft v.md").write_text("draft sibling v2\n", encoding="utf-8")

    res = client.post("/api/workspace/stage", json={"path": "Draft [v2].md"})
    assert res.status_code == 200, res.text

    staged = [p for p in _git(repo, "diff", "--cached", "--name-only", "-z").stdout.split("\0") if p]
    assert staged == ["ws/Draft [v2].md"]


@pytest.mark.skipif(sys.platform == "win32", reason="NTFS forbids '*' in filenames")
def test_restore_glob_filename_leaves_siblings_untouched(parent_repo):
    repo, ws = parent_repo
    (ws / "ch*.md").write_text("glob file v2\n", encoding="utf-8")
    (ws / "ch1.md").write_text("sibling v2\n", encoding="utf-8")

    res = client.post(
        "/api/workspace/restore-diff-base",
        json={"path": "ch*.md", "mode": "committed"},
    )
    assert res.status_code == 200, res.text
    assert (ws / "ch*.md").read_text(encoding="utf-8") == "glob file v1\n"
    assert (ws / "ch1.md").read_text(encoding="utf-8") == "sibling v2\n"


def test_commit_all_scoped_to_workspace_subdir(parent_repo):
    repo, ws = parent_repo
    # Pre-stage an unrelated file elsewhere in the parent repo.
    (repo / "outside.md").write_text("outside v2\n", encoding="utf-8")
    _git(repo, "add", "--", "outside.md")
    # And change something inside the workspace.
    (ws / "ch1.md").write_text("sibling v2\n", encoding="utf-8")

    res = client.post("/api/workspace/commit-all", json={"message": "ws only"})
    assert res.status_code == 200, res.text

    committed = _git(repo, "show", "--name-only", "--pretty=", "HEAD").stdout.split()
    assert committed == ["ws/ch1.md"]
    # The unrelated staged change is still only staged, not committed.
    staged = [p for p in _git(repo, "diff", "--cached", "--name-only", "-z").stdout.split("\0") if p]
    assert staged == ["outside.md"]


def test_leading_colon_names_rejected(parent_repo):
    _repo, ws = parent_repo
    res = client.post("/api/workspace/files", json={"folder": "", "name": ":colon.md", "content": "x\n"})
    assert res.status_code == 400, res.text

    res = client.patch(
        "/api/workspace/files/ch1.md", json={"name": ":colon.md"}
    )
    assert res.status_code == 400, res.text

    # Folder segments are held to the same rule.
    res = client.post("/api/workspace/files", json={"folder": ":bad", "name": "x.md", "content": "x\n"})
    assert res.status_code == 400, res.text

    (ws / "chapters").mkdir(exist_ok=True)
    with pytest.raises(ValueError):
        storage.rename_folder("chapters", ":bad")


def test_commit_all_nothing_to_commit_is_friendly(parent_repo):
    res = client.post("/api/workspace/commit-all", json={"message": "empty"})

    assert res.status_code == 400, res.text
    assert "Nothing to commit" in res.json()["detail"]
    assert "Git commit failed" not in res.json()["detail"]

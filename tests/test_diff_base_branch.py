"""Diff baseline against a branch (local or remote-tracking)."""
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
    subprocess.run(["git", "init", "-q", "-b", "main"], cwd=str(ws), check=True, capture_output=True)
    subprocess.run(["git", "config", "user.email", "t@example.com"], cwd=str(ws), check=True)
    subprocess.run(["git", "config", "user.name", "Tester"], cwd=str(ws), check=True)
    (ws / "doc.md").write_text("main version\n", encoding="utf-8")
    subprocess.run(["git", "add", "-A"], cwd=str(ws), check=True)
    subprocess.run(["git", "commit", "-qm", "main"], cwd=str(ws), check=True)
    # Local feature branch with different content, then a remote-tracking ref.
    subprocess.run(["git", "checkout", "-qb", "feature"], cwd=str(ws), check=True)
    (ws / "doc.md").write_text("feature version\n", encoding="utf-8")
    subprocess.run(["git", "commit", "-qam", "feature"], cwd=str(ws), check=True)
    subprocess.run(["git", "update-ref", "refs/remotes/origin/feature", "feature"], cwd=str(ws), check=True)
    subprocess.run(["git", "checkout", "-q", "main"], cwd=str(ws), check=True)
    (ws / "doc.md").write_text("working copy\n", encoding="utf-8")
    monkeypatch.setattr(storage, "workspace_dir", ws)
    return ws


def test_list_branches_includes_local_and_remote(git_workspace):
    res = client.get("/api/workspace/branches")

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["current"] == "main"
    assert body["branches"] == ["feature", "main", "origin/feature"]


def test_diff_base_against_branch(git_workspace):
    res = client.get("/api/workspace/diff-base", params={"path": "doc.md", "source": "branch", "ref": "feature"})

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["has_base"] is True
    assert body["base_content"] == "feature version\n"


def test_diff_base_against_remote_branch(git_workspace):
    res = client.get("/api/workspace/diff-base", params={"path": "doc.md", "source": "branch", "ref": "origin/feature"})

    assert res.status_code == 200, res.text
    assert res.json()["base_content"] == "feature version\n"


def test_diff_base_branch_without_file_has_no_base(git_workspace):
    (git_workspace / "new.md").write_text("brand new\n", encoding="utf-8")

    res = client.get("/api/workspace/diff-base", params={"path": "new.md", "source": "branch", "ref": "feature"})

    assert res.status_code == 200, res.text
    body = res.json()
    assert body["has_base"] is False
    assert body["base_content"] is None


def test_diff_base_rejects_option_like_ref(git_workspace):
    res = client.get("/api/workspace/diff-base", params={"path": "doc.md", "source": "branch", "ref": "--output=/tmp/x"})

    assert res.status_code == 400, res.text

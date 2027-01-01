"""Read-only git calls must not take `.git/index.lock`.

`git status` and `git diff` refresh a stale index as an optional step, holding
`.git/index.lock` while they write it. The app polls status in the background,
so that write could make a concurrent delete, rename or stage fail with
"index.lock: File exists".
"""
import os
import subprocess

import pytest

from api.services import git_service

READ_ONLY_CALLS = {
    "workspace_status": lambda ws: git_service.get_git_workspace_status(ws),
    "deleted_files": lambda ws: git_service.get_git_deleted_files(ws),
    "rename_source": lambda ws: git_service.get_git_rename_source(ws, "notes.md"),
    "staged_unstaged": lambda ws: git_service._check_file_staged_unstaged(
        ws, ws / "notes.md", "notes.md", False
    ),
}


def _git(cwd, *args):
    return subprocess.run(
        ["git", *args], cwd=str(cwd), capture_output=True, text=True, check=True, timeout=10
    )


@pytest.fixture
def stale_index_repo(tmp_path):
    """A clean repo whose index has outdated file times, so git wants to refresh it."""
    ws = tmp_path / "ws"
    ws.mkdir()
    _git(ws, "init", "-q")
    _git(ws, "config", "user.email", "t@example.com")
    _git(ws, "config", "user.name", "Tester")
    _git(ws, "config", "core.autocrlf", "false")
    (ws / "notes.md").write_bytes(b"notes\n")
    (ws / "other.md").write_bytes(b"other\n")
    _git(ws, "add", "-A")
    _git(ws, "commit", "-qm", "initial")
    os.utime(ws / "notes.md", (1_000_000_000, 1_000_000_000))
    return ws


def test_plain_git_status_rewrites_the_stale_index(stale_index_repo):
    """Guards the fixture: without it the tests below could pass for the wrong reason."""
    index = stale_index_repo / ".git" / "index"
    before = index.read_bytes()
    env = {k: v for k, v in os.environ.items() if k != "GIT_OPTIONAL_LOCKS"}
    subprocess.run(
        ["git", "status"], cwd=str(stale_index_repo), env=env, capture_output=True, check=True, timeout=10
    )
    assert index.read_bytes() != before


@pytest.mark.parametrize("read", READ_ONLY_CALLS.values(), ids=READ_ONLY_CALLS.keys())
def test_read_only_calls_leave_the_index_alone(stale_index_repo, monkeypatch, read):
    monkeypatch.delenv("GIT_OPTIONAL_LOCKS", raising=False)
    index = stale_index_repo / ".git" / "index"
    before = index.read_bytes()
    read(stale_index_repo)
    assert index.read_bytes() == before


def test_writes_still_update_the_index(stale_index_repo):
    git_service.delete_git_file(stale_index_repo, "notes.md")
    assert git_service.get_git_workspace_status(stale_index_repo)["notes.md"] == "staged_deleted"


def test_diff_fallback_still_tells_stale_from_modified(stale_index_repo):
    """Skipping the index refresh must not make a merely touched file look modified."""
    notes = stale_index_repo / "notes.md"
    check = READ_ONLY_CALLS["staged_unstaged"]
    assert check(stale_index_repo) == (False, False, False, False)
    notes.write_bytes(b"changed\n")
    assert check(stale_index_repo) == (False, True, False, False)

"""Workspace search: folders, file names/paths, and file contents."""
import pytest
from fastapi.testclient import TestClient

from api.main import app
from api.services.file_storage import storage

client = TestClient(app)


@pytest.fixture
def workspace(tmp_path, monkeypatch):
    ws = tmp_path / "workspace"
    (ws / "chapters").mkdir(parents=True)
    (ws / "characters").mkdir()
    (ws / "chapters" / "chapter-1.md").write_text(
        "# Chapter 1\nThe streetlamps flickered. The streetlamps hummed.\nQuiet.\n",
        encoding="utf-8",
    )
    (ws / "characters" / "hero.md").write_text("# Hero\nA boy under the stairs.\n", encoding="utf-8")
    monkeypatch.setattr(storage, "workspace_dir", ws)
    return ws


def test_search_matches_content_with_snippet(workspace):
    res = client.get("/api/workspace/search", params={"q": "STREETLAMPS"})

    assert res.status_code == 200, res.text
    files = res.json()["files"]
    assert len(files) == 1
    hit = files[0]
    assert hit["path"] == "chapters/chapter-1.md"
    assert hit["match_type"] == "content"
    assert hit["line"] == 2
    assert hit["match_count"] == 2
    assert "streetlamps flickered" in hit["snippet"]


def test_search_matches_file_name_and_folder(workspace):
    res = client.get("/api/workspace/search", params={"q": "hero"})

    assert res.status_code == 200, res.text
    body = res.json()
    assert [f["path"] for f in body["files"]] == ["characters/hero.md"]
    # "# Hero" heading also matches, so this one is both name and content.
    assert body["files"][0]["match_type"] == "both"

    res = client.get("/api/workspace/search", params={"q": "characters"})
    body = res.json()
    assert body["folders"] == [{"name": "characters", "path": "characters"}]
    assert body["files"][0]["path"] == "characters/hero.md"
    assert body["files"][0]["match_type"] == "name"


def test_search_skips_oversize_file_content(workspace):
    big = workspace / "chapters" / "big.md"
    big.write_text(("padding " * 200_000) + "\nneedle\n", encoding="utf-8")

    res = client.get("/api/workspace/search", params={"q": "needle"})

    assert res.status_code == 200, res.text
    assert res.json()["files"] == []


def test_search_reflects_rename_and_update(workspace):
    assert client.get("/api/workspace/search", params={"q": "hero"}).json()["files"]

    storage.rename_input_file("characters/hero.md", "renamed.md")
    after_rename = client.get("/api/workspace/search", params={"q": "hero"}).json()
    assert all(f["path"] != "characters/hero.md" for f in after_rename["files"])
    assert client.get("/api/workspace/search", params={"q": "renamed"}).json()["files"]

    storage.update_input_file("characters/renamed.md", "# Renamed\nbrandnewterm\n")
    updated = client.get("/api/workspace/search", params={"q": "brandnewterm"}).json()
    assert [f["path"] for f in updated["files"]] == ["characters/renamed.md"]
    stale = client.get("/api/workspace/search", params={"q": "under the stairs"}).json()
    assert stale["files"] == []


def test_search_caps_results_at_50(workspace):
    for i in range(60):
        (workspace / "chapters" / f"cap-{i:02d}.md").write_text("needle\n", encoding="utf-8")

    res = client.get("/api/workspace/search", params={"q": "needle"})

    assert len(res.json()["files"]) == 50


def test_search_empty_query_returns_no_results(workspace):
    res = client.get("/api/workspace/search", params={"q": "  "})

    assert res.status_code == 200, res.text
    assert res.json() == {"query": "", "folders": [], "files": []}

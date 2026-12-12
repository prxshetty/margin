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


def test_search_name_match_ranks_first_despite_earlier_content_matches(workspace):
    for i in range(50):
        (workspace / "chapters" / f"a{i:02d}.md").write_text("needle in content\n", encoding="utf-8")
    (workspace / "chapters" / "zz-needle.md").write_text("nothing here\n", encoding="utf-8")

    res = client.get("/api/workspace/search", params={"q": "needle"})

    files = res.json()["files"]
    assert len(files) == 50
    assert files[0]["path"] == "chapters/zz-needle.md"
    assert files[0]["match_type"] == "name"


def test_search_cache_bounded_pruned_and_survives_unrelated_save(workspace):
    storage._search_cache_max_bytes = 2_000
    try:
        for i in range(10):
            (workspace / "chapters" / f"c{i}.md").write_text("needle " * 30 + "\n", encoding="utf-8")
        res = client.get("/api/workspace/search", params={"q": "needle"})
        assert res.status_code == 200, res.text

        total = sum(len(v[2]) + len(v[3]) for v in storage._search_cache.values())
        assert total <= 2_000

        # An unrelated save (autosave path) must not clear the whole cache.
        keys_before = set(storage._search_cache)
        storage.update_input_file("chapters/chapter-1.md", "# Chapter 1\nchanged\n")
        assert keys_before & set(storage._search_cache)

        # Deleted files are pruned on the next search.
        (workspace / "chapters" / "c1.md").unlink()
        client.get("/api/workspace/search", params={"q": "needle"})
        assert not any(k[1].endswith("c1.md") for k in storage._search_cache)
    finally:
        del storage._search_cache_max_bytes


def test_search_concurrent_calls_do_not_raise(workspace):
    from concurrent.futures import ThreadPoolExecutor

    storage._search_cache_max_bytes = 2_000  # force evictions under contention
    errors = []

    def run(q):
        try:
            for _ in range(25):
                result = storage.search_workspace(q)
                assert result["files"], q
        except Exception as e:  # noqa: BLE001 - collected and asserted below
            errors.append(e)

    try:
        with ThreadPoolExecutor(max_workers=8) as ex:
            list(ex.map(run, ["streetlamps", "hero"] * 8))
    finally:
        del storage._search_cache_max_bytes
    assert errors == []


def test_search_empty_query_returns_no_results(workspace):
    res = client.get("/api/workspace/search", params={"q": "  "})

    assert res.status_code == 200, res.text
    assert res.json() == {"query": "", "folders": [], "files": []}

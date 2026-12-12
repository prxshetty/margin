from fastapi import APIRouter, HTTPException
from typing import Optional
from pydantic import BaseModel
from pathlib import Path
import logging

from api.services.file_storage import storage
from api.services.git_service import is_git_available, _init_git_repo, remove_git_repo
from api.routers.workspace import _resolve_profile_path

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/workspace", tags=["git"])


class GitInitRequest(BaseModel):
    path: str


class RestoreDiffBaseRequest(BaseModel):
    path: str
    mode: Optional[str] = "committed"


class StageFileRequest(BaseModel):
    path: str
    content: Optional[str] = None


class CommitFileRequest(BaseModel):
    path: str
    message: str


class CommitWorkspaceRequest(BaseModel):
    message: str


def _resolve_existing_dir(raw: str | None) -> Path:
    """Validate a workspace path argument: absolute, resolvable, an existing
    directory. Shared by the git endpoints so their 400s stay identical."""
    raw = (raw or "").strip()
    if not raw:
        raise HTTPException(status_code=400, detail="Workspace path is required.")
    resolved = _resolve_profile_path(raw)
    if any(part.startswith(".") for part in resolved.parts):
        raise HTTPException(status_code=400, detail="The selected path is not allowed.")
    return resolved


def _own_git_dir(resolved: Path) -> Path | None:
    """<resolved>/.git when it exists as a directory, else None.

    Only a directory is ever removed — gitlink files (submodules, linked
    worktrees) are deliberately out of scope for the undo path."""
    candidate = resolved / ".git"
    return candidate if candidate.is_dir() else None


@router.get("/git-status")
def get_git_status():
    return is_git_available()


@router.post("/git-init")
def git_init_endpoint(req: GitInitRequest):
    """Initialize a Git repository in an existing directory.

    Used at Link time when the user toggles versioning on for an existing
    workspace. Never raises for expected Git outcomes — they are reported in
    `git` so the caller can surface partial success (linked, but Git failed).
    """
    resolved = _resolve_existing_dir(req.path)
    git_info = _init_git_repo(resolved, auto_commit=False)
    return {"success": True, "path": str(resolved), "git": git_info}


@router.get("/git-tracked")
def git_tracked(path: str = ""):
    """Whether `path` has its own `.git` directory (the edit-dialog toggle's
    initial state). 'Not a repo' is a normal answer, never an error."""
    resolved = _resolve_existing_dir(path)
    git_dir = _own_git_dir(resolved)
    return {"tracked": git_dir is not None}


@router.delete("/git")
def git_remove_endpoint(path: str = ""):
    """Undo a git init: delete <path>/.git (history lost, files kept).

    Only ever removes the folder's own `.git` directory — never walks up to a
    parent repo, never touches gitlink files. The UI gates this behind an
    explicit destructive confirm."""
    resolved = _resolve_existing_dir(path)
    git_dir = _own_git_dir(resolved)
    if git_dir is None:
        raise HTTPException(status_code=400, detail="No Git repository in this folder.")
    try:
        remove_git_repo(resolved)
        storage._scaffold_shadow_baselines(resolved)
        return {"success": True}
    except (OSError, RuntimeError) as e:
        logger.warning("Failed to remove .git folder: %s", type(e).__name__)
        raise HTTPException(status_code=500, detail="Failed to remove .git folder.")


@router.get("/status")
def get_workspace_status():
    try:
        return storage.get_workspace_status()
    except Exception:
        raise HTTPException(status_code=500, detail="Failed to get workspace status.")


@router.get("/branches")
def list_branches():
    try:
        return storage.list_branches()
    except Exception:
        raise HTTPException(status_code=500, detail="An internal error occurred.")


@router.get("/diff-base")
def get_diff_base(path: str, source: str = "index", ref: str = ""):
    try:
        return storage.get_diff_base(path, source=source, ref=ref)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        raise HTTPException(status_code=500, detail="An internal error occurred.")


@router.get("/restore-info")
def get_restore_info(path: str):
    try:
        return storage.get_restore_info(path)
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        raise HTTPException(status_code=500, detail="An internal error occurred.")


@router.post("/restore-diff-base")
def restore_diff_base(req: RestoreDiffBaseRequest):
    try:
        restore_mode = req.mode if req.mode is not None else "committed"
        res = storage.restore_file(req.path, mode=restore_mode)
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("error", "Failed to restore file"))
        return res
    except HTTPException:
        raise
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        raise HTTPException(status_code=500, detail="An internal error occurred.")



@router.post("/commit")
def commit_file(req: CommitFileRequest):
    """Commit one path in git (stages its current content first)."""
    try:
        res = storage.commit_file(req.path, req.message)
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("error", "Failed to commit file."))
        return res
    except HTTPException:
        raise
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        logger.exception("Failed to commit file")
        raise HTTPException(status_code=500, detail="An internal error occurred.")


@router.post("/stage-all")
def stage_workspace():
    """Stage every change in the workspace (git add -A; no message involved)."""
    try:
        res = storage.stage_workspace()
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("error", "Failed to stage changes."))
        return res
    except HTTPException:
        raise
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        logger.exception("Failed to stage workspace")
        raise HTTPException(status_code=500, detail="An internal error occurred.")


@router.post("/commit-all")
def commit_workspace(req: CommitWorkspaceRequest):
    """Commit every change in the workspace."""
    try:
        res = storage.commit_workspace(req.message)
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("error", "Failed to commit."))
        return res
    except HTTPException:
        raise
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        logger.exception("Failed to commit workspace")
        raise HTTPException(status_code=500, detail="An internal error occurred.")


@router.post("/unstage")
def unstage_file(req: StageFileRequest):
    """Unstage one path while preserving the working copy."""
    try:
        res = storage.unstage_file(req.path)
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("error", "Failed to unstage file."))
        return res
    except HTTPException:
        raise
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception:
        logger.exception("Failed to unstage file")
        raise HTTPException(status_code=500, detail="An internal error occurred.")


@router.post("/stage")
def stage_file(req: StageFileRequest):
    try:
        res = storage.stage_file(req.path, req.content)
        if not res.get("success"):
            raise HTTPException(status_code=400, detail=res.get("error", "Failed to stage file."))
        return res
    except HTTPException:
        raise
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="File not found.")
    except PermissionError:
        raise HTTPException(status_code=403, detail="Access denied.")
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e) if "Only markdown" in str(e) else "Invalid file path.")
    except Exception:
        raise HTTPException(status_code=500, detail="An internal error occurred.")

"""Session-wide isolation from the user's real Margin settings.

`api.services.file_storage` builds a module-level `storage` on import, which
reads settings.json and creates folders in the linked workspace. Pointing
$MARGIN_CONFIG_DIR at a throwaway folder before any test imports it means
no test can read or write the real settings file or touch the user's linked
workspace: with no settings there, storage falls back to the repo's
sample-workspace. (The default-workspace override is deliberately left
alone; tests that build their own FileStorageService rely on the
<base_dir>/sample-workspace fallback.)
"""
import os
import shutil
import tempfile

_ISOLATED_CONFIG = None
if not os.environ.get("MARGIN_CONFIG_DIR", "").strip():
    _ISOLATED_CONFIG = tempfile.mkdtemp(prefix="margin-test-config-")
    os.environ["MARGIN_CONFIG_DIR"] = _ISOLATED_CONFIG


def pytest_sessionfinish(session, exitstatus):
    if _ISOLATED_CONFIG:
        shutil.rmtree(_ISOLATED_CONFIG, ignore_errors=True)

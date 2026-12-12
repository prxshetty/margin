"""paragraph_spacing setting: backend default + persisted round-trip.

Mirrors how text_style is handled: FileStorageService.get_settings()
supplies the default and merges persisted settings.json over it, and
update_settings passes values through. Missing -> 'normal' (today's look);
unknown persisted values are resolved to 'normal' on the frontend.
"""
import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

from api.services.file_storage import FileStorageService


def _service_with_settings_path(path: Path) -> FileStorageService:
    # get_settings() only reads settings_path; skip __init__ (which would
    # touch the real config dir / workspace) and point it at a temp file.
    service = FileStorageService.__new__(FileStorageService)
    service.settings_path = path
    return service


class TestParagraphSpacingSettings(unittest.TestCase):
    def test_missing_setting_defaults_to_normal(self):
        with TemporaryDirectory() as tmp:
            service = _service_with_settings_path(Path(tmp) / "settings.json")
            self.assertEqual(service.get_settings()["paragraph_spacing"], "normal")

    def test_persisted_setting_round_trips(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "settings.json"
            path.write_text(json.dumps({"paragraph_spacing": "relaxed"}), encoding="utf-8")
            service = _service_with_settings_path(path)
            self.assertEqual(service.get_settings()["paragraph_spacing"], "relaxed")


if __name__ == "__main__":
    unittest.main()

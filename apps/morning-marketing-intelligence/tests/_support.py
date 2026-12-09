"""Shared test isolation: temp data folder, throwaway Fernet key, fake OAuth settings.

No test reads .env, touches var/, or makes a network call.
"""
from __future__ import annotations

import shutil
import tempfile
from pathlib import Path

from cryptography.fernet import Fernet

from backend.app.config import settings

_FIELDS = (
    "app_env", "data_dir", "token_db_path", "token_encryption_key", "google_client_id",
    "google_client_secret", "google_redirect_uri", "google_cloud_project_id",
    "google_ads_login_customer_id", "gsc_google_client_id", "gsc_google_client_secret", "seranking_api_key", "ga4_key_path",
)


class IsolatedSettings:
    """Mixin for unittest.TestCase. Restores every patched setting after each test."""

    def setUp(self):
        super().setUp()
        self._saved_settings = {name: getattr(settings, name) for name in _FIELDS}
        self.tmp_dir = Path(tempfile.mkdtemp(prefix="mmi-test-"))
        settings.app_env = "development"
        settings.data_dir = self.tmp_dir
        settings.token_db_path = self.tmp_dir / "connections.sqlite3"
        settings.token_encryption_key = Fernet.generate_key().decode("ascii")
        settings.google_client_id = "unit-test-client.apps.googleusercontent.com"
        settings.google_client_secret = "unit-test-client-secret"
        settings.google_redirect_uri = "http://127.0.0.1:8000/auth/google/callback"
        settings.google_cloud_project_id = "your-ads-api-project"
        settings.google_ads_login_customer_id = ""
        settings.gsc_google_client_id = ""
        settings.gsc_google_client_secret = ""
        settings.seranking_api_key = ""
        settings.ga4_key_path = self.tmp_dir / "ga4-key.json"

    def tearDown(self):
        for name, value in self._saved_settings.items():
            setattr(settings, name, value)
        shutil.rmtree(self.tmp_dir, ignore_errors=True)
        super().tearDown()

"""Runtime settings, read from apps/morning-marketing-intelligence/.env.

Secrets are never logged, returned by the API, or sent to the browser.
"""
from __future__ import annotations

import os
import re
from pathlib import Path
from urllib.parse import urlsplit

from dotenv import load_dotenv

APP_DIR = Path(__file__).resolve().parents[2]          # apps/morning-marketing-intelligence
PROJECT_ROOT = APP_DIR.parents[1]                       # AI-Marketing-Department
FRONTEND_DIR = APP_DIR / "frontend"
DATA_DIR = APP_DIR / "var"                              # git-ignored: token database, caches

load_dotenv(APP_DIR / ".env")

_PLACEHOLDER = re.compile(r"^(YOUR_|REPLACE_)", re.IGNORECASE)
LOOPBACK_HOSTS = ("127.0.0.1", "localhost")


def _env(name: str, default: str = "") -> str:
    value = os.getenv(name, default).strip()
    return "" if _PLACEHOLDER.match(value) else value


def _digits(value: str) -> str:
    return re.sub(r"\D", "", value)


class Settings:
    def __init__(self) -> None:
        self.app_env = _env("APP_ENV", "development") or "development"
        self.token_encryption_key = _env("TOKEN_ENCRYPTION_KEY")
        self.google_client_id = _env("GOOGLE_CLIENT_ID")
        self.google_client_secret = _env("GOOGLE_CLIENT_SECRET")
        self.google_redirect_uri = _env("GOOGLE_REDIRECT_URI", "http://127.0.0.1:8000/auth/google/callback")
        # Optional second OAuth client, used only for the Search Console sign-in (set both or neither).
        self.gsc_google_client_id = _env("GSC_GOOGLE_CLIENT_ID")
        self.gsc_google_client_secret = _env("GSC_GOOGLE_CLIENT_SECRET")
        self.google_cloud_project_id = _env("GOOGLE_CLOUD_PROJECT_ID")
        self.seranking_api_key = _env("SERANKING_API_KEY")  # read-only use, see seranking.py
        self.ga4_key_path = APP_DIR / "ga4-key.json"  # service account key (secret), see ga4.py
        version = _env("GOOGLE_ADS_API_VERSION", "v26") or "v26"
        self.google_ads_api_version = version if re.fullmatch(r"v\d{2,3}", version) else "v26"
        self.google_ads_login_customer_id = _digits(_env("GOOGLE_ADS_LOGIN_CUSTOMER_ID"))
        self.allowed_hosts = list(LOOPBACK_HOSTS)
        self.data_dir = DATA_DIR
        self.token_db_path = DATA_DIR / "connections.sqlite3"

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    def redirect_uri_problem(self) -> str | None:
        """Returns why the redirect URI is unsafe for this local app, or None if it is fine."""
        parts = urlsplit(self.google_redirect_uri)
        if parts.hostname not in LOOPBACK_HOSTS:
            return "GOOGLE_REDIRECT_URI must point to 127.0.0.1 or localhost for this local app."
        if parts.path != "/auth/google/callback":
            return "GOOGLE_REDIRECT_URI must end with /auth/google/callback."
        if parts.scheme != "http" and not self.is_production:
            return "GOOGLE_REDIRECT_URI must use http:// for the local development server."
        return None

    def missing_oauth_settings(self) -> list[str]:
        missing = [name for name, value in (
            ("GOOGLE_CLIENT_ID", self.google_client_id),
            ("GOOGLE_CLIENT_SECRET", self.google_client_secret),
            ("GOOGLE_REDIRECT_URI", self.google_redirect_uri),
            ("TOKEN_ENCRYPTION_KEY", self.token_encryption_key),
        ) if not value]
        if self.google_redirect_uri and self.redirect_uri_problem():
            missing.append("GOOGLE_REDIRECT_URI (invalid)")
        return missing

    @property
    def login_customer_id_valid(self) -> bool:
        return len(self.google_ads_login_customer_id) == 10


settings = Settings()

"""Google Search Console, read-only (scope webmasters.readonly). Approved by the user on 2026-12-04.

Its own sign-in and its own stored token, so the Google Ads connection is never touched. It can use its own
OAuth client (GSC_GOOGLE_CLIENT_ID / _SECRET); without one it uses the Ads client. Disconnect only deletes the
local token: with a shared client, revoking at Google would also cancel the Ads sign-in.
Only two calls are made: sites.list and searchAnalytics.query (a POST that only reads).
"""
from __future__ import annotations

import asyncio
import json
import secrets
import sqlite3
from contextlib import closing
from datetime import date
from urllib.parse import quote, urlsplit

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import RedirectResponse

from . import google_oauth
from .config import settings
from .security import PendingAuthStore, VaultError, decrypt, encrypt, require_same_origin_write

SCOPE = "https://www.googleapis.com/auth/webmasters.readonly"
API = "https://www.googleapis.com/webmasters/v3/sites"
PAGE = "/static/gsc.html"
COOKIE = "mmi_gsc_binding"
pending = PendingAuthStore()


class GscError(RuntimeError):
    pass


def _client() -> tuple[str, str] | None:
    """The Search Console OAuth client, or None to use the Ads client."""
    pair = (settings.gsc_google_client_id, settings.gsc_google_client_secret)
    return pair if all(pair) else None


# ------------------------------------------------------------------ storage (one connection)
def _db() -> sqlite3.Connection:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(settings.token_db_path)
    db.execute("CREATE TABLE IF NOT EXISTS gsc_connection (id INTEGER PRIMARY KEY CHECK (id=1), "
               "email TEXT NOT NULL, token_ciphertext TEXT NOT NULL)")
    return db


def _stored() -> tuple[str, str] | None:
    with closing(_db()) as db:
        return db.execute("SELECT email, token_ciphertext FROM gsc_connection").fetchone()


def _save(email: str, refresh_token: str) -> None:
    cipher = encrypt(json.dumps({"refresh_token": refresh_token}))
    with closing(_db()) as db, db:
        db.execute("INSERT OR REPLACE INTO gsc_connection VALUES (1,?,?)", (email, cipher))


# ------------------------------------------------------------------ Google calls
async def _call(client: httpx.AsyncClient, token: str, url: str, body: dict | None = None) -> dict:
    headers = {"Authorization": f"Bearer {token}"}
    try:
        response = await (client.post(url, headers=headers, json=body) if body else client.get(url, headers=headers))
    except httpx.HTTPError as exc:
        raise GscError("Could not reach Search Console.") from exc
    if response.status_code == 403:
        raise GscError("Search Console refused (HTTP 403). Check that the Search Console API is enabled in the "
                       "Cloud project and that this email has access to the property.")
    if response.status_code >= 400:
        raise GscError(f"Search Console returned HTTP {response.status_code}.")
    return response.json()


async def _query(client, token, site, start: date, end: date, dimension: str | None = None) -> list[dict]:
    body = {"startDate": str(start), "endDate": str(end), "rowLimit": 25 if dimension else 1}
    if dimension:
        body["dimensions"] = [dimension]
    url = f"{API}/{quote(site, safe='')}/searchAnalytics/query"
    return (await _call(client, token, url, body)).get("rows", [])


def _metrics(rows: list[dict]) -> dict:
    row = rows[0] if rows else {}
    return {k: row.get(k, 0) for k in ("clicks", "impressions", "ctr", "position")}


async def report(token: str, site: str, start: date, end: date) -> dict:
    """site="" -> every property with this period and the one before; otherwise top queries and pages."""
    span = end - start
    prev_end = date.fromordinal(start.toordinal() - 1)
    prev_start = prev_end - span
    out = {"start": str(start), "end": str(end), "prev_start": str(prev_start), "prev_end": str(prev_end)}
    async with httpx.AsyncClient(timeout=google_oauth.TIMEOUT, transport=google_oauth.transport) as client:
        if site:
            for dimension in ("query", "page"):
                rows = await _query(client, token, site, start, end, dimension)
                out[dimension] = [{"key": r["keys"][0], **_metrics([r])} for r in rows]
            return out
        entries = (await _call(client, token, API)).get("siteEntry", [])
        sites = sorted(e["siteUrl"] for e in entries if e.get("permissionLevel") != "siteUnverifiedUser")
        gate = asyncio.Semaphore(5)

        async def one(url: str) -> dict:
            async with gate:
                try:
                    return {"site": url, "now": _metrics(await _query(client, token, url, start, end)),
                            "prev": _metrics(await _query(client, token, url, prev_start, prev_end)), "error": None}
                except GscError as exc:  # one bad property must not hide the others
                    return {"site": url, "now": None, "prev": None, "error": str(exc)}

        out["sites"] = await asyncio.gather(*(one(s) for s in sites))
    return out


# ------------------------------------------------------------------ OAuth callback (called from main)
def _back(reason: str = "") -> RedirectResponse:
    response = RedirectResponse(PAGE + (f"?error={reason}" if reason else ""), status_code=303)
    response.delete_cookie(COOKIE, path="/auth/google")
    return response


async def finish(code: str | None, error: str | None, verifier: str) -> RedirectResponse:
    if error or not code:
        return _back("denied")
    try:
        tokens = await google_oauth.exchange_code(code, verifier, _client())
        if SCOPE not in tokens["scope"].split():
            return _back("scope")
        if not tokens.get("refresh_token"):
            return _back("no_refresh_token")
        identity = await google_oauth.fetch_identity(tokens["access_token"])
        _save(identity.email, tokens["refresh_token"])
    except google_oauth.OAuthError:
        return _back("sign_in")
    except (VaultError, sqlite3.Error):
        return _back("storage")
    return _back()


# ------------------------------------------------------------------ routes
def register(app: FastAPI) -> None:
    @app.get("/auth/google/start-gsc")
    def start_gsc(request: Request):
        half_set = bool(settings.gsc_google_client_id) != bool(settings.gsc_google_client_secret)
        if request.headers.get("sec-fetch-site") == "cross-site" or settings.missing_oauth_settings() or half_set:
            return _back("config")
        target = urlsplit(settings.google_redirect_uri)
        if request.url.netloc != target.netloc:
            return RedirectResponse(f"{target.scheme}://{target.netloc}/auth/google/start-gsc", status_code=303)
        binding = secrets.token_urlsafe(32)
        state, challenge = pending.begin(binding)
        url = google_oauth.authorize_url(state, challenge, ("openid", "email", SCOPE), include_granted=False, client=_client())
        response = RedirectResponse(url, status_code=303)
        response.set_cookie(COOKIE, binding, max_age=600, httponly=True, samesite="lax",
                            secure=settings.is_production, path="/auth/google")
        return response

    @app.get("/api/gsc/report")
    async def gsc_report(request: Request, start: str = "", end: str = "", site: str = ""):
        require_same_origin_write(request)  # other websites must not trigger API calls
        row = _stored()
        if not row:
            return {"connected": False}
        try:
            first, last = date.fromisoformat(start), date.fromisoformat(end)
        except ValueError:
            raise HTTPException(400, "Use dates like 2026-11-01.")
        if not 0 <= (last - first).days <= 400:
            raise HTTPException(400, "Choose a period of 400 days or less.")
        try:
            token = await google_oauth.access_token(json.loads(decrypt(row[1]))["refresh_token"], _client())
            return {"connected": True, "email": row[0], **await report(token, site, first, last)}
        except google_oauth.OAuthNetworkError as exc:
            raise HTTPException(503, str(exc))
        except google_oauth.OAuthError:
            raise HTTPException(401, "Google refused the Search Console sign-in. Disconnect and connect again.")
        except VaultError as exc:
            raise HTTPException(500, str(exc))
        except GscError as exc:
            raise HTTPException(502, str(exc))

    @app.delete("/api/gsc/connection")
    def gsc_disconnect(request: Request):
        require_same_origin_write(request)
        with closing(_db()) as db, db:
            db.execute("DELETE FROM gsc_connection")
        return {"disconnected": True}

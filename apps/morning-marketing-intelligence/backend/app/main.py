"""Morning Marketing Intelligence: local, reporting-only web app.

Route surface (kept deliberately small; tests assert it):
  GET    /                                   dashboard page
  GET    /static/*                           dashboard assets
  GET    /health                             liveness
  GET    /api/status                         settings status, connections (no secrets), reporting status
  GET    /api/google/connections             connected Google identities (no tokens)
  DELETE /api/google/connections/{id}        revoke at Google + delete locally (same-origin only)
  GET    /api/google-ads/reporting-status    reporting adapter status
  GET    /api/google-ads/accounts            accounts under the manager account (read-only)
  GET    /api/google-ads/overview            per-client totals for every active account (read-only, cached 30 min)
  GET    /api/google-ads/report.csv          one report (kind=campaigns|search_terms|conversion_actions|keywords|ads|call_details|changes|daily)
                                             for one account and period (read-only)
  GET    /api/workspace/findings             one client's stored findings and statuses (local, same-origin only)
  POST   /api/workspace/findings             record findings seen now; returns their stored status
  POST   /api/workspace/findings/{id}/status set a finding's status (new/reviewed/in_progress/resolved/dismissed)
  GET    /api/workspace/queue                open findings per client, counts only
  GET    /auth/google/start-gsc              begin the separate Search Console sign-in (see gsc.py)
  GET    /api/gsc/report                     Search Console properties, or one property's queries/pages (read-only)
  DELETE /api/gsc/connection                 delete the local Search Console token
  GET    /api/seranking/report               SE Ranking projects, or one project's keyword positions (read-only)
  GET    /api/ga4/report                     GA4 properties, or one property's traffic (read-only)
  POST   /api/report/pdf                     report page in, PDF download out (local Edge; same-origin only)
  GET    /auth/google/start                  begin OAuth (state + PKCE + browser binding)
  GET    /auth/google/callback               finish OAuth

There is no route that changes anything in a Google Ads account. The workspace routes write only to
var/workspace.sqlite3 on this computer.
Run only on 127.0.0.1 (see README). The Host header is checked against loopback names.
"""
from __future__ import annotations

import secrets
import sqlite3
import time
from datetime import datetime, timezone
from urllib.parse import urlsplit

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, RedirectResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import excel_report, ga4, gsc, google_ads, google_oauth, pdf_export, seranking, token_store, workspace_api, workspace_store
from .config import FRONTEND_DIR, settings
from .google_ads import reporting_status
from .security import pending_auth, require_same_origin_write

BINDING_COOKIE = "mmi_oauth_binding"
COOKIE_PATH = "/auth/google"
ERROR_REASONS = frozenset({"config", "cross_site", "denied", "state", "token_exchange", "scope",
                           "profile", "no_refresh_token", "storage"})
CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
       "connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; "
       "frame-ancestors 'none'")

app = FastAPI(title="Morning Marketing Intelligence", docs_url=None, redoc_url=None, openapi_url=None)
# Rejects any Host header other than 127.0.0.1 / localhost (blocks DNS-rebinding reads).
app.add_middleware(TrustedHostMiddleware, allowed_hosts=settings.allowed_hosts)


@app.middleware("http")
async def security_headers(request: Request, call_next):
    response = await call_next(request)
    headers = response.headers
    headers.setdefault("Content-Security-Policy", CSP)
    headers.setdefault("X-Content-Type-Options", "nosniff")
    headers.setdefault("X-Frame-Options", "DENY")
    headers.setdefault("Referrer-Policy", "no-referrer")
    headers.setdefault("Cross-Origin-Opener-Policy", "same-origin")
    if request.url.path.startswith(("/api/", "/auth/")):
        headers["Cache-Control"] = "no-store"
    else:
        headers.setdefault("Cache-Control", "no-cache")  # re-check page files so updates show without a hard refresh
    return response


def _back_to_dashboard(reason: str | None = None) -> RedirectResponse:
    if reason is None:
        target = "/?google_connection=success#connections"
    else:
        reason = reason if reason in ERROR_REASONS else "denied"
        target = f"/?google_connection=error&reason={reason}#connections"
    response = RedirectResponse(target, status_code=303)
    response.delete_cookie(BINDING_COOKIE, path=COOKIE_PATH)
    return response


# ------------------------------------------------------------------ pages
@app.get("/", include_in_schema=False)
def home():
    return FileResponse(FRONTEND_DIR / "index.html")


app.mount("/static", StaticFiles(directory=FRONTEND_DIR / "static"), name="static")
workspace_api.register(app)  # V2 findings ledger: local data only, never calls Google
gsc.register(app)  # Search Console, read-only, separate sign-in
seranking.register(app)  # SE Ranking positions, read-only
ga4.register(app)  # Google Analytics 4, read-only, service account
pdf_export.register(app)  # turns a built report page into a PDF download; local only, no Google calls


@app.get("/health")
def health():
    return {"status": "ok"}


# ------------------------------------------------------------------ status
@app.get("/api/status")
def status():
    missing = settings.missing_oauth_settings()
    try:
        connections, storage_error = token_store.list_public(), None
    except sqlite3.Error:
        connections, storage_error = [], "The local connection store could not be read."
    return {
        "data_mode": "live",
        "oauth": {
            "configured": not missing,
            "missing": missing,
            "redirect_problem": settings.redirect_uri_problem() if settings.google_redirect_uri else None,
            "cloud_project": settings.google_cloud_project_id or None,
            "redirect_uri": settings.google_redirect_uri or None,
        },
        "google_ads": reporting_status(),
        "connections": connections,
        "storage_error": storage_error,
    }


@app.get("/api/google/connections")
def connections():
    return {"connections": token_store.list_public()}


@app.get("/api/google-ads/reporting-status")
def ads_status():
    return reporting_status()


async def _ads_access_token(request: Request, connection_id: str) -> str:
    # Same guard as disconnect: other websites must not be able to trigger API calls.
    require_same_origin_write(request)
    if not settings.login_customer_id_valid:
        raise HTTPException(400, "Add GOOGLE_ADS_LOGIN_CUSTOMER_ID (10 digits, your manager account) to .env and restart.")
    if not token_store.is_connection_id(connection_id):
        raise HTTPException(404, "Connection not found.")
    try:
        refresh_token = token_store.get_refresh_token(connection_id)
    except token_store.StorageError:
        raise HTTPException(500, "The stored connection could not be read. Check TOKEN_ENCRYPTION_KEY.")
    if not refresh_token:
        raise HTTPException(404, "Connection not found.")
    try:
        return await google_oauth.access_token(refresh_token)
    except google_oauth.OAuthNetworkError as exc:
        raise HTTPException(503, str(exc))
    except google_oauth.OAuthError as exc:
        raise HTTPException(401, str(exc))


@app.get("/api/google-ads/accounts")
async def ads_accounts(request: Request, connection_id: str = ""):
    token = await _ads_access_token(request, connection_id)
    try:
        return {"accounts": await google_ads.list_accounts(token)}
    except google_ads.AdsError as exc:
        raise HTTPException(502, str(exc))


OVERVIEW_TTL = 1800  # seconds; one refresh of ~28 accounts uses ~85 of the 2,880 daily API operations
_overview_cache: dict[tuple, tuple[float, dict]] = {}


@app.get("/api/google-ads/overview")
async def ads_overview(request: Request, connection_id: str = "", start: str = "", end: str = "",
                       compare: bool = True, compare_start: str = "", compare_end: str = "", refresh: bool = False):
    try:
        first, last = google_ads.parse_period(start, end)
        custom = google_ads.parse_period(compare_start, compare_end) if compare and (compare_start or compare_end) else None
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    if (last - first).days > 400 or (custom and (custom[1] - custom[0]).days > 400):
        raise HTTPException(400, "Choose a period of 400 days or less.")
    key = (connection_id, settings.google_ads_login_customer_id, first, last, compare, custom)
    hit = _overview_cache.get(key)
    if hit and not refresh and time.monotonic() - hit[0] < OVERVIEW_TTL:
        require_same_origin_write(request)
        return {**hit[1], "cached": True}
    token = await _ads_access_token(request, connection_id)
    try:
        accounts = await google_ads.overview(token, first, last, compare, custom)
    except google_ads.AdsError as exc:
        if hit:  # Google refused (e.g. quota used up): show the last good pull, labelled, rather than nothing
            return {**hit[1], "cached": True, "stale": True, "warning": str(exc)}
        raise HTTPException(502, str(exc))
    prev = (custom or google_ads.previous_period(first, last)) if compare else (None, None)
    body = {"start": str(first), "end": str(last), "prev_start": prev[0] and str(prev[0]), "prev_end": prev[1] and str(prev[1]),
            "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "accounts": accounts}
    if not any(a["error"] for a in accounts):  # never keep a failed pull for 30 minutes
        if len(_overview_cache) >= 20:
            _overview_cache.clear()
        _overview_cache[key] = (time.monotonic(), body)
    return {**body, "cached": False}


@app.get("/api/google-ads/report.csv")
async def ads_report(request: Request, connection_id: str = "", customer_id: str = "", start: str = "", end: str = "",
                     kind: str = "campaigns"):
    try:
        if kind not in google_ads.REPORT_KINDS:
            raise ValueError("Unknown report kind.")
        first, last = google_ads.parse_period(start, end)
        if kind == "changes" and not google_ads.changes_window_ok(first):
            raise ValueError("Google Ads keeps change history for the last 30 days only. Choose a later start date.")
        google_ads.build_url("googleAds:search", customer_id)  # validates the 10-digit ID
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    token = await _ads_access_token(request, connection_id)
    try:
        text = await google_ads.report_csv(token, customer_id, kind, first, last)
    except google_ads.AdsError as exc:
        raise HTTPException(502, str(exc))
    name = f"google-ads_{kind.replace('_', '-')}_{customer_id}_{first}_to_{last}.csv"
    return Response(text, media_type="text/csv; charset=utf-8", headers={"Content-Disposition": f'attachment; filename="{name}"'})


@app.get("/api/google-ads/report.xlsx")
async def ads_report_xlsx(request: Request, connection_id: str = "", customer_id: str = "", start: str = "", end: str = "",
                          compare_start: str = "", compare_end: str = "", sections: str = ",".join(excel_report.SECTIONS), spend_only: bool = False):
    """Professional Excel report for one client (read-only Google Ads + the local findings ledger). A draft: never sent."""
    try:
        first, last = google_ads.parse_period(start, end)
        prev = google_ads.parse_period(compare_start, compare_end) if compare_start or compare_end else None
        if (last - first).days > 400 or (prev and (prev[1] - prev[0]).days > 400):
            raise ValueError("Choose a period of 400 days or less.")
        chosen = {s for s in sections.split(",") if s}
        if not chosen or not chosen <= set(excel_report.SECTIONS):
            raise ValueError("Unknown report section.")
        google_ads.build_url("googleAds:search", customer_id)  # validates the 10-digit ID
    except ValueError as exc:
        raise HTTPException(400, str(exc))
    token = await _ads_access_token(request, connection_id)
    try:
        data, name = await excel_report.build(token, customer_id, first, last, prev, chosen, spend_only)
    except google_ads.AdsError as exc:
        raise HTTPException(502, str(exc))
    except workspace_store.WorkspaceError as exc:
        raise HTTPException(503, str(exc))
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{name}"'})


# ------------------------------------------------------------------ OAuth
@app.get("/auth/google/start")
def auth_start(request: Request):
    if request.headers.get("sec-fetch-site") == "cross-site":
        return _back_to_dashboard("cross_site")
    if settings.missing_oauth_settings():
        return _back_to_dashboard("config")
    target = urlsplit(settings.google_redirect_uri)
    if request.url.netloc != target.netloc:
        # The browser-binding cookie must live on the same host as the callback.
        return RedirectResponse(f"{target.scheme}://{target.netloc}/auth/google/start", status_code=303)
    binding = secrets.token_urlsafe(32)
    state, challenge = pending_auth.begin(binding)
    response = RedirectResponse(google_oauth.authorize_url(state, challenge), status_code=303)
    response.set_cookie(BINDING_COOKIE, binding, max_age=600, httponly=True, samesite="lax",
                        secure=settings.is_production, path=COOKIE_PATH)
    return response


@app.get("/auth/google/callback")
async def auth_callback(request: Request, code: str | None = None, state: str | None = None,
                        error: str | None = None):
    gsc_verifier = gsc.pending.consume(state, request.cookies.get(gsc.COOKIE))
    if gsc_verifier:
        return await gsc.finish(code, error, gsc_verifier)
    # Consume the attempt first so a state value can never be replayed, whatever happens next.
    verifier = pending_auth.consume(state, request.cookies.get(BINDING_COOKIE))
    if error:
        return _back_to_dashboard("denied")
    if not verifier:
        return _back_to_dashboard("state")
    if not code:
        return _back_to_dashboard("denied")
    try:
        tokens = await google_oauth.exchange_code(code, verifier)
    except google_oauth.OAuthError:
        return _back_to_dashboard("token_exchange")
    if google_oauth.ADWORDS_SCOPE not in tokens["scope"].split():
        if tokens.get("refresh_token"):
            await google_oauth.revoke(tokens["refresh_token"])
        return _back_to_dashboard("scope")
    try:
        identity = await google_oauth.fetch_identity(tokens["access_token"])
    except google_oauth.OAuthError:
        return _back_to_dashboard("profile")
    try:
        if not tokens.get("refresh_token") and not token_store.has_connection(identity.sub):
            return _back_to_dashboard("no_refresh_token")
        token_store.save(identity.sub, identity.email, tokens.get("refresh_token"), tokens["scope"])
    except (token_store.StorageError, sqlite3.Error):
        return _back_to_dashboard("storage")
    return _back_to_dashboard(None)


@app.delete("/api/google/connections/{connection_id}")
async def disconnect(connection_id: str, request: Request):
    require_same_origin_write(request)
    if not token_store.is_connection_id(connection_id):
        raise HTTPException(404, "Connection not found.")
    try:
        refresh_token = token_store.get_refresh_token(connection_id)
    except token_store.StorageError:
        refresh_token = None
    revoked = await google_oauth.revoke(refresh_token) if refresh_token else False
    _overview_cache.clear()  # never serve data fetched with a connection that no longer exists
    if not token_store.delete(connection_id):
        raise HTTPException(404, "Connection not found.")
    return {"disconnected": True, "revoked_at_google": revoked}

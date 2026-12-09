"""End-to-end API tests: route surface, Host check, OAuth flow, token non-disclosure, disconnect.

Google is replaced by FakeGoogle through httpx.MockTransport. No real network call is made.
"""
from __future__ import annotations

import base64
import hashlib
import unittest
import uuid
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend.app import google_oauth, token_store
from backend.app.config import settings
from backend.app.main import BINDING_COOKIE, app
from tests._support import IsolatedSettings

BASE = "http://127.0.0.1:8000"
ADS_SCOPE = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/adwords"
SECRET_REFRESH = "1//api-test-refresh-token-DO-NOT-LEAK"
SECRET_ACCESS = "ya29.api-test-access-token-DO-NOT-LEAK"
WRITE_HEADERS = {"X-MMI-Request": "1"}


class FakeGoogle:
    def __init__(self):
        self.scope = ADS_SCOPE
        self.refresh = SECRET_REFRESH
        self.token_status = 200
        self.sub = "google-sub-1"
        self.email = "tester@example.com"
        self.requests: list[httpx.Request] = []

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        url = str(request.url)
        if url.startswith(google_oauth.TOKEN_URL):
            if self.token_status != 200:
                return httpx.Response(self.token_status, json={"error": "invalid_grant"})
            body = {"access_token": SECRET_ACCESS, "expires_in": 3599, "scope": self.scope,
                    "token_type": "Bearer", "id_token": "header.payload.signature"}
            if self.refresh:
                body["refresh_token"] = self.refresh
            return httpx.Response(200, json=body)
        if url.startswith(google_oauth.USERINFO_URL):
            return httpx.Response(200, json={"sub": self.sub, "email": self.email, "email_verified": True})
        if url.startswith(google_oauth.REVOKE_URL):
            return httpx.Response(200)
        return httpx.Response(599, text="unexpected URL in test")

    def calls_to(self, prefix: str) -> list[httpx.Request]:
        return [r for r in self.requests if str(r.url).startswith(prefix)]

    @staticmethod
    def form(request: httpx.Request) -> dict[str, str]:
        return {k: v[0] for k, v in parse_qs(request.content.decode()).items()}


class ApiTestBase(IsolatedSettings, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.google = FakeGoogle()
        google_oauth.transport = httpx.MockTransport(self.google.handler)
        self.client = TestClient(app, base_url=BASE, follow_redirects=False)

    def tearDown(self):
        google_oauth.transport = None
        self.client.close()
        super().tearDown()

    def start(self, client: TestClient | None = None):
        response = (client or self.client).get("/auth/google/start")
        self.assertEqual(response.status_code, 303)
        return response, {k: v[0] for k, v in parse_qs(urlsplit(response.headers["location"]).query).items()}

    def connect(self) -> httpx.Response:
        _, params = self.start()
        return self.client.get("/auth/google/callback", params={"code": "unit-test-code", "state": params["state"]})

    def assert_reason(self, response: httpx.Response, reason: str):
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], f"/?google_connection=error&reason={reason}#connections")


class RouteSurfaceTests(ApiTestBase):
    EXPECTED = {
        ("GET", "/"), ("GET", "/health"), ("GET", "/api/status"), ("GET", "/api/google/connections"),
        ("GET", "/api/google-ads/reporting-status"), ("GET", "/api/google-ads/accounts"),
        ("GET", "/api/google-ads/report.csv"), ("GET", "/api/google-ads/report.xlsx"), ("GET", "/api/google-ads/overview"), ("GET", "/auth/google/start"),
        ("GET", "/auth/google/callback"), ("DELETE", "/api/google/connections/{connection_id}"),
        # V2 workspace (local findings ledger; never calls Google — see tests/test_workspace.py)
        ("GET", "/auth/google/start-gsc"), ("GET", "/api/gsc/report"), ("DELETE", "/api/gsc/connection"),
        ("GET", "/api/seranking/report"), ("GET", "/api/seranking/report.xlsx"),
        ("GET", "/api/ga4/report"), ("POST", "/api/report/pdf"),
        ("GET", "/api/workspace/findings"), ("POST", "/api/workspace/findings"),
        ("POST", "/api/workspace/findings/{finding_id}/status"), ("GET", "/api/workspace/queue"),
        ("GET", "/api/workspace/checklist"), ("POST", "/api/workspace/checklist"), ("POST", "/api/workspace/checklist/{item_id}"),
        ("GET", "/api/workspace/profile"), ("POST", "/api/workspace/profile"),
        ("GET", "/api/workspace/experiments"), ("POST", "/api/workspace/experiments"),
        ("GET", "/api/workspace/knowledge"), ("POST", "/api/workspace/knowledge"),
        ("GET", "/api/workspace/asset-drafts"), ("POST", "/api/workspace/asset-drafts"),
    }
    # Writes allowed: disconnect, and the local workspace ledger. Still an exact set.
    LOCAL_WRITES = {("POST", "/api/report/pdf"), ("POST", "/api/workspace/findings"), ("POST", "/api/workspace/findings/{finding_id}/status"),
                    ("POST", "/api/workspace/checklist"), ("POST", "/api/workspace/checklist/{item_id}"),
                    ("POST", "/api/workspace/profile"), ("POST", "/api/workspace/experiments"),
                    ("POST", "/api/workspace/knowledge"), ("POST", "/api/workspace/asset-drafts")}

    def routes(self):
        return {(m, r.path) for r in app.routes if isinstance(r, APIRoute) for m in r.methods}

    def test_route_surface_is_exactly_the_reporting_only_set(self):
        self.assertEqual(self.routes(), self.EXPECTED)

    def test_no_route_is_hidden_from_the_surface_check(self):
        # Newer FastAPI wraps include_router() in an object this check cannot see; only plain routes and /static allowed.
        others = [r for r in app.routes if not isinstance(r, APIRoute)]
        self.assertEqual([getattr(r, "path", type(r).__name__) for r in others], ["/static"])

    def test_no_route_mentions_mutation(self):
        for _, path in self.routes():
            for word in ("mutate", "upload", "budget", "bid", "campaign"):
                self.assertNotIn(word, path.lower())

    def test_only_write_routes_are_disconnect_and_local_workspace(self):
        writes = {(m, p) for m, p in self.routes() if m != "GET"}
        self.assertEqual(writes, {("DELETE", "/api/google/connections/{connection_id}"), ("DELETE", "/api/gsc/connection")} | self.LOCAL_WRITES)
        # The PDF route only turns a page the browser already built into a download; it reads and writes no data.
        self.assertTrue(all(p.startswith("/api/workspace/") or p == "/api/report/pdf" for _, p in self.LOCAL_WRITES))

    def test_api_docs_are_disabled(self):
        for path in ("/docs", "/redoc", "/openapi.json"):
            self.assertEqual(self.client.get(path).status_code, 404, path)


class HostAndHeaderTests(ApiTestBase):
    def test_foreign_host_header_is_rejected(self):
        for host in ("attacker.example", "attacker.example:8000", "192.168.1.20:8000"):
            self.assertEqual(self.client.get("/api/status", headers={"host": host}).status_code, 400, host)

    def test_security_headers(self):
        page = self.client.get("/")
        self.assertEqual(page.status_code, 200)
        self.assertIn("script-src 'self'", page.headers["content-security-policy"])
        self.assertIn("frame-ancestors 'none'", page.headers["content-security-policy"])
        self.assertEqual(page.headers["x-frame-options"], "DENY")
        self.assertEqual(page.headers["x-content-type-options"], "nosniff")
        self.assertEqual(self.client.get("/api/status").headers["cache-control"], "no-store")

    def test_page_has_no_inline_script(self):
        html = self.client.get("/").text
        self.assertNotIn("<script>", html)
        self.assertIn('src="static/app.js"', html)


class StatusTests(ApiTestBase):
    def test_reports_missing_settings_without_values(self):
        settings.google_client_id = ""
        body = self.client.get("/api/status").json()
        self.assertFalse(body["oauth"]["configured"])
        self.assertIn("GOOGLE_CLIENT_ID", body["oauth"]["missing"])
        self.assertFalse(body["google_ads"]["enabled"])
        self.assertEqual(body["data_mode"], "live")

    def test_no_secret_or_token_is_ever_returned(self):
        self.assertEqual(self.connect().headers["location"], "/?google_connection=success#connections")
        for path in ("/api/status", "/api/google/connections", "/api/google-ads/reporting-status"):
            text = self.client.get(path).text
            for secret in (SECRET_REFRESH, SECRET_ACCESS, settings.google_client_secret,
                           settings.token_encryption_key, "refresh_token", "access_token", "id_token"):
                self.assertNotIn(secret, text, f"{secret!r} leaked by {path}")


class OAuthStartTests(ApiTestBase):
    def test_requires_configuration(self):
        settings.google_client_secret = ""
        self.assert_reason(self.client.get("/auth/google/start"), "config")

    def test_redirects_to_google_with_state_and_pkce(self):
        response, params = self.start()
        self.assertTrue(response.headers["location"].startswith(google_oauth.AUTHORIZE_URL + "?"))
        self.assertEqual(params["code_challenge_method"], "S256")
        self.assertEqual(len(params["code_challenge"]), 43)
        self.assertGreaterEqual(len(params["state"]), 40)
        self.assertEqual(params["access_type"], "offline")
        self.assertEqual(params["redirect_uri"], settings.google_redirect_uri)
        self.assertIn("https://www.googleapis.com/auth/adwords", params["scope"].split())
        self.assertNotIn("client_secret", params)
        self.assertNotIn(settings.google_client_secret, response.headers["location"])
        cookie = response.headers["set-cookie"].lower()
        self.assertIn(BINDING_COOKIE, cookie)
        self.assertIn("httponly", cookie)
        self.assertIn("samesite=lax", cookie)
        self.assertIn("path=/auth/google", cookie)

    def test_cross_site_start_is_refused(self):
        self.assert_reason(self.client.get("/auth/google/start", headers={"sec-fetch-site": "cross-site"}), "cross_site")

    def test_localhost_is_moved_to_the_redirect_host(self):
        response = self.client.get("http://localhost:8000/auth/google/start")
        self.assertEqual(response.status_code, 303)
        self.assertEqual(response.headers["location"], "http://127.0.0.1:8000/auth/google/start")
        self.assertNotIn("set-cookie", response.headers)


class OAuthCallbackTests(ApiTestBase):
    def test_full_flow_stores_one_encrypted_connection(self):
        _, params = self.start()
        response = self.client.get("/auth/google/callback", params={"code": "unit-test-code", "state": params["state"]})
        self.assertEqual(response.headers["location"], "/?google_connection=success#connections")
        token_form = FakeGoogle.form(self.google.calls_to(google_oauth.TOKEN_URL)[0])
        verifier = token_form["code_verifier"]
        expected = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
        self.assertEqual(expected, params["code_challenge"], "token request must prove the PKCE challenge")
        self.assertEqual(token_form["redirect_uri"], settings.google_redirect_uri)
        rows = token_store.list_public()
        self.assertEqual([r["email"] for r in rows], ["tester@example.com"])
        self.assertEqual(token_store.get_refresh_token(rows[0]["connection_id"]), SECRET_REFRESH)
        self.assertNotIn(SECRET_REFRESH.encode(), settings.token_db_path.read_bytes())
        self.assertNotIn(SECRET_ACCESS.encode(), settings.token_db_path.read_bytes())
        self.assertNotIn(SECRET_REFRESH, response.text + str(response.headers))

    def test_state_cannot_be_replayed(self):
        _, params = self.start()
        query = {"code": "unit-test-code", "state": params["state"]}
        self.assertEqual(self.client.get("/auth/google/callback", params=query).headers["location"],
                         "/?google_connection=success#connections")
        self.assert_reason(self.client.get("/auth/google/callback", params=query), "state")

    def test_forged_state_is_rejected_before_any_google_call(self):
        self.start()
        self.assert_reason(self.client.get("/auth/google/callback", params={"code": "c", "state": "forged"}), "state")
        self.assertEqual(self.google.requests, [])

    def test_callback_in_another_browser_is_rejected(self):
        _, params = self.start()
        with TestClient(app, base_url=BASE, follow_redirects=False) as other_browser:
            response = other_browser.get("/auth/google/callback", params={"code": "c", "state": params["state"]})
        self.assert_reason(response, "state")
        self.assertEqual(self.google.requests, [])

    def test_user_denial(self):
        _, params = self.start()
        response = self.client.get("/auth/google/callback", params={"error": "access_denied", "state": params["state"]})
        self.assert_reason(response, "denied")
        self.assertEqual(self.google.requests, [])

    def test_missing_ads_permission_is_revoked_and_not_stored(self):
        self.google.scope = "openid https://www.googleapis.com/auth/userinfo.email"
        self.assert_reason(self.connect(), "scope")
        self.assertEqual(token_store.list_public(), [])
        self.assertEqual(len(self.google.calls_to(google_oauth.REVOKE_URL)), 1)

    def test_token_exchange_failure(self):
        self.google.token_status = 400
        self.assert_reason(self.connect(), "token_exchange")
        self.assertEqual(token_store.list_public(), [])

    def test_new_connection_without_refresh_token(self):
        self.google.refresh = None
        self.assert_reason(self.connect(), "no_refresh_token")
        self.assertEqual(token_store.list_public(), [])

    def test_same_google_account_twice_is_one_connection(self):
        self.connect()
        self.connect()
        self.assertEqual(len(token_store.list_public()), 1)

    def test_two_google_accounts_are_two_connections(self):
        self.connect()
        self.google.sub, self.google.email, self.google.refresh = "google-sub-2", "second@example.com", "1//second"
        self.connect()
        self.assertEqual(sorted(r["email"] for r in token_store.list_public()), ["second@example.com", "tester@example.com"])

    def test_error_redirect_never_reflects_input(self):
        response = self.client.get("/auth/google/callback", params={"state": "<script>alert(1)</script>", "code": "x"})
        self.assert_reason(response, "state")
        self.assertNotIn("script", response.headers["location"])


class DisconnectTests(ApiTestBase):
    def connected_id(self) -> str:
        self.connect()
        return token_store.list_public()[0]["connection_id"]

    def test_requires_same_origin_header(self):
        cid = self.connected_id()
        self.assertEqual(self.client.delete(f"/api/google/connections/{cid}").status_code, 403)
        self.assertEqual(len(token_store.list_public()), 1)

    def test_cross_site_request_is_rejected_even_with_header(self):
        cid = self.connected_id()
        headers = {**WRITE_HEADERS, "Sec-Fetch-Site": "cross-site"}
        self.assertEqual(self.client.delete(f"/api/google/connections/{cid}", headers=headers).status_code, 403)

    def test_foreign_origin_is_rejected(self):
        cid = self.connected_id()
        headers = {**WRITE_HEADERS, "Origin": "http://attacker.example"}
        self.assertEqual(self.client.delete(f"/api/google/connections/{cid}", headers=headers).status_code, 403)
        self.assertEqual(len(token_store.list_public()), 1)

    def test_disconnect_revokes_at_google_then_deletes(self):
        cid = self.connected_id()
        headers = {**WRITE_HEADERS, "Origin": BASE, "Sec-Fetch-Site": "same-origin"}
        response = self.client.delete(f"/api/google/connections/{cid}", headers=headers)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"disconnected": True, "revoked_at_google": True})
        revokes = self.google.calls_to(google_oauth.REVOKE_URL)
        self.assertEqual(FakeGoogle.form(revokes[-1])["token"], SECRET_REFRESH)
        self.assertEqual(token_store.list_public(), [])
        self.assertNotIn(SECRET_REFRESH, response.text)

    def test_unknown_or_malformed_ids(self):
        self.connected_id()
        for cid in ("not-a-uuid", str(uuid.uuid4())):
            self.assertEqual(self.client.delete(f"/api/google/connections/{cid}", headers=WRITE_HEADERS).status_code, 404)
        self.assertEqual(len(token_store.list_public()), 1)


if __name__ == "__main__":
    unittest.main()

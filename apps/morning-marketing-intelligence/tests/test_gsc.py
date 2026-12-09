"""Search Console: sites + totals, previous period, one failing property, read-only scope. Fake Google only."""
from __future__ import annotations

import asyncio
import unittest
from datetime import date
from urllib.parse import parse_qs, urlsplit

import httpx
from fastapi.testclient import TestClient

from backend.app import google_oauth, gsc
from backend.app.config import settings
from backend.app.main import app
from tests._support import IsolatedSettings


def fake(request: httpx.Request) -> httpx.Response:
    if request.method == "GET":
        return httpx.Response(200, json={"siteEntry": [
            {"siteUrl": "sc-domain:ok.example", "permissionLevel": "siteOwner"},
            {"siteUrl": "https://bad.example/", "permissionLevel": "siteRestrictedUser"},
            {"siteUrl": "https://no.example/", "permissionLevel": "siteUnverifiedUser"}]})
    if "bad.example" in str(request.url):
        return httpx.Response(403, json={})
    return httpx.Response(200, json={"rows": [{"clicks": 5, "impressions": 50, "ctr": 0.1, "position": 3.0}]})


class GscTests(IsolatedSettings, unittest.TestCase):
    def setUp(self):
        super().setUp()
        google_oauth.transport = httpx.MockTransport(fake)
        self.addCleanup(setattr, google_oauth, "transport", None)

    def test_report(self):
        out = asyncio.run(gsc.report("t", "", date(2026, 11, 1), date(2026, 11, 28)))
        self.assertEqual((out["prev_start"], out["prev_end"]), ("2026-10-04", "2026-10-31"))
        bad, ok = out["sites"]
        self.assertIn("403", bad["error"])
        self.assertEqual(ok["now"]["clicks"], 5)

    def test_sign_in_asks_for_read_only_and_not_the_ads_scope(self):
        client = TestClient(app, base_url="http://127.0.0.1:8000")
        location = client.get("/auth/google/start-gsc", follow_redirects=False).headers["location"]
        params = parse_qs(urlsplit(location).query)
        self.assertEqual(params["scope"], ["openid email " + gsc.SCOPE])
        self.assertEqual(params["include_granted_scopes"], ["false"])

    def test_own_client_is_used_for_search_console_only(self):
        settings.gsc_google_client_id, settings.gsc_google_client_secret = "gsc-id", "gsc-secret"
        client = TestClient(app, base_url="http://127.0.0.1:8000")
        location = client.get("/auth/google/start-gsc", follow_redirects=False).headers["location"]
        self.assertEqual(parse_qs(urlsplit(location).query)["client_id"], ["gsc-id"])
        self.assertIn(settings.google_client_id, google_oauth.authorize_url("s", "c"))

        sent = []

        def token_endpoint(request: httpx.Request) -> httpx.Response:
            sent.append(parse_qs(request.content.decode()))
            return httpx.Response(200, json={"access_token": "a"})

        google_oauth.transport = httpx.MockTransport(token_endpoint)
        asyncio.run(google_oauth.exchange_code("code", "verifier", gsc._client()))
        asyncio.run(google_oauth.access_token("refresh", gsc._client()))
        for body in sent:
            self.assertEqual((body["client_id"], body["client_secret"]), (["gsc-id"], ["gsc-secret"]))

    def test_half_configured_own_client_is_an_error(self):
        settings.gsc_google_client_id = "gsc-id"
        client = TestClient(app, base_url="http://127.0.0.1:8000")
        location = client.get("/auth/google/start-gsc", follow_redirects=False).headers["location"]
        self.assertIn("error=config", location)

    def test_report_needs_the_app_header_and_a_connection(self):
        client = TestClient(app, base_url="http://127.0.0.1:8000")
        self.assertEqual(client.get("/api/gsc/report").status_code, 403)
        self.assertEqual(client.get("/api/gsc/report", headers={"x-mmi-request": "1"}).json(), {"connected": False})

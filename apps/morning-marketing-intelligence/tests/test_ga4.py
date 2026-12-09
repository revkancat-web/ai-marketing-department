"""GA4: read-only scope, fixed hosts, key never in answers. Fake Google and a throwaway key only."""
from __future__ import annotations

import base64
import json
import unittest
from urllib.parse import parse_qs

import httpx
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from backend.app import ga4
from backend.app.config import settings
from backend.app.main import app
from tests._support import IsolatedSettings

PEM = rsa.generate_private_key(public_exponent=65537, key_size=2048).private_bytes(
    serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()


class Ga4Tests(IsolatedSettings, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.sent = []
        ga4.transport = httpx.MockTransport(self.fake)
        self.addCleanup(setattr, ga4, "transport", None)
        self.client = TestClient(app, base_url="http://127.0.0.1:8000")

    def fake(self, request: httpx.Request) -> httpx.Response:
        self.sent.append(request)
        if request.url.host == "oauth2.googleapis.com":
            return httpx.Response(200, json={"access_token": "unit-test-access"})
        if request.url.host == "analyticsadmin.googleapis.com":
            return httpx.Response(200, json={"accountSummaries": [{"displayName": "Shop", "propertySummaries": [
                {"property": "properties/123", "displayName": "Shop web"}]}]})
        values = [{"value": "10"}, {"value": "8"}, {"value": "0.5"}, {"value": "2"}]
        return httpx.Response(200, json={"rows": [{"dimensionValues": [{"value": "Direct"}], "metricValues": values}],
                                         "totals": [{"metricValues": values}]})

    def key(self, text=None):
        settings.ga4_key_path.write_text(text or json.dumps(
            {"client_email": "reader@unit.test", "private_key": PEM, "token_uri": "https://evil.test/"}), encoding="utf-8")

    def report(self, **params):
        return self.client.get("/api/ga4/report", params=params, headers={"x-mmi-request": "1"})

    def test_needs_the_app_header_and_a_key(self):
        self.assertEqual(self.client.get("/api/ga4/report").status_code, 403)
        self.assertEqual(self.report().json(), {"configured": False})
        self.assertEqual(self.sent, [])

    def test_lists_and_reports_read_only(self):
        self.key()
        listed = self.report()
        self.assertEqual(listed.json()["properties"], [{"id": "123", "name": "Shop web", "account": "Shop"}])
        out = self.report(property_id="123", start="2026-11-01", end="2026-11-30")
        self.assertEqual(out.json()["totals"]["sessions"], 10)
        self.assertEqual(out.json()["tables"][0]["rows"][0]["key"], "Direct")
        self.assertEqual(out.json()["prev_start"], "2026-10-02")
        self.assertNotIn("PRIVATE", listed.text + out.text)
        claims = parse_qs(self.sent[0].content.decode())["assertion"][0].split(".")[1]
        self.assertEqual(json.loads(base64.urlsafe_b64decode(claims + "=="))["scope"], ga4.SCOPE)
        for request in self.sent:
            self.assertIn(request.url.host, ("oauth2.googleapis.com", "analyticsadmin.googleapis.com",
                                             "analyticsdata.googleapis.com"))
            if request.url.host == "analyticsdata.googleapis.com":
                self.assertTrue(request.url.path.endswith(":runReport"))

    def test_ads_view_filters_every_query_to_google_cpc(self):
        self.key()
        self.assertEqual(self.report(property_id="123", start="2026-11-01", end="2026-11-30", view="ads").status_code, 200)
        queries = [json.loads(r.content) for r in self.sent if r.url.host == "analyticsdata.googleapis.com"]
        self.assertEqual(len(queries), 4 + len(ga4.VIEWS["ads"]))
        self.assertTrue(all(q["dimensionFilter"] == ga4.ADS_ONLY for q in queries))
        self.assertEqual(self.report(property_id="123", start="2026-11-01", end="2026-11-30", view="x").status_code, 400)

    def test_utm_view_leaves_google_ads_out(self):
        self.key()
        self.assertEqual(self.report(property_id="123", start="2026-11-01", end="2026-11-30", view="utm").status_code, 200)
        queries = [json.loads(r.content) for r in self.sent if r.url.host == "analyticsdata.googleapis.com"]
        self.assertTrue(all(q["dimensionFilter"] == {"notExpression": ga4.ADS_ONLY} for q in queries))

    def test_minute_rows_join_into_one_visit(self):
        def row(minute, city="CityA", events=0):
            return {"cells": [minute, "c", "k", city, "mobile", "/"], "sessions": 1, "userEngagementDuration": 10, "keyEvents": events}

        out = ga4._visits([row("202612070845"), row("202612070731"), row("202612070734", events=1), row("202612070732", "Dallas")])
        self.assertEqual([(v["cells"][0], v["cells"][3], v["userEngagementDuration"], v["keyEvents"]) for v in out],
                         [("202612070845", "CityA", 10, 0), ("202612070732", "Dallas", 10, 0), ("202612070731", "CityA", 20, 1)])

    def test_bad_key_file_gives_a_plain_message(self):
        self.key('{"private_key": "secret-text", "client_email": "a@b"}')
        response = self.report()
        self.assertEqual(response.status_code, 502)
        self.assertNotIn("secret-text", response.text)


if __name__ == "__main__":
    unittest.main()

"""SE Ranking: GET only, approved paths only, no guest link or key in answers. Fake SE Ranking only."""
from __future__ import annotations

import asyncio
import io
import unittest
import zipfile
from xml.etree import ElementTree

import httpx
from fastapi.testclient import TestClient

from backend.app import seranking
from backend.app.config import settings
from backend.app.main import app
from tests._support import IsolatedSettings

APP_HEADER = {"x-mmi-request": "1"}


class SeRankingTests(IsolatedSettings, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.sent = []
        seranking.transport = httpx.MockTransport(self.fake)
        self.addCleanup(setattr, seranking, "transport", None)
        self.client = TestClient(app, base_url="http://127.0.0.1:8000")

    def fake(self, request: httpx.Request) -> httpx.Response:
        self.sent.append(request)
        path = request.url.path.removeprefix("/v1/project-management/")
        if path == "sites":
            return httpx.Response(200, json=[{"id": 7, "title": "Store", "name": "store.example", "is_active": 1,
                                              "guest_link": "https://seranking.com/guest.html?hash=secret"}])
        if path == "sites/search-engines":
            return httpx.Response(200, json=[{"site_engine_id": 1, "region_name": "Austin"}])
        if path == "keywords":
            return httpx.Response(200, json=[{"id": "11", "name": "fridge"}, {"id": "12", "name": "washer"}])
        return httpx.Response(200, json=[{"site_engine_id": 1, "keywords": [
            {"id": "12", "positions": [{"date": "2026-11-30", "pos": 0}]},
            {"id": "11", "volume": 390, "positions": [{"date": "2026-11-30", "pos": 4}, {"date": "2026-11-01", "pos": 9}]}]}])

    def report(self, **params):
        return self.client.get("/api/seranking/report", params=params, headers=APP_HEADER)

    def test_needs_the_app_header_and_a_key(self):
        self.assertEqual(self.client.get("/api/seranking/report").status_code, 403)
        self.assertEqual(self.report().json(), {"configured": False})
        self.assertEqual(self.sent, [])

    def test_projects_and_positions_only_read(self):
        settings.seranking_api_key = "unit-test-key"
        listed = self.report()
        self.assertEqual(listed.json()["projects"], [{"id": 7, "title": "Store", "site": "store.example", "active": True}])
        self.assertNotIn("guest", listed.text)

        out = self.report(site_id="7", start="2026-11-01", end="2026-11-30")
        engine = out.json()["engines"][0]
        self.assertEqual(engine["engine"], "Austin")
        self.assertEqual([(k["keyword"], k["now"], k["before"]) for k in engine["keywords"]],
                         [("fridge", 4, 9), ("washer", None, None)])
        self.assertNotIn("unit-test-key", listed.text + out.text)
        for request in self.sent:
            self.assertEqual((request.method, request.url.host), ("GET", "api.seranking.com"))
            self.assertIn(request.url.path.removeprefix("/v1/project-management/"), seranking.PATHS)
            self.assertEqual(request.headers["authorization"], "Token unit-test-key")

    def test_excel_report(self):
        settings.seranking_api_key = "unit-test-key"
        out = self.client.get("/api/seranking/report.xlsx", headers=APP_HEADER,
                              params={"site_id": "7", "start": "2026-11-01", "end": "2026-11-30"})
        self.assertEqual(out.status_code, 200)
        self.assertIn('filename="store_se-ranking_2026-11-01_to_2026-11-30.xlsx"', out.headers["content-disposition"])
        with zipfile.ZipFile(io.BytesIO(out.content)) as z:
            parts = {n: z.read(n).decode() for n in z.namelist()}
        for xml in parts.values():
            ElementTree.fromstring(xml.encode())  # a broken part would stop Excel opening the file
        summary = parts["xl/worksheets/sheet1.xml"]
        self.assertIn("Store: keyword rankings", summary)
        self.assertIn("dataBar", summary)
        self.assertIn("fridge", parts["xl/worksheets/sheet2.xml"])
        self.assertNotIn("unit-test-key", "".join(parts.values()))

    def test_excel_numbers(self):
        row = lambda now, before, date="d": {"keyword": "k", "entries": 1, "volume": 1, "now": now, "before": before,
                                             "now_date": date, "before_date": date}
        # Same rows and answers as tests/check_seranking_summary.js.
        rows = [row(2, 5), row(12, 8), row(4, 4), row(9, None), row(None, 3), row(None, None), row(None, None, None)]
        kpis, bands, _ = seranking._summary_rows(rows)
        self.assertEqual([(k[1][0], k[2][0]) for k in kpis if "Average" not in k[0][0]],
                         [(1, 1), (3, 4), (1, None), (1, None), (2, 2)])
        self.assertEqual([round(kpis[2][i][0], 1) for i in (1, 2, 3)], [6.0, 5.7, -0.3])
        worst = seranking._summary_rows([row(6, 5), row(30, 8), row(None, 9), row(None, 3), row(2, 5)])[2]
        self.assertEqual([(r["now"], r["before"]) for r in worst], [(None, 3), (None, 9), (30, 8), (6, 5)])

    def test_repeated_keyword_is_flagged_not_merged(self):
        settings.seranking_api_key = "unit-test-key"

        def twice(request: httpx.Request) -> httpx.Response:
            path = request.url.path.removeprefix("/v1/project-management/")
            if path == "sites/search-engines":
                return httpx.Response(200, json=[{"site_engine_id": 2, "region_name": None}])
            if path == "keywords":
                return httpx.Response(200, json=[{"id": "1", "name": "fridge"}, {"id": "2", "name": "Fridge"}])
            return httpx.Response(200, json=[{"site_engine_id": 2, "keywords": [{"id": "1"}, {"id": "2"}]}])

        seranking.transport = httpx.MockTransport(twice)
        engine = self.report(site_id="7", start="2026-11-01", end="2026-11-30").json()["engines"][0]
        self.assertEqual((engine["engine"], engine["different_keywords"]), ("No city set", 1))
        self.assertEqual([k["entries"] for k in engine["keywords"]], [2, 2])

    def test_other_paths_are_never_called(self):
        async def go():
            async with seranking._client() as client:
                await seranking._get(client, "sites/positions/recheck")

        with self.assertRaises(seranking.SeRankingError):
            asyncio.run(go())
        self.assertEqual(self.sent, [])

    def test_refused_key_gives_a_plain_message(self):
        settings.seranking_api_key = "wrong"
        seranking.transport = httpx.MockTransport(lambda request: httpx.Response(403, json={"message": "Incorrect token"}))
        response = self.report()
        self.assertEqual(response.status_code, 502)
        self.assertIn("refused the key", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()

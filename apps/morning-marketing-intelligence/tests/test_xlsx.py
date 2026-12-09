"""Excel report: the stdlib .xlsx writer produces valid Office Open XML, and the report route is read-only and per client."""
from __future__ import annotations

import io
import json
import unittest
import zipfile
from xml.etree import ElementTree as ET

from backend.app import xlsx
from tests.test_reporting import CLIENT, OTHER_KINDS, SAME_ORIGIN, ReportingBase

NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}


def parts(data: bytes) -> dict[str, ET.Element]:
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return {n: ET.fromstring(z.read(n)) for n in z.namelist()}  # every part must be well-formed XML


class WriterTests(unittest.TestCase):
    def test_valid_workbook_types_and_formatting(self):
        data = xlsx.workbook([
            {"name": "KPI: Comparison/Q4", "rows": [[("Metric", xlsx.HEADER), ("Value", xlsx.HEADER)], [("Spend", 0), (1234.5, xlsx.MONEY)],
                                                    [("Missing", 0), (None, xlsx.MONEY)], [("Bad\x01char <&>", 0), (0.25, xlsx.GOOD_PCT)]],
             "widths": [20, 12], "header_row": 1},
            {"name": "KPI: Comparison/Q4", "rows": [[("x", 0)]]}], currency="USD", title="t")
        p = parts(data)
        self.assertIn("[Content_Types].xml", p)
        names = [s.get("name") for s in p["xl/workbook.xml"].find("m:sheets", NS)]
        self.assertEqual(len(set(names)), 2, "duplicate sheet names made unique")
        self.assertTrue(all(len(n) <= 31 and not set(n) & set("[]:*?/\\") for n in names))
        sheet = p["xl/worksheets/sheet1.xml"]
        cells = {c.get("r"): c for c in sheet.iter("{%s}c" % NS["m"])}
        self.assertEqual((cells["B2"].get("t"), cells["B2"].find("m:v", NS).text), (None, "1234.5"), "numbers stay numbers")
        self.assertIsNone(cells["B3"].find("m:v", NS), "missing stays empty, never 0")
        self.assertEqual(cells["A4"].find("m:is/m:t", NS).text, "Badchar <&>", "control characters removed, text escaped")
        self.assertEqual(sheet.find("m:sheetViews/m:sheetView/m:pane", NS).get("state"), "frozen")
        self.assertEqual(sheet.find("m:autoFilter", NS).get("ref"), "A1:B4")
        self.assertEqual([c.get("width") for c in sheet.find("m:cols", NS)], ["20", "12"])
        fmts = {f.get("numFmtId"): f.get("formatCode") for f in p["xl/styles.xml"].find("m:numFmts", NS)}
        self.assertEqual((fmts["164"], fmts["165"]), ('#,##0.00 "USD"', "0.0%"))


class ReportRouteTests(ReportingBase):
    def xlsx(self, **kw):
        params = {"connection_id": self.cid, "customer_id": CLIENT, "start": "2026-10-01", "end": "2026-10-31",
                  "compare_start": "2026-09-01", "compare_end": "2026-09-30", **kw}
        return self.client.get("/api/google-ads/report.xlsx", params=params, headers=SAME_ORIGIN)

    def setUp(self):
        super().setUp()
        OTHER_KINDS["customer.descriptive_name"] = [{"customer": {"descriptiveName": "Test client", "currencyCode": "USD", "timeZone": "America/Denver"}}]

    def tearDown(self):
        OTHER_KINDS.pop("customer.descriptive_name", None)
        super().tearDown()

    def test_full_report(self):
        r = self.xlsx()
        self.assertEqual(r.status_code, 200, r.text[:300])
        self.assertEqual(r.headers["content-type"], "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        self.assertIn("test-client_google-ads-report_2026-10-01_to_2026-10-31.xlsx", r.headers["content-disposition"])
        p = parts(r.content)
        names = [s.get("name") for s in p["xl/workbook.xml"].find("m:sheets", NS)]
        self.assertEqual(names, ["Executive Summary", "KPI Comparison", "Campaign Performance", "Conversion Actions", "Daily Performance", "Optimization Summary"])
        text = " ".join(t.text or "" for part in p.values() for t in part.iter("{%s}t" % NS["m"]))
        for expected in ("DRAFT — not sent", "2026-10-01 to 2026-10-31", "2026-09-01 to 2026-09-30", "America/Denver", "not verified qualified leads"):
            self.assertIn(expected, text)
        urls = {str(q.url) for q in self.ads.ads_requests}
        self.assertTrue(all(CLIENT in u or "customer_client" in u for u in urls), "only this client is queried")
        self.assertTrue(all(u.endswith("googleAds:search") for u in urls), "read-only")

    def test_sections_and_validation(self):
        p = parts(self.xlsx(sections="kpis,daily").content)
        self.assertEqual([s.get("name") for s in p["xl/workbook.xml"].find("m:sheets", NS)], ["KPI Comparison", "Daily Performance"])
        self.assertEqual(self.xlsx(sections="kpis,hack").status_code, 400)
        self.assertEqual(self.xlsx(customer_id="12").status_code, 400)
        self.assertEqual(self.xlsx(start="2026-11-01", end="2026-10-01").status_code, 400)
        self.assertEqual(self.client.get("/api/google-ads/report.xlsx", params={"connection_id": self.cid, "customer_id": CLIENT,
                                                                              "start": "2026-10-01", "end": "2026-10-31"}).status_code, 403)


if __name__ == "__main__":
    unittest.main()

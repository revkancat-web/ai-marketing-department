"""PDF download route: rejects cross-site calls, makes a real PDF, names it safely."""
import unittest
from urllib.parse import unquote

from fastapi.testclient import TestClient

from backend.app.main import app
from backend.app.pdf_export import clean_name

BASE = "http://127.0.0.1:8000"
HEAD = {"X-MMI-Request": "1"}


class PdfExportTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app, base_url=BASE)

    def test_needs_the_app_header(self):
        self.assertEqual(self.client.post("/api/report/pdf", json={"html": "<p>x</p>", "name": "a"}).status_code, 403)

    def test_rejects_empty_page(self):
        self.assertEqual(self.client.post("/api/report/pdf", json={"html": " ", "name": "a"}, headers=HEAD).status_code, 400)

    def test_file_name_is_windows_safe(self):
        self.assertEqual(clean_name("Store B | 2026-12-01 to 2026-12-07 | Client"), "Store B 2026-12-01 to 2026-12-07 Client.pdf")
        self.assertEqual(clean_name('..\\x:y*'), "x y.pdf")
        self.assertEqual(clean_name(""), "report.pdf")

    def test_makes_a_real_pdf_with_the_name(self):
        res = self.client.post("/api/report/pdf", json={"html": "<h1>Hello</h1>", "name": "Store B - 2026-12-01 to 2026-12-07 - Client"}, headers=HEAD)
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.content.startswith(b"%PDF"))
        self.assertIn("Store B - 2026-12-01 to 2026-12-07 - Client.pdf", unquote(res.headers["content-disposition"]))


if __name__ == "__main__":
    unittest.main()

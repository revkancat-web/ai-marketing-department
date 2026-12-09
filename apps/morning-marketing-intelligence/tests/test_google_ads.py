"""Reporting-only guard for Google Ads API URLs."""
from __future__ import annotations

import unittest

from backend.app import google_ads
from backend.app.config import settings
from backend.app.google_ads import READ_ONLY_METHODS, ReadOnlyViolation, build_url
from tests._support import IsolatedSettings


class ReadOnlySurfaceTests(IsolatedSettings, unittest.TestCase):
    def test_allow_list_is_exactly_the_read_methods(self):
        self.assertEqual(READ_ONLY_METHODS, {
            "customers:listAccessibleCustomers", "googleAds:search", "googleAds:searchStream"})

    def test_write_methods_are_refused(self):
        for method in ("googleAds:mutate", "campaigns:mutate", "campaignBudgets:mutate", "adGroupCriteria:mutate",
                       "conversionActions:mutate", "customers:createCustomerClient",
                       "conversionAdjustments:upload", "offlineUserDataJobs:create", "assets:mutate"):
            with self.assertRaises(ReadOnlyViolation, msg=method):
                build_url(method, "1234567890")

    def test_urls_use_configured_version_and_host(self):
        v = settings.google_ads_api_version
        self.assertEqual(build_url("googleAds:searchStream", "1234567890"),
                         f"https://googleads.googleapis.com/{v}/customers/1234567890/googleAds:searchStream")
        self.assertEqual(build_url("customers:listAccessibleCustomers"),
                         f"https://googleads.googleapis.com/{v}/customers:listAccessibleCustomers")

    def test_customer_id_must_be_ten_digits(self):
        for bad in ("123-456-7890", "123", "abcdefghij", None, "12345678901", "../1234567"):
            with self.assertRaises(ValueError, msg=repr(bad)):
                build_url("googleAds:search", bad)

    def test_reporting_needs_the_manager_account_id(self):
        status = google_ads.reporting_status()
        self.assertFalse(status["enabled"])
        self.assertEqual(status["mode"], "reporting_only")
        self.assertEqual(status["access_level"], "explorer")
        settings.google_ads_login_customer_id = "1234567890"
        self.assertTrue(google_ads.reporting_status()["enabled"])

    def test_period_validation(self):
        self.assertEqual(str(google_ads.parse_period("2026-10-01", "2026-10-31")[1]), "2026-10-31")
        for start, end in (("2026-10-31", "2026-10-01"), ("01/10/2026", "2026-10-31"), ("", ""),
                           ("2026-10-01' OR 1=1 --", "2026-10-31")):
            with self.assertRaises(ValueError, msg=(start, end)):
                google_ads.parse_period(start, end)


if __name__ == "__main__":
    unittest.main()

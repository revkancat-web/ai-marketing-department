"""Reporting routes against a fake Google: token refresh, account list, campaign CSV, guards.

No real network call is made. Every Google Ads request must be a read (googleAds:search).
"""
from __future__ import annotations

import csv
import io
import json
import unittest
from datetime import date, timedelta

import httpx

from backend.app import google_ads, google_oauth, token_store
from backend.app.config import settings
from tests.test_api import BASE, SECRET_ACCESS, SECRET_REFRESH, ApiTestBase

SAME_ORIGIN = {"X-MMI-Request": "1", "Origin": BASE, "Sec-Fetch-Site": "same-origin"}
MANAGER = "1112223333"
CLIENT = "4445556666"
CAMPAIGN_ROWS = [
    {"customer": {"currencyCode": "INR"},
     "campaign": {"name": "Search - Brand", "status": "ENABLED"},
     "campaignBudget": {"amountMicros": "150000000", "period": "DAILY", "name": "Brand", "explicitlyShared": False},
     "metrics": {"costMicros": "4520000000", "clicks": "640", "impressions": "3900", "conversions": 62.0,
                 "conversionsValue": 186000.0, "searchBudgetLostImpressionShare": 0.0123, "phoneCalls": "12"}},
    {"customer": {"currencyCode": "INR"},
     "campaign": {"name": "=HYPERLINK(\"x\")", "status": "PAUSED"},
     "campaignBudget": {"amountMicros": "900000000", "period": "DAILY", "name": "Shared pot", "explicitlyShared": True},
     "metrics": {}},
]


class FakeAds:
    """Wraps the OAuth fake and adds the Google Ads endpoints."""

    def __init__(self, google):
        self.google = google
        self.ads_requests: list[httpx.Request] = []
        self.ads_status = 200
        self.ads_error = None
        self.fail_only_overview = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.host != "googleads.googleapis.com":
            return self.google.handler(request)
        self.ads_requests.append(request)
        body = json.loads(request.content)
        per_client = body["query"].startswith("SELECT customer.currency_code, metrics.cost_micros")
        if self.ads_status != 200 and (not self.fail_only_overview or per_client):
            return httpx.Response(self.ads_status, json=self.ads_error)
        if "FROM customer_client" in body["query"]:
            return httpx.Response(200, json={"results": [
                {"customerClient": {"id": MANAGER, "descriptiveName": "Test manager", "currencyCode": "INR",
                                    "testAccount": True, "manager": True, "level": "0"}},
                {"customerClient": {"id": CLIENT, "descriptiveName": "Test client", "currencyCode": "INR",
                                    "testAccount": True, "manager": False, "level": "1", "status": "ENABLED"}},
                {"customerClient": {"id": "7778889999", "descriptiveName": "Closed client", "currencyCode": "INR",
                                    "testAccount": True, "manager": False, "level": "1", "status": "CANCELED"}}]})
        query = body["query"]
        if per_client:  # overview totals: two campaigns, numbers per period
            current = "2026-10-01" in query
            half = {"costMicros": "50000000" if current else "40000000", "conversions": 5.0 if current else 4.0,
                    "clicks": "25", "impressions": "500", "phoneCalls": "3" if current else "2"}
            return httpx.Response(200, json={"results": [
                {"customer": {"currencyCode": "USD"}, "metrics": half},
                {"customer": {"currencyCode": "USD"}, "metrics": dict(half, phoneCalls="2")}]})
        for marker, results in OTHER_KINDS.items():
            if marker in query:
                return httpx.Response(200, json={"results": results})
        # Campaigns: two pages, to prove pagination is followed.
        if "pageToken" not in body:
            return httpx.Response(200, json={"results": CAMPAIGN_ROWS[:1], "nextPageToken": "page-2"})
        return httpx.Response(200, json={"results": CAMPAIGN_ROWS[1:]})


OTHER_KINDS = {
    "FROM change_event": [
        {"changeEvent": {"changeDateTime": "2026-10-03 09:30:00", "changeResourceType": "CAMPAIGN_BUDGET",
                         "resourceChangeOperation": "UPDATE", "changedFields": "amountMicros", "userEmail": "pm@example.com",
                         "clientType": "GOOGLE_ADS_WEB_CLIENT", "changeResourceName": "customers/1/campaignBudgets/9",
                         "adGroup": "customers/1/adGroups/66",
                         "oldResource": {"campaignBudget": {"amountMicros": "50000000"}},
                         "newResource": {"campaignBudget": {"amountMicros": "75000000"}}}}],
    # Budget changes carry no campaign: it comes from the only campaign using budget 9.
    "SELECT campaign.id, campaign.name, campaign.campaign_budget FROM campaign": [
        {"campaign": {"id": "55", "name": "Sofas", "campaignBudget": "customers/1/campaignBudgets/9"}},
        {"campaign": {"id": "56", "name": "Beds", "campaignBudget": "customers/1/campaignBudgets/10"}}],
    "SELECT ad_group.id, ad_group.name FROM ad_group": [{"adGroup": {"id": "66", "name": "Generic"}}],
    "segments.date, campaign.id": [
        {"customer": {"currencyCode": "USD"}, "segments": {"date": "2026-10-02"}, "campaign": {"id": "55", "name": "Sofas"},
         "metrics": {"costMicros": "20000000", "clicks": "10", "impressions": "100", "conversions": 2.0, "phoneCalls": "1"}}],
    "campaign_budget.explicitly_shared, customer.currency_code": [
        {"customer": {"currencyCode": "USD", "timeZone": "America/Denver"},
         "campaign": {"id": "55", "name": "=Sofas", "status": "ENABLED", "advertisingChannelType": "PERFORMANCE_MAX"},
         "campaignBudget": {"amountMicros": "30000000", "period": "DAILY", "explicitlyShared": False},
         "metrics": {"costMicros": "208221294", "impressions": "12386", "clicks": "205", "conversions": 11.0,
                     "conversionsValue": 11.0, "searchImpressionShare": 0.0999, "searchBudgetLostImpressionShare": 0.9001,
                     "searchRankLostImpressionShare": 0.37772559}},
        {"customer": {"currencyCode": "USD", "timeZone": "America/Denver"},
         "campaign": {"id": "56", "name": "Beds", "status": "PAUSED", "advertisingChannelType": "SEARCH"},
         "campaignBudget": {"amountMicros": "10000000", "period": "DAILY", "explicitlyShared": True},
         "metrics": {"costMicros": "0", "impressions": "0", "clicks": "0", "conversions": 0, "conversionsValue": 0}}],
    "campaign.bidding_strategy_type": [
        {"customer": {"autoTaggingEnabled": True, "trackingUrlTemplate": "{lpurl}?src=acct"},
         "campaign": {"id": "55", "name": "Sofas", "status": "ENABLED", "advertisingChannelType": "SEARCH",
                      "biddingStrategyType": "TARGET_CPA", "targetCpa": {"targetCpaMicros": "25000000"},
                      "networkSettings": {"targetSearchNetwork": True, "targetContentNetwork": True},
                      "trackingUrlTemplate": "{lpurl}?campaign=ppc"}},
        {"customer": {"autoTaggingEnabled": True},
         "campaign": {"id": "56", "name": "Beds PMax", "status": "ENABLED", "advertisingChannelType": "PERFORMANCE_MAX",
                      "biddingStrategyType": "MAXIMIZE_CONVERSION_VALUE", "maximizeConversionValue": {"targetRoas": 4.5},
                      "networkSettings": {}}}],
    "segments.device": [
        {"customer": {"currencyCode": "USD"}, "segments": {"device": "MOBILE"}, "metrics": {"costMicros": "1000000000", "impressions": "50", "clicks": "10", "conversions": 5.0, "conversionsValue": 5.0}},
        {"customer": {"currencyCode": "USD"}, "segments": {"device": "MOBILE"}, "metrics": {"costMicros": "500000000", "impressions": "20", "clicks": "4", "conversions": 1.0}},
        {"customer": {"currencyCode": "USD"}, "segments": {"device": "DESKTOP"}, "metrics": {"costMicros": "250000000", "clicks": "2"}}],
    "FROM ad_group_ad_asset_view": [
        {"customer": {"currencyCode": "USD"}, "campaign": {"name": "Sofas"}, "adGroup": {"name": "Generic"},
         "adGroupAdAssetView": {"fieldType": "HEADLINE", "pinnedField": "HEADLINE_1", "performanceLabel": "BEST"},
         "asset": {"textAsset": {"text": "=Big Sofa Sale"}}, "metrics": {"impressions": "1000", "clicks": "50", "costMicros": "75000000", "conversions": 4.0}},
        {"customer": {"currencyCode": "USD"}, "campaign": {"name": "Sofas"}, "adGroup": {"name": "Generic"},
         "adGroupAdAssetView": {"fieldType": "DESCRIPTION", "performanceLabel": "UNSPECIFIED"}, "asset": {"textAsset": {"text": "Free delivery."}}, "metrics": {}}],
    "FROM asset_group_asset": [
        {"campaign": {"name": "PMax"}, "assetGroup": {"name": "AG1"}, "assetGroupAsset": {"fieldType": "LONG_HEADLINE", "status": "ENABLED"},
         "asset": {"type": "TEXT", "textAsset": {"text": "Sofas delivered free"}}},
        {"campaign": {"name": "PMax"}, "assetGroup": {"name": "AG1"}, "assetGroupAsset": {"fieldType": "MARKETING_IMAGE", "status": "ENABLED"}, "asset": {"type": "IMAGE"}}],
    "FROM customer_asset": [
        {"customerAsset": {"fieldType": "CALLOUT", "status": "ENABLED"}, "asset": {"calloutAsset": {"calloutText": "Free delivery"}}}],
    "FROM campaign_asset": [
        {"campaign": {"name": "Sofas"}, "campaignAsset": {"fieldType": "SITELINK", "status": "PAUSED"},
         "asset": {"sitelinkAsset": {"linkText": "Sofa sale", "description1": "Up to 50% off", "description2": "Ends Sunday"}, "finalUrls": ["https://example.com/sale"]}}],
    "FROM ad_group_asset": [
        {"campaign": {"name": "Sofas"}, "adGroup": {"name": "Generic"}, "adGroupAsset": {"fieldType": "STRUCTURED_SNIPPET", "status": "ENABLED"},
         "asset": {"structuredSnippetAsset": {"header": "Types", "values": ["Sofas", "Recliners", "Sectionals"]}}}],
    "segments.week": [
        {"segments": {"week": "2026-10-05"}, "campaign": {"name": "Sofas", "advertisingChannelType": "SEARCH"},
         "metrics": {"impressions": "900", "searchImpressionShare": 0.42, "searchTopImpressionShare": 0.3, "searchRankLostImpressionShare": 0.9001}}],
    "FROM search_term_view": [
        {"customer": {"currencyCode": "USD"}, "searchTermView": {"searchTerm": "free sofa", "status": "NONE"},
         "campaign": {"name": "Sofas"}, "adGroup": {"name": "Generic"},
         "metrics": {"clicks": "40", "impressions": "900", "costMicros": "120500000", "conversions": 0}}],
    "FROM conversion_action": [
        {"conversionAction": {"resourceName": "customers/1/conversionActions/11", "name": "Lead form", "primaryForGoal": True,
                              "type": "WEBPAGE", "countingType": "MANY_PER_CLICK", "category": "SUBMIT_LEAD_FORM", "status": "ENABLED"}},
        {"conversionAction": {"resourceName": "customers/1/conversionActions/12", "name": "GA4 generate_lead", "primaryForGoal": False,
                              "type": "GOOGLE_ANALYTICS_4_CUSTOM", "countingType": "ONE_PER_CLICK", "category": "SUBMIT_LEAD_FORM",
                              "status": "HIDDEN"}}],
    "SELECT segments.conversion_action,": [
        {"segments": {"conversionAction": "customers/1/conversionActions/11"}, "metrics": {"allConversions": 7.5}},
        {"segments": {"conversionAction": "customers/1/conversionActions/11"}, "metrics": {"allConversions": 2.5}}],
    "SELECT segments.conversion_action_name": [
        {"segments": {"conversionActionName": "Lead form", "conversionActionCategory": "SUBMIT_LEAD_FORM"}, "metrics": {"allConversions": 7.0}},
        {"segments": {"conversionActionName": "Calls from ads", "conversionActionCategory": "PHONE_CALL_LEAD"}, "metrics": {"allConversions": 3.0}},
        {"segments": {"conversionActionName": "Unused", "conversionActionCategory": "PURCHASE"}, "metrics": {"allConversions": 0}}],
    "FROM call_view": [
        {"callView": {"callStatus": "MISSED", "startCallDateTime": "2026-10-02 10:15:00"}},
        {"callView": {"callStatus": "RECEIVED", "startCallDateTime": "2026-10-02 11:00:00"}}],
    "FROM keyword_view": [
        {"adGroupCriterion": {"keyword": {"text": "red sofa", "matchType": "EXACT"}, "status": "ENABLED",
                              "systemServingStatus": "RARELY_SERVED", "qualityInfo": {"qualityScore": 3}},
         "campaign": {"name": "Sofas"}, "adGroup": {"name": "Generic"}, "metrics": {"impressions": "0"}}],
    "FROM ad_group_ad": [
        {"campaign": {"name": "Sofas"}, "adGroup": {"name": "Generic"},
         "adGroupAd": {"ad": {"finalUrls": ["http://example.com/sofas"],
                              "responsiveSearchAd": {"headlines": [{"text": "-50% Sofas"}, {"text": "Sofas"}],
                                                     "descriptions": [{"text": "Free delivery."}]}},
                       "adStrength": "POOR", "policySummary": {"approvalStatus": "APPROVED_LIMITED"}}}],
}


class ReportingBase(ApiTestBase):
    """Fake Google Ads + a connected account; helpers only (no tests)."""

    def setUp(self):
        super().setUp()
        self.ads = FakeAds(self.google)
        google_oauth.transport = httpx.MockTransport(self.ads.handler)
        settings.google_ads_login_customer_id = MANAGER
        self.connect()
        self.cid = token_store.list_public()[0]["connection_id"]

    def accounts(self, **kw):
        return self.client.get("/api/google-ads/accounts", params={"connection_id": self.cid, **kw}, headers=SAME_ORIGIN)

    def report(self, **kw):
        params = {"connection_id": self.cid, "customer_id": CLIENT, "start": "2026-10-01", "end": "2026-10-31", **kw}
        return self.client.get("/api/google-ads/report.csv", params=params, headers=SAME_ORIGIN)


class ReportingTests(ReportingBase):
    def test_accounts_lists_the_manager_hierarchy(self):
        response = self.accounts()
        self.assertEqual(response.status_code, 200, response.text)
        accounts = response.json()["accounts"]
        self.assertEqual([a["customer_id"] for a in accounts], [MANAGER, CLIENT, "7778889999"])
        self.assertEqual([a["status"] for a in accounts], ["", "ENABLED", "CANCELED"])
        self.assertTrue(all(a["test_account"] for a in accounts))
        sent = self.ads.ads_requests[0]
        self.assertEqual(sent.headers["authorization"], f"Bearer {SECRET_ACCESS}")
        self.assertEqual(sent.headers["login-customer-id"], MANAGER)
        self.assertNotIn("developer-token", sent.headers)
        refresh = self.google.calls_to(google_oauth.TOKEN_URL)[-1]
        self.assertIn("grant_type=refresh_token", refresh.content.decode())

    def test_report_csv_matches_the_module_columns(self):
        response = self.report()
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("attachment", response.headers["content-disposition"])
        rows = list(csv.reader(io.StringIO(response.text)))
        self.assertEqual(rows[1], ["2026-10-01 - 2026-10-31"])
        self.assertEqual(rows[2], google_ads.REPORT_HEADER)
        self.assertEqual(rows[3], ["Search - Brand", "Enabled", "150.0", "Daily", "", "4520.0", "640", "3900",
                                   "62.0", "186000.0", "1.23%", "12", "INR"])
        self.assertEqual(rows[4][0], "'=HYPERLINK(\"x\")", "formula-like names must be neutralised")
        self.assertEqual(rows[4][4], "Shared pot")
        self.assertEqual(len(rows), 5, "second page must be included")
        query = json.loads(self.ads.ads_requests[0].content)["query"]
        self.assertIn("BETWEEN '2026-10-01' AND '2026-10-31'", query)

    def rows_of(self, kind):
        response = self.report(kind=kind)
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn(f"google-ads_{kind.replace('_', '-')}_", response.headers["content-disposition"])
        return list(csv.reader(io.StringIO(response.text)))

    def test_search_terms_report(self):
        rows = self.rows_of("search_terms")
        self.assertEqual(rows[0], [f"Search terms report (Google Ads API) for customer {CLIENT}"])
        self.assertEqual(rows[2], google_ads.SEARCH_TERMS_HEADER)
        self.assertEqual(rows[3], ["free sofa", "Sofas", "Generic", "40", "900", "120.5", "0.0", "USD", "None"])

    def test_change_history_report_names_campaigns_and_values(self):
        today = date.today().isoformat()
        rows = list(csv.reader(io.StringIO(self.report(kind="changes", start=today, end=today).text)))
        self.assertEqual(rows[2], google_ads.CHANGES_HEADER)
        change = dict(zip(rows[2], rows[3]))
        self.assertEqual((change["Campaign ID"], change["Campaign"], change["Ad group"]), ("55", "Sofas", "Generic"))
        self.assertEqual((change["Resource type"], change["Operation"], change["Tool"]), ("Campaign Budget", "Update", "Web Client"))
        self.assertEqual((change["Before"], change["After"]), ("amountMicros: 50.0", "amountMicros: 75.0"))
        queries = [json.loads(r.content)["query"] for r in self.ads.ads_requests]
        self.assertTrue(any("LIMIT 10000" in q for q in queries if "change_event" in q))

    def test_change_history_older_than_30_days_is_refused_before_calling_google(self):
        old = (date.today() - timedelta(days=45)).isoformat()
        response = self.report(kind="changes", start=old, end=date.today().isoformat())
        self.assertEqual(response.status_code, 400)
        self.assertIn("30 days", response.json()["detail"])
        self.assertEqual(self.ads.ads_requests, [])

    def test_campaign_compare_report(self):
        rows = self.rows_of("campaign_compare")
        self.assertEqual(rows[2], google_ads.COMPARE_HEADER)
        pmax, paused = dict(zip(rows[2], rows[3])), dict(zip(rows[2], rows[4]))
        self.assertEqual((pmax["Campaign"], pmax["Campaign type"], pmax["Budget"], pmax["Shared budget"]),
                         ("'=Sofas", "Performance Max", "30.0", "No"), "formula guard applies to campaign names")
        self.assertEqual((pmax["Cost"], pmax["Clicks"], pmax["Conversions"], pmax["Conv. value"]), ("208.22", "205", "11.0", "11.0"))
        self.assertEqual((pmax["Search impr. share"], pmax["Search lost IS (budget)"], pmax["Search lost IS (rank)"]),
                         ("< 10%", "> 90%", "37.77%"), "Google's 0.0999 / 0.9001 sentinels stay ranges")
        self.assertEqual((pmax["Time zone"], pmax["Currency code"]), ("America/Denver", "USD"))
        self.assertEqual((paused["Search impr. share"], paused["Campaign status"], paused["Shared budget"]), ("", "Paused", "Yes"),
                         "share not reported = blank, never 0")

    def test_campaign_daily_report(self):
        rows = self.rows_of("campaign_daily")
        self.assertEqual(rows[2], google_ads.COMPARE_DAILY_HEADER)
        self.assertEqual(rows[3][:3], ["2026-10-02", "55", "Sofas"])
        query = [json.loads(r.content)["query"] for r in self.ads.ads_requests][-1]
        self.assertIn("metrics.conversions_value", query)

    def test_campaign_settings_report(self):
        rows = self.rows_of("campaign_settings")
        self.assertEqual(rows[2], google_ads.SETTINGS_HEADER)
        a, b = dict(zip(rows[2], rows[3])), dict(zip(rows[2], rows[4]))
        self.assertEqual((a["Bidding strategy"], a["Target CPA"], a["Display network"], a["Tracking template"], a["Account tracking template"], a["Auto-tagging"]),
                         ("Target Cpa", "25.0", "Yes", "{lpurl}?campaign=ppc", "{lpurl}?src=acct", "Yes"))
        self.assertEqual((b["Bidding strategy"], b["Target ROAS"], b["Target CPA"], b["Search network"]), ("Maximize Conversion Value", "4.5", "", "No"),
                         "unset targets stay blank")

    def test_device_report_sums_campaigns_per_device(self):
        rows = self.rows_of("device")
        self.assertEqual(rows[2], google_ads.DEVICE_HEADER)
        self.assertEqual(rows[3:], [["Mobile", "1500.0", "70", "14", "6.0", "5.0", "USD"], ["Desktop", "250.0", "0", "2", "0.0", "0.0", "USD"]])
        query = [json.loads(r.content)["query"] for r in self.ads.ads_requests][-1]
        self.assertNotIn("phone_calls", query, "Google refuses phone_calls with segments.device")

    def test_asset_reports(self):
        rows = self.rows_of("assets")
        self.assertEqual(rows[2], google_ads.ASSETS_HEADER)
        a, b = dict(zip(rows[2], rows[3])), dict(zip(rows[2], rows[4]))
        self.assertEqual((a["Field"], a["Pinned"], a["Performance label"], a["Text"], a["Cost"]), ("Headline", "Headline 1", "Best", "'=Big Sofa Sale", "75.0"))
        self.assertEqual((b["Performance label"], b["Impr."]), ("", "0"), "unspecified label stays blank")
        p = self.rows_of("pmax_assets")
        self.assertEqual(p[2], google_ads.PMAX_ASSETS_HEADER)
        self.assertEqual([r[2] for r in p[3:]], ["Long Headline", "Marketing Image"])
        e = self.rows_of("extensions")
        self.assertEqual(e[2], google_ads.EXTENSIONS_HEADER)
        self.assertEqual(e[3:], [["Account", "", "", "Callout", "Enabled", "Free delivery", "", ""],
                                 ["Campaign", "Sofas", "", "Sitelink", "Paused", "Sofa sale", "Up to 50% off / Ends Sunday", "https://example.com/sale"],
                                 ["Ad group", "Sofas", "Generic", "Structured Snippet", "Enabled", "Sofas; Recliners; Sectionals", "Header: Types", ""]])
        w = self.rows_of("impression_share")
        self.assertEqual(w[2], google_ads.IS_HEADER)
        self.assertEqual(w[3], ["2026-10-05", "Sofas", "Search", "900", "42.00%", "30.00%", "", "> 90%", ""])

    def test_accounts_include_time_zone(self):
        self.assertTrue(all("time_zone" in a for a in self.accounts().json()["accounts"]))

    def test_daily_report(self):
        rows = self.rows_of("daily")
        self.assertEqual(rows[2], google_ads.DAILY_HEADER)
        self.assertEqual(rows[3], ["2026-10-02", "55", "Sofas", "20.0", "10", "100", "2.0", "1", "USD"])

    def test_conversion_actions_report_joins_conversions(self):
        rows = self.rows_of("conversion_actions")
        self.assertEqual(rows[2], google_ads.CONVERSION_ACTIONS_HEADER)
        self.assertEqual(rows[3], ["Lead form", "Primary action", "Webpage", "Every", "Submit Lead Form", "Enabled", "10.0"])
        self.assertEqual(rows[4], ["GA4 generate_lead", "Secondary action", "Google Analytics 4 Custom", "One",
                                   "Submit Lead Form", "Hidden", "0.0"])

    def test_keywords_report(self):
        rows = self.rows_of("keywords")
        self.assertEqual(rows[2], google_ads.KEYWORDS_HEADER)
        self.assertEqual(rows[3], ["red sofa", "Exact", "Sofas", "Generic", "Rarely served", "3", "0"])

    def test_ads_report(self):
        rows = self.rows_of("ads")
        self.assertEqual(rows[2], google_ads.ADS_HEADER)
        ad = dict(zip(rows[2], rows[3]))
        self.assertEqual(ad["Final URL"], "http://example.com/sofas")
        self.assertEqual(ad["Headline 1"], "'-50% Sofas", "formula guard applies to ad text too")
        self.assertEqual((ad["Headline 3"], ad["Description 1"], ad["Description 2"]), ("", "Free delivery.", ""))
        self.assertEqual((ad["Ad strength"], ad["Approval status"]), ("Poor", "Approved Limited"))

    def overview(self, **kw):
        params = {"connection_id": self.cid, "start": "2026-10-01", "end": "2026-10-31", **kw}
        return self.client.get("/api/google-ads/overview", params=params, headers=SAME_ORIGIN)

    def test_overview_is_per_client_with_calls_and_actions(self):
        response = self.overview()
        self.assertEqual(response.status_code, 200, response.text)
        body = response.json()
        self.assertEqual(set(body), {"start", "end", "prev_start", "prev_end", "fetched_at", "accounts", "cached"},
                         "no totals across clients")
        self.assertEqual((body["prev_start"], body["prev_end"]), ("2026-08-31", "2026-09-30"))
        self.assertEqual([a["customer_id"] for a in body["accounts"]], [CLIENT], "managers and cancelled accounts are left out")
        account = body["accounts"][0]
        self.assertEqual(account["current"], {"cost": 100.0, "conversions": 10.0, "clicks": 50, "impressions": 1000,
                                              "phone_calls": 5, "currency": "USD", "call_conversions": 3.0})
        self.assertEqual(account["previous"]["cost"], 80.0)
        self.assertEqual(account["previous"]["phone_calls"], 4)
        self.assertEqual([a["action"] for a in account["by_action"]], ["Lead form", "Calls from ads"], "largest first, zeros dropped")

    def test_overview_cache_refresh_and_disconnect(self):
        self.assertFalse(self.overview().json()["cached"])
        calls = len(self.ads.ads_requests)
        self.assertTrue(self.overview().json()["cached"])
        self.assertEqual(len(self.ads.ads_requests), calls, "a cached answer makes no API calls")
        self.assertEqual(self.client.get("/api/google-ads/overview", params={"connection_id": self.cid, "start": "2026-10-01",
                                         "end": "2026-10-31"}).status_code, 403, "guard applies to cached answers too")
        self.assertFalse(self.overview(refresh="true").json()["cached"])
        self.assertGreater(len(self.ads.ads_requests), calls)
        self.client.delete(f"/api/google/connections/{self.cid}", headers=SAME_ORIGIN)
        self.assertEqual(self.overview().status_code, 404, "nothing is served after disconnecting")

    def test_failed_overview_is_not_cached(self):
        self.ads.ads_status = 400
        self.ads.ads_error = {"error": {"details": [{"errors": [{"errorCode": {"queryError": "PROHIBITED_METRIC_IN_SELECT_OR_WHERE_CLAUSE"}}]}]}}
        self.ads.fail_only_overview = True
        first = self.overview(start="2026-10-02").json()
        self.assertTrue(first["accounts"][0]["error"])
        self.ads.ads_status = 200
        second = self.overview(start="2026-10-02").json()
        self.assertFalse(second["cached"])
        self.assertIsNone(second["accounts"][0]["error"])

    def test_overview_same_period_last_year(self):
        body = self.overview(compare_start="2025-10-01", compare_end="2025-10-31", refresh="true").json()
        self.assertEqual((body["prev_start"], body["prev_end"]), ("2025-10-01", "2025-10-31"))
        self.assertEqual(body["accounts"][0]["previous"]["cost"], 80.0)
        self.assertTrue(any("2025-10-01" in json.loads(r.content)["query"] for r in self.ads.ads_requests))
        self.assertEqual(self.overview(compare_start="2025-10-31", compare_end="2025-10-01").status_code, 400)

    def test_overview_without_comparison_and_period_limit(self):
        body = self.overview(compare="false", refresh="true").json()
        self.assertIsNone(body["accounts"][0]["previous"])
        self.assertIsNone(body["prev_start"])
        self.assertEqual(self.overview(start="2024-01-01").status_code, 400)

    def test_call_details_report(self):
        rows = self.rows_of("call_details")
        self.assertEqual(rows[2], google_ads.CALLS_HEADER)
        self.assertEqual(rows[3:], [["Missed", "2026-10-02 10:15:00"], ["Received", "2026-10-02 11:00:00"]])
        query = json.loads(self.ads.ads_requests[-1].content)["query"]
        self.assertIn("'2026-10-01 00:00:00'", query)
        self.assertIn("'2026-10-31 23:59:59'", query)

    def test_unknown_kind_is_refused_before_calling_google(self):
        self.assertEqual(self.report(kind="mutate").status_code, 400)
        self.assertEqual(self.ads.ads_requests, [])

    def test_every_ads_call_is_a_search(self):
        for kind in google_ads.REPORT_KINDS:
            self.report(kind=kind)
        self.accounts()
        self.report()
        self.assertTrue(self.ads.ads_requests)
        for request in self.ads.ads_requests:
            self.assertEqual(request.method, "POST")
            self.assertTrue(request.url.path.endswith("/googleAds:search"), request.url.path)

    def test_no_token_or_secret_in_responses(self):
        for response in (self.accounts(), self.report()):
            for secret in (SECRET_REFRESH, SECRET_ACCESS, settings.google_client_secret, settings.token_encryption_key):
                self.assertNotIn(secret, response.text)

    def test_cross_site_and_headerless_requests_are_refused(self):
        params = {"connection_id": self.cid}
        self.assertEqual(self.client.get("/api/google-ads/accounts", params=params).status_code, 403)
        headers = {**SAME_ORIGIN, "Sec-Fetch-Site": "cross-site"}
        self.assertEqual(self.client.get("/api/google-ads/accounts", params=params, headers=headers).status_code, 403)
        self.assertEqual(self.ads.ads_requests, [])

    def test_bad_input_is_refused_before_calling_google(self):
        for kw in ({"customer_id": "123-456-7890"}, {"customer_id": "../x"}, {"start": "2026-11-01"},
                   {"start": "yesterday"}):
            self.assertEqual(self.report(**kw).status_code, 400, kw)
        self.assertEqual(self.report(connection_id="not-a-uuid").status_code, 404)
        self.assertEqual(self.ads.ads_requests, [])

    def test_missing_manager_id_is_explained(self):
        settings.google_ads_login_customer_id = ""
        response = self.accounts()
        self.assertEqual(response.status_code, 400)
        self.assertIn("GOOGLE_ADS_LOGIN_CUSTOMER_ID", response.json()["detail"])

    def test_google_ads_error_codes_are_reported(self):
        self.ads.ads_status = 403
        self.ads.ads_error = {"error": {"code": 403, "status": "PERMISSION_DENIED", "details": [{"errors": [
            {"errorCode": {"authorizationError": "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION"},
             "message": "contains " + SECRET_ACCESS}]}]}}
        response = self.report()
        self.assertEqual(response.status_code, 502)
        detail = response.json()["detail"]
        self.assertIn("authorizationError.CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION", detail)
        self.assertIn("real accounts", detail)
        self.assertNotIn(SECRET_ACCESS, detail, "Google's free-text message must not be passed through")

    def test_cancelled_account_is_explained(self):
        self.ads.ads_status = 403
        self.ads.ads_error = {"error": {"details": [{"errors": [{"errorCode": {"authorizationError": "CUSTOMER_NOT_ENABLED"}}]}]}}
        self.assertIn("cancelled, suspended", self.report().json()["detail"])

    def test_quota_exhausted_is_explained(self):
        self.ads.ads_status = 429
        self.ads.ads_error = {"error": {"details": [{"errors": [{"errorCode": {"quotaError": "RESOURCE_EXHAUSTED"},
                                                                 "details": {"quotaErrorDetails": {"retryDelay": "40488s"}}}]}]}}
        detail = self.report().json()["detail"]
        self.assertIn("2,880 operations a day", detail)
        self.assertIn("retry in 11 h 14 min", detail)

    def test_network_failure_is_not_reported_as_revoked(self):
        self.google.token_status = 503
        response = self.accounts()
        self.assertEqual(response.status_code, 503)
        self.assertNotIn("connect it again", response.json()["detail"])

    def test_revoked_sign_in_asks_to_reconnect(self):
        self.google.token_status = 400
        response = self.accounts()
        self.assertEqual(response.status_code, 401)
        self.assertIn("connect it again", response.json()["detail"])


if __name__ == "__main__":
    unittest.main()

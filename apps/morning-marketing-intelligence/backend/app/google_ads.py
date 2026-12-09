"""Google Ads API reporting adapter boundary (reporting-only).

Verified against developers.google.com (pages updated 2026-11-13):
- Developer tokens were sunset on 2026-09-09; access levels belong to the Cloud project.
  Requests send `Authorization: Bearer <access token>` and, when acting through a manager
  account, `login-customer-id: <10-digit manager ID>`. No developer-token header.
- Latest version: v26 (supported until November 2027).
- Test access reaches test accounts only. Test accounts serve no ads, so cost, impressions
  and conversions are empty. Production calls fail with
  AuthorizationError.CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION (v25+).
- `SELECT customer.id, customer.test_account FROM customer` identifies test accounts.

Every request goes through build_url(), so only the read methods below can ever be called.
Error messages carry Google's error codes only, never response bodies or tokens.
"""
from __future__ import annotations

import asyncio
import csv
import io
from datetime import date, timedelta

import httpx

from . import google_oauth
from .config import settings

API_HOST = "https://googleads.googleapis.com"

# The ONLY Google Ads API methods this app may call. Mutate, upload and every other
# service method are absent by design; build_url() refuses anything not listed here.
READ_ONLY_METHODS = frozenset({
    "customers:listAccessibleCustomers",
    "googleAds:search",
    "googleAds:searchStream",
})


class ReadOnlyViolation(RuntimeError):
    pass


def build_url(method: str, customer_id: str | None = None) -> str:
    if method not in READ_ONLY_METHODS:
        raise ReadOnlyViolation(f"Google Ads method '{method}' is not on the reporting-only allow-list.")
    version = settings.google_ads_api_version
    if method == "customers:listAccessibleCustomers":
        return f"{API_HOST}/{version}/customers:listAccessibleCustomers"
    if not customer_id or not customer_id.isdigit() or len(customer_id) != 10:
        raise ValueError("Customer IDs must be 10 digits without hyphens.")
    return f"{API_HOST}/{version}/customers/{customer_id}/{method}"


class AdsError(RuntimeError):
    pass


def reporting_status() -> dict:
    enabled = settings.login_customer_id_valid
    return {
        "mode": "reporting_only",
        "enabled": enabled,
        "api_version": settings.google_ads_api_version,
        "access_level": "explorer",  # set in Cloud Console; the API does not report it
        "access_note": "Explorer access: up to 2,880 operations a day on real accounts. Reporting only.",
        "login_customer_id_set": enabled,
        "message": (
            "Campaign reports can be downloaded below." if enabled else
            "Add GOOGLE_ADS_LOGIN_CUSTOMER_ID (your manager account) to .env to list accounts and download reports."
        ),
    }


def _error_message(response: httpx.Response) -> str:
    codes, retry = [], ""
    try:
        error = response.json().get("error", {})
        for detail in error.get("details", []):
            for item in detail.get("errors", []):
                codes += [f"{k}.{v}" for k, v in item.get("errorCode", {}).items()]
                secs = str((item.get("details") or {}).get("quotaErrorDetails", {}).get("retryDelay", "")).rstrip("s")
                if not retry and secs.replace(".", "", 1).isdigit():
                    retry = f"{int(float(secs)) // 3600} h {int(float(secs)) % 3600 // 60} min"
        codes = codes or [str(error.get("status", ""))]
        if response.status_code == 400:  # Google's message names the field it rejected
            codes += [str(i.get("message", ""))[:200] for d in error.get("details", []) for i in d.get("errors", [])][:1]
    except (ValueError, AttributeError):
        pass
    text = f"Google Ads API error (HTTP {response.status_code})" + (": " + ", ".join(c for c in codes if c) if any(codes) else ".")
    if any("CUSTOMER_NOT_ENABLED" in c for c in codes):
        text += ". This Google Ads account is cancelled, suspended or not yet set up."
    elif response.status_code == 429 or any("RESOURCE_EXHAUSTED" in c for c in codes):
        text += (". The Google Ads API limit for this Cloud project is used up (Explorer access allows 2,880 "
                 "operations a day)." + (f" Google says retry in {retry}." if retry else " It resets daily.")
                 + " Avoid Refresh until then; Basic access raises the limit.")
    elif any("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION" in c for c in codes):
        text += (". Google does not yet allow this Cloud project to read real accounts. If Cloud Console already "
                 "shows Explorer or higher, wait a while and try again.")
    return text


async def _search(access_token: str, customer_id: str, query: str, client: httpx.AsyncClient | None = None) -> list[dict]:
    """Runs a GAQL search. Pass `client` to reuse one connection for many searches."""
    if client is None:
        async with google_oauth._client() as own:
            return await _search(access_token, customer_id, query, own)
    url = build_url("googleAds:search", customer_id)
    headers = {"Authorization": f"Bearer {access_token}"}
    if settings.login_customer_id_valid:
        headers["login-customer-id"] = settings.google_ads_login_customer_id
    rows: list[dict] = []
    body: dict = {"query": query}
    for _ in range(200):  # each page holds up to 10,000 rows
        try:
            response = await client.post(url, json=body, headers=headers)
        except httpx.HTTPError as exc:
            raise AdsError("Could not reach the Google Ads API. Check this computer's internet connection.") from exc
        if response.status_code >= 400:
            raise AdsError(_error_message(response))
        try:
            payload = response.json()
        except ValueError as exc:
            raise AdsError("The Google Ads API returned a response that was not JSON.") from exc
        rows += payload.get("results", [])
        if not payload.get("nextPageToken"):
            return rows
        body = {"query": query, "pageToken": payload["nextPageToken"]}
    raise AdsError("The Google Ads API returned too many pages.")


ACCOUNTS_QUERY = (
    "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, "
    "customer_client.test_account, customer_client.manager, customer_client.level, customer_client.status, "
    "customer_client.time_zone "
    "FROM customer_client WHERE customer_client.level <= 1"
)


async def list_accounts(access_token: str) -> list[dict]:
    """Accounts directly under the manager account in GOOGLE_ADS_LOGIN_CUSTOMER_ID."""
    if not settings.login_customer_id_valid:
        raise AdsError("Add GOOGLE_ADS_LOGIN_CUSTOMER_ID (10 digits, your manager account) to .env first.")
    rows = await _search(access_token, settings.google_ads_login_customer_id, ACCOUNTS_QUERY)
    accounts = []
    for row in rows:
        c = row.get("customerClient", {})
        accounts.append({
            "customer_id": str(c.get("id", "")),
            "name": c.get("descriptiveName", ""),
            "currency": c.get("currencyCode", ""),
            "test_account": bool(c.get("testAccount")),
            "manager": bool(c.get("manager")),
            "level": int(c.get("level", 0)),
            "status": str(c.get("status", "")),  # ENABLED, CANCELED, SUSPENDED, CLOSED
            "time_zone": c.get("timeZone", ""),  # e.g. America/Denver: Google's dates are this zone's days
        })
    return accounts


DATES = "segments.date BETWEEN '{start}' AND '{end}'"
LIVE_ONLY = "campaign.status = 'ENABLED' AND ad_group.status = 'ENABLED'"

REPORT_QUERY = (
    "SELECT customer.currency_code, campaign.name, campaign.status, campaign_budget.amount_micros, "
    "campaign_budget.period, campaign_budget.name, campaign_budget.explicitly_shared, metrics.cost_micros, "
    "metrics.clicks, metrics.impressions, metrics.conversions, metrics.conversions_value, "
    "metrics.search_budget_lost_impression_share, metrics.phone_calls FROM campaign "
    "WHERE " + DATES + " AND campaign.status != 'REMOVED'"
)
# Every header matches a Google Ads UI export, so the browser modules read these files as is.
REPORT_HEADER = ["Campaign", "Campaign status", "Budget", "Budget type", "Budget name", "Cost", "Clicks", "Impr.",
                 "Conversions", "Conv. value", "Search lost IS (budget)", "Phone calls", "Currency code"]

SEARCH_TERMS_QUERY = (
    "SELECT customer.currency_code, search_term_view.search_term, search_term_view.status, campaign.name, ad_group.name, "
    "metrics.clicks, metrics.impressions, metrics.cost_micros, metrics.conversions FROM search_term_view WHERE " + DATES
)
SEARCH_TERMS_HEADER = ["Search term", "Campaign", "Ad group", "Clicks", "Impr.", "Cost", "Conversions", "Currency code",
                       "Added/Excluded"]

CONVERSION_ACTIONS_QUERY = (
    "SELECT conversion_action.resource_name, conversion_action.name, conversion_action.primary_for_goal, "
    "conversion_action.type, conversion_action.counting_type, conversion_action.category, conversion_action.status "
    "FROM conversion_action WHERE conversion_action.status != 'REMOVED'"
)
CONVERSIONS_BY_ACTION_QUERY = "SELECT segments.conversion_action, metrics.all_conversions FROM customer WHERE " + DATES
CONVERSION_ACTIONS_HEADER = ["Conversion action", "Action optimization", "Conversion source", "Count", "Category",
                             "Status", "Conversions"]

KEYWORDS_QUERY = (
    "SELECT ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status, "
    "ad_group_criterion.system_serving_status, ad_group_criterion.quality_info.quality_score, campaign.name, "
    "ad_group.name, metrics.impressions FROM keyword_view WHERE " + DATES + " AND " + LIVE_ONLY +
    " AND ad_group_criterion.status != 'REMOVED' AND ad_group_criterion.negative = FALSE"
)
KEYWORDS_HEADER = ["Keyword", "Match type", "Campaign", "Ad group", "Status", "Quality Score", "Impr."]

ADS_QUERY = (
    "SELECT campaign.name, ad_group.name, ad_group_ad.ad.final_urls, ad_group_ad.ad.responsive_search_ad.headlines, "
    "ad_group_ad.ad.responsive_search_ad.descriptions, ad_group_ad.ad_strength, "
    "ad_group_ad.policy_summary.approval_status FROM ad_group_ad WHERE " + LIVE_ONLY +
    " AND ad_group_ad.status = 'ENABLED' AND ad_group_ad.ad.type = 'RESPONSIVE_SEARCH_AD'"
)
ADS_HEADER = (["Campaign", "Ad group", "Final URL"] + [f"Headline {i}" for i in range(1, 16)] +
              [f"Description {i}" for i in range(1, 5)] + ["Ad strength", "Approval status"])

# Call details (Google forwarding numbers only); used to count missed calls.
CALLS_QUERY = (
    "SELECT call_view.call_status, call_view.start_call_date_time FROM call_view "
    "WHERE call_view.start_call_date_time >= '{start} 00:00:00' AND call_view.start_call_date_time <= '{end} 23:59:59'"
)
CALLS_HEADER = ["Call status", "Call start"]

# Change history: Google keeps change_event for the last 30 days only, and LIMIT is required.
CHANGES_QUERY = (
    "SELECT change_event.change_date_time, change_event.change_resource_type, change_event.resource_change_operation, "
    "change_event.changed_fields, change_event.user_email, change_event.client_type, change_event.campaign, change_event.change_resource_name, "
    "change_event.ad_group, change_event.old_resource, change_event.new_resource FROM change_event "
    "WHERE change_event.change_date_time >= '{start} 00:00:00' AND change_event.change_date_time <= '{end} 23:59:59' "
    "ORDER BY change_event.change_date_time DESC LIMIT 10000"
)
CAMPAIGN_NAMES_QUERY = "SELECT campaign.id, campaign.name, campaign.campaign_budget FROM campaign"
AD_GROUP_NAMES_QUERY = "SELECT ad_group.id, ad_group.name FROM ad_group"
CHANGES_HEADER = ["Change time", "Resource type", "Operation", "Campaign ID", "Campaign", "Ad group", "Changed fields",
                  "Before", "After", "Changed by", "Tool"]
CHANGES_MAX_DAYS = 29  # Google's window is 30 days in the account's time zone; one day of margin

# One row per campaign per day, for the before/after windows around each change.
DAILY_QUERY = (
    "SELECT customer.currency_code, segments.date, campaign.id, campaign.name, metrics.cost_micros, metrics.clicks, "
    "metrics.impressions, metrics.conversions, metrics.phone_calls FROM campaign WHERE " + DATES
)
DAILY_HEADER = ["Day", "Campaign ID", "Campaign", "Cost", "Clicks", "Impr.", "Conversions", "Phone calls", "Currency code"]

# Campaign comparison (one account): period totals with type, budget and impression share; daily trend.
# Fields checked live on API v26 (2026-11-18). Share metrics are absent when a campaign did not serve on Search.
COMPARE_QUERY = (
    "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros, "
    "campaign_budget.period, campaign_budget.explicitly_shared, customer.currency_code, customer.time_zone, "
    "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value, "
    "metrics.search_impression_share, metrics.search_budget_lost_impression_share, metrics.search_rank_lost_impression_share "
    "FROM campaign WHERE " + DATES + " AND campaign.status != 'REMOVED'"
)
COMPARE_HEADER = ["Campaign ID", "Campaign", "Campaign type", "Campaign status", "Budget", "Budget type", "Shared budget",
                  "Cost", "Impr.", "Clicks", "Conversions", "Conv. value", "Search impr. share", "Search lost IS (budget)",
                  "Search lost IS (rank)", "Currency code", "Time zone"]
COMPARE_DAILY_QUERY = (
    "SELECT customer.currency_code, segments.date, campaign.id, campaign.name, metrics.cost_micros, metrics.impressions, "
    "metrics.clicks, metrics.conversions, metrics.conversions_value FROM campaign WHERE " + DATES + " AND campaign.status != 'REMOVED'"
)
COMPARE_DAILY_HEADER = ["Day", "Campaign ID", "Campaign", "Cost", "Impr.", "Clicks", "Conversions", "Conv. value", "Currency code"]

# Campaign settings for Campaign QA (fields checked live on API v26, 2026-11-18). Targets are absent when not set.
SETTINGS_QUERY = (
    "SELECT customer.auto_tagging_enabled, customer.tracking_url_template, customer.final_url_suffix, campaign.id, campaign.name, "
    "campaign.status, campaign.advertising_channel_type, campaign.bidding_strategy_type, campaign.tracking_url_template, "
    "campaign.final_url_suffix, campaign.network_settings.target_search_network, campaign.network_settings.target_content_network, "
    "campaign.network_settings.target_partner_search_network, campaign.target_cpa.target_cpa_micros, "
    "campaign.maximize_conversions.target_cpa_micros, campaign.target_roas.target_roas, campaign.maximize_conversion_value.target_roas "
    "FROM campaign WHERE campaign.status != 'REMOVED'"
)
SETTINGS_HEADER = ["Campaign ID", "Campaign", "Campaign type", "Campaign status", "Bidding strategy", "Target CPA", "Target ROAS",
                   "Search network", "Display network", "Search partners", "Tracking template", "Final URL suffix",
                   "Account tracking template", "Account final URL suffix", "Auto-tagging"]

# Device breakdown (checked live on v26, 2026-11-18: matches the UI-verified October total). Google refuses
# metrics.phone_calls with segments.device, so calls are not split by device.
DEVICE_QUERY = ("SELECT customer.currency_code, segments.device, metrics.cost_micros, metrics.impressions, metrics.clicks, "
                "metrics.conversions, metrics.conversions_value FROM campaign WHERE " + DATES)
DEVICE_HEADER = ["Device", "Cost", "Impr.", "Clicks", "Conversions", "Conv. value", "Currency code"]

# Creative and competitive reports (fields checked live on v26, 2026-11-18). Auction Insights metrics are refused
# for this project (METRIC_ACCESS_DENIED), so competitors come from an uploaded Auction Insights export instead.
ASSETS_QUERY = ("SELECT customer.currency_code, campaign.name, ad_group.name, ad_group_ad_asset_view.field_type, ad_group_ad_asset_view.pinned_field, "
                "ad_group_ad_asset_view.performance_label, asset.text_asset.text, metrics.impressions, metrics.clicks, metrics.cost_micros, "
                "metrics.conversions FROM ad_group_ad_asset_view WHERE " + DATES + " AND ad_group_ad_asset_view.enabled = TRUE")
ASSETS_HEADER = ["Campaign", "Ad group", "Field", "Pinned", "Performance label", "Text", "Impr.", "Clicks", "Cost", "Conversions", "Currency code"]
PMAX_ASSETS_QUERY = ("SELECT campaign.name, asset_group.name, asset_group_asset.field_type, asset_group_asset.status, asset.type, "
                     "asset.text_asset.text FROM asset_group_asset WHERE asset_group_asset.status != 'REMOVED' AND campaign.status != 'REMOVED'")
PMAX_ASSETS_HEADER = ["Campaign", "Asset group", "Field", "Status", "Asset type", "Text"]
# Sitelinks, callouts and structured snippets live at account, campaign or ad group level: one query per level.
_EXT_FIELDS = ("asset.sitelink_asset.link_text, asset.sitelink_asset.description1, asset.sitelink_asset.description2, asset.callout_asset.callout_text, "
               "asset.structured_snippet_asset.header, asset.structured_snippet_asset.values, asset.final_urls")
_EXT_TYPES = "IN ('SITELINK', 'CALLOUT', 'STRUCTURED_SNIPPET')"
EXTENSION_QUERIES = (
    ("Account", "customerAsset", f"SELECT customer_asset.field_type, customer_asset.status, {_EXT_FIELDS} FROM customer_asset "
                                 f"WHERE customer_asset.field_type {_EXT_TYPES} AND customer_asset.status != 'REMOVED'"),
    ("Campaign", "campaignAsset", f"SELECT campaign.name, campaign.status, campaign_asset.field_type, campaign_asset.status, {_EXT_FIELDS} FROM campaign_asset "
                                  f"WHERE campaign_asset.field_type {_EXT_TYPES} AND campaign_asset.status != 'REMOVED' AND campaign.status != 'REMOVED'"),
    ("Ad group", "adGroupAsset", f"SELECT campaign.name, campaign.status, ad_group.name, ad_group_asset.field_type, ad_group_asset.status, {_EXT_FIELDS} FROM ad_group_asset "
                                 f"WHERE ad_group_asset.field_type {_EXT_TYPES} AND ad_group_asset.status != 'REMOVED' AND campaign.status != 'REMOVED'"),
)
EXTENSIONS_HEADER = ["Level", "Campaign", "Ad group", "Type", "Status", "Text", "Details", "Final URL"]
IS_QUERY = ("SELECT segments.week, campaign.name, campaign.advertising_channel_type, metrics.impressions, metrics.search_impression_share, "
            "metrics.search_top_impression_share, metrics.search_absolute_top_impression_share, metrics.search_rank_lost_impression_share, "
            "metrics.search_budget_lost_impression_share FROM campaign WHERE " + DATES + " AND campaign.status != 'REMOVED'")
IS_HEADER = ["Week", "Campaign", "Campaign type", "Impr.", "Search impr. share", "Search top IS", "Search abs. top IS",
             "Search lost IS (rank)", "Search lost IS (budget)"]

REPORT_KINDS = ("campaigns", "search_terms", "conversion_actions", "keywords", "ads", "call_details", "changes", "daily",
                "campaign_compare", "campaign_daily", "campaign_settings", "device", "assets", "pmax_assets", "impression_share", "extensions")
_TITLES = {"campaigns": "Campaign report", "search_terms": "Search terms report",
           "conversion_actions": "Conversion actions", "keywords": "Search keyword report", "ads": "Ad report",
           "call_details": "Call details", "changes": "Change history", "daily": "Daily campaign report",
           "campaign_compare": "Campaign comparison", "campaign_daily": "Daily campaign trend",
           "campaign_settings": "Campaign settings", "device": "Device report", "assets": "Responsive search ad assets",
           "pmax_assets": "Performance Max assets", "impression_share": "Weekly impression share",
           "extensions": "Sitelinks, callouts and structured snippets"}


def _enum(value) -> str:
    """GOOGLE_ANALYTICS_4_CUSTOM -> 'Google Analytics 4 Custom' (the modules match on these words)."""
    return str(value or "").replace("_", " ").title()


def _micros(value):
    return round(int(value) / 1_000_000, 2) if value not in (None, "") else ""


# Campaign level, summed per account: metrics.phone_calls is not allowed on the customer resource.
TOTALS_QUERY = (
    "SELECT customer.currency_code, metrics.cost_micros, metrics.conversions, metrics.clicks, metrics.impressions, "
    "metrics.phone_calls FROM campaign WHERE " + DATES
)
BY_ACTION_QUERY = (
    "SELECT segments.conversion_action_name, segments.conversion_action_category, metrics.all_conversions "
    "FROM customer WHERE " + DATES
)


def previous_period(start: date, end: date) -> tuple[date, date]:
    """Same length, immediately before (like-for-like)."""
    prev_end = start - timedelta(days=1)
    return prev_end - (end - start), prev_end


async def _account_totals(token: str, cid: str, start: date, end: date, client=None) -> dict:
    dates = {"start": start.isoformat(), "end": end.isoformat()}
    totals = {"cost": 0.0, "conversions": 0.0, "clicks": 0, "impressions": 0, "phone_calls": 0}
    currency = ""
    for row in await _search(token, cid, TOTALS_QUERY.format(**dates), client):
        m = row.get("metrics", {})
        currency = row.get("customer", {}).get("currencyCode", currency)
        totals["cost"] += int(m.get("costMicros", 0)) / 1_000_000
        totals["conversions"] += float(m.get("conversions", 0))
        totals["clicks"] += int(m.get("clicks", 0))
        totals["impressions"] += int(m.get("impressions", 0))
        totals["phone_calls"] += int(m.get("phoneCalls", 0))
    result = {k: round(v, 2) for k, v in totals.items()}
    result["currency"] = currency
    return result


async def _conversions_by_action(token: str, cid: str, start: date, end: date, client=None) -> list[dict]:
    """All conversions (primary and secondary) per conversion action, largest first."""
    actions: dict[str, dict] = {}
    for row in await _search(token, cid, BY_ACTION_QUERY.format(start=start.isoformat(), end=end.isoformat()), client):
        s = row.get("segments", {})
        name = s.get("conversionActionName", "")
        a = actions.setdefault(name, {"action": name, "category": _enum(s.get("conversionActionCategory")), "conversions": 0.0})
        a["conversions"] += float(row.get("metrics", {}).get("allConversions", 0))
    rows = [dict(a, conversions=round(a["conversions"], 2)) for a in actions.values() if a["conversions"]]
    return sorted(rows, key=lambda a: -a["conversions"])


async def overview(token: str, start: date, end: date, compare: bool = True,
                   compare_range: tuple[date, date] | None = None) -> list[dict]:
    """One row per active client account, each with its own totals. Nothing is summed across clients.
    The comparison is `compare_range` when given (e.g. same period last year), else the previous period."""
    accounts = [a for a in await list_accounts(token) if not a["manager"] and a["status"] in ("", "ENABLED")]
    prev_start, prev_end = compare_range or previous_period(start, end)
    limit = asyncio.Semaphore(3)  # 3 accounts x 3 queries at a time, over one shared connection pool

    async with google_oauth._client() as client:
        return list(await asyncio.gather(*(_one_account(token, a, start, end, prev_start, prev_end, compare, limit, client)
                                           for a in accounts)))


async def _one_account(token, account, start, end, prev_start, prev_end, compare, limit, client) -> dict:
    """One client's own totals; a failure becomes that client's error instead of failing the page."""
    cid = account["customer_id"]
    async with limit:
        try:
            queries = [_account_totals(token, cid, start, end, client), _conversions_by_action(token, cid, start, end, client)]
            if compare:
                queries.append(_account_totals(token, cid, prev_start, prev_end, client))
            results = await asyncio.gather(*queries)  # the account's queries run side by side
        except AdsError as exc:
            return {**account, "current": None, "previous": None, "by_action": [], "error": str(exc)}
    current, by_action = results[0], results[1]
    # Phone-call conversions: actions Google files under the "Phone call lead" category.
    current["call_conversions"] = round(sum(a["conversions"] for a in by_action if a["category"] == "Phone Call Lead"), 2)
    return {**account, "current": current, "previous": results[2] if compare else None, "by_action": by_action, "error": None}


def parse_period(start: str, end: str) -> tuple[date, date]:
    try:
        first, last = date.fromisoformat(start), date.fromisoformat(end)
    except (TypeError, ValueError) as exc:
        raise ValueError("Dates must be YYYY-MM-DD.") from exc
    if first > last:
        raise ValueError("The start date is after the end date.")
    return first, last


def _cell(value):
    # Campaign names come from the account; stop spreadsheets reading them as formulas.
    return "'" + value if isinstance(value, str) and value[:1] in ("=", "+", "-", "@") else value


async def _campaign_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, REPORT_QUERY.format(**dates)):
        campaign, budget, m = row.get("campaign", {}), row.get("campaignBudget", {}), row.get("metrics", {})
        lost = m.get("searchBudgetLostImpressionShare")
        rows.append([
            campaign.get("name", ""), _enum(campaign.get("status")),
            _micros(budget.get("amountMicros")), "Daily" if budget.get("period") == "DAILY" else _enum(budget.get("period")),
            budget.get("name", "") if budget.get("explicitlyShared") else "",
            _micros(m.get("costMicros", 0)), int(m.get("clicks", 0)), int(m.get("impressions", 0)),
            round(float(m.get("conversions", 0)), 2), round(float(m.get("conversionsValue", 0)), 2),
            f"{float(lost) * 100:.2f}%" if lost is not None else "", int(m.get("phoneCalls", 0)),
            row.get("customer", {}).get("currencyCode", ""),
        ])
    return REPORT_HEADER, rows


async def _search_term_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, SEARCH_TERMS_QUERY.format(**dates)):
        m = row.get("metrics", {})
        rows.append([
            row.get("searchTermView", {}).get("searchTerm", ""), row.get("campaign", {}).get("name", ""),
            row.get("adGroup", {}).get("name", ""), int(m.get("clicks", 0)), int(m.get("impressions", 0)),
            _micros(m.get("costMicros", 0)), round(float(m.get("conversions", 0)), 2),
            row.get("customer", {}).get("currencyCode", ""), _enum(row.get("searchTermView", {}).get("status")),
        ])
    return SEARCH_TERMS_HEADER, rows


async def _conversion_action_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    totals: dict[str, float] = {}
    for row in await _search(token, cid, CONVERSIONS_BY_ACTION_QUERY.format(**dates)):
        key = row.get("segments", {}).get("conversionAction", "")
        totals[key] = totals.get(key, 0.0) + float(row.get("metrics", {}).get("allConversions", 0))
    rows = []
    for row in await _search(token, cid, CONVERSION_ACTIONS_QUERY):
        a = row.get("conversionAction", {})
        rows.append([
            a.get("name", ""), "Primary action" if a.get("primaryForGoal") else "Secondary action", _enum(a.get("type")),
            "Every" if a.get("countingType") == "MANY_PER_CLICK" else "One", _enum(a.get("category")),
            _enum(a.get("status")), round(totals.get(a.get("resourceName", ""), 0.0), 2),
        ])
    return CONVERSION_ACTIONS_HEADER, rows


async def _keyword_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, KEYWORDS_QUERY.format(**dates)):
        c = row.get("adGroupCriterion", {})
        serving = c.get("systemServingStatus")
        rows.append([
            c.get("keyword", {}).get("text", ""), _enum(c.get("keyword", {}).get("matchType")),
            row.get("campaign", {}).get("name", ""), row.get("adGroup", {}).get("name", ""),
            "Rarely served" if serving == "RARELY_SERVED" else _enum(c.get("status")),
            c.get("qualityInfo", {}).get("qualityScore", ""), int(row.get("metrics", {}).get("impressions", 0)),
        ])
    return KEYWORDS_HEADER, rows


async def _ad_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, ADS_QUERY):
        aga = row.get("adGroupAd", {})
        ad, rsa = aga.get("ad", {}), aga.get("ad", {}).get("responsiveSearchAd", {})
        texts = lambda items, n: [i.get("text", "") for i in items][:n] + [""] * (n - len(items[:n]))
        rows.append(
            [row.get("campaign", {}).get("name", ""), row.get("adGroup", {}).get("name", ""), (ad.get("finalUrls") or [""])[0]] +
            texts(rsa.get("headlines", []), 15) + texts(rsa.get("descriptions", []), 4) +
            [_enum(aga.get("adStrength")), _enum(aga.get("policySummary", {}).get("approvalStatus"))]
        )
    return ADS_HEADER, rows


async def _call_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = [[_enum(r.get("callView", {}).get("callStatus")), r.get("callView", {}).get("startCallDateTime", "")]
            for r in await _search(token, cid, CALLS_QUERY.format(**dates))]
    return CALLS_HEADER, rows


def _id_of(resource_name: str) -> str:
    return (resource_name or "").rsplit("/", 1)[-1]


def _value_at(resource: dict, path: str) -> str:
    """One changed field's value, e.g. 'amountMicros' or 'targetCpa.targetCpaMicros', inside a change_event resource."""
    value = next(iter(resource.values()), {}) if resource else {}  # only the changed resource type is filled in
    for key in path.split("."):
        if not isinstance(value, dict):
            return ""
        value = value.get(key, "")
    if path.endswith("Micros") and value not in ("", None):
        return str(_micros(value))
    if isinstance(value, list):
        value = ", ".join(str(v.get("text", v)) if isinstance(v, dict) else str(v) for v in value)
    elif isinstance(value, dict):
        value = "(changed)"  # nested settings: the field name says what changed
    return str(value)[:80]


def changes_window_ok(start: date) -> bool:
    return start >= date.today() - timedelta(days=CHANGES_MAX_DAYS)


async def _change_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    events = await _search(token, cid, CHANGES_QUERY.format(**dates))
    campaigns, by_budget, ad_groups = {}, {}, {}
    if events:
        for r in await _search(token, cid, CAMPAIGN_NAMES_QUERY):
            c = r.get("campaign", {})
            campaigns[str(c.get("id", ""))] = c.get("name", "")
            by_budget.setdefault(c.get("campaignBudget", ""), []).append(str(c.get("id", "")))
    if any(r.get("changeEvent", {}).get("adGroup") for r in events):
        ad_groups = {str(r.get("adGroup", {}).get("id", "")): r.get("adGroup", {}).get("name", "")
                     for r in await _search(token, cid, AD_GROUP_NAMES_QUERY)}
    rows = []
    for row in events:
        e = row.get("changeEvent", {})
        fields = [f for f in str(e.get("changedFields", "")).split(",") if f]
        side = lambda key: "; ".join(f"{f}: {_value_at(e.get(key) or {}, f)}" for f in fields[:6])[:300]
        campaign_id = _id_of(e.get("campaign", ""))
        # Budget changes carry no campaign: name it when exactly one campaign uses that budget.
        if not campaign_id and e.get("changeResourceType") == "CAMPAIGN_BUDGET":
            users = by_budget.get(e.get("changeResourceName", ""), [])
            campaign_id = users[0] if len(users) == 1 else ""
        elif not campaign_id and e.get("changeResourceType") == "CAMPAIGN":
            campaign_id = _id_of(e.get("changeResourceName", ""))
        rows.append([
            e.get("changeDateTime", ""), _enum(e.get("changeResourceType")), _enum(e.get("resourceChangeOperation")),
            campaign_id, campaigns.get(campaign_id, ""), ad_groups.get(_id_of(e.get("adGroup", "")), ""),
            ", ".join(fields), side("oldResource"), side("newResource"), e.get("userEmail", ""),
            _enum(e.get("clientType")).replace("Google Ads ", ""),
        ])
    return CHANGES_HEADER, rows


async def _daily_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, DAILY_QUERY.format(**dates)):
        c, m = row.get("campaign", {}), row.get("metrics", {})
        rows.append([
            row.get("segments", {}).get("date", ""), str(c.get("id", "")), c.get("name", ""), _micros(m.get("costMicros", 0)),
            int(m.get("clicks", 0)), int(m.get("impressions", 0)), round(float(m.get("conversions", 0)), 2),
            int(m.get("phoneCalls", 0)), row.get("customer", {}).get("currencyCode", ""),
        ])
    return DAILY_HEADER, rows


def _share(value) -> str:
    """Google reports shares under 10% as 0.0999 and over 90% as 0.9001; keep those as ranges, absent as blank."""
    if value in (None, ""):
        return ""
    v = float(value)
    return "< 10%" if v == 0.0999 else "> 90%" if v == 0.9001 else f"{v * 100:.2f}%"


async def _compare_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, COMPARE_QUERY.format(**dates)):
        c, b, m, cu = row.get("campaign", {}), row.get("campaignBudget", {}), row.get("metrics", {}), row.get("customer", {})
        rows.append([
            str(c.get("id", "")), c.get("name", ""), _enum(c.get("advertisingChannelType")), _enum(c.get("status")),
            _micros(b.get("amountMicros")), "Daily" if b.get("period") == "DAILY" else _enum(b.get("period")),
            "Yes" if b.get("explicitlyShared") else "No",
            _micros(m.get("costMicros", 0)), int(m.get("impressions", 0)), int(m.get("clicks", 0)),
            round(float(m.get("conversions", 0)), 2), round(float(m.get("conversionsValue", 0)), 2),
            _share(m.get("searchImpressionShare")), _share(m.get("searchBudgetLostImpressionShare")),
            _share(m.get("searchRankLostImpressionShare")), cu.get("currencyCode", ""), cu.get("timeZone", ""),
        ])
    return COMPARE_HEADER, rows


async def _compare_daily_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, COMPARE_DAILY_QUERY.format(**dates)):
        c, m = row.get("campaign", {}), row.get("metrics", {})
        rows.append([
            row.get("segments", {}).get("date", ""), str(c.get("id", "")), c.get("name", ""), _micros(m.get("costMicros", 0)),
            int(m.get("impressions", 0)), int(m.get("clicks", 0)), round(float(m.get("conversions", 0)), 2),
            round(float(m.get("conversionsValue", 0)), 2), row.get("customer", {}).get("currencyCode", ""),
        ])
    return COMPARE_DAILY_HEADER, rows


async def _settings_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    yes = lambda v: "Yes" if v else "No"
    rows = []
    for row in await _search(token, cid, SETTINGS_QUERY):
        c, cu, n = row.get("campaign", {}), row.get("customer", {}), row.get("campaign", {}).get("networkSettings", {})
        tcpa = c.get("targetCpa", {}).get("targetCpaMicros") or c.get("maximizeConversions", {}).get("targetCpaMicros")
        troas = c.get("targetRoas", {}).get("targetRoas") or c.get("maximizeConversionValue", {}).get("targetRoas")
        rows.append([
            str(c.get("id", "")), c.get("name", ""), _enum(c.get("advertisingChannelType")), _enum(c.get("status")),
            _enum(c.get("biddingStrategyType")), _micros(tcpa) if tcpa else "", troas if troas else "",
            yes(n.get("targetSearchNetwork")), yes(n.get("targetContentNetwork")), yes(n.get("targetPartnerSearchNetwork")),
            c.get("trackingUrlTemplate", ""), c.get("finalUrlSuffix", ""), cu.get("trackingUrlTemplate", ""),
            cu.get("finalUrlSuffix", ""), yes(cu.get("autoTaggingEnabled")),
        ])
    return SETTINGS_HEADER, rows


async def _device_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    totals: dict[str, list] = {}  # summed over campaigns: one row per device
    currency = ""
    for row in await _search(token, cid, DEVICE_QUERY.format(**dates)):
        m = row.get("metrics", {})
        currency = row.get("customer", {}).get("currencyCode", currency)
        t = totals.setdefault(_enum(row.get("segments", {}).get("device")), [0, 0, 0, 0.0, 0.0])
        t[0] += int(m.get("costMicros", 0)); t[1] += int(m.get("impressions", 0)); t[2] += int(m.get("clicks", 0))
        t[3] += float(m.get("conversions", 0)); t[4] += float(m.get("conversionsValue", 0))
    rows = [[d, _micros(t[0]), t[1], t[2], round(t[3], 2), round(t[4], 2), currency] for d, t in sorted(totals.items(), key=lambda kv: -kv[1][0])]
    return DEVICE_HEADER, rows


async def _asset_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, ASSETS_QUERY.format(**dates)):
        v, m = row.get("adGroupAdAssetView", {}), row.get("metrics", {})
        rows.append([row.get("campaign", {}).get("name", ""), row.get("adGroup", {}).get("name", ""), _enum(v.get("fieldType")),
                     _enum(v.get("pinnedField")) if v.get("pinnedField") not in (None, "UNSPECIFIED") else "",
                     _enum(v.get("performanceLabel")) if v.get("performanceLabel") not in (None, "UNSPECIFIED", "UNKNOWN") else "",
                     row.get("asset", {}).get("textAsset", {}).get("text", ""), int(m.get("impressions", 0)), int(m.get("clicks", 0)),
                     _micros(m.get("costMicros", 0)), round(float(m.get("conversions", 0)), 2), row.get("customer", {}).get("currencyCode", "")])
    return ASSETS_HEADER, rows


async def _pmax_asset_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = [[r.get("campaign", {}).get("name", ""), r.get("assetGroup", {}).get("name", ""), _enum(r.get("assetGroupAsset", {}).get("fieldType")),
             _enum(r.get("assetGroupAsset", {}).get("status")), _enum(r.get("asset", {}).get("type")), r.get("asset", {}).get("textAsset", {}).get("text", "")]
            for r in await _search(token, cid, PMAX_ASSETS_QUERY)]
    return PMAX_ASSETS_HEADER, rows


async def _is_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    rows = []
    for row in await _search(token, cid, IS_QUERY.format(**dates)):
        c, m = row.get("campaign", {}), row.get("metrics", {})
        rows.append([row.get("segments", {}).get("week", ""), c.get("name", ""), _enum(c.get("advertisingChannelType")), int(m.get("impressions", 0)),
                     _share(m.get("searchImpressionShare")), _share(m.get("searchTopImpressionShare")), _share(m.get("searchAbsoluteTopImpressionShare")),
                     _share(m.get("searchRankLostImpressionShare")), _share(m.get("searchBudgetLostImpressionShare"))])
    return IS_HEADER, rows


async def _extension_rows(token: str, cid: str, dates: dict) -> tuple[list, list]:
    """No dates: these are the assets attached now, at every level. Text is the link text, callout or snippet values."""
    rows = []
    for level, link, query in EXTENSION_QUERIES:
        for r in await _search(token, cid, query):
            a, kind = r.get("asset", {}), r.get(link, {}).get("fieldType")
            s, c, sn = a.get("sitelinkAsset", {}), a.get("calloutAsset", {}), a.get("structuredSnippetAsset", {})
            text = s.get("linkText") or c.get("calloutText") or "; ".join(sn.get("values", []))
            details = " / ".join(x for x in (s.get("description1"), s.get("description2")) if x) if kind == "SITELINK" else \
                ("Header: " + sn.get("header", "") if kind == "STRUCTURED_SNIPPET" else "")
            rows.append([level, r.get("campaign", {}).get("name", ""), r.get("adGroup", {}).get("name", ""), _enum(kind),
                         _enum(r.get(link, {}).get("status")), text, details, (a.get("finalUrls") or [""])[0]])
    return EXTENSIONS_HEADER, rows


_BUILDERS = {"campaigns": _campaign_rows, "search_terms": _search_term_rows,
             "conversion_actions": _conversion_action_rows, "keywords": _keyword_rows, "ads": _ad_rows,
             "call_details": _call_rows, "changes": _change_rows, "daily": _daily_rows,
             "campaign_compare": _compare_rows, "campaign_daily": _compare_daily_rows,
             "campaign_settings": _settings_rows, "device": _device_rows, "assets": _asset_rows, "pmax_assets": _pmax_asset_rows,
             "impression_share": _is_rows, "extensions": _extension_rows}


async def report_csv(access_token: str, customer_id: str, kind: str, start: date, end: date) -> str:
    if kind not in _BUILDERS:
        raise ValueError("Unknown report kind.")
    header, rows = await _BUILDERS[kind](access_token, customer_id, {"start": start.isoformat(), "end": end.isoformat()})
    out = io.StringIO()
    writer = csv.writer(out, lineterminator="\r\n")
    writer.writerow([f"{_TITLES[kind]} (Google Ads API) for customer {customer_id}"])
    writer.writerow([f"{start.isoformat()} - {end.isoformat()}"])
    writer.writerow(header)
    for row in rows:
        writer.writerow([_cell(x) for x in row])
    return out.getvalue()

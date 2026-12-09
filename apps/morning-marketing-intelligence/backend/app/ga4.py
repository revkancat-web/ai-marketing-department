"""Google Analytics 4, read-only, through a service account. Approved by the user on 2026-12-08.

Only two calls: Admin API accountSummaries (GET) and Data API runReport (a POST that only reads), with the
analytics.readonly scope. The app sees only properties where the service account was added as Viewer.
The key file (ga4-key.json) is read here and never returned or logged.
"""
from __future__ import annotations

import asyncio
import base64
import json
import time
from datetime import date, datetime, timedelta

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding
from fastapi import FastAPI, HTTPException, Request

from .config import settings
from .security import require_same_origin_write

SCOPE = "https://www.googleapis.com/auth/analytics.readonly"
TOKEN_URL = "https://oauth2.googleapis.com/token"  # fixed here, never taken from the key file
ADMIN = "https://analyticsadmin.googleapis.com/v1beta/accountSummaries"
DATA = "https://analyticsdata.googleapis.com/v1beta/properties/"
transport: httpx.AsyncBaseTransport | None = None  # tests only

TRAFFIC = ("sessions", "totalUsers", "engagementRate", "keyEvents")
CARDS = ("sessions", "totalUsers", "newUsers", "engagementRate", "keyEvents")
# view -> tables as (title, dimension, metrics). The first metric sorts the table.
VIEWS = {
    "totals": (),  # Morning Intelligence: the score cards only, two queries a property
    "overview": (("Channels","sessionDefaultChannelGroup", TRAFFIC), ("Landing pages", "landingPage", TRAFFIC)),
    "traffic": (("Channel group", "sessionDefaultChannelGroup", TRAFFIC), ("Source / medium", "sessionSourceMedium", TRAFFIC),
                ("Campaign", "sessionCampaignName", TRAFFIC)),
    "ads": (("Campaign", "sessionCampaignName", TRAFFIC), ("Ad group", "sessionGoogleAdsAdGroupName", TRAFFIC),
            ("Keyword", "sessionGoogleAdsKeyword", TRAFFIC), ("Landing page", "landingPage", TRAFFIC)),
    # One row per ad visit in practice: rows split by the minute the visit started.
    "clicks": (("Each Google Ads visit", ("dateHourMinute", "sessionCampaignName", "sessionGoogleAdsKeyword", "city",
                                          "deviceCategory", "landingPage"), ("sessions", "userEngagementDuration", "keyEvents")),),
    "keywords": (("Keyword you bid on", "sessionGoogleAdsKeyword", TRAFFIC),
                 ("Search the visitor typed", "sessionGoogleAdsQuery", TRAFFIC)),
    # The sessionManual* fields hold only what the URL's utm_ tags said.
    "utm": (("Source / medium / campaign", ("sessionManualSource", "sessionManualMedium", "sessionManualCampaignName"), TRAFFIC),
            ("utm_source", "sessionManualSource", TRAFFIC), ("utm_medium", "sessionManualMedium", TRAFFIC),
            ("utm_campaign", "sessionManualCampaignName", TRAFFIC), ("utm_term", "sessionManualTerm", TRAFFIC),
            ("utm_content", "sessionManualAdContent", TRAFFIC)),
    "events": (("Event name", "eventName", ("eventCount", "totalUsers", "keyEvents")),),
    "geo": (("Country", "country", TRAFFIC), ("Region", "region", TRAFFIC), ("City", "city", TRAFFIC)),
    "pages": (("Page path", "pagePath", ("screenPageViews", "totalUsers", "keyEvents")), ("Landing page", "landingPage", TRAFFIC)),
}


def _exact(field: str, value: str) -> dict:
    return {"filter": {"fieldName": field, "stringFilter": {"matchType": "EXACT", "value": value}}}


# Google Ads visits (Search, Performance Max and the rest) all arrive as google / cpc.
ADS_ONLY = {"andGroup": {"expressions": [_exact("sessionSource", "google"), _exact("sessionMedium", "cpc")]}}


class Ga4Error(RuntimeError):
    pass


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _assertion() -> str:
    try:
        key = json.loads(settings.ga4_key_path.read_text(encoding="utf-8"))
        private = serialization.load_pem_private_key(key["private_key"].encode(), password=None)
        now = int(time.time())
        claims = {"iss": key["client_email"], "scope": SCOPE, "aud": TOKEN_URL, "iat": now, "exp": now + 3600}
        body = f'{_b64(b"{\"alg\":\"RS256\",\"typ\":\"JWT\"}")}.{_b64(json.dumps(claims).encode())}'
        return f"{body}.{_b64(private.sign(body.encode(), padding.PKCS1v15(), hashes.SHA256()))}"
    except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
        # "from None": the original error can quote the file's contents.
        raise Ga4Error(f"ga4-key.json could not be used ({type(exc).__name__}). Download a new key.") from None


async def _send(client: httpx.AsyncClient, method: str, url: str, **kwargs) -> dict:
    try:
        response = await client.request(method, url, **kwargs)
    except httpx.HTTPError as exc:
        raise Ga4Error("Could not reach Google Analytics.") from exc
    if response.status_code == 403:
        raise Ga4Error("Google Analytics refused (HTTP 403). Add the service account as Viewer on this property.")
    if response.status_code == 429:
        raise Ga4Error("Google Analytics quota is used up for now. Try again later.")
    if response.status_code >= 400:
        raise Ga4Error(f"Google Analytics returned HTTP {response.status_code}.")
    try:
        return response.json()
    except ValueError as exc:
        raise Ga4Error("Google Analytics sent an unreadable answer.") from exc


async def _token(client: httpx.AsyncClient) -> dict:
    data = {"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": _assertion()}
    token = (await _send(client, "POST", TOKEN_URL, data=data)).get("access_token")
    if not token:
        raise Ga4Error("Google did not return an access token.")
    return {"Authorization": f"Bearer {token}"}


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=30, transport=transport)


async def properties() -> list[dict]:
    out, page = [], ""
    async with _client() as client:
        headers = await _token(client)
        while True:
            params = {"pageSize": 200, **({"pageToken": page} if page else {})}
            body = await _send(client, "GET", ADMIN, headers=headers, params=params)
            for account in body.get("accountSummaries", []):
                for p in account.get("propertySummaries", []):
                    out.append({"id": p["property"].split("/")[-1], "name": p.get("displayName", ""),
                                "account": account.get("displayName", "")})
            page = body.get("nextPageToken", "")
            if not page:
                return sorted(out, key=lambda p: (p["account"].lower(), p["name"].lower()))


def _row(row: dict, metrics: tuple) -> dict:
    return {name: float(v.get("value") or 0) for name, v in zip(metrics, row.get("metricValues", []))}


def _visits(rows: list[dict]) -> list[dict]:
    """GA4 returns one row per active minute. Join minutes of the same campaign, keyword, city, device and
    landing page that are at most 30 minutes apart (GA4's own session timeout), newest visit first.
    shortcut: two people who match on all five within 30 minutes count as one; GA4 gives no visit id here.
    """
    visits, last = [], {}
    for row in sorted(rows, key=lambda r: r["cells"][0]):
        try:
            when = datetime.strptime(row["cells"][0], "%Y%m%d%H%M")
        except ValueError:
            continue
        who = tuple(row["cells"][1:])
        seen = last.get(who)
        if seen and when - seen[0] <= timedelta(minutes=30):
            visit = seen[1]
            for name in ("sessions", "userEngagementDuration", "keyEvents"):
                visit[name] += row[name]
        else:
            visit = dict(row)
            visits.append(visit)
        last[who] = (when, visit)
    return visits[::-1]


async def report(property_id: int, start: date, end: date, view: str = "overview") -> dict:
    """Score cards and a daily line for this period and the one before, plus the view's tables."""
    prev_end = date.fromordinal(start.toordinal() - 1)
    prev_start = prev_end - (end - start)
    async with _client() as client:
        headers = await _token(client)
        gate = asyncio.Semaphore(4)

        async def run(first: date, last: date, metrics: tuple, dimension: str | tuple = "", **extra) -> list[dict]:
            body = {"dateRanges": [{"startDate": str(first), "endDate": str(last)}],
                    "metrics": [{"name": m} for m in metrics], **extra}
            if dimension:
                names = (dimension,) if isinstance(dimension, str) else dimension
                body["dimensions"] = [{"name": n} for n in names]
            if view in ("ads", "keywords", "clicks"):
                body["dimensionFilter"] = ADS_ONLY
            elif view == "utm":
                # Auto-tagged ads carry no utm_ tags, so the sessionManual* fields call them "google organic".
                body["dimensionFilter"] = {"notExpression": ADS_ONLY}
            async with gate:
                answer = await _send(client, "POST", f"{DATA}{property_id}:runReport", headers=headers, json=body)
            rows = []
            for r in answer.get("rows", []):
                cells = [v.get("value") or "(not set)" for v in r["dimensionValues"]] if dimension else []
                rows.append({**({"key": " · ".join(cells), "cells": cells} if dimension else {}), **_row(r, metrics)})
            return rows

        def table(dimension, metrics: tuple):
            if view == "clicks":  # newest visit first
                return run(start, end, metrics, dimension, limit=10000,
                           orderBys=[{"dimension": {"dimensionName": "dateHourMinute"}, "desc": True}])
            return run(start, end, metrics, dimension, limit=100,
                       orderBys=[{"metric": {"metricName": metrics[0]}, "desc": True}])

        if view == "totals":
            now, before = await asyncio.gather(run(start, end, CARDS), run(prev_start, prev_end, CARDS))
            return {"prev_start": str(prev_start), "prev_end": str(prev_end),
                    "totals": now[0] if now else {}, "previous": before[0] if before else {}}

        by_day = {"keepEmptyRows": True, "orderBys": [{"dimension": {"dimensionName": "date"}}], "limit": 401}
        totals, before, line, line_before, *tables = await asyncio.gather(
            run(start, end, CARDS), run(prev_start, prev_end, CARDS),
            run(start, end, ("sessions",), "date", **by_day), run(prev_start, prev_end, ("sessions",), "date", **by_day),
            *(table(dimension, metrics) for _, dimension, metrics in VIEWS[view]))
        if view == "clicks":
            tables = [_visits(tables[0])]
    return {"prev_start": str(prev_start), "prev_end": str(prev_end),
            "totals": totals[0] if totals else {}, "previous": before[0] if before else {},
            "daily": line, "daily_previous": line_before,
            "tables": [{"title": title, "metrics": list(metrics), "rows": rows}
                       for (title, _, metrics), rows in zip(VIEWS[view], tables)]}


def register(app: FastAPI) -> None:
    @app.get("/api/ga4/report")
    async def ga4_report(request: Request, property_id: str = "", start: str = "", end: str = "",
                         view: str = "overview"):
        require_same_origin_write(request)  # other websites must not trigger API calls
        if not settings.ga4_key_path.is_file():
            return {"configured": False}
        try:
            if not property_id:
                return {"configured": True, "properties": await properties()}
            try:
                number, first, last = int(property_id), date.fromisoformat(start), date.fromisoformat(end)
            except ValueError:
                raise HTTPException(400, "Choose a property and dates like 2026-11-01.")
            if number <= 0 or view not in VIEWS or not 0 <= (last - first).days <= 400:
                raise HTTPException(400, "Choose a period of 400 days or less.")
            return {"configured": True, **await report(number, first, last, view)}
        except Ga4Error as exc:
            raise HTTPException(502, str(exc))

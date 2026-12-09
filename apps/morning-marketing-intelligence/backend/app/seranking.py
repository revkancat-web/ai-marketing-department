"""SE Ranking, read-only (Project API). Approved by the user on 2026-12-07.

The account key can also edit and delete, so read-only is enforced here: only GET, only the four paths
in PATHS. No Data API calls (they spend paid credits). The key is sent in a header, never returned.
"""
from __future__ import annotations

import re
from collections import Counter
from datetime import date

import httpx
from fastapi import FastAPI, HTTPException, Request, Response

from .config import settings
from .security import require_same_origin_write
from .xlsx import HEADER, INT, DEC, NORMAL, TITLE, UP, UP_BAD, UP_DEC, workbook

API = "https://api.seranking.com/v1/project-management/"
PATHS = frozenset({"sites", "sites/search-engines", "keywords", "sites/positions"})
transport: httpx.AsyncBaseTransport | None = None  # tests only


class SeRankingError(RuntimeError):
    pass


async def _get(client: httpx.AsyncClient, path: str, **params) -> list:
    if path not in PATHS:
        raise SeRankingError("This SE Ranking call is not approved.")
    headers = {"Authorization": f"Token {settings.seranking_api_key}"}
    try:
        response = await client.get(API + path, headers=headers, params=params)
    except (httpx.HTTPError, UnicodeError) as exc:  # UnicodeError: a mistyped key with odd characters
        raise SeRankingError("Could not reach SE Ranking.") from exc
    if response.status_code in (401, 403):
        raise SeRankingError("SE Ranking refused the key. Check SERANKING_API_KEY in .env, then restart the app.")
    if response.status_code == 429:
        raise SeRankingError("SE Ranking says too many requests. Wait a few minutes and try again.")
    if response.status_code >= 400:
        raise SeRankingError(f"SE Ranking returned HTTP {response.status_code}.")
    try:
        body = response.json()
    except ValueError as exc:
        raise SeRankingError("SE Ranking sent an unreadable answer.") from exc
    if not isinstance(body, list):
        raise SeRankingError("SE Ranking sent an answer in an unexpected shape.")
    return body


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=30, transport=transport)


async def projects() -> list[dict]:
    async with _client() as client:
        rows = await _get(client, "sites")
    # Only these fields: the full answer also holds a guest link that opens a project without sign-in.
    out = [{"id": r.get("id"), "title": r.get("title") or r.get("name"), "site": r.get("name"),
            "active": str(r.get("is_active")) == "1"} for r in rows]
    return sorted(out, key=lambda p: (not p["active"], str(p["title"]).lower()))


async def positions(site_id: int, start: date, end: date) -> list[dict]:
    """One table per search engine: each keyword's first and latest position inside the period."""
    async with _client() as client:
        engines = await _get(client, "sites/search-engines", site_id=site_id)
        words = await _get(client, "keywords", site_id=site_id)
        stats = await _get(client, "sites/positions", site_id=site_id, date_from=str(start), date_to=str(end))
    names = {str(k.get("id")): k.get("name") for k in words}
    labels = {str(e.get("site_engine_id")): e.get("region_name") for e in engines}
    out = []
    for group in stats:
        engine = str(group.get("site_engine_id"))
        rows = []
        for keyword in group.get("keywords") or []:
            checks = sorted(keyword.get("positions") or [], key=lambda p: str(p.get("date")))
            first, last = (checks[0], checks[-1]) if checks else ({}, {})
            # 0 means the site was not found at that check, so there is no number to compare.
            now, before = int(last.get("pos") or 0) or None, int(first.get("pos") or 0) or None
            rows.append({"keyword": names.get(str(keyword.get("id"))) or f"#{keyword.get('id')}",
                         "now": now, "before": before, "now_date": last.get("date"), "before_date": first.get("date"),
                         "volume": keyword.get("volume")})
        # A project can hold the same keyword more than once, each with its own history: flag, never merge.
        seen = Counter(r["keyword"].strip().lower() for r in rows)
        for r in rows:
            r["entries"] = seen[r["keyword"].strip().lower()]
        rows.sort(key=lambda r: (r["now"] is None, r["now"] or 0, r["keyword"]))
        out.append({"engine": labels.get(engine) or "No city set", "different_keywords": len(seen), "keywords": rows})
    return out


def _summary_rows(rows: list[dict]) -> tuple[list, list, list]:
    """KPI rows, position bands and five worst drops. Same rules as summarise()/drops() in seranking.js."""
    both = [r for r in rows if r["now"] and r["before"]]

    def count(key: str, low: int, high: int) -> int:
        return sum(1 for r in rows if r[key] and low <= r[key] <= high)

    def missing(key: str) -> int:  # checked but not found; never-checked keywords have no date
        return sum(1 for r in rows if not r[key] and r[key + "_date"])

    def line(label: str, now, before, style: int = UP, change=None) -> list:
        if change is None and now is not None and before is not None:
            change = now - before
        return [(label, NORMAL), (now, DEC if style == UP_DEC else INT), (before, DEC if style == UP_DEC else INT), (change, style)]

    avg_now, avg_before = (sum(r[k] for r in both) / len(both) if both else None for k in ("now", "before"))
    kpis = [
        line("Top 3", count("now", 1, 3), count("before", 1, 3)),
        line("Top 10", count("now", 1, 10), count("before", 1, 10)),
        # A lower position is better, so the arrow shows places gained.
        line("Average position (found both times)", avg_now, avg_before, UP_DEC, avg_before - avg_now if both else None),
        line("Keywords improved", sum(r["now"] < r["before"] for r in both), None),
        line("Keywords declined", sum(r["now"] > r["before"] for r in both), None),
        line("Not found", missing("now"), missing("before"), UP_BAD),
    ]
    bands = [[(label, NORMAL), (count("now", low, high), INT), (count("before", low, high), INT)]
             for label, low, high in (("1-3", 1, 3), ("4-10", 4, 10), ("11-20", 11, 20), ("21 and lower", 21, 10**6))]
    bands.append([("Not found", NORMAL), (missing("now"), INT), (missing("before"), INT)])
    fell = [r for r in rows if r["before"] and ((not r["now"] and r["now_date"]) or (r["now"] and r["now"] > r["before"]))]
    fell.sort(key=lambda r: (bool(r["now"]), r["before"] if not r["now"] else r["before"] - r["now"]))
    return kpis, bands, fell[:5]


def _keyword_row(r: dict) -> list:
    name = f"{r['keyword']} (added {r['entries']} times)" if r["entries"] > 1 else r["keyword"]
    now, before = (r[k] or ("not found" if r[k + "_date"] else "not checked") for k in ("now", "before"))
    change = r["before"] - r["now"] if r["now"] and r["before"] else None
    if r["before"] and not r["now"] and r["now_date"]:
        change = "dropped out"
    return [(name, NORMAL), (now, INT), (before, INT), (change, UP), (r["volume"], INT)]


def report_workbook(title: str, start: date, end: date, engines: list[dict]) -> bytes:
    def header(*names: str) -> list:
        return [(n, HEADER) for n in names]

    summary, bars, sheets = [[(f"{title}: keyword rankings", TITLE)], [(f"{start} to {end}", NORMAL)]], [], []
    for e in engines:
        rows = e["keywords"]
        kpis, bands, fell = _summary_rows(rows)
        summary += [[], [(e["engine"], TITLE)], [(f"{e['different_keywords']} keywords tracked ({len(rows)} entries)", NORMAL)],
                    header("Key number", "Now", "At start", "Change"), *kpis,
                    [], header("Position", "Now", "At start")]
        bars.append(f"B{len(summary) + 1}:C{len(summary) + len(bands)}")
        summary += [*bands, [], header("Biggest drops", "Now", "At start", "Change", "Search volume")]
        summary += [_keyword_row(r) for r in fell] or [[("No keyword dropped.", NORMAL)]]
        sheets.append({"name": e["engine"], "widths": [48, 14, 14, 14, 16], "header_row": 1,
                       "bars": [f"E2:E{len(rows) + 1}"] if rows else [],
                       "rows": [header("Keyword", "Position now", "At start", "Change", "Search volume"),
                                *(_keyword_row(r) for r in rows)]})
    sheets.insert(0, {"name": "Summary", "widths": [48, 14, 14, 14, 16], "bars": bars, "rows": summary})
    return workbook(sheets, title=f"{title} rankings {start} to {end}")


def _period(site_id: str, start: str, end: str) -> tuple[int, date, date]:
    try:
        number, first, last = int(site_id), date.fromisoformat(start), date.fromisoformat(end)
    except ValueError:
        raise HTTPException(400, "Choose a project and dates like 2026-11-01.")
    if not 0 <= (last - first).days <= 400:
        raise HTTPException(400, "Choose a period of 400 days or less.")
    return number, first, last


def register(app: FastAPI) -> None:
    @app.get("/api/seranking/report.xlsx")
    async def seranking_xlsx(request: Request, site_id: str = "", start: str = "", end: str = ""):
        """Excel report for one project. A draft: never sent."""
        require_same_origin_write(request)
        if not settings.seranking_api_key:
            raise HTTPException(400, "SE Ranking is not connected.")
        number, first, last = _period(site_id, start, end)
        try:
            title = next((str(p["title"]) for p in await projects() if str(p["id"]) == str(number)), None)
            if title is None:
                raise HTTPException(404, "Unknown project.")
            data = report_workbook(title, first, last, await positions(number, first, last))
        except SeRankingError as exc:
            raise HTTPException(502, str(exc))
        slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-") or "project"
        name = f"{slug}_se-ranking_{first}_to_{last}.xlsx"
        return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": f'attachment; filename="{name}"'})

    @app.get("/api/seranking/report")
    async def seranking_report(request: Request, site_id: str = "", start: str = "", end: str = ""):
        require_same_origin_write(request)  # other websites must not trigger API calls
        if not settings.seranking_api_key:
            return {"configured": False}
        try:
            if not site_id:
                return {"configured": True, "projects": await projects()}
            number, first, last = _period(site_id, start, end)
            return {"configured": True, "engines": await positions(number, first, last)}
        except SeRankingError as exc:
            raise HTTPException(502, str(exc))

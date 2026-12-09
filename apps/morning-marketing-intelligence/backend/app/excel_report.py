"""Professional Excel client report (one client, one period pair). Read-only: uses the existing report builders
(googleAds:search only) and the local findings ledger. Missing values stay empty; ROAS only when values are real.
"""
from __future__ import annotations

from datetime import date, datetime, timezone

from . import google_ads as ga
from . import workspace_store
from .xlsx import BAD_PCT, BOLD, DEC, GOOD_PCT, HEADER, INT, LABEL, MONEY, NORMAL, PCT, TITLE, WRAP, workbook

SECTIONS = ("summary", "kpis", "campaigns", "actions", "daily", "optimization")
INFO_QUERY = "SELECT customer.descriptive_name, customer.currency_code, customer.time_zone FROM customer"
# (key, label, style, direction: +1 higher is better, -1 lower is better, 0 neither)
KPIS = [("cost", "Spend", MONEY, 0), ("impr", "Impressions", INT, 1), ("clicks", "Clicks", INT, 1), ("ctr", "CTR", PCT, 1),
        ("cpc", "Average CPC", MONEY, -1), ("conv", "Conversions", DEC, 1), ("cvr", "Conversion rate", PCT, 1),
        ("cpa", "CPA", MONEY, -1), ("value", "Conversion value", MONEY, 1), ("roas", "ROAS", DEC, 1)]


def _div(a, b):
    return a / b if a is not None and b else None


def _num(v):
    try:
        return float(str(v).replace("%", "")) if v not in ("", None) else None
    except ValueError:
        return None


def _rows(header, rows):
    return [dict(zip(header, r)) for r in rows]


def totals(campaigns: list[dict], value_valid: bool) -> dict:
    t = {k: sum(_num(r.get(c)) or 0 for r in campaigns) if campaigns else None
         for k, c in (("cost", "Cost"), ("impr", "Impr."), ("clicks", "Clicks"), ("conv", "Conversions"), ("value", "Conv. value"))}
    t.update(ctr=_div(t["clicks"], t["impr"]), cpc=_div(t["cost"], t["clicks"]), cvr=_div(t["conv"], t["clicks"]), cpa=_div(t["cost"], t["conv"]),
             roas=_div(t["value"], t["cost"]) if value_valid else None)
    if not value_valid:
        t["value"] = None
    return t


def value_is_real(campaigns: list[dict]) -> bool:
    v = sum(_num(r.get("Conv. value")) or 0 for r in campaigns)
    c = sum(_num(r.get("Conversions")) or 0 for r in campaigns)
    return v > 0 and not (c > 0 and abs(v - c) <= c * 0.005)


def interpret(direction: int, pct) -> tuple[str, int]:
    if pct is None:
        return "No comparison", PCT
    if abs(pct) < 0.05:
        return "Little change (under 5%)", PCT
    if not direction:
        return ("Up" if pct > 0 else "Down") + " (neither good nor bad on its own)", PCT
    better = pct * direction > 0
    return ("Better" if better else "Worse") + (" (higher is better)" if direction > 0 else " (lower is better)"), GOOD_PCT if better else BAD_PCT


async def build(token: str, cid: str, start: date, end: date, prev: tuple[date, date] | None, sections: set[str], spend_only: bool) -> tuple[bytes, str]:
    d = {"start": start.isoformat(), "end": end.isoformat()}
    info_rows = await ga._search(token, cid, INFO_QUERY)
    info = info_rows[0].get("customer", {}) if info_rows else {}
    name, currency, tz = info.get("descriptiveName", ""), info.get("currencyCode", ""), info.get("timeZone", "")
    cur = _rows(*(await ga._campaign_rows(token, cid, d)))
    prv = _rows(*(await ga._campaign_rows(token, cid, {"start": prev[0].isoformat(), "end": prev[1].isoformat()}))) if prev else None
    ok = value_is_real(cur)
    t, p = totals(cur, ok), totals(prv, ok) if prv is not None else None
    period = f"{start.isoformat()} to {end.isoformat()}"
    cperiod = f"{prev[0].isoformat()} to {prev[1].isoformat()}" if prev else "No comparison"
    pct = lambda k: (t[k] - p[k]) / p[k] if p and t[k] is not None and p[k] else None
    sheets = []

    if "summary" in sections:
        pos, att = [], []
        for key, label, style, direction in KPIS:
            c = pct(key)
            if c is not None and abs(c) >= 0.10 and direction:
                (pos if c * direction > 0 else att).append(f"{label}: {c:+.1%} vs the comparison period")
        plan = [f for f in workspace_store.list_for(cid) if f["module"] == "plan"]
        nxt = [f["title"] for f in plan if f["status"] in workspace_store.OPEN][:8]
        rows = [[(f"{name or cid} — Google Ads performance report", TITLE)], [("DRAFT — not sent. For review before sharing with the client.", WRAP)], []]
        for k, v in (("Client", name), ("Customer ID", f"{cid[:3]}-{cid[3:6]}-{cid[6:]}"), ("Currency", currency), ("Account time zone", tz),
                     ("Reporting period", period), ("Comparison period", cperiod), ("Data retrieved", datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")),
                     ("Conversions", "Google Ads reported conversions (platform data), not verified qualified leads")):
            rows.append([(k, LABEL), (v, WRAP)])
        rows += [[], [("KPI summary", BOLD)]]
        for key, label, style, direction in KPIS[:9] + ([KPIS[9]] if ok else []):
            c = pct(key)
            rows.append([(label, LABEL), (t[key], style), (p[key] if p else None, style), (c, interpret(direction, c)[1])])
        for title, items, empty in (("Positive developments", pos, "No KPI improved by 10% or more."), ("Areas requiring attention", att, "No KPI worsened by 10% or more."),
                                    ("Recommended next steps (open Optimisation Plan items)", nxt, "None recorded in the Optimisation Plan for this client.")):
            rows += [[], [(title, BOLD)]] + [[(x, WRAP)] for x in (items or [empty])]
        limits = ["Figures are as reported by Google Ads for the period above; recent days can still gain late conversions.",
                  "Attribution model and conversion windows follow each conversion action's settings in Google Ads."]
        if not ok:
            limits.append("Conversion value equals the conversion count (value of 1 per conversion), so value and ROAS are left out.")
        if not prev:
            limits.append("No comparison period was chosen.")
        rows += [[], [("Data limitations", BOLD)]] + [[(x, WRAP)] for x in limits]
        sheets.append({"name": "Executive Summary", "rows": rows, "widths": [34, 70, 16, 12]})

    if "kpis" in sections:
        rows = [[(h, HEADER) for h in ("Metric", "Current period", "Previous period", "Absolute change", "% change", "Interpretation")]]
        for key, label, style, direction in KPIS:
            if key in ("value", "roas") and not ok:
                rows.append([(label, NORMAL), (None, style), (None, style), (None, style), (None, PCT), ("Not meaningful: value of 1 per conversion", WRAP)])
                continue
            c = pct(key)
            text, cstyle = interpret(direction, c)
            absolute = t[key] - p[key] if p and t[key] is not None and p[key] is not None else None
            rows.append([(label, NORMAL), (t[key], style), (p[key] if p else None, style), (absolute, style), (c, cstyle), (text, WRAP)])
        sheets.append({"name": "KPI Comparison", "rows": rows, "widths": [22, 16, 16, 16, 12, 36], "header_row": 1})

    if "campaigns" in sections:
        pmap = {r["Campaign"]: r for r in (prv or [])}
        rows = [[(h, HEADER) for h in ("Campaign", "Status", "Spend", "Previous spend", "Impressions", "Clicks", "CTR", "Conversions",
                                        "Previous conversions", "CPA", "Previous CPA", "CPA change", "Conversion value", "Phone calls")]]
        for r in sorted(cur, key=lambda r: -(_num(r["Cost"]) or 0)):
            if spend_only and not _num(r["Cost"]):
                continue
            q = pmap.get(r["Campaign"])
            cost, conv, clicks, impr = _num(r["Cost"]), _num(r["Conversions"]), _num(r["Clicks"]), _num(r["Impr."])
            cpa, pcpa = _div(cost, conv), _div(_num(q["Cost"]), _num(q["Conversions"])) if q else None
            ch = (cpa - pcpa) / pcpa if cpa is not None and pcpa else None
            rows.append([(r["Campaign"], WRAP), (r["Campaign status"], NORMAL), (cost, MONEY), (_num(q["Cost"]) if q else None, MONEY), (impr, INT),
                         (clicks, INT), (_div(clicks, impr), PCT), (conv, DEC), (_num(q["Conversions"]) if q else None, DEC), (cpa, MONEY), (pcpa, MONEY),
                         (ch, interpret(-1, ch)[1]), (_num(r["Conv. value"]) if ok else None, MONEY), (_num(r["Phone calls"]), INT)])
        sheets.append({"name": "Campaign Performance", "rows": rows, "widths": [40, 11, 13, 14, 12, 10, 9, 12, 14, 11, 12, 11, 15, 11], "header_row": 1})

    if "actions" in sections:
        header, actions = await ga._conversion_action_rows(token, cid, d)
        rows = [[(h, HEADER) for h in header]] + [[(v, DEC if i == len(r) - 1 else WRAP if i == 0 else NORMAL) for i, v in enumerate(r)] for r in actions]
        sheets.append({"name": "Conversion Actions", "rows": rows, "widths": [40, 18, 22, 8, 22, 12, 14], "header_row": 1})

    if "daily" in sections:
        header, daily = await ga._compare_daily_rows(token, cid, d)
        by = {}
        for r in _rows(header, daily):
            x = by.setdefault(r["Day"], [0.0, 0, 0, 0.0, 0.0])
            x[0] += _num(r["Cost"]) or 0; x[1] += int(_num(r["Impr."]) or 0); x[2] += int(_num(r["Clicks"]) or 0)
            x[3] += _num(r["Conversions"]) or 0; x[4] += _num(r["Conv. value"]) or 0
        rows = [[(h, HEADER) for h in ("Day", "Spend", "Impressions", "Clicks", "Conversions", "CPA", "Conversion value")]]
        for day in sorted(by):
            x = by[day]
            rows.append([(day, NORMAL), (x[0], MONEY), (x[1], INT), (x[2], INT), (x[3], DEC), (_div(x[0], x[3]), MONEY), (x[4] if ok else None, MONEY)])
        sheets.append({"name": "Daily Performance", "rows": rows, "widths": [12, 13, 13, 10, 12, 11, 16], "header_row": 1})

    if "optimization" in sections:
        labels = {"new": "Suggested", "accepted": "Accepted", "in_progress": "In progress", "awaiting_validation": "Awaiting validation",
                  "on_hold": "On hold", "resolved": "Completed", "dismissed": "Rejected", "reviewed": "Reviewed"}
        findings = workspace_store.list_for(cid)
        rows = [[(h, HEADER) for h in ("Type", "Item", "Status", "Changed on", "What was done / note", "Evidence", "Last updated")]]
        for f in sorted(findings, key=lambda f: (f["module"] != "plan", f["status"] not in workspace_store.OPEN)):
            if f["module"] != "plan" and f["status"] not in workspace_store.OPEN:
                continue
            rows.append([("Optimisation step" if f["module"] == "plan" else "Open finding", NORMAL), (f["title"], WRAP), (labels.get(f["status"], f["status"]), NORMAL),
                         (f.get("implemented_on") or None, NORMAL), (f["note"] or None, WRAP), (f["evidence"] or None, WRAP), (f["updated_at"][:10], NORMAL)])
        if len(rows) == 1:
            rows.append([("None", NORMAL), ("No optimisation steps or open findings are recorded for this client yet.", WRAP)])
        sheets.append({"name": "Optimization Summary", "rows": rows, "widths": [18, 46, 16, 12, 40, 50, 12], "header_row": 1})

    slug = "".join(ch if ch.isascii() and ch.isalnum() else "-" for ch in (name or cid).lower()).strip("-")[:40] or cid  # ASCII: HTTP header
    return workbook(sheets, currency, f"{name} report {period}"), f"{slug}_google-ads-report_{start.isoformat()}_to_{end.isoformat()}.xlsx"

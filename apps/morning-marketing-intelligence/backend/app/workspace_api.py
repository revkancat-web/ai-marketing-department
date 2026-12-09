"""Workspace routes (Marketing OS V2): findings ledger and statuses. Local data only; nothing here calls Google.

Every route requires the same-origin header, like the Google Ads routes. Reads are always for one client,
except /queue, which returns counts per client for priority ranking.
"""
from __future__ import annotations

from typing import Annotated, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from pydantic import BaseModel, Field, StringConstraints

from . import workspace_store as store
from .security import require_same_origin_write

CUSTOMER_ID = r"^\d{10}$"
KEY = r"^[a-z0-9][a-z0-9_.:-]{0,79}$"


class FindingIn(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    module: str = Field(pattern=KEY)
    rule: str = Field(min_length=1, max_length=200)
    entity: str = Field(default="", max_length=200)
    severity: Literal[store.SEVERITIES]  # type: ignore[valid-type]
    title: str = Field(min_length=1, max_length=300)
    evidence: str = Field(default="", max_length=2000)
    period: str = Field(default="", max_length=60)


class FindingsIn(BaseModel):
    findings: list[FindingIn] = Field(max_length=1000)
    # Optional: resolve this module's New/Reviewed findings for these clients that were not sent now (see store.record).
    sync_module: str | None = Field(default=None, pattern=KEY)
    sync_clients: list[Annotated[str, StringConstraints(pattern=CUSTOMER_ID)]] = Field(default=[], max_length=500)


class StatusIn(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    status: Literal[store.STATUSES]  # type: ignore[valid-type]
    note: str = Field(default="", max_length=500)
    implemented_on: str | None = Field(default=None, pattern=r"^(\d{4}-\d{2}-\d{2})?$")  # "" clears it


class ItemIn(BaseModel):
    finding_id: str = Field(pattern=r"^[0-9a-f]{32}$")
    text: str = Field(min_length=1, max_length=300)
    custom: bool = False


class ItemsIn(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    items: list[ItemIn] = Field(max_length=1000)


Term = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=80)]
Terms = Annotated[list[Term], Field(max_length=300)]
INTENTS = ("purchase", "service", "research", "informational", "navigational", "job", "educational", "freebie", "diy",
           "irrelevant", "competitor", "unclear")


class Profile(BaseModel):
    """What the business sells and never wants: drives the search-intent rules. Lists are lower-cased words or phrases."""
    services: Terms = []
    excluded_services: Terms = []
    service_areas: Terms = []
    excluded_locations: Terms = []
    brand_terms: Terms = []
    competitor_terms: Terms = []
    never_exclude: Terms = []
    irrelevant_terms: Terms = []
    target_competitors: bool = False
    monthly_budget: float | None = Field(default=None, ge=0, le=1e9)  # Budget Intelligence pacing plan (account currency)
    target_cpa: float | None = Field(default=None, ge=0, le=1e7)
    policy: dict[Literal[INTENTS], Literal["keep", "review", "negative"]] = {}  # type: ignore[valid-type]
    # Brand profile (Asset Builder): typed in by the manager, checked against every draft and live ad.
    brand_name: str = Field(default="", max_length=80)
    usps: Terms = []                 # selling points worth using in ads
    required_phrases: Terms = []     # must appear somewhere in the ad (e.g. licence number, legal line)
    banned_phrases: Terms = []       # client restrictions: never in an ad
    tone: str = Field(default="", max_length=500)
    brand_approved_on: str = Field(default="", pattern=r"^(\d{4}-\d{2}-\d{2})?$")  # cleared when the brand fields change


DATE = r"^(\d{4}-\d{2}-\d{2})?$"
Text = Annotated[str, StringConstraints(strip_whitespace=True, max_length=2000)]


class Experiment(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    campaign: str = Field(default="", max_length=300)  # "" = whole account
    hypothesis: Text = ""
    problem: Text = ""
    intervention: Text = ""
    primary_metric: Literal["cpa", "conv", "cvr", "ctr", "cpc", "cost", "clicks"] = "cpa"
    secondary_metrics: list[Literal["cpa", "conv", "cvr", "ctr", "cpc", "cost", "clicks"]] = Field(default=[], max_length=7)
    baseline_from: str = Field(default="", pattern=DATE)
    baseline_to: str = Field(default="", pattern=DATE)
    implemented_on: str = Field(default="", pattern=DATE)
    eval_from: str = Field(default="", pattern=DATE)
    eval_to: str = Field(default="", pattern=DATE)
    results: Text = ""      # the evaluation shown on screen, kept as text with its date
    conclusion: Text = ""


class ExperimentIn(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    id: int | None = None
    status: Literal["planned", "running", "awaiting_data", "completed", "inconclusive"] = "planned"
    experiment: Experiment


KB_CATEGORIES = ("instruction", "objective", "audit", "decision", "experiment", "tracking", "finding", "landing_page",
                 "messaging", "restriction", "lesson", "note")


class Knowledge(BaseModel):
    category: Literal[KB_CATEGORIES] = "note"  # type: ignore[valid-type]
    title: str = Field(min_length=1, max_length=200)
    body: str = Field(default="", max_length=5000)
    tags: str = Field(default="", max_length=300)
    source: str = Field(default="", max_length=500)  # a link or where it came from; shown as text, never fetched
    entry_date: str = Field(default="", pattern=DATE)
    archived: bool = False


class KnowledgeIn(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    id: int | None = None
    entry: Knowledge


Line = Annotated[str, StringConstraints(max_length=200)]  # Google limits are checked on screen; this only bounds size


class Pin(BaseModel):
    t: Line = ""
    pin: Literal["", "H1", "H2", "H3", "D1", "D2"] = ""


class Sitelink(BaseModel):
    t: Line = ""
    d1: Line = ""
    d2: Line = ""
    url: str = Field(default="", max_length=2000)


class AssetDraft(BaseModel):
    """Same shape as the Asset Builder editor, plus a name."""
    name: str = Field(min_length=1, max_length=120)
    campaign: str = Field(default="", max_length=300)
    adGroup: str = Field(default="", max_length=300)
    url: str = Field(default="", max_length=2000)
    path1: Line = ""
    path2: Line = ""
    h: list[Pin] = Field(min_length=15, max_length=15)
    d: list[Pin] = Field(min_length=4, max_length=4)
    sl: list[Sitelink] = Field(min_length=4, max_length=4)
    co: list[Line] = Field(min_length=6, max_length=6)
    snHeader: str = Field(default="Types", max_length=40)
    snValues: str = Field(default="", max_length=400)


class AssetDraftIn(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    id: int | None = None
    status: Literal["draft", "edited", "approved", "exported"] = "draft"
    draft: AssetDraft


class ProfileIn(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    profile: Profile


class ItemUpdate(BaseModel):
    customer_id: str = Field(pattern=CUSTOMER_ID)
    done: bool | None = None
    note: str | None = Field(default=None, max_length=500)


def _guarded(request: Request, call):
    require_same_origin_write(request)
    try:
        return call()
    except store.WorkspaceError as exc:
        raise HTTPException(503, str(exc))


def list_findings(request: Request, customer_id: str = Query(pattern=CUSTOMER_ID)):
    return {"findings": _guarded(request, lambda: store.list_for(customer_id))}


def record_findings(request: Request, body: FindingsIn):
    # Returns only the findings just sent, with their stored status: nothing about any other client.
    return {"findings": _guarded(request, lambda: store.record([f.model_dump() for f in body.findings], body.sync_module, body.sync_clients))}


def set_status(request: Request, finding_id: str, body: StatusIn):
    if not finding_id.isalnum() or len(finding_id) != 32:
        raise HTTPException(404, "Finding not found.")
    updated = _guarded(request, lambda: store.set_status(body.customer_id, finding_id, body.status, body.note, body.implemented_on))
    if updated is None:
        raise HTTPException(404, "Finding not found.")
    return {"finding": updated}


def queue(request: Request, exclude: str = Query(default="", pattern=r"^([a-z0-9_.:-]+(,[a-z0-9_.:-]+)*)?$", max_length=200)):
    return {"clients": _guarded(request, lambda: store.queue(tuple(m for m in exclude.split(",") if m)))}


def list_checklist(request: Request, customer_id: str = Query(pattern=CUSTOMER_ID)):
    return {"items": _guarded(request, lambda: store.checklist(customer_id))}


def add_checklist(request: Request, body: ItemsIn):
    # Items for findings of another client are silently skipped by the store (the SELECT finds no row).
    return {"items": _guarded(request, lambda: store.add_items(body.customer_id, [i.model_dump() for i in body.items]))}


def update_checklist_item(request: Request, item_id: int, body: ItemUpdate):
    updated = _guarded(request, lambda: store.update_item(body.customer_id, item_id, body.done, body.note))
    if updated is None:
        raise HTTPException(404, "Checklist item not found.")
    return {"item": updated}


def get_profile(request: Request, customer_id: str = Query(pattern=CUSTOMER_ID)):
    return _guarded(request, lambda: store.get_profile(customer_id)) or {"profile": None, "updated_at": None}


def save_profile(request: Request, body: ProfileIn):
    return _guarded(request, lambda: store.save_profile(body.customer_id, body.profile.model_dump()))


def list_experiments(request: Request, customer_id: str = Query(pattern=CUSTOMER_ID)):
    return {"experiments": _guarded(request, lambda: store.experiments(customer_id))}


def save_experiment(request: Request, body: ExperimentIn):
    saved = _guarded(request, lambda: store.save_experiment(body.customer_id, body.id, body.status, body.experiment.model_dump()))
    if saved is None:
        raise HTTPException(404, "Experiment not found.")
    return {"experiment": saved}


def list_knowledge(request: Request, customer_id: str = Query(pattern=CUSTOMER_ID), q: str = Query(default="", max_length=100),
                   category: str = Query(default="", max_length=20), archived: bool = False):
    return {"entries": _guarded(request, lambda: store.knowledge(customer_id, q.strip(), category, archived))}


def save_knowledge(request: Request, body: KnowledgeIn):
    saved = _guarded(request, lambda: store.save_knowledge(body.customer_id, body.id, body.entry.model_dump()))
    if saved is None:
        raise HTTPException(404, "Entry not found.")
    return {"entry": saved}


def list_asset_drafts(request: Request, customer_id: str = Query(pattern=CUSTOMER_ID)):
    return {"drafts": _guarded(request, lambda: store.asset_drafts(customer_id))}


def save_asset_draft(request: Request, body: AssetDraftIn):
    saved = _guarded(request, lambda: store.save_asset_draft(body.customer_id, body.id, body.status, body.draft.model_dump()))
    if saved is None:
        raise HTTPException(404, "Draft not found.")
    return {"draft": saved}


def register(app: FastAPI) -> None:
    """Adds the routes directly to the app (not an included router), so the route-surface tests see every one."""
    app.add_api_route("/api/workspace/findings", list_findings, methods=["GET"])
    app.add_api_route("/api/workspace/findings", record_findings, methods=["POST"])
    app.add_api_route("/api/workspace/findings/{finding_id}/status", set_status, methods=["POST"])
    app.add_api_route("/api/workspace/queue", queue, methods=["GET"])
    app.add_api_route("/api/workspace/checklist", list_checklist, methods=["GET"])
    app.add_api_route("/api/workspace/checklist", add_checklist, methods=["POST"])
    app.add_api_route("/api/workspace/checklist/{item_id}", update_checklist_item, methods=["POST"])
    app.add_api_route("/api/workspace/profile", get_profile, methods=["GET"])
    app.add_api_route("/api/workspace/profile", save_profile, methods=["POST"])
    app.add_api_route("/api/workspace/experiments", list_experiments, methods=["GET"])
    app.add_api_route("/api/workspace/experiments", save_experiment, methods=["POST"])
    app.add_api_route("/api/workspace/knowledge", list_knowledge, methods=["GET"])
    app.add_api_route("/api/workspace/knowledge", save_knowledge, methods=["POST"])
    app.add_api_route("/api/workspace/asset-drafts", list_asset_drafts, methods=["GET"])
    app.add_api_route("/api/workspace/asset-drafts", save_asset_draft, methods=["POST"])

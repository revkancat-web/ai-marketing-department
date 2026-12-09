"""V2 workspace: findings ledger, statuses, client isolation, guards, migrations. No network."""
from __future__ import annotations

import sqlite3
import unittest

from backend.app import workspace_store
from backend.app.config import settings
from tests.test_api import BASE, ApiTestBase

SAME_ORIGIN = {"X-MMI-Request": "1", "Origin": BASE, "Sec-Fetch-Site": "same-origin"}
A, B = "1111111111", "2222222222"


def finding(customer_id=A, rule="cpa_up", entity="", severity="high", title="CPA up 40%", period="2026-11-01..2026-11-07"):
    return {"customer_id": customer_id, "module": "morning", "rule": rule, "entity": entity, "severity": severity,
            "title": title, "evidence": "CPA $10 -> $14", "period": period}


class Requests(ApiTestBase):
    """Request helpers only (no tests), shared by the test classes below."""

    def post(self, items, headers=SAME_ORIGIN):
        return self.client.post("/api/workspace/findings", json={"findings": items}, headers=headers)

    def status(self, fid, customer_id, status, note=""):
        return self.client.post(f"/api/workspace/findings/{fid}/status",
                                json={"customer_id": customer_id, "status": status, "note": note}, headers=SAME_ORIGIN)

    def list(self, customer_id):
        return self.client.get("/api/workspace/findings", params={"customer_id": customer_id}, headers=SAME_ORIGIN)


class WorkspaceTests(Requests):
    def test_record_is_idempotent_and_keeps_status(self):
        first = self.post([finding()]).json()["findings"][0]
        self.assertEqual(first["status"], "new")
        self.assertEqual(self.status(first["id"], A, "in_progress", "checking search terms").status_code, 200)
        again = self.post([finding(title="CPA up 55%", period="2026-11-08..2026-11-14")]).json()["findings"][0]
        self.assertEqual(again["id"], first["id"], "same client + module + rule + entity is one finding")
        self.assertEqual((again["status"], again["title"], again["note"]), ("in_progress", "CPA up 55%", "checking search terms"))
        self.assertEqual(len(self.list(A).json()["findings"]), 1)

    def test_resolved_reopens_but_dismissed_stays(self):
        r = self.post([finding(rule="a"), finding(rule="b")]).json()["findings"]
        self.status(r[0]["id"], A, "resolved")
        self.status(r[1]["id"], A, "dismissed")
        again = {f["rule"]: f["status"] for f in self.post([finding(rule="a"), finding(rule="b")]).json()["findings"]}
        self.assertEqual(again, {"a": "new", "b": "dismissed"})

    def test_clients_are_isolated(self):
        fa = self.post([finding(A, title="Client A secret")]).json()["findings"][0]
        self.post([finding(B, title="Client B secret")])
        self.assertNotIn("Client B secret", self.list(A).text)
        self.assertNotIn("Client A secret", self.list(B).text)
        self.assertNotEqual(fa["id"], self.post([finding(B)]).json()["findings"][0]["id"])
        # Client B cannot change client A's finding, even with its id.
        self.assertEqual(self.status(fa["id"], B, "dismissed").status_code, 404)
        self.assertEqual(self.list(A).json()["findings"][0]["status"], "new")

    def test_queue_is_counts_only_and_ranked(self):
        self.post([finding(A, rule="x", severity="medium"), finding(B, rule="y", severity="critical", title="B title")])
        clients = self.client.get("/api/workspace/queue", headers=SAME_ORIGIN).json()["clients"]
        self.assertEqual([c["customer_id"] for c in clients], [B, A], "critical first")
        self.assertEqual(clients[0]["by_severity"]["critical"], 1)
        self.assertNotIn("B title", str(clients))

    def test_sync_resolves_what_is_no_longer_detected(self):
        def brief(items, clients):
            return self.client.post("/api/workspace/findings", json={"findings": items, "sync_module": "briefing", "sync_clients": clients}, headers=SAME_ORIGIN)
        b = lambda c, rule: finding(c, rule=rule) | {"module": "briefing"}
        first = {f["rule"]: f for f in brief([b(A, "cpa_up"), b(A, "calls_down"), b(A, "conv_down"), b(B, "cpa_up")], [A, B]).json()["findings"]}
        self.status(first["calls_down"]["id"], A, "in_progress")
        self.post([finding(A, rule="spend_up")])  # another module: never touched by the briefing's sync
        brief([b(A, "cpa_up")], [A])            # B was not checked (e.g. an error), so its finding stays as it is
        status = {(f["module"], f["rule"]): f["status"] for f in self.list(A).json()["findings"]}
        self.assertEqual(status, {("briefing", "cpa_up"): "new", ("briefing", "calls_down"): "in_progress", ("briefing", "conv_down"): "resolved",
                                  ("morning", "spend_up"): "new"})
        self.assertEqual(self.list(B).json()["findings"][0]["status"], "new")
        brief([b(A, "conv_down")], [A])
        self.assertEqual({f["rule"]: f["status"] for f in self.list(A).json()["findings"]}["conv_down"], "new", "seen again: reopened")
        q = lambda ex: {c["customer_id"]: c["open"] for c in self.client.get("/api/workspace/queue", params={"exclude": ex}, headers=SAME_ORIGIN).json()["clients"]}
        # open for A now: briefing calls_down (in progress) + conv_down (reopened; cpa_up was just resolved) + morning spend_up
        self.assertEqual((q("")[A], q("morning")[A]), (3, 2), "exclude leaves a module out of the counts")
        self.assertEqual(self.client.get("/api/workspace/queue", params={"exclude": "bad module!"}, headers=SAME_ORIGIN).status_code, 422)
        self.assertEqual(brief([], ["123"]).status_code, 422)

    def test_closed_findings_leave_the_queue(self):
        fid = self.post([finding()]).json()["findings"][0]["id"]
        self.status(fid, A, "resolved")
        self.assertEqual(self.client.get("/api/workspace/queue", headers=SAME_ORIGIN).json()["clients"], [])

    def test_validation(self):
        bad = [finding(customer_id="123"), finding(severity="urgent"), dict(finding(), module="Bad Module!"),
               dict(finding(), title="")]
        for item in bad:
            self.assertEqual(self.post([item]).status_code, 422, item)
        fid = self.post([finding()]).json()["findings"][0]["id"]
        self.assertEqual(self.status(fid, A, "done").status_code, 422)
        self.assertEqual(self.status("not-a-real-id", A, "resolved").status_code, 404)
        self.assertEqual(self.list("abc").status_code, 422)

    def test_cross_site_and_headerless_requests_are_refused(self):
        self.assertEqual(self.post([finding()], headers={}).status_code, 403)
        self.assertEqual(self.post([finding()], headers={"X-MMI-Request": "1", "Sec-Fetch-Site": "cross-site"}).status_code, 403)
        self.assertEqual(self.client.get("/api/workspace/queue").status_code, 403)
        self.assertEqual(self.client.get("/api/workspace/findings", params={"customer_id": A}).status_code, 403)

    def test_workspace_never_calls_google(self):
        fid = self.post([finding()]).json()["findings"][0]["id"]
        self.status(fid, A, "reviewed")
        self.list(A)
        self.client.get("/api/workspace/queue", headers=SAME_ORIGIN)
        self.assertEqual(self.google.requests, [])

    def test_status_history_is_kept(self):
        fid = self.post([finding()]).json()["findings"][0]["id"]
        self.status(fid, A, "reviewed", "looked")
        self.status(fid, A, "resolved", "fixed tag")
        with sqlite3.connect(workspace_store.path()) as db:
            events = [r[0] for r in db.execute("SELECT status FROM finding_events WHERE finding_id=? ORDER BY id", (fid,))]
        self.assertEqual(events, ["new", "reviewed", "resolved"])

    def test_separate_file_and_connection_store_untouched(self):
        self.post([finding()])
        self.assertTrue(workspace_store.path().exists())
        self.assertNotEqual(workspace_store.path(), settings.token_db_path)
        self.assertFalse(settings.token_db_path.exists(), "workspace routes must not create or touch the token store")


class MigrationTests(ApiTestBase):
    def test_migrations_are_idempotent_and_backed_up(self):
        latest = len(workspace_store.MIGRATIONS)
        with sqlite3.connect(self.tmp_dir / "copy.sqlite3") as db:
            self.assertEqual(workspace_store.migrate(db), latest)
            self.assertEqual(workspace_store.migrate(db), latest, "rerun changes nothing")
            db.execute("INSERT INTO findings (id, customer_id, module, rule, severity, title, first_seen, last_seen, updated_at)"
                       " VALUES ('x','1111111111','m','r','high','t','n','n','n')")
            db.commit()
            extra = (latest + 1, ("ALTER TABLE findings ADD COLUMN extra TEXT NOT NULL DEFAULT ''",))
            workspace_store.MIGRATIONS.append(extra)
            try:
                self.assertEqual(workspace_store.migrate(db), latest + 1)
            finally:
                workspace_store.MIGRATIONS.remove(extra)
            self.assertEqual(db.execute("SELECT COUNT(*) FROM findings").fetchone()[0], 1, "existing rows kept")
        backups = list((self.tmp_dir / "backups").glob(f"workspace-v{latest}-*.sqlite3"))
        self.assertEqual(len(backups), 1, "a copy is made before changing an existing database")

    def test_failed_migration_rolls_back(self):
        latest = len(workspace_store.MIGRATIONS)
        with sqlite3.connect(self.tmp_dir / "copy.sqlite3") as db:
            workspace_store.migrate(db)
            broken = (latest + 1, ("ALTER TABLE findings ADD COLUMN ok TEXT", "THIS IS NOT SQL"))
            workspace_store.MIGRATIONS.append(broken)
            try:
                with self.assertRaises(sqlite3.Error):
                    workspace_store.migrate(db)
            finally:
                workspace_store.MIGRATIONS.remove(broken)
            columns = [r[1] for r in db.execute("PRAGMA table_info(findings)")]
            self.assertNotIn("ok", columns, "half a migration is never left behind")
            self.assertEqual(db.execute("SELECT MAX(version) FROM schema_version").fetchone()[0], latest)

    def test_v1_database_upgrades_to_v2_keeping_rows_and_statuses(self):
        path = self.tmp_dir / "old.sqlite3"
        with sqlite3.connect(path) as db:  # a database as Phase 1 left it: version 1 only
            db.execute("CREATE TABLE schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
            for sql in workspace_store.MIGRATIONS[0][1]:
                db.execute(sql)
            db.execute("INSERT INTO schema_version VALUES (1, 'n')")
            db.execute("INSERT INTO findings (id, customer_id, module, rule, severity, title, status, first_seen, last_seen, updated_at)"
                       " VALUES ('x','1111111111','morning','cpa_up','high','t','dismissed','n','n','n')")
            db.commit()
            self.assertEqual(workspace_store.migrate(db), len(workspace_store.MIGRATIONS))
            self.assertEqual(db.execute("SELECT status, implemented_on FROM findings").fetchone(), ("dismissed", ""))
            self.assertEqual(db.execute("SELECT COUNT(*) FROM checklist_items").fetchone()[0], 0)
        self.assertEqual(len(list((self.tmp_dir / "backups").glob("workspace-v1-*.sqlite3"))), 1, "v1 copied before upgrading")


class ChecklistTests(Requests):
    def items(self, customer_id):
        return self.client.get("/api/workspace/checklist", params={"customer_id": customer_id}, headers=SAME_ORIGIN)

    def add(self, customer_id, items):
        return self.client.post("/api/workspace/checklist", json={"customer_id": customer_id, "items": items}, headers=SAME_ORIGIN)

    def update(self, item_id, customer_id, **kw):
        return self.client.post(f"/api/workspace/checklist/{item_id}", json={"customer_id": customer_id, **kw}, headers=SAME_ORIGIN)

    def plan_step(self):
        return self.post([finding(rule="plan:negatives", title="Review 4 costly terms")]).json()["findings"][0]["id"]

    def test_generated_items_are_added_once_and_ticks_survive(self):
        fid = self.plan_step()
        first = self.add(A, [{"finding_id": fid, "text": "Review the terms"}, {"finding_id": fid, "text": "Add negatives"}]).json()["items"]
        self.assertEqual([i["text"] for i in first], ["Review the terms", "Add negatives"])
        self.assertEqual(self.update(first[0]["id"], A, done=True, note="3 of 4 irrelevant").status_code, 200)
        again = self.add(A, [{"finding_id": fid, "text": "Review the terms"}, {"finding_id": fid, "text": "Add negatives"}]).json()["items"]
        self.assertEqual(len(again), 2, "re-sending the generated list adds nothing")
        self.assertEqual((again[0]["done"], again[0]["note"]), (True, "3 of 4 irrelevant"))
        self.assertEqual(self.update(first[0]["id"], A, done=False).json()["item"]["done"], False, "unticking works")

    def test_custom_items(self):
        fid = self.plan_step()
        items = self.add(A, [{"finding_id": fid, "text": "Ask client about promo", "custom": True}]).json()["items"]
        self.assertEqual((items[0]["custom"], items[0]["done"]), (True, False))

    def test_checklists_are_isolated_per_client(self):
        fid = self.plan_step()
        self.add(A, [{"finding_id": fid, "text": "A's private step"}])
        self.assertNotIn("A's private step", self.items(B).text)
        self.assertEqual(self.add(B, [{"finding_id": fid, "text": "B writes into A"}]).json()["items"], [], "cannot attach to another client's finding")
        item_id = self.items(A).json()["items"][0]["id"]
        self.assertEqual(self.update(item_id, B, done=True).status_code, 404, "cannot tick another client's item")
        self.assertFalse(self.items(A).json()["items"][0]["done"])

    def test_plan_statuses_and_implementation_date(self):
        fid = self.plan_step()
        for status in ("accepted", "in_progress", "awaiting_validation", "on_hold", "resolved", "dismissed", "new"):
            self.assertEqual(self.status(fid, A, status).status_code, 200, status)
        r = self.client.post(f"/api/workspace/findings/{fid}/status", headers=SAME_ORIGIN,
                             json={"customer_id": A, "status": "awaiting_validation", "note": "added 12 negatives", "implemented_on": "2026-11-18"})
        self.assertEqual((r.json()["finding"]["implemented_on"], r.json()["finding"]["note"]), ("2026-11-18", "added 12 negatives"))
        bad = self.client.post(f"/api/workspace/findings/{fid}/status", headers=SAME_ORIGIN,
                               json={"customer_id": A, "status": "accepted", "implemented_on": "18/11/2026"})
        self.assertEqual(bad.status_code, 422)
        self.assertEqual(self.status(fid, A, "accepted").json()["finding"]["implemented_on"], "2026-11-18", "a status change keeps the date")
        queue = self.client.get("/api/workspace/queue", headers=SAME_ORIGIN).json()["clients"]
        self.assertEqual(queue[0]["open"], 1, "accepted counts as open work")

    def test_checklist_validation_and_guards(self):
        fid = self.plan_step()
        self.assertEqual(self.add(A, [{"finding_id": "nothex", "text": "x"}]).status_code, 422)
        self.assertEqual(self.add(A, [{"finding_id": fid, "text": ""}]).status_code, 422)
        self.assertEqual(self.client.post("/api/workspace/checklist", json={"customer_id": A, "items": []}).status_code, 403)
        self.assertEqual(self.update(999, A, done=True).status_code, 404)
        self.assertEqual(self.google.requests, [])


if __name__ == "__main__":
    unittest.main()


class ProfileTests(Requests):
    def save(self, customer_id, profile, headers=SAME_ORIGIN):
        return self.client.post("/api/workspace/profile", json={"customer_id": customer_id, "profile": profile}, headers=headers)

    def load(self, customer_id):
        return self.client.get("/api/workspace/profile", params={"customer_id": customer_id}, headers=SAME_ORIGIN).json()

    def test_save_load_and_isolation(self):
        self.assertEqual(self.load(A)["profile"], None)
        r = self.save(A, {"services": [" Appliance Sales "], "excluded_services": ["repair"], "policy": {"job": "negative"}})
        self.assertEqual(r.status_code, 200)
        p = self.load(A)["profile"]
        self.assertEqual((p["services"], p["excluded_services"], p["policy"], p["target_competitors"]), (["Appliance Sales"], ["repair"], {"job": "negative"}, False))
        self.assertIsNone(self.load(B)["profile"], "one client's profile is never another's")
        self.save(A, {"services": ["appliances"]})
        self.assertEqual(self.load(A)["profile"]["services"], ["appliances"], "saving replaces the profile")
        self.save(A, {"services": ["appliances"], "monthly_budget": 2500, "target_cpa": 40.5})
        self.assertEqual((self.load(A)["profile"]["monthly_budget"], self.load(A)["profile"]["target_cpa"]), (2500, 40.5))
        self.assertEqual(self.save(A, {"monthly_budget": -1}).status_code, 422)

    def test_validation_and_guards(self):
        for bad in ({"services": ["x" * 81]}, {"policy": {"job": "delete"}}, {"policy": {"made_up": "keep"}}, {"services": [""]}, {"services": "repair"}):
            self.assertEqual(self.save(A, bad).status_code, 422, bad)
        self.assertEqual(self.save("123", {}).status_code, 422)
        self.assertEqual(self.save(A, {}, headers={}).status_code, 403)
        self.assertEqual(self.google.requests, [])


class ExperimentTests(Requests):
    def save(self, customer_id, experiment, eid=None, status="planned", headers=SAME_ORIGIN):
        body = {"customer_id": customer_id, "status": status, "experiment": experiment}
        if eid is not None:
            body["id"] = eid
        return self.client.post("/api/workspace/experiments", json=body, headers=headers)

    def list(self, customer_id):
        return self.client.get("/api/workspace/experiments", params={"customer_id": customer_id}, headers=SAME_ORIGIN).json()["experiments"]

    def test_create_update_and_isolation(self):
        e = self.save(A, {"title": "Negatives sweep", "hypothesis": "More negatives cut wasted spend", "primary_metric": "cpa",
                          "secondary_metrics": ["cvr", "cost"], "baseline_from": "2026-10-01", "baseline_to": "2026-10-31"}).json()["experiment"]
        self.assertEqual((e["status"], e["primary_metric"], e["secondary_metrics"]), ("planned", "cpa", ["cvr", "cost"]))
        u = self.save(A, dict(e, implemented_on="2026-11-01", conclusion="Inconclusive: too few conversions"), eid=e["id"], status="inconclusive")
        self.assertEqual((u.json()["experiment"]["status"], u.json()["experiment"]["implemented_on"]), ("inconclusive", "2026-11-01"))
        self.assertEqual(len(self.list(A)), 1, "update, not a second row")
        self.assertEqual(self.list(B), [], "another client sees nothing")
        self.assertEqual(self.save(B, {"title": "hijack"}, eid=e["id"]).status_code, 404, "cannot edit another client's experiment")
        self.assertEqual(self.list(A)[0]["title"], "Negatives sweep")

    def test_validation_and_guards(self):
        for bad in ({"title": ""}, {"title": "x", "primary_metric": "roi"}, {"title": "x", "eval_from": "1/11/2026"}, {"title": "x", "hypothesis": "y" * 2001}):
            self.assertEqual(self.save(A, bad).status_code, 422, bad)
        self.assertEqual(self.save(A, {"title": "x"}, status="won").status_code, 422)
        self.assertEqual(self.save(A, {"title": "x"}, headers={}).status_code, 403)
        self.assertEqual(self.google.requests, [])


class KnowledgeTests(Requests):
    def save(self, customer_id, entry, eid=None, headers=SAME_ORIGIN):
        body = {"customer_id": customer_id, "entry": entry}
        if eid is not None:
            body["id"] = eid
        return self.client.post("/api/workspace/knowledge", json=body, headers=headers)

    def find(self, customer_id, **params):
        return self.client.get("/api/workspace/knowledge", params={"customer_id": customer_id, **params}, headers=SAME_ORIGIN).json()["entries"]

    def test_save_search_filter_archive_and_isolation(self):
        a = self.save(A, {"category": "restriction", "title": "Never bid on competitor names", "tags": "competitors, legal", "entry_date": "2026-11-01"}).json()["entry"]
        self.save(A, {"category": "lesson", "title": "Broad match wasted spend", "body": "Phrase match 100% better here", "entry_date": "2026-11-10"})
        self.assertEqual([e["title"] for e in self.find(A)], ["Broad match wasted spend", "Never bid on competitor names"], "newest first")
        self.assertEqual([e["category"] for e in self.find(A, q="LEGAL")], ["restriction"], "search covers tags, any case")
        self.assertEqual(len(self.find(A, q="100%")), 1, "% is matched literally")
        self.assertEqual(len(self.find(A, q="_")), 0, "_ is not a wildcard")
        self.assertEqual([e["title"] for e in self.find(A, category="lesson")], ["Broad match wasted spend"])
        self.save(A, dict(a, archived=True), eid=a["id"])
        self.assertEqual(len(self.find(A)), 1, "archived entries are hidden")
        self.assertEqual(len(self.find(A, archived="true")), 2, "…but kept")
        self.assertEqual(self.find(B), [], "another client sees nothing")
        self.assertEqual(self.save(B, {"title": "hijack"}, eid=a["id"]).status_code, 404)

    def test_validation_and_guards(self):
        for bad in ({"title": ""}, {"title": "x", "category": "gossip"}, {"title": "x", "entry_date": "1 Nov"}, {"title": "x", "body": "y" * 5001}):
            self.assertEqual(self.save(A, bad).status_code, 422, bad)
        self.assertEqual(self.save(A, {"title": "x"}, headers={}).status_code, 403)
        self.assertEqual(self.google.requests, [])


def asset_draft(name="Spring sale RSA", **kw):
    return {"name": name, "campaign": "Store A Search", "adGroup": "Washers", "url": "https://example.com",
            "h": [{"t": "Washers On Sale", "pin": "H1"}] + [{"t": "", "pin": ""}] * 14, "d": [{"t": "Same-day delivery.", "pin": ""}] + [{"t": "", "pin": ""}] * 3,
            "sl": [{"t": "", "d1": "", "d2": "", "url": ""}] * 4, "co": [""] * 6} | kw


class AssetDraftTests(Requests):
    def save(self, customer_id, draft, did=None, status="draft", headers=SAME_ORIGIN):
        body = {"customer_id": customer_id, "status": status, "draft": draft}
        if did is not None:
            body["id"] = did
        return self.client.post("/api/workspace/asset-drafts", json=body, headers=headers)

    def list(self, customer_id):
        return self.client.get("/api/workspace/asset-drafts", params={"customer_id": customer_id}, headers=SAME_ORIGIN).json()["drafts"]

    def test_create_update_status_and_isolation(self):
        d = self.save(A, asset_draft()).json()["draft"]
        self.assertEqual((d["status"], d["name"], d["h"][0]), ("draft", "Spring sale RSA", {"t": "Washers On Sale", "pin": "H1"}))
        self.save(A, asset_draft(snValues="Washers, Dryers, Ranges"), did=d["id"], status="approved")
        self.assertEqual([(x["status"], x["snValues"]) for x in self.list(A)], [("approved", "Washers, Dryers, Ranges")], "update, not a second row")
        self.assertEqual(self.list(B), [], "another client sees nothing")
        self.assertEqual(self.save(B, asset_draft("hijack"), did=d["id"]).status_code, 404, "cannot edit another client's draft")

    def test_brand_profile_fields_round_trip(self):
        brand = {"brand_name": "Acme", "usps": ["Same-day delivery"], "required_phrases": ["Brand Name"], "banned_phrases": ["cheapest"],
                 "tone": "Friendly, local", "brand_approved_on": "2026-11-18", "services": ["appliances"]}
        self.assertEqual(self.client.post("/api/workspace/profile", json={"customer_id": A, "profile": brand}, headers=SAME_ORIGIN).status_code, 200)
        p = self.client.get("/api/workspace/profile", params={"customer_id": A}, headers=SAME_ORIGIN).json()["profile"]
        self.assertEqual({k: p[k] for k in brand}, brand)
        self.assertEqual(self.client.post("/api/workspace/profile", json={"customer_id": A, "profile": {"brand_approved_on": "today"}},
                                          headers=SAME_ORIGIN).status_code, 422)

    def test_validation_and_guards(self):
        for bad in (asset_draft(""), asset_draft(h=[]), asset_draft(co=[""] * 7), asset_draft(h=[{"t": "x", "pin": "H4"}] * 15), asset_draft(path1="x" * 201)):
            self.assertEqual(self.save(A, bad).status_code, 422)
        self.assertEqual(self.save(A, asset_draft(), status="live").status_code, 422)
        self.assertEqual(self.save(A, asset_draft(), headers={}).status_code, 403)
        self.assertEqual(self.google.requests, [])

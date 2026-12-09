"""Workspace store: the findings ledger and the user's decisions on them (Marketing OS V2).

A separate SQLite file (var/workspace.sqlite3), so nothing here can touch the Google connection store.
It never stores Google Ads rows: only a finding's identity, its short evidence text and its status.
Every row belongs to one client (customer_id), and every read is filtered by it in SQL; the only
cross-client read (queue) returns counts, never titles or numbers.
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
import threading
from contextlib import closing
from datetime import datetime, timezone

from .config import settings

SEVERITIES = ("critical", "high", "medium", "low", "info")
# Plan items use new = Suggested, resolved = Completed, dismissed = Rejected, plus accepted / awaiting_validation / on_hold.
STATUSES = ("new", "reviewed", "in_progress", "resolved", "dismissed", "accepted", "awaiting_validation", "on_hold")
OPEN = ("new", "reviewed", "in_progress", "accepted", "awaiting_validation", "on_hold")

# Numbered, additive migrations. Never edit an applied one; append a new version instead.
MIGRATIONS: list[tuple[int, tuple[str, ...]]] = [
    (1, (
        """CREATE TABLE findings (
               id          TEXT PRIMARY KEY,
               customer_id TEXT NOT NULL,
               module      TEXT NOT NULL,
               rule        TEXT NOT NULL,
               entity      TEXT NOT NULL DEFAULT '',
               severity    TEXT NOT NULL,
               title       TEXT NOT NULL,
               evidence    TEXT NOT NULL DEFAULT '',
               period      TEXT NOT NULL DEFAULT '',
               status      TEXT NOT NULL DEFAULT 'new',
               note        TEXT NOT NULL DEFAULT '',
               first_seen  TEXT NOT NULL,
               last_seen   TEXT NOT NULL,
               updated_at  TEXT NOT NULL)""",
        "CREATE INDEX findings_client_status ON findings (customer_id, status)",
        """CREATE TABLE finding_events (
               id          INTEGER PRIMARY KEY AUTOINCREMENT,
               finding_id  TEXT NOT NULL REFERENCES findings(id),
               customer_id TEXT NOT NULL,
               status      TEXT NOT NULL,
               note        TEXT NOT NULL DEFAULT '',
               at          TEXT NOT NULL)""",
        "CREATE INDEX finding_events_finding ON finding_events (finding_id)",
    )),
    (2, (  # optimisation checklists; the date you made the change in Google Ads
        "ALTER TABLE findings ADD COLUMN implemented_on TEXT NOT NULL DEFAULT ''",
        """CREATE TABLE checklist_items (
               id          INTEGER PRIMARY KEY AUTOINCREMENT,
               finding_id  TEXT NOT NULL REFERENCES findings(id),
               customer_id TEXT NOT NULL,
               text        TEXT NOT NULL,
               custom      INTEGER NOT NULL DEFAULT 0,
               done        INTEGER NOT NULL DEFAULT 0,
               note        TEXT NOT NULL DEFAULT '',
               created_at  TEXT NOT NULL,
               updated_at  TEXT NOT NULL,
               UNIQUE (finding_id, text))""",
        "CREATE INDEX checklist_client ON checklist_items (customer_id)",
    )),
    (3, (  # per-client business context (services, exclusions, brand/competitor terms, intent policy) as validated JSON
        """CREATE TABLE client_profiles (
               customer_id TEXT PRIMARY KEY,
               profile     TEXT NOT NULL,
               updated_at  TEXT NOT NULL)""",
    )),
    (4, (  # Experiment & Learning Lab: one row per experiment, per client
        """CREATE TABLE experiments (
               id          INTEGER PRIMARY KEY AUTOINCREMENT,
               customer_id TEXT NOT NULL,
               data        TEXT NOT NULL,
               status      TEXT NOT NULL,
               created_at  TEXT NOT NULL,
               updated_at  TEXT NOT NULL)""",
        "CREATE INDEX experiments_client ON experiments (customer_id)",
    )),
    (5, (  # Marketing Knowledge Base: per-client notes, decisions, restrictions, lessons; archived instead of deleted
        """CREATE TABLE knowledge (
               id          INTEGER PRIMARY KEY AUTOINCREMENT,
               customer_id TEXT NOT NULL,
               category    TEXT NOT NULL,
               title       TEXT NOT NULL,
               body        TEXT NOT NULL DEFAULT '',
               tags        TEXT NOT NULL DEFAULT '',
               source      TEXT NOT NULL DEFAULT '',
               entry_date  TEXT NOT NULL DEFAULT '',
               archived    INTEGER NOT NULL DEFAULT 0,
               created_at  TEXT NOT NULL,
               updated_at  TEXT NOT NULL)""",
        "CREATE INDEX knowledge_client ON knowledge (customer_id, archived)",
    )),
    (6, (  # Asset Builder drafts library: one row per saved draft (ad text + assets as JSON), per client
        """CREATE TABLE asset_drafts (
               id          INTEGER PRIMARY KEY AUTOINCREMENT,
               customer_id TEXT NOT NULL,
               data        TEXT NOT NULL,
               status      TEXT NOT NULL,
               created_at  TEXT NOT NULL,
               updated_at  TEXT NOT NULL)""",
        "CREATE INDEX asset_drafts_client ON asset_drafts (customer_id)",
    )),
]

_migrated: set[str] = set()
_lock = threading.Lock()


class WorkspaceError(RuntimeError):
    pass


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def path():
    return settings.data_dir / "workspace.sqlite3"


def _backup(db: sqlite3.Connection, version: int) -> None:
    """Copies the database before a migration changes it (SQLite backup API: consistent while open)."""
    folder = settings.data_dir / "backups"
    folder.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S")
    with closing(sqlite3.connect(folder / f"workspace-v{version}-{stamp}.sqlite3")) as copy:
        db.backup(copy)


def migrate(db: sqlite3.Connection) -> int:
    db.execute("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
    current = db.execute("SELECT COALESCE(MAX(version), 0) FROM schema_version").fetchone()[0]
    for version, statements in MIGRATIONS:
        if version <= current:
            continue
        if current:
            _backup(db, current)
        # One explicit transaction per migration: Python's sqlite3 does not open one for CREATE/ALTER by itself.
        db.execute("BEGIN")
        try:
            for sql in statements:
                db.execute(sql)
            db.execute("INSERT INTO schema_version VALUES (?, ?)", (version, _now()))
            db.commit()
        except sqlite3.Error:
            db.rollback()
            raise
        current = version
    return current


def _db() -> sqlite3.Connection:
    try:
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        db = sqlite3.connect(path())
        db.row_factory = sqlite3.Row
        db.execute("PRAGMA foreign_keys = ON")
        key = str(path())
        if key not in _migrated:
            with _lock:
                migrate(db)
                _migrated.add(key)
        return db
    except sqlite3.Error as exc:
        raise WorkspaceError("The workspace store could not be opened.") from exc


def fingerprint(customer_id: str, module: str, rule: str, entity: str) -> str:
    """Same client + module + rule + entity is the same finding, whatever its period or numbers."""
    return hashlib.sha256("\x1f".join((customer_id, module, rule, entity)).encode("utf-8")).hexdigest()[:32]


def _public(row: sqlite3.Row) -> dict:
    return {k: row[k] for k in ("id", "customer_id", "module", "rule", "entity", "severity", "title", "evidence",
                                "period", "status", "note", "implemented_on", "first_seen", "last_seen", "updated_at")}


# Statuses a check may close by itself when its finding is no longer detected; anything you set further stays as you left it.
AUTO_RESOLVE = ("new", "reviewed")


def record(items: list[dict], sync_module: str | None = None, sync_clients: list[str] | None = None) -> list[dict]:
    """Upserts findings seen now. A resolved finding that shows up again is reopened as new; a dismissed one stays dismissed.
    With sync_module: that module's New/Reviewed findings for sync_clients (the clients actually checked) that were not
    sent now are resolved ("no longer detected"), so the queue shows only what is still true."""
    now, out = _now(), []
    try:
        with closing(_db()) as db, db:
            for f in items:
                fid = fingerprint(f["customer_id"], f["module"], f["rule"], f["entity"])
                row = db.execute("SELECT status FROM findings WHERE id = ?", (fid,)).fetchone()
                if row is None:
                    db.execute("INSERT INTO findings (id, customer_id, module, rule, entity, severity, title, evidence, period,"
                               " status, first_seen, last_seen, updated_at) VALUES (?,?,?,?,?,?,?,?,?,'new',?,?,?)",
                               (fid, f["customer_id"], f["module"], f["rule"], f["entity"], f["severity"], f["title"],
                                f["evidence"], f["period"], now, now, now))
                    db.execute("INSERT INTO finding_events (finding_id, customer_id, status, note, at) VALUES (?,?,'new','detected',?)",
                               (fid, f["customer_id"], now))
                else:
                    reopen = row["status"] == "resolved"
                    db.execute("UPDATE findings SET severity=?, title=?, evidence=?, period=?, last_seen=?"
                               + (", status='new', updated_at=?" if reopen else "") + " WHERE id=?",
                               (f["severity"], f["title"], f["evidence"], f["period"], now) + ((now,) if reopen else ()) + (fid,))
                    if reopen:
                        db.execute("INSERT INTO finding_events (finding_id, customer_id, status, note, at) VALUES (?,?,'new','seen again after resolved',?)",
                                   (fid, f["customer_id"], now))
                out.append(_public(db.execute("SELECT * FROM findings WHERE id = ?", (fid,)).fetchone()))
            if sync_module and sync_clients:
                seen = {f["id"] for f in out}
                stale = db.execute(f"SELECT id, customer_id FROM findings WHERE module = ? AND customer_id IN ({','.join('?' * len(sync_clients))}) "
                                   f"AND status IN ({','.join('?' * len(AUTO_RESOLVE))})", (sync_module, *sync_clients, *AUTO_RESOLVE)).fetchall()
                for r in (r for r in stale if r["id"] not in seen):
                    db.execute("UPDATE findings SET status='resolved', updated_at=? WHERE id=?", (now, r["id"]))
                    db.execute("INSERT INTO finding_events (finding_id, customer_id, status, note, at) VALUES (?,?,'resolved','no longer detected',?)",
                               (r["id"], r["customer_id"], now))
    except sqlite3.Error as exc:
        raise WorkspaceError("Findings could not be saved.") from exc
    return out


def list_for(customer_id: str) -> list[dict]:
    try:
        with closing(_db()) as db:
            rows = db.execute("SELECT * FROM findings WHERE customer_id = ? ORDER BY last_seen DESC", (customer_id,)).fetchall()
    except sqlite3.Error as exc:
        raise WorkspaceError("Findings could not be read.") from exc
    return [_public(r) for r in rows]


def set_status(customer_id: str, finding_id: str, status: str, note: str, implemented_on: str | None = None) -> dict | None:
    """Returns the updated finding, or None if it does not exist for this client (no cross-client writes)."""
    now = _now()
    try:
        with closing(_db()) as db, db:
            cur = db.execute("UPDATE findings SET status=?, note=?, updated_at=?"
                             + (", implemented_on=?" if implemented_on is not None else "") + " WHERE id=? AND customer_id=?",
                             (status, note, now) + ((implemented_on,) if implemented_on is not None else ()) + (finding_id, customer_id))
            if not cur.rowcount:
                return None
            db.execute("INSERT INTO finding_events (finding_id, customer_id, status, note, at) VALUES (?,?,?,?,?)",
                       (finding_id, customer_id, status, note, now))
            return _public(db.execute("SELECT * FROM findings WHERE id = ?", (finding_id,)).fetchone())
    except sqlite3.Error as exc:
        raise WorkspaceError("The status could not be saved.") from exc


def queue(exclude: tuple[str, ...] = ()) -> list[dict]:
    """Per client: open findings by severity and the latest activity. Counts only, for priority ranking.
    exclude: modules left out (e.g. findings that depend on the date picker)."""
    marks = ",".join("?" * len(OPEN))
    skip = f" AND module NOT IN ({','.join('?' * len(exclude))})" if exclude else ""
    try:
        with closing(_db()) as db:
            rows = db.execute(f"SELECT customer_id, severity, COUNT(*) AS n, MAX(last_seen) AS seen FROM findings "
                              f"WHERE status IN ({marks}){skip} GROUP BY customer_id, severity", OPEN + tuple(exclude)).fetchall()
    except sqlite3.Error as exc:
        raise WorkspaceError("The queue could not be read.") from exc
    by: dict[str, dict] = {}
    for r in rows:
        c = by.setdefault(r["customer_id"], {"customer_id": r["customer_id"], "open": 0, "last_seen": "",
                                             "by_severity": dict.fromkeys(SEVERITIES, 0)})
        c["by_severity"][r["severity"]] = r["n"]
        c["open"] += r["n"]
        c["last_seen"] = max(c["last_seen"], r["seen"])
    rank = lambda c: tuple(-c["by_severity"][s] for s in SEVERITIES)
    return sorted(by.values(), key=rank)


def _item(row: sqlite3.Row) -> dict:
    return {k: row[k] for k in ("id", "finding_id", "customer_id", "text", "note", "created_at", "updated_at")} | \
        {"custom": bool(row["custom"]), "done": bool(row["done"])}


def checklist(customer_id: str) -> list[dict]:
    try:
        with closing(_db()) as db:
            rows = db.execute("SELECT * FROM checklist_items WHERE customer_id = ? ORDER BY finding_id, custom, id", (customer_id,)).fetchall()
    except sqlite3.Error as exc:
        raise WorkspaceError("The checklist could not be read.") from exc
    return [_item(r) for r in rows]


def add_items(customer_id: str, items: list[dict]) -> list[dict]:
    """Adds checklist items to this client's findings; an item already on a finding is kept as it is (ticks survive)."""
    now = _now()
    try:
        with closing(_db()) as db, db:
            for it in items:
                db.execute("INSERT OR IGNORE INTO checklist_items (finding_id, customer_id, text, custom, created_at, updated_at) "
                           "SELECT id, customer_id, ?, ?, ?, ? FROM findings WHERE id = ? AND customer_id = ?",
                           (it["text"], int(it["custom"]), now, now, it["finding_id"], customer_id))
    except sqlite3.Error as exc:
        raise WorkspaceError("The checklist could not be saved.") from exc
    return checklist(customer_id)


def update_item(customer_id: str, item_id: int, done: bool | None, note: str | None) -> dict | None:
    """Ticks/unticks an item or sets its note. None if the item is not this client's."""
    sets, args = [], []
    if done is not None:
        sets.append("done = ?"); args.append(int(done))
    if note is not None:
        sets.append("note = ?"); args.append(note)
    try:
        with closing(_db()) as db, db:
            cur = db.execute(f"UPDATE checklist_items SET {', '.join(sets + ['updated_at = ?'])} WHERE id = ? AND customer_id = ?",
                             args + [_now(), item_id, customer_id])
            row = db.execute("SELECT * FROM checklist_items WHERE id = ?", (item_id,)).fetchone() if cur.rowcount else None
    except sqlite3.Error as exc:
        raise WorkspaceError("The checklist item could not be saved.") from exc
    return _item(row) if row else None


def get_profile(customer_id: str) -> dict | None:
    try:
        with closing(_db()) as db:
            row = db.execute("SELECT profile, updated_at FROM client_profiles WHERE customer_id = ?", (customer_id,)).fetchone()
    except sqlite3.Error as exc:
        raise WorkspaceError("The business profile could not be read.") from exc
    return {"profile": json.loads(row["profile"]), "updated_at": row["updated_at"]} if row else None


def save_profile(customer_id: str, profile: dict) -> dict:
    now = _now()
    try:
        with closing(_db()) as db, db:
            db.execute("INSERT INTO client_profiles VALUES (?, ?, ?) ON CONFLICT(customer_id) DO UPDATE SET profile = excluded.profile, "
                       "updated_at = excluded.updated_at", (customer_id, json.dumps(profile), now))
    except sqlite3.Error as exc:
        raise WorkspaceError("The business profile could not be saved.") from exc
    return {"profile": profile, "updated_at": now}


def _experiment(row: sqlite3.Row) -> dict:
    return json.loads(row["data"]) | {"id": row["id"], "customer_id": row["customer_id"], "status": row["status"],
                                       "created_at": row["created_at"], "updated_at": row["updated_at"]}


def experiments(customer_id: str) -> list[dict]:
    try:
        with closing(_db()) as db:
            rows = db.execute("SELECT * FROM experiments WHERE customer_id = ? ORDER BY updated_at DESC", (customer_id,)).fetchall()
    except sqlite3.Error as exc:
        raise WorkspaceError("Experiments could not be read.") from exc
    return [_experiment(r) for r in rows]


def save_experiment(customer_id: str, experiment_id: int | None, status: str, data: dict) -> dict | None:
    """Creates (no id) or updates one experiment. None if the id is not this client's."""
    now = _now()
    try:
        with closing(_db()) as db, db:
            if experiment_id is None:
                cur = db.execute("INSERT INTO experiments (customer_id, data, status, created_at, updated_at) VALUES (?,?,?,?,?)",
                                 (customer_id, json.dumps(data), status, now, now))
                experiment_id = cur.lastrowid
            elif not db.execute("UPDATE experiments SET data = ?, status = ?, updated_at = ? WHERE id = ? AND customer_id = ?",
                                (json.dumps(data), status, now, experiment_id, customer_id)).rowcount:
                return None
            return _experiment(db.execute("SELECT * FROM experiments WHERE id = ?", (experiment_id,)).fetchone())
    except sqlite3.Error as exc:
        raise WorkspaceError("The experiment could not be saved.") from exc


KNOWLEDGE_FIELDS = ("category", "title", "body", "tags", "source", "entry_date", "archived")


def _knowledge(row: sqlite3.Row) -> dict:
    return {k: row[k] for k in ("id", "customer_id", "category", "title", "body", "tags", "source", "entry_date", "created_at", "updated_at")} | \
        {"archived": bool(row["archived"])}


def knowledge(customer_id: str, q: str = "", category: str = "", include_archived: bool = False) -> list[dict]:
    """One client's entries, newest first. q matches title, body or tags (case-insensitive substring)."""
    sql, args = "SELECT * FROM knowledge WHERE customer_id = ?", [customer_id]
    if not include_archived:
        sql += " AND archived = 0"
    if category:
        sql += " AND category = ?"; args.append(category)
    if q:
        like = "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"
        sql += " AND (title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR tags LIKE ? ESCAPE '\\')"; args += [like, like, like]
    try:
        with closing(_db()) as db:
            rows = db.execute(sql + " ORDER BY COALESCE(NULLIF(entry_date, ''), created_at) DESC, id DESC", args).fetchall()
    except sqlite3.Error as exc:
        raise WorkspaceError("The knowledge base could not be read.") from exc
    return [_knowledge(r) for r in rows]


def save_knowledge(customer_id: str, entry_id: int | None, entry: dict) -> dict | None:
    now = _now()
    values = [entry[k] if k != "archived" else int(entry[k]) for k in KNOWLEDGE_FIELDS]
    try:
        with closing(_db()) as db, db:
            if entry_id is None:
                entry_id = db.execute(f"INSERT INTO knowledge (customer_id, {', '.join(KNOWLEDGE_FIELDS)}, created_at, updated_at) "
                                      f"VALUES (?, {', '.join('?' * len(KNOWLEDGE_FIELDS))}, ?, ?)", [customer_id] + values + [now, now]).lastrowid
            elif not db.execute(f"UPDATE knowledge SET {', '.join(k + ' = ?' for k in KNOWLEDGE_FIELDS)}, updated_at = ? WHERE id = ? AND customer_id = ?",
                                values + [now, entry_id, customer_id]).rowcount:
                return None
            return _knowledge(db.execute("SELECT * FROM knowledge WHERE id = ?", (entry_id,)).fetchone())
    except sqlite3.Error as exc:
        raise WorkspaceError("The entry could not be saved.") from exc


def asset_drafts(customer_id: str) -> list[dict]:
    try:
        with closing(_db()) as db:
            rows = db.execute("SELECT * FROM asset_drafts WHERE customer_id = ? ORDER BY updated_at DESC, id DESC", (customer_id,)).fetchall()
    except sqlite3.Error as exc:
        raise WorkspaceError("Saved drafts could not be read.") from exc
    return [_experiment(r) for r in rows]  # same row shape: JSON data + id, client, status, timestamps


def save_asset_draft(customer_id: str, draft_id: int | None, status: str, data: dict) -> dict | None:
    """Creates (no id) or updates one draft. None if the id is not this client's."""
    now = _now()
    try:
        with closing(_db()) as db, db:
            if draft_id is None:
                draft_id = db.execute("INSERT INTO asset_drafts (customer_id, data, status, created_at, updated_at) VALUES (?,?,?,?,?)",
                                      (customer_id, json.dumps(data), status, now, now)).lastrowid
            elif not db.execute("UPDATE asset_drafts SET data = ?, status = ?, updated_at = ? WHERE id = ? AND customer_id = ?",
                                (json.dumps(data), status, now, draft_id, customer_id)).rowcount:
                return None
            return _experiment(db.execute("SELECT * FROM asset_drafts WHERE id = ?", (draft_id,)).fetchone())
    except sqlite3.Error as exc:
        raise WorkspaceError("The draft could not be saved.") from exc

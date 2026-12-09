"""Encrypted, server-side storage of Google connections (one row per Google account).

Only the refresh token is stored, encrypted with Fernet. Access tokens and ID tokens are
never written to disk. Nothing in this module returns a token to an API caller:
list_public() is the only function used by routes that respond to the browser.
"""
from __future__ import annotations

import json
import re
import sqlite3
import uuid
from contextlib import closing
from datetime import datetime, timezone

from .config import settings
from .security import VaultError, decrypt, encrypt

_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")


class StorageError(RuntimeError):
    pass


def _db() -> sqlite3.Connection:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(settings.token_db_path)
    db.execute(
        """CREATE TABLE IF NOT EXISTS connections (
               connection_id    TEXT PRIMARY KEY,
               google_sub       TEXT NOT NULL UNIQUE,
               email            TEXT NOT NULL,
               scopes           TEXT NOT NULL,
               token_ciphertext TEXT NOT NULL,
               created_at       TEXT NOT NULL,
               updated_at       TEXT NOT NULL)"""
    )
    return db


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def is_connection_id(value: str) -> bool:
    return bool(_UUID.match(value or ""))


def has_connection(google_sub: str) -> bool:
    with closing(_db()) as db:
        return db.execute("SELECT 1 FROM connections WHERE google_sub=?", (google_sub,)).fetchone() is not None


def save(google_sub: str, email: str, refresh_token: str | None, scopes: str) -> str:
    """Creates or updates the connection for this Google account; returns its connection_id.

    Google may omit the refresh token when the user re-consents. In that case the stored
    token is kept. A brand-new connection without a refresh token is refused.
    """
    try:
        new_cipher = encrypt(json.dumps({"refresh_token": refresh_token})) if refresh_token else None
    except VaultError as exc:
        raise StorageError(str(exc)) from exc
    now = _now()
    with closing(_db()) as db, db:
        row = db.execute(
            "SELECT connection_id, token_ciphertext FROM connections WHERE google_sub=?", (google_sub,)
        ).fetchone()
        if row:
            db.execute(
                "UPDATE connections SET email=?, scopes=?, token_ciphertext=?, updated_at=? WHERE connection_id=?",
                (email, scopes, new_cipher or row[1], now, row[0]),
            )
            return row[0]
        if not new_cipher:
            raise StorageError("Google did not return a refresh token for a new connection.")
        connection_id = str(uuid.uuid4())
        db.execute(
            "INSERT INTO connections VALUES (?,?,?,?,?,?,?)",
            (connection_id, google_sub, email, scopes, new_cipher, now, now),
        )
        return connection_id


def list_public() -> list[dict]:
    """Safe for the browser: identity and timestamps only, never token material."""
    with closing(_db()) as db:
        rows = db.execute(
            "SELECT connection_id, email, scopes, created_at, updated_at FROM connections ORDER BY created_at"
        ).fetchall()
    return [
        {
            "connection_id": r[0],
            "email": r[1],
            "ads_scope_granted": "https://www.googleapis.com/auth/adwords" in r[2].split(),
            "connected_at": r[3],
            "updated_at": r[4],
        }
        for r in rows
    ]


def get_refresh_token(connection_id: str) -> str | None:
    """Server-side use only (token refresh, revocation). Never return this from a route."""
    if not is_connection_id(connection_id):
        return None
    with closing(_db()) as db:
        row = db.execute("SELECT token_ciphertext FROM connections WHERE connection_id=?", (connection_id,)).fetchone()
    if not row:
        return None
    try:
        return json.loads(decrypt(row[0])).get("refresh_token")
    except VaultError as exc:
        raise StorageError(str(exc)) from exc


def delete(connection_id: str) -> bool:
    if not is_connection_id(connection_id):
        return False
    with closing(_db()) as db, db:
        cursor = db.execute("DELETE FROM connections WHERE connection_id=?", (connection_id,))
        return cursor.rowcount > 0

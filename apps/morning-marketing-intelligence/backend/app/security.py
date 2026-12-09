"""Token encryption, OAuth state + PKCE bookkeeping, and write-request checks."""
from __future__ import annotations

import base64
import hashlib
import hmac
import secrets
import threading
import time
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException, Request

from .config import settings


class VaultError(RuntimeError):
    """Encryption key missing or invalid, or ciphertext unreadable. Messages never contain secrets."""


def _vault() -> Fernet:
    key = settings.token_encryption_key
    if not key:
        raise VaultError("TOKEN_ENCRYPTION_KEY is not configured.")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, TypeError, UnicodeEncodeError) as exc:
        raise VaultError("TOKEN_ENCRYPTION_KEY is not a valid Fernet key.") from exc


def encrypt(value: str) -> str:
    return _vault().encrypt(value.encode("utf-8")).decode("ascii")


def decrypt(value: str) -> str:
    try:
        return _vault().decrypt(value.encode("ascii")).decode("utf-8")
    except InvalidToken as exc:
        raise VaultError("A stored token could not be decrypted with the current key.") from exc


def pkce_pair() -> tuple[str, str]:
    """RFC 7636 S256: returns (code_verifier, code_challenge)."""
    verifier = secrets.token_urlsafe(64)  # 86 characters, inside the 43-128 range
    digest = hashlib.sha256(verifier.encode("ascii")).digest()
    challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")
    return verifier, challenge


def _fingerprint(binding: str) -> bytes:
    return hashlib.sha256(binding.encode("utf-8")).digest()


class PendingAuthStore:
    """Server-side, single-use OAuth attempts.

    Each attempt holds a random `state`, the PKCE verifier and a hash of a random value
    stored in an HttpOnly cookie on the browser that started the flow. The callback must
    present the same state AND the same browser cookie, within the time limit, exactly once.
    Nothing secret is placed in the URL or in a readable cookie.
    """

    def __init__(self, ttl_seconds: int = 600, max_entries: int = 20) -> None:
        self._ttl = ttl_seconds
        self._max = max_entries
        self._items: dict[str, tuple[bytes, str, float]] = {}
        self._lock = threading.Lock()

    def begin(self, binding: str) -> tuple[str, str]:
        state = secrets.token_urlsafe(32)
        verifier, challenge = pkce_pair()
        now = time.monotonic()
        with self._lock:
            for key in [k for k, v in self._items.items() if v[2] < now]:
                del self._items[key]
            while len(self._items) >= self._max:
                oldest = min(self._items, key=lambda k: self._items[k][2])
                del self._items[oldest]
            self._items[state] = (_fingerprint(binding), verifier, now + self._ttl)
        return state, challenge

    def consume(self, state: str | None, binding: str | None) -> str | None:
        """Returns the PKCE verifier if state and browser binding match; always single-use."""
        if not state:
            return None
        with self._lock:
            item = self._items.pop(state, None)
        if item is None or not binding:
            return None
        expected, verifier, expires = item
        if time.monotonic() > expires:
            return None
        if not hmac.compare_digest(expected, _fingerprint(binding)):
            return None
        return verifier

    def __len__(self) -> int:
        with self._lock:
            return len(self._items)


pending_auth = PendingAuthStore()

WRITE_HEADER = "x-mmi-request"


def require_same_origin_write(request: Request) -> None:
    """Blocks cross-site requests to state-changing routes.

    A custom header cannot be added by a cross-site form or image request, and a cross-site
    fetch that adds it needs a CORS preflight, which this app never approves.
    """
    if request.headers.get(WRITE_HEADER) != "1":
        raise HTTPException(403, "Request rejected: missing same-origin header.")
    site = request.headers.get("sec-fetch-site")
    if site and site not in ("same-origin", "none"):
        raise HTTPException(403, "Request rejected: cross-site request.")
    origin = request.headers.get("origin")
    if origin:
        origin_netloc, host = urlsplit(origin).netloc, request.headers.get("host", "")
        if origin_netloc != host:
            raise HTTPException(403, "Request rejected: origin mismatch.")

"""Google OAuth 2.0 authorization-code flow with PKCE (user authentication workflow).

Verified against developers.google.com (pages updated 2026-11-13):
- Google Ads API scope: https://www.googleapis.com/auth/adwords (full access; this app enforces
  reporting-only in code, see google_ads.py).
- Refresh tokens require offline access. Users must sign in with a passkey to obtain one.
Error messages raised here never include response bodies, codes or tokens.
"""
from __future__ import annotations

from dataclasses import dataclass
from urllib.parse import urlencode

import httpx

from .config import settings

AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
ADWORDS_SCOPE = "https://www.googleapis.com/auth/adwords"
SCOPES = ("openid", "email", ADWORDS_SCOPE)
TIMEOUT = httpx.Timeout(20.0)

# Tests replace this with httpx.MockTransport so no real network call is ever made.
transport: httpx.AsyncBaseTransport | None = None


class OAuthError(RuntimeError):
    pass


class OAuthNetworkError(OAuthError):
    """Google could not be reached at all (as opposed to Google refusing)."""


@dataclass(frozen=True)
class Identity:
    sub: str
    email: str


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=TIMEOUT, transport=transport, follow_redirects=False)


def _json(response: httpx.Response) -> dict:
    try:
        payload = response.json()
    except ValueError as exc:
        raise OAuthError("Google returned a response that was not JSON.") from exc
    if not isinstance(payload, dict):
        raise OAuthError("Google returned an unexpected response shape.")
    return payload


def _credentials(client: tuple[str, str] | None) -> tuple[str, str]:
    """(client_id, client_secret): the one passed in, else the Google Ads client."""
    return client or (settings.google_client_id, settings.google_client_secret)


def authorize_url(state: str, code_challenge: str, scopes: tuple = SCOPES, include_granted: bool = True,
                  client: tuple[str, str] | None = None) -> str:
    params = {
        "client_id": _credentials(client)[0],
        "redirect_uri": settings.google_redirect_uri,
        "response_type": "code",
        "scope": " ".join(scopes),
        "access_type": "offline",
        "prompt": "consent",
        "include_granted_scopes": "true" if include_granted else "false",
        "state": state,
        "code_challenge": code_challenge,
        "code_challenge_method": "S256",
    }
    return AUTHORIZE_URL + "?" + urlencode(params)


async def exchange_code(code: str, code_verifier: str, client: tuple[str, str] | None = None) -> dict:
    client_id, client_secret = _credentials(client)
    data = {
        "code": code,
        "client_id": client_id,
        "client_secret": client_secret,
        "redirect_uri": settings.google_redirect_uri,
        "grant_type": "authorization_code",
        "code_verifier": code_verifier,
    }
    try:
        async with _client() as client:
            response = await client.post(TOKEN_URL, data=data)
    except httpx.HTTPError as exc:
        raise OAuthError("Could not reach Google's token endpoint.") from exc
    if response.status_code >= 400:
        raise OAuthError(f"Google's token endpoint returned HTTP {response.status_code}.")
    payload = _json(response)
    if not payload.get("access_token"):
        raise OAuthError("Google did not return an access token.")
    # Keep only what the app needs. The id_token and expiry are dropped.
    return {
        "access_token": payload["access_token"],
        "refresh_token": payload.get("refresh_token"),
        "scope": payload.get("scope", ""),
    }


async def access_token(refresh_token: str, client: tuple[str, str] | None = None) -> str:
    """Swaps the stored refresh token for a short-lived access token. Nothing is stored."""
    client_id, client_secret = _credentials(client)
    data = {
        "client_id": client_id,
        "client_secret": client_secret,
        "refresh_token": refresh_token,
        "grant_type": "refresh_token",
    }
    try:
        async with _client() as client:
            response = await client.post(TOKEN_URL, data=data)
    except httpx.HTTPError as exc:
        raise OAuthNetworkError("Could not reach Google. Check this computer's internet connection and try again.") from exc
    if response.status_code == 429 or response.status_code >= 500:
        raise OAuthNetworkError(f"Google's sign-in service is busy (HTTP {response.status_code}). Try again in a minute.")
    if response.status_code >= 400:
        raise OAuthError("Google refused the stored sign-in. Disconnect this account and connect it again.")
    token = _json(response).get("access_token")
    if not token:
        raise OAuthError("Google did not return an access token.")
    return token


async def fetch_identity(access_token: str) -> Identity:
    try:
        async with _client() as client:
            response = await client.get(USERINFO_URL, headers={"Authorization": f"Bearer {access_token}"})
    except httpx.HTTPError as exc:
        raise OAuthError("Could not reach Google's user-info endpoint.") from exc
    if response.status_code >= 400:
        raise OAuthError(f"Google's user-info endpoint returned HTTP {response.status_code}.")
    payload = _json(response)
    sub, email = payload.get("sub"), payload.get("email")
    if not sub or not email or payload.get("email_verified") is False:
        raise OAuthError("Google did not return a verified account identity.")
    return Identity(sub=str(sub), email=str(email))


async def revoke(token: str) -> bool:
    """Best effort. Returns True only if Google confirms the token is revoked."""
    try:
        async with _client() as client:
            response = await client.post(REVOKE_URL, data={"token": token})
    except httpx.HTTPError:
        return False
    return response.status_code == 200

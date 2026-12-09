# Security notes — Morning Marketing Intelligence

_Phase 1, 2026-11-14. Code written, not yet executed or tested (Python is not installed)._

## Scope and stance

- **Reporting-only.** No route, function or request changes a Google Ads account. The Google Ads
  scope (`auth/adwords`) is read-write, so this is enforced in code: `google_ads.build_url()` only
  builds URLs for `customers:listAccessibleCustomers`, `googleAds:search` and
  `googleAds:searchStream`, and raises `ReadOnlyViolation` for anything else.
- **Local only.** Run on `127.0.0.1`. The app has no user login, RBAC or audit trail of its own, so
  it must not be exposed to a network or deployed as-is.- **Test access only.** The project stays at Test access. Production accounts are refused by
  Google until the project's access level changes, which this app never requests.

## Changes from the supplied package

| Supplied package | Now | Why |
|---|---|---|
| No Host header check | `TrustedHostMiddleware` allows only `127.0.0.1` and `localhost` | Blocks DNS-rebinding pages from reading `/api/status` (connected emails) |
| OAuth state in a signed session cookie | Server-side, single-use attempts: random state + PKCE verifier + hash of an HttpOnly browser-binding cookie, 10-minute expiry | Adds PKCE (RFC 7636 S256); the state cannot be replayed or completed from another browser; no session secret needed |
| No PKCE | `code_challenge_method=S256` | Protects against a stolen authorization code |
| New row per sign-in | Upsert by Google account ID (`sub`) | One connection per Google login; re-consent keeps the existing token if Google omits a new one |
| Whole token response encrypted (access, refresh, ID token) | Only the refresh token is stored, encrypted | Less sensitive material at rest |
| Disconnect deletes locally only | Revokes at Google, then deletes; reports whether Google confirmed | A deleted-but-valid refresh token would stay usable |
| DELETE route with no request checks | Requires `X-MMI-Request: 1`, same-origin `Sec-Fetch-Site` and matching `Origin` | Cross-site pages cannot trigger a disconnect |
| No granted-scope check | If the Google Ads permission was unticked, the token is revoked and nothing is stored | Granular consent can drop scopes |
| Error responses as JSON with messages | Redirect to the dashboard with a fixed reason code | No reflected text, no token or response bodies in errors |
| Docs, ReDoc and OpenAPI enabled | Disabled | Smaller surface |
| No security headers | CSP (`script-src 'self'`), `nosniff`, `frame-ancestors 'none'`/`X-Frame-Options`, `no-referrer`, `no-store` on API and auth routes | Inline script moved to `static/app.js` so CSP can forbid inline scripts |
| Version ranges in requirements | Security floors (incl. Starlette ≥ 0.49.1) + `requirements.lock.txt` frozen after first install | FastAPI 0.115.x capped Starlette below two published DoS fixes; floors avoid guessing versions, the lock file makes installs repeatable |
| `/auth/google/start` callable from any site | Refused when `Sec-Fetch-Site: cross-site` | Stops other sites starting a consent flow |

## Secrets

- `.env` holds the OAuth client secret and the Fernet key. It is git-ignored and must stay out of
  `client-data/`, `reports/` and any shared folder.
- The Fernet key and the token database (`var/connections.sqlite3`) sit on the same disk. Anyone
  who can read both can decrypt refresh tokens. This is acceptable for a single-user laptop
  protected by Windows sign-in and disk encryption; it is **not** acceptable on a shared machine.
  A later hardening option is to protect the key with Windows DPAPI or a managed secret store.
- Claude does not create, read or enter OAuth secrets, keys or passwords. You fill in `.env`.

## Client separation

- Each Google login is a separate connection. It can only see the Ads accounts granted to it.
- Before any Ads data is shown, each Ads customer ID must be mapped to exactly one
  `client-data/<slug>/` client in a mapping file. Unmapped accounts are listed but never shown in
  client rows. (Implemented with reporting, not yet.)
- The app never writes to `client-data/`.

## Known gaps (to close before Phase 6 verification)

- Not executed: no runtime, so no test has run yet.
- Tests are written (`tests/`, 60+ cases: state and PKCE, token encryption, token
  non-disclosure, Host check, security headers, reporting-only route and URL surface, disconnect
  checks) but have not run yet.
- Until `requirements.lock.txt` exists, installs resolve versions at install time. The lock file
  does not carry hashes; add them (`pip-compile --generate-hashes`) before any shared deployment.
- The OAuth app is in Testing mode. Google limits Testing-mode refresh tokens' lifetime; expect to
  reconnect periodically.
- The project guard approves code folders `app/`, `engines/`, `workflows/` and `tests/`, not
  `apps/`. Running anything here prompts for approval each time. This is safe but noisy.

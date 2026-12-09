# Morning Marketing Intelligence — full build specification

Everything the app contains, written so it can be rebuilt from this document alone.
State as of 2026-11-16. Source of truth is the code in `apps/morning-marketing-intelligence/`.

---

## 1. What it is

A local, **reporting-only** Google Ads dashboard for a performance-marketing agency (~26 clients).

- Runs on the user's own computer at `http://127.0.0.1:8000/` (FastAPI backend + plain HTML/JS frontend).
- Reads Google Ads data for accounts under one manager account (MCC) through the Google Ads REST API.
- **Never changes anything** in Google Ads: the code can only call search methods.
- Every client is analysed only against itself. Nothing is totalled or compared across clients.

### Non-negotiable rules built into the design
1. Read-only: only `customers:listAccessibleCustomers`, `googleAds:search`, `googleAds:searchStream` can be called.
2. Tokens never reach the browser. Only the refresh token is stored, encrypted.
3. One client at a time in the analysis modules; changing client clears that client's data.
4. Export files are read in the browser and never uploaded.
5. Reports are drafts; nothing is sent to clients.
6. No demo data in the app (fixed test data exists only for the self-test page).

---

## 2. Tech stack and folder layout

- Python 3.12/3.13, FastAPI (≥0.115.12), Starlette (≥0.49.1, for two DoS fixes), Uvicorn (≥0.34), httpx (≥0.28.1),
  python-dotenv (≥1.0.1), cryptography (≥44.0.2). Exact versions pinned in `requirements.lock.txt`.
- Frontend: no framework, no build step, no external scripts. Vanilla JS, one HTML page, inline CSS.
- Storage: SQLite file `var/connections.sqlite3` (git-ignored) for connections only.

```
apps/morning-marketing-intelligence/
├── start-app.cmd              starts server minimised + opens the browser
├── requirements.txt / requirements.lock.txt
├── .env.example               settings template (real .env never shared)
├── scripts/
│   ├── serve.py               uvicorn on 127.0.0.1:8000, reload off, no proxy headers, no server header
│   ├── run_tests.py           runs the backend unit tests (no network)
│   └── new_fernet_key.py      prints a new encryption key
├── backend/app/
│   ├── config.py              settings from .env
│   ├── security.py            encryption, OAuth state + PKCE, same-origin check
│   ├── token_store.py         encrypted connection storage (SQLite)
│   ├── google_oauth.py        OAuth 2.0 + PKCE with Google
│   ├── google_ads.py          read-only Google Ads adapter, all queries and CSV builders
│   └── main.py                routes, security headers, overview cache
├── frontend/
│   ├── index.html             page shell, sidebar, Morning Intelligence, connection panel, all CSS
│   └── static/
│       ├── ui.js              theme toggle + collapsible sidebar
│       ├── daterange.js       shared date picker
│       ├── app.js             Morning Intelligence (all clients)
│       ├── connections.js     Google connection panel + one-off CSV download
│       ├── modules.js         every client module (parsing, analysis, live loading, routing)
│       ├── selftest.html / selftest.js / selftest-fixtures.js   in-browser self-checks
├── tests/                     backend unit tests (fake Google, no network)
├── docs/SECURITY.md, docs/BUILD-SPEC.md (this file)
└── var/                       runtime data, git-ignored
```

---

## 3. Configuration (`.env`)

| Variable | Meaning |
|---|---|
| `APP_ENV` | `development` (default) or `production` (production sets the OAuth cookie `Secure`) |
| `TOKEN_ENCRYPTION_KEY` | Fernet key that encrypts stored refresh tokens. Losing it means reconnecting every account. |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | OAuth client of type **Web application** |
| `GOOGLE_REDIRECT_URI` | Must be `http://127.0.0.1:8000/auth/google/callback` (loopback host, that exact path, http in development) |
| `GOOGLE_CLOUD_PROJECT_ID` | Shown in the UI only |
| `GOOGLE_ADS_API_VERSION` | `v26` (must match `v` + 2–3 digits, else falls back to v26) |
| `GOOGLE_ADS_LOGIN_CUSTOMER_ID` | 10-digit manager account ID, digits only. Sent as the `login-customer-id` header. |

Values starting with `YOUR_` or `REPLACE_` are treated as empty. No developer token: Google sunset them on 2026-09-09;
access level (Explorer: 2,880 operations/day on real accounts) belongs to the Cloud project.

---

## 4. Backend

### 4.1 Security layer
- **Trusted hosts:** `127.0.0.1` and `localhost`; any other Host header is rejected
  (blocks DNS-rebinding).
- **Response headers on every response:** Content-Security-Policy
  `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self';
  font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`,
  `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`,
  `Cross-Origin-Opener-Policy: same-origin`. `/api/*` and `/auth/*` get `Cache-Control: no-store`; everything else `no-cache`.
  (CSP forbids inline scripts, so all JS lives in files.)
- **Same-origin guard** for every route that calls Google or changes state: request must carry header `X-MMI-Request: 1`;
  `Sec-Fetch-Site`, if present, must be `same-origin` or `none`; `Origin`, if present, must equal the Host.
- **Encryption:** Fernet with `TOKEN_ENCRYPTION_KEY`. Errors never include secrets.
- **OAuth attempts:** server-side, single-use store (max 20, 10-minute expiry). Each holds a random `state`, a PKCE
  S256 verifier (`secrets.token_urlsafe(64)`), and a SHA-256 hash of a random value placed in an HttpOnly, SameSite=Lax
  cookie `mmi_oauth_binding` (path `/auth/google`). The callback must present the same state **and** the same cookie,
  once, in time (compared with `hmac.compare_digest`).

### 4.2 Connection storage (`token_store.py`)
SQLite table `connections(connection_id TEXT PK [uuid4], google_sub TEXT UNIQUE, email, scopes, token_ciphertext,
created_at, updated_at)`. One row per Google account.
- `save`: encrypts `{"refresh_token": …}`. On re-consent without a refresh token the stored one is kept; a brand-new
  connection without one is refused.
- `list_public`: returns only id, email, `ads_scope_granted` (adwords scope present), connected/updated times.
- `get_refresh_token`: server-side only. `delete`: removes the row. IDs are validated as UUIDs.

### 4.3 Google OAuth (`google_oauth.py`)
- Scopes: `openid email https://www.googleapis.com/auth/adwords` (adwords is read-write by nature; read-only is enforced in code).
- Authorize URL params: `response_type=code`, `access_type=offline`, `prompt=consent`, `include_granted_scopes=true`,
  `state`, `code_challenge`, `code_challenge_method=S256`.
- Code exchange keeps only access token, refresh token and scope. Access tokens are fetched fresh from the refresh
  token for each request batch and never stored.
- Distinguishes "Google unreachable/busy" (network, 429, 5xx → retry message) from "Google refused" (reconnect message).
- Identity from the OpenID userinfo endpoint; requires `sub`, `email`, and `email_verified` not false.
- Revoke is best effort.
- 20-second timeout; no redirects followed. Tests swap the HTTP transport for a fake.

### 4.4 Routes (`main.py`)

| Method & path | Guard | Does |
|---|---|---|
| `GET /` | — | serves `frontend/index.html` |
| `GET /static/*` | — | static files |
| `GET /health` | — | `{"status":"ok"}` |
| `GET /api/status` | — | OAuth config status (which settings missing, redirect problem), reporting status, public connections |
| `GET /api/google/connections` | — | public connection list |
| `DELETE /api/google/connections/{id}` | same-origin | revokes at Google, clears overview cache, deletes locally |
| `GET /api/google-ads/reporting-status` | — | mode, API version, access level note |
| `GET /api/google-ads/accounts?connection_id=` | same-origin | accounts under the MCC |
| `GET /api/google-ads/overview?connection_id&start&end[&compare=false][&compare_start&compare_end][&refresh=true]` | same-origin | per-client totals for every active account |
| `GET /api/google-ads/report.csv?connection_id&customer_id&start&end&kind=` | same-origin | one CSV report for one account |
| `GET /auth/google/start` | refuses cross-site | begins OAuth (redirects to the redirect-URI host first so the cookie matches) |
| `GET /auth/google/callback` | state + cookie | finishes OAuth; refuses if adwords scope missing (revokes the token); stores the connection |

OAuth outcomes redirect to `/?google_connection=success|error&reason=…#connections` with reasons:
`config, cross_site, denied, state, token_exchange, scope, profile, no_refresh_token, storage`.

Validation before any Google call: dates `YYYY-MM-DD`, start ≤ end; overview ranges ≤ 400 days; customer ID exactly
10 digits; `kind` from the allowed list; `kind=changes` start no older than 29 days ago.

**Overview cache:** key = (connection, MCC, start, end, compare, custom compare range); 30 minutes; max 20 entries
(cleared when full); a pull with any per-account error is never cached; `refresh=true` bypasses; disconnect clears it.

### 4.5 Google Ads adapter (`google_ads.py`)
- `build_url` refuses any method not in the read-only allow-list (raises `ReadOnlyViolation`).
- Every request: `POST https://googleads.googleapis.com/{version}/customers/{id}/googleAds:search`,
  headers `Authorization: Bearer <access token>` and `login-customer-id: <MCC>`. No developer-token header.
- Follows `nextPageToken` (max 200 pages).
- Error messages contain only Google error codes (never bodies or tokens), with plain-English extras for
  `CUSTOMER_NOT_ENABLED` (cancelled/suspended) and `CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION`.
- CSV output: line 1 title (`<Report> (Google Ads API) for customer <id>`), line 2 `YYYY-MM-DD - YYYY-MM-DD`, line 3
  header, then rows. Any text cell starting with `= + - @` is prefixed with `'` (formula-injection guard).
- Enums become words: `GOOGLE_ANALYTICS_4_CUSTOM` → `Google Analytics 4 Custom`. Micros ÷ 1,000,000, rounded to 2.

**Accounts** — `SELECT customer_client.id, descriptive_name, currency_code, test_account, manager, level, status
FROM customer_client WHERE customer_client.level <= 1`. (Known gap: accounts inside a sub-manager, level 2, are not listed.)

**Overview** (per active, non-manager account; 3 accounts at a time over one connection pool):
- Totals: `SELECT customer.currency_code, metrics.cost_micros, conversions, clicks, impressions, phone_calls FROM campaign
  WHERE segments.date BETWEEN …` summed per account (phone_calls is not allowed on `customer`).
- By action: `SELECT segments.conversion_action_name, segments.conversion_action_category, metrics.all_conversions FROM customer WHERE …`
- Comparison totals for the previous period of equal length (or a custom range such as same period last year).
- `call_conversions` = all-conversions of actions in category "Phone Call Lead".
- One failing account returns its own error; the page still loads.

**Report kinds** (`report.csv?kind=`):

| kind | Query (FROM / key fields) | CSV header |
|---|---|---|
| `campaigns` | `campaign`: currency, name, status, budget amount/period/name/explicitly_shared, cost, clicks, impressions, conversions, conversions_value, search_budget_lost_impression_share, phone_calls; `campaign.status != 'REMOVED'` | Campaign, Campaign status, Budget, Budget type, Budget name (shared only), Cost, Clicks, Impr., Conversions, Conv. value, Search lost IS (budget), Phone calls, Currency code |
| `search_terms` | `search_term_view`: search_term, **status**, campaign, ad group, clicks, impressions, cost, conversions | Search term, Campaign, Ad group, Clicks, Impr., Cost, Conversions, Currency code, Added/Excluded |
| `conversion_actions` | `conversion_action` (not REMOVED) joined with all_conversions per action for the period | Conversion action, Action optimization (Primary/Secondary action), Conversion source, Count (Every/One), Category, Status, Conversions |
| `keywords` | `keyword_view`, enabled campaigns + ad groups, criterion not removed, not negative | Keyword, Match type, Campaign, Ad group, Status ("Rarely served" when system serving status says so), Quality Score, Impr. |
| `ads` | `ad_group_ad`, enabled RSAs in enabled campaigns/ad groups | Campaign, Ad group, Final URL, Headline 1–15, Description 1–4, Ad strength, Approval status |
| `call_details` | `call_view` by call start time | Call status, Call start |
| `changes` | `change_event` (≤30 days, `ORDER BY change_date_time DESC LIMIT 10000`): time, resource type, operation, changed fields, user email, client type, campaign, ad group, change resource name, old/new resource | Change time, Resource type, Operation, Campaign ID, Campaign, Ad group, Changed fields, Before, After, Changed by, Tool |
| `daily` | `campaign` with `segments.date`: campaign id + name, cost, clicks, impressions, conversions, phone_calls | Day, Campaign ID, Campaign, Cost, Clicks, Impr., Conversions, Phone calls, Currency code |

Change-history details:
- Campaign and ad group names come from two extra lookups (`SELECT campaign.id, campaign.name, campaign.campaign_budget FROM campaign`;
  `SELECT ad_group.id, ad_group.name FROM ad_group`), run only when needed.
- Budget changes carry no campaign: the campaign is filled in when exactly one campaign uses that budget.
  Campaign changes with no campaign field use the changed resource's own ID.
- Before/After: up to 6 changed fields as `field: value`, each value ≤ 80 chars, whole cell ≤ 300. Paths are walked
  inside the changed resource (e.g. `targetCpa.targetCpaMicros`); `…Micros` values are converted; lists joined; nested
  objects shown as `(changed)`. Tool drops the "Google Ads " prefix (e.g. "Web Client").

---

## 5. Frontend

### 5.1 Page shell (`index.html`)
- Grid: 248px sidebar + main column (max 1600px). Below 1000px wide the sidebar becomes a sticky horizontal strip.
- Colours are CSS variables on `:root` (`--bg --panel --panel2 --soft --ink --muted --line --blue --blue2 --red --redbg
  --amber --amberbg --green --greenbg --shadow`), redefined under `:root[data-theme=dark]`; `color-scheme` set per theme.
- Sidebar links (hash routes): Morning Intelligence (`#`), Search Term Intelligence, Client Reporting, Budget
  Intelligence, Conversion Tracking Doctor, Audit Center, Optimisation Plan, Campaign QA, **Change History**,
  **Asset Builder**; Management: Client Portfolio, Connections & Settings. Footer note about data sources.
- All DOM is built with `textContent` (never `innerHTML`).

### 5.2 Theme and sidebar (`ui.js`, loaded in `<head>` without defer)
- Theme: saved `mmi-theme` or the OS preference; applied before first paint. Button text "☾ Dark" / "☀ Light".
- Sidebar: ☰ button collapses to a 64px icon rail (labels hidden, nav names become tooltips); saved as `mmi-sidebar`.
  Hidden below 1000px. `aria-expanded`/`aria-label` kept in sync. All storage access wrapped in try/catch.

### 5.3 Shared date picker (`daterange.js`)
- Presets: Today, Yesterday, This week (Mon–today), Last 7 days, Last week (Mon–Sun), Last 14 days, This month,
  Last 30 days (default), Last month, Last 90 days, Last 12 months, "N days up to today/yesterday", Custom.
  "Last N days" end yesterday. Max 400 days.
- Compare: Off, Previous period (same length, immediately before), Same period last year.
- Saved in localStorage; any change fires a `mmi:dates` window event; `window.MMI_DATES = {get,set,mount,resolve,compareRange,days}`.

### 5.4 Connection panel (`connections.js`)
Status of OAuth settings, list of connected Google accounts (email, dates, Ads permission), Connect button
(`/auth/google/start`), Disconnect (DELETE, same-origin header), readable messages for each OAuth error reason,
and a one-off "Campaign report" CSV download (account, from, to).

### 5.5 Morning Intelligence (`app.js`) — all clients, live
Loads `/api/google-ads/overview` with the picker's dates and comparison (~85 API operations, cached 30 min;
"Refresh view" forces fresh). Reloads when dates change while visible, when shown again after a change, and when
the network comes back.

**Health per client (against its own comparison period only):**
- Error → "Error". No spend and no impressions → "No activity".
- Weak = under 30 conversions in both periods.
- Critical if conversions fell to zero while spending (previous > 0).
- CPA up > 15% → Needs attention; > 30% and not weak → Critical.
- Conversions down > 15% → Needs attention; > 30% and not weak → Critical.
- Spend up > 30% → Needs attention.
- No comparison chosen and nothing wrong → "No comparison".
- Sort: pinned first, then Critical, Needs attention, Error, Stable, No comparison, No activity; then largest CPA rise.

**Tracking flags (sanity checks):**
- Conversions ≥ 10 and higher than clicks → non-lead action probably counted as primary.
- ≥ 50 clicks and no conversions in this period (and the previous, if compared) → tracking may be missing.
- Previous ≥ 10 conversions, now ≥ 3× with spend change < +50% → possible duplicate tag or newly primary action.
- Top all-conversions action ≥ 50% of the total (total ≥ 10) and looks like browsing
  (`page view, engag…, scroll, session, first visit, store visit, view item, time on site`), excluding Google's
  automatic "Local actions – …" → check it is not primary.
- Shown as an amber "Tracking?" pill (reasons in tooltip), as TRACKING alerts, as a "Tracking flag" filter, and in the CSV.

**Pinned clients and notes:** ☆/★ pins (`mmi-pins`, list of customer IDs); ✎ opens an inline note (Enter/blur saves,
Escape cancels, 200 chars, `mmi-notes`); notes show under the name and on that client's alerts. "Pinned" filter.

**Page parts:** KPI cards (client accounts with/without activity, Critical, Needs attention, clients with phone calls);
Priority alerts (health alerts then tracking alerts, max 8); client table (Client, Platform, Spend, Conversions, CPA,
CPA change, Phone calls, Call conv., Top actions [all conv.], Health); "Today's suggested work" checklist (from the top
5 alerts + two standing tasks); Platform and Health filters; CSV export (Client, Customer ID, Platform, Currency, Spend,
Conversions, CPA, CPA change %, Phone calls, Call conversions, Health, Reason, Tracking flags). Clicking a client opens
its full live analysis in Client Reporting.

### 5.6 Module framework (`modules.js`)
- **File reading:** CSV/TSV, UTF-8 or UTF-16 (BOM detected), comma/tab/semicolon (best header match wins), header row
  found within the first 40 rows (title/date lines above it kept as "preamble"), Google "Total: …" rows skipped,
  `'` formula guard undone, max 50 MB.
- **Numbers:** handles `1,234.56`, `1,23,456.78`, `1.234,56`, `12,5`, `34.10%`, `< 10%`, currency symbols, negatives,
  `--` as missing.
- **Column aliases** (normalised: lower-case, letters/digits only, `(XXX)` currency suffix removed), e.g.
  term = search term/search query/query; cost = cost/spend/amount spent; conv = conversions/conv; status, Quality
  Score, final URL, conversion-action fields, portfolio fields, Added/Excluded, change-history fields, Campaign ID.
- **State:** one client at a time (`state.client`, `state.data[module]`, `state.opts[module]`). Changing client asks
  for confirmation only if hand-loaded files would be lost, then clears all client modules.
- **Live loading** ("Load live data"): picks an enabled, non-manager account; sets client to "Name (123-456-7890)";
  pulls in parallel: campaigns (this + comparison period), search terms, conversion actions, keywords, ads, change
  history (last 30 days within the period) and daily campaign data (14 days either side of the change window, up to
  yesterday). About 11 API operations. One failing report doesn't block the others; the status line lists what was
  filled, empty or failed. Reloads when the date range changes.
- Each module: inputs (file cards), optional controls, `run(data, opts, outputElement)` returning findings
  (`critical/high/medium/info`).

### 5.7 Modules

**Search Term Intelligence** (Search terms report)
- KPIs: unique terms, cost, conversions, CPA. Threshold for candidates = "Min. cost" control, default the file's CPA.
- Negative candidates: terms with no conversions anywhere in the file, cost ≥ threshold, not already excluded.
  Finding is high if their cost ≥ 10% of total. Export CSV and **Export for Editor** (Negative Exact at the ad group;
  "Campaign Negative Exact" when no ad group).
- **Keyword ideas:** converting terms whose Added/Excluded status is not Added or Excluded, most conversions first.
  **Export for Editor** as Exact in the term's ad group (review; leave out competitor names).
- Recurring 1–2 word n-grams in ≥ 2 terms, by cost (top 3 non-converting ones become findings).
- Top 20 converting terms; brand vs non-brand split when brand terms are entered; low-volume note under 100 clicks.

**Client Reporting** (campaign report this period, optional previous period)
- Controls: period dates (auto-read from the app's CSV header), platform, target CPA, target ROAS.
- Findings: CPA up > 20%, conversions down > 20%, spend up > 30%, CPA > target × 1.2, ROAS < target × 0.8,
  under 30 conversions, missing period; ROAS marked meaningless when value equals conversions (±0.5%).
- Produces a Markdown draft following the client report template: executive summary, KPI table with CTR/CPC/CVR,
  "what changed" placeholder, top 10 campaigns with CPA change, actions taken, next actions, data notes (platform
  conversions, attribution unknown, unequal period lengths, currency), appendix with source file + period.
  Marked "DRAFT — not sent"; download as `.md`.

**Budget Intelligence** (campaign report with budgets)
- Days from control, or counted from a Day column. Per campaign: average daily cost ÷ daily budget, average lost IS
  (budget), CPA. Skips paused/removed, non-daily and shared budgets.
- Limited = budget used ≥ 95% or lost IS (budget) > 10%. Limited with CPA ≤ account CPA → candidate for more budget;
  limited with CPA > 1.5× account → high; used < 60% → medium; spend with zero conversions → high.
- Optional planned spend: > 110% or < 90% of plan flagged.

**Conversion Tracking Doctor** (conversion actions)
- Duplicate action names (high); no primary action (critical); non-recording status (critical if primary);
  lead/call primary actions counting "Every" (high); several primary actions in one category (high, or critical when
  both GA4 and another source); primary actions with zero conversions (high). Table with an Issues column.

**Campaign QA** (keywords and/or ads)
- Keywords: same text + match type in several ad groups (high), retired broad match modifier `+` (medium),
  Quality Score ≤ 3, limited statuses, active with 0 impressions (info).
- Ads: missing final URL, non-https, URL with a space, < 3 headlines, headlines > 30 / descriptions > 90 characters
  (ignoring `{…}` insertion), repeated headlines, < 2 descriptions, Poor ad strength, disapproved (critical),
  approved limited. Issues grouped into findings; full list exportable.

**Audit Center** — runs Search Terms, Reporting, Budget, Tracking and QA on the current client's data and lists every
finding by severity, with which files were used; CSV export.

**Optimisation Plan** — prioritised steps (1 Do first, 2 Next, 3 Later) with area, step, evidence, expected effect and
effort, from the client's loaded data:
- Tracking: browsing actions marked primary; primary actions with no conversions; lead/call actions counting Every;
  the same category counted by GA4 and the Google Ads tag; no call conversion action, or calls only secondary.
- Calls: no calls from any spending campaign → add call assets; individual campaigns without calls.
- Search terms: costly non-converting terms to review as negatives (with top 3 and a caution about calls/store visits).
- Budget: raise limited low-CPA campaigns by 20% with an estimated extra conversions/month; tighten limited high-CPA
  campaigns; move spare budget from campaigns using < 60% (budget steps are demoted if browsing events inflate conversions).
- Keywords (QS ≤ 3, rarely served), ads (disapproved, weak/few headlines, http URLs), CPA rise > 20%, unit conversion values.
- Lists which data was missing. CSV export.

**Change History** (live only)
- Groups changes by day + campaign + item type + operation (e.g. "Ad Group Criterion · Create ×40").
- For each group: N = min(7, whole days available after the change day up to the last data day). Before =
  N days before the change day, After = N days after (change day itself excluded). Campaign-level groups use that
  campaign's daily data; account-level groups use the whole account.
- Label: N < 3 → **Too early**; before + after conversions < 10 → **Too little data**; 0 conversions before →
  **After: better**; conversions ≥ +15% with CPA ≤ +10%, or CPA ≤ −15% with conversions ≥ −10% → **After: better**;
  conversions ≤ −15% with CPA ≥ −10%, or CPA ≥ +15% with conversions ≤ +10% → **After: worse**; else **No clear change**.
- Overlap = number of other change groups on the same campaign (or account-level) within N days; findings say the
  cause is unclear when > 0 (worse-after findings drop from high to medium).
- Shows KPIs, top 5 worse/better findings, the grouped table (date, campaign, change, fields, who, conversions/CPA/calls
  before → after, window, label, overlap), every raw change, and a CSV export. Notes: timing not cause, conversion lag,
  30-day limit, conversion-action/tag changes not included.

**Asset Builder** (drafts; nothing sent to Google Ads)
- Fields: campaign, ad group, final URL, Path 1/2 (15); 15 headlines (30) with pin H1/H2/H3; 4 descriptions (90) with
  pin D1/D2; 4 sitelinks (text 25, two descriptions 35, URL); 6 callouts (25); structured snippet header (Amenities,
  Brands, Courses, Degree programs, Destinations, Featured hotels, Insurance coverage, Models, Neighborhoods, Service
  catalog, Shows, Styles, Types) + values (comma separated, 25 each).
- Length rule: `{KeyWord:Default}` counts as its default text (wide CJK characters counted as 1 — known shortcut).
- Checks (critical blocks export): < 3 headlines, < 2 descriptions, anything over its limit (critical); < 8 headlines
  (medium), < 4 descriptions (info); duplicates ignoring case (high); "!" in a headline, repeated punctuation (high);
  words of 4+ capitals except listed acronyms (medium); most headlines pinned (medium); missing/invalid final URL (high);
  path space or Path 2 without Path 1 (medium); sitelink without text or URL (high), one description line only
  (medium), duplicate sitelink text, only one sitelink (info); duplicate callouts; snippet with < 3 values (high);
  no headline uses a top converting search term (medium, when search terms are loaded).
- Live ad preview (display URL, headlines 1–3 respecting pins, descriptions 1–2).
- Idea buttons from the client's top 12 converting search terms (≤ 30 chars) fill the next empty headline.
- Exports (Google Ads Editor CSVs): responsive search ad (Campaign, Ad group, Ad type, Headline 1–15, Headline n position,
  Description 1–4, Description n position, Final URL, Path 1, Path 2), sitelinks, callouts, structured snippet (values `;`-separated).
- Draft saved per client in localStorage (`mmi-assets:<client>`); "Clear draft" asks first.

**Client Portfolio** (management view; sheet and/or live month to date)
- Sheet template columns: Client, Customer ID, Platform, Owner, Monthly budget, Spend to date, Conversions, Target CPA, Currency code.
- Live: month to date for every client from the overview endpoint; budgets/targets matched by Customer ID, then name.
- Pace = spend ÷ (budget × share of month elapsed). Over 115% / under 85% → note; > 130% or < 60% → critical;
  CPA > target × 1.2 → critical; spend with no conversions → critical. No spend → "No activity"; no budget or target → "No targets".

### 5.8 Browser storage keys
`mmi-theme`, `mmi-sidebar`, the date-picker key, `mmi-pins`, `mmi-notes`, `mmi-assets:<client>`. All per browser,
all wrapped in try/catch; the app works without them.

---

## 6. Tests

- **Backend:** `scripts/run_tests.py`, 90 tests, fake Google (no network): routes and guards, OAuth flow (state,
  cookie binding, PKCE, scope refusal, revocation), encryption and storage, every report's columns and values,
  pagination, formula guard, overview per client + cache + comparison modes, error-code messages, every Ads call being
  a search, no tokens in responses, change-history 30-day refusal, budget-to-campaign mapping, daily report.
- **Frontend:** `/static/selftest.html`, 114 checks: number parsing, CSV quirks, UTF-16 files, date picker, health
  rules, each module against fixed fixtures, plan steps, change verdicts, asset checks, tracking flags.

---

## 7. Known limits

- Accounts inside a sub-manager (level 2 under the MCC) are not listed.
- Live search terms cover Search campaigns only (no Performance Max, no hidden terms).
- Change history: 30 days maximum; conversion actions and tags are not in it; before/after shows timing, not cause.
- Editor CSV column names have not been tested by an actual import into Google Ads Editor.
- Pins, notes and drafts live in one browser only.
- Keyword Planner is not built (would need a new API service and possibly Basic access).
- Weekly Google Sheet fill is on hold (separate work).

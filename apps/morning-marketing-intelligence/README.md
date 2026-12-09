# Morning Marketing Intelligence

Local, reporting-only Google Ads dashboard for the AI Marketing Department: a FastAPI backend on this
computer, a Google OAuth connection through Cloud project **your-google-cloud-project** (Explorer
access, Internal user type), and browser modules. Live data only; there is no demo data.

## Keep it running

Double-click **`start-app.cmd`** in this folder: it starts the server in a small minimised window and
opens `http://127.0.0.1:8000/`. Keep that window open. To start it automatically, press Win+R, type
`shell:startup`, and put a shortcut to `start-app.cmd` in the folder that opens. If the server is not
running, the page cannot load and the app shows "Not connected".

## Status

| Area | State |
|---|---|
| Morning Intelligence (all clients, live) | Works, verified against the Google Ads UI |
| Eight client modules (live from Google Ads, or export files) | Work; self-checks 99/99 |
| Google connect / status / disconnect, encrypted token, host check | Work; backend tests pass |
| Search Console page (read-only, separate sign-in) | Connected to real Search Console 4 Dec (42 properties load). Sign-in is in Testing mode: reconnect every 7 days. Optional own OAuth client: `GSC_GOOGLE_CLIENT_ID` / `GSC_GOOGLE_CLIENT_SECRET` in `.env` |

## Google facts this app relies on

Checked on developers.google.com, pages updated 2026-11-13:

- Developer tokens were **sunset on 2026-09-09**. Access levels belong to the Cloud project.
- Use API **v26** (supported until November 2027).
- **Test access** reaches test accounts only. Test accounts serve no ads, so cost, impressions and
  conversions are **empty**. Real client numbers need Explorer, Basic or Standard access. This app
  does not request any access change.
- Test accounts must sit under a **test manager account** created with a Google account that is
  not linked to your production manager account.
- Signing in through OAuth requires a **passkey** on the Google account. A new passkey can take up
  to 7 days to become usable.
- The only Google Ads scope is `https://www.googleapis.com/auth/adwords`, which is read-write.
  This app enforces reporting-only in code.

## Prerequisites (you do these)

1. Install Python 3.12 or 3.13 with company authorization. Package installs are blocked for
   Claude in this project.
2. Create a passkey on the Google account you will connect.
3. In your Google Cloud project:
   - Create an OAuth client of type **Web application**.
   - Add the authorized redirect URI `http://127.0.0.1:8000/auth/google/callback`.
   - Keep the OAuth consent screen in **Testing** and add your Google account as a test user.
4. Create a test manager account, one test client account under it, and one test campaign.

## Setup and run (Windows PowerShell, from this folder)

First install (use `py -3.12` if you installed from python.org, or `python` for the Store build):

```powershell
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install --upgrade pip
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m pip freeze > requirements.lock.txt
```

Later installs on any machine: `pip install -r requirements.lock.txt` for identical versions.

Run the tests (no network, no `.env` needed):

```powershell
.\.venv\Scripts\python.exe scripts\run_tests.py
```

Configure:

```powershell
Copy-Item .env.example .env
.\.venv\Scripts\python.exe scripts\new_fernet_key.py
```

Paste the printed key into `TOKEN_ENCRYPTION_KEY` in `.env`, then fill in the OAuth client ID,
secret and test manager account ID yourself. Start the server:

```powershell
.\.venv\Scripts\python.exe scripts\serve.py
```

Open `http://127.0.0.1:8000/`. The server binds to `127.0.0.1` only.

## Workspace modules (no server needed)

Double-click `frontend/index.html` to open it in Chrome, Edge, Firefox or Safari. The sidebar
modules work without Python or the backend: each one reads an export file you choose (CSV or TSV,
UTF-8 or UTF-16, comma, tab or semicolon). Files are read inside the browser tab and never uploaded.

| Module | Export to choose |
|---|---|
| Search Term Intelligence | Search terms report |
| Client Reporting | Campaign report for this period (+ previous period, optional) |
| Budget Intelligence | Campaign report with Budget column |
| Conversion Tracking Doctor | Goals › Conversions summary |
| Campaign QA | Keywords report and/or Ads report |
| Audit Center | Nothing: collects findings from the modules above |
| Client Portfolio | Your own sheet (download the blank template in the module) |

- **Live Google Ads (server running, account connected):** the Client row shows a Google Ads account picker
  and dates (default: last full month). "Load live data" sets the client, pulls that period and the previous
  period of the same length, and fills Client Reporting, Budget Intelligence, Search Term Intelligence,
  Conversion Tracking Doctor, Campaign QA and Audit Center. Read-only, about 7 API operations per load
  (Explorer allows 2,880 a day). Cancelled or suspended accounts are hidden. Live search terms cover Search
  campaigns only (no Performance Max, no terms Google hides). Campaign QA checks enabled keywords and enabled
  responsive search ads in enabled campaigns and ad groups.
- **Morning Intelligence (live):** one row per active Google Ads client for the last 7, 30 or 90 days to
  yesterday, each judged only against its own previous period of equal length: spend, conversions, CPA and
  its change, phone calls, call conversions and top conversion actions (all conversions). Nothing is totalled
  across clients. Click a client to open its full live analysis. One full pull takes about 15 seconds and
  ~85 API operations; results are cached for 30 minutes ("Refresh view" fetches fresh data).
- **Client Portfolio (live):** "Load live month to date" shows every client's spend, conversions, CPA and
  calls from the 1st of the month; budgets and target CPAs come from your sheet (matched by Customer ID,
  then client name). The blank template now has a Customer ID column.
- **Optimisation Plan:** after "Load live data", a prioritised list of steps for that client to get more
  conversions and calls, each with its evidence, expected effect and effort: tracking fixes first (browsing
  events counted as conversions, dead primary actions, double counting, "Every" counting), costly
  non-converting search terms to review as negatives, budget moves between campaigns, call assets and call
  conversion actions, Quality Score, ad strength, disapprovals, CPA rises, conversion values. Built in the
  browser from the client's own data (no AI service, nothing sent anywhere); suggestions only.
- **Date range (all panels):** one shared picker on every page, like Google Ads: Today, Yesterday, This week
  (Mon – today), Last 7 / 14 / 30 / 90 days, Last week (Mon – Sun), This month, Last month, Last 12 months,
  "N days up to today/yesterday", Custom dates, and Compare with the previous period or the same period last
  year. "Last N days" end yesterday. Changing it reloads the live client and Morning Intelligence (when shown);
  Client Portfolio paces month to date up to its end date. The choice is remembered in this browser.
- One client at a time: changing the client name clears every loaded file.
- Nothing is changed in any ad account. Reports download as drafts for `reports/<client-slug>/`.
- Self-check: open `http://127.0.0.1:8000/static/selftest.html`; it should say "All 99 checks passed".
  Its fixed test files live in `frontend/static/selftest-fixtures.js` and are never shown in the app.

## Security

See [docs/SECURITY.md](docs/SECURITY.md). In short:

- Reporting-only: there is no route or code path that changes a Google Ads account.
- Tokens never reach the browser. Only the refresh token is stored, encrypted.
- Each Google login is a separate connection. Each Ads account will map to exactly one client
  folder before any of its data is shown.
- `client-data/` stays read-only. Runtime files live in `var/`, which is git-ignored.

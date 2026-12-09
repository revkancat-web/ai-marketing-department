# AI Marketing Department for Claude Code: Google Ads, GA4, Search Console and SE Ranking reporting

An open template for running a **PPC / performance-marketing team with Claude Code**. It gives you an orchestrator, five specialist subagents, a local read-only reporting dashboard with one-click **client and internal PDF reports**, a daily **Google Ads watchdog** for n8n, and a ready-to-publish **Claude artifact** monitoring page.

Everything is read-only by default: no account change and no client message without your explicit approval. This repository contains **no client data, client names, keys, tokens or account IDs**; everything account-specific is a placeholder you fill in.

## What's inside

| Part | What it does |
|---|---|
| `CLAUDE.md` + `.claude/agents/` | Chief Marketing AI that delegates to `performance-analyst`, `search-term-specialist`, `campaign-strategist`, `tracking-auditor` and `client-reporting-specialist`, then reviews and consolidates their findings |
| `apps/morning-marketing-intelligence/` | Local FastAPI dashboard: Google Ads (reporting only), Search Console, GA4, SE Ranking, **Export Report** to PDF in a client version (facts only) and an internal version (warnings and 7-day actions) |
| `workflows/ad-watchdog/` | Daily rules-based ad alert (conversions or calls down, budget limited, spend stopped, tracking break, CPA up...) as an n8n workflow |
| `artifact/performance-monitoring/` | "Performance Monitoring" page for Claude artifacts, with a synthetic **demo** you can open straight away |
| `templates/` | Client profile, delegation brief, specialist output and client report templates |

## Try the demo (no accounts needed)
Open `artifact/performance-monitoring/demo/index.html` in a browser. It shows invented clients ("Acme Plumbing" and others) and generated figures with a DEMO DATA banner: overview, Google Ads sections, Search Console, SE Ranking, GA4 and the Export Report tab. Regenerate it with `node artifact/performance-monitoring/tools/make_demo_data.js`.

## Quick start
1. Install Claude Code, Python 3.12+, Node.js 20+ and Git. Clone this repo and open the folder in Claude Code; it reads `CLAUDE.md` and `.claude/agents/` automatically.
2. Create one folder per client under `client-data/<client-slug>/` with a `client-profile.md` (see `templates/client-profile-template.md`). Keep `client-data/` and `reports/` local.
3. Dashboard: follow `apps/morning-marketing-intelligence/README.md` (your own Google Cloud project and OAuth client, `.env` from `.env.example`, then `start-app.cmd`).
4. Watchdog: follow `workflows/ad-watchdog/README.md`; set your own recipient and credentials inside n8n.
5. In `CLAUDE.md` section 5 rule 9, record which external connections you approve and when.

## Safety and privacy
- Reporting-only Google Ads access (`GoogleAdsService.Search`), enforced in code and tests.
- Per-client data separation and an approval gate before any external action.
- Secrets live in `.env` (git-ignored). Do not commit client data; `.gitignore` already excludes `client-data/`, `reports/`, keys and tokens.

## License
MIT, see `LICENSE`.

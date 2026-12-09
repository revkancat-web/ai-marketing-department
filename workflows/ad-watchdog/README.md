# Daily Ad Watchdog (Google Ads, MCC) - read-only

Checks every active account under your MCC each morning and emails you which ones need attention (conversions or calls down, budget limited, spend stopped, tracking break, CPA up, overspend, CTR drop and more). It only reads: nothing here can change an ad account.

## Files
- `rules.js` - the rules and the report builder. All thresholds live in `config.json`.
- `config.json` - settings. Fill in `connection_id` (from the Morning Marketing Intelligence app) and optionally `exclude_account_names`, per-account `target_cpa`, `mcc_ocid`.
- `run.js` - runs the watchdog from the command line (`node run.js`, or `node run.js --account "Account Name"`).
- `period-emails.js` - the 7-day and 2-day comparison reports.
- `build-workflow.js` - builds the n8n workflow JSON (`node build-workflow.js`); import the result into your own n8n.
- `test-*.js` - rule tests with synthetic data.

## Setup
1. Run the Morning Marketing Intelligence app and connect Google Ads (read-only).
2. Put the connection id in `config.json`.
3. Build the workflow, import it into n8n, set your own recipient email on the email node and your own SMTP/Gmail credential in n8n. Never commit credentials.
4. Run once manually and check the report before scheduling it.
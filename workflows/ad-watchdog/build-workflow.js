// Builds ad-watchdog.n8n.json: an importable n8n workflow whose Code node contains rules.js + config.json
// verbatim, so n8n and run.js always use the same logic. Re-run after editing rules.js or config.json:
//   node build-workflow.js
var fs = require('fs'), path = require('path');
var rulesSrc = fs.readFileSync(path.join(__dirname, 'rules.js'), 'utf8');
var cfgSrc = fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8');

var runner = `
// ---------------------------------------------------------------- runner (n8n Code node)
// Read-only: only GET requests to the local Morning Marketing Intelligence app. Never changes an ad account.
const cfg = ${cfgSrc.trim()};
const helpers = this.helpers;
async function api(p) {
  // Retry temporary failures (e.g. 503 right after the app starts, or a Google API hiccup): 3 tries, 5 s then 15 s apart.
  let last;
  for (const waitMs of [0, 5000, 15000]) {
    if (waitMs) await new Promise(r => setTimeout(r, waitMs));
    try {
      const res = await helpers.httpRequest({ method: 'GET', url: cfg.app_base_url + p, headers: { 'x-mmi-request': '1' }, json: false });
      return typeof res === 'string' ? res : JSON.stringify(res);
    } catch (e) { last = e; }
  }
  throw last;
}
function report(id, kind, start, end) {
  return api('/api/google-ads/report.csv?connection_id=' + cfg.connection_id + '&customer_id=' + id + '&kind=' + kind + '&start=' + start + '&end=' + end);
}
function spendOf(csv, start, end) {
  return parseReport(csv, 'Day').filter(r => r.Day >= start && r.Day <= end).reduce((s, r) => s + Number(r.Cost || 0), 0);
}

const accts = JSON.parse(await api('/api/google-ads/accounts?connection_id=' + cfg.connection_id)).accounts
  .filter(a => !a.manager && !a.test_account && a.status === 'ENABLED' && cfg.exclude_account_names.indexOf(a.name) < 0);
if (!accts.length) throw new Error('The app returned no accounts, so there is nothing to report.');
const results = [], skipped = [], failed = [];
// n8n stops a Code step after 300 s, so accounts are read a few at a time (cfg.parallel_accounts) and each
// account's 5 extra reports in parallel. Results are sorted later, so order doesn't matter.
async function one(a) {
  const asOf = lastCompleteDay(a.time_zone), w = windows(asOf, cfg);
  const d = await report(a.customer_id, 'daily', w.fetch.start, w.fetch.end);
  const minSpend = cfg.skip_accounts_with_10_day_spend_below * ((cfg.currency_scale || {})[a.currency] || 1);
  if (spendOf(d, addDays(asOf, -9), asOf) < minSpend) { skipped.push(a.name); return; }
  const [camps, convR, convB, calls, convS, values] = await Promise.all([
    report(a.customer_id, 'campaigns', w.recent.start, w.recent.end),
    report(a.customer_id, 'conversion_actions', w.convRecent.start, w.convRecent.end),
    report(a.customer_id, 'conversion_actions', w.convBase.start, w.convBase.end),
    report(a.customer_id, 'call_details', w.recent.start, w.recent.end),
    report(a.customer_id, 'conversion_actions', w.recent.start, w.recent.end),
    report(a.customer_id, 'campaign_daily', w.convBase.start, w.convRecent.end)
  ]);
  const res = evaluateAccount({ name: a.name, customerId: a.customer_id, currency: a.currency, asOf, dailyCsv: d,
    campaignsCsv: camps, convRecentCsv: convR, convBaseCsv: convB, callDetailsCsv: calls, convSpendRecentCsv: convS, valueCsv: values }, cfg);
  // RED accounts: what changed in the account in the last 7 days (read-only change history).
  if (res.status === 'RED') {
    try { res.changes = summariseChanges(await report(a.customer_id, 'changes', addDays(asOf, -6), asOf), 6); }
    catch (e) { res.changes = ['(change history could not be read: ' + String(e.message || e).slice(0, 80) + ')']; }
  }
  results.push(res);
}
const queue = accts.slice(), started = Date.now();
await Promise.all(Array.from({ length: cfg.parallel_accounts || 4 }, async () => { while (queue.length) { const a = queue.shift(); try { await one(a); } catch (e) { failed.push(a.name); } } })); // one bad account must not stop the report
if (failed.length && !results.length) throw new Error('No account could be read.');
const seconds = Math.round((Date.now() - started) / 1000);

// "Ongoing" vs "new": remember yesterday's flags in the workflow's static data (kept for scheduled runs).
const runDate = lastCompleteDay('Asia/Kolkata');
const store = $getWorkflowStaticData('global');
const prev = store.runDate === runDate ? (store.prevFlags || {}) : (store.flags || {});
markOngoing(results, prev);
if (store.runDate !== runDate) store.prevFlags = store.flags || {};
store.flags = flagKeys(results);
failed.forEach(n => { if (prev[n]) store.flags[n] = prev[n]; }); // so their issues are not shown as new tomorrow
store.runDate = runDate;
const dg = buildDigest(results, runDate);
if (failed.length) {
  const note = 'NOT READ (status unknown): ' + failed.sort().join(', ');
  dg.subject = failed.length + ' NOT READ | ' + dg.subject;
  dg.text = note + '\\n\\n' + dg.text;
  dg.html = '<p style="font:bold 14px Arial;color:#c62828">' + esc(note) + '</p>' + dg.html;
}
// The day counts as done only now, after every account was read and the report built (the email is the next step).
store.sentOn = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
store.history = (store.history || []).concat([{ runDate, newRed: dg.newRed, red: dg.red, amber: dg.amber, total: dg.total }]).slice(-90);

return [{ json: { runDate, subject: dg.subject, text: dg.text, html: dg.html, hasNewRed: dg.hasNewRed, newRed: dg.newRed, red: dg.red, amber: dg.amber, total: dg.total, skipped, notRead: failed.length, seconds } }];
`;

var code = '// Daily Ad Watchdog. GENERATED by build-workflow.js from rules.js + config.json. Edit those files, not this node.\n' + rulesSrc + '\n' + runner;

var wf = {
  name: 'Daily Ad Watchdog',
  nodes: [
    { id: 'a1', name: 'Every day 9:00 IST', type: 'n8n-nodes-base.scheduleTrigger', typeVersion: 1.2, position: [0, 0],
      parameters: { rule: { interval: [{ field: 'cronExpression', expression: '0 ' + JSON.parse(cfgSrc).report_hour_ist + ' * * *' }] } } },
    { id: 'a2', name: 'Run now (manual test)', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [0, 200], parameters: {} },
    { id: 'a3', name: 'Read Google Ads + apply rules', type: 'n8n-nodes-base.code', typeVersion: 2, position: [260, 100],
      parameters: { mode: 'runOnceForAllItems', language: 'javaScript', jsCode: code },
      notes: 'Read-only. Calls only GET endpoints of the local Morning Marketing Intelligence app (127.0.0.1:8000), which reads Google Ads with GoogleAdsService.Search. Generated from rules.js.' },
    // Live setup (26 Nov): email EVERY day to the owner only. In this file the email node stays disabled with no
    // address: after any re-import, set the owner's address + "Gmail SMTP – watchdog" credential in n8n, then enable.
    { id: 'a5', name: 'Email me (owner only)', type: 'n8n-nodes-base.emailSend', typeVersion: 2.1, position: [560, 100], disabled: true,
      parameters: { fromEmail: '', toEmail: '', subject: '={{ $json.subject }}', emailFormat: 'html', html: '={{ $json.html }}', options: {} },
      notes: 'Sends EVERY day (owner only, approved 2026-11-26). Never add a client or anyone else.' }
  ],
  connections: {
    'Every day 9:00 IST': { main: [[{ node: 'Read Google Ads + apply rules', type: 'main', index: 0 }]] },
    'Run now (manual test)': { main: [[{ node: 'Read Google Ads + apply rules', type: 'main', index: 0 }]] },
    'Read Google Ads + apply rules': { main: [[{ node: 'Email me (owner only)', type: 'main', index: 0 }]] }
  },
  // NOTE (27 Nov): the LIVE workflow also has, added in n8n: webhook "PC turned on / woke up" (path watchdog-catchup,
  // header x-watchdog-key), Code "First run today?" (skips if staticData.sentOn === today IST, waits for the app),
  // Schedule "Retry every 30 min (until sent)" (*/30 9-23), all three -> "First run today?" -> main step, and
  // settings.errorWorkflow -> "Watchdog failure alert" (Error Trigger -> once-a-day -> email owner).
  // A plain re-import of this file would drop those; patch the Code node instead (see README).
  settings: { timezone: 'Asia/Kolkata', executionOrder: 'v1', saveManualExecutions: true },
  active: false,
  pinData: {}
};

var out = path.join(__dirname, 'ad-watchdog.n8n.json');
fs.writeFileSync(out, JSON.stringify(wf, null, 2));
console.log('Wrote ' + out + ' (' + code.length + ' chars of Code node)');

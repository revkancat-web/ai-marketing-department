#!/usr/bin/env node
// Daily Ad Watchdog: Node runner (same rules.js as the n8n workflow).
// Reads Google Ads ONLY through the local Morning Marketing Intelligence app (read-only, already approved).
//
//   node run.js                                     -> check each account's last complete day, write output/
//   node run.js --date 2026-11-25                   -> force one date for all accounts
//   node run.js --backtest 2026-10-10 2026-11-22    -> every day in a range (no conversion-action calls)
//   node run.js --account "Store B"              -> one account only
//
// It never sends anything. The n8n workflow sends the email, and only once that is approved.

var fs = require('fs'), path = require('path');
var rules = require('./rules.js');
var cfg = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
var OUT = path.join(__dirname, 'output'), HISTORY = path.join(OUT, 'history.jsonl');

function arg(name) { var i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; }

async function api(pathAndQuery) {
  // Same retry rule as the n8n workflow: 3 tries, 5 s then 15 s apart.
  var last;
  for (var waitMs of [0, 5000, 15000]) {
    if (waitMs) await new Promise(function (r) { setTimeout(r, waitMs); });
    try {
      var res = await fetch(cfg.app_base_url + pathAndQuery, { headers: { 'x-mmi-request': '1' } });
      if (res.ok) return res.text();
      last = new Error(res.status + ' ' + (await res.text()).slice(0, 200));
    } catch (e) { last = e; }
  }
  throw last;
}
function report(id, kind, start, end) {
  return api('/api/google-ads/report.csv?connection_id=' + cfg.connection_id + '&customer_id=' + id + '&kind=' + kind + '&start=' + start + '&end=' + end);
}
async function accounts() {
  var j = JSON.parse(await api('/api/google-ads/accounts?connection_id=' + cfg.connection_id));
  var only = arg('--account');
  return j.accounts.filter(function (a) {
    return !a.manager && !a.test_account && a.status === 'ENABLED' && cfg.exclude_account_names.indexOf(a.name) < 0 && (!only || a.name === only);
  });
}
function spendOf(csv, start, end) {
  return rules.parseReport(csv, 'Day').filter(function (r) { return r.Day >= start && r.Day <= end; })
    .reduce(function (s, r) { return s + Number(r.Cost || 0); }, 0);
}
function minSpend(a) { return cfg.skip_accounts_with_10_day_spend_below * ((cfg.currency_scale || {})[a.currency] || 1); }
function lastHistory() {
  try { var lines = fs.readFileSync(HISTORY, 'utf8').trim().split('\n'); return JSON.parse(lines[lines.length - 1]); } catch (e) { return null; }
}

async function daily(forcedDate) {
  var results = [], skipped = [];
  var runDate = forcedDate || rules.lastCompleteDay('Asia/Kolkata');
  for (var a of await accounts()) {
    // Each account is judged on ITS last complete day: at 9 AM IST, US accounts are still on the previous evening.
    var asOf = forcedDate || rules.lastCompleteDay(a.time_zone);
    var w = rules.windows(asOf, cfg);
    var d = await report(a.customer_id, 'daily', w.fetch.start, w.fetch.end);
    if (spendOf(d, rules.addDays(asOf, -9), asOf) < minSpend(a)) { skipped.push(a.name); continue; }
    var res = rules.evaluateAccount({
      name: a.name, customerId: a.customer_id, currency: a.currency, asOf: asOf, dailyCsv: d,
      campaignsCsv: await report(a.customer_id, 'campaigns', w.recent.start, w.recent.end),
      convRecentCsv: await report(a.customer_id, 'conversion_actions', w.convRecent.start, w.convRecent.end),
      convBaseCsv: await report(a.customer_id, 'conversion_actions', w.convBase.start, w.convBase.end),
      callDetailsCsv: await report(a.customer_id, 'call_details', w.recent.start, w.recent.end),
      convSpendRecentCsv: await report(a.customer_id, 'conversion_actions', w.recent.start, w.recent.end)
    }, cfg);
    if (res.status === 'RED') {
      try { res.changes = rules.summariseChanges(await report(a.customer_id, 'changes', rules.addDays(asOf, -6), asOf), 6); }
      catch (e) { res.changes = ['(change history could not be read: ' + String(e.message || e).slice(0, 80) + ')']; }
    }
    results.push(res);
  }
  var prev = lastHistory();
  rules.markOngoing(results, prev && prev.runDate !== runDate ? prev.flags : (prev && prev.prevFlags) || {});
  var dg = rules.buildDigest(results, runDate);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, runDate + '_report.txt'), dg.text);
  fs.writeFileSync(path.join(OUT, runDate + '_report.html'), '<!doctype html><meta charset="utf-8"><title>Ad Watchdog ' + runDate + '</title>' + dg.html);
  fs.appendFileSync(HISTORY, JSON.stringify({ runDate: runDate, ranAt: new Date().toISOString(), newRed: dg.newRed, red: dg.red, amber: dg.amber, total: dg.total,
    flags: rules.flagKeys(results), prevFlags: prev && prev.runDate === runDate ? prev.prevFlags : prev ? prev.flags : {} }) + '\n');
  if (dg.hasNewRed) fs.writeFileSync(path.join(OUT, runDate + '_ALERT.txt'), dg.text);
  console.log(dg.text);
  console.log('\nSkipped (low spend in 10 days): ' + skipped.join(', '));
  console.log('Alert would be sent: ' + (dg.hasNewRed ? 'YES (new RED)' : 'no'));
  console.log('Files: ' + path.join(OUT, runDate + '_report.html'));
}

async function backtest(from, to) {
  // One campaign_daily + one campaigns call per account for the whole range. The tracking-break rule needs
  // per-window conversion-action calls, so it is NOT part of the backtest.
  var w0 = rules.windows(from, cfg), rows = [];
  for (var a of await accounts()) {
    var d = await report(a.customer_id, 'daily', w0.fetch.start, to);
    if (spendOf(d, w0.fetch.start, to) < minSpend(a)) continue;
    var camps = await report(a.customer_id, 'campaigns', from, to), prev = {};
    for (var day = from; day <= to; day = rules.addDays(day, 1)) {
      var r = rules.evaluateAccount({ name: a.name, customerId: a.customer_id, currency: a.currency, asOf: day, dailyCsv: d, campaignsCsv: camps }, cfg);
      rules.markOngoing([r], prev);
      prev = rules.flagKeys([r]);
      rows.push({ day: day, account: a.name, status: r.status, newRed: r.newRed,
        flags: r.flags.map(function (f) { return f.level + ' ' + f.rule + (f.ongoing ? ' ongoing' : ' new') + ' | ' + f.scope + ' | ' + f.why; }) });
    }
    process.stderr.write('.');
  }
  fs.mkdirSync(OUT, { recursive: true });
  var file = path.join(OUT, 'backtest_' + from + '_to_' + to + '.json');
  fs.writeFileSync(file, JSON.stringify(rows, null, 1));
  var by = {}; rows.forEach(function (r) { by[r.status] = (by[r.status] || 0) + 1; });
  console.log('\nAccount-days: ' + rows.length + ' | RED ' + (by.RED || 0) + ' (new RED ' + rows.filter(function (r) { return r.newRed; }).length + ') | AMBER ' + (by.AMBER || 0) + ' | OK ' + (by.OK || 0));
  console.log('Saved: ' + file);
}

(async function () {
  if (arg('--backtest')) return backtest(arg('--backtest'), process.argv[process.argv.indexOf('--backtest') + 2]);
  return daily(arg('--date'));
})().catch(function (e) { console.error('Watchdog failed: ' + e.message); process.exit(1); });

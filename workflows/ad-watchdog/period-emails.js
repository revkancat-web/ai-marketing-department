// Two owner-only emails: last 7 days vs previous 7 (totals), and last 2 vs previous 2 (one column per date).
//   node period-emails.js         -> self-check + live preview into output/ (sends nothing)
// make-live.py puts the code above the "runner" line, with rules.js, into the n8n Code node.
// Read-only GETs on the local app.
function sumDays(rows, days) {
  const t = { Cost: 0, Clicks: 0, 'Impr.': 0, Conversions: 0, 'Phone calls': 0 };
  rows.filter(r => days.includes(r.Day)).forEach(r => Object.keys(t).forEach(k => { t[k] += Number(r[k] || 0); }));
  return t;
}
const METRICS = [
  ['Spend', t => t.Cost, 2], ['Clicks', t => t.Clicks, 0], ['Impressions', t => t['Impr.'], 0],
  ['CTR %', t => t['Impr.'] ? 100 * t.Clicks / t['Impr.'] : null, 2], ['Avg CPC', t => t.Clicks ? t.Cost / t.Clicks : null, 2],
  ['Conversions', t => t.Conversions, 1], ['Cost / conv.', t => t.Conversions ? t.Cost / t.Conversions : null, 2],
  ['Phone calls', t => t['Phone calls'], 0]
];
const fmt = (v, d) => v == null ? '–' : v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
const change = (now, before) => now == null || !before ? '–' : (now >= before ? '+' : '') + Math.round(100 * (now - before) / before) + '%';
const escName = s => String(s).replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
const tableRow = (cells, tag) => '<tr>' + cells.map((c, i) => '<' + tag + ' style="border:1px solid #ccc;padding:3px 8px;text-align:' + (i ? 'right' : 'left') + '">' + c + '</' + tag + '>').join('') + '</tr>';

// days: 2*n consecutive dates, oldest first. perDay = each date in its own column.
function accountTable(rows, days, perDay) {
  const n = days.length / 2, prev = days.slice(0, n), cur = days.slice(n);
  const cols = perDay ? days.map(d => [d]) : [cur, prev];
  const head = ['Metric'].concat(perDay ? days.map(d => d.slice(5)) : ['Last ' + n + ' days', 'Previous ' + n + ' days'], perDay ? ['Last 2 vs prev 2'] : ['Change']);
  const body = METRICS.map(([label, f, d]) => tableRow([label].concat(cols.map(c => fmt(f(sumDays(rows, c)), d)), [change(f(sumDays(rows, cur)), f(sumDays(rows, prev)))]), 'td'));
  return '<table style="border-collapse:collapse;font:13px Arial">' + tableRow(head, 'th') + body.join('') + '</table>';
}

// RED / AMBER / OK for one account over n days. Conversions are judged only on 7 days, ending conversion_lag_days earlier.
function periodStatus(a, n, cfg) {
  const R = cfg.rules, P = cfg.period_rules, scale = (cfg.currency_scale || {})[a.currency] || 1;
  const sum = (end, len) => {
    const t = sumDays(a.rows, Array.from({ length: len }, (_, i) => addDays(end, -i)));
    return { cost: t.Cost, clicks: t.Clicks, impr: t['Impr.'], conv: t.Conversions };
  };
  const cur = sum(a.asOf, n), prev = sum(addDays(a.asOf, -n), n), flags = [];
  const flag = (level, why) => flags.push({ level, why });
  const up = (x, y) => Math.round(100 * (x / y - 1));
  // 2 days are compared with the same weekdays last week, so weekend ad schedules don't alarm.
  const normal = n === 2 ? sum(addDays(a.asOf, -7), n) : prev;
  if (normal.cost / n >= R.spend_stopped.min_baseline_daily_spend * scale && cur.cost < normal.cost * R.spend_stopped.below_pct_of_baseline / 100) flag('RED', 'spend almost stopped');
  if (cur.clicks >= P.min_clicks && prev.clicks >= P.min_clicks) {
    const cpc = up(cur.cost / cur.clicks, prev.cost / prev.clicks);
    if (cpc >= P.cpc_up_pct) flag('AMBER', 'avg CPC up ' + cpc + '%');
  }
  if (cur.impr >= R.ctr_drop.min_recent_impressions && prev.clicks >= R.ctr_drop.min_baseline_clicks &&
      cur.clicks / cur.impr < prev.clicks / prev.impr * R.ctr_drop.below_pct_of_baseline / 100) flag('AMBER', 'CTR down ' + -up(cur.clicks / cur.impr, prev.clicks / prev.impr) + '%');
  if (n === 7) {
    const end = addDays(a.asOf, -cfg.conversion_lag_days), c = sum(end, n), b = sum(addDays(end, -n), n);
    const target = ((cfg.accounts || {})[a.name] || {}).target_cpa, enough = c.cost >= R.cpa_up.min_recent_spend * scale;
    if (b.conv >= R.zero_conv.min_baseline_conv && c.conv === 0 && c.cost >= R.zero_conv.min_recent_spend * scale && Math.exp(-c.cost * b.conv / b.cost) < R.zero_conv.max_p) flag('RED', 'no conversions');
    else if (enough && c.conv > 0 && b.conv >= R.cpa_up.min_baseline_conv_account) {
      const k = cpaCheck(c, { cpa: b.cost / b.conv }, R.cpa_up);
      if (k.level) flag(k.level, 'cost per conversion up ' + k.up + '%');
    }
    if (enough && target && c.conv > 0) {
      const over = up(c.cost / c.conv, target);
      if (over >= R.target_cpa.amber_pct) flag(over >= R.target_cpa.red_pct ? 'RED' : 'AMBER', 'cost per conversion ' + over + '% over target');
    }
  }
  const status = flags.some(f => f.level === 'RED') ? 'RED' : flags.length ? 'AMBER' : 'OK';
  return { status, why: flags.map(f => f.why).join('; ') || 'no issues found' };
}

const COLOUR = { RED: '#c62828', AMBER: '#b26a00', 'NOT READ': '#555', OK: '#2e7d32' };
const ORDER = Object.keys(COLOUR);

function buildEmail(accounts, n, runDate, cfg) {
  const counts = {};
  const parts = accounts.map(a => {
    if (a.error) { counts['NOT READ'] = (counts['NOT READ'] || 0) + 1; return { status: 'NOT READ', html: '<p style="font:13px Arial;color:#b00">NOT READ · ' + escName(a.name) + ': could not be read.</p>' }; }
    const days = Array.from({ length: 2 * n }, (_, i) => addDays(a.asOf, i - 2 * n + 1));
    if (!sumDays(a.rows, days).Cost) return '';
    const s = periodStatus(a, n, cfg);
    counts[s.status] = (counts[s.status] || 0) + 1;
    return { status: s.status, html: '<h3 style="font:bold 15px Arial;margin:18px 0 4px"><span style="color:' + COLOUR[s.status] + '">' + s.status + '</span> · ' + escName(a.name) + ' (' + a.currency + ') · ' + days[0] + ' to ' + a.asOf + '</h3>' + '<p style="font:13px Arial;margin:0 0 4px">' + s.why + '</p>' + accountTable(a.rows, days, n === 2) };
  }).filter(Boolean).sort((x, y) => ORDER.indexOf(x.status) - ORDER.indexOf(y.status));
  const summary = ORDER.filter(k => counts[k]).map(k => counts[k] + ' ' + k).join(', ');
  return {
    subject: 'Google Ads: last ' + n + ' days vs previous ' + n + ' (' + runDate + ')' + (summary ? ' - ' + summary : ''),
    html: '<p style="font:13px Arial">Google Ads figures, each account in its own time zone, complete days only. The latest 2–3 days usually ' +
      'under-report conversions. "Conversions" = each account\'s primary actions (Example Shop includes cart and checkout events).</p>' +
      '<p style="font:13px Arial">' + (n === 7 ? '7-day status: conversions are judged on 7 days ending ' + cfg.conversion_lag_days + ' days earlier, because they report late.' : '2-day status: spend, CPC and CTR only; conversions this recent are incomplete.') + ' It can differ from the daily watchdog, which uses other windows.</p>' +
      (parts.map(p => p.html).join('') || '<p>No account had spend.</p>')
  };
}

async function collect(get, cfg) {
  const base = '/api/google-ads/';
  const accts = JSON.parse(await get(base + 'accounts?connection_id=' + cfg.connection_id)).accounts
    .filter(a => !a.manager && !a.test_account && a.status === 'ENABLED' && cfg.exclude_account_names.indexOf(a.name) < 0);
  if (!accts.length) throw new Error('The app returned no accounts.');
  const out = [], queue = accts.slice();
  await Promise.all(Array.from({ length: cfg.parallel_accounts || 4 }, async () => {
    for (let a; (a = queue.shift());) {
      const asOf = lastCompleteDay(a.time_zone);
      try {
        const csv = await get(base + 'report.csv?connection_id=' + cfg.connection_id + '&customer_id=' + a.customer_id +
          '&kind=daily&start=' + addDays(asOf, -15) + '&end=' + asOf);
        out.push({ name: a.name, currency: a.currency, asOf, rows: parseReport(csv, 'Day') });
      } catch (e) { out.push({ name: a.name, error: true }); } // one bad account must not stop the email
    }
  }));
  if (out.length && out.every(a => a.error)) throw new Error('No account could be read.'); // fail, so it is retried
  return out.sort((x, y) => x.name.localeCompare(y.name));
}

// ---- runner (local preview only)
const fs = require('fs'), path = require('path'), assert = require('assert');
const rules = require('./rules.js'), cfg = require('./config.json');
Object.assign(globalThis, { cpaCheck: rules.cpaCheck, addDays: rules.addDays, lastCompleteDay: rules.lastCompleteDay, parseReport: rules.parseReport });
const check = accountTable([{ Day: 'd1', Cost: '10' }, { Day: 'd3', Cost: '15' }, { Day: 'd4', Cost: '5' }], ['d1', 'd2', 'd3', 'd4'], false);
assert(check.includes('>20.00<') && check.includes('>10.00<') && check.includes('>+100%<'), 'period maths');

const days = (cost, conv) => Array.from({ length: 16 }, (_, i) => ({ Day: rules.addDays('2026-01-16', -i), Cost: cost(i), Clicks: '40', 'Impr.': '1000', Conversions: conv(i) }));
const st = (rows, n) => periodStatus({ name: 'x', currency: 'USD', asOf: '2026-01-16', rows }, n, cfg).status;
assert.strictEqual(st(days(() => '100', () => '2'), 7), 'OK');
assert.strictEqual(st(days(() => '100', i => i < 9 ? '0' : '2'), 7), 'RED', 'no conversions');
assert.strictEqual(st(days(() => '100', i => i < 2 ? '0' : '2'), 7), 'OK', 'late conversions ignored');
assert.strictEqual(st(days(i => i < 2 ? '0' : '100', () => '2'), 2), 'RED', 'spend stopped');
const get = async p => { const r = await fetch(cfg.app_base_url + p, { headers: { 'x-mmi-request': '1' } }); if (!r.ok) throw new Error(r.status + ' ' + p); return r.text(); };
collect(get, cfg).then(accounts => {
  const runDate = rules.lastCompleteDay('Asia/Kolkata');
  for (const n of [7, 2]) {
    const mail = buildEmail(accounts, n, runDate, cfg), file = path.join(__dirname, 'output', runDate + '_' + n + 'day.html');
    fs.writeFileSync(file, '<!doctype html><meta charset="utf-8"><title>' + mail.subject + '</title>' + mail.html);
    console.log(file, (mail.html.match(/<h3/g) || []).length + ' accounts, errors ' + accounts.filter(a => a.error).length);
  }
}).catch(e => { console.error(e.message); process.exit(1); });

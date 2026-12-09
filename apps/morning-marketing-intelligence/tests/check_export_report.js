// node tests/check_export_report.js — made-up data, no network.
const assert = require('assert');
const { buildReport } = require('../frontend/static/export.js');

const day = (d, over) => ({ day: d, campaign: 'Search', cost: 10, clicks: 5, impr: 100, conv: 1, calls: 2, currency: 'USD', ...over });
const base = {
  account: 'Test <Account>', currency: 'USD', start: '2026-11-01', end: '2026-11-07', prevStart: '2026-10-25', prevEnd: '2026-10-31',
  partial: false, daily: [day('2026-11-01', { calls: 20 }), day('2026-11-02', { campaign: 'Empty', conv: 0, calls: 0 })],
  dailyBefore: [day('2026-10-25', { calls: 40, conv: 4 })],
  terms: [{ term: '<img src=x onerror=1>', clicks: 3, cost: 4, conv: 2 }, { term: 'waste', clicks: 2, cost: 9, conv: 0 }],
  calls: ['Received', 'Missed'], callsBefore: [], organic: null, ranking: null, missing: ['Search Console: no property chosen.'], readOn: '9 Dec 2026',
};

const html = buildReport(base);
assert(!/NaN|undefined|Infinity|\[object/.test(html), 'bad value in report');
assert(!html.includes('<img') && !html.includes('<Account>'), 'untrusted text must be escaped');
assert(html.includes('Act now'), 'calls down 50% is flagged');
assert(html.includes('Calls down 50%'));
assert(html.includes('&quot;Empty&quot; spent $10 with no conversions'));
assert(html.includes('Part 1: Paid') && html.includes('Not in this report'));

const empty = buildReport({ ...base, daily: [], dailyBefore: [], terms: [], calls: null, callsBefore: null });
assert(!/NaN|undefined|Infinity/.test(empty), 'an account with no data still renders');

const full = buildReport({
  ...base,
  organic: { site: 'sc-domain:example.com', start: '2026-11-01', end: '2026-11-07', now: { clicks: 10, impressions: 100, ctr: 0.1, position: 5 },
    prev: { clicks: 0, impressions: 0, ctr: 0, position: 0 }, queries: [{ key: 'q', clicks: 3, impressions: 9, ctr: 0.3, position: 2 }], pages: [] },
  ranking: { project: 'Example', engines: [{ engine: 'Google', keywords: [{ keyword: 'a', now: null, now_date: 'x', before: 3, before_date: 'x' }] }] },
  missing: [],
});
assert(!/NaN|undefined|Infinity/.test(full) && full.includes('Keyword rankings') && full.includes('not found'));
// Internal gets the 7-day actions; client gets the same figures with no advice, status chips or warning colours.
const inside = buildReport({ ...base, audience: 'internal' }), outside = buildReport({ ...base, audience: 'client' });
assert(inside.includes('next 7 days') && inside.includes('Act now') && inside.includes('do not forward'));
for (const word of ['next 7 days', 'Act now', '▲ Watch', '✓ Steady', 'terms to review', 'do not forward', 'Not in this report', '<th>Status', '#c0392b;font-weight']) {
  assert(!outside.includes(word), 'client file must not contain: ' + word);
}
const figures = (h) => [...h.matchAll(/<div class="value">([^<]*)</g)].map((m) => m[1]).join();
assert.strictEqual(figures(inside), figures(outside), 'same figures in both versions');

// Organic figures carry their own dates, not the paid ones.
const shifted = buildReport({ ...base, organic: { site: 'x', start: '2026-10-31', end: '2026-11-06', now: { clicks: 5, impressions: 50, ctr: 0.1, position: 5 },
  prev: { clicks: 4, impressions: 40, ctr: 0.1, position: 6 }, queries: [], pages: [] } });
assert(shifted.includes('24–30 Oct: 4'), 'organic previous period label');

const { period } = require('../scripts/scheduled_reports.js');
const on = (kind, y, m, d) => { const p = period(kind, new Date(y, m - 1, d, 18)); return [p.start, p.end].join(' '); };
assert.strictEqual(on('weekly', 2026, 12, 14), '2026-12-07 2026-12-13'); // Monday run
assert.strictEqual(on('weekly', 2026, 12, 13), '2026-11-30 2026-12-06'); // Sunday: that week is not over
assert.strictEqual(on('monthly', 2027, 1, 1), '2026-12-01 2026-12-31');
assert.strictEqual(on('monthly', 2026, 12, 9), '2026-11-01 2026-11-30');
console.log('export report checks passed');

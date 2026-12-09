// Generates a fully synthetic demo for the Performance Monitoring page: invented clients, seeded random numbers.
// No real account, site, query or figure is used. Run: node make_demo_data.js  ->  ../demo/ (open ../demo/index.html)
const fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..'), OUT = path.join(ROOT, 'demo');
fs.mkdirSync(OUT, { recursive: true });

// --- seeded random numbers (mulberry32): same demo every run
let seed = 20261208;
const R = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const rand = (a, b) => a + (b - a) * R();
const around = (v, pct) => v * (1 + (R() * 2 - 1) * pct);
const r2 = (v) => Math.round(v * 100) / 100, r1 = (v) => Math.round(v * 10) / 10, r3 = (v) => Math.round(v * 1000) / 1000;

// --- dates
const END = '2026-12-08', START = '2025-12-09';          // Ads and GA4 daily range
const GSC_START = '2026-09-08', GSC_END = '2026-12-06';  // Search Console runs behind
const SE_START = '2026-10-10', SE_END = '2026-12-08';
const add = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
const span = (a, b) => { const o = []; for (let d = a; d <= b; d = add(d, 1)) o.push(d); return o; };
const weekday = (d) => new Date(d + 'T00:00:00Z').getUTCDay();
const DOW = [0.8, 1.0, 1.08, 1.1, 1.05, 0.95, 0.75];

// --- invented clients. kind drives the conversion names; story creates something to look at on each screen.
const CLIENTS = [
  { name: 'Acme Plumbing', domain: 'acmeplumbing.test', cur: 'USD', kind: 'local', spend: 150, cpc: 3.2, ctr: 0.07, cvr: 0.085, callRate: 0.035, story: 'steady', ga: true, gsc: true, se: true },
  { name: 'Northwind Dental', domain: 'northwinddental.test', cur: 'USD', kind: 'local', spend: 210, cpc: 4.6, ctr: 0.06, cvr: 0.07, callRate: 0.04, story: 'calls-down', ga: true, gsc: true, se: true },
  { name: 'Bluebird Bakery', domain: 'bluebirdbakery.test', cur: 'USD', kind: 'shop', spend: 95, cpc: 0.9, ctr: 0.035, cvr: 0.03, callRate: 0, story: 'tracking-break', ga: true, gsc: true, se: true },
  { name: 'Harbor Outfitters', domain: 'harboroutfitters.test', cur: 'USD', kind: 'shop', spend: 320, cpc: 0.75, ctr: 0.028, cvr: 0.022, callRate: 0, story: 'growth', ga: true, gsc: true, se: false },
  { name: 'Summit Solar Pros', domain: 'summitsolarpros.test', cur: 'USD', kind: 'leads', spend: 480, cpc: 7.8, ctr: 0.045, cvr: 0.05, callRate: 0.012, story: 'cpa-up', ga: true, gsc: true, se: true },
  { name: 'Lotus Yoga Studio', domain: 'lotusyogastudio.test', cur: 'INR', kind: 'leads', spend: 7600, cpc: 28, ctr: 0.05, cvr: 0.06, callRate: 0.01, story: 'steady', ga: false, gsc: true, se: false },
  { name: 'Maple Legal Group', domain: 'maplelegal.test', cur: 'USD', kind: 'leads', spend: 260, cpc: 9.5, ctr: 0.05, cvr: 0.045, callRate: 0.02, story: 'stopped', ga: false, gsc: false, se: true },
  { name: 'Paused Test Account', domain: null, cur: 'USD', kind: 'leads', spend: 0, cpc: 1, ctr: 0.05, cvr: 0.05, callRate: 0, story: 'none', ga: false, gsc: false, se: false },
];
const days = span(START, END);

// --- Google Ads daily rows: [date, cost, conversions, clicks, impressions, calls]
function trend(story, d) {
  if (story === 'calls-down') return { cost: 1, conv: d >= '2026-11-20' ? 0.5 : 1, calls: d >= '2026-11-20' ? 0.45 : 1 };
  if (story === 'tracking-break') return { cost: 1, conv: d >= '2026-11-27' ? 0 : 1, calls: 1 };
  if (story === 'growth') return { cost: 1 + 0.002 * Math.max(0, span(START, d).length - 250), conv: 1 + 0.0025 * Math.max(0, span(START, d).length - 250), calls: 1 };
  if (story === 'cpa-up') return { cost: 1.05, conv: d >= '2026-11-15' ? 0.65 : 1, calls: 1 };
  if (story === 'stopped') return { cost: d >= '2026-11-22' ? 0 : 1, conv: d >= '2026-11-22' ? 0 : 1, calls: d >= '2026-11-22' ? 0 : 1 };
  return { cost: 1, conv: 1, calls: 1 };
}
const DAILY_ACCOUNTS = {};
for (const c of CLIENTS) {
  const rows = [];
  if (c.spend > 0) for (const d of days) {
    const t = trend(c.story, d), w = DOW[weekday(d)];
    const cost = c.spend * w * t.cost * around(1, 0.15);
    const clicks = Math.round(cost / around(c.cpc, 0.1));
    const impr = Math.round(clicks / around(c.ctr, 0.1));
    const conv = r1(clicks * c.cvr * t.conv * around(1, 0.25));
    const calls = Math.round(clicks * c.callRate * t.calls * around(1, 0.3));
    if (cost > 0.5) rows.push([d, r2(cost), conv, clicks, impr, calls]);
  }
  DAILY_ACCOUNTS[c.name] = rows;
}
const sumAds = (name, [a, b]) => {
  const o = [0, 0, 0, 0, 0];
  for (const r of DAILY_ACCOUNTS[name]) if (r[0] >= a && r[0] <= b) for (let k = 0; k < 5; k++) o[k] += r[k + 1];
  return o.map(r2);
};
const length = ([a, b]) => span(a, b).length;
const prevOf = ([a, b]) => { const n = length([a, b]); return [add(a, -n), add(a, -1)]; };

const ACTIONS = {
  local: [['Calls from ads', 'Phone Call Lead', 0.30], ['Clicks to call', 'Contact', 0.2], ['Local actions - Directions', 'Get Directions', 0.4], ['Local actions - Website visits', 'Page View', 0.5], ['Store visits', 'Store Visit', 0.12]],
  shop: [['Purchase', 'Purchase', 0.25], ['Add to cart', 'Add To Cart', 0.9], ['Begin checkout', 'Begin Checkout', 0.45], ['Page view', 'Page View', 3.2]],
  leads: [['Submit lead form', 'Submit Lead Form', 0.45], ['Calls from ads', 'Phone Call Lead', 0.25], ['Page view', 'Page View', 1.6]],
};
const actionsFor = (c, conv) => (conv > 0 ? ACTIONS[c.kind].map(([n, cat, k]) => [n, cat, r1(conv * k * around(1, 0.1))]).sort((a, b) => b[2] - a[2]) : []);
const adsEntry = (c, range, withActions) => {
  const now = sumAds(c.name, range), before = sumAds(c.name, prevOf(range));
  return { name: c.name, cur: c.cur, now, before, actions: withActions ? actionsFor(c, now[1]) : [] };
};

// --- Search Console daily: site -> date -> [clicks, impressions, avg position]
const SITE = (c) => `https://${c.domain}/`;
const GSC_DAILY = {};
for (const c of CLIENTS.filter((x) => x.gsc)) {
  const base = c.spend > 0 ? Math.max(6, Math.round(Math.sqrt(c.spend * (c.cur === 'INR' ? 1 / 85 : 1)) * 2.2)) : 5;
  const s = {};
  for (const d of span(GSC_START, GSC_END)) {
    const clicks = Math.max(0, Math.round(base * DOW[weekday(d)] * around(1, 0.3)));
    s[d] = [clicks, Math.round(clicks * around(34, 0.25) + 20), r3(around(c.story === 'calls-down' ? 14 : 11, 0.25))];
  }
  GSC_DAILY[SITE(c)] = s;
}
const gscSum = (site, [a, b]) => {
  let c = 0, i = 0, w = 0;
  for (const d of Object.keys(GSC_DAILY[site])) if (d >= a && d <= b) { const x = GSC_DAILY[site][d]; c += x[0]; i += x[1]; w += x[1] * x[2]; }
  return [c, i, i ? r3(c / i) : 0, i ? r3(w / i) : 0];
};
const QUERIES = {
  local: ['emergency service near me', 'same day appointment', 'best {biz} in town', 'affordable {biz}', '{biz} reviews', '{biz} open now', 'how much does {biz} cost', '{biz} close by', 'book {biz} online', '24 hour {biz}', '{biz} prices', 'family {biz}'],
  shop: ['{biz} online', 'buy {biz} gifts', '{biz} sale', 'best {biz} close by', '{biz} gift card', '{biz} delivery', 'cheap {biz}', 'new {biz} arrivals', '{biz} discount code', '{biz} reviews', 'local {biz} shop', '{biz} catalogue'],
  leads: ['free quote {biz}', '{biz} cost', 'best {biz} company', '{biz} close by', 'is {biz} worth it', '{biz} consultation', '{biz} financing', '{biz} reviews', 'how to choose {biz}', '{biz} packages', 'trusted {biz}', '{biz} contact'],
};
const BIZ = { 'Acme Plumbing': 'plumber', 'Northwind Dental': 'dentist', 'Bluebird Bakery': 'bakery', 'Harbor Outfitters': 'outdoor gear', 'Summit Solar Pros': 'solar installer', 'Lotus Yoga Studio': 'yoga classes', 'Maple Legal Group': 'attorney' };
const PAGES = ['/', '/services/', '/about/', '/contact/', '/pricing/', '/blog/getting-started/', '/locations/', '/faq/'];
const shares = (n) => { const w = Array.from({ length: n }, (_, i) => Math.pow(0.72, i) * around(1, 0.25)); const s = w.reduce((a, b) => a + b, 0); return w.map((v) => v / s); };
function gscEntry(c, range, prevRange) {
  const site = SITE(c);
  if (!range) return { name: site, now: null, prev: null, error: 'Search Console is loaded for the 7, 14, 30-day and monthly presets only.' };
  const now = gscSum(site, range), prev = gscSum(site, prevRange);
  const qs = QUERIES[c.kind].map((q) => q.replace('{biz}', BIZ[c.name])), sh = shares(qs.length), ph = shares(PAGES.length);
  const query = qs.map((q, i) => { const cl = Math.round(now[0] * sh[i]), im = Math.max(cl, Math.round(now[1] * sh[i] * around(1.3, 0.3))); return [q, cl, im, im ? r3(cl / im) : 0, r3(around(2 + i * 3.1, 0.3))]; })
    .sort((a, b) => b[1] - a[1] || b[2] - a[2]).slice(0, 8);
  const page = PAGES.map((p, i) => { const cl = Math.round(now[0] * ph[i]), im = Math.max(cl, Math.round(now[1] * ph[i])); return [site.slice(0, -1) + p, cl, im, im ? r3(cl / im) : 0, r3(around(5 + i * 2.5, 0.3))]; })
    .sort((a, b) => b[1] - a[1]).slice(0, 8);
  return { name: site, now, prev, query, page };
}

// --- GA4 sessions per day (Ads/GA4 range) and per-period tables
const GA_NAME = (c) => `${c.name} · ${SITE(c)}`;
const GA_DAILY = {};
for (const c of CLIENTS.filter((x) => x.ga)) {
  const base = Math.max(40, Math.round((c.spend * (c.cur === 'INR' ? 1 / 85 : 1)) * 1.6));
  const s = {};
  for (const d of days) s[d] = Math.max(5, Math.round(base * DOW[weekday(d)] * around(1, 0.25) * (c.story === 'growth' ? 1 + 0.002 * span(START, d).length : 1)));
  GA_DAILY[GA_NAME(c)] = s;
}
const gaSum = (n, [a, b]) => Object.keys(GA_DAILY[n]).reduce((t, d) => t + (d >= a && d <= b ? GA_DAILY[n][d] : 0), 0);
const table = (title, metrics, names, total, extra) => {
  const sh = shares(names.length);
  return { title, metrics, rows: names.map((nm, i) => { const s = Math.round(total * sh[i]); return [nm, ...extra(s, i)]; }) };
};
const std = (s, i) => [s, Math.round(s * 0.93), r3(Math.min(0.95, 0.35 + 0.1 * (3 - Math.min(i, 3)) + R() * 0.1)), Math.round(s * 0.03 * R())];
function gaEntry(c, range) {
  const n = GA_NAME(c), sessions = gaSum(n, range), p = prevOf(range), prevS = gaSum(n, p);
  const tot = (s) => ({ sessions: s, totalUsers: Math.round(s * 0.93), newUsers: Math.round(s * 0.78), engagementRate: r3(around(0.58, 0.1)), keyEvents: Math.round(s * 0.035 * around(1, 0.3)) });
  const M = ['sessions', 'totalUsers', 'engagementRate', 'keyEvents'];
  const channels = ['Organic Search', 'Direct', 'Paid Search', 'Referral', 'Organic Social', 'Email'];
  const views = {
    overview: [table('Channels', M, channels, sessions, std), table('Landing pages', M, PAGES.slice(0, 6), sessions, std)],
    traffic: [table('Channel group', M, channels, sessions, std), table('Source / medium', M, ['google / organic', '(direct) / (none)', 'google / cpc', 'newsletter / email', 'facebook / social'], sessions, std)],
    ads: [table('Campaign', M, ['Search - Services', 'Search - Brand', 'PMax - All products'], Math.round(sessions * 0.3), std), table('Ad group', M, ['Core services', 'Brand terms', 'Offers'], Math.round(sessions * 0.3), std)],
    keywords: [table('Keyword you bid on', M, ['(not set)', ...QUERIES[c.kind].slice(0, 4).map((q) => q.replace('{biz}', BIZ[c.name]))], Math.round(sessions * 0.3), std)],
    utm: [table('Source / medium / campaign', M, ['google · organic · (organic)', 'google · cpc · spring-offer', 'newsletter · email · monthly', '(direct) · (none) · (not set)'], sessions, std)],
    events: [table('Event name', ['eventCount', 'totalUsers', 'keyEvents'], ['page_view', 'session_start', 'first_visit', 'user_engagement', 'scroll', 'click', 'form_submit'], sessions * 2.4, (s, i) => [s, Math.round(s * 0.5), i === 6 ? Math.round(s * 0.5) : 0])],
    geo: [table('Country', M, ['United States', 'Canada', 'United Kingdom', 'India', 'Germany'], sessions, std)],
    pages: [table('Page path', ['screenPageViews', 'totalUsers', 'keyEvents'], PAGES, sessions * 1.4, (s) => [s, Math.round(s * 0.7), Math.round(s * 0.02 * R())])],
  };
  return { name: n, views, totals: tot(sessions), previous: tot(prevS) };
}

// --- SE Ranking: project -> engines -> words and daily positions (0 = not found, -1 = not checked)
const SE_WORDS = (c) => [...QUERIES[c.kind].slice(0, 10), `${BIZ[c.name]} ${c.domain.split('.')[0].slice(0, 4)}`].map((q, i) => [q.replace('{biz}', BIZ[c.name]), Math.round(around(900 - i * 70, 0.3) / 10) * 10]);
const SE = {};
for (const c of CLIENTS.filter((x) => x.se)) {
  SE[c.name] = ['United States', 'Local'].slice(0, c.story === 'steady' ? 2 : 1).map((engine) => {
    const words = SE_WORDS(c), pos = words.map((_, i) => Math.max(1, Math.round(around(4 + i * 3.5, 0.4))));
    const dayMap = {};
    for (const d of span(SE_START, SE_END)) {
      dayMap[d] = pos.map((p, i) => {
        pos[i] = Math.min(60, Math.max(1, Math.round(p + (R() - 0.5) * 2 + (c.story === 'cpa-up' && d > '2026-11-20' ? 0.3 : 0))));
        return R() < 0.03 ? -1 : (i === 9 && R() < 0.2 ? 0 : pos[i]);
      });
    }
    return { engine, words, days: dayMap };
  });
}
function seEntry(name, [a, b]) {
  const clamp = (d) => (d < SE_START ? SE_START : d > SE_END ? SE_END : d);
  const pos = (row, i) => (row && row[i] > 0 ? row[i] : null), checked = (row, i) => (row && row[i] >= 0 ? 1 : 0);
  return { name, engines: SE[name].map((e) => { const x = e.days[clamp(a)], y = e.days[clamp(b)];
    return { engine: e.engine, rows: e.words.map(([kw, vol], i) => [kw, pos(y, i), pos(x, i), checked(y, i), checked(x, i), vol]) }; }) };
}

// --- periods, as the page expects them
const defs = [
  ['7', 'Last 7 days', [add(END, -6), END], null, [add(GSC_END, -6), GSC_END], true],
  ['14', 'Last 14 days', [add(END, -13), END], null, [add(GSC_END, -13), GSC_END], true],
  ['30', 'Last 30 days', [add(END, -29), END], null, [add(GSC_END, -29), GSC_END], false],
  ['nov', 'November 2026', ['2026-11-01', '2026-11-30'], null, ['2026-11-01', '2026-11-30'], true],
  ['today', 'Today so far (8 Dec, US)', [END, END], true, null, true],
  ['yesterday', 'Yesterday (7 Dec, US)', [add(END, -1), add(END, -1)], false, null, true],
  ['thisweek', null, ['2026-12-06', END], null, ['2026-12-06', '2026-12-06'], false],
  ['lastweek', null, ['2026-11-29', '2026-12-05'], null, ['2026-11-29', '2026-12-05'], false],
  ['thismonth', null, ['2026-12-01', END], null, ['2026-12-01', GSC_END], false],
];
const PERIODS = {};
for (const [key, label, dates, partial, g, withAds] of defs) {
  const p = {};
  if (label) p.label = label;
  if (partial !== null) p.partial = partial;
  p.dates = dates;
  if (label) p.prev = prevOf(dates);
  p.gscDates = g;
  if (withAds && key !== '30') p.ads = CLIENTS.map((c) => adsEntry(c, dates, key !== 'today' && key !== 'yesterday'));
  const gp = g ? prevOf(g) : null;
  p.gsc = CLIENTS.filter((c) => c.gsc).map((c) => gscEntry(c, g, gp));
  const ga = g || dates;
  p.ga4 = CLIENTS.filter((c) => c.ga).map((c) => gaEntry(c, dates));
  p.se = Object.keys(SE).map((n) => seEntry(n, dates));
  PERIODS[key] = p;
}
const ACCOUNTS = CLIENTS.map((c) => adsEntry(c, PERIODS['30'].dates, true));

// --- Google Ads sections (fixed 30 days)
const SEC_START = add(END, -29);
const CAMPS = ['Search - Services', 'Search - Brand', 'PMax - All products'];
const SECTIONDATA = { start: SEC_START, end: END, accounts: {} };
for (const c of CLIENTS.filter((x) => x.spend > 0)) {
  const a = adsEntry(c, [SEC_START, END], true);
  const terms = QUERIES[c.kind].map((q) => q.replace('{biz}', BIZ[c.name]));
  const st = terms.map((t, i) => [t, CAMPS[i % 2], i % 2 ? 'Brand terms' : 'Core services', String(Math.round(40 / (i + 1))), String(r2(a.now[0] / 30 / (i + 2))), i % 3 ? 'None' : 'Added']);
  const ca = ACTIONS[c.kind].map(([n, cat], i) => [n, i < 2 ? 'Primary action' : 'Secondary action', i === 0 ? 'Website' : 'Google Hosted', i === 0 ? 'One' : 'Every', cat, 'Enabled', String(r1(a.now[1] * ACTIONS[c.kind][i][2]))]);
  const ch = [['2026-12-07 09:14:02', 'Campaign Budget', 'Update', CAMPS[0], 'amount_micros', 'budget: 40.0', 'budget: 45.0', 'Google Ads UI'], ['2026-12-03 15:40:11', 'Campaign Criterion', 'Create', CAMPS[0], 'negative keyword', '', 'free', 'Google Ads UI'],
    ['2026-11-28 11:02:45', 'Campaign', 'Update', CAMPS[1], 'status', 'PAUSED', 'ENABLED', 'Google Ads UI'], ['2026-11-20 08:30:00', 'Campaign', 'Update', CAMPS[2], 'bidding strategy', 'Maximize conversions', 'Target CPA', 'Google Ads UI']];
  const cm = CAMPS.map((n, i) => [n, 'Enabled', String(r2(a.now[0] / 30 / 2.2)), 'Daily', String(r2(a.now[0] * [0.55, 0.15, 0.3][i])), String(r1(a.now[1] * [0.5, 0.2, 0.3][i])), `${Math.round(rand(5, 40))}.0%`]);
  const cs = CAMPS.map((n, i) => [n, i === 2 ? 'Performance Max' : 'Search', 'Enabled', i === 2 ? 'Maximize conversion value' : 'Target CPA', i === 2 ? '' : String(r2(a.now[0] / Math.max(1, a.now[1]))), 'No', i === 2 ? 'Yes' : 'No', 'Yes']);
  const wrap = (head, rows) => ({ total: rows.length, head, rows });
  SECTIONDATA.accounts[c.name] = {
    search_terms: wrap(['Search term', 'Campaign', 'Ad group', 'Clicks', 'Cost', 'Added/Excluded'], st),
    conversion_actions: wrap(['Conversion action', 'Action optimization', 'Conversion source', 'Count', 'Category', 'Status', 'Conversions'], ca),
    changes: wrap(['Change time', 'Resource type', 'Operation', 'Campaign', 'Changed fields', 'Before', 'After', 'Tool'], ch),
    campaigns: wrap(['Campaign', 'Campaign status', 'Budget', 'Budget type', 'Cost', 'Conversions', 'Search lost IS (budget)'], cm),
    campaign_settings: wrap(['Campaign', 'Campaign type', 'Campaign status', 'Bidding strategy', 'Target CPA', 'Search partners', 'Display network', 'Auto-tagging'], cs),
  };
}

// --- write the data files, then a demo copy of the page that uses them
const js = (name, v) => `const ${name} = ${JSON.stringify(v)};\n`;
const DAILY = { from: START, to: END, accounts: DAILY_ACCOUNTS };
const DAILY2 = { ga4: { from: START, to: END, properties: GA_DAILY }, gsc: { from: GSC_START, to: GSC_END, failed: 0, sites: GSC_DAILY }, se: { from: SE_START, to: SE_END, failed: 0, projects: SE } };
fs.writeFileSync(path.join(OUT, 'data.js'), js('PERIODS', PERIODS));
fs.writeFileSync(path.join(OUT, 'daily.js'), js('DAILY', DAILY));
fs.writeFileSync(path.join(OUT, 'daily2.js'), js('DAILY2', DAILY2));
fs.writeFileSync(path.join(OUT, 'sections.js'), js('SECTIONDATA', SECTIONDATA));

let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const swap = (from, to) => { if (!html.includes(from)) throw new Error('template changed: ' + from.slice(0, 40)); html = html.replace(from, () => to); };
swap(/let ACCOUNTS = \[\];[^\n]*/.exec(html)[0], 'let ACCOUNTS = ' + JSON.stringify(ACCOUNTS) + ';');
swap('<div id="live"', '<div style="background:#b42318;color:#fff;padding:8px 12px;border-radius:10px;font-weight:700;margin-bottom:8px">DEMO DATA: invented clients and figures. Nothing here is real.</div>\n<div id="live"');
swap('year: "numeric", timeZone: "UTC" }) };', 'year: "numeric", timeZone: "UTC" }) + " (DEMO DATA, not real figures)" };');
html = html.replace(/<title>[^<]*<\/title>/, '<title>Performance Monitoring (DEMO DATA)</title>');
fs.writeFileSync(path.join(OUT, 'index.html'), html);
for (const f of ['report.js', 'rules.js']) fs.copyFileSync(path.join(ROOT, f), path.join(OUT, f));
fs.writeFileSync(path.join(OUT, 'site-match.js'), fs.readFileSync(path.join(ROOT, 'site-match.js'), 'utf8'));
console.log('demo written to', OUT, 'clients:', CLIENTS.length);

// Workspace modules. Each one analyses an export file the user picks. Files are read inside
// this browser tab only: nothing is uploaded and nothing here talks to an ad platform.
(function () {
  'use strict';

  // ------------------------------------------------------------------ columns
  const ALIASES = {
    term: ['searchterm', 'searchquery', 'query'],
    campaign: ['campaign', 'campaignname'],
    adGroup: ['adgroup', 'adgroupname'],
    keyword: ['keyword', 'keywordtext', 'searchkeyword'],
    matchType: ['matchtype', 'keywordmatchtype'],
    cost: ['cost', 'spend', 'amountspent'],
    clicks: ['clicks'],
    impr: ['impr', 'impressions'],
    conv: ['conversions', 'conv'],
    value: ['conversionvalue', 'convvalue', 'revenue'],
    currency: ['currencycode', 'currency'],
    budget: ['budget', 'dailybudget'],
    budgetType: ['budgettype'],
    budgetName: ['budgetname', 'sharedbudget'],
    lostBudget: ['searchlostisbudget', 'lostisbudget'],
    day: ['day', 'date'],
    status: ['status', 'keywordstatus', 'adstatus', 'campaignstatus'],
    qs: ['qualityscore', 'qualscore'],
    finalUrl: ['finalurl', 'finalurls'],
    adStrength: ['adstrength'],
    approval: ['approvalstatus', 'policystatus'],
    action: ['conversionaction', 'conversionactionname', 'conversionname', 'name'],
    optimization: ['actionoptimization', 'optimization'],
    source: ['conversionsource', 'source'],
    count: ['count', 'countingtype'],
    category: ['category', 'conversioncategory', 'goal', 'conversiongoal'],
    trackStatus: ['trackingstatus', 'status'],
    client: ['client', 'clientname', 'account', 'accountname'],
    platform: ['platform', 'channel'],
    owner: ['owner', 'accountmanager', 'manager'],
    monthlyBudget: ['monthlybudget', 'budget'],
    spendToDate: ['spendtodate', 'spendmtd', 'spend', 'cost'],
    targetCpa: ['targetcpa', 'tcpa'],
    customerId: ['customerid', 'cid', 'accountid', 'googleadsid'],
    phoneCalls: ['phonecalls', 'calls'],
    termStatus: ['addedexcluded'],
    changeTime: ['changetime', 'dateandtime', 'datetime'],
    resourceType: ['resourcetype', 'item'],
    operation: ['operation'],
    campaignId: ['campaignid'],
    changedFields: ['changedfields'],
    before: ['before', 'oldvalue'],
    after: ['after', 'newvalue'],
    user: ['changedby', 'user'],
    tool: ['tool', 'clienttype'],
    // Auction Insights export (Google Ads UI › Auction insights › Download)
    auDomain: ['displayurldomain', 'domain'],
    auIS: ['impressionshare', 'searchimprshare', 'imprshare'],
    auOverlap: ['overlaprate'],
    auAbove: ['positionaboverate'],
    auTop: ['topofpagerate'],
    auAbsTop: ['abstopofpagerate', 'absolutetopofpagerate', 'abstopofpage'],
    auOutrank: ['outrankingshare'],
    auPeriod: ['week', 'month', 'quarter', 'day']
  };
  const LABELS = {
    term: 'Search term', campaign: 'Campaign', adGroup: 'Ad group', keyword: 'Keyword', matchType: 'Match type',
    cost: 'Cost', clicks: 'Clicks', impr: 'Impr.', conv: 'Conversions', value: 'Conv. value', currency: 'Currency code',
    budget: 'Budget', budgetType: 'Budget type', budgetName: 'Budget name', lostBudget: 'Search lost IS (budget)',
    day: 'Day', status: 'Status', qs: 'Quality Score', finalUrl: 'Final URL', adStrength: 'Ad strength',
    approval: 'Approval status', action: 'Conversion action', optimization: 'Action optimization',
    source: 'Conversion source', count: 'Count', category: 'Category', trackStatus: 'Tracking status',
    client: 'Client', platform: 'Platform', owner: 'Owner', monthlyBudget: 'Monthly budget',
    spendToDate: 'Spend to date', targetCpa: 'Target CPA', customerId: 'Customer ID', phoneCalls: 'Phone calls',
    termStatus: 'Added/Excluded', changeTime: 'Change time', resourceType: 'Resource type', operation: 'Operation',
    campaignId: 'Campaign ID', changedFields: 'Changed fields', before: 'Before', after: 'After', user: 'Changed by', tool: 'Tool',
    auDomain: 'Display URL domain', auIS: 'Impression share', auOverlap: 'Overlap rate', auAbove: 'Position above rate',
    auTop: 'Top of page rate', auAbsTop: 'Abs. top of page rate', auOutrank: 'Outranking share', auPeriod: 'Week / month'
  };
  const label = (f) => LABELS[f] || f;
  const dict = () => Object.create(null); // keys come from files: "constructor" must be safe

  // "Amount spent (INR)" -> "amountspent"; keeps "(budget)" in "Search lost IS (budget)".
  const norm = (s) => String(s).replace(/\([A-Z]{3}\)/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

  // ------------------------------------------------------------------ parsing
  function decode(buf) {
    const b = new Uint8Array(buf.slice(0, 2));
    const enc = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-8';
    return new TextDecoder(enc).decode(buf);
  }

  function parseDelimited(text, delim) {
    const rows = [];
    let row = [], cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quoted) {
        if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c;
      } else if (c === '"') quoted = true;
      else if (c === delim) { row.push(cell); cell = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && text[i + 1] === '\n') i++;
        row.push(cell); rows.push(row); row = []; cell = '';
      } else cell += c;
    }
    if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
    return rows;
  }

  // Handles 1,234.56 / 1,23,456.78 / 1.234,56 / 12,5 / 34.10% / "< 10%" / "--" (missing -> null).
  function num(v) {
    if (v == null) return null;
    let s = String(v).trim();
    if (!s || /^[-—–]+$/.test(s)) return null;
    const neg = /^[^\d]*[-−]/.test(s) || /^\(.*\)$/.test(s);
    s = s.replace(/[^\d.,]/g, '');
    if (!/\d/.test(s)) return null;
    const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
    if (lc > -1 && ld > -1) s = lc > ld ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else if (lc > -1) s = s.split(',').length > 2 || /,\d{3}$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.');
    else if (s.split('.').length > 2) s = s.replace(/\./g, '');
    const n = parseFloat(s);
    return isNaN(n) ? null : neg ? -n : n;
  }

  function mapColumns(cells, fields) {
    const n = cells.map(norm), map = {};
    fields.forEach((f) => {
      for (const a of ALIASES[f]) { const i = n.indexOf(a); if (i > -1) { map[f] = i; return; } }
    });
    return map;
  }

  function locate(rows, fields) {
    const all = fields.required.concat(fields.optional);
    let best = null;
    for (let i = 0; i < Math.min(rows.length, 40); i++) {
      const map = mapColumns(rows[i], all);
      const score = Object.keys(map).length + (fields.required.every((f) => f in map) ? 1000 : 0);
      if (!best || score > best.score) best = { index: i, map, score };
      if (score >= 1000) break;
    }
    return best;
  }

  // Finds the header row (exports put a title and date range above it), the delimiter
  // (comma, tab or semicolon) and drops Google Ads "Total: ..." rows.
  function parseText(text, fields) {
    const head = text.slice(0, 30000);
    let best = null, delim = ',';
    [',', '\t', ';'].forEach((d) => {
      const loc = locate(parseDelimited(head, d), fields);
      if (loc && (!best || loc.score > best.score)) { best = loc; delim = d; }
    });
    if (!best || best.score < 1000) {
      const missing = fields.required.filter((f) => !(best && f in best.map)).map(label);
      throw new Error('Could not find the column' + (missing.length > 1 ? 's ' : ' ') + missing.join(', ') +
        '. Check that this is the right export and that it has a header row.');
    }
    const rows = parseDelimited(text, delim), header = rows[best.index], map = best.map, out = [];
    const preamble = rows.slice(0, best.index).map((r) => r.join(' ').trim()).filter(Boolean);
    let skipped = 0;
    for (let i = best.index + 1; i < rows.length; i++) {
      // Undo the "'" exports put before =, +, - or @ (formula guard), so text and lengths are the real ones.
      const cells = rows[i].map((c) => c.replace(/^'(?=[=+\-@])/, '')), filled = cells.filter((c) => c.trim() !== '');
      if (!filled.length) continue;
      // Counting "Total: ..." rows would double every metric.
      if (filled.length < 2 || /^(total(:|\s*$)|©)/i.test(filled[0].trim())) { skipped++; continue; }
      const r = { _cells: cells };
      Object.keys(map).forEach((f) => { r[f] = (cells[map[f]] || '').trim(); });
      out.push(r);
    }
    if (!out.length) throw new Error('This file has column headers but no data rows' + (skipped ? ' (only total rows).' : '.'));
    const cols = (re) => header.map((c, i) => (re.test(norm(c)) ? i : -1)).filter((i) => i > -1);
    return { rows: out, map, header, preamble, skipped,
      headlines: cols(/^headline\d{1,2}$/), descriptions: cols(/^description\d$/) };
  }

  // ------------------------------------------------------------------ numbers
  const div = (a, b) => (a == null || b == null || !b ? null : a / b);
  const chg = (a, b) => (a == null || b == null || !b ? null : ((a - b) / b) * 100);
  const pc = (x) => (x == null ? null : x * 100);
  const fmt = (n, d) => (n == null || !isFinite(n) ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: d || 0 }));
  const sgn = (n) => (n == null ? '—' : (n > 0 ? '+' : '') + fmt(n, 1) + '%');
  const share = (a, b) => { const x = div(a, b); return x == null ? '—' : fmt(x * 100, 1) + '%'; };
  function money(n, cur) {
    if (n == null || !isFinite(n)) return '—';
    if (/^[A-Z]{3}$/.test(cur || '')) {
      try { return n.toLocaleString(undefined, { style: 'currency', currency: cur }); } catch (e) { /* unknown code */ }
    }
    return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  function sum(rows, f) {
    let s = 0, any = false;
    rows.forEach((r) => { const n = num(r[f]); if (n != null) { s += n; any = true; } });
    return any ? s : null;
  }
  function curOf(rows) {
    for (const r of rows) if (r.currency) return r.currency.trim().toUpperCase();
    return '';
  }
  function groupBy(rows, key) {
    const g = dict();
    rows.forEach((r) => { const k = r[key] || ''; (g[k] || (g[k] = [])).push(r); });
    return g;
  }
  const isoDays = (a, b) => {
    const x = Date.parse(a + 'T00:00:00Z'), y = Date.parse(b + 'T00:00:00Z');
    return isNaN(x) || isNaN(y) ? null : Math.round((y - x) / 864e5) + 1;
  };
  // shortcut: reads only ISO ranges ("2026-10-01 - 2026-10-31", the app's live reports); UI exports still need dates typed in.
  function periodOf(p) {
    for (const line of p.preamble) {
      const m = line.match(/(\d{4}-\d{2}-\d{2})\s*-\s*(\d{4}-\d{2}-\d{2})/);
      if (m) return [m[1], m[2]];
    }
    return null;
  }
  const shiftDay = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  // Same length, immediately before (like-for-like), e.g. Oct 1–31 -> Aug 31–Sep 30.
  function previousPeriod(from, to) {
    const end = shiftDay(from, -1);
    return [shiftDay(end, -(isoDays(from, to) - 1)), end];
  }
  const fillPeriod = (a, b) => (p, o) => { const per = periodOf(p); if (per && !o[a] && !o[b]) { o[a] = per[0]; o[b] = per[1]; } };
  const todayISO = () => {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  };
  const SEV = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  // V2: optional `extra` carries the shared finding fields (rule, metric, current, comparison, period, confidence…).
  const finding = (sev, title, detail, extra) => Object.assign({ sev, title, detail: detail || '' }, extra);

  // ------------------------------------------------------------------ DOM (text only, never innerHTML)
  function add(el, c) {
    if (c == null || c === false) return;
    if (Array.isArray(c)) c.forEach((x) => add(el, x));
    else el.appendChild(typeof c === 'object' ? c : document.createTextNode(String(c)));
  }
  function h(tag, attrs) {
    const el = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach((k) => {
      const v = attrs[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (let i = 2; i < arguments.length; i++) add(el, arguments[i]);
    return el;
  }
  function card(title, desc, right) {
    const c = h('section', { class: 'card section' },
      h('div', { class: 'cardhead' },
        h('div', null, h('div', { class: 'cardtitle', text: title }), desc ? h('div', { class: 'carddesc', text: desc }) : null),
        right || null));
    for (let i = 3; i < arguments.length; i++) add(c, arguments[i]);
    return c;
  }
  // V2: lists over 4 rows collapse (static/v2/collapse.js); the key keeps each list's open/closed state per page.
  const collapse = (list, key, opts) => { if (window.MMI_COLLAPSE) window.MMI_COLLAPSE.collapse(list, location.hash + '|' + key, opts); };
  function table(headers, rows, limit) {
    limit = limit || 200;
    const shown = rows.slice(0, limit);
    const body = h('tbody', null, shown.length
      ? shown.map((r) => h('tr', null, r.map((c) => h('td', null, c))))
      : h('tr', null, h('td', { colspan: String(headers.length), class: 'empty', text: 'Nothing to show.' })));
    const wrap = h('div', { class: 'tablewrap' }, h('table', null, h('thead', null, h('tr', null, headers.map((t) => h('th', { text: t })))), body));
    const box = h('div', { class: 'tablebox' }, wrap,
      rows.length > limit ? h('div', { class: 'hint', text: 'Showing ' + limit + ' of ' + rows.length + ' rows. Export for the full list.' }) : null);
    if (shown.length) collapse(body, 'table:' + headers.join('|'), { after: wrap });
    if (window.MMI_COLLAPSE && window.MMI_COLLAPSE.sortable) window.MMI_COLLAPSE.sortable(wrap.querySelector('table'), location.hash + '|sort:' + headers.join('|'));
    return box;
  }
  const kpiRow = (items) => h('section', { class: 'grid kpis' }, items.map((k) =>
    h('div', { class: 'card kpi' }, h('div', { class: 'kpihead', text: k[0] }), h('div', { class: 'value', text: k[1] }), h('div', { class: 'change', text: k[2] || '' }))));
  function findingsList(list) {
    const l = list.slice().sort((a, b) => SEV[a.sev] - SEV[b.sev]);
    const box = h('div', { class: 'alerts' }, l.length ? l.map((f) => h('div', { class: 'alert' },
      h('span', { class: 'severity ' + f.sev, text: f.sev.toUpperCase() }),
      h('div', null, h('strong', { text: f.title }), h('small', { text: (f.module ? f.module + ' · ' : '') + f.detail }), f.controls || null))) :
      h('div', { class: 'empty', text: 'No issues found by these checks.' }));
    const outer = h('div', null, box);
    if (l.length) collapse(box, 'findings', { keep: l.filter((f) => f.sev === 'critical').length }); // critical findings are never hidden
    return outer;
  }
  const msg = (kind, text) => h('div', { class: 'connmsg ' + kind, role: 'status', text });
  const pill = (health) => h('span', { class: 'pill ' + (health === 'Critical' ? 'critical' : health === 'Stable' ? 'stable'
    : health === 'Needs attention' ? 'high' : 'neutral'), text: health });

  function csvCell(v) {
    if (typeof v === 'number') return String(v);
    let s = v == null ? '' : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stops spreadsheet formula injection from file text
    return '"' + s.replace(/"/g, '""') + '"';
  }
  const toCsv = (header, rows) => [header].concat(rows).map((r) => r.map(csvCell).join(',')).join('\r\n');
  function download(name, text, type) {
    const blob = new Blob([type === 'text/csv' ? '\ufeff' + text : text], { type: type + ';charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ------------------------------------------------------------------ Search Term Intelligence
  function runSearchTerms(d, o, out) {
    const src = d.main, rows = src.rows, cur = curOf(rows), F = [], hasConv = 'conv' in src.map;
    const cost = sum(rows, 'cost'), conv = sum(rows, 'conv'), clicks = sum(rows, 'clicks'), cpa = div(cost, conv);
    const c0 = (r) => num(r.cost) || 0, lc = (r) => r.term.toLowerCase();
    let thr = num(o.threshold);
    if (thr == null) thr = cpa || 0;
    const terms = dict(), converted = dict();
    rows.forEach((r) => { terms[lc(r)] = 1; if ((num(r.conv) || 0) > 0) converted[lc(r)] = 1; });
    // "Added", "Excluded", "Added Excluded" or "None" (Added/Excluded column); absent in some exports.
    const hasStatus = 'termStatus' in src.map;
    const excluded = (r) => /excluded/i.test(r.termStatus || ''), added = (r) => /^added/i.test(r.termStatus || '');
    const waste = hasConv ? rows.filter((r) => !converted[lc(r)] && !excluded(r) && c0(r) > 0 && c0(r) >= thr).sort((a, b) => c0(b) - c0(a)) : [];
    const ideas = hasConv ? rows.filter((r) => (num(r.conv) || 0) > 0 && !added(r) && !excluded(r)).sort((a, b) => num(b.conv) - num(a.conv)) : [];
    // Google Ads Editor: Account › Import › From file. Ad group blank = campaign level.
    const editorCsv = (list, type) => toCsv(['Campaign', 'Ad group', 'Keyword', 'Criterion Type'],
      list.map((r) => [r.campaign || '', r.adGroup || '', r.term, r.adGroup || type === 'Exact' ? type : 'Campaign ' + type]));
    const wasteCost = waste.reduce((s, r) => s + c0(r), 0);

    const grams = dict();
    rows.forEach((r) => {
      const w = lc(r).split(/\s+/).filter(Boolean), gs = dict();
      w.forEach((x, i) => { gs[x] = 1; if (i + 1 < w.length) gs[x + ' ' + w[i + 1]] = 1; });
      Object.keys(gs).forEach((g) => {
        const a = grams[g] || (grams[g] = { g, terms: dict(), cost: 0, conv: 0, clicks: 0 });
        a.terms[lc(r)] = 1; a.cost += c0(r); a.conv += num(r.conv) || 0; a.clicks += num(r.clicks) || 0;
      });
    });
    const gl = Object.keys(grams).map((k) => grams[k]);
    gl.forEach((a) => { a.n = Object.keys(a.terms).length; });
    const glist = gl.filter((a) => a.n >= 2).sort((a, b) => b.cost - a.cost);

    if (!hasConv) F.push(finding('info', 'No conversions column', 'Wasted-spend and n-gram conversion checks were skipped.'));
    else if (waste.length) {
      F.push(finding(cost && wasteCost / cost >= 0.1 ? 'high' : 'medium',
        `${waste.length} non-converting search term rows spent ${money(wasteCost, cur)}`,
        `${share(wasteCost, cost)} of spend. Each spent at least ${money(thr, cur)} with no conversions anywhere in this file. Review them as negative keyword candidates.`));
    }
    if (hasConv) glist.filter((a) => a.conv === 0 && a.cost > 0 && a.cost >= thr).slice(0, 3).forEach((a) =>
      F.push(finding('medium', `"${a.g}" spent ${money(a.cost, cur)} with no conversions`, `Appears in ${a.n} search terms. Check each term before adding it as a negative.`)));
    if (ideas.length) F.push(finding('medium', `${ideas.length} converting search terms are not keywords yet`,
      `${fmt(sum(ideas, 'conv'), 1)} conversions came from them. See Keyword ideas below${hasStatus ? '' : '; this file has no Added/Excluded column, so some may already be keywords'}.`));
    if (clicks != null && clicks < 100) F.push(finding('info', 'Low volume', `Under 100 clicks in this file (${fmt(clicks)}). Treat these results as weak evidence.`));

    const brands = String(o.brand || '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
    let brandRows = null;
    if (brands.length) {
      const isB = (r) => brands.some((b) => lc(r).indexOf(b) > -1);
      const b = rows.filter(isB), nb = rows.filter((r) => !isB(r));
      const seg = (list, name) => { const c = sum(list, 'cost'), v = sum(list, 'conv'); return [name, fmt(list.length), money(c, cur), share(c, cost), fmt(v, 2), money(div(c, v), cur)]; };
      brandRows = [seg(b, 'Brand'), seg(nb, 'Non-brand')];
      F.push(finding('info', 'Brand terms take ' + share(sum(b, 'cost'), cost) + ' of spend',
        `Brand CPA ${money(div(sum(b, 'cost'), sum(b, 'conv')), cur)} vs non-brand ${money(div(sum(nb, 'cost'), sum(nb, 'conv')), cur)}.`));
    }
    const top = hasConv ? rows.filter((r) => (num(r.conv) || 0) > 0).sort((a, b) => num(b.conv) - num(a.conv)) : [];

    add(out, [
      kpiRow([['Unique search terms', fmt(Object.keys(terms).length), fmt(rows.length) + ' rows'],
        ['Cost', money(cost, cur), cur || 'Account currency'],
        ['Conversions', fmt(conv, 2), hasConv ? 'Platform-reported' : 'Column not in file'],
        ['CPA', money(cpa, cur), 'Cost ÷ conversions']]),
      card('Findings', 'Checks run on this file only. Nothing is changed in any account.', null, findingsList(F)),
      // V2: intent-based candidates (static/v2/negatives.js); the cost-only list below stays as the fallback.
      window.MMI_NEG && window.MMI_NEG.card ? window.MMI_NEG.card(rows, o, { client: state.client || 'client', cid: window.MMI.current ? window.MMI.current().loaded : '', // not defined on the self-test page
        currency: cur, threshold: thr, period: periodOf(src), brand: o.brand, render: () => { if (location.hash === '#search-terms') render(); },
        keywords: state.data.qa && state.data.qa.keywords ? state.data.qa.keywords.rows.map((r) => r.keyword) : [] }) :
      card('Negative keyword candidates',
        `No conversions anywhere in the file and cost of at least ${money(thr, cur)}${num(o.threshold) == null ? ' (the file’s CPA)' : ''}.`,
        waste.length ? h('div', { class: 'actions' },
          h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => download(fileBase() + '_negative-candidates.csv',
            toCsv(['Search term', 'Campaign', 'Ad group', 'Match type', 'Clicks', 'Cost'], waste.map((r) => [r.term, r.campaign || '', r.adGroup || '', r.matchType || '', num(r.clicks), num(r.cost)])), 'text/csv') }),
          h('button', { class: 'btn', type: 'button', text: 'Export for Editor', title: 'Negative exact match, at the ad group each term came from',
            onclick: () => download(fileBase() + '_editor_negative-keywords.csv', editorCsv(waste, 'Negative Exact'), 'text/csv') })) : null,
        table(['Search term', 'Campaign', 'Ad group', 'Clicks', 'Cost'], waste.map((r) => [r.term, r.campaign || '—', r.adGroup || '—', fmt(num(r.clicks)), money(num(r.cost), cur)]))),
      hasConv ? card('Keyword ideas', 'Search terms that converted but are not keywords yet' + (hasStatus ? '.' : ' (no Added/Excluded column in this file: check each against your keyword list).') +
        ' Exported as exact match in the ad group each term came from. Review before importing, and leave out competitor names.',
        ideas.length ? h('button', { class: 'btn', type: 'button', text: 'Export for Editor',
          onclick: () => download(fileBase() + '_editor_new-keywords.csv', editorCsv(ideas, 'Exact'), 'text/csv') }) : null,
        table(['Search term', 'Campaign', 'Ad group', 'Clicks', 'Conversions', 'CPA'], ideas.map((r) =>
          [r.term, r.campaign || '—', r.adGroup || '—', fmt(num(r.clicks)), fmt(num(r.conv), 2), money(div(num(r.cost), num(r.conv)), cur)]))) : null,
      card('Recurring words and phrases', 'One- and two-word n-grams found in at least 2 search terms, highest cost first', null,
        table(['N-gram', 'Terms', 'Clicks', 'Cost', 'Conversions', 'CPA'], glist.slice(0, 30).map((a) =>
          [a.g, fmt(a.n), fmt(a.clicks), money(a.cost, cur), hasConv ? fmt(a.conv, 2) : '—', money(div(a.cost, a.conv), cur)]))),
      hasConv ? card('Top converting search terms', null, null, table(['Search term', 'Campaign', 'Clicks', 'Cost', 'Conversions', 'CPA'],
        top.slice(0, 20).map((r) => [r.term, r.campaign || '—', fmt(num(r.clicks)), money(num(r.cost), cur), fmt(num(r.conv), 2), money(div(num(r.cost), num(r.conv)), cur)]))) : null,
      brandRows ? card('Brand vs non-brand', 'Brand = the search term contains: ' + brands.join(', '), null,
        table(['Segment', 'Rows', 'Cost', 'Share of cost', 'Conversions', 'CPA'], brandRows)) : null
    ]);
    return F;
  }

  // ------------------------------------------------------------------ Client Reporting
  function totals(rows) {
    const t = { cost: sum(rows, 'cost'), conv: sum(rows, 'conv'), value: sum(rows, 'value'), clicks: sum(rows, 'clicks'), impr: sum(rows, 'impr') };
    t.cpa = div(t.cost, t.conv); t.roas = div(t.value, t.cost); t.ctr = pc(div(t.clicks, t.impr));
    t.cpc = div(t.cost, t.clicks); t.cvr = pc(div(t.conv, t.clicks));
    return t;
  }
  // V2: professional .xlsx report built on the server from live Google Ads data for the selected client and dates.
  const XL_SECTIONS = [['summary', 'Executive summary'], ['kpis', 'KPI comparison'], ['campaigns', 'Campaign performance'], ['actions', 'Conversion actions'],
    ['daily', 'Daily performance'], ['optimization', 'Optimization summary']];
  function excelCard(o) {
    const cid = window.MMI.current ? window.MMI.current().loaded : '';
    if (!cid) return card('Professional Excel report', 'Load the client live (Load live data) to export an Excel workbook.', null);
    o.xl = o.xl || { sections: XL_SECTIONS.map((s) => s[0]), spendOnly: false };
    const boxes = XL_SECTIONS.map(([k, t]) => {
      const cb = h('input', { type: 'checkbox', onchange: () => { o.xl.sections = XL_SECTIONS.map((s) => s[0]).filter((x) => (x === k ? cb.checked : o.xl.sections.indexOf(x) > -1)); } });
      cb.checked = o.xl.sections.indexOf(k) > -1;
      return h('label', { class: 'cmpcheck' }, cb, ' ' + t);
    });
    const spend = h('input', { type: 'checkbox', onchange: () => { o.xl.spendOnly = spend.checked; } });
    spend.checked = o.xl.spendOnly;
    const status = h('span', { class: 'sub', role: 'status', text: o.xlMsg || '' });
    const go = async () => {
      if (!o.xl.sections.length) { status.textContent = 'Choose at least one section.'; return; }
      const r = DATES.get(), q = new URLSearchParams({ connection_id: window.MMI.current().connection, customer_id: cid, start: r.start, end: r.end,
        sections: o.xl.sections.join(','), spend_only: String(o.xl.spendOnly) });
      if (r.compareRange) { q.set('compare_start', r.compareRange[0]); q.set('compare_end', r.compareRange[1]); }
      status.textContent = 'Building the workbook (about 6 read-only reports)…';
      try {
        const res = await fetch('/api/google-ads/report.xlsx?' + q, { headers: { 'X-MMI-Request': '1' }, cache: 'no-store' });
        if (!res.ok) { let m = 'HTTP ' + res.status; try { m = (await res.json()).detail || m; } catch (e) { /* not JSON */ } throw new Error(m); }
        const name = ((res.headers.get('content-disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'google-ads-report.xlsx';
        const a = h('a', { href: URL.createObjectURL(await res.blob()), download: name });
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
        status.textContent = 'Downloaded ' + name + '. A draft: review it before sending.';
      } catch (e) { status.textContent = 'Could not build the workbook: ' + e.message; }
    };
    return card('Professional Excel report', 'A formatted .xlsx for this client and the selected dates (and comparison): frozen headers, filters, number, money and % formats, green/red only where the direction is clear. Only this client’s data. A draft: nothing is sent.',
      h('button', { class: 'btn primary', type: 'button', text: 'Export Professional Excel Report', onclick: go }),
      h('div', { class: 'pad' }, h('div', { class: 'cmpcampaigns' }, boxes), h('label', { class: 'cmpcheck' }, spend, ' Only campaigns with spend'), status));
  }
  function runReporting(d, o, out) {
    const cur = curOf(d.current.rows), F = [], prev = d.previous || null;
    const t = totals(d.current.rows), p = prev ? totals(prev.rows) : null;
    const show = (type, v) => (type === 'money' ? money(v, cur) : type === 'x' ? (v == null ? '—' : fmt(v, 2) + '×') : type === 'pct' ? (v == null ? '—' : fmt(v, 2) + '%') : fmt(v, 2));
    const ch = (k) => (p ? chg(t[k], p[k]) : null);
    const tCpa = num(o.targetCpa), tRoas = num(o.targetRoas);
    const esc = (s) => String(s).replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
    const period = (a, b) => (a || 'start date not given') + ' to ' + (b || 'end date not given');

    const notes = ['Conversions are platform-reported figures from the export, not GA4 or CRM figures.',
      'Attribution model and conversion window are not stated in the export. Confirm them before sending.'];
    if (!o.from || !o.to) notes.push('Reporting period not entered.' + (d.current.preamble.length ? ' File header says: ' + esc(d.current.preamble.join(' / ')) : ''));
    if (!prev) notes.push('No previous-period file was loaded, so there are no comparisons.');
    else {
      const a = isoDays(o.from, o.to), b = isoDays(o.pfrom, o.pto);
      if (a && b && a !== b) notes.push(`The periods differ in length (${a} vs ${b} days), so totals are not like-for-like.`);
    }
    if (t.conv != null && t.conv < 30) notes.push(`Only ${fmt(t.conv, 2)} conversions this period: statistically weak.`);
    // Value equal to the conversion count means the account uses the default value of 1 per conversion.
    const unitValue = t.value != null && t.conv > 0 && Math.abs(t.value - t.conv) <= t.conv * 0.005;
    if (unitValue) {
      notes.push('Conversion value equals the conversion count, so the account most likely uses the default value of 1 per conversion. ROAS is not meaningful here.');
      F.push(finding('info', 'ROAS is not meaningful for this account', 'Conversion value equals the conversion count (default value of 1 per conversion).'));
    }
    notes.push(cur ? 'Currency: ' + cur + '.' : 'Currency is not stated in the export. Amounts are in the account currency.');

    if (p) {
      const cpaCh = ch('cpa'), convCh = ch('conv'), costCh = ch('cost');
      if (cpaCh != null && cpaCh > 20) F.push(finding('high', 'CPA up ' + sgn(cpaCh), `${money(p.cpa, cur)} → ${money(t.cpa, cur)} versus the previous period.`));
      if (convCh != null && convCh < -20) F.push(finding('high', 'Conversions down ' + sgn(convCh), `${fmt(p.conv, 2)} → ${fmt(t.conv, 2)} versus the previous period.`));
      if (costCh != null && costCh > 30) F.push(finding('medium', 'Spend up ' + sgn(costCh), `${money(p.cost, cur)} → ${money(t.cost, cur)} versus the previous period.`));
    }
    if (tCpa != null && t.cpa != null && t.cpa > tCpa * 1.2) F.push(finding('high', 'CPA is more than 20% above target', `${money(t.cpa, cur)} vs target ${money(tCpa, cur)}.`));
    if (tRoas != null && t.roas != null && t.roas < tRoas * 0.8) F.push(finding('high', 'ROAS is more than 20% below target', `${fmt(t.roas, 2)}× vs target ${fmt(tRoas, 2)}×.`));
    if (t.conv != null && t.conv < 30) F.push(finding('info', 'Low conversion volume', 'Under 30 conversions. Treat changes as weak evidence.'));
    if (!o.from || !o.to) F.push(finding('info', 'Reporting period not entered', 'Enter the dates so the draft states its period.'));

    const gc = groupBy(d.current.rows, 'campaign'), gp = prev ? groupBy(prev.rows, 'campaign') : dict();
    const camps = Object.keys(gc).map((name) => ({ name, a: totals(gc[name]), b: gp[name] ? totals(gp[name]) : null }))
      .sort((x, y) => (y.a.cost || 0) - (x.a.cost || 0));

    const L = [];
    L.push(`# ${esc(state.client || 'Client')} — Performance Report`);
    L.push(`**Period:** ${period(o.from, o.to)}  |  **Compared with:** ${prev ? period(o.pfrom, o.pto) : 'no comparison'}`);
    L.push(`**Platforms:** ${esc(o.platform || 'Google Ads')}  |  **Status:** DRAFT — not sent`, '');
    L.push('## 1. Executive summary');
    const line = (name, k, type) => `- ${name}: ${show(type, t[k])}` + (p ? ` (${sgn(ch(k))} vs previous period)` : '');
    L.push(line('Spend', 'cost', 'money'), line('Conversions', 'conv', 'n'), line('CPA', 'cpa', 'money') + (tCpa != null ? `; target ${money(tCpa, cur)}` : ''));
    if (t.value != null) L.push(line('ROAS', 'roas', 'x') + (tRoas != null ? `; target ${fmt(tRoas, 2)}×` : ''));
    L.push('- Main driver and next step: _to be written by the account manager._', '');
    L.push('## 2. Headline KPIs', '| Metric | This period | Previous period | Change | Target |', '|---|---|---|---|---|');
    [['Spend', 'cost', 'money'], ['Conversions', 'conv', 'n'], ['CPA', 'cpa', 'money'], ['Conversion value', 'value', 'money'], ['ROAS', 'roas', 'x']].forEach((m) => {
      const target = m[1] === 'cpa' && tCpa != null ? money(tCpa, cur) : m[1] === 'roas' && tRoas != null ? fmt(tRoas, 2) + '×' : '';
      L.push(`| ${m[0]} | ${show(m[2], t[m[1]])} | ${p ? show(m[2], p[m[1]]) : '—'} | ${p ? sgn(ch(m[1])) : '—'} | ${target} |`);
    });
    const trio = (x) => `${show('pct', x.ctr)} / ${money(x.cpc, cur)} / ${show('pct', x.cvr)}`;
    L.push(`| CTR / CPC / CVR | ${trio(t)} | ${p ? trio(p) : '—'} | ${p ? [sgn(ch('ctr')), sgn(ch('cpc')), sgn(ch('cvr'))].join(' / ') : '—'} | |`, '');
    L.push('## 3. What changed and why', '_To be written: for each key change, what happened → evidence → confirmed or likely cause._', '');
    // V2: observations drawn only from the figures above; wording is neutral ("moved"), causes stay for the manager to write.
    const pos = [], att = [], enough = (x) => x && (x.conv || 0) >= 10;
    if (p) {
      [['conv', 'Conversions', 1, 'n'], ['cpa', 'CPA', -1, 'money'], ['ctr', 'CTR', 1, 'pct'], ['cvr', 'Conversion rate', 1, 'pct']].forEach(([k, n, dir, type]) => {
        const c = ch(k);
        if (c == null || Math.abs(c) < 10) return;
        (c * dir > 0 ? pos : att).push(`${n} ${show(type, p[k])} → ${show(type, t[k])} (${sgn(c)}).`);
      });
      camps.filter((c) => c.b && enough(c.a) && enough(c.b)).forEach((c) => {
        const cc = chg(c.a.cpa, c.b.cpa);
        if (cc != null && cc <= -15) pos.push(`${esc(c.name)}: CPA ${money(c.b.cpa, cur)} → ${money(c.a.cpa, cur)} (${sgn(cc)}) on ${fmt(c.a.conv, 1)} conversions.`);
        if (cc != null && cc >= 15) att.push(`${esc(c.name)}: CPA ${money(c.b.cpa, cur)} → ${money(c.a.cpa, cur)} (${sgn(cc)}) on ${fmt(c.a.conv, 1)} conversions.`);
      });
    }
    L.push('### Positive developments');
    (pos.length ? pos : [p ? 'No metric improved by 10% or more against the previous period.' : 'No comparison period loaded.']).forEach((x) => L.push('- ' + x));
    L.push('', '### Areas requiring attention');
    (att.length ? att : [p ? 'No metric worsened by 10% or more against the previous period.' : 'No comparison period loaded.']).forEach((x) => L.push('- ' + x));
    L.push('');
    const dev = state.data.reporting && state.data.reporting.device;
    const settingsRows = state.data.qa && state.data.qa.settings ? state.data.qa.settings.rows : null;
    const typeOf = dict(); (settingsRows || []).forEach((r) => { typeOf[r.Campaign] = r['Campaign type']; });
    const byType = settingsRows ? (() => {
      const g = dict(); d.current.rows.forEach((r) => { const k = typeOf[r.campaign] || 'Other'; (g[k] = g[k] || []).push(r); });
      return Object.keys(g).map((k) => ({ name: k, a: totals(g[k]) })).sort((x, y) => (y.a.cost || 0) - (x.a.cost || 0));
    })() : null;
    const actionRows = state.data.tracking && state.data.tracking.main ? state.data.tracking.main.rows.filter((r) => (num(r.conv) || 0) > 0)
      .sort((a, b) => num(b.conv) - num(a.conv)).slice(0, 10) : null;
    const devTotals = (list) => { const o2 = dict(); (list || []).forEach((r) => { o2[r.Device] = { cost: num(r.Cost), clicks: num(r.Clicks), conv: num(r.Conversions) }; }); return o2; };
    const dc = dev && dev.cur.length ? devTotals(dev.cur) : null, dp = dev && dev.prev && dev.prev.length ? devTotals(dev.prev) : null; // no rows = not available
    L.push('### Breakdowns');
    if (dc) {
      L.push('', '| Device | Spend | Conversions | CPA | Previous CPA |', '|---|---|---|---|---|');
      Object.keys(dc).forEach((k) => L.push(`| ${k} | ${money(dc[k].cost, cur)} | ${fmt(dc[k].conv, 2)} | ${money(div(dc[k].cost, dc[k].conv), cur)} | ${dp && dp[k] ? money(div(dp[k].cost, dp[k].conv), cur) : '—'} |`));
    } else L.push('- Device breakdown: not available (load the client live).');
    if (byType) {
      L.push('', '| Campaign type | Spend | Conversions | CPA |', '|---|---|---|---|');
      byType.forEach((x) => L.push(`| ${x.name} | ${money(x.a.cost, cur)} | ${fmt(x.a.conv, 2)} | ${money(x.a.cpa, cur)} |`));
    } else L.push('- Campaign-type breakdown: not available (load the client live).');
    if (actionRows) {
      L.push('', '| Conversion action (all conversions) | Category | Optimization | Conversions |', '|---|---|---|---|');
      actionRows.forEach((r) => L.push(`| ${esc(r.action)} | ${esc(r.category || '—')} | ${esc(r.optimization || '—')} | ${fmt(num(r.conv), 2)} |`));
    } else L.push('- Conversion-action breakdown: not available (load the conversion actions).');
    L.push('');
    L.push('## 4. Channel / campaign highlights', '| Campaign | Spend | Conversions | CPA | CPA change |', '|---|---|---|---|---|');
    camps.slice(0, 10).forEach((c) => L.push(`| ${esc(c.name)} | ${money(c.a.cost, cur)} | ${fmt(c.a.conv, 2)} | ${money(c.a.cpa, cur)} | ${c.b ? sgn(chg(c.a.cpa, c.b.cpa)) : '—'} |`));
    if (camps.length > 10) L.push('', `_${camps.length - 10} smaller campaigns not shown._`);
    L.push('', '## 5. Actions taken this period', '_Only actions actually completed and approved. To be filled in._', '');
    L.push('## 6. Recommended next actions', '| Action | Why | Expected impact | Needs client approval? |', '|---|---|---|---|', '| _to be written_ | | | |', '');
    L.push('## 7. Data notes & caveats');
    notes.forEach((n) => L.push('- ' + n));
    L.push('', '## Appendix — Data sources', '| Metric/section | Source file | Period |', '|---|---|---|');
    L.push(`| Sections 1, 2 and 4 | ${esc(d.current.name)} | ${period(o.from, o.to)} |`);
    if (prev) L.push(`| Comparison figures | ${esc(prev.name)} | ${period(o.pfrom, o.pto)} |`);
    const md = L.join('\n') + '\n';

    const sub = (k) => (p ? sgn(ch(k)) + ' vs previous' : 'No comparison file');
    add(out, [
      kpiRow([['Spend', money(t.cost, cur), sub('cost')], ['Conversions', fmt(t.conv, 2), sub('conv')],
        ['CPA', money(t.cpa, cur), sub('cpa')], ['ROAS', unitValue ? '—' : show('x', t.roas),
          t.value == null ? 'No conversion value column' : unitValue ? 'Value is 1 per conversion' : sub('roas')]]),
      card('Findings', 'Changes worth explaining in the report', null, findingsList(F)),
      card('Report draft', 'Follows templates/client-report-template.md. Save it in reports/<client-slug>/ for review. Nothing is sent to anyone.',
        h('div', { class: 'actions' },
          h('button', { class: 'btn primary', type: 'button', text: 'Download PDF (Client / Internal)', onclick: () => { location.href = 'static/export.html'; } }),
          h('button', { class: 'btn', type: 'button', text: 'Download .md', onclick: () => download(todayISO() + '_client-report.md', md, 'text/markdown') }),
          h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => {
            // One table: section, item, then current / previous / change, so it opens cleanly in a spreadsheet.
            const out2 = [];
            [['Spend', 'cost'], ['Conversions', 'conv'], ['CPA', 'cpa'], ['Conversion value', 'value'], ['ROAS', 'roas'], ['Clicks', 'clicks'], ['Impressions', 'impr'], ['CTR %', 'ctr'], ['CPC', 'cpc'], ['Conversion rate %', 'cvr']]
              .forEach(([n, k]) => out2.push(['KPI', n, t[k], p ? p[k] : null, p ? ch(k) : null]));
            camps.forEach((c) => out2.push(['Campaign', c.name, c.a.cost, c.b ? c.b.cost : null, null, c.a.conv, c.a.cpa]));
            if (dc) Object.keys(dc).forEach((k) => out2.push(['Device', k, dc[k].cost, dp && dp[k] ? dp[k].cost : null, null, dc[k].conv, div(dc[k].cost, dc[k].conv)]));
            (byType || []).forEach((x) => out2.push(['Campaign type', x.name, x.a.cost, null, null, x.a.conv, x.a.cpa]));
            (actionRows || []).forEach((r) => out2.push(['Conversion action', r.action, null, null, null, num(r.conv), null]));
            download(todayISO() + '_client-report.csv', toCsv(['Section', 'Item', 'Current (spend or value)', 'Previous', 'Change %', 'Conversions', 'CPA'], out2), 'text/csv');
          } })),
        h('div', { class: 'pad' }, h('pre', { class: 'md', text: md }))),
      excelCard(o),
      dc ? card('Device breakdown', 'Google Ads does not split phone calls by device.', null, table(['Device', 'Spend', 'Clicks', 'Conversions', 'CPA', 'Previous CPA'],
        Object.keys(dc).map((k) => [k, money(dc[k].cost, cur), fmt(dc[k].clicks), fmt(dc[k].conv, 2), money(div(dc[k].cost, dc[k].conv), cur), dp && dp[k] ? money(div(dp[k].cost, dp[k].conv), cur) : '—']))) : null,
      byType ? card('Campaign-type breakdown', null, null, table(['Campaign type', 'Spend', 'Clicks', 'Conversions', 'CPA'],
        byType.map((x) => [x.name, money(x.a.cost, cur), fmt(x.a.clicks), fmt(x.a.conv, 2), money(x.a.cpa, cur)]))) : null,
      actionRows ? card('Conversion actions', 'All conversions per action (primary and secondary), top 10.', null, table(['Action', 'Category', 'Optimization', 'Conversions'],
        actionRows.map((r) => [r.action, r.category || '—', r.optimization || '—', fmt(num(r.conv), 2)]))) : null
    ]);
    return F;
  }

  // ------------------------------------------------------------------ Budget Intelligence
  function runBudget(d, o, out) {
    const src = d.main, rows = src.rows, cur = curOf(rows), F = [];
    let days = num(o.days);
    if (days == null && 'day' in src.map) { const s = dict(); rows.forEach((r) => { if (r.day) s[r.day] = 1; }); days = Object.keys(s).length || null; }
    const camps = dict(), shared = dict();
    rows.forEach((r) => {
      const k = r.campaign || '';
      const c = camps[k] || (camps[k] = { name: k, cost: 0, conv: null, budget: null, lost: [], type: r.budgetType || '', bname: r.budgetName || '', status: r.status || '' });
      c.cost += num(r.cost) || 0;
      const v = num(r.conv); if (v != null) c.conv = (c.conv || 0) + v;
      const b = num(r.budget); if (b != null) c.budget = Math.max(c.budget || 0, b);
      const l = num(r.lostBudget); if (l != null) c.lost.push(l);
    });
    const list = Object.keys(camps).map((k) => camps[k]).sort((a, b) => b.cost - a.cost);
    list.forEach((c) => { if (c.bname) shared[c.bname] = (shared[c.bname] || 0) + 1; });
    const tCost = list.reduce((s, c) => s + c.cost, 0), acpa = div(tCost, sum(rows, 'conv'));
    if (!days) F.push(finding('info', 'Days not entered', 'Enter how many days the export covers to calculate budget use.'));

    list.forEach((c) => {
      c.daily = days ? c.cost / days : null;
      c.util = div(c.daily, c.budget);
      c.lostAvg = c.lost.length ? c.lost.reduce((s, x) => s + x, 0) / c.lost.length : null;
      c.cpa = div(c.cost, c.conv);
      c.note = [];
      if (/paused|removed/i.test(c.status)) c.note.push(c.status + ': not paced');
      else if (c.type && !/daily/i.test(c.type)) c.note.push('Not a daily budget: not paced here');
      else if (c.bname && shared[c.bname] > 1) c.note.push('Shared budget: check pacing on the shared budget');
      else {
        // Exports write "< 10%" for small values, which parses as 10, so the test is strictly above 10.
        const limited = (c.util != null && c.util >= 0.95) || (c.lostAvg != null && c.lostAvg > 10);
        if (limited && c.cpa != null && acpa != null && c.cpa <= acpa) {
          c.note.push('Limited by budget, CPA at or below average');
          F.push(finding('medium', `"${c.name}" is limited by budget with CPA ${money(c.cpa, cur)} (account ${money(acpa, cur)})`, 'Candidate for more budget. Any change needs your approval.'));
        } else if (limited && c.cpa != null && acpa != null && c.cpa > acpa * 1.5) {
          c.note.push('Full budget at high CPA');
          F.push(finding('high', `"${c.name}" spends its full budget at CPA ${money(c.cpa, cur)}`, `More than 1.5× the account CPA of ${money(acpa, cur)}. Review bids, targeting or budget.`));
        } else if (limited) {
          c.note.push('Limited by budget');
          F.push(finding('info', `"${c.name}" is limited by budget`, `CPA ${money(c.cpa, cur)} vs account ${money(acpa, cur)}.`));
        }
        if (c.util != null && c.util < 0.6) {
          c.note.push('Using under 60% of budget');
          F.push(finding('medium', `"${c.name}" used ${fmt(c.util * 100)}% of its daily budget`, 'The budget may be better used elsewhere, or bids or targeting are restricting it.'));
        }
      }
      if (c.cost > 0 && c.conv === 0) {
        c.note.push('No conversions');
        F.push(finding('high', `"${c.name}" spent ${money(c.cost, cur)} with no conversions`, 'Check tracking and search terms before adding budget.'));
      }
    });
    const planned = num(o.planned), pace = div(tCost, planned);
    if (pace != null && pace > 1.1) F.push(finding('high', `Spend is ${fmt(pace * 100)}% of plan`, `${money(tCost, cur)} spent against ${money(planned, cur)} planned.`));
    else if (pace != null && pace < 0.9) F.push(finding('medium', `Spend is ${fmt(pace * 100)}% of plan`, `${money(tCost, cur)} spent against ${money(planned, cur)} planned.`));

    add(out, [
      kpiRow([['Campaigns', fmt(list.length)], ['Cost', money(tCost, cur), days ? fmt(days) + ' days' : 'Days not entered'],
        ['Average daily cost', money(days ? tCost / days : null, cur)], ['Account CPA', money(acpa, cur)]]),
      card('Findings', 'Suggestions only. No budget is changed.', null, findingsList(F)),
      card('Budget use by campaign', 'Average daily cost ÷ daily budget. Lost IS (budget) is the average of the values in the file.', null,
        table(['Campaign', 'Daily budget', 'Cost', 'Avg daily cost', 'Budget used', 'Lost IS (budget)', 'Conversions', 'CPA', 'Note'],
          list.map((c) => [c.name || '—', money(c.budget, cur), money(c.cost, cur), money(c.daily, cur), c.util == null ? '—' : fmt(c.util * 100) + '%',
            c.lostAvg == null ? '—' : fmt(c.lostAvg, 1) + '%', fmt(c.conv, 2), money(c.cpa, cur), c.note.join('; ') || 'OK']))),
      // V2: month-to-date pacing and forecast for the live client (static/v2/budget-forecast.js)
      window.MMI_BUDGET && window.MMI_BUDGET.card && window.MMI.current ? window.MMI_BUDGET.card(o, { cid: window.MMI.current().loaded, client: state.client,
        currency: cur, budgetRows: rows, render: () => { if (location.hash === '#budget') render(); } }) : null
    ]);
    return F;
  }

  // ------------------------------------------------------------------ Conversion Tracking Doctor
  const LEADISH = /lead|form|contact|sign.?up|submit|call|phone|book|quote|enquir|inquir/i;
  const GA = /analytics|ga4|firebase/i;
  // V2 Conversion health score: transparent weighted checks on the conversion-action settings (and, when loaded, the
  // campaign totals). Score = weight passed ÷ weight that could be checked. Weights are starting points.
  function trackingScore(rows, map, rep) {
    const checks = [], isP = (r) => /primary|^yes$|^true$/i.test(r.optimization || ''), hasOpt = 'optimization' in map;
    const prim = rows.filter(isP), convOf = (r) => num(r.conv);
    const add = (name, weight, ok, evidence, impact, investigate, severity, verified) => checks.push({ name, weight, severity: severity || 'high',
      status: ok == null ? 'na' : ok ? 'pass' : 'issue', evidence, impact, investigate,
      verification: ok == null ? 'Data unavailable' : !ok ? 'Potential issue' : verified ? 'Verified: recording conversions' : 'Configuration appears correct' });
    const names = (list) => list.slice(0, 4).map((r) => '"' + r.action + '"').join(', ') + (list.length > 4 ? ` and ${list.length - 4} more` : '');
    add('At least one primary conversion action', 15, hasOpt ? prim.length > 0 : null, hasOpt ? `${prim.length} primary action(s).` : 'No "Action optimization" column.',
      'Without a primary action, bidding has no goal.', 'Goals › Conversions: mark the real lead/sale actions as primary.', 'critical');
    const dead = prim.filter((r) => convOf(r) === 0), recording = 'conv' in map && prim.some((r) => convOf(r) > 0);
    add('Every primary action records conversions', 15, hasOpt && 'conv' in map ? !dead.length : null, dead.length ? names(dead) + ' recorded none this period.' : 'All primary actions recorded conversions this period.',
      'A primary action with no conversions may be a broken tag, or should be secondary.', 'Check the tag fires on the thank-you page or the call setup.', 'high', recording);
    const micro = prim.filter((r) => MICRO.test(r.action) || /page view|engagement/i.test(r.category || ''));
    add('No browsing events counted as primary', 15, hasOpt ? !micro.length : null, micro.length ? names(micro) + ' are primary.' : 'No page views or engagement events are primary.',
      'Bidding chases browsing instead of leads; CPA looks better than it is.', 'Make browsing events secondary.', 'critical');
    const seen = dict(), dup = rows.filter((r) => { const k = String(r.action).toLowerCase().trim(); const d = seen[k]; seen[k] = 1; return d; });
    add('No duplicate action names', 10, !dup.length, dup.length ? names(dup) + ' appear more than once.' : 'All action names are unique.',
      'The same event tracked twice doubles conversions.', 'Keep one action per event; remove or demote the copy.');
    const every = prim.filter((r) => LEADISH.test((r.category || '') + ' ' + r.action) && /every|many/i.test(r.count || ''));
    add('Lead and call actions count once per click', 10, hasOpt && 'count' in map ? !every.length : null, every.length ? names(every) + ' count every conversion.' : 'Lead actions count one per click.',
      'Repeat form fills or calls from one person inflate leads.', 'Set counting to "One".', 'medium');
    const cats = dict();
    prim.forEach((r) => { if (r.category && !CALLISH.test(r.action + ' ' + r.category)) (cats[r.category.toLowerCase()] = cats[r.category.toLowerCase()] || []).push(r); });
    const both = Object.keys(cats).map((k) => cats[k]).filter((g) => g.length > 1 && g.some((r) => GA.test(r.source || '')) && g.some((r) => r.source && !GA.test(r.source)));
    add('Not counted by both GA4 and the Google Ads tag', 15, hasOpt && 'category' in map && 'source' in map ? !both.length : null,
      both.length ? both.map((g) => names(g)).join('; ') + ' are primary in the same category from GA4 and the Google Ads tag.' : 'No category is counted twice by two sources.',
      'Each lead is probably counted twice.', 'Keep one primary source per category.', 'critical');
    const calls = rows.filter((r) => CALLISH.test((r.category || '') + ' ' + (r.source || '') + ' ' + r.action));
    add('Phone calls are tracked', 10, calls.length > 0, calls.length ? names(calls) + '.' : 'No phone-call conversion action exists.',
      'Calls from ads are not counted, so bidding cannot aim for them.', 'Create a "Calls from ads" action and add call assets.', 'medium');
    const tc = rep ? sum(rep, 'conv') : null, tk = rep ? sum(rep, 'clicks') : null, tv = rep ? sum(rep, 'value') : null;
    add('Conversions plausible against clicks', 5, rep && tc != null && tk ? tc <= tk : null, rep ? `${fmt(tc, 1)} conversions from ${fmt(tk)} clicks.` : 'Campaign report not loaded.',
      'More conversions than clicks usually means non-lead actions are counted.', 'Compare the primary actions with what a lead really is.', 'high');
    add('Conversion values are real values', 5, rep && tv != null && tc > 0 ? Math.abs(tv - tc) > tc * 0.005 : null,
      rep ? `Value ${fmt(tv, 2)} for ${fmt(tc, 1)} conversions.` : 'Campaign report not loaded.', 'With a value of 1 per conversion, ROAS and value bidding are meaningless.',
      'Set a value per lead or call (average deal × close rate).', 'info');
    ['Tags fire on the website (GTM)', 'GA4 records the same leads', 'Form submissions reach the client', 'Call forwarding and call length settings'].forEach((n) =>
      checks.push({ name: n, weight: 0, status: 'external', verification: 'Not verified', severity: '—', evidence: 'Not visible from Google Ads settings; needs GTM/GA4/CRM access or a manual test.',
        impact: 'A working-looking setup can still miss or duplicate leads.', investigate: 'Run a test conversion and check it arrives in Google Ads, GA4 and the client’s inbox.' }));
    const counted = checks.filter((c) => c.status === 'pass' || c.status === 'issue'), passed = counted.filter((c) => c.status === 'pass');
    const wc = counted.reduce((s, c) => s + c.weight, 0);
    return { checks, counted: counted.length, passed: passed.length, score: wc ? Math.round((passed.reduce((s, c) => s + c.weight, 0) / wc) * 100) : null };
  }
  function runTracking(d, o, out) {
    const src = d.main, rows = src.rows, map = src.map, F = [], tags = new Map();
    const tag = (r, t) => tags.set(r, (tags.get(r) || []).concat(t));
    const hasOpt = 'optimization' in map, isP = (r) => hasOpt && /primary|^yes$|^true$/i.test(r.optimization || '');
    const prim = rows.filter(isP);

    const names = dict();
    rows.forEach((r) => { const k = r.action.toLowerCase().replace(/\s+/g, ' ').trim(); (names[k] || (names[k] = [])).push(r); });
    Object.keys(names).forEach((k) => {
      const g = names[k];
      if (g.length < 2) return;
      g.forEach((r) => tag(r, 'Duplicate name'));
      F.push(finding('high', `${g.length} conversion actions are named "${g[0].action}"`, 'Duplicate actions often mean the same event is tracked twice. Keep one.'));
    });
    if (!hasOpt) F.push(finding('info', 'No "Action optimization" column', 'Primary and secondary checks were skipped.'));
    else if (!prim.length) F.push(finding('critical', 'No primary conversion action', 'Bidding has no conversion goal to optimise towards.'));
    if ('trackStatus' in map) rows.forEach((r) => {
      const s = r.trackStatus;
      if (!s || /recording conversions|^active$|^enabled$/i.test(s)) return;
      tag(r, s);
      F.push(finding(isP(r) ? 'critical' : 'medium', `${isP(r) ? 'Primary' : 'Secondary'} action "${r.action}" is "${s}"`,
        isP(r) ? 'Bidding relies on this action. Check the tag or import.' : 'Check whether this action is still needed.'));
    });
    if ('count' in map) prim.forEach((r) => {
      if (!LEADISH.test((r.category || '') + ' ' + r.action) || !/every|many/i.test(r.count)) return;
      tag(r, 'Counts every');
      F.push(finding('high', `Lead action "${r.action}" counts every conversion`, 'Leads are usually counted once per click, so repeat submissions do not inflate conversions.'));
    });
    if ('category' in map) {
      const cats = dict();
      prim.forEach((r) => { const k = (r.category || '').toLowerCase(); (cats[k] || (cats[k] = [])).push(r); });
      Object.keys(cats).forEach((k) => {
        const g = cats[k];
        if (g.length < 2) return;
        g.forEach((r) => tag(r, 'Shares category with another primary'));
        const both = 'source' in map && g.some((r) => GA.test(r.source || '')) && g.some((r) => r.source && !GA.test(r.source));
        const names2 = g.map((r) => r.action).join(', ');
        F.push(both
          ? finding('critical', `"${g[0].category}" is counted by both GA4 and another source`, names2 + ' are all primary. The same lead is probably counted twice.')
          : finding('high', `${g.length} primary actions in "${g[0].category || 'no category'}"`, names2 + '. Each conversion may be counted more than once.'));
      });
    } else if (prim.length > 1) {
      F.push(finding('medium', `${prim.length} primary conversion actions`, 'Confirm each counts a different user action. Include a Category column for a stricter check.'));
    }
    if ('conv' in map) prim.forEach((r) => {
      if (num(r.conv) !== 0) return;
      tag(r, 'No conversions');
      F.push(finding('high', `Primary action "${r.action}" recorded no conversions`, 'Check that the tag fires, or move the action to secondary.'));
    });

    const rep = state.data.reporting && state.data.reporting.current ? state.data.reporting.current.rows : null;
    const health = trackingScore(rows, map, rep);
    const VER = { 'Verified: recording conversions': 'stable', 'Configuration appears correct': 'stable', 'Potential issue': 'high', 'Data unavailable': 'neutral', 'Not verified': 'neutral' };
    add(out, [
      kpiRow([['Conversion health score', health.score == null ? '—' : health.score + ' / 100', `${health.passed} of ${health.counted} weighted checks passed`],
        ['Conversion actions', fmt(rows.length)], ['Primary', hasOpt ? fmt(prim.length) : '—'], ['Findings', fmt(F.length)]]),
      card('Conversion health checks', 'How the score is made: each check below has a weight; the score is the weight passed out of the weight that could be checked. ' +
        'Google Ads settings alone cannot prove that tags, forms, GA4 or call forwarding work, so those are listed as not verified and left out of the score.', null,
        table(['Check', 'Weight', 'Result', 'Severity', 'Evidence', 'Potential impact', 'What to check'], health.checks.map((c) => [
          h('strong', { text: c.name }), c.weight ? String(c.weight) : '—', h('span', { class: 'pill ' + VER[c.verification], text: c.verification }),
          c.status === 'issue' ? c.severity : '—', h('span', { class: 'actionsmall', text: c.evidence }), h('span', { class: 'actionsmall', text: c.impact }),
          h('span', { class: 'actionsmall', text: c.investigate })]), 50)),
      card('Findings', 'From the conversion action settings in the file. Nothing is changed.', null, findingsList(F)),
      card('Conversion actions', null, null, table(['Action', 'Optimization', 'Source', 'Count', 'Category', 'Status', 'Conversions', 'Issues'],
        rows.map((r) => [r.action || '—', r.optimization || '—', r.source || '—', r.count || '—', r.category || '—', r.trackStatus || '—',
          fmt(num(r.conv), 2), (tags.get(r) || []).join('; ') || 'OK'])))
    ]);
    return F;
  }

  // ------------------------------------------------------------------ Campaign QA
  // V2 campaign-settings checks (enabled campaigns only). Returns [severity, issue, where, detail]. Thresholds are starting points.
  const SMART = /target cpa|target roas|maximize conversion/i;
  function qaSettings(rows) {
    const out = [], live = rows.filter((r) => r['Campaign status'] === 'Enabled');
    const add = (sev, type, r, detail) => out.push([sev, type, r ? r.Campaign : 'Account', detail || '']);
    if (live.length && live[0]['Auto-tagging'] === 'No') add('high', 'Auto-tagging is off', null, 'Google Ads and GA4 cannot match clicks (no gclid). Turn it on unless another click-ID setup is in place.');
    live.forEach((r) => {
      if (r['Campaign type'] === 'Search' && r['Display network'] === 'Yes') add('medium', 'Search campaigns also showing on the Display Network', r, 'Usually cheaper, lower-intent clicks; turn off unless intended.');
      if (r['Campaign type'] === 'Search' && r['Search partners'] === 'Yes') add('info', 'Search campaigns on search partners', r, 'Check partner traffic converts before keeping it.');
      const conv = r._conv, cost = r._cost, cpa = conv ? cost / conv : null, tcpa = num(r['Target CPA']);
      if (SMART.test(r['Bidding strategy']) && conv != null && conv < 15) add('medium', 'Smart Bidding with under 15 conversions in this period', r, `${r['Bidding strategy']}, ${conv} conversions: the algorithm may lack data; consider a longer period before judging, or a broader conversion goal.`);
      if (/manual cpc/i.test(r['Bidding strategy']) && conv != null && conv >= 30) add('info', 'Manual CPC on a campaign with 30+ conversions', r, `${conv} conversions in this period: enough data to test Smart Bidding.`);
      if (tcpa != null && cpa != null && cpa > tcpa * 1.3) add('medium', 'CPA well above the campaign\'s target CPA', r, `CPA ${cpa.toFixed(2)} vs target ${tcpa.toFixed(2)}.`);
    });
    const templates = live.map((r) => r['Tracking template'] || r['Account tracking template'] || '').filter((t, i, a) => a.indexOf(t) === i);
    if (templates.length > 1) add('info', 'Tracking templates differ between campaigns', null, templates.map((t) => t || '(none)').join(' | '));
    return out;
  }
  function runQA(d, o, out) {
    const issues = [];
    const push = (sev, type, where, detail) => issues.push({ sev, type, where: where || 'Row', detail: detail || '' });
    const whereOf = (r) => [r.campaign, r.adGroup].filter(Boolean).join(' › ');
    if (d.keywords) {
      const map = d.keywords.map, live = (r) => !('status' in map) || !/paused|removed/i.test(r.status);
      const groups = dict();
      d.keywords.rows.forEach((r) => {
        const raw = r.keyword.trim(), where = whereOf(r);
        let type = (r.matchType || '').toLowerCase().replace(/\s*match$/, '');
        if (!type && /^\[.*\]$/.test(raw)) type = 'exact';
        else if (!type && /^".*"$/.test(raw)) type = 'phrase';
        const text = raw.replace(/^[[“"]|[\]”"]$/g, '').replace(/\s+/g, ' ').toLowerCase();
        if (text && live(r)) { const k = text + ' · ' + (type || 'broad'); (groups[k] || (groups[k] = [])).push(where); }
        if (/(^|\s)\+\S/.test(raw)) push('medium', 'Keywords using the retired broad match modifier (+)', where, raw);
        const qs = num(r.qs);
        if (qs != null && qs <= 3) push('medium', 'Keywords with Quality Score 3 or lower', where, raw + ' (QS ' + qs + ')');
        if (/low search volume|below first page|rarely shown|rarely served/i.test(r.status || '')) push('medium', 'Keywords limited by status', where, raw + ': ' + r.status);
        if ('impr' in map && live(r) && num(r.impr) === 0) push('info', 'Active keywords with no impressions', where, raw);
      });
      Object.keys(groups).forEach((k) => { if (groups[k].length > 1) push('high', 'Keywords duplicated across ad groups', groups[k].join(' / '), k); });
    }
    if (d.ads) {
      const src = d.ads;
      src.rows.forEach((r) => {
        const where = whereOf(r), url = (r.finalUrl || '').trim().replace(/^\["?/, '').replace(/"?\]$/, '').trim();
        if (!url) push('high', 'Ads without a final URL', where);
        else if (!/^https:\/\//i.test(url)) push('high', 'Final URLs without HTTPS', where, url);
        else if (/\s/.test(url)) push('high', 'Final URLs containing a space', where, url);
        const hl = src.headlines.map((i) => (r._cells[i] || '').trim()).filter(Boolean);
        const ds = src.descriptions.map((i) => (r._cells[i] || '').trim()).filter(Boolean);
        // shortcut: plain character count; Google counts wide (CJK) characters as 2. Upgrade if such clients appear.
        if (src.headlines.length) {
          if (hl.length < 3) push('high', 'Ads with fewer than 3 headlines', where, hl.length + ' headline(s)');
          hl.filter((x) => x.length > 30 && x.indexOf('{') < 0).forEach((x) => push('high', 'Headlines over 30 characters', where, `"${x}" (${x.length})`));
          const seen = dict();
          hl.forEach((x) => { const k = x.toLowerCase(); if (seen[k]) push('medium', 'Repeated headlines within an ad', where, x); seen[k] = 1; });
        }
        if (src.descriptions.length) {
          if (ds.length < 2) push('high', 'Ads with fewer than 2 descriptions', where, ds.length + ' description(s)');
          ds.filter((x) => x.length > 90 && x.indexOf('{') < 0).forEach((x) => push('high', 'Descriptions over 90 characters', where, `"${x.slice(0, 40)}…" (${x.length})`));
        }
        if (/poor/i.test(r.adStrength || '')) push('medium', 'Ads with Poor ad strength', where);
        if (/disapproved/i.test(r.approval || '')) push('critical', 'Disapproved ads', where, r.approval);
        else if (/limited/i.test(r.approval || '')) push('medium', 'Ads approved (limited)', where, r.approval);
      });
    }
    if (d.settings) qaSettings(d.settings.rows).forEach((x) => push(x[0], x[1], x[2], x[3]));
    const byType = dict();
    issues.forEach((x) => (byType[x.type] || (byType[x.type] = [])).push(x));
    const F = Object.keys(byType).map((t) => {
      const l = byType[t];
      return finding(l[0].sev, `${t}: ${l.length}`, 'For example: ' + l.slice(0, 3).map((x) => x.where + (x.detail ? ' (' + x.detail + ')' : '')).join('; '));
    });
    issues.sort((a, b) => SEV[a.sev] - SEV[b.sev]);
    add(out, [
      kpiRow([['Keyword rows', d.keywords ? fmt(d.keywords.rows.length) : '—'], ['Ad rows', d.ads ? fmt(d.ads.rows.length) : '—'],
        ['Issues', fmt(issues.length)], ['Critical or high', fmt(issues.filter((x) => SEV[x.sev] <= 1).length)]]),
      card('Findings', 'Pre-launch and hygiene checks. Nothing is changed.', null, findingsList(F)),
      card('Every issue', null, issues.length ? h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => download(fileBase() + '_campaign-qa.csv',
        toCsv(['Severity', 'Issue', 'Where', 'Detail'], issues.map((x) => [x.sev, x.type, x.where, x.detail])), 'text/csv') }) : null,
      table(['Severity', 'Issue', 'Where', 'Detail'], issues.map((x) => [x.sev.toUpperCase(), x.type, x.where, x.detail || '—'])))
    ]);
    return F;
  }

  // ------------------------------------------------------------------ Optimisation Plan
  // Turns one client's loaded data into prioritised steps for more conversions and calls.
  // Pure (no page state), so selftest.js can check it. Every step is a suggestion: nothing is changed.
  // Priority 1 = do first (data accuracy, wasted spend, clear wins), 2 = next, 3 = later.
  const MICRO = /page.?view|user.?engagement|scroll|session.?start|first.?visit|engaged.?session|view.?item|time.?on.?site/i;
  const CALLISH = /phone call|call/i;
  function planSteps(data, opts) {
    const steps = [], add = (pri, area, effect, action, why, effort) => steps.push({ pri, area, effect, action, why, effort });
    const camp = (data.reporting && data.reporting.current) || (data.budget && data.budget.main);
    const cur = camp ? curOf(camp.rows) : '', M = (n) => money(n, cur);
    const missing = [];

    // 1. Tracking first: bidding optimises for whatever is marked primary.
    // One step per issue (names listed), so a messy account gives a readable plan.
    const names = (rows) => rows.slice(0, 4).map((r) => `"${r.action}"`).join(', ') + (rows.length > 4 ? ` and ${rows.length - 4} more` : '');
    const tr = data.tracking && data.tracking.main;
    let suspect = false; // browsing events counted as conversions make every CPA below unreliable
    if (tr) {
      const isP = (r) => /primary|^yes$|^true$/i.test(r.optimization || '');
      const prim = tr.rows.filter(isP), convOf = (r) => num(r.conv) || 0;
      const micro = prim.filter((r) => MICRO.test(r.action) || /page view|engagement/i.test(r.category || ''));
      suspect = micro.some((r) => convOf(r) > 0);
      if (micro.length) add(1, 'Tracking', 'Accurate bidding',
        micro.length === 1 ? `Make "${micro[0].action}" a secondary conversion action` : `Make ${micro.length} browsing actions secondary`,
        `${names(micro)} ${micro.length === 1 ? 'is' : 'are'} primary but measure${micro.length === 1 ? 's' : ''} browsing or engagement, not leads or sales` +
        `${suspect ? ` (${fmt(micro.reduce((s, r) => s + convOf(r), 0), 1)} this period)` : ''}. Any campaign using account-default goals bids for ${micro.length === 1 ? 'it' : 'them'} instead of real enquiries.`, '5 min');
      const dead = prim.filter((r) => num(r.conv) === 0 && micro.indexOf(r) < 0);
      if (dead.length) add(1, 'Tracking', 'Accurate bidding',
        dead.length === 1 ? `Fix or demote "${dead[0].action}"` : `Fix or demote ${dead.length} primary actions with no conversions`,
        `${names(dead)}: primary but no conversions this period. The tag or import may be broken, or ${dead.length === 1 ? 'it' : 'they'} should be secondary.`, '15–30 min');
      const every = prim.filter((r) => LEADISH.test((r.category || '') + ' ' + r.action) && /every|many/i.test(r.count || ''));
      if (every.length) add(2, 'Tracking', 'Accurate bidding',
        every.length === 1 ? `Set "${every[0].action}" to count "One" per click` : `Set ${every.length} lead and call actions to count "One" per click`,
        `${names(every)}: repeat calls or forms from one person are counted as several leads, inflating conversions.`, '5 min');
      const cats = dict();
      // Calls and forms are different user actions, so only non-call actions can double count each other.
      prim.forEach((r) => { if (r.category && !CALLISH.test(r.action + ' ' + r.category)) (cats[r.category.toLowerCase()] || (cats[r.category.toLowerCase()] = [])).push(r); });
      Object.keys(cats).forEach((k) => {
        const g = cats[k];
        if (g.length > 1 && g.some((r) => GA.test(r.source || '')) && g.some((r) => r.source && !GA.test(r.source))) {
          add(1, 'Tracking', 'Accurate bidding', `Keep one primary action for "${g[0].category}"`,
            g.map((r) => r.action).join(', ') + ' are all primary and come from GA4 and the Google Ads tag: the same lead is probably counted twice.', '10 min');
        }
      });
      const calls = tr.rows.filter((r) => CALLISH.test((r.category || '') + ' ' + (r.source || '') + ' ' + r.action));
      if (!calls.length) add(2, 'Calls', 'More calls counted', 'Create a "Calls from ads" conversion action',
        'No phone-call conversion action exists, so calls are not counted and bidding cannot aim for them.', '15 min');
      else if (!calls.some(isP)) add(2, 'Calls', 'More calls', `Make a call action primary, e.g. "${calls[0].action}"`,
        'Calls are only secondary, so Smart Bidding does not try to win more of them.', '5 min');
    } else missing.push('conversion actions');

    // 2. Calls: where they come from.
    if (camp && 'phoneCalls' in camp.map) {
      const live = camp.rows.filter((r) => !/paused|removed/i.test(r.status || '') && (num(r.cost) || 0) > 0);
      const withCalls = live.filter((r) => (num(r.phoneCalls) || 0) > 0);
      if (live.length && !withCalls.length) add(1, 'Calls', 'More calls', 'Add call assets (your business number) to the active campaigns',
        `No phone calls from ads this period across ${live.length} spending campaign(s).`, '15 min');
      else live.filter((r) => !(num(r.phoneCalls) || 0)).forEach((r) => add(3, 'Calls', 'More calls', `Add a call asset to "${r.campaign}"`,
        `${withCalls.length} other campaign(s) get calls, this one spent ${M(num(r.cost))} with none.`, '5 min'));
    }

    // 3. Search terms: stop paying for traffic that never converts.
    const st = data['search-terms'] && data['search-terms'].main;
    if (st && 'conv' in st.map) {
      const cost = sum(st.rows, 'cost'), cpa = div(cost, sum(st.rows, 'conv')), conv = dict(), c0 = (r) => num(r.cost) || 0;
      st.rows.forEach((r) => { if ((num(r.conv) || 0) > 0) conv[r.term.toLowerCase()] = 1; });
      const waste = st.rows.filter((r) => !conv[r.term.toLowerCase()] && c0(r) > 0 && c0(r) >= (cpa || 0)).sort((a, b) => c0(b) - c0(a));
      if (waste.length) add(1, 'Search terms', 'Lower CPA, more conversions', `Review ${waste.length} costly non-converting search term${waste.length > 1 ? 's' : ''} as negative candidates`,
        `They spent ${M(waste.reduce((s, r) => s + c0(r), 0))} with no conversions, each at least one CPA (${M(cpa)}). Top: ` +
        waste.slice(0, 3).map((r) => `"${r.term}" ${M(c0(r))}`).join(', ') +
        '. Exclude only the irrelevant ones: relevant terms may still bring calls or store visits that are not credited to the search term. Full list: Search Term Intelligence → Export CSV.', '20 min');
    } else missing.push('search terms');

    // 4. Budget: put money where conversions are cheap (only trustworthy once tracking is clean).
    const caveat = suspect ? ' Fix the tracking steps first: conversions currently include browsing events, so this CPA is unreliable.' : '';
    const bud = data.budget && data.budget.main, days = num((opts.budget || {}).days);
    if (bud && days) {
      const g = groupBy(bud.rows, 'campaign'), total = sum(bud.rows, 'cost'), acpa = div(total, sum(bud.rows, 'conv'));
      Object.keys(g).forEach((name) => {
        const rows = g[name], b = Math.max.apply(null, rows.map((r) => num(r.budget) || 0)), cost = sum(rows, 'cost') || 0, conv = sum(rows, 'conv');
        const cpa = div(cost, conv), util = div(cost / days, b), lost = num(rows[0].lostBudget);
        if (/paused|removed/i.test(rows[0].status || '') || !b) return;
        const limited = (util != null && util >= 0.95) || (lost != null && lost > 10);
        if (limited && cpa != null && acpa != null && cpa <= acpa) {
          add(suspect ? 2 : 1, 'Budget', 'More conversions', `Raise "${name}" daily budget ${M(b)} → ${M(b * 1.2)}`,
            `Limited by budget (uses ${fmt((util || 0) * 100)}%${lost != null ? `, loses ${fmt(lost, 1)}% impression share to budget` : ''}) at CPA ${M(cpa)}, at or below the account's ${M(acpa)}. ` +
            `If CPA holds, about +${fmt((b * 0.2 * 30) / cpa)} conversions a month (estimate).` + caveat, '2 min');
        } else if (limited && cpa != null && acpa != null && cpa > acpa * 1.5) {
          add(2, 'Budget', 'Lower CPA', `Tighten "${name}" before giving it more budget`,
            `Spends its full budget at CPA ${M(cpa)}, over 1.5× the account's ${M(acpa)}. Review its search terms, bids or target CPA.` + caveat, '30 min');
        } else if (util != null && util < 0.6 && cost > 0) {
          add(3, 'Budget', 'More conversions', `Use or move the spare budget in "${name}"`,
            `Spends ${M(cost / days)} of ${M(b)} a day (${fmt(util * 100)}%). Move about ${M(b - cost / days)} a day to a limited campaign with good CPA, or loosen its bids or targeting.`, '10 min');
        }
      });
    } else missing.push('budgets');

    // 5. Keywords and ads: relevance drives CTR, CPC and calls.
    const kw = data.qa && data.qa.keywords, ads = data.qa && data.qa.ads;
    if (kw) {
      const low = kw.rows.filter((r) => { const q = num(r.qs); return q != null && q <= 3; });
      if (low.length) add(2, 'Keywords', 'Lower CPC, more clicks', `Improve or pause ${low.length} keyword${low.length > 1 ? 's' : ''} with Quality Score 3 or lower`,
        'Low Quality Score raises CPC. Group them tightly so ad text and landing page match, e.g. ' + low.slice(0, 3).map((r) => `"${r.keyword}"`).join(', ') + '.', '30–60 min');
      const rare = kw.rows.filter((r) => /rarely|low search volume/i.test(r.status || ''));
      if (rare.length) add(3, 'Keywords', 'More reach', `Review ${rare.length} rarely served keyword${rare.length > 1 ? 's' : ''}`,
        'Broaden the match type or merge them into stronger ad groups so they can serve.', '20 min');
    }
    if (ads) {
      const dis = ads.rows.filter((r) => /disapproved/i.test(r.approval || ''));
      if (dis.length) add(1, 'Ads', 'Ads serving', `Fix ${dis.length} disapproved ad${dis.length > 1 ? 's' : ''}`, 'Disapproved ads do not serve at all.', '15 min');
      const weak = ads.rows.filter((r) => /poor|average/i.test(r.adStrength || '') || ads.headlines.map((i) => (r._cells[i] || '').trim()).filter(Boolean).length < 8);
      if (weak.length) add(2, 'Ads', 'More clicks and calls', `Strengthen ${weak.length} responsive search ad${weak.length > 1 ? 's' : ''}`,
        'Aim for 8 or more distinct headlines including the offer, location and a call to action ("Call now", "Book today"). Ad strength Poor/Average or few headlines limit how often they show.', '20 min');
      const http = ads.rows.filter((r) => /^http:\/\//i.test((r.finalUrl || '').trim()));
      if (http.length) add(2, 'Ads', 'More conversions', `Move ${http.length} final URL${http.length > 1 ? 's' : ''} to https`, 'Insecure landing pages lose visitors and trust.', '10 min');
    } else if (!kw) missing.push('keywords and ads');

    // 6. Trend and value.
    const rep = data.reporting;
    if (rep && rep.current && rep.previous) {
      const c = sum(rep.current.rows, 'cost'), cc = sum(rep.current.rows, 'conv'), p = sum(rep.previous.rows, 'cost'), pc = sum(rep.previous.rows, 'conv');
      const ch = chg(div(c, cc), div(p, pc));
      if (ch != null && ch > 20) add(1, 'Performance', 'Find the cause', 'Investigate the CPA rise before changing bids',
        `CPA ${M(div(p, pc))} → ${M(div(c, cc))} (${sgn(ch)}). Check in this order: tracking changes, search terms, budget limits, then competition.` +
        (suspect ? ' Here tracking is the likely cause: browsing events are counted as conversions.' : ''), '30 min');
      const v = sum(rep.current.rows, 'value');
      if (v != null && cc > 0 && Math.abs(v - cc) <= cc * 0.005) add(3, 'Conversion value', 'Smarter bidding', 'Give conversions a real value',
        'Every conversion is worth 1, so ROAS and value-based bidding are not usable. Set a value per lead or call (e.g. average deal value × close rate).', '15 min');
    }
    steps.sort((a, b) => a.pri - b.pri);
    return { steps, missing };
  }

  // V2 checklists: generated per problem area (only the area a step is about), plus how to validate and how sure we are.
  // Item text has no numbers, so re-seeding the same step never duplicates items or loses ticks.
  const PLAN_CHECKS = {
    'Tracking': ['Open Goals › Conversions and find the actions named in this step', 'Confirm what each action really measures (lead, call or browsing)',
      'Make the change in Google Ads (primary/secondary, counting or tag fix)', 'Record the date you made the change', 'Check conversions a week later'],
    'Search terms': ['Review the listed terms in Search Term Intelligence', 'Mark the ones irrelevant to the business', 'Choose the match type and level for each negative',
      'Add the negatives in Google Ads (or import the Editor CSV)', 'Record the date you added them', 'Check spend and CPA on these terms after two weeks'],
    'Budget': ['Confirm conversion tracking is clean first', 'Check the campaign’s search terms and CPA trend', 'Change the budget in Google Ads',
      'Record the date and the old and new budget in the note', 'Review lost impression share and CPA after two weeks'],
    'Calls': ['Check which campaigns have call assets', 'Add or fix the call asset or call conversion action in Google Ads', 'Record the date you made the change',
      'Check phone calls from ads after two weeks'],
    'Keywords': ['Review the listed keywords and their ad groups', 'Tighten ad text and landing page, or pause the keyword', 'Record the date you made the change',
      'Check Quality Score and CPC after two to four weeks'],
    'Ads': ['Open the listed ads in Google Ads', 'Fix or rewrite them', 'Record the date you made the change',
      'Check approval status and CTR after two weeks'],
    'Performance': ['Open Change History for this period', 'Check tracking, then search terms, then budget limits', 'Write the likely cause in the note', 'Decide on the fix and record it'],
    'Conversion value': ['Agree a value per lead or call with the client', 'Set the conversion values in Google Ads', 'Record the date you made the change', 'Check ROAS next period']
  };
  const PLAN_VALIDATE = {
    'Tracking': 'Conversions per day before vs after the change date (Change History); only real leads and calls stay primary.',
    'Search terms': 'Spend on the excluded terms falls to zero; CPA over the next two to four weeks.',
    'Budget': 'Lost impression share (budget) and conversions in the two to four weeks after the change.',
    'Calls': 'Phone calls from ads in the two weeks after.', 'Keywords': 'Quality Score and average CPC after two to four weeks.',
    'Ads': 'Approval status, then CTR over the next two weeks.', 'Performance': 'CPA back within 20% of the previous period.',
    'Conversion value': 'ROAS shows real values in the next period.'
  };
  const PLAN_CONFIDENCE = { 'Tracking': 'High: read from the conversion settings', 'Conversion value': 'High: value equals the conversion count',
    'Performance': 'Low: the cause is not known yet' };
  const planChecklist = (s) => PLAN_CHECKS[s.area] || ['Make the change in Google Ads', 'Record the date you made the change', 'Check the result after two weeks'];

  function runPlan(d, o, out) {
    if (!state.client) { add(out, h('div', { class: 'card empty', text: 'Choose a client above and click Load live data. The plan is built from that client\'s data.' })); return []; }
    const { steps, missing } = planSteps(state.data, state.opts);
    const effects = (re) => fmt(steps.filter((s) => re.test(s.effect)).length);
    const PRI = { 1: 'Do first', 2: 'Next', 3: 'Later' };
    const WS = window.MMI_WS, cid = live.loaded || '';
    const ruleOfStep = (s) => 'plan:' + (WS ? WS.ruleOf({ title: s.area + ' ' + s.action }) : s.action);

    // V2: each step is stored as a finding of module "plan" (status, note, date, history) with its own checklist.
    if (WS && cid) {
      const r = DATES.get(), items = steps.map((s) => ({ customer_id: cid, module: 'plan', rule: ruleOfStep(s), entity: '',
        severity: s.pri === 1 ? 'high' : s.pri === 2 ? 'medium' : 'low', title: s.action.slice(0, 300), evidence: s.why.slice(0, 2000), period: r.start + ' to ' + r.end }));
      const key = JSON.stringify(items);
      if (o.sentKey !== key) {
        o.sentKey = key;
        (async () => {
          const stored = await WS.record(items);
          if (o.sentKey !== key) return;
          if (!stored) { o.ledgerError = 'Statuses and checklists are unavailable: the workspace store did not respond.'; render(); return; }
          o.ledgerError = ''; o.ledger = {};
          stored.forEach((x) => { o.ledger[x.rule] = x; });
          const seed = [];
          steps.forEach((s) => { const st = o.ledger[ruleOfStep(s)]; if (st) planChecklist(s).forEach((text) => seed.push({ finding_id: st.id, text })); });
          const [list, all] = await Promise.all([WS.addItems(cid, seed), WS.list(cid)]);
          if (o.sentKey !== key) return;
          o.items = {}; (list || []).forEach((i) => { (o.items[i.finding_id] = o.items[i.finding_id] || []).push(i); });
          o.history = (all || []).filter((f) => f.module === 'plan' && !stored.some((x) => x.id === f.id));
          if (location.hash === '#plan') render();
        })();
      }
    }
    o.open = o.open || {};
    const label = (st) => (WS.PLAN_STATUSES.filter((p) => p[0] === st)[0] || [st, st])[1];
    function progress(s) {
      const st = o.ledger && o.ledger[ruleOfStep(s)];
      if (!cid || !WS) return h('span', { class: 'hint', text: 'Checklists need a live client (Load live data).' });
      if (!st) return h('span', { class: 'hint', text: o.ledgerError || 'Loading…' });
      const items = (o.items && o.items[st.id]) || [];
      const summary = h('summary');
      const paint = () => {
        const done = items.filter((i) => i.done).length;
        summary.textContent = `${label(st.status)} · ${done}/${items.length} done (${items.length ? Math.round((done / items.length) * 100) : 0}%)`;
      };
      const date = h('input', { type: 'date', 'aria-label': 'Date you made the change', onchange: async () => {
        const u = await WS.setStatus(st.id, cid, st.status, st.note, date.value); if (u) Object.assign(st, u); else date.value = st.implemented_on || ''; } });
      date.value = st.implemented_on || '';
      const did = h('input', { type: 'text', maxlength: '500', placeholder: 'What you did (actual action, before/after numbers)', 'aria-label': 'What you did', onchange: async () => {
        const u = await WS.setStatus(st.id, cid, st.status, did.value); if (u) Object.assign(st, u); else did.value = st.note; } });
      did.value = st.note || '';
      const newItem = h('input', { type: 'text', maxlength: '300', placeholder: 'Add your own item', 'aria-label': 'New checklist item' });
      const addItem = async () => {
        const text = newItem.value.trim(); if (!text) return;
        const list = await WS.addItems(cid, [{ finding_id: st.id, text, custom: true }]);
        if (!list) return;
        o.items = {}; list.forEach((i) => { (o.items[i.finding_id] = o.items[i.finding_id] || []).push(i); });
        o.open[st.id] = true; render();
      };
      const det = h('details', { class: 'plancheck', ontoggle: () => { o.open[st.id] = det.open; } },
        summary,
        h('div', { class: 'planrow' }, WS.statusSelect(st, (u) => { Object.assign(st, u); paint(); }), h('label', null, 'Changed on ', date)),
        h('ul', { class: 'checklist' }, items.map((i) => {
          const cb = h('input', { type: 'checkbox', 'aria-label': i.text, onchange: async () => {
            const u = await WS.updateItem(i.id, cid, { done: cb.checked }); if (u) { i.done = u.done; paint(); } else cb.checked = i.done; } });
          cb.checked = i.done;
          const note = h('input', { type: 'text', class: 'itemnote', maxlength: '500', placeholder: 'note', 'aria-label': 'Note for ' + i.text, onchange: async () => {
            const u = await WS.updateItem(i.id, cid, { note: note.value }); if (u) i.note = u.note; } });
          note.value = i.note || '';
          return h('li', null, h('label', null, cb, ' ' + i.text + (i.custom ? ' (yours)' : '')), note);
        })),
        h('div', { class: 'planrow' }, newItem, h('button', { class: 'btn iconbtn', type: 'button', text: 'Add', onclick: addItem })),
        did,
        h('div', { class: 'hint', text: 'Confidence: ' + (PLAN_CONFIDENCE[s.area] || 'Medium: based on this period’s figures') }),
        h('div', { class: 'hint', text: 'How to check it worked: ' + (PLAN_VALIDATE[s.area] || 'Compare the same metric before and after the change date.') +
          (st.implemented_on ? ' Change History shows before/after around ' + st.implemented_on + '.' : '') }));
      if (o.open[st.id]) det.open = true;
      paint();
      return det;
    }
    const fPlan = o.fPlan || 'open', isOpen = (s) => { const st = o.ledger && o.ledger[ruleOfStep(s)]; return !st || WS.OPEN[st.status]; };
    const shown = steps.filter((s) => fPlan === 'all' || (fPlan === 'open' ? isOpen(s) : o.ledger && o.ledger[ruleOfStep(s)] && o.ledger[ruleOfStep(s)].status === fPlan));
    const filter = cid && WS ? h('div', { class: 'ccfilters' }, (() => {
      const s = h('select', { 'aria-label': 'Status', onchange: () => { o.fPlan = s.value; render(); } },
        [['open', 'Open (pending)'], ['all', 'All']].concat(WS.PLAN_STATUSES).map(([v, t]) => h('option', { value: v, text: t })));
      s.value = fPlan;
      return h('div', { class: 'filterbox' }, h('label', { text: 'Status' }), s);
    })(), h('span', { class: 'sub', text: `${fmt(shown.length)} of ${fmt(steps.length)} steps shown` })) : null;
    const history = (o.history || []).filter((f) => !WS.OPEN[f.status]);
    add(out, [
      kpiRow([['Steps', fmt(steps.length), 'For ' + state.client], ['Do first', fmt(steps.filter((s) => s.pri === 1).length), 'Data accuracy, waste, clear wins'],
        ['For more conversions', effects(/conversion|CPA|bidding|cause|serving|value/i)], ['For more calls', effects(/call/i)]]),
      missing.length ? h('div', { class: 'connmsg err', role: 'status', text: 'Not checked yet, no data loaded for: ' + missing.join(', ') + '. Use Load live data to include them.' }) : null,
      card('Optimisation plan', 'Suggestions only. Nothing is changed in any account: make each change yourself in Google Ads, then tick it off here. Only you mark a step completed.',
        steps.length ? h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => download(fileBase() + '_optimisation-plan.csv',
          toCsv(['Client', 'Priority', 'Area', 'Step', 'Why', 'Expected effect', 'Effort', 'Status', 'Changed on', 'What you did'], steps.map((s) => {
            const st = o.ledger && o.ledger[ruleOfStep(s)];
            return [state.client, PRI[s.pri], s.area, s.action, s.why, s.effect, s.effort, st ? label(st.status) : '', st ? st.implemented_on : '', st ? st.note : ''];
          })), 'text/csv') }) : null,
        filter,
        table(['Priority', 'Area', 'Step', 'Why (evidence)', 'Expected effect (estimate)', 'Effort', 'Status and checklist'],
          shown.map((s) => [h('span', { class: 'pill ' + (s.pri === 1 ? 'critical' : s.pri === 2 ? 'high' : 'neutral'), text: PRI[s.pri] }), s.area,
            h('strong', { text: s.action }), h('span', { class: 'actionsmall', text: s.why }), s.effect, s.effort, progress(s)]))),
      history.length ? card('Completed and closed earlier', 'Steps from earlier periods that are no longer in today’s plan.', null,
        table(['Step', 'Status', 'Changed on', 'What you did', 'Last updated'], history.map((f) => [f.title, label(f.status), f.implemented_on || '—', f.note || '—', f.updated_at.slice(0, 10)]))) : null
    ]);
    return [];
  }

  // ------------------------------------------------------------------ Change History: what changed, what happened after
  // Before and after are the same number of whole days on each side of the change day (up to 7), so the
  // windows are like-for-like. This shows what happened after a change, not proof that the change caused it.
  function changeVerdict(b, a) {
    const cpaB = div(b.cost, b.conv), cpaA = div(a.cost, a.conv), convCh = chg(a.conv, b.conv), cpaCh = chg(cpaA, cpaB);
    const r = { convCh, cpaCh, cpaB, cpaA };
    if (b.conv + a.conv < 10) return Object.assign(r, { label: 'Insufficient Data', sev: 'info' });
    if (!b.conv) return Object.assign(r, { label: 'Positive Movement', sev: 'info' }); // 0 before, 10+ after
    const better = (convCh >= 15 && (cpaCh == null || cpaCh <= 10)) || (cpaCh != null && cpaCh <= -15 && convCh >= -10);
    const worse = (convCh <= -15 && (cpaCh == null || cpaCh >= -10)) || (cpaCh != null && cpaCh >= 15 && convCh <= 10);
    return Object.assign(r, better ? { label: 'Positive Movement', sev: 'info' } : worse ? { label: 'Negative Movement', sev: 'high' } : { label: 'No Clear Movement', sev: 'info' });
  }
  // "What should I do now?" for one change group: plain guidance from the movement label, the kind of change and overlap.
  // Returns { action, reason, priority, confidence, review } (review = date to look again, or '').
  function changeAdvice(g, today) {
    const what = g.what.toLowerCase(), fields = Object.keys(g.fields || {}).join(' ').toLowerCase(), lab = g.v.label;
    const thick = (g.b.conv || 0) >= 30 && (g.a.conv || 0) >= 30, review = (n) => shiftDay(today, n);
    const area = /budget/.test(what) ? 'Review budget' : /bidding|target|cpc|roas|cpa/.test(fields) ? 'Review bidding strategy'
      : /criterion|keyword/.test(what) ? 'Investigate search terms and keywords' : /\bad\b|asset/.test(what) ? 'Review assets'
      : /url|tracking/.test(fields) ? 'Review landing page and tracking' : 'Investigate the campaign';
    if (lab === 'Too Early to Evaluate') return { action: 'Continue monitoring', reason: `Only ${g.days} full day(s) after the change; conversions still arrive later.`, priority: 'Low', confidence: 'Low', review: review(7) };
    if (lab === 'Insufficient Data') return { action: 'Continue monitoring', reason: 'Under 10 conversions across both windows.', priority: 'Low', confidence: 'Low', review: review(14) };
    if (lab === 'Requires Investigation') return { action: 'Investigate the overlapping changes', reason: `${g.overlap} other change(s) in the same window, so this movement cannot be tied to one change.`, priority: 'Medium', confidence: 'Low', review: '' };
    if (lab === 'Positive Movement') return { action: 'No action required', reason: 'Conversions or CPA improved after the change.' + (g.lag ? ' Recent days may still change.' : ''), priority: 'Low', confidence: thick ? 'Medium' : 'Low', review: g.lag ? review(7) : '' };
    if (lab === 'Negative Movement') return { action: thick && !g.overlap ? area + ', or consider manually reverting' : area,
      reason: 'Conversions fell or CPA rose after the change, with no other change in the window.' + (g.lag ? ' Recent days may still fill in (conversion lag).' : ''),
      priority: thick ? 'High' : 'Medium', confidence: thick ? 'Medium' : 'Low', review: review(7) };
    return { action: 'No action required', reason: 'No clear movement in conversions or CPA.', priority: 'Low', confidence: thick ? 'Medium' : 'Low', review: '' };
  }
  const CHANGE_FIELDS = { required: ['changeTime', 'resourceType'], optional: ['operation', 'campaignId', 'campaign', 'adGroup', 'changedFields', 'before', 'after', 'user', 'tool'] };
  const DAILY_FIELDS = { required: ['day', 'campaignId', 'cost'], optional: ['campaign', 'clicks', 'impr', 'conv', 'phoneCalls', 'currency'] };

  function runChanges(d, o, out) {
    if (!d.changes) { add(out, h('div', { class: 'card empty', text: d.note || 'No changes were made in this account in the chosen period.' })); return []; }
    const daily = d.daily ? d.daily.rows : [], cur = curOf(daily), F = [];
    const zero = () => ({ cost: 0, conv: 0, clicks: 0, calls: 0 });
    const byCampaign = dict(), account = dict();
    daily.forEach((r) => {
      const m = byCampaign[r.campaignId] || (byCampaign[r.campaignId] = dict());
      [m[r.day] || (m[r.day] = zero()), account[r.day] || (account[r.day] = zero())].forEach((t) => {
        t.cost += num(r.cost) || 0; t.conv += num(r.conv) || 0; t.clicks += num(r.clicks) || 0; t.calls += num(r.phoneCalls) || 0;
      });
    });
    const span = (days, from, to) => {
      const t = zero();
      for (let x = from; x <= to; x = shiftDay(x, 1)) { const v = days && days[x]; if (v) { t.cost += v.cost; t.conv += v.conv; t.clicks += v.clicks; t.calls += v.calls; } }
      return t;
    };
    const last = o.dTo || daily.reduce((m, r) => (r.day > m ? r.day : m), '');

    // One group per day, campaign, item type and operation: 40 keyword edits in one sitting are one change.
    const groups = dict();
    d.changes.rows.forEach((r) => {
      const day = String(r.changeTime).slice(0, 10), cid = r.campaignId || '';
      const k = [day, cid, r.resourceType, r.operation].join('|');
      const g = groups[k] || (groups[k] = { day, cid, campaign: r.campaign || (cid ? 'Campaign ' + cid : 'Account level'),
        what: r.resourceType + (r.operation ? ' · ' + r.operation : ''), n: 0, fields: dict(), users: dict() });
      g.n++;
      String(r.changedFields || '').split(',').forEach((f) => { if (f.trim()) g.fields[f.trim()] = 1; });
      if (r.user) g.users[r.user] = 1;
    });
    const list = Object.keys(groups).map((k) => groups[k]).sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0));
    list.forEach((g) => {
      g.days = last ? Math.min(7, Math.max(0, isoDays(shiftDay(g.day, 1), last))) : 0;
      const src = g.cid ? byCampaign[g.cid] : account;
      g.b = span(src, shiftDay(g.day, -g.days), shiftDay(g.day, -1));
      g.a = span(src, shiftDay(g.day, 1), shiftDay(g.day, g.days));
      g.v = g.days < 3 ? { label: 'Too Early to Evaluate', sev: 'info' } : changeVerdict(g.b, g.a);
      // Other changes to the same campaign (or the whole account) inside the windows blur the reading.
      g.overlap = list.filter((x) => x !== g && (!x.cid || !g.cid || x.cid === g.cid) && Math.abs(isoDays(x.day, g.day) - 1) <= Math.max(g.days, 1)).length;
    });
    list.forEach((g) => {
      // Movement with other changes in the window cannot be tied to this change.
      if (g.overlap && /Movement$/.test(g.v.label) && g.v.label !== 'No Clear Movement') g.v = Object.assign({}, g.v, { label: 'Requires Investigation', sev: 'medium' });
      g.lag = !!last && shiftDay(g.day, g.days) >= shiftDay(last, -6); // the after-window includes the last 7 days: conversions may still arrive
      g.advice = changeAdvice(g, todayISO());
    });

    const worse = list.filter((g) => g.v.label === 'Negative Movement'), better = list.filter((g) => g.v.label === 'Positive Movement');
    const unclear = list.filter((g) => g.v.label === 'Requires Investigation');
    const describe = (g) => `${g.day} · ${g.what}${g.n > 1 ? ' ×' + g.n : ''}. Conversions ${fmt(g.b.conv, 1)} → ${fmt(g.a.conv, 1)}, CPA ${money(g.v.cpaB, cur)} → ${money(g.v.cpaA, cur)} (${g.days} days each side).` +
      (g.overlap ? ` ${g.overlap} other change${g.overlap > 1 ? 's' : ''} in the same window, so the cause is unclear.` : '') + ` What to do now: ${g.advice.action}.`;
    worse.slice(0, 5).forEach((g) => F.push(finding('high', 'Negative movement after: ' + g.campaign, describe(g))));
    unclear.slice(0, 5).forEach((g) => F.push(finding('medium', 'Movement with overlapping changes: ' + g.campaign, describe(g))));
    better.slice(0, 5).forEach((g) => F.push(finding('info', 'Positive movement after: ' + g.campaign, describe(g))));
    if (!d.daily) F.push(finding('info', 'No daily performance loaded', 'Before/after numbers need the daily campaign report.'));

    const ba = (b, a, fn) => fn(b) + ' → ' + fn(a);
    // Filters: campaign, kind of change, impact. Counts above stay on all records.
    const opts = (vals) => vals.filter((v, i, a) => a.indexOf(v) === i).sort();
    const pick = (label, key, options) => {
      const sel = h('select', { 'aria-label': label, onchange: () => { o[key] = sel.value; render(); } }, [['', 'All']].concat(options.map((v) => [v, v])).map(([v, t]) => h('option', { value: v, text: t })));
      sel.value = o[key] || '';
      return h('div', { class: 'filterbox' }, h('label', { text: label }), sel);
    };
    const shown = list.filter((g) => (!o.fCamp || g.campaign === o.fCamp) && (!o.fKind || g.what.split(' · ')[0] === o.fKind) && (!o.fImpact || g.v.label === o.fImpact));
    const filters = h('div', { class: 'ccfilters' }, pick('Campaign', 'fCamp', opts(list.map((g) => g.campaign))), pick('Change type', 'fKind', opts(list.map((g) => g.what.split(' · ')[0]))),
      pick('Impact', 'fImpact', ['Positive Movement', 'Negative Movement', 'No Clear Movement', 'Requires Investigation', 'Insufficient Data', 'Too Early to Evaluate']),
      h('span', { class: 'sub', text: `${fmt(shown.length)} of ${fmt(list.length)} change groups` }));
    const rows = shown.map((g) => [g.day, g.campaign, g.what + (g.n > 1 ? ' ×' + g.n : ''), Object.keys(g.fields).slice(0, 4).join(', ') || '—',
      Object.keys(g.users).join(', ') || '—', ba(g.b.cost, g.a.cost, (x) => money(x, cur)), ba(g.b.clicks, g.a.clicks, (x) => fmt(x)),
      ba(g.b.conv, g.a.conv, (x) => fmt(x, 1)), ba(g.v.cpaB, g.v.cpaA, (x) => money(x, cur)),
      ba(g.b.calls, g.a.calls, (x) => fmt(x)), g.days + ' days' + (g.lag ? ' · lag' : ''), g.v.label, g.overlap ? String(g.overlap) : '—',
      h('span', { class: 'actionsmall', text: `${g.advice.action} (${g.advice.priority} priority, ${g.advice.confidence} confidence). ${g.advice.reason}` + (g.advice.review ? ` Look again on ${g.advice.review}.` : '') })]);
    add(out, [
      kpiRow([['Changes', fmt(d.changes.rows.length), o.cFrom ? o.cFrom + ' to ' + o.cTo : ''], ['Change groups', fmt(list.length), 'Same day, campaign and item type'],
        ['Positive movement', fmt(better.length), 'Conversions or CPA improved'], ['Negative movement', fmt(worse.length), fmt(unclear.length) + ' more need investigation (overlapping changes)']]),
      card('What changed, and what happened after', 'Before and after use the same number of whole days (up to 7) on each side of the change day. ' +
        'This shows timing, not cause: check seasonality, conversion lag (recent days are still filling in) and overlapping changes.', null, findingsList(F)),
      card('Changes and performance around them', 'Newest first. Account-level changes are compared with the whole account.',
        h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => download(fileBase() + '_change-impact.csv',
          toCsv(['Date', 'Campaign', 'Change', 'Fields', 'Changed by', 'Conversions before', 'Conversions after', 'Cost before', 'Cost after',
            'Clicks before', 'Clicks after', 'Calls before', 'Calls after', 'Days each side', 'Conversion lag possible', 'Impact', 'Other changes in window',
            'What to do now', 'Priority', 'Confidence', 'Review on'],
          shown.map((g) => [g.day, g.campaign, g.what + (g.n > 1 ? ' x' + g.n : ''), Object.keys(g.fields).join(', '), Object.keys(g.users).join(', '),
            +g.b.conv.toFixed(2), +g.a.conv.toFixed(2), +g.b.cost.toFixed(2), +g.a.cost.toFixed(2), g.b.clicks, g.a.clicks, g.b.calls, g.a.calls, g.days,
            g.lag ? 'Yes' : 'No', g.v.label, g.overlap, g.advice.action, g.advice.priority, g.advice.confidence, g.advice.review])), 'text/csv') }),
        filters,
        table(['Date', 'Campaign', 'Change', 'Fields', 'Changed by', 'Spend', 'Clicks', 'Conversions', 'CPA', 'Calls', 'Window', 'Impact', 'Overlapping', 'What to do now'], rows)),
      card('Every change', 'As recorded by Google Ads. Values are cut short when long.', null,
        table(['Time', 'Item', 'Operation', 'Campaign', 'Ad group', 'Fields', 'Before', 'After', 'Changed by', 'Tool'],
          d.changes.rows.map((r) => [r.changeTime, r.resourceType, r.operation || '—', r.campaign || '—', r.adGroup || '—', r.changedFields || '—',
            r.before || '—', r.after || '—', r.user || '—', r.tool || '—']))),
      h('p', { class: 'hint', text: 'Google Ads keeps change history for 30 days. Conversion action and tag changes are not in it: use Conversion Tracking Doctor for those.' })
    ]);
    return F;
  }

  // ------------------------------------------------------------------ module registry
  const CAMPAIGN_FIELDS = { required: ['campaign', 'cost'], optional: ['clicks', 'impr', 'conv', 'value', 'currency', 'status', 'phoneCalls'] };
  const MODULES = {
    'search-terms': {
      title: 'Search Term Intelligence', eyebrow: 'Search terms · Negatives · Intent',
      desc: 'Find spend on search terms that never convert, recurring wasted words, and the brand vs non-brand split.',
      inputs: [{ key: 'main', label: 'Search terms report',
        fields: { required: ['term', 'cost'], optional: ['campaign', 'adGroup', 'matchType', 'clicks', 'impr', 'conv', 'currency', 'termStatus'] } }],
      controls: [{ key: 'brand', label: 'Brand terms', placeholder: 'comma separated' },
        { key: 'threshold', label: 'Min. cost for candidates', type: 'number', placeholder: 'default: CPA' }],
      run: runSearchTerms },
    reporting: {
      title: 'Client Reporting', eyebrow: 'Period comparison · Draft report',
      desc: 'Turn campaign exports into a draft report that follows your client report template.',
      inputs: [{ key: 'current', label: 'This period: campaign report', fields: CAMPAIGN_FIELDS, autofill: fillPeriod('from', 'to') },
        { key: 'previous', optional: true, label: 'Previous period: campaign report (optional)', fields: CAMPAIGN_FIELDS, autofill: fillPeriod('pfrom', 'pto') }],
      controls: [{ key: 'from', label: 'Period start', type: 'date' }, { key: 'to', label: 'Period end', type: 'date' },
        { key: 'pfrom', label: 'Previous start', type: 'date' }, { key: 'pto', label: 'Previous end', type: 'date' },
        { key: 'platform', label: 'Platforms', placeholder: 'Google Ads' },
        { key: 'targetCpa', label: 'Target CPA', type: 'number' }, { key: 'targetRoas', label: 'Target ROAS', type: 'number' }],
      run: runReporting },
    budget: {
      title: 'Budget Intelligence', eyebrow: 'Pacing · Limited campaigns · Reallocation',
      desc: 'See which campaigns are capped by budget, which leave budget unused, and where CPA says budget could move.',
      inputs: [{ key: 'main', label: 'Campaign report with budgets',
        autofill: (p, o) => { const per = periodOf(p); if (per && !o.days) o.days = String(isoDays(per[0], per[1])); },
        fields: { required: ['campaign', 'cost', 'budget'], optional: ['budgetType', 'budgetName', 'status', 'conv', 'lostBudget', 'currency', 'day'] } }],
      controls: [{ key: 'days', label: 'Days in the export', type: 'number', placeholder: 'e.g. 31' },
        { key: 'planned', label: 'Planned spend for those days', type: 'number', placeholder: 'optional' }],
      run: runBudget },
    tracking: {
      title: 'Conversion Tracking Doctor', eyebrow: 'Primary actions · Duplicates · Status',
      desc: 'Check conversion action settings for double counting, broken tracking and lead actions that count every conversion.',
      inputs: [{ key: 'main', label: 'Conversion actions (Goals › Summary export)',
        fields: { required: ['action'], optional: ['optimization', 'source', 'count', 'category', 'trackStatus', 'conv'] } }],
      run: runTracking },
    plan: {
      title: 'Optimisation Plan', eyebrow: 'Next steps · More conversions and calls',
      desc: 'Prioritised, evidence-based steps for this client, built from its loaded data. Suggestions only: you make each change in Google Ads.',
      inputs: [], run: runPlan },
    qa: {
      title: 'Campaign QA', eyebrow: 'Keywords · Ads · Landing pages',
      desc: 'Catch duplicate keywords, broken final URLs, over-length text and disapprovals before they cost money.',
      inputs: [{ key: 'keywords', optional: true, label: 'Keywords report',
        fields: { required: ['keyword'], optional: ['campaign', 'adGroup', 'matchType', 'status', 'qs', 'impr'] } },
      { key: 'ads', optional: true, label: 'Ads report',
        fields: { required: ['finalUrl'], optional: ['campaign', 'adGroup', 'adStrength', 'approval', 'status'] } }],
      ready: (d) => !!(d.keywords || d.ads || d.settings), run: runQA },
    changes: {
      title: 'Change History', eyebrow: 'What changed · What happened after',
      desc: 'Every change made in this account in the last 30 days, grouped by day and campaign, with conversions, CPA and calls on each side of the change.',
      inputs: [], ready: (d) => !!d.loaded, run: runChanges },
  };
  const ready = (m, d) => (m.ready ? m.ready(d) : m.inputs.every((i) => i.optional || d[i.key]));

  // ------------------------------------------------------------------ state
  const state ={ client: '', data: {}, opts: {}, errors: {} };
  const fileBase = () => todayISO() + '_' + ((state.client || 'client').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'client');

  // Used by static/selftest.html.
  function runWith(id, texts, opts, el) {
    const m = MODULES[id], d = {};
    Object.keys(texts).forEach((k) => {
      const inp = m.inputs.filter((i) => i.key === k)[0];
      d[k] = parseText(texts[k], inp.fields);
      d[k].name = 'test';
    });
    return m.run(d, opts || {}, el || document.createElement('div'));
  }
  window.MMI = { num, decode, parseDelimited, parseText, periodOf, previousPeriod, planSteps, planChecklist, trackingScore, MODULES, runWith, changeVerdict, changeAdvice, qaSettings };

  // ------------------------------------------------------------------ page wiring
  const view = document.getElementById('view-module'), morning = document.getElementById('view-morning');
  if (!view || !morning) return;
  const links = Array.prototype.slice.call(document.querySelectorAll('.side .nav a'));
  const baseTitle = document.title;

  // Only files you chose by hand are lost when switching client; live data can be reloaded, so no question for it.
  const hasFileData = () => Object.keys(MODULES).some((id) => state.data[id] &&
    Object.keys(state.data[id]).some((k) => state.data[id][k] && !state.data[id][k].live));
  function clearClient() {
    live.loaded = ''; // a date change must not bring back the previous client's live data
    Object.keys(MODULES).forEach((id) => {
      state.data[id] = {};
      state.opts[id] = {};
      Object.keys(state.errors).forEach((k) => { if (k.indexOf(id + ':') === 0) delete state.errors[k]; });
    });
  }
  function setClient(name) {
    if (name === state.client) return true;
    if (hasFileData() && !window.confirm(`Switch to ${name ? '"' + name + '"' : 'no client'}? The files you loaded for "${state.client}" will be cleared from this tab.`)) {
      render();
      return false;
    }
    state.client = name;
    clearClient();
    render();
    return true;
  }
  function loadFile(id, inp, file) {
    const key = id + ':' + inp.key, client = state.client;
    const fail = (text) => { delete state.data[id][inp.key]; state.errors[key] = text; render(); };
    if (file.size > 50 * 1024 * 1024) return fail('This file is over 50 MB. Export a shorter date range or fewer columns.');
    const reader = new FileReader();
    reader.onerror = () => fail('The file could not be read.');
    reader.onload = () => {
      if (state.client !== client) return; // client switched while reading: drop the file
      try {
        const p = parseText(decode(reader.result), inp.fields);
        p.name = file.name;
        state.data[id][inp.key] = p;
        if (inp.autofill) inp.autofill(p, state.opts[id] || (state.opts[id] = {}));
        delete state.errors[key];
        render();
      } catch (e) { fail(e.message); }
    };
    reader.readAsArrayBuffer(file);
  }

  // ---------------------------------------------------------------- live Google Ads (local server only)
  const READ = { 'X-MMI-Request': '1' };
  // Dates come from the shared picker (static/daterange.js); `loaded` is the account currently shown live.
  const live = { connection: null, accounts: null, selected: '', loaded: '', busy: false, msg: '' };
  const DATES = window.MMI_DATES;
  const detail = async (res) => { try { return (await res.json()).detail || 'HTTP ' + res.status; } catch (e) { return 'HTTP ' + res.status; } };
  async function loadLiveAccounts() {
    if (location.protocol === 'file:') { live.msg = 'Opened from disk: live Google Ads needs the app\'s server. Open http://127.0.0.1:8000/ instead.'; render(); return; }
    let s;
    try {
      s = await (await fetch('/api/status', { cache: 'no-store' })).json();
    } catch (e) {
      live.msg = 'Not connected: the app\'s server is not running. Start it (see Connections & Settings), then reload this page.';
      render();
      return;
    }
    try {
      const conn = s.connections.filter((c) => c.ads_scope_granted)[0];
      if (!conn) { live.msg = 'No Google account is connected. Go to Connections & Settings and click "Connect Google account".'; render(); return; }
      if (!s.google_ads.enabled) { live.msg = 'Add GOOGLE_ADS_LOGIN_CUSTOMER_ID to .env and restart the app to load Google Ads accounts.'; render(); return; }
      live.connection = conn.connection_id;
      const res = await fetch('/api/google-ads/accounts?connection_id=' + encodeURIComponent(conn.connection_id), { headers: READ, cache: 'no-store' });
      if (!res.ok) throw new Error(await detail(res));
      const all = (await res.json()).accounts.filter((a) => !a.manager);
      live.accounts = all.filter((a) => !a.status || a.status === 'ENABLED').sort((a, b) => (a.name || '').localeCompare(b.name || ''));
      window.dispatchEvent(new Event('mmi:accounts')); // V2 pages with their own account picker (campaign comparison)
      const hidden = all.length - live.accounts.length;
      if (hidden) live.msg = hidden + ' cancelled or suspended account' + (hidden === 1 ? ' is' : 's are') + ' hidden.';
    } catch (e) {
      live.msg = 'Google Ads accounts could not be loaded. ' + e.message;
    }
    render();
  }
  const accountLabel = (a) => (a.name || 'Unnamed account') + ' (' + a.customer_id.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3') + ')';
  async function fetchReport(customerId, from, to, kind) {
    const q = new URLSearchParams({ connection_id: live.connection, customer_id: customerId, start: from, end: to, kind: kind || 'campaigns' });
    const res = await fetch('/api/google-ads/report.csv?' + q, { headers: READ, cache: 'no-store' });
    if (!res.ok) throw new Error(await detail(res));
    return res.text();
  }
  async function loadLive() {
    const acc = (live.accounts || []).filter((a) => a.customer_id === live.selected)[0];
    if (!acc) { live.msg = 'Choose a Google Ads account first.'; render(); return; }
    const range = DATES.get(), from = range.start, to = range.end, days = range.days;
    if (from > todayISO()) { live.msg = 'The start date is in the future, so there is no data yet.'; render(); return; }
    if (!setClient(accountLabel(acc))) return;
    const [pfrom, pto] = range.compareRange || [null, null];
    live.busy = true; live.msg = 'Loading live data from Google Ads…'; render();
    try {
      const id = acc.customer_id;
      // One failed extra report must not block the others, so each failure becomes text.
      const soft = (p) => p.catch((e) => ({ error: e.message }));
      // Change history: Google keeps 30 days. Daily data runs 14 days either side, for the before/after windows.
      const today = todayISO(), oldest = shiftDay(today, -29);
      const cFrom = from > oldest ? from : oldest, cTo = to < today ? to : today, hasChanges = cFrom <= cTo;
      const dFrom = shiftDay(cFrom, -14), dTo = [shiftDay(cTo, 14), shiftDay(today, -1)].sort()[0];
      const [cur, prev, terms, actions, keywords, ads, changes, daily, settings, devCur, devPrev] = await Promise.all([
        fetchReport(id, from, to), pfrom ? soft(fetchReport(id, pfrom, pto)) : null, soft(fetchReport(id, from, to, 'search_terms')),
        soft(fetchReport(id, from, to, 'conversion_actions')), soft(fetchReport(id, from, to, 'keywords')), soft(fetchReport(id, from, to, 'ads')),
        hasChanges ? soft(fetchReport(id, cFrom, cTo, 'changes')) : null, hasChanges ? soft(fetchReport(id, dFrom, dTo, 'daily')) : null,
        soft(fetchReport(id, from, to, 'campaign_settings')), soft(fetchReport(id, from, to, 'device')), pfrom ? soft(fetchReport(id, pfrom, pto, 'device')) : null]);
      if (state.client !== accountLabel(acc)) return; // client changed while loading: drop it
      const parse = (text, inp, label) => {
        if (typeof text !== 'string') return null;
        try { const p = parseText(text, inp.fields); p.name = label; p.live = true; return p; } catch (e) { return null; }
      };
      const label = (a, b) => 'Live Google Ads · ' + a + ' to ' + b, now = label(from, to);
      const current = parse(cur, MODULES.reporting.inputs[0], now);
      if (!current) { live.msg = 'This account has no campaigns with data from ' + from + ' to ' + to + '.'; return; }
      const previous = parse(prev, MODULES.reporting.inputs[1], label(pfrom, pto));
      state.data.reporting = previous ? { current, previous } : { current };
      if (typeof devCur === 'string' && window.MMI_COMPARE) state.data.reporting.device = { cur: window.MMI_COMPARE.parseReport(devCur), prev: typeof devPrev === 'string' ? window.MMI_COMPARE.parseReport(devPrev) : null };
      state.opts.reporting = Object.assign(state.opts.reporting || {}, { from, to, pfrom: previous ? pfrom : '', pto: previous ? pto : '', platform: 'Google Ads' });
      state.data.budget = { main: parse(cur, MODULES.budget.inputs[0], now) };
      state.opts.budget = Object.assign(state.opts.budget || {}, { days: String(days) });

      const filled = ['Client Reporting', 'Budget Intelligence'], empty = [], failed = [];
      const fill = (moduleId, key, text, title) => {
        const name = key === 'ads' ? 'Live Google Ads · active responsive search ads'
          : moduleId === 'search-terms' ? now + ' · Search campaigns only; Performance Max and terms Google hides are not included, so totals are lower than the account’s'
          : now;
        const inp = MODULES[moduleId].inputs.filter((i) => i.key === key)[0], p = parse(text, inp, name);
        if (text && text.error) failed.push(title + ' (' + text.error + ')');
        else if (!p) empty.push(title);
        else { (state.data[moduleId] = state.data[moduleId] || {})[key] = p; if (filled.indexOf(MODULES[moduleId].title) < 0) filled.push(MODULES[moduleId].title); }
      };
      ['search-terms', 'tracking', 'qa'].forEach((m) => { state.data[m] = {}; });
      fill('search-terms', 'main', terms, 'search terms');
      fill('tracking', 'main', actions, 'conversion actions');
      fill('qa', 'keywords', keywords, 'keywords');
      fill('qa', 'ads', ads, 'responsive search ads');
      // V2: campaign settings for Campaign QA, with each campaign's spend and conversions in this period (matched by name).
      if (typeof settings === 'string' && window.MMI_COMPARE) {
        const perf = groupBy(current.rows, 'campaign'), list = window.MMI_COMPARE.parseReport(settings);
        list.forEach((r) => { const g = perf[r.Campaign] || []; r._cost = sum(g, 'cost'); r._conv = sum(g, 'conv'); });
        if (list.length) state.data.qa.settings = { rows: list, live: true, name: 'Live Google Ads · campaign settings' };
      } else if (settings && settings.error) failed.push('campaign settings (' + settings.error + ')');
      const changeList = parse(changes, { fields: CHANGE_FIELDS }, 'Live Google Ads · change history ' + cFrom + ' to ' + cTo);
      state.data.changes = { loaded: true, changes: changeList, daily: parse(daily, { fields: DAILY_FIELDS }, 'Live Google Ads · daily ' + dFrom + ' to ' + dTo),
        note: !hasChanges ? 'Google Ads keeps change history for the last 30 days only, and this period ends before that. Choose a later period.'
          : changes && changes.error ? 'Change history could not be loaded. ' + changes.error
          : 'No changes were made in this account from ' + cFrom + ' to ' + cTo + '.' };
      state.opts.changes = { cFrom, cTo, dTo };
      if (changes && changes.error) failed.push('change history (' + changes.error + ')');
      else if (changeList) filled.push('Change History');
      live.loaded = id;
      live.msg = 'Live data loaded for ' + from + ' to ' + to +
        (previous ? ', compared with ' + pfrom + ' to ' + pto : pfrom ? ' (no campaigns in the comparison period)' : ' (no comparison chosen)') +
        '. Filled in: ' + filled.join(', ') + ' and Optimisation Plan.' +
        (empty.length ? ' No ' + empty.join(', ') + ' in this period.' : '') +
        (failed.length ? ' Could not load: ' + failed.join('; ') + '.' : '') +
        (sum(current.rows, 'cost') || sum(current.rows, 'impr') ? '' : ' Note: Google Ads shows no spend or impressions for this account in this period.');
    } catch (e) {
      live.msg = 'Live data could not be loaded. ' + e.message;
    } finally {
      live.busy = false;
      render();
    }
  }

  const datePicker = () => { const box = h('div'); DATES.mount(box); return box; };
  function liveControls() {
    if (!live.accounts) return live.msg ? h('span', { class: 'sub', text: live.msg }) : null;
    const select = h('select', { id: 'liveAccount', 'aria-label': 'Google Ads account', onchange: () => { live.selected = select.value; } },
      h('option', { value: '', text: 'Choose an account…' }),
      live.accounts.map((a) => h('option', { value: a.customer_id, text: accountLabel(a) })));
    select.value = live.selected;
    return [
      h('div', { class: 'filterbox' }, h('label', { for: 'liveAccount', text: 'Google Ads' }), select),
      datePicker(),
      h('button', { class: 'btn primary', type: 'button', disabled: live.busy, text: live.busy ? 'Loading…' : 'Load live data', onclick: loadLive }),
      live.msg ? h('div', { class: 'hint', role: 'status', style: 'flex-basis:100%', text: live.msg }) : null
    ];
  }

  function clientBar() {
    const el = h('input', { type: 'text', id: 'clientName', value: state.client, placeholder: 'e.g. acme-furniture', maxlength: '80', autocomplete: 'off',
      onchange: () => { live.selected = ''; setClient(el.value.trim()); } });
    const lc = liveControls();
    return [
      lc ? h('section', { class: 'filters' }, lc) : null,
      h('section', { class: 'filters' },
        h('div', { class: 'filterbox' }, h('label', { for: 'clientName', text: 'Client' }), el),
        h('span', { class: 'sub', text: 'One client at a time. Changing it clears every loaded file. Files stay in this tab and are never uploaded.' }))
    ];
  }
  function fileStatus(p, f) {
    const absent = f.optional.filter((x) => !(x in p.map)).map(label);
    return h('div', { class: 'connstatus' },
      h('strong', { text: p.name }), ' · ' + fmt(p.rows.length) + ' rows',
      p.skipped ? ' · ' + fmt(p.skipped) + ' total or summary rows ignored' : '',
      h('div', { class: 'hint', text: 'Columns used: ' + Object.keys(p.map).map(label).join(', ') +
        (p.headlines.length ? ', ' + p.headlines.length + ' headline columns' : '') +
        (absent.length ? '. Not in this file: ' + absent.join(', ') + ' (related checks are skipped).' : '.') }),
      p.preamble.length ? h('div', { class: 'hint', text: 'File header: ' + p.preamble.join(' / ') }) : null);
  }
  function inputCard(id, inp, d) {
    const p = d[inp.key], err = state.errors[id + ':' + inp.key], f = inp.fields;
    const locked = !state.client;
    const file = h('input', { type: 'file', accept: '.csv,.tsv,.txt,text/csv', 'aria-label': inp.label, disabled: locked,
      onchange: () => { if (file.files[0]) loadFile(id, inp, file.files[0]); } });
    return h('div', { class: 'card' },
      h('div', { class: 'cardhead' }, h('div', null, h('div', { class: 'cardtitle', text: inp.label }),
        h('div', { class: 'carddesc', text: 'Needs: ' + f.required.map(label).join(', ') + '. Also uses: ' + f.optional.map(label).join(', ') + '.' }))),
      h('div', { class: 'pad' },
        file,
        locked ? h('div', { class: 'hint', text: 'Choose a Google Ads account above, or type the client name, before loading a file.' }) : null,
        err ? msg('err', err) : null,
        p ? fileStatus(p, f) : null,
        p ? h('div', null, h('button', { class: 'btn', type: 'button', text: 'Remove file', onclick: () => { delete d[inp.key]; render(); } })) : null));
  }
  function control(c, o) {
    const el = h('input', { type: c.type || 'text', id: 'opt-' + c.key, value: o[c.key] || '', placeholder: c.placeholder || null,
      step: c.type === 'number' ? 'any' : null, min: c.type === 'number' ? '0' : null,
      onchange: () => { o[c.key] = el.value.trim(); render(); } });
    return h('div', { class: 'filterbox' }, h('label', { for: el.id, text: c.label }), el);
  }

  function render() {
    const id = location.hash.slice(1), m = MODULES[id];
    links.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === (location.hash || '#')));
    morning.hidden = !!m;
    view.hidden = !m;
    if (!m) { document.title = baseTitle; view.replaceChildren(); return; }
    const d = state.data[id] || (state.data[id] = {}), o = state.opts[id] || (state.opts[id] = {});
    const isLive = m.inputs.some((i) => d[i.key] && d[i.key].live), out = h('div');
    document.title = m.title + ' — Marketing OS';
    view.replaceChildren();
    add(view, [
      h('header', { class: 'top' },
        h('div', null, h('div', { class: 'eyebrow', text: m.eyebrow }), h('h1', { class: 'h1', text: m.title }), h('div', { class: 'sub', text: m.desc })),
        h('div', { class: 'actions' }, isLive ? h('span', { class: 'badge live', text: '● LIVE · GOOGLE ADS' }) : null)),
      clientBar(),
      m.inputs.length ? h('section', { class: 'grid modgrid' }, m.inputs.map((inp) => inputCard(id, inp, d))) : null,
      (m.controls || []).length ? h('section', { class: 'filters' }, m.controls.map((c) => control(c, o))) : null,
      out
    ]);
    if (!ready(m, d)) {
      add(out, h('div', { class: 'card empty', text: live.connection ? 'Choose a Google Ads account above and click "Load live data". You can also load an export file.'
        : 'Live Google Ads data is not available right now (see the message above). You can still load an export file.' }));
      return;
    }
    try { m.run(d, o, out); } catch (e) { add(out, msg('err', 'These checks could not run on this file: ' + e.message)); }
  }
  function onRoute() {
    render();
    const id = location.hash.slice(1);
    if (MODULES[id]) window.scrollTo(0, 0);
    else if (id === 'connections') { const c = document.getElementById('connections'); if (c) c.scrollIntoView(); }
  }
  // Morning Intelligence: click a client to load its full live analysis here.
  // `module` picks the page to open (default Client Reporting); a client already loaded is not fetched again.
  window.MMI.openLive = (customerId, module) => { // same dates as Morning Intelligence: the picker is shared
    live.selected = customerId;
    location.hash = MODULES[module] ? module : 'reporting';
    if (live.loaded !== customerId || live.busy) loadLive();
  };
  // V2: modules in their own files (static/v2/*.js) register here and reuse the shared helpers.
  window.MMI.registerModule = (id, definition) => {
    if (MODULES[id]) throw new Error('Module "' + id + '" already exists'); // never replace an existing module
    MODULES[id] = definition;
    if (location.hash.slice(1) === id) render();
  };
  window.MMI.render = render;
  window.MMI.groupRows = (rows, key) => Object.entries(groupBy(rows, key));
  window.MMI.ui = { h, add, card, table, kpiRow, findingsList, msg, pill, download, toCsv, fmt, money, finding, SEV };
  window.MMI.current = () => ({ accounts: live.accounts || [], loaded: live.loaded, client: state.client, label: accountLabel, connection: live.connection,
    campaigns: state.data.reporting && state.data.reporting.current ? state.data.reporting.current.rows.map((r) => r.campaign).filter((c, i, a) => c && a.indexOf(c) === i) : [],
    reporting: state.data.reporting && state.data.reporting.current ? { current: state.data.reporting.current.rows, previous: state.data.reporting.previous ? state.data.reporting.previous.rows : null,
      actions: state.data.tracking && state.data.tracking.main ? state.data.tracking.main.rows : null,
      period: (state.opts.reporting || {}).from ? state.opts.reporting.from + ' to ' + state.opts.reporting.to : 'Period not stated' } : null,
    changes: state.data.changes && state.data.changes.changes ? state.data.changes.changes.rows.map((r) => ({ day: String(r.changeTime).slice(0, 10), campaign: r.campaign || '', type: r.resourceType })) : [] });
  // New dates: reload the client shown live (about 7 API operations); file-based data is left as it is.
  window.addEventListener('mmi:dates', () => {
    if (live.loaded && !live.busy && state.client && MODULES[location.hash.slice(1)]) { live.selected = live.loaded; loadLive(); }
    else render();
  });

  window.addEventListener('hashchange', onRoute);
  // After sleep or a network drop: fetch the account list again if it never loaded.
  window.addEventListener('online', () => { if (!live.accounts) { live.msg = ''; loadLiveAccounts(); } });
  onRoute();
  loadLiveAccounts();
})();

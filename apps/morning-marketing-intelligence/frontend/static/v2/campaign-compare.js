// V2 Campaign Performance Comparison (inside Morning Intelligence). One Google Ads account at a time: its campaigns
// are compared with each other and with the previous equal period. Never across accounts. Read-only: three reports
// per load (current totals, previous totals, daily trend), cached per account and period in this tab.
(function () {
  'use strict';

  // ------------------------------------------------------------------ dates (ISO strings, day arithmetic in UTC)
  const shift = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const days = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;
  // Google's dates are the account's own days, so "today" comes from the account's time zone.
  function todayIn(tz) {
    try { if (tz) return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()); } catch (e) { /* unknown zone */ }
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  const PRESETS = [['yesterday', 'Yesterday vs previous day'], ['last_7', 'Last 7 days vs previous 7'], ['last_14', 'Last 14 days vs previous 14'],
    ['last_30', 'Last 30 days vs previous 30'], ['mtd', 'Month to date vs same days last month'], ['last_month', 'Last month vs the month before'],
    ['custom', 'Page date range vs previous equal period']];
  const equal = (s, e) => ({ cur: [s, e], prev: [shift(s, -days(s, e)), shift(s, -1)] });
  // Complete days only (up to yesterday in the account's time zone), except a custom range, which is used as chosen.
  function periods(preset, today, custom) {
    const y = shift(today, -1), first = today.slice(0, 8) + '01';
    if (preset === 'yesterday') return equal(y, y);
    const n = { last_7: 7, last_14: 14, last_30: 30 }[preset];
    if (n) return equal(shift(y, -(n - 1)), y);
    if (preset === 'mtd') {
      if (first > y) return null; // the 1st of the month: no complete day yet
      const pStart = shift(first, -1).slice(0, 8) + '01', pEnd = shift(first, -1), e = shift(pStart, days(first, y) - 1);
      return { cur: [first, y], prev: [pStart, e < pEnd ? e : pEnd] };
    }
    if (preset === 'last_month') {
      const end = shift(first, -1), start = end.slice(0, 8) + '01', pEnd = shift(start, -1);
      return { cur: [start, end], prev: [pEnd.slice(0, 8) + '01', pEnd] };
    }
    return custom ? equal(custom[0], custom[1]) : null;
  }

  // ------------------------------------------------------------------ data
  const num = (v) => (window.MMI ? window.MMI.num(v) : (v === '' || v == null ? null : Number(v)));
  const div = (a, b) => (a == null || b == null || !b ? null : a / b);
  function parseReport(text) {
    const rows = window.MMI.parseDelimited(text.replace(/^﻿/, ''), ',');
    const h = rows.findIndex((r) => r[0] === 'Campaign ID' || r[0] === 'Day' || r[0] === 'Device' || r[0] === 'Week' || r[0] === 'Campaign'); // first column of each app report
    if (h < 0) return [];
    const head = rows[h];
    return rows.slice(h + 1).filter((r) => r.length >= head.length).map((r) => {
      const o = {};
      head.forEach((k, i) => { o[k] = (r[i] || '').replace(/^'(?=[=+\-@])/, ''); });
      return o;
    });
  }
  const shareNum = (s) => (!s || /^[<>]/.test(s) ? null : num(s)); // "< 10%" is a range, not a number
  function totalsOf(r) {
    return { cost: num(r.Cost), impr: num(r['Impr.']), clicks: num(r.Clicks), conv: num(r.Conversions), value: num(r['Conv. value']),
      sis: r['Search impr. share'] || '', lostB: r['Search lost IS (budget)'] || '', lostR: r['Search lost IS (rank)'] || '' };
  }
  // Value equal to the conversion count means the default value of 1 per conversion: ROAS would be meaningless.
  function valueValid(rows) {
    const v = rows.reduce((s, r) => s + (num(r['Conv. value']) || 0), 0), c = rows.reduce((s, r) => s + (num(r.Conversions) || 0), 0);
    return v > 0 && !(c > 0 && Math.abs(v - c) <= c * 0.005);
  }
  function kpis(t, okValue) {
    if (!t) return null;
    return Object.assign({}, t, { ctr: div(t.clicks, t.impr), cpc: div(t.cost, t.clicks), cvr: div(t.conv, t.clicks), cpa: div(t.cost, t.conv),
      roas: okValue ? div(t.value, t.cost) : null, value: okValue ? t.value : null,
      sisN: shareNum(t.sis), lostBN: shareNum(t.lostB), lostRN: shareNum(t.lostR) });
  }
  // One item per campaign: attributes from the current period, previous totals matched by campaign ID (null if absent).
  function merge(cur, prev, okValue) {
    const p = {};
    prev.forEach((r) => { p[r['Campaign ID']] = r; });
    return cur.map((r) => ({ id: r['Campaign ID'], name: r.Campaign, type: r['Campaign type'] || 'Other', status: r['Campaign status'],
      budget: num(r.Budget), budgetType: r['Budget type'], shared: r['Shared budget'] === 'Yes',
      cur: kpis(totalsOf(r), okValue), prev: p[r['Campaign ID']] ? kpis(totalsOf(p[r['Campaign ID']]), okValue) : null }));
  }
  // dir: +1 higher is better, -1 lower is better, 0 neither (spend).
  const METRICS = [['cost', 'Spend', 'money', 0], ['impr', 'Impr.', 'int', 1], ['clicks', 'Clicks', 'int', 1], ['ctr', 'CTR', 'pct', 1],
    ['cpc', 'Avg CPC', 'money', -1], ['conv', 'Conversions', 'dec', 1], ['cvr', 'Conv. rate', 'pct', 1], ['cpa', 'CPA', 'money', -1],
    ['value', 'Conv. value', 'money', 1], ['roas', 'ROAS', 'x', 1], ['sisN', 'Search impr. share', 'share', 1],
    ['lostBN', 'Lost IS (budget)', 'share', -1], ['lostRN', 'Lost IS (rank)', 'share', -1]];
  const MET = {};
  METRICS.forEach((m) => { MET[m[0]] = { key: m[0], name: m[1], unit: m[2], dir: m[3] }; });
  function change(key, a, b) {
    if (a == null || b == null) return null;
    const abs = a - b, pct = b ? (abs / b) * 100 : null, dir = MET[key].dir;
    return { abs, pct, tone: !dir || !abs ? 'flat' : abs * dir > 0 ? 'good' : 'bad' };
  }

  // Evidence-backed observations. CPA and conversion-rate comparisons stay within one campaign type.
  const MIN_CONV = 10, MIN_CLICKS = 100;
  function insights(items, ctx) {
    const out = [], F = ctx.format, per = ctx.period;
    const add = (title, detail, investigate) => out.push({ title, detail, investigate, period: per, kind: 'calculated' });
    const top = (key, list) => list.filter((i) => i.cur[key] != null && i.cur[key] > 0).sort((a, b) => b.cur[key] - a.cur[key])[0];
    const vs = (i, key) => (i.prev && i.prev[key] != null ? ` (previous ${F(key, i.prev[key])})` : '');
    const conv = top('conv', items), spend = top('cost', items), value = ctx.okValue ? top('value', items) : null;
    if (conv) add('Highest conversion volume: ' + conv.name, `${F('conv', conv.cur.conv)} conversions${vs(conv, 'conv')}, CPA ${F('cpa', conv.cur.cpa)}.`, 'Check whether it is limited by budget before moving money to it.');
    if (spend) add('Highest spend: ' + spend.name, `${F('cost', spend.cur.cost)}${vs(spend, 'cost')}, ${F('conv', spend.cur.conv)} conversions.`, 'Confirm its conversions justify its share of spend.');
    if (value) add('Highest conversion value: ' + value.name, `${F('value', value.cur.value)}${vs(value, 'value')}, ROAS ${F('roas', value.cur.roas)}.`, 'Check the value per conversion is set as intended.');
    const types = items.map((i) => i.type).filter((t, k, a) => a.indexOf(t) === k);
    types.forEach((t) => {
      const ok = items.filter((i) => i.type === t && (i.cur.conv || 0) >= MIN_CONV && i.cur.cpa != null);
      if (ok.length >= 2) {
        const best = ok.sort((a, b) => a.cur.cpa - b.cur.cpa)[0];
        add(`Lowest CPA among ${t} campaigns: ${best.name}`, `CPA ${F('cpa', best.cur.cpa)} on ${F('conv', best.cur.conv)} conversions (${ok.length} ${t} campaigns with ${MIN_CONV}+ conversions compared).`,
          'Look at what it does differently (search terms, ads, landing page) before changing budgets.');
      }
      const group = items.filter((i) => i.type === t), clicks = group.reduce((s, i) => s + (i.cur.clicks || 0), 0);
      const cvr = div(group.reduce((s, i) => s + (i.cur.conv || 0), 0), clicks);
      group.filter((i) => (i.cur.clicks || 0) >= MIN_CLICKS && cvr && i.cur.cvr != null && i.cur.cvr < cvr / 2).forEach((i) =>
        add('Many clicks, low conversion rate: ' + i.name, `${F('clicks', i.cur.clicks)} clicks at ${F('cvr', i.cur.cvr)} conversion rate, under half the ${t} campaigns' ${F('cvr', cvr)}.`,
          'Review its search terms and landing page; check the conversion action it optimises for.'));
    });
    items.forEach((i) => {
      const c = change('cost', i.cur.cost, i.prev && i.prev.cost), v = change('conv', i.cur.conv, i.prev && i.prev.conv);
      if (c && v && c.pct != null && v.pct != null && c.pct >= 20 && v.pct <= -10 && (i.prev.conv || 0) >= 5)
        add('Spend up, conversions down: ' + i.name, `Spend ${F('cost', i.prev.cost)} → ${F('cost', i.cur.cost)} (+${c.pct.toFixed(0)}%), conversions ${F('conv', i.prev.conv)} → ${F('conv', i.cur.conv)} (${v.pct.toFixed(0)}%).`,
          'Open Change History for this period, then its search terms.');
      const daily = i.budgetType === 'Daily' && !i.shared && i.budget ? div(i.cur.cost, i.budget * ctx.days) : null;
      if ((i.cur.lostBN != null && i.cur.lostBN > 10) || /^>/.test(i.cur.lostB) || (daily != null && daily >= 0.95))
        add('Limited by budget: ' + i.name, `Lost IS (budget) ${i.cur.lostB || '—'}${daily != null ? `, spent ${(daily * 100).toFixed(0)}% of its daily budget × ${ctx.days} days` : ''}.`,
          'If its CPA is acceptable, consider more budget; otherwise tighten targeting first.');
    });
    const thin = items.filter((i) => (i.cur.conv || 0) < MIN_CONV || (i.cur.clicks || 0) < MIN_CLICKS);
    if (thin.length) add(`${thin.length} campaign${thin.length > 1 ? 's' : ''} with too little data to judge`, thin.map((i) => i.name).join(', ') + `: under ${MIN_CONV} conversions or ${MIN_CLICKS} clicks in this period.`,
      'Use a longer period before drawing conclusions about these.');
    return out;
  }
  // Heatmap score per campaign and metric, ranked within its campaign type: +1 best … −1 worst; null = not comparable.
  function heat(items, key) {
    const scores = {}, dir = MET[key].dir;
    items.forEach((i) => { scores[i.id] = null; });
    items.map((i) => i.type).filter((t, k, a) => a.indexOf(t) === k).forEach((t) => {
      const g = items.filter((i) => i.type === t && i.cur[key] != null && (i.cur.clicks || 0) >= MIN_CLICKS);
      if (g.length < 2) return;
      const sorted = g.slice().sort((a, b) => (a.cur[key] - b.cur[key]) * dir);
      sorted.forEach((i, r) => { scores[i.id] = (r / (sorted.length - 1)) * 2 - 1; });
    });
    return scores;
  }

  window.MMI_COMPARE = { periods, todayIn, parseReport, merge, valueValid, change, insights, heat, METRICS };

  // ------------------------------------------------------------------ page
  const mount = document.getElementById('compareMount');
  if (!mount || !window.MMI || !window.MMI.ui || !window.MMI_CHARTS) return;
  const { h, money, fmt, download, toCsv } = window.MMI.ui, C = window.MMI_CHARTS;
  const st = { cid: '', preset: 'last_30', data: null, busy: false, msg: '', type: 'all', status: 'all', selected: null, sort: 'cost', metric: 'conv', scatter: 'conv' };
  const cache = new Map();
  const account = () => window.MMI.current().accounts.filter((a) => a.customer_id === st.cid)[0];

  function show(key, v, cur) {
    if (v == null) return '—';
    const u = MET[key].unit;
    return u === 'money' ? money(v, cur) : u === 'pct' ? fmt(v * 100, 2) + '%' : u === 'share' ? fmt(v, 2) + '%' : u === 'x' ? fmt(v, 2) + '×' : fmt(v, u === 'int' ? 0 : 2);
  }

  async function report(kind, range) {
    const q = new URLSearchParams({ connection_id: window.MMI.current().connection, customer_id: st.cid, start: range[0], end: range[1], kind });
    const res = await fetch('/api/google-ads/report.csv?' + q, { headers: { 'X-MMI-Request': '1' }, cache: 'no-store' });
    if (!res.ok) { let d = 'HTTP ' + res.status; try { d = (await res.json()).detail || d; } catch (e) { /* not JSON */ } throw new Error(d); }
    return parseReport(await res.text());
  }
  async function load() {
    const acc = account();
    if (!acc) { st.msg = 'Choose an account first.'; return draw(); }
    const today = todayIn(acc.time_zone), picker = window.MMI_DATES.get();
    const p = periods(st.preset, today, [picker.start, picker.end]);
    if (!p) { st.msg = 'No complete day in this month yet (today is the 1st in the account’s time zone). Choose another period.'; return draw(); }
    const key = [st.cid, p.cur, p.prev].join('|');
    st.busy = true; st.msg = 'Loading 3 read-only reports from Google Ads…'; draw();
    try {
      const data = cache.get(key) || await (async () => {
        const [cur, prev, daily] = await Promise.all([report('campaign_compare', p.cur), report('campaign_compare', p.prev), report('campaign_daily', p.cur)]);
        const d = { cur, prev, daily, p, today, tz: acc.time_zone || (cur[0] && cur[0]['Time zone']) || '', currency: (cur[0] && cur[0]['Currency code']) || '', at: new Date() };
        cache.set(key, d);
        return d;
      })();
      if (acc.customer_id !== st.cid) return; // the account changed while loading
      st.data = data; st.selected = null; st.msg = '';
    } catch (e) { st.msg = 'Could not load: ' + e.message; }
    st.busy = false;
    draw();
  }

  const pick = (label, value, options, onChange) => {
    const s = h('select', { 'aria-label': label, onchange: () => onChange(s.value) }, options.map(([v, t]) => h('option', { value: v, text: t })));
    s.value = value;
    return h('div', { class: 'filterbox' }, h('label', { text: label }), s);
  };

  function draw() {
    const accs = window.MMI.current().accounts;
    const controls = h('div', { class: 'filters' },
      pick('Account', st.cid, [['', accs.length ? 'Choose an account…' : 'Loading accounts…']].concat(accs.map((a) => [a.customer_id, window.MMI.current().label(a)])),
        (v) => { st.cid = v; st.data = null; st.msg = ''; draw(); }),
      pick('Period', st.preset, PRESETS, (v) => { st.preset = v; draw(); }),
      h('button', { class: 'btn primary', type: 'button', disabled: st.busy || !st.cid, text: st.busy ? 'Loading…' : 'Compare campaigns', onclick: load }));
    const parts = [controls];
    if (st.msg) parts.push(h('div', { class: 'hint', role: 'status', text: st.msg }));
    if (st.data && st.data.cur.length && account()) parts.push(view(st.data));
    else if (st.data) parts.push(h('div', { class: 'empty', text: 'This account has no campaigns with data in this period.' }));
    else if (!st.msg) parts.push(h('div', { class: 'hint', text: 'Pick one account and a period, then Compare campaigns. Each load reads 3 reports (current period, previous period, daily trend); reloading the same account and period reuses them.' }));
    mount.replaceChildren.apply(mount, parts);
  }

  function view(d) {
    const ok = valueValid(d.cur), all = merge(d.cur, d.prev, ok), cur = d.currency, F = (k, v) => show(k, v, cur);
    const types = all.map((i) => i.type).filter((t, k, a) => a.indexOf(t) === k);
    const pool = all.filter((i) => (st.type === 'all' || i.type === st.type) && (st.status === 'all' || i.status === st.status));
    if (!st.selected) st.selected = new Set(all.map((i) => i.id));
    const items = pool.filter((i) => st.selected.has(i.id));
    const dir = MET[st.sort].dir || 1;
    // Missing values sort last, whatever the direction.
    items.sort((a, b) => ((a.cur[st.sort] == null) - (b.cur[st.sort] == null)) || (dir > 0 ? (b.cur[st.sort] - a.cur[st.sort]) : (a.cur[st.sort] - b.cur[st.sort])));
    // A campaign keeps its colour whatever is filtered: slots follow spend rank at load time, top 8 only.
    const slot = {};
    all.slice().sort((a, b) => (b.cur.cost || 0) - (a.cur.cost || 0)).slice(0, 8).forEach((i, k) => { slot[i.id] = 's' + (k + 1); });
    const nDays = days(d.p.cur[0], d.p.cur[1]), period = `${d.p.cur[0]} to ${d.p.cur[1]} vs ${d.p.prev[0]} to ${d.p.prev[1]}`;
    const metrics = METRICS.filter((m) => ok || (m[0] !== 'roas' && m[0] !== 'value'));

    const meta = h('div', { class: 'hint', text: `${period} · ${nDays} days each · account time zone ${d.tz || 'not reported'} · ${cur || 'account currency'} · fetched ${d.at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} (read-only)` +
      (ok ? '' : ' · Conversion value equals the conversion count (value of 1 per conversion), so value and ROAS are not shown.') +
      (st.preset === 'custom' && d.p.cur[1] >= d.today ? ' · Today is still incomplete.' : '') });
    const filters = h('div', { class: 'filters' },
      pick('Type', st.type, [['all', 'All types']].concat(types.map((t) => [t, t])), (v) => { st.type = v; draw(); }),
      pick('Status', st.status, [['all', 'All statuses'], ['Enabled', 'Enabled'], ['Paused', 'Paused']], (v) => { st.status = v; draw(); }),
      pick('Sort by', st.sort, [['cost', 'Spend'], ['conv', 'Conversions'], ['cpa', 'CPA (lowest first)'], ['value', 'Conv. value'], ['roas', 'ROAS'], ['ctr', 'CTR'], ['cvr', 'Conv. rate']].filter((o) => ok || (o[0] !== 'value' && o[0] !== 'roas')), (v) => { st.sort = v; draw(); }),
      pick('Chart metric', st.metric, metrics.filter((m) => m[2] !== 'share').map((m) => [m[0], m[1]]), (v) => { st.metric = v; draw(); }));
    const boxes = h('div', { class: 'cmpcampaigns' },
      h('button', { class: 'btn iconbtn', type: 'button', text: 'Select all', onclick: () => { pool.forEach((i) => st.selected.add(i.id)); draw(); } }),
      h('button', { class: 'btn iconbtn', type: 'button', text: 'Clear', onclick: () => { pool.forEach((i) => st.selected.delete(i.id)); draw(); } }),
      pool.map((i) => {
        const cb = h('input', { type: 'checkbox', onchange: () => { if (cb.checked) st.selected.add(i.id); else st.selected.delete(i.id); draw(); } });
        cb.checked = st.selected.has(i.id);
        return h('label', { class: 'cmpcheck' }, cb, h('span', { class: 'sw ' + (slot[i.id] || 'sother') }), i.name + ' · ' + i.type);
      }));
    if (!items.length) return h('div', null, meta, filters, boxes, h('div', { class: 'empty', text: 'No campaigns selected.' }));

    const mixed = items.map((i) => i.type).filter((t, k, a) => a.indexOf(t) === k).length > 1;
    const cell = (i, key) => {
      const c = change(key, i.cur[key], i.prev && i.prev[key]), curText = key.slice(-1) === 'N' ? (i.cur[key.slice(0, -1)] || '—') : F(key, i.cur[key]);
      const prevText = !i.prev ? 'no data' : key.slice(-1) === 'N' ? (i.prev[key.slice(0, -1)] || '—') : F(key, i.prev[key]);
      return h('td', null, h('div', { text: curText }), h('small', { class: 'delta ' + (c ? c.tone : 'flat'),
        text: 'was ' + prevText + (c ? ` · ${c.abs >= 0 ? '+' : '−'}${F(key, Math.abs(c.abs))}` + (c.pct != null ? ` (${c.pct >= 0 ? '▲ +' : '▼ '}${c.pct.toFixed(1)}%)` : '') : '') }));
    };
    const table = h('div', { class: 'tablewrap' }, h('table', { class: 'cmptable' },
      h('thead', null, h('tr', null, ['Campaign', 'Type', 'Status', 'Daily budget'].concat(metrics.map((m) => m[1])).map((t) => h('th', { text: t })))),
      h('tbody', null, items.map((i) => h('tr', null, h('td', { class: 'client' }, h('span', { class: 'sw ' + (slot[i.id] || 'sother') }), i.name), h('td', { text: i.type }), h('td', { text: i.status }),
        h('td', { text: i.budgetType === 'Daily' ? F('cost', i.budget) + (i.shared ? ' (shared)' : '') : (i.budgetType || '—') }), metrics.map((m) => cell(i, m[0])))))));
    const exportBtn = h('button', { class: 'btn', type: 'button', text: 'Export CSV', onclick: () => {
      const head = ['Campaign', 'Campaign ID', 'Type', 'Status', 'Daily budget'];
      metrics.forEach((m) => head.push(m[1] + ' (current)', m[1] + ' (previous)', m[1] + ' change', m[1] + ' change %'));
      const rows = items.map((i) => {
        const r = [i.name, i.id, i.type, i.status, i.budget];
        metrics.forEach((m) => { const c = change(m[0], i.cur[m[0]], i.prev && i.prev[m[0]]); r.push(i.cur[m[0]], i.prev ? i.prev[m[0]] : null, c ? c.abs : null, c && c.pct != null ? +c.pct.toFixed(2) : null); });
        return r;
      });
      const name = (account().name || st.cid).toLowerCase().replace(/[^a-z0-9]+/g, '-');
      download(`${name}_campaign-comparison_${d.p.cur[0]}_to_${d.p.cur[1]}.csv`, toCsv(head, rows), 'text/csv');
    } });

    // Charts. Bars: chosen metric, current vs previous. Lines: chosen metric by day. Scatter: colour = campaign type (max 3).
    const m = MET[st.metric];
    const bars = C.hbars({ title: m.name + ' by campaign', fmt: (v) => F(m.key, v), series: [{ name: 'Current', cls: 'bar-cur' }, { name: 'Previous', cls: 'bar-prev' }],
      rows: items.filter((i) => i.cur[m.key] != null).map((i) => ({ label: i.name, values: [i.cur[m.key], i.prev ? i.prev[m.key] : null] })) });
    const byDay = {};
    d.daily.forEach((r) => { (byDay[r['Campaign ID']] = byDay[r['Campaign ID']] || {})[r.Day] = r; });
    const dayList = []; for (let x = d.p.cur[0]; x <= d.p.cur[1]; x = shift(x, 1)) dayList.push(x);
    const dayValue = (r) => {
      if (!r) return m.key === 'cost' || m.key === 'clicks' || m.key === 'impr' || m.key === 'conv' ? 0 : null; // no row = the campaign did not serve that day
      const t = kpis(totalsOf(r), ok);
      return t[m.key];
    };
    const lineSeries = items.map((i) => ({ name: i.name, cls: slot[i.id] || 'sother', values: dayList.map((x) => dayValue(byDay[i.id] && byDay[i.id][x])) }))
      .filter(() => MET[m.key].unit !== 'share');
    const typeSlot = {}; types.slice(0, 3).forEach((t, k) => { typeSlot[t] = 's' + (k + 1); });
    const scatterCpa = st.scatter === 'cpa';
    const pts = items.filter((i) => i.cur.cost != null && (scatterCpa ? i.cur.cpa != null : i.cur.conv != null))
      .map((i) => ({ x: i.cur.cost, y: scatterCpa ? i.cur.cpa : i.cur.conv, label: i.name + ' · ' + i.type, cls: typeSlot[i.type] || 'sother' }));
    const scatter = C.scatter({ title: 'Spend versus ' + (scatterCpa ? 'CPA' : 'conversions'), points: pts, xName: 'Spend', yName: scatterCpa ? 'CPA' : 'Conversions',
      fx: (v) => F('cost', v), fy: (v) => F(scatterCpa ? 'cpa' : 'conv', v) });
    const paced = items.filter((i) => i.budgetType === 'Daily' && !i.shared && i.budget && i.status === 'Enabled');
    const pacing = paced.length ? C.hbars({ title: 'Spend versus expected spend', fmt: (v) => F('cost', v), series: [{ name: 'Actual spend', cls: 'bar-cur' }], markerName: 'Expected (daily budget × days)',
      rows: paced.map((i) => ({ label: i.name, values: [i.cur.cost], marker: i.budget * nDays, note: fmt((i.cur.cost / (i.budget * nDays)) * 100, 0) + '%' })) }) : h('div', { class: 'empty', text: 'No enabled campaign with its own daily budget in this selection.' });
    const heatKeys = ['ctr', 'cpc', 'cvr', 'cpa'].concat(ok ? ['roas'] : [], ['sisN']);
    const scores = {}; heatKeys.forEach((k) => { scores[k] = heat(items, k); });
    const heatTable = h('div', { class: 'tablewrap' }, h('table', { class: 'heat' },
      h('thead', null, h('tr', null, h('th', { text: 'Campaign' }), heatKeys.map((k) => h('th', { text: MET[k].name })))),
      h('tbody', null, items.map((i) => h('tr', null, h('td', { class: 'client', text: i.name }), heatKeys.map((k) => {
        const s = scores[k][i.id], tone = s == null ? '' : s >= 0 ? `color-mix(in srgb, var(--div-good) ${Math.round(s * 40)}%, var(--panel))` : `color-mix(in srgb, var(--div-bad) ${Math.round(-s * 40)}%, var(--panel))`;
        return h('td', { style: tone ? 'background:' + tone : null, title: s == null ? 'Not ranked: fewer than 2 comparable ' + i.type + ' campaigns with 100+ clicks' : 'Ranked within ' + i.type + ' campaigns',
          text: k.slice(-1) === 'N' ? (i.cur[k.slice(0, -1)] || '—') : F(k, i.cur[k]) });
      }))))));
    const legend = (entries) => h('div', { class: 'chartlegend' }, entries.map(([cls, text]) => h('span', null, h('span', { class: 'sw ' + cls }), text)));
    const card = (title, desc, body, extra) => h('section', { class: 'card chartcard' }, h('div', { class: 'cardhead' }, h('div', null, h('div', { class: 'cardtitle', text: title }), h('div', { class: 'carddesc', text: desc })), extra || null), h('div', { class: 'pad' }, body));
    const ins = insights(items, { format: F, period, okValue: ok, days: nDays });

    const root = h('div', null, meta, filters, boxes,
      mixed ? h('div', { class: 'connmsg warn', text: 'The selection mixes campaign types (' + items.map((i) => i.type).filter((t, k, a) => a.indexOf(t) === k).join(', ') + '). They are not like-for-like: CPA, conversion rate and the heatmap compare campaigns only within their own type.' }) : null,
      h('div', { class: 'cmphead' }, h('strong', { text: `${items.length} of ${all.length} campaigns` }), exportBtn), table,
      h('div', { class: 'grid chartgrid' },
        card(m.name + ' by campaign', 'Current period against the previous equal period.', [legend([['bar-cur', 'Current'], ['bar-prev', 'Previous']]), bars]),
        card('Daily ' + m.name.toLowerCase(), 'Current period by day. Coloured: the 8 highest-spending campaigns; others grey. Days with no row are no-serving days (0 for counts and spend).',
          MET[m.key].unit === 'share' ? h('div', { class: 'empty', text: 'Impression share is not shown by day.' }) : [legend(items.map((i) => [slot[i.id] || 'sother', i.name])), C.lines({ title: 'Daily ' + m.name, days: dayList, series: lineSeries, fmt: (v) => F(m.key, v) })]),
        card('Spend versus ' + (scatterCpa ? 'CPA' : 'conversions'), 'Each dot is a campaign; colour shows its type.' + (scatterCpa ? ' Campaigns with no conversions have no CPA and are left out.' : ''),
          [legend(types.slice(0, 3).map((t) => [typeSlot[t], t]).concat(types.length > 3 ? [['sother', 'Other types']] : [])), scatter],
          pick('Y axis', st.scatter, [['conv', 'Conversions'], ['cpa', 'CPA']], (v) => { st.scatter = v; draw(); })),
        card('Budget use', `Actual spend against daily budget × ${nDays} days. Budgets are today’s values; a budget changed during the period makes this approximate.`,
          [legend([['bar-cur', 'Actual spend'], ['marker', 'Expected']]), pacing]),
        card('KPI heatmap', 'Blue = better, red = worse, ranked only against campaigns of the same type with 100+ clicks. No colour = not ranked (fewer than 2 such campaigns of that type).', heatTable)),
      h('section', { class: 'card chartcard' }, h('div', { class: 'cardhead' }, h('div', null, h('div', { class: 'cardtitle', text: 'Campaign insights' }),
        h('div', { class: 'carddesc', text: 'Calculated from the figures above for ' + period + '. Observations, not causes: check each before acting.' }))),
      h('div', { class: 'alerts' }, ins.length ? ins.map((x) => h('div', { class: 'alert' }, h('span', { class: 'severity info', text: 'INSIGHT' }),
        h('div', null, h('strong', { text: x.title }), h('small', { text: x.detail + ' Suggested: ' + x.investigate })))) : h('div', { class: 'empty', text: 'Nothing stands out in this selection.' }))));
    // Long lists collapse to 4 rows; filters, sorting and the CSV export always use every campaign.
    const K = window.MMI_COLLAPSE;
    if (K) {
      const kpiBody = root.querySelector('.cmptable tbody'), heatBody = root.querySelector('.heat tbody'), insList = root.lastElementChild.querySelector('.alerts'); // the insights card is last
      K.collapse(kpiBody, 'compare|kpis', { after: kpiBody.closest('.tablewrap') });
      K.collapse(heatBody, 'compare|heat', { after: heatBody.closest('.tablewrap') });
      K.sortable(kpiBody.closest('table'), 'compare|kpis-sort'); K.sortable(heatBody.closest('table'), 'compare|heat-sort');
      if (ins.length) K.collapse(insList, 'compare|insights');
    }
    return root;
  }

  window.addEventListener('mmi:accounts', draw);
  draw();
})();

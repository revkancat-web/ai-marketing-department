// Morning Intelligence: one row per client, each judged only against its own previous period.
// Live Google Ads only: when live data is unavailable the page says why and how to fix it.
// Nothing is summed or compared across clients (CLAUDE.md rule 3), and currencies stay per client.
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);

  const view = { live: false, rows: [], meta: null, loading: true, error: '', ledger: {}, ledgerError: '' };
  const offline = (why) => { view.error = why; view.loading = false; render(); };

  // ------------------------------------------------------------------ numbers
  const div = (a, b) => (a == null || b == null || !b ? null : a / b);
  const chg = (a, b) => (a == null || b == null || !b ? null : ((a - b) / b) * 100);
  const fmt = (n, d) => (n == null || !isFinite(n) ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: d || 0 }));
  const pct = (n) => (n == null ? '—' : (n > 0 ? '+' : '') + fmt(n, 0) + '%');
  function money(n, cur) {
    if (n == null || !isFinite(n)) return '—';
    try { if (/^[A-Z]{3}$/.test(cur || '')) return n.toLocaleString(undefined, { style: 'currency', currency: cur, maximumFractionDigits: n >= 100 ? 0 : 2 }); } catch (e) { /* unknown code */ }
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  // Health of one client against its own previous period. Thresholds are starting points, not rules.
  // Each rule also yields a structured finding (V2): metric, current, comparison, confidence, where to look next.
  function assess(r) {
    if (r.error) return { health: 'Error', reason: r.error, findings: [] };
    const c = r.current, p = r.previous;
    if (!c || (!c.cost && !c.impressions)) return { health: 'No activity', reason: 'No spend or impressions in this period.', findings: [] };
    const cur = r.currency, cpa = div(c.cost, c.conversions), pcpa = p ? div(p.cost, p.conversions) : null;
    const cpaCh = chg(cpa, pcpa), convCh = p ? chg(c.conversions, p.conversions) : null, costCh = p ? chg(c.cost, p.cost) : null;
    const weak = c.conversions < 30 && (!p || p.conversions < 30);
    const low = p ? Math.min(c.conversions, p.conversions) : c.conversions;
    const confidence = !p ? 'low' : low >= 30 ? 'high' : low >= 10 ? 'medium' : 'low';
    const reasons = [], F = [];
    const found = (rule, sev, title, metric, unit, current, comparison, investigate, module) =>
      F.push({ rule, sev, title, metric, unit, current, comparison, investigate, module, confidence, kind: 'actual' });
    let level = 0; // 0 stable, 1 needs attention, 2 critical
    if (c.cost > 0 && !c.conversions && p && p.conversions > 0) {
      level = 2; reasons.push('Conversions dropped to zero while spending ' + money(c.cost, cur) + '. Check tracking first.');
      found('conv_zero', 'critical', 'Conversions dropped to zero', 'Conversions', 'n', c.conversions, p.conversions,
        'Check conversion tracking first: tag firing, recent site changes, conversion action status.', 'tracking');
    }
    if (cpaCh != null && cpaCh > 15) {
      const l = cpaCh > 30 && !weak ? 2 : 1;
      level = Math.max(level, l); reasons.push('CPA ' + money(pcpa, cur) + ' → ' + money(cpa, cur) + ' (' + pct(cpaCh) + ').');
      found('cpa_up', l === 2 ? 'critical' : weak ? 'medium' : 'high', 'CPA up ' + pct(cpaCh), 'CPA', 'money', cpa, pcpa,
        'Look for changes in this period (Change History), new wasted search terms, then budget limits.', 'changes');
    }
    if (convCh != null && convCh < -15 && c.conversions > 0) {
      const l = convCh < -30 && !weak ? 2 : 1;
      level = Math.max(level, l); reasons.push('Conversions ' + fmt(p.conversions, 1) + ' → ' + fmt(c.conversions, 1) + ' (' + pct(convCh) + ').');
      found('conv_down', l === 2 ? 'critical' : weak ? 'medium' : 'high', 'Conversions down ' + pct(convCh), 'Conversions', 'n', c.conversions, p.conversions,
        'Compare campaigns in Client Reporting to see where the drop is, then check Change History and tracking.', 'reporting');
    }
    if (costCh != null && costCh > 30) {
      level = Math.max(level, 1); reasons.push('Spend up ' + pct(costCh) + '.');
      found('spend_up', 'medium', 'Spend up ' + pct(costCh), 'Spend', 'money', c.cost, p.cost,
        'Check budget changes in Change History and whether conversions grew with spend.', 'changes');
    }
    if (weak && level) reasons.push('Under 30 conversions: weak evidence.');
    if (!p && !level) return { health: 'No comparison', reason: 'No comparison period chosen, so changes cannot be judged. Turn on Compare in the date picker.', cpa, cpaCh, findings: F };
    return { health: ['Stable', 'Needs attention', 'Critical'][level], reason: reasons.join(' ') || 'Within normal range against its comparison period.', cpa, cpaCh, findings: F };
  }
  // Signs that "conversions" is not counting leads, or that tracking broke. Each client against itself only.
  const MICRO = /page.?view|engag|scroll|session|first.?visit|store visit|view.?item|time on site/i;
  function sanityFindings(r) {
    const c = r.current, p = r.previous, F = [];
    if (!c || r.error) return F;
    const found = (rule, sev, title, evidence, metric, current, comparison, confidence) => F.push({ rule, sev, title, evidence, metric, unit: 'n',
      current, comparison, confidence, module: 'tracking', kind: 'calculated', investigate: 'Open Conversion Tracking Doctor for this client and check which actions are primary.' });
    // Calls, store visits and directions are counted without a site click, so only the rest must stay below clicks.
    const nonLead = (r.by_action || []).filter((a) => /phone call|store visit|directions|local action/i.test(a.category + ' ' + a.action)).reduce((s, a) => s + a.conversions, 0);
    if (c.conversions >= 10 && c.clicks && c.conversions - nonLead > c.clicks)
      found('conv_exceeds_clicks', 'high', 'Conversions exceed clicks', 'Conversions (' + fmt(c.conversions) + ') exceed clicks (' + fmt(c.clicks) + '): a non-lead action such as a page view, store visit or engagement is probably counted as a primary conversion.',
        'Conversions vs clicks', c.conversions, c.clicks, 'high');
    if (c.clicks >= 50 && !c.conversions && (!p || !p.conversions))
      found('no_conversions', 'high', 'No conversions recorded', 'No conversions from ' + fmt(c.clicks) + ' clicks' + (p ? ' in either period' : '') + ': conversion tracking may be missing.',
        'Conversions', c.conversions, p ? p.conversions : null, 'medium');
    const costCh = p ? chg(c.cost, p.cost) : null;
    if (p && p.conversions >= 10 && c.conversions >= 3 * p.conversions && (costCh == null || costCh < 50))
      found('conv_tripled', 'medium', 'Conversions tripled on flat spend', 'Conversions tripled (' + fmt(p.conversions, 1) + ' → ' + fmt(c.conversions, 1) + ') while spend changed ' + pct(costCh) + ': check for a duplicate tag or a newly primary action.',
        'Conversions', c.conversions, p.conversions, 'medium');
    const by = r.by_action || [], all = by.reduce((s, a) => s + a.conversions, 0);
    // Google's automatic "Local actions - ..." are secondary by default, so they would only add noise here.
    if (by[0] && all >= 10 && by[0].conversions / all >= 0.5 && MICRO.test(by[0].action) && !/^local actions/i.test(by[0].action))
      found('micro_top_action', 'low', 'Browsing action leads all conversions', '"' + by[0].action + '" is ' + fmt((by[0].conversions / all) * 100) + '% of all conversions: make sure it is not a primary action.',
        'Share of all conversions', by[0].conversions, all, 'low');
    return F;
  }
  const sanity = (r) => sanityFindings(r).map((f) => f.evidence);

  const SEVRANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  const OPEN = { new: 1, reviewed: 1, in_progress: 1 };
  const ORDER = { Critical: 0, 'Needs attention': 1, Error: 2, Stable: 3, 'No comparison': 4, 'No activity': 5 };
  window.MMI_ASSESS = assess; // for static/selftest.html
  window.MMI_SANITY = sanity;
  window.MMI_SANITY_FINDINGS = sanityFindings;
  if (!document.getElementById('view-morning')) return; // self-test page: rules only, no page
  const pillClass = (h) => (h === 'Critical' ? 'critical' : h === 'Needs attention' ? 'high' : h === 'Stable' ? 'stable' : 'neutral');

  // ------------------------------------------------------------------ DOM helpers (text only)
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  // Pinned clients and notes live in this browser only (per customer ID).
  const saved = (k, fallback, ok) => { try { const v = JSON.parse(localStorage.getItem(k)); return ok(v) ? v : fallback; } catch (e) { return fallback; } };
  const keep = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* private window: lasts this visit only */ } };
  let pins = saved('mmi-pins', [], Array.isArray);
  const notes = saved('mmi-notes', {}, (v) => !!v && typeof v === 'object' && !Array.isArray(v));
  let editing = '';

  // Every client with its health, flags and findings; each finding carries its stored status when the ledger has it.
  function enriched() {
    return view.rows.map((r) => {
      const a = assess(r), period = view.meta ? view.meta.start + ' to ' + view.meta.end : '';
      const findings = a.findings.concat(sanityFindings(r)).map((f) => {
        const stored = view.ledger['morning|' + r.customer_id + '|' + f.rule];
        return Object.assign({}, f, { customer_id: r.customer_id, client: r.name || 'Unnamed account', currency: r.currency, period,
          comparison_period: view.meta && view.meta.prev_start ? view.meta.prev_start + ' to ' + view.meta.prev_end : '' },
        stored ? { stored, status: stored.status } : null);
      });
      return Object.assign({}, r, a, { findings, flags: sanity(r), pinned: pins.indexOf(r.customer_id) > -1, note: notes[r.customer_id] || '' });
    });
  }
  // One order everywhere (table, alerts): pinned, then health, then largest CPA rise.
  const ranked = () => enriched().sort((a, b) => b.pinned - a.pinned || ORDER[a.health] - ORDER[b.health] || (b.cpaCh || 0) - (a.cpaCh || 0));
  function filtered() {
    const p = $('#platform').value, s = $('#status').value;
    return ranked().filter((r) => (p === 'All' || r.platform === p) &&
      (s === 'All' || (s === 'Pinned' ? r.pinned : s === 'Tracking flag' ? r.flags.length > 0 : r.health === s)));
  }
  function nameCell(r) {
    const td = el('td', 'client'), id = r.customer_id;
    td.setAttribute('data-sort', r.name || ''); // sort by name, not the pin icon
    const pin = el('button', 'pinbtn', r.pinned ? '★' : '☆');
    pin.type = 'button';
    pin.setAttribute('aria-pressed', String(r.pinned));
    pin.setAttribute('aria-label', (r.pinned ? 'Unpin ' : 'Pin ') + (r.name || id));
    pin.addEventListener('click', () => { pins = r.pinned ? pins.filter((x) => x !== id) : pins.concat(id); keep('mmi-pins', pins); render(); });
    td.appendChild(pin);
    if (view.live && id && window.MMI && window.MMI.openLive) {
      const a = el('a', 'client', r.name || 'Unnamed account');
      a.href = '#reporting';
      a.title = 'Open the full live analysis for this client';
      a.addEventListener('click', (e) => { e.preventDefault(); window.MMI.openLive(id); });
      td.appendChild(a);
    } else td.appendChild(document.createTextNode(r.name || 'Unnamed account'));
    const edit = el('button', 'editnote', '✎');
    edit.type = 'button';
    edit.setAttribute('aria-label', 'Edit note for ' + (r.name || id));
    edit.addEventListener('click', () => { editing = id; render(); });
    td.appendChild(edit);
    if (editing === id) {
      const box = el('span', 'note'), inp = el('input');
      let closed = false;
      const done = (save) => {
        if (closed) return;
        closed = true; editing = '';
        if (save) { const v = inp.value.trim().slice(0, 200); if (v) notes[id] = v; else delete notes[id]; keep('mmi-notes', notes); }
        render();
      };
      inp.value = r.note; inp.maxLength = 200; inp.placeholder = 'e.g. promo until 30 Nov';
      inp.setAttribute('aria-label', 'Note for ' + (r.name || id));
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); });
      inp.addEventListener('blur', () => done(true));
      box.appendChild(inp); td.appendChild(box);
      setTimeout(() => inp.focus(), 0);
    } else if (r.note) td.appendChild(el('span', 'note', r.note));
    return td;
  }

  const MODULE_NAMES = { tracking: 'Conversion Tracking Doctor', changes: 'Change History', reporting: 'Client Reporting' };
  const KIND = { actual: 'Reported by Google Ads', calculated: 'Calculated from Google Ads figures' };
  const valueOf = (f, v) => (v == null ? '—' : f.unit === 'money' ? money(v, f.currency) : fmt(v, 1));
  function evidenceOf(f) {
    if (f.evidence) return f.evidence;
    return f.metric + ' ' + valueOf(f, f.comparison) + ' → ' + valueOf(f, f.current) + ' (' + pct(chg(f.current, f.comparison)) + ')';
  }
  function alertBox(f, note) {
    const box = el('div', 'alert'), body = el('div');
    body.append(el('strong', null, f.client + ' — ' + f.title), el('small', null, evidenceOf(f) + (note ? ' · Note: ' + note : '')));
    const abs = f.current != null && f.comparison != null ? f.current - f.comparison : null;
    const rows = [['Campaign', 'All campaigns (account level)'], ['Metric', f.metric], ['Current', valueOf(f, f.current)],
      ['Comparison', valueOf(f, f.comparison)], ['Change', abs == null ? '—' : valueOf(f, abs) + ' (' + pct(chg(f.current, f.comparison)) + ')'],
      ['Period', f.period + (f.comparison_period ? ' vs ' + f.comparison_period : '')], ['Confidence', f.confidence],
      ['Source', KIND[f.kind] || f.kind], ['Detection rule', f.rule], ['What to check', f.investigate || '—']];
    const details = el('details', 'finddetail'), table = el('table');
    details.appendChild(el('summary', null, 'Details'));
    rows.forEach(([k, v]) => { const tr = el('tr'); tr.append(el('th', null, k), el('td', null, v)); table.appendChild(tr); });
    details.appendChild(table);
    const controls = el('div', 'findctl');
    if (f.stored && window.MMI_WS) controls.appendChild(window.MMI_WS.statusSelect(f.stored, (u) => setStored(u)));
    if (f.module && window.MMI && window.MMI.openLive) {
      const a = el('a', null, 'Open ' + (MODULE_NAMES[f.module] || f.module));
      a.href = '#' + f.module;
      a.addEventListener('click', (e) => { e.preventDefault(); window.MMI.openLive(f.customer_id, f.module); });
      controls.appendChild(a);
    }
    body.append(controls, details);
    box.append(el('span', 'severity ' + f.sev, f.sev.toUpperCase()), body);
    return box;
  }
  function setStored(u) {
    view.ledger[u.module + '|' + u.customer_id + '|' + u.rule] = u;
    render();
    window.dispatchEvent(new Event('mmi:morning'));
  }
  // Records today's findings in the local ledger and picks up their statuses. Never calls Google.
  async function syncLedger() {
    if (!window.MMI_WS || !view.live) return;
    const items = [];
    enriched().forEach((r) => r.findings.forEach((f) => {
      if (/^\d{10}$/.test(r.customer_id || '')) items.push({ customer_id: r.customer_id, module: 'morning', rule: f.rule, entity: '',
        severity: f.sev, title: f.title, evidence: evidenceOf(f).slice(0, 2000), period: f.period });
    }));
    const stored = items.length ? await window.MMI_WS.record(items) : [];
    if (stored == null) view.ledgerError = 'statuses unavailable: the workspace store did not respond';
    else { view.ledgerError = ''; stored.forEach((s) => { view.ledger[s.module + '|' + s.customer_id + '|' + s.rule] = s; }); }
    render();
    window.dispatchEvent(new Event('mmi:morning'));
  }
  // For the Website table (static/v2/website.js): the Ads client names to match against.
  window.MMI_MORNING = { rows: () => ranked() };

  function render() {
    const data = filtered(), active = data.filter((r) => r.health !== 'No activity');
    const count = (h) => data.filter((r) => r.health === h).length;
    $('#kAccounts').textContent = fmt(data.length);
    $('#kAccountsNote').textContent = fmt(active.length) + ' with activity · ' + fmt(count('No activity')) + ' without';
    $('#kCritical').textContent = fmt(count('Critical'));
    $('#kAttention').textContent = fmt(count('Needs attention'));
    $('#kCalls').textContent = fmt(data.filter((r) => r.current && r.current.phone_calls > 0).length);
    $('#clientCount').textContent = data.length + ' accounts';

    const tbody = $('#clients');
    tbody.replaceChildren(...data.map((r) => {
      const tr = el('tr'), c = r.current || {};
      const top = (r.by_action || []).slice(0, 3).map((x) => x.action + ' ' + fmt(x.conversions, 1)).join(' · ');
      const pill = el('span', 'pill ' + pillClass(r.health), r.health);
      pill.title = r.reason;
      const health = el('td'); health.appendChild(pill);
      if (r.flags.length) { const t = el('span', 'pill track', 'Tracking?'); t.title = r.flags.join('\n'); health.appendChild(t); }
      tr.append(nameCell(r), el('td', null, r.platform), el('td', null, money(c.cost, r.currency)), el('td', null, fmt(c.conversions, 1)),
        el('td', null, money(r.cpa, r.currency)), el('td', null, pct(r.cpaCh)), el('td', null, fmt(c.phone_calls)),
        el('td', null, fmt(c.call_conversions, 1)), el('td', 'actionsmall', top || '—'), health);
      return tr;
    }));
    if (!data.length) {
      const tr = el('tr'), td = el('td', 'empty', view.loading ? 'Loading live Google Ads data…'
        : !view.live && view.error ? view.error : 'No accounts match these filters.');
      td.colSpan = 10; tr.appendChild(td); tbody.appendChild(tr);
    }

    // Alerts: open findings (resolved and dismissed are hidden), most severe first; pinned clients first within a level.
    const all = [], notesOf = {};
    data.forEach((r) => { notesOf[r.customer_id] = r.note; r.findings.forEach((f) => all.push(f)); });
    const open = all.filter((f) => !f.status || OPEN[f.status]).sort((a, b) => SEVRANK[a.sev] - SEVRANK[b.sev]);
    const alerts = open; // every open finding; the list collapses to 4 but never hides a critical one
    $('#alertsNote').textContent = fmt(open.length) + ' open' + (all.length - open.length ? ' · ' + fmt(all.length - open.length) + ' resolved or dismissed (hidden)' : '') +
      (view.ledgerError ? ' · ' + view.ledgerError : '');
    $('#alerts').replaceChildren(...(alerts.length ? alerts.map((f) => alertBox(f, notesOf[f.customer_id])) : [el('div', 'empty', 'No open findings for this selection.')]));
    if (window.MMI_COLLAPSE) {
      window.MMI_COLLAPSE.collapse($('#alerts'), 'morning|alerts', { keep: alerts.filter((f) => f.sev === 'critical').length });
      if (data.length) window.MMI_COLLAPSE.collapse(tbody, 'morning|clients', { after: tbody.closest('.tablewrap') });
      if (data.length > 1) window.MMI_COLLAPSE.sortable(tbody.closest('table'), 'morning|clients-sort');
    }

    $('#dataBadge').textContent = view.live ? '● LIVE · GOOGLE ADS' : view.loading ? '● CONNECTING…' : '● NOT CONNECTED';
    $('#dataBadge').classList.toggle('live', view.live);
    $('#dataBadge').classList.toggle('off', !view.live && !view.loading);
    $('#updated').textContent = view.loading ? (view.meta || view.rows.length ? 'Refreshing live Google Ads data…' : 'Loading live Google Ads data for every client… (first load can take up to a minute)')
      : view.live ? 'Live · ' + view.meta.start + ' to ' + view.meta.end + (view.meta.prev_start ? ' vs ' + view.meta.prev_start + ' to ' + view.meta.prev_end : ' · no comparison') +
        ' · fetched ' + new Date(view.meta.fetched_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + (view.meta.cached ? ' (cached)' : '') +
        (view.meta.stale ? ' · older data shown: ' + view.meta.warning : '') + (view.error ? ' · last refresh failed: ' + view.error : '')
      : view.error;
  }

  // ------------------------------------------------------------------ live data
  async function loadLive(refresh) {
    if (location.protocol === 'file:') { offline('Opened from disk. Live data needs the app\'s server: open http://127.0.0.1:8000/ instead.'); return; }
    let s;
    try {
      s = await (await fetch('/api/status', { cache: 'no-store' })).json();
    } catch (e) {
      offline('Not connected: the app\'s server is not running. Start it (see Connections & Settings below), then click Refresh view.');
      return;
    }
    try {
      const conn = s.connections.filter((c) => c.ads_scope_granted)[0];
      if (!conn) { offline('No Google account is connected. Click "Connect Google account" in Connections & Settings below.'); return; }
      if (!s.google_ads.enabled) { offline('Add GOOGLE_ADS_LOGIN_CUSTOMER_ID (your manager account) to .env and restart the app.'); return; }
      const r = window.MMI_DATES.get(); // the shared date picker
      view.loading = true;
      render();
      const q = new URLSearchParams({ connection_id: conn.connection_id, start: r.start, end: r.end });
      if (r.compareRange) { q.set('compare_start', r.compareRange[0]); q.set('compare_end', r.compareRange[1]); } else q.set('compare', 'false');
      if (refresh) q.set('refresh', 'true');
      const res = await fetch('/api/google-ads/overview?' + q, { headers: { 'X-MMI-Request': '1' }, cache: 'no-store' });
      const body = await res.json();
      if (!res.ok) throw new Error(body.detail || 'HTTP ' + res.status);
      view.meta = body;
      view.rows = body.accounts.map((a) => Object.assign({}, a, { platform: 'Google Ads', currency: (a.current && a.current.currency) || a.currency }));
      view.live = true; view.error = '';
    } catch (e) {
      view.error = 'Live data could not be loaded: ' + e.message; // keeps the last live figures on screen, if any
    }
    view.loading = false;
    render();
    syncLedger();
  }

  function exportCsv() {
    const cell = (v) => { let s = v == null ? '' : String(v); if (/^[=+\-@]/.test(s)) s = "'" + s; return '"' + s.replace(/"/g, '""') + '"'; };
    const head = ['Client', 'Customer ID', 'Platform', 'Currency', 'Spend', 'Conversions', 'CPA', 'CPA change %', 'Phone calls', 'Call conversions', 'Health', 'Reason', 'Tracking flags'];
    const lines = filtered().map((r) => { const c = r.current || {}; return [r.name, r.customer_id, r.platform, r.currency, c.cost, c.conversions,
      r.cpa == null ? '' : r.cpa.toFixed(2), r.cpaCh == null ? '' : r.cpaCh.toFixed(1), c.phone_calls, c.call_conversions, r.health, r.reason, r.flags.join(' ')].map(cell).join(','); });
    const blob = new Blob(['﻿' + [head.map(cell).join(',')].concat(lines).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const meta = view.meta || {};
    const a = el('a'); a.href = URL.createObjectURL(blob); a.download = 'morning-intelligence_' + (meta.start || 'live') + '_to_' + (meta.end || '') + '.csv';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  ['platform', 'status'].forEach((id) => $('#' + id).addEventListener('change', render));
  window.MMI_DATES.mount($('#dateMount'));
  // Dates changed on another page: refresh this all-clients view only when it is shown again (~85 API operations).
  const shown = () => !$('#view-morning').hidden;
  window.addEventListener('mmi:dates', () => { if (shown()) loadLive(false); else view.stale = true; });
  window.addEventListener('hashchange', () => setTimeout(() => { if (view.stale && shown()) { view.stale = false; loadLive(false); } }, 0));
  // After sleep or a network drop: reconnect by itself when the network is back.
  window.addEventListener('online', () => { if (shown()) loadLive(false); else view.stale = true; });
  $('#refreshBtn').addEventListener('click', () => loadLive(true));
  $('#exportBtn').addEventListener('click', () => { if (view.live) exportCsv(); });
  render();
  loadLive(false);
})();

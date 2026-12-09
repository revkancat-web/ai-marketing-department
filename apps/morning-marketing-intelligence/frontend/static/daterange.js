// One date range shared by every panel: presets, rolling "N days", custom dates and a comparison.
// Changing it anywhere fires a "mmi:dates" event; panels listen and reload. The choice is remembered
// in this browser (localStorage, best effort). Weeks start on Monday, as in Google Ads.
(function () {
  'use strict';
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const parse = (s) => { const p = String(s).split('-').map(Number); return new Date(p[0], p[1] - 1, p[2]); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const days = (a, b) => Math.round((parse(b) - parse(a)) / 864e5) + 1;
  const isIso = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || '') && iso(parse(s)) === s;
  const MAX_DAYS = 400; // the server refuses longer ranges for the all-clients overview

  const PRESETS = [
    ['today', 'Today'], ['yesterday', 'Yesterday'], ['this_week', 'This week (Mon – today)'], ['last_7', 'Last 7 days'],
    ['last_week', 'Last week (Mon – Sun)'], ['last_14', 'Last 14 days'], ['this_month', 'This month'], ['last_30', 'Last 30 days'],
    ['last_month', 'Last month'], ['last_90', 'Last 90 days'], ['last_12m', 'Last 12 months']
  ];
  const NAMES = PRESETS.reduce((m, p) => { m[p[0]] = p[1]; return m; }, { custom: 'Custom' });

  // [start, end] for a preset, relative to `today` (YYYY-MM-DD). "Last N days" end yesterday, like Google Ads.
  function resolve(key, today, n) {
    const y = addDays(today, -1), dow = (parse(today).getDay() + 6) % 7, monthStart = today.slice(0, 8) + '01';
    switch (key) {
      case 'today': return [today, today];
      case 'yesterday': return [y, y];
      case 'this_week': return [addDays(today, -dow), today];
      case 'last_7': return [addDays(y, -6), y];
      case 'last_week': { const mon = addDays(today, -dow - 7); return [mon, addDays(mon, 6)]; }
      case 'last_14': return [addDays(y, -13), y];
      case 'this_month': return [monthStart, today];
      case 'last_30': return [addDays(y, -29), y];
      case 'last_month': { const end = addDays(monthStart, -1); return [end.slice(0, 8) + '01', end]; }
      case 'last_90': return [addDays(y, -89), y];
      case 'last_12m': return [addDays(y, -364), y];
      case 'n_today': return [addDays(today, -(n - 1)), today];
      case 'n_yesterday': return [addDays(y, -(n - 1)), y];
      default: return null;
    }
  }

  function compareRange(start, end, mode) {
    if (mode === 'previous') { const e = addDays(start, -1); return [addDays(e, -(days(start, end) - 1)), e]; }
    if (mode === 'year') {
      const ly = (s) => { const d = parse(s); d.setFullYear(d.getFullYear() - 1); return iso(d); }; // 29 Feb -> 1 Mar
      return [ly(start), ly(end)];
    }
    return null;
  }

  // ------------------------------------------------------------------ shared state
  const KEY = 'mmi-date-range';
  const today = () => iso(new Date());
  const DEFAULT = { preset: 'last_30', n: 30, start: '', end: '', compare: 'previous' };
  function valid(s) {
    if (!s || typeof s !== 'object') return false;
    if (s.preset === 'custom') return isIso(s.start) && isIso(s.end) && s.start <= s.end;
    return !!(NAMES[s.preset] || s.preset === 'n_today' || s.preset === 'n_yesterday') && (!/^n_/.test(s.preset) || (s.n >= 1 && s.n <= MAX_DAYS));
  }
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) { /* storage blocked: use default */ }
  let state = valid(saved) && ['off', 'previous', 'year'].indexOf(saved.compare) > -1 ? saved : Object.assign({}, DEFAULT);

  function rangeOf(s) { return s.preset === 'custom' ? [s.start, s.end] : resolve(s.preset, today(), Number(s.n)); }
  const fmtDay = (s, withYear) => parse(s).toLocaleDateString(undefined, withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
  const fmtRange = (a, b) => (a === b ? fmtDay(a, true) : fmtDay(a, a.slice(0, 4) !== b.slice(0, 4)) + ' – ' + fmtDay(b, true));
  function nameOf(s) { return s.preset === 'n_today' ? s.n + ' days up to today' : s.preset === 'n_yesterday' ? s.n + ' days up to yesterday' : NAMES[s.preset]; }

  function get() {
    const r = rangeOf(state), c = compareRange(r[0], r[1], state.compare);
    return { preset: state.preset, start: r[0], end: r[1], days: days(r[0], r[1]), compare: state.compare, compareRange: c,
      label: nameOf(state) + ' · ' + fmtRange(r[0], r[1]), compareLabel: c ? 'vs ' + fmtRange(c[0], c[1]) : 'No comparison' };
  }
  function set(next) {
    state = Object.assign({}, next);
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* remembered for this page only */ }
    mounted = mounted.filter((m) => document.body.contains(m.root));
    mounted.forEach((m) => m.refresh());
    window.dispatchEvent(new CustomEvent('mmi:dates', { detail: get() }));
  }

  // ------------------------------------------------------------------ picker UI
  let mounted = [];
  function el(tag, attrs, text) {
    const e = document.createElement(tag);
    Object.keys(attrs || {}).forEach((k) => { if (attrs[k] != null) e.setAttribute(k, attrs[k]); });
    if (text != null) e.textContent = text;
    return e;
  }

  function mount(container) {
    const root = el('div', { class: 'drp' });
    const btn = el('button', { type: 'button', class: 'btn drp-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
    const pop = el('div', { class: 'card drp-pop', role: 'dialog', 'aria-label': 'Date range' });
    pop.hidden = true;
    root.append(btn, pop);
    container.replaceChildren(root);

    let draft = null;
    const presets = el('div', { class: 'drp-presets' }), side = el('div', { class: 'drp-custom' });
    pop.append(presets, side);

    const start = el('input', { type: 'date', id: 'drp-start-' + mounted.length }), end = el('input', { type: 'date', id: 'drp-end-' + mounted.length });
    const cmp = el('select', { id: 'drp-cmp-' + mounted.length });
    [['previous', 'Previous period'], ['year', 'Same period last year'], ['off', 'No comparison']].forEach((o) => cmp.appendChild(el('option', { value: o[0] }, o[1])));
    const cmpText = el('div', { class: 'hint' }), err = el('div', { class: 'hint drp-err', role: 'alert' });
    const label = (input, text) => { const l = el('label', { for: input.id }, text); l.appendChild(input); return l; };
    const cancel = el('button', { type: 'button', class: 'btn' }, 'Cancel'), apply = el('button', { type: 'button', class: 'btn primary' }, 'Apply');
    const foot = el('div', { class: 'drp-foot' }); foot.append(cancel, apply);
    side.append(label(start, 'Start date'), label(end, 'End date'), label(cmp, 'Compare'), cmpText, err, foot);

    const nRow = (key, text) => {
      const input = el('input', { type: 'number', min: '1', max: String(MAX_DAYS), 'aria-label': 'Number of ' + text });
      const row = el('div', { class: 'drp-n' }); row.append(input, el('span', null, text));
      input.addEventListener('focus', () => { draft.preset = key; draft.n = Number(input.value) || draft.n; sync(); });
      input.addEventListener('input', () => { const n = Math.round(Number(input.value)); if (n >= 1 && n <= MAX_DAYS) { draft.preset = key; draft.n = n; sync(true); } });
      return { key, row, input };
    };
    const nInputs = [nRow('n_today', 'days up to today'), nRow('n_yesterday', 'days up to yesterday')];
    const presetButtons = PRESETS.concat([['custom', 'Custom']]).map((p) => {
      const b = el('button', { type: 'button', 'data-key': p[0] }, p[1]);
      b.addEventListener('click', () => {
        if (p[0] === 'custom') { const r = rangeOf(draft); draft = Object.assign(draft, { preset: 'custom', start: r[0], end: r[1] }); start.focus(); }
        else draft.preset = p[0];
        sync();
      });
      presets.appendChild(b);
      return b;
    });
    nInputs.forEach((x) => presets.appendChild(x.row));

    function sync(keepN) { // show the draft
      const r = rangeOf(draft);
      presetButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.getAttribute('data-key') === draft.preset)));
      nInputs.forEach((x) => { x.row.classList.toggle('on', draft.preset === x.key); if (!keepN) x.input.value = draft.preset === x.key ? draft.n : 30; });
      start.value = r[0]; end.value = r[1]; start.max = end.max = today(); cmp.value = draft.compare;
      const c = compareRange(r[0], r[1], draft.compare);
      cmpText.textContent = c ? 'Compared with ' + fmtRange(c[0], c[1]) : 'No comparison: changes and health need one.';
      const problem = !isIso(r[0]) || !isIso(r[1]) ? 'Choose both dates.' : r[0] > r[1] ? 'The start date must be on or before the end date.'
        : r[1] > today() ? 'The end date cannot be in the future.' : days(r[0], r[1]) > MAX_DAYS ? 'Choose ' + MAX_DAYS + ' days or less.' : '';
      err.textContent = problem;
      apply.disabled = !!problem;
    }
    const onDate = () => { draft = Object.assign(draft, { preset: 'custom', start: start.value, end: end.value }); sync(); };
    start.addEventListener('change', onDate);
    end.addEventListener('change', onDate);
    cmp.addEventListener('change', () => { draft.compare = cmp.value; sync(true); });

    function outside(e) { if (!root.contains(e.target)) close(); }
    function key(e) { if (e.key === 'Escape') { close(); btn.focus(); } }
    function open() {
      draft = Object.assign({}, state);
      sync();
      pop.hidden = false; btn.setAttribute('aria-expanded', 'true');
      document.addEventListener('mousedown', outside); document.addEventListener('keydown', key);
      (presetButtons.filter((b) => b.getAttribute('aria-pressed') === 'true')[0] || presetButtons[0]).focus();
    }
    function close() {
      pop.hidden = true; btn.setAttribute('aria-expanded', 'false');
      document.removeEventListener('mousedown', outside); document.removeEventListener('keydown', key);
    }
    btn.addEventListener('click', () => (pop.hidden ? open() : close()));
    cancel.addEventListener('click', () => { close(); btn.focus(); });
    apply.addEventListener('click', () => { close(); set(draft); btn.focus(); });

    function refresh() {
      const g = get();
      btn.setAttribute('aria-label', 'Date range: ' + g.label + ', ' + g.compareLabel + '. Change dates');
      btn.replaceChildren(el('span', { 'aria-hidden': 'true' }, '📅 '), el('strong', null, g.label), ' ', el('small', null, g.compareLabel), el('span', { 'aria-hidden': 'true' }, ' ▾'));
    }
    refresh();
    mounted.push({ root, refresh });
    return root;
  }

  window.MMI_DATES = { get, set, mount, resolve, compareRange, days };
})();

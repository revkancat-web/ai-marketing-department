// Home page layout preview. Reads the same overview as the home page, plus one daily report for the chosen
// account. Nothing is summed across accounts. Account names are only ever set as textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  let theme = null;
  try { theme = localStorage.getItem('mmi-theme'); } catch { /* private window */ }
  document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const svg = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); return e; };
  const num = (v) => (v == null ? '–' : Math.round(v).toLocaleString());
  const hour = new Date().getHours();
  $('hello').textContent = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';

  const GROUPS = [['bad', 'Needs attention', 'var(--red)'], ['watch', 'Watch', 'var(--amber)'], ['good', 'Stable', 'var(--green)'], ['none', 'Not judged', 'var(--muted)']];
  const range = window.MMI_DATES.get();
  let connection = '', accounts = [], tab = 'bad', picked = 0;

  const change = (now, before) => (before ? Math.round((now - before) / before * 100) : null);

  // Calls decide when there were at least 10 before, otherwise conversions; fewer than 10 of both is not judged.
  function judge(a) {
    const c = a.current, p = a.previous;
    if (!c.cost) return { group: 'none', why: 'no spend this period', pct: 0 };
    const key = p && p.phone_calls >= 10 ? 'phone_calls' : p && p.conversions >= 10 ? 'conversions' : null;
    if (!key) return { group: 'none', why: 'under 10 calls and conversions before', pct: 0 };
    const pct = change(c[key], p[key]);
    const why = `${key === 'phone_calls' ? 'calls' : 'conversions'} ${num(p[key])} → ${num(c[key])}`;
    return { group: pct <= -30 ? 'bad' : pct <= -15 ? 'watch' : 'good', why, pct };
  }

  const get = async (path, params) => {
    const res = await fetch(path + '?' + new URLSearchParams(params), { headers: { 'X-MMI-Request': '1' }, cache: 'no-store' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'HTTP ' + res.status);
    return res;
  };

  function parseCsv(text) {
    const rows = [[]];
    let cell = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) { if (ch !== '"') cell += ch; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else if (ch === '"') quoted = true;
      else if (ch === ',') { rows[rows.length - 1].push(cell); cell = ''; }
      else if (ch === '\n') { rows[rows.length - 1].push(cell.replace(/\r$/, '')); cell = ''; rows.push([]); }
      else cell += ch;
    }
    return rows.filter((r) => r.length > 1);
  }

  async function daily(a) {
    const res = await get('/api/google-ads/report.csv', { connection_id: connection, customer_id: a.customer_id, start: range.start, end: range.end, kind: 'daily' });
    const [head, ...rows] = parseCsv(await res.text());
    const at = (name) => head.indexOf(name);
    const out = new Map();
    for (let i = 0; i < range.days; i++) {
      const d = new Date(range.start + 'T00:00:00Z');
      d.setUTCDate(d.getUTCDate() + i);
      out.set(d.toISOString().slice(0, 10), { phone_calls: 0, conversions: 0, cost: 0, clicks: 0 });
    }
    rows.forEach((r) => {
      const day = out.get(r[at('Day')]);
      if (!day) return;
      day.phone_calls += Number(r[at('Phone calls')]) || 0;
      day.conversions += Number(r[at('Conversions')]) || 0;
      day.cost += Number(r[at('Cost')]) || 0;
      day.clicks += Number(r[at('Clicks')]) || 0;
    });
    return out;
  }

  function sparkline(values) {
    const s = svg('svg', { viewBox: '0 0 100 36', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    if (values.length > 1) {
      const max = Math.max(...values, 1);
      s.append(svg('polyline', { fill: 'none', stroke: 'var(--violet)', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke',
        points: values.map((v, i) => `${i / (values.length - 1) * 100},${34 - v / max * 32}`).join(' ') }));
    }
    return s;
  }

  function cards(a, series) {
    const c = a.current, p = a.previous || {};
    const days = series ? [...series.values()] : [];
    $('stats').replaceChildren(...[['Calls', 'phone_calls'], ['Conversions', 'conversions'], ['Spend', 'cost'], ['Clicks', 'clicks']].map(([label, key]) => {
      const card = el('div', null, 'card');
      const pct = change(c[key], p[key]);
      // More spend is not good or bad on its own, so it is never coloured.
      const tone = key === 'cost' || !pct ? 'muted' : pct > 0 ? 'up' : 'down';
      card.append(el('span', label, 'muted'), el('b', key === 'cost' ? `${c.currency} ${num(c[key])}` : num(c[key])),
        el('span', pct == null ? 'no earlier figure' : `${pct > 0 ? '▲' : pct < 0 ? '▼' : ''} ${Math.abs(pct)}% vs previous`, tone),
        sparkline(days.map((d) => d[key])));
      return card;
    }));
  }

  function bars(series) {
    const last = [...series].slice(-7);
    const max = Math.max(...last.map(([, d]) => d.phone_calls), 1);
    $('days').replaceChildren(...last.map(([date, d]) => {
      const col = el('div');
      const bar = el('i');
      bar.style.height = `${d.phone_calls / max * 60}px`;
      col.append(el('span', num(d.phone_calls)), bar, el('span', date.slice(8)));
      return col;
    }));
  }

  // GA4 and Search Console for the chosen account. The two lists are read once; a failed read says so.
  const searchDates = window.MMI_SITES.searchRange(range.start, range.end);
  let properties, sites;
  const once = (path, params) => get(path, params).then((r) => r.json()).catch((e) => ({ failed: e.message }));

  async function web(a, index) {
    $('web').replaceChildren();
    $('webMsg').textContent = 'Loading GA4 and Search Console…';
    properties = properties || once('/api/ga4/report', {});
    sites = sites || once('/api/gsc/report', searchDates);
    const [ga, gsc] = await Promise.all([properties, sites]);
    const property = window.MMI_SITES.property(a.name, ga.properties || []);
    const site = window.MMI_SITES.site(a.name, (gsc.sites || []).filter((s) => !s.error));
    const totals = property ? await once('/api/ga4/report', { property_id: property.id, start: range.start, end: range.end, view: 'totals' }) : null;
    if (picked !== index) return;
    const card = (label, now, before, digits, lowerIsBetter) => {
      const box = el('div', null, 'card');
      const pct = now == null ? null : change(now, before);
      const tone = !pct ? 'muted' : (pct > 0) !== !!lowerIsBetter ? 'up' : 'down';
      box.append(el('span', label, 'muted'), el('b', now == null ? '–' : now.toLocaleString(undefined, { maximumFractionDigits: digits })),
        el('span', pct == null ? 'no figure' : `${pct > 0 ? '▲' : pct < 0 ? '▼' : ''} ${Math.abs(pct)}% vs previous`, tone));
      return box;
    };
    const t = totals && totals.totals, p = totals && totals.previous;
    const s = site && site.now && site.now.impressions ? site.now : null;
    $('web').replaceChildren(
      card('GA4 sessions', t ? t.sessions || 0 : null, p && p.sessions, 0),
      card('Key events', t ? t.keyEvents || 0 : null, p && p.keyEvents, 1),
      card('Organic clicks', s ? s.clicks : null, s && site.prev && site.prev.clicks, 0),
      card('Avg. position', s ? s.position : null, s && site.prev && site.prev.position, 1, true));
    const gaNote = ga.failed || (totals && totals.failed) ? 'GA4 couldn’t load: ' + (ga.failed || totals.failed)
      : property ? `GA4 “${property.name}”, ${range.start} to ${range.end}` : 'GA4: no connected property with this account’s name';
    const gscNote = gsc.failed ? 'Search Console couldn’t load: ' + gsc.failed
      : site ? `Search Console ${site.site}, ${searchDates.start} to ${searchDates.end}` : 'Search Console: no site with this account’s name';
    $('webMsg').textContent = `${gaNote} · ${gscNote} · each vs the same length before`;
  }

  async function pick(index) {
    picked = index;
    const a = accounts[index];
    web(a, index);
    $('account').value = index;
    $('daysFor').textContent = '· ' + a.name;
    cards(a, null);
    $('days').replaceChildren(el('span', 'Loading…', 'muted'));
    try {
      const series = await daily(a);
      if (picked !== index) return; // another account was chosen while this one loaded
      cards(a, series);
      bars(series);
    } catch (e) { if (picked === index) $('days').replaceChildren(el('span', 'Couldn’t load daily figures: ' + e.message, 'muted')); }
  }

  function list() {
    $('tabs').replaceChildren(...GROUPS.map(([id, label]) => {
      const b = el('button', `${label} (${accounts.filter((a) => a.verdict.group === id).length})`);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(tab === id));
      b.addEventListener('click', () => { tab = id; list(); });
      return b;
    }));
    const rows = accounts.map((a, i) => [a, i]).filter(([a]) => a.verdict.group === tab).sort((x, y) => x[0].verdict.pct - y[0].verdict.pct);
    $('list').replaceChildren(...(rows.length ? rows.map(([a, i]) => {
      const b = el('button');
      b.type = 'button';
      b.append(el('span', a.name), el('span', a.verdict.why, 'muted'));
      b.addEventListener('click', () => pick(i));
      return b;
    }) : [el('span', 'None.', 'muted')]));
  }

  function ring() {
    const counts = GROUPS.map(([id]) => accounts.filter((a) => a.verdict.group === id).length);
    const total = accounts.length;
    const s = svg('svg', { viewBox: '0 0 42 42', role: 'img', 'aria-label': 'Share of accounts by status' });
    let used = 0;
    GROUPS.forEach(([, , colour], i) => {
      const share = counts[i] / total * 100;
      s.append(svg('circle', { cx: 21, cy: 21, r: 15.915, fill: 'none', stroke: colour, 'stroke-width': 5, 'stroke-dasharray': `${share} ${100 - share}`, 'stroke-dashoffset': 25 - used }));
      used += share;
    });
    const legend = el('div', null, 'legend');
    GROUPS.forEach(([, label, colour], i) => {
      const row = el('div'), dot = el('span', null, 'dot');
      dot.style.background = colour;
      row.append(dot, `${label}: ${counts[i]}`);
      legend.append(row);
    });
    $('ring').replaceChildren(s, legend);
  }

  async function start() {
    const status = await (await fetch('/api/status', { cache: 'no-store' })).json();
    const conn = status.connections.filter((c) => c.ads_scope_granted)[0];
    if (!conn) throw new Error('No Google account is connected. Connect it on the full dashboard.');
    connection = conn.connection_id;
    // Same request as the home page, so both share its 30-minute cache.
    const q = { connection_id: connection, start: range.start, end: range.end };
    if (range.compareRange) [q.compare_start, q.compare_end] = range.compareRange; else q.compare = 'false';
    const body = await (await get('/api/google-ads/overview', q)).json();
    // Only accounts that spent something in either period; accounts that failed to load are counted in the note.
    accounts = body.accounts.filter((a) => a.current && (a.current.cost || (a.previous && a.previous.cost)));
    const failed = body.accounts.filter((a) => a.error).length;
    $('msg').textContent = `${range.label} · ${range.compareLabel}` + (body.stale ? ' · older data shown: ' + body.warning : '') +
      (failed ? ` · ${failed} account(s) couldn’t load` : '') + ' · recent conversions can still rise';
    if (!accounts.length) { $('focus').textContent = 'No accounts with ad spend in this period.'; return; }
    accounts.forEach((a) => { a.verdict = judge(a); });
    accounts.sort((x, y) => x.name.localeCompare(y.name));

    const count = (id) => accounts.filter((a) => a.verdict.group === id).length;
    const judged = accounts.length - count('none');
    $('focus').textContent = `${count('bad')} account(s) need attention · ${count('good')} of ${judged} stable`;
    $('focusBar').style.width = `${judged ? count('good') / judged * 100 : 0}%`;

    accounts.forEach((a, i) => { const o = el('option', a.name); o.value = i; $('account').append(o); });
    $('account').disabled = false;
    $('account').addEventListener('change', () => pick(Number($('account').value)));
    tab = (GROUPS.find(([id]) => count(id)) || GROUPS[0])[0];
    list();
    ring();
    const worst = accounts.map((a, i) => [a, i]).filter(([a]) => a.verdict.group === tab).sort((x, y) => x[0].verdict.pct - y[0].verdict.pct)[0];
    await pick(worst[1]);
  }

  start().catch((e) => { $('msg').textContent = e.message; });
})();

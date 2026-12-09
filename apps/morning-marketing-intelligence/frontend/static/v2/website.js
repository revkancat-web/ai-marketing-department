// Morning Intelligence: GA4 and Search Console beside the Ads clients. Rows are built from whatever the three
// sources return (nothing is hard-coded). A property or site joins a client only on an EXACT normalised name,
// so one client's figures can never land on another's row; anything else gets its own row.
(() => {
  const body = document.getElementById('webRows');
  if (!body) return;
  const note = document.getElementById('webNote');
  let ga = [], gsc = [], ticket = 0, status = '';

  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const { key, searchRange } = window.MMI_SITES; // static/site-match.js

  const api = async (path, params) => {
    const res = await fetch(path + '?' + new URLSearchParams(params), { headers: { 'X-MMI-Request': '1' }, cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || 'HTTP ' + res.status);
    return data;
  };

  const rows = () => {
    const map = new Map();
    const row = (k, name) => { if (!map.has(k)) map.set(k, { name, ga: null, gsc: null, ads: false }); return map.get(k); };
    const clients = window.MMI_MORNING ? window.MMI_MORNING.rows() : [];
    clients.forEach((c) => { row(key(c.name), c.name).ads = true; });
    ga.forEach((p) => {
      const single = ga.filter((x) => x.account === p.account).length === 1;
      const k = [key(p.name), single ? key(p.account) : ''].find((x) => map.has(x)) || key(p.name);
      const r = row(k, p.name);
      if (r.ga) row('ga' + p.id, p.account + ' · ' + p.name).ga = p; else r.ga = p;
    });
    gsc.forEach((s) => {
      const r = row(key(s.site), s.site.replace(/^(sc-domain:|https?:\/\/)/, '').replace(/\/$/, ''));
      if (r.gsc) row('gsc' + s.site, s.site).gsc = s; else r.gsc = s;
    });
    // Not handled by this team (user, Dec 2026).
    const skip = /(?!)/;
    return [...map.values()].filter((r) => (r.ga || r.gsc) && !skip.test([r.name, r.ga && r.ga.name, r.gsc && r.gsc.site].join(' ')))
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  // A drop of 30% or more on a base big enough to mean something.
  const FLAGS = [['GA4 sessions', (r) => r.ga, 'sessions', 100], ['Key events', (r) => r.ga, 'keyEvents', 20], ['Organic clicks', (r) => r.gsc, 'clicks', 50]];

  const cell = (now, before, digits, lowerIsBetter) => {
    const td = el('td');
    if (now == null) { td.textContent = '—'; td.setAttribute('data-sort', ''); return td; }
    td.append(el('span', now.toLocaleString(undefined, { maximumFractionDigits: digits })));
    td.setAttribute('data-sort', String(now));
    if (before) {
      const change = (now - before) / before * 100;
      const good = lowerIsBetter ? change <= 0 : change >= 0;
      const small = el('small', ` ${change >= 0 ? '▲' : '▼'}${Math.abs(change).toFixed(0)}%`);
      small.style.color = good ? 'var(--green)' : 'var(--red)';
      td.append(small);
    }
    return td;
  };

  const draw = () => {
    const list = rows();
    body.replaceChildren(...list.map((r) => {
      const tr = el('tr'), name = el('td', r.name, 'client');
      name.setAttribute('data-sort', r.name);
      name.title = [r.ga && 'GA4: ' + r.ga.name, r.gsc && 'Search Console: ' + r.gsc.site, r.ads ? 'Matched to a Google Ads account' : 'No Google Ads account with this exact name'].filter(Boolean).join('\n');
      const g = r.ga && r.ga.data, s = r.gsc && r.gsc.now && r.gsc.now.impressions ? r.gsc : null;
      const drops = FLAGS.filter(([, source, field, floor]) => {
        const src = source(r);
        const now = field === 'clicks' ? src && src.now : src && src.data && src.data.totals;
        const before = field === 'clicks' ? src && src.prev : src && src.data && src.data.previous;
        return now && before && before[field] >= floor && (now[field] || 0) <= before[field] * 0.7;
      }).map(([label]) => label);
      const check = el('td');
      if (drops.length) check.append(el('span', drops.join(', ') + ' down', 'pill high'));
      else if (r.ga && r.ga.error) check.append(el('span', r.ga.error, 'sub'));
      else check.textContent = '—';
      tr.append(name,
        cell(g ? g.totals.sessions || 0 : null, g && g.previous.sessions, 0),
        cell(g ? g.totals.keyEvents || 0 : null, g && g.previous.keyEvents, 1),
        cell(s ? s.now.clicks : null, s && s.prev && s.prev.clicks, 0),
        cell(s ? s.now.position : null, s && s.prev && s.prev.position, 1, true),
        check);
      return tr;
    }));
    if (!list.length) {
      const tr = el('tr'), td = el('td', status || 'Nothing to show yet.', 'empty');
      td.colSpan = 6; tr.append(td); body.append(tr);
    }
    note.textContent = status;
    if (window.MMI_COLLAPSE && list.length > 1) {
      window.MMI_COLLAPSE.collapse(body, 'morning|website', { after: body.closest('.tablewrap') });
      window.MMI_COLLAPSE.sortable(body.closest('table'), 'morning|website-sort');
    }
  };

  const load = async () => {
    const mine = ++ticket, { start, end } = window.MMI_DATES.get();
    ga = []; gsc = []; status = 'Loading GA4 and Search Console…';
    draw();
    const problems = [];
    const search = searchRange(start, end);
    await Promise.all([
      api('/api/gsc/report', search).then((d) => {
        if (d.connected === false) problems.push('Search Console is not connected');
        else if (mine === ticket) gsc = d.sites.filter((x) => !x.error);
      }).catch((e) => problems.push('Search Console: ' + e.message)),
      (async () => {
        const d = await api('/api/ga4/report', {});
        if (!d.configured) { problems.push('GA4 is not connected'); return; }
        const queue = d.properties.map((p) => ({ ...p }));
        if (mine === ticket) ga = queue.slice();
        const worker = async () => {
          for (let p = queue.shift(); p && mine === ticket; p = queue.shift()) {
            try { p.data = await api('/api/ga4/report', { property_id: p.id, start, end, view: 'totals' }); }
            catch (e) { p.error = e.message; }
          }
        };
        await Promise.all([worker(), worker(), worker()]);
      })().catch((e) => problems.push('GA4: ' + e.message)),
    ]);
    if (mine !== ticket) return;
    status = [`GA4 ${start} to ${end} · Search Console ${search.start} to ${search.end} · each vs the same length before · GA4 properties connected: ${ga.length}`, ...problems].join(' · ');
    draw();
  };

  const shown = () => !document.getElementById('view-morning').hidden;
  let stale = false;
  window.addEventListener('mmi:dates', () => { if (shown()) load(); else stale = true; });
  window.addEventListener('hashchange', () => setTimeout(() => { if (stale && shown()) { stale = false; load(); } }, 0));
  window.addEventListener('mmi:morning', draw); // Ads clients arrived: match them
  document.getElementById('refreshBtn').addEventListener('click', load);
  load();
})();

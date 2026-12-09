// GA4 page. Property, page and event names come from Google: they are only ever set as textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  let theme = null;
  try { theme = localStorage.getItem('mmi-theme'); } catch { /* private window */ }
  document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  const VIEWS = { overview: 'Overview', traffic: 'Traffic sources', ads: 'Google Ads', clicks: 'Ad visits', keywords: 'Keywords', utm: 'UTM tracking', events: 'Events', geo: 'Geography', pages: 'Pages & URLs' };
  const NAMES = { sessions: 'Sessions', totalUsers: 'Users', newUsers: 'New users', engagementRate: 'Engagement rate', keyEvents: 'Key events', eventCount: 'Event count', screenPageViews: 'Views' };
  const NOTES = {
    ads: '. Visits from Google Ads only (google / cpc). Spend and clicks stay in Google Ads.',
    clicks: '. Visits GA4 recorded from Google Ads, grouped from its minute-by-minute data, so counts are close but not exact and differ from billed clicks. Times are in the property’s time zone.',
    keywords: '. Google Ads visits only; Performance Max shows as (not set). Unpaid search keywords are on the Search Console page.',
    utm: '. Google Ads visits are left out (they use auto-tagging, not UTMs). Organic and referral rows are GA4 labels; (not set) means nothing was received.',
  };
  let view = VIEWS[location.hash.slice(1)] ? location.hash.slice(1) : 'overview';
  let ticket = 0; // only the newest request may draw

  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const svg = (tag, attrs) => { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); Object.entries(attrs).forEach(([k, v]) => e.setAttribute(k, v)); return e; };
  const show = (name, v) => (name === 'engagementRate' ? `${(v * 100).toFixed(1)}%` : (Math.round(v * 100) / 100).toLocaleString());
  const day = (s) => new Date(`${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
  const iso = (daysAgo) => { const d = new Date(Date.now() - daysAgo * 864e5); return new Date(d - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10); };

  const get = async (params) => {
    const res = await fetch('/api/ga4/report?' + new URLSearchParams(params), { headers: { 'x-mmi-request': '1' } });
    const body = await res.json();
    if (!res.ok) throw new Error(body.detail || 'Request failed.');
    return body;
  };

  const scores = (data) => {
    const box = el('div', null, 'scores');
    ['sessions', 'totalUsers', 'newUsers', 'engagementRate', 'keyEvents'].forEach((name) => {
      const now = data.totals[name] || 0, before = data.previous[name] || 0;
      const card = el('div', null, 'score');
      const change = before ? (now - before) / before * 100 : null;
      card.append(el('span', NAMES[name]), el('b', show(name, now)),
        el('span', change == null ? 'no earlier data' : `${change >= 0 ? '▲' : '▼'} ${Math.abs(change).toFixed(1)}%`,
          change == null ? '' : change >= 0 ? 'up' : 'down'));
      box.append(card);
    });
    return box;
  };

  const chart = (data) => {
    const box = el('div', null, 'chart'), legend = el('div', null, 'legend');
    const now = data.daily.map((r) => r.sessions), before = data.daily_previous.map((r) => r.sessions);
    const W = 1000, H = 240, left = 48, bottom = 22, top = 10;
    const max = Math.max(1, ...now, ...before), count = Math.max(now.length, before.length, 2);
    const x = (i) => left + i * (W - left - 8) / (count - 1), y = (v) => top + (H - top - bottom) * (1 - v / max);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', role: 'img', 'aria-label': 'Sessions per day' });
    const text = (tx, ty, value, anchor) => { const t = svg('text', { x: tx, y: ty, 'text-anchor': anchor, 'font-size': 11, fill: 'var(--muted)' }); t.textContent = value; s.append(t); };
    [0, 0.5, 1].forEach((f) => { s.append(svg('line', { x1: left, x2: W, y1: y(max * f), y2: y(max * f), stroke: 'var(--line)' })); text(left - 6, y(max * f) + 4, Math.round(max * f).toLocaleString(), 'end'); });
    const path = (values, colour, dash) => s.append(svg('polyline', { points: values.map((v, i) => `${x(i)},${y(v)}`).join(' '), fill: 'none', stroke: colour, 'stroke-width': 2, 'stroke-dasharray': dash, 'vector-effect': 'non-scaling-stroke' }));
    path(before, 'var(--muted)', '5 4');
    path(now, 'var(--blue)', 'none');
    [0, Math.floor((now.length - 1) / 2), now.length - 1].filter((v, i, a) => v >= 0 && a.indexOf(v) === i)
      .forEach((i) => text(x(i), H - 6, day(data.daily[i].key), i === 0 ? 'start' : i === now.length - 1 ? 'end' : 'middle'));
    const guide = svg('line', { y1: top, y2: H - bottom, stroke: 'var(--muted)', visibility: 'hidden' });
    s.append(guide);
    const label = el('span');
    const key = (cls, name) => { const k = el('span'); k.append(el('i', null, cls), name); return k; };
    legend.append(key('', 'This period'), key('prev', 'Previous period'), label);
    s.addEventListener('pointermove', (e) => {
      const r = s.getBoundingClientRect();
      const i = Math.max(0, Math.min(now.length - 1, Math.round(((e.clientX - r.left) / r.width * W - left) / (W - left - 8) * (count - 1))));
      if (!data.daily[i]) return;
      guide.setAttribute('x1', x(i)); guide.setAttribute('x2', x(i)); guide.setAttribute('visibility', 'visible');
      label.textContent = `${day(data.daily[i].key)}: ${now[i].toLocaleString()} sessions (before: ${(before[i] ?? 0).toLocaleString()})`;
    });
    s.addEventListener('pointerleave', () => { guide.setAttribute('visibility', 'hidden'); label.textContent = ''; });
    box.append(legend, s);
    return box;
  };

  const table = ({ title, metrics, rows }) => {
    const card = el('section', null, 'card'), head = el('div', null, 'head'), search = el('input'), scroll = el('div', null, 'scroll');
    search.type = 'search'; search.placeholder = 'Search…'; search.setAttribute('aria-label', `Search ${title}`);
    head.append(el('h2', title), search);
    card.append(head);
    if (!rows.length) { card.append(el('div', 'Nothing recorded in this period.', 'empty')); return card; }
    let sort = metrics[0], down = true;
    const draw = () => {
      const t = el('table'), tr = el('tr'), needle = search.value.toLowerCase();
      [['key', title], ...metrics.map((m) => [m, NAMES[m]])].forEach(([id, name]) => {
        const th = el('th', id === sort ? `${name} ${down ? '↓' : '↑'}` : name);
        th.addEventListener('click', () => { down = id === sort ? !down : id !== 'key'; sort = id; draw(); });
        tr.append(th);
      });
      t.append(tr);
      const top = Math.max(1, ...rows.map((r) => r[metrics[0]]));
      rows.filter((r) => r.key.toLowerCase().includes(needle))
        .sort((a, b) => (sort === 'key' ? a.key.localeCompare(b.key) : a[sort] - b[sort]) * (down ? -1 : 1))
        .forEach((r) => {
          const row = el('tr'), first = el('td', r.key);
          first.style.setProperty('--share', `${r[metrics[0]] / top * 100}%`);
          row.append(first, ...metrics.map((m) => el('td', show(m, r[m] ?? 0))));
          t.append(row);
        });
      scroll.replaceChildren(t);
    };
    search.addEventListener('input', draw);
    draw();
    card.append(scroll);
    return card;
  };

  // One row per ad visit, with a "converted only" switch, search and a spreadsheet download.
  const visitLog = ({ rows }) => {
    const HEAD = ['Date and time', 'Campaign', 'Keyword', 'City', 'Device', 'Landing page', 'Seconds on site', 'Converted'];
    const when = (s) => `${day(s)} ${s.slice(8, 10)}:${s.slice(10, 12)}`;
    const cells = (r) => [when(r.cells[0]), ...r.cells.slice(1), Math.round(r.userEngagementDuration), r.keyEvents ? `✓ ${r.keyEvents}` : '–'];
    const card = el('section', null, 'card'), head = el('div', null, 'head'), tools = el('div', null, 'tools');
    const only = el('input'), label = el('label'), search = el('input'), save = el('button', 'Download CSV'), scroll = el('div', null, 'scroll log');
    only.type = 'checkbox'; label.append(only, ' Only visits that converted');
    search.type = 'search'; search.placeholder = 'Search campaign, keyword, city…'; search.setAttribute('aria-label', 'Search ad visits');
    save.type = 'button';
    const count = el('h2');
    tools.append(label, search, save);
    head.append(count, tools);
    let sort = 0, down = true; // newest first
    // Columns 0-5 are GA4's text values (the date as yyyymmddhhmm, so text order is time order).
    const value = (r) => (sort < 6 ? r.cells[sort] : sort === 6 ? r.userEngagementDuration : r.keyEvents);
    const order = (a, b) => (sort < 6 ? value(a).localeCompare(value(b)) : value(a) - value(b)) * (down ? -1 : 1);
    const shown = () => rows.filter((r) => (!only.checked || r.keyEvents) && r.key.toLowerCase().includes(search.value.toLowerCase())).sort(order);
    const draw = () => {
      const list = shown(), t = el('table'), tr = el('tr');
      HEAD.forEach((h, i) => {
        const th = el('th', i === sort ? `${h} ${down ? '↓' : '↑'}` : h);
        th.addEventListener('click', () => { down = i === sort ? !down : i === 0 || i > 5; sort = i; draw(); });
        tr.append(th);
      });
      t.append(tr);
      list.forEach((r) => {
        const row = el('tr', null, r.keyEvents ? 'won' : '');
        cells(r).forEach((c) => row.append(el('td', c)));
        t.append(row);
      });
      count.textContent = `${list.length.toLocaleString()} ad visits`;
      scroll.replaceChildren(t);
    };
    save.addEventListener('click', () => {
      // A leading = + - @ would run as a formula in a spreadsheet.
      const safe = (v) => `"${String(v).replace(/^[=+\-@]/, "'$&").replace(/"/g, '""')}"`;
      const text = [HEAD, ...shown().map(cells)].map((line) => line.map(safe).join(',')).join('\r\n');
      const a = el('a');
      a.href = URL.createObjectURL(new Blob(['﻿', text], { type: 'text/csv' }));
      a.download = `ad-visits_${$('start').value}_to_${$('end').value}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
    });
    only.addEventListener('change', draw);
    search.addEventListener('input', draw);
    draw();
    card.append(head, scroll);
    return card;
  };

  const load = async () => {
    const mine = ++ticket;
    $('title').textContent = VIEWS[view];
    document.querySelectorAll('#nav button').forEach((b) => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
    if (!$('property').value) return;
    $('report').replaceChildren();
    $('msg').textContent = 'Loading…';
    try {
      const data = await get({ property_id: $('property').value, start: $('start').value, end: $('end').value, view });
      if (mine !== ticket) return;
      const top = el('section', null, 'card');
      top.append(scores(data), chart(data));
      $('report').append(top, ...data.tables.map((t) => (view === 'clicks' ? visitLog(t) : table(t))));
      $('msg').textContent = `${$('start').value} to ${$('end').value}, compared with ${data.prev_start} to ${data.prev_end}`
        + (NOTES[view] || '');
    } catch (e) { if (mine === ticket) $('msg').textContent = e.message; }
  };

  const preset = () => {
    const days = Number($('preset').value);
    if (days) { $('end').value = iso(1); $('start').value = iso(days); }
  };

  Object.entries(VIEWS).forEach(([id, name]) => {
    const b = el('button', name);
    b.type = 'button'; b.dataset.view = id;
    b.addEventListener('click', () => { view = id; history.replaceState(null, '', `#${id}`); load(); });
    $('nav').append(b);
  });
  preset();
  $('preset').addEventListener('change', () => { preset(); load(); });
  ['start', 'end'].forEach((id) => $(id).addEventListener('change', () => { $('preset').value = ''; load(); }));
  $('property').addEventListener('change', load);

  const start = async () => {
    $('msg').textContent = 'Loading properties…';
    try {
      const data = await get({});
      if (!data.configured) { $('msg').textContent = 'Not connected: put ga4-key.json in the app folder.'; return; }
      data.properties.forEach((p) => {
        const o = el('option', p.account === p.name ? p.name : `${p.account} · ${p.name}`);
        o.value = p.id;
        $('property').append(o);
      });
      $('property').disabled = !data.properties.length;
      if (!data.properties.length) { $('msg').textContent = 'No property yet: add the service account as Viewer in GA4.'; return; }
      load();
    } catch (e) { $('msg').textContent = e.message; }
  };
  load();
  start();
})();

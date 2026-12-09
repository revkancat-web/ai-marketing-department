// Search Console page. Query and page text comes from Google users: it is only ever set as textContent.
(() => {
  const $ = (id) => document.getElementById(id);
  let theme = null;
  try { theme = localStorage.getItem('mmi-theme'); } catch { /* private window */ }
  document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
  $('end').value = iso(3); // Search Console runs 2-3 days behind
  $('start').value = iso(30);

  const whole = (v) => Math.round(v).toLocaleString('en-US');
  const COLS = [['Clicks', 'clicks', whole], ['Impressions', 'impressions', whole],
    ['CTR', 'ctr', (v) => (100 * v).toFixed(2) + '%'], ['Avg position', 'position', (v) => v ? v.toFixed(1) : '–']];

  // Change against the period before: % for counts, points for CTR, places for position.
  const change = (key, now, prev) => {
    const diff = now - prev;
    if (!prev || !diff || (key === 'position' && !now)) return null;
    const size = Math.abs(diff);
    const text = key === 'ctr' ? (100 * size).toFixed(2) + ' pts' : key === 'position' ? size.toFixed(1) : Math.round(100 * size / prev) + '%';
    // A lower position number is better.
    const good = key === 'position' ? diff < 0 : diff > 0;
    return el('small', (diff > 0 ? '▲ ' : '▼ ') + text, good ? 'up' : 'down');
  };

  const cards = (now, prev) => {
    const box = el('div', null, 'cards');
    COLS.forEach(([label, key, show]) => {
      const card = el('div', null, 'card');
      card.append(el('span', label), el('b', show(now[key])), change(key, now[key], prev[key]) || '', el('small', ' was ' + show(prev[key])));
      box.append(card);
    });
    return box;
  };

  const table = (title, rows) => {
    const wrap = el('div', null, 'wrap'), t = el('table'), head = el('tr');
    [title, ...COLS.map((c) => c[0])].forEach((h) => head.append(el('th', h)));
    t.append(head);
    rows.forEach((r) => {
      const tr = el('tr'), first = el('td');
      first.append(r.label);
      tr.append(first);
      if (r.error) { const td = el('td', r.error); td.colSpan = COLS.length; tr.append(td); } else {
        COLS.forEach(([, key, show]) => {
          const td = el('td', show(r.now[key]));
          if (r.prev) {
            td.title = 'was ' + show(r.prev[key]);
            td.append(change(key, r.now[key], r.prev[key]) || '');
          }
          tr.append(td);
        });
      }
      t.append(tr);
    });
    wrap.append(t);
    return wrap;
  };

  const get = async (site, start = $('start').value, end = $('end').value) => {
    const q = new URLSearchParams({ start, end, site });
    const res = await fetch('/api/gsc/report?' + q, { headers: { 'x-mmi-request': '1' } });
    const body = await res.json();
    if (!res.ok) throw new Error(body.detail || 'Request failed.');
    return body;
  };

  let summary = '', all = [], shown = {}; // shown: the dates of the list on screen, not of the date boxes
  let open = 0; // a late answer must not reopen a property the user has left

  const showList = () => {
    open += 1;
    $('detail').replaceChildren();
    $('list').hidden = false;
    $('msg').textContent = summary;
  };

  const showSite = async ({ site, now, prev, error }) => {
    const mine = ++open;
    const back = el('button', '← All properties');
    back.type = 'button';
    back.addEventListener('click', showList);
    $('list').hidden = true;
    $('detail').replaceChildren(back, el('h2', site), error ? el('p', error) : cards(now, prev));
    $('msg').textContent = 'Loading queries and pages…';
    try {
      const data = await get(site, shown.start, shown.end);
      if (mine !== open) return;
      [['Top queries', data.query], ['Top pages', data.page]].forEach(([title, rows], i) => {
        const box = el('details');
        box.open = !i;
        box.append(el('summary', title), table(title, rows.map((r) => ({ label: r.key, now: r }))));
        $('detail').append(box);
      });
      $('msg').textContent = summary;
    } catch (e) { if (mine === open) $('msg').textContent = e.message; }
  };

  const showSites = () => {
    const term = $('find').value.trim().toLowerCase();
    const rows = all.filter((s) => s.site.toLowerCase().includes(term));
    const gained = (s) => s.now && s.prev ? s.now.clicks - s.prev.clicks : Infinity; // unreadable properties go last
    if ($('sort').value === 'drop') rows.sort((a, b) => gained(a) - gained(b));
    $('sites').replaceChildren(table('Property (click for queries and pages)', rows.map((s) => {
      const b = el('button', s.site);
      b.type = 'button';
      b.addEventListener('click', () => showSite(s));
      return { label: b, now: s.now, prev: s.prev, error: s.error };
    })));
  };

  const load = async () => {
    summary = '';
    all = [];
    showList();
    $('msg').textContent = 'Loading…';
    $('sites').replaceChildren();
    try {
      const data = await get('');
      $('connect').hidden = data.connected;
      $('disconnect').hidden = !data.connected;
      if (!data.connected) {
        const failed = new URLSearchParams(location.search).get('error');
        $('msg').textContent = failed ? 'Sign-in did not complete (' + failed + '). Try again.' : 'Not connected yet.';
        return;
      }
      shown = data;
      all = [...data.sites].sort((a, b) => (b.now?.clicks || 0) - (a.now?.clicks || 0));
      summary = `${data.email} · ${all.length} properties · ${data.start} to ${data.end}, compared with ${data.prev_start} to ${data.prev_end}`;
      $('msg').textContent = summary;
      showSites();
    } catch (e) {
      $('msg').textContent = e.message;
      $('disconnect').hidden = false;
    }
  };

  $('find').addEventListener('input', showSites);
  $('sort').addEventListener('change', showSites);
  $('load').addEventListener('click', load);
  $('disconnect').addEventListener('click', async () => {
    await fetch('/api/gsc/connection', { method: 'DELETE', headers: { 'x-mmi-request': '1' } });
    load();
  });
  load();
})();

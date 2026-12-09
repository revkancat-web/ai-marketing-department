// SE Ranking page. Project and keyword text comes from SE Ranking: it is only ever set as textContent.

// Position counts for one search engine. A null position with a check date = not found; without one = never checked.
const summarise = (rows) => {
  const top = (key, n) => rows.filter((r) => r[key] && r[key] <= n).length;
  const both = rows.filter((r) => r.now && r.before);
  const avg = (key) => both.length ? (both.reduce((sum, r) => sum + r[key], 0) / both.length).toFixed(1) : '–';
  return {
    top3: [top('now', 3), top('before', 3)],
    top10: [top('now', 10), top('before', 10)],
    notFound: [rows.filter((r) => !r.now && r.now_date).length, rows.filter((r) => !r.before && r.before_date).length],
    // Only keywords found at both checks, so a newly found keyword cannot distort the average.
    average: [avg('now'), avg('before')],
    improved: both.filter((r) => r.now < r.before).length,
    declined: both.filter((r) => r.now > r.before).length,
    gained: rows.filter((r) => r.now && !r.before).length,
    lost: rows.filter((r) => !r.now && r.before).length,
  };
};

// The five worst falls: dropped out of the results first (best old position first), then most places lost.
const drops = (rows) => {
  const out = (r) => !r.now && r.now_date;
  return rows.filter((r) => r.before && (out(r) || r.now > r.before))
    .sort((a, b) => Boolean(out(b)) - Boolean(out(a)) || (out(a) ? a.before - b.before : (b.now - b.before) - (a.now - a.before)))
    .slice(0, 5);
};
if (typeof module !== 'undefined') module.exports = { summarise, drops }; // for tests/check_seranking_summary.js

if (typeof document !== 'undefined') (() => {
  const $ = (id) => document.getElementById(id);
  let theme = null;
  try { theme = localStorage.getItem('mmi-theme'); } catch { /* private window */ }
  document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');

  const el = (tag, text, cls) => { const e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; };
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * 864e5).toISOString().slice(0, 10);
  $('end').value = iso(0);
  $('start').value = iso(30);

  const get = async (params) => {
    const res = await fetch('/api/seranking/report?' + new URLSearchParams(params), { headers: { 'x-mmi-request': '1' } });
    const body = await res.json();
    if (!res.ok) throw new Error(body.detail || 'Request failed.');
    return body;
  };

  const table = (rows) => {
    const wrap = el('div', null, 'wrap'), t = el('table'), head = el('tr');
    ['Keyword', 'Position now', 'At start of period', 'Change', 'Search volume'].forEach((h) => head.append(el('th', h)));
    t.append(head);
    rows.forEach((r) => {
      const tr = el('tr');
      // A lower position number is better, so a positive move means the keyword went up.
      const move = r.now && r.before ? r.before - r.now : null;
      tr.append(el('td', r.entries > 1 ? `${r.keyword} (added ${r.entries} times)` : r.keyword),el('td', r.now ?? (r.now_date ? 'not found' : 'not checked')), el('td', r.before ?? (r.before_date ? 'not found' : 'not checked')),
        el('td', move == null ? '–' : move > 0 ? `▲ ${move}` : move < 0 ? `▼ ${-move}` : '0', move > 0 ? 'up' : move < 0 ? 'down' : ''),
        el('td', r.volume ?? '–'));
      t.append(tr);
    });
    wrap.append(t);
    return wrap;
  };

  const cards = (rows, different) => {
    const s = summarise(rows), box = el('div', null, 'cards');
    const add = (label, value, note, cls) => {
      const card = el('div', null, 'card');
      card.append(el('span', label), el('b', value, cls), el('small', note));
      box.append(card);
    };
    add('Keywords', different, rows.length > different ? `${rows.length} entries; counts are per entry` : 'tracked');
    add('Top 3', s.top3[0], `was ${s.top3[1]}`);
    add('Top 10', s.top10[0], `was ${s.top10[1]}`);
    add('Avg position', s.average[0], `was ${s.average[1]} (found both times)`);
    add('Improved', s.improved, `plus ${s.gained} newly found`, s.improved ? 'up' : '');
    add('Declined', s.declined, `plus ${s.lost} dropped out`, s.declined ? 'down' : '');
    add('Not found', s.notFound[0], `was ${s.notFound[1]}`);
    return box;
  };

  let shown = null; // project and dates on screen: the download must match them

  const download = async () => {
    $('excel').disabled = true;
    const before = $('msg').textContent;
    $('msg').textContent = 'Preparing the Excel report…';
    try {
      const res = await fetch('/api/seranking/report.xlsx?' + new URLSearchParams(shown), { headers: { 'x-mmi-request': '1' } });
      if (!res.ok) throw new Error((await res.json()).detail || 'Download failed.');
      const a = el('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = (/filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '') || [])[1] || 'se-ranking.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      $('msg').textContent = before;
    } catch (e) { $('msg').textContent = e.message; }
    $('excel').disabled = !shown;
  };

  const load = async () => {
    shown = null;
    $('excel').disabled = true;
    $('tables').replaceChildren();
    $('msg').textContent = 'Loading…';
    $('load').disabled = $('project').disabled = true;
    try {
      const asked = { site_id: $('project').value, start: $('start').value, end: $('end').value };
      const data = await get(asked);
      if (data.engines.length) shown = asked;
      $('excel').disabled = !shown;
      data.engines.forEach((e) => {
        const all = el('details');
        all.append(el('summary', `All keywords (${e.keywords.length})`), table(e.keywords));
        const worst = drops(e.keywords);
        $('tables').append(el('h2', e.engine), cards(e.keywords, e.different_keywords),
          el('h3', 'Biggest drops'), worst.length ? table(worst) : el('p', 'No keyword dropped.'), all);
      });
      $('msg').textContent = data.engines.length ? `${$('start').value} to ${$('end').value}` : 'No ranking checks in this period.';
    } catch (e) { $('msg').textContent = e.message; }
    $('load').disabled = $('project').disabled = false;
  };

  const start = async () => {
    $('msg').textContent = 'Loading projects…';
    try {
      const data = await get({});
      if (!data.configured) {
        $('msg').textContent = 'Not connected: add SERANKING_API_KEY to the .env file and restart the app.';
        return;
      }
      data.projects.forEach((p) => {
        const o = el('option', p.active ? p.title : `${p.title} (paused)`);
        o.value = p.id;
        $('project').append(o);
      });
      $('project').disabled = $('load').disabled = !data.projects.length;
      if (!data.projects.length) { $('msg').textContent = 'No projects.'; return; }
      let last = null;
      try { last = localStorage.getItem('mmi-se-project'); } catch { /* private window */ }
      if (data.projects.some((p) => String(p.id) === last)) $('project').value = last;
      load();
    } catch (e) { $('msg').textContent = e.message; }
  };

  $('project').addEventListener('change', () => {
    try { localStorage.setItem('mmi-se-project', $('project').value); } catch { /* private window */ }
    load();
  });
  $('load').addEventListener('click', load);
  $('excel').addEventListener('click', download);
  start();
})();

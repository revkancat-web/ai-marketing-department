// V2 collapsible lists: one shared helper for every table and list. More than 4 items shows the first 4 plus
// "Show all (N)"; 4 or fewer shows everything with no control. Critical items are never hidden. The choice is kept
// per list (key) across re-renders and, best effort, in this browser. Only rows are hidden: sorting, filters and
// exports work on the full data, which never passes through here.
(function () {
  'use strict';
  const SHOWN = 4, STORE = 'mmi-expanded';
  let open;
  try { open = new Set(JSON.parse(localStorage.getItem(STORE) || '[]')); } catch (e) { open = new Set(); }
  const save = () => { try { localStorage.setItem(STORE, JSON.stringify(Array.from(open).slice(-200))); } catch (e) { /* this visit only */ } };
  let uid = 0;

  // list: element whose children are the items (a <tbody> or a list <div>). after: element the control follows
  // (defaults to list). keep: items that must stay visible even when collapsed (e.g. the number of critical alerts).
  function collapse(list, key, opts) {
    const o = opts || {}, items = Array.from(list.children), n = items.length, keep = Math.max(SHOWN, o.keep || 0);
    const after = o.after || list, old = after.nextElementSibling;
    if (old && old.classList.contains('collapsectl')) old.remove(); // re-applied to the same list
    if (n <= keep) { items.forEach((el) => { el.hidden = false; }); return null; }
    if (!list.id) list.id = 'clist' + (++uid);
    const ctl = document.createElement('div'), note = document.createElement('span'), btn = document.createElement('button');
    ctl.className = 'collapsectl'; btn.type = 'button'; btn.className = 'btn iconbtn';
    btn.setAttribute('aria-controls', list.id);
    const paint = () => {
      const expanded = open.has(key);
      items.forEach((el, i) => { el.hidden = !expanded && i >= keep; });
      note.textContent = 'Showing ' + (expanded ? n : keep) + ' of ' + n;
      btn.textContent = expanded ? 'Show less' : 'Show all (' + n + ')';
      btn.setAttribute('aria-expanded', String(expanded));
    };
    btn.addEventListener('click', () => {
      if (open.has(key)) open.delete(key); else open.add(key);
      save(); paint();
      btn.scrollIntoView({ block: 'nearest' }); // keep the control where the reader is after the list shrinks
    });
    ctl.append(note, btn);
    after.insertAdjacentElement('afterend', ctl);
    paint();
    return ctl;
  }
  // Sortable headers: click a column for descending (↓), again for ascending (↑), like Google Ads. Numbers sort by value
  // ($1,234 · 12% · 1.5×), text alphabetically; "—" and blanks always last. Only the row order changes; filters and
  // exports keep their own data. The choice is kept per table while the app is open.
  const sorted = new Map();
  const cellValue = (td) => {
    const t = (td.getAttribute('data-sort') || (td.firstChild && td.firstChild.textContent) || td.textContent || '').trim();
    if (!t || /^[—–-]+$/.test(t)) return null;
    // A leading number ("$1,234.56", "-12%", "< 10%", "1.5×", "3 → 1" uses 3); ISO dates sort as text, which is in date order.
    const m = t.match(/^[<>]?\s*[-−]?\s*[^\w\s]{0,3}\s*\d[\d.,]*/);
    if (m && !/^\d{4}-\d{2}-\d{2}/.test(t)) {
      const n = window.MMI && window.MMI.num ? window.MMI.num(m[0]) : parseFloat(m[0].replace(/[^\d.-]/g, ''));
      if (n != null && !isNaN(n)) return n;
    }
    return t.toLowerCase();
  };
  function sortable(table, key) {
    const body = table.tBodies[0], heads = table.tHead ? Array.from(table.tHead.rows[0].cells) : [];
    if (!body || body.rows.length < 2) return;
    const apply = () => {
      const s = sorted.get(key);
      heads.forEach((th, i) => {
        th.setAttribute('aria-sort', s && s.col === i ? (s.dir < 0 ? 'descending' : 'ascending') : 'none');
        const b = th.querySelector('.sortbtn');
        if (b) b.lastChild.textContent = s && s.col === i ? (s.dir < 0 ? ' ↓' : ' ↑') : '';
      });
      if (!s) return;
      const rows = Array.from(body.rows);
      rows.sort((a, b) => {
        const x = cellValue(a.cells[s.col] || a), y = cellValue(b.cells[s.col] || b);
        if (x == null || y == null) return (x == null) - (y == null); // blanks last either way
        if (typeof x !== typeof y) return typeof x === 'number' ? -1 : 1;
        return (x < y ? -1 : x > y ? 1 : 0) * s.dir;
      });
      rows.forEach((r) => body.appendChild(r));
      if (body._collapse) collapse(body, body._collapse.key, body._collapse.opts); // keep the first 4 visible after re-ordering
    };
    heads.forEach((th, i) => {
      if (!th.textContent.trim() || th.querySelector('.sortbtn')) return;
      const label = th.textContent, btn = document.createElement('button');
      btn.type = 'button'; btn.className = 'sortbtn'; btn.title = 'Sort by ' + label;
      btn.append(document.createTextNode(label), document.createTextNode(''));
      btn.addEventListener('click', () => {
        const s = sorted.get(key);
        sorted.set(key, { col: i, dir: s && s.col === i ? -s.dir : -1 }); // first click: descending
        apply();
      });
      th.replaceChildren(btn);
    });
    apply();
  }
  const baseCollapse = collapse;
  // Remember each list's collapse settings so sorting can re-apply them.
  function collapseAndRemember(list, key, opts) { list._collapse = { key, opts }; return baseCollapse(list, key, opts); }
  window.MMI_COLLAPSE = { collapse: collapseAndRemember, sortable, SHOWN, isOpen: (key) => open.has(key) };
})();

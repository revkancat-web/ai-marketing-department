// Small SVG chart helpers (no library: the CSP allows same-origin scripts only). One axis per chart, thin marks,
// hairline grid, colours from the validated palette in v2.css (--s1..--s8). Every chart has a table view elsewhere
// on the page; tooltips add detail, they are never the only way to read a value.
(function () {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs, text) => {
    const el = document.createElementNS(NS, tag);
    Object.keys(attrs || {}).forEach((k) => { if (attrs[k] != null) el.setAttribute(k, attrs[k]); });
    if (text != null) el.textContent = text;
    return el;
  };
  // One shared tooltip for every chart: marks carry data-tip text.
  let tip;
  function tooltip(root) {
    if (!tip) { tip = document.createElement('div'); tip.className = 'charttip'; tip.hidden = true; document.body.appendChild(tip); }
    const show = (e, text) => { tip.textContent = text; tip.hidden = false; tip.style.left = Math.min(e.clientX + 12, window.innerWidth - 260) + 'px'; tip.style.top = (e.clientY + 12) + 'px'; };
    root.addEventListener('mousemove', (e) => { const t = e.target.closest('[data-tip]'); if (t) show(e, t.getAttribute('data-tip')); else tip.hidden = true; });
    root.addEventListener('mouseleave', () => { tip.hidden = true; });
    return show;
  }
  const niceMax = (v) => { if (!(v > 0)) return 1; const p = Math.pow(10, Math.floor(Math.log10(v))); return Math.ceil(v / p * 2) / 2 * p; };
  const short = (s, n) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

  // Horizontal grouped bars: one row per item, one bar per series; optional marker per row (e.g. expected spend).
  function hbars(opt) {
    const rowH = 14 * opt.series.length + 14, labelW = 170, W = 640, H = opt.rows.length * rowH + 28;
    const max = niceMax(Math.max.apply(null, opt.rows.map((r) => Math.max.apply(null, r.values.concat(r.marker || 0).map((v) => v || 0)))));
    const x = (v) => labelW + (W - labelW - 60) * (v || 0) / max;
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opt.title, class: 'chart' });
    [0, 0.5, 1].forEach((f) => {
      s.appendChild(svg('line', { x1: x(max * f), x2: x(max * f), y1: 0, y2: H - 22, class: 'grid' }));
      s.appendChild(svg('text', { x: x(max * f), y: H - 6, class: 'tick', 'text-anchor': 'middle' }, opt.fmt(max * f)));
    });
    opt.rows.forEach((r, i) => {
      const y0 = i * rowH + 6;
      s.appendChild(svg('text', { x: labelW - 8, y: y0 + rowH / 2 - 2, class: 'label', 'text-anchor': 'end' }, short(r.label, 26)));
      r.values.forEach((v, j) => {
        if (v == null) return;
        const w = Math.max(x(v) - labelW, 1), y = y0 + j * 14;
        s.appendChild(svg('rect', { x: labelW, y, width: w, height: 12, rx: 2, class: opt.series[j].cls, 'data-tip': `${r.label} · ${opt.series[j].name}: ${opt.fmt(v)}` }));
      });
      if (r.marker != null) s.appendChild(svg('line', { x1: x(r.marker), x2: x(r.marker), y1: y0 - 2, y2: y0 + 14 * opt.series.length, class: 'marker', 'data-tip': `${r.label} · ${opt.markerName}: ${opt.fmt(r.marker)}` }));
      if (r.note) s.appendChild(svg('text', { x: x(Math.max(r.values[0] || 0, r.marker || 0)) + 6, y: y0 + 10, class: 'tick' }, r.note));
    });
    tooltip(s);
    return s;
  }

  // Lines over days on one axis. series: [{name, cls, values[]}]; a crosshair shows every value for the hovered day.
  function lines(opt) {
    const W = 640, H = 240, L = 56, R = 12, T = 10, B = 26, n = opt.days.length;
    const all = [].concat.apply([], opt.series.map((s) => s.values)).filter((v) => v != null);
    const max = niceMax(Math.max.apply(null, all.concat(0)));
    const x = (i) => L + (n < 2 ? 0 : (W - L - R) * i / (n - 1)), y = (v) => T + (H - T - B) * (1 - v / max);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opt.title, class: 'chart' });
    [0, 0.5, 1].forEach((f) => {
      s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(max * f), y2: y(max * f), class: 'grid' }));
      s.appendChild(svg('text', { x: L - 6, y: y(max * f) + 4, class: 'tick', 'text-anchor': 'end' }, opt.fmt(max * f)));
    });
    [0, Math.floor((n - 1) / 2), n - 1].filter((v, i, a) => n && a.indexOf(v) === i).forEach((i) =>
      s.appendChild(svg('text', { x: x(i), y: H - 8, class: 'tick', 'text-anchor': 'middle' }, opt.days[i].slice(5))));
    opt.series.forEach((ser) => {
      let d = '';
      ser.values.forEach((v, i) => { if (v == null) return; d += (d && ser.values[i - 1] != null ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); });
      if (d) s.appendChild(svg('path', { d, class: 'line ' + ser.cls }));
    });
    const cross = svg('line', { y1: T, y2: H - B, class: 'cross', visibility: 'hidden' });
    s.appendChild(cross);
    const show = tooltip(s);
    s.addEventListener('mousemove', (e) => {
      const box = s.getBoundingClientRect(), px = (e.clientX - box.left) * W / box.width;
      const i = Math.max(0, Math.min(n - 1, Math.round((px - L) / ((W - L - R) / Math.max(n - 1, 1)))));
      cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
      show(e, opt.days[i] + '\n' + opt.series.map((ser) => ser.name + ': ' + (ser.values[i] == null ? '—' : opt.fmt(ser.values[i]))).join('\n'));
    });
    s.addEventListener('mouseleave', () => cross.setAttribute('visibility', 'hidden'));
    return s;
  }

  // Scatter on two linear axes; points [{x, y, label, cls}]. Hit targets are 12px circles around 8px dots.
  function scatter(opt) {
    const W = 640, H = 270, L = 60, R = 16, T = 24, B = 34; // T leaves room for the y-axis title above the plot
    const mx = niceMax(Math.max.apply(null, opt.points.map((p) => p.x).concat(0))), my = niceMax(Math.max.apply(null, opt.points.map((p) => p.y).concat(0)));
    const x = (v) => L + (W - L - R) * v / mx, y = (v) => T + (H - T - B) * (1 - v / my);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opt.title, class: 'chart' });
    [0, 0.5, 1].forEach((f) => {
      s.appendChild(svg('line', { x1: L, x2: W - R, y1: y(my * f), y2: y(my * f), class: 'grid' }));
      s.appendChild(svg('text', { x: L - 6, y: y(my * f) + 4, class: 'tick', 'text-anchor': 'end' }, opt.fy(my * f)));
      s.appendChild(svg('text', { x: x(mx * f), y: H - 16, class: 'tick', 'text-anchor': 'middle' }, opt.fx(mx * f)));
    });
    s.appendChild(svg('text', { x: (W + L) / 2, y: H - 2, class: 'tick', 'text-anchor': 'middle' }, opt.xName));
    s.appendChild(svg('text', { x: 4, y: 10, class: 'tick' }, opt.yName));
    opt.points.forEach((p) => {
      const tipText = `${p.label}\n${opt.xName}: ${opt.fx(p.x)} · ${opt.yName}: ${opt.fy(p.y)}`;
      s.appendChild(svg('circle', { cx: x(p.x), cy: y(p.y), r: 4.5, class: 'dot ' + p.cls }));
      s.appendChild(svg('circle', { cx: x(p.x), cy: y(p.y), r: 12, class: 'hit', 'data-tip': tipText }));
    });
    tooltip(s);
    return s;
  }

  window.MMI_CHARTS = { hbars, lines, scatter };
})();

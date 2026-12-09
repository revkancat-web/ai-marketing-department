// Export Report: one account, one date range, one self-contained HTML file in the rundown layout.
// Everything from Google / SE Ranking is untrusted text and goes through esc() before it enters the file.
(() => {
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 0) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const conv = (v) => num(v, Math.round(v * 10) % 10 ? 1 : 0);
  const iso = (d) => d.toISOString().slice(0, 10);
  const addDays = (s, n) => iso(new Date(Date.parse(s) + n * 864e5));
  const daysIn = (start, end) => Math.round((Date.parse(end) - Date.parse(start)) / 864e5) + 1;
  const nice = (s) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  const change = (now, before) => (before ? (now - before) / before * 100 : null);

  // Styles copied from the rundown layout; only @page is added so the PDF keeps the wide screen layout.
  const CSS = `body{font:14px/1.45 system-ui,Segoe UI,Arial;color:#101828;background:#f5f6f8;margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact}
main{max-width:1160px;margin:0 auto;padding:24px}
header{background:#0b2f5e;color:#fff;border-radius:12px;padding:22px 26px} header h1{margin:0;font-size:26px} header div{opacity:.85}
h2{margin:30px 0 10px;font-size:20px} h3{margin:0 0 8px;font-size:14px}
.note,.label{color:#667085;font-size:11.5px;font-weight:400}
.card{background:#fff;border:1px solid #e4e7ec;border-radius:10px;padding:14px;margin-bottom:12px;break-inside:avoid}
.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px;margin-bottom:12px}
.tile{background:#fff;border:1px solid #e4e7ec;border-radius:10px;padding:11px;break-inside:avoid} .value{font-size:23px;font-weight:700}
.two{display:grid;grid-template-columns:repeat(auto-fit,minmax(500px,1fr));gap:12px} .two>*{min-width:0}
table{border-collapse:collapse;font-size:12px;width:100%} th,td{padding:5px 6px;border-bottom:1px solid #eaecf0;text-align:right}
th{color:#667085;font-weight:600} td:first-child,th:first-child{text-align:left;overflow-wrap:anywhere}
.chip{border-radius:10px;padding:2px 8px;font-size:11px;font-weight:600;white-space:nowrap;vertical-align:middle}
.ht{display:flex;align-items:center;gap:6px;height:12px} .ht i{flex:none;height:8px;border-radius:0 4px 4px 0;background:#2a78d6} .ht b{font-weight:400;font-size:11px;color:#475467;white-space:nowrap}
.hb{display:grid;grid-template-columns:260px 1fr;gap:8px;align-items:center;padding:3px 0;font-size:12px}
.verdict{background:#eef4fd;border-left:4px solid #2a78d6;border-radius:6px;padding:9px 12px;margin-bottom:12px}
h1.band{font-size:22px;color:#fff;border-radius:10px;padding:10px 18px;margin:34px 0 4px}
.paid{background:#0b2f5e} .org{background:#0f6b4f}
@page{size:1210px 1711px;margin:24px 0}
@media print{body{background:#fff}main{padding:0 24px}h1.band{break-before:page;margin-top:0}h2,h3{break-after:avoid}}`;

  const CHIP = { good: ['#e7f6ec', '#0f7b3a', '✓ Steady'], watch: ['#fff4e0', '#8a5300', '▲ Watch'],
    bad: ['#fde8e8', '#b42318', '● Act now'], none: ['#eaecf0', '#475467', 'Not enough data'] };
  const chip = (tone) => `<span class="chip" style="background:${CHIP[tone][0]};color:${CHIP[tone][1]}">${CHIP[tone][2]}</span>`;

  const table = (head, rows) => (rows.length
    ? `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`
    : '<p class="note">No data in this period.</p>');
  const card = (title, body, note) => `<div class="card"><h3>${esc(title)}${note ? ` <span class="note">${esc(note)}</span>` : ''}</h3>${body}</div>`;

  // Arrow and % as in the original: grey under 10% (or when neutral), green when good news, red when bad.
  const delta = (now, before, lowerIsBetter, neutral) => {
    const p = now == null || before == null ? null : change(now, before);
    if (p == null) return '';
    const colour = neutral || Math.abs(p) < 10 ? '#667085' : (p < 0) === !!lowerIsBetter ? '#0f7b3a' : '#c0392b';
    return `<span style="color:${colour};font-weight:600;white-space:nowrap">${Math.abs(p) < 0.5 ? '■' : p > 0 ? '▲' : '▼'} ${num(Math.abs(p))}%</span>`;
  };
  // Client files show the same figures without warning colours.
  const plain = (html) => html.replace(/color:(#0f7b3a|#c0392b);font-weight/g, 'color:#667085;font-weight');
  const tile = (label, value, move, foot) => `<div class="tile"><div class="label">${esc(label)}</div><div class="value">${esc(value)}</div><div>${move || ''}</div><div class="note">${esc(foot || '')}</div></div>`;

  // Labelled bars, as in the original: light blue = earlier, blue = the chosen period.
  const bars = (items, format, width = 520, height = 154) => {
    const max = Math.max(...items.map((i) => i.value), 0);
    if (!max) return '<p class="note">Nothing recorded in this period.</p>';
    const slot = width / items.length, base = height - 20, tall = base - 14;
    const body = items.map((it, i) => {
      const h = it.value / max * tall, x = i * slot + slot * 0.18, mid = i * slot + slot / 2;
      return `<rect x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${(slot * 0.64).toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${it.now ? '#2a78d6' : '#9ec5f4'}"/>`
        + `<text x="${mid.toFixed(1)}" y="${(base - h - 4).toFixed(1)}" text-anchor="middle" font-size="11" fill="#344054">${esc(format(it.value))}</text>`
        + `<text x="${mid.toFixed(1)}" y="${height - 6}" text-anchor="middle" font-size="10" fill="#667085">${esc(it.label)}</text>`;
    }).join('');
    return `<svg viewBox="0 0 ${width} ${height}" width="100%">${body}</svg>`;
  };
  const hbars = (items, unit) => {
    const max = Math.max(...items.map((i) => i[1]), 0);
    return max ? items.map(([label, value]) => `<div class="hb"><div>${esc(label)}</div><div class="ht"><i style="width:${(value / max * 80).toFixed(1)}%"></i><b>${esc(conv(value))} ${value === 1 ? unit.replace(/s$/, '') : unit}</b></div></div>`).join('')
      : '<p class="note">Nothing recorded in this period.</p>';
  };

  // Appliance accounts get appliance themes; others get general ones.
  const isAppliance = (account) => /appliance/i.test(account);
  // Searches for the business itself: never suggest these as negatives.
  const isBrand = (account, term) => {
    const t = String(term).toLowerCase();
    return account.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3).some((w) => t.includes(w));
  };
  const themes = (account, items) => {
    const rules = [
      ['Brand', new RegExp(account.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 3).join('|') || '(?!)')],
      ['Scratch & dent / open box', /scratch|dent|open box/],
      ['Used / discount / clearance', /used|discount|clearance|cheap|outlet|refurb/],
      ['Appliance store searches', /appliances? (store|shop|dealer)|appliances? near/],
      ['Product searches', /fridge|refrigerator|freezer|washer|dryer|stove|oven|range|dishwasher|microwave/],
    ];
    const sums = new Map();
    for (const [text, clicks] of items) {
      const name = (rules.find(([, re]) => re.test(String(text).toLowerCase())) || ['Other'])[0];
      sums.set(name, (sums.get(name) || 0) + clicks);
    }
    return [...sums].sort((a, b) => b[1] - a[1]);
  };

  const totals = (rows) => rows.reduce((t, r) => {
    for (const k of ['cost', 'clicks', 'impr', 'conv', 'calls']) t[k] += r[k];
    return t;
  }, { cost: 0, clicks: 0, impr: 0, conv: 0, calls: 0 });

  // Same rule as the app's Overview: calls decide when there were 10+ before, otherwise conversions.
  const judge = (now, before) => {
    if (!now.cost) return 'none';
    const key = before.calls >= 10 ? 'calls' : before.conv >= 10 ? 'conv' : null;
    if (!key) return 'none';
    const p = change(now[key], before[key]);
    return p <= -30 ? 'bad' : p <= -15 ? 'watch' : 'good';
  };

  const span = (from, to) => {
    const part = (s, o) => new Date(s + 'T00:00:00Z').toLocaleDateString('en-GB', { ...o, timeZone: 'UTC' });
    return from.slice(0, 7) === to.slice(0, 7) ? `${part(from, { day: 'numeric' })}–${part(to, { day: 'numeric', month: 'short' })}`
      : `${part(from, { day: 'numeric', month: 'short' })} – ${part(to, { day: 'numeric', month: 'short' })}`;
  };

  const nextSteps = (d, s) => {
    const ads = [], gsc = [], rank = [];
    for (const [name, a] of s.scorecard.filter(([, a]) => a.cost > 0 && a.conv === 0).slice(0, 3)) ads.push(`Check "${name}": ${s.money(a.cost)} spent, no conversions. Review its targeting and search terms.`);
    const negatives = s.waste.filter(([term]) => !isBrand(d.account, term));
    if (negatives.length) ads.push(`Review these searches and add as negatives only if irrelevant: ${negatives.map(([term, t]) => `"${term}" (${s.money(t.cost)})`).join(', ')}.`);
    if (s.miss != null && s.miss >= 10) ads.push(`${num(s.miss)}% of tracked calls were missed. Raise it with the business and check the ad schedule against opening hours.`);
    if (change(s.now.calls, s.before.calls) <= -15) ads.push('Calls fell. Check budget limits, bids, impression share and recent account changes.');
    if (s.before.calls && s.now.calls && change(s.now.cost / s.now.calls, s.before.cost / s.before.calls) >= 20) ads.push('Cost per call rose 20% or more. Check which campaigns and search terms drove it.');
    if (Math.abs(change(s.now.conv, s.before.conv) || 0) > 50) ads.push('Conversions moved more than 50%. Verify conversion tracking before changing bids.');
    if (s.best.length) ads.push(`Make sure converting searches are keywords: ${s.best.slice(0, 3).map(([term]) => `"${term}"`).join(', ')}.`);

    const queries = d.organic ? d.organic.queries : [];
    const near = queries.filter((q) => q.position > 3 && q.position <= 20 && q.impressions >= 10).sort((a, b) => b.impressions - a.impressions).slice(0, 3);
    if (near.length) gsc.push(`Improve the page content for ${near.map((q) => `"${q.key}" (position ${num(q.position, 1)})`).join(', ')}.`);
    const weak = queries.filter((q) => q.position <= 10 && q.impressions >= 30 && q.ctr < 0.02).slice(0, 3);
    if (weak.length) gsc.push(`Rewrite titles and descriptions for ${weak.map((q) => `"${q.key}"`).join(', ')}: seen often, rarely clicked.`);
    if (d.organic && change(d.organic.now.clicks, d.organic.prev.clicks) <= -15) gsc.push('Organic clicks fell. Compare pages to find which lost them.');

    const slipped = s.drops.slice(0, 3);
    if (slipped.length) rank.push(`Refresh the pages behind slipped keywords: ${slipped.map((r) => `"${r.keyword}" (${r.before} → ${r.now || 'not found'})`).join(', ')}.`);
    const close = s.keywords.filter((r) => r.now > 3 && r.now <= 10).slice(0, 3);
    if (close.length) rank.push(`Push into the top 3: ${close.map((r) => `"${r.keyword}" (position ${r.now})`).join(', ')}.`);

    const group = (title, list, has) => `<h3>${title}</h3><ul>${(has ? (list.length ? list : ['Nothing flagged by the rules. Keep monitoring.']) : ['No data for this account in this report.']).map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
    return '<h2>What to do in the next 7 days <span class="note">internal only; rule-based suggestions, check before acting</span></h2><div class="card">'
      + group('Google Ads', ads, s.hasAds) + group('Organic search (Search Console)', gsc, !!d.organic) + group('Keyword rankings (SE Ranking)', rank, s.keywords.length > 0) + '</div>';
  };

  const buildReport = (d) => {
    const client = d.audience === 'client';
    const now = totals(d.daily), before = totals(d.dailyBefore);
    const money = (v, digits = 0) => (d.currency === 'USD' ? '$' : d.currency === 'INR' ? '₹' : d.currency + ' ') + num(v, digits);
    const ratio = (a, b, scale = 1) => (b ? a / b * scale : null);
    const show = (v, format) => (v == null ? '–' : format(v));
    const pct = (v) => num(v, 1) + '%';
    const cpc = (v) => money(v, 2);
    const nowName = span(d.start, d.end), wasName = span(d.prevStart, d.prevEnd);
    const length = daysIn(d.start, d.end), beforeLength = daysIn(d.prevStart, d.prevEnd);
    const missed = (calls) => (calls && calls.length ? calls.filter((s) => /missed/i.test(s)).length / calls.length * 100 : null);
    const miss = missed(d.calls), missBefore = missed(d.callsBefore);
    const tone = judge(now, before);
    const pair = (a, b, format) => bars([{ label: wasName, value: b }, { label: nowName, value: a, now: true }], format);

    // Calls over both periods: by day when short, by week when long.
    const all = [...d.dailyBefore, ...d.daily];
    const total = daysIn(d.prevStart, d.end), step = total <= 21 ? 1 : total <= 140 ? 7 : 28;
    const buckets = [];
    for (let i = 0; i < total; i += step) {
      const from = addDays(d.prevStart, i), size = Math.min(step, total - i), to = addDays(from, size - 1);
      const calls = all.reduce((s, r) => s + (r.day >= from && r.day <= to ? r.calls : 0), 0);
      buckets.push({ label: span(from, from).split('–')[1] || from, value: calls / size, now: from >= d.start });
    }

    const campaigns = new Map();
    for (const [rows, side] of [[d.daily, 0], [d.dailyBefore, 1]]) {
      for (const r of rows) {
        if (!campaigns.has(r.campaign)) campaigns.set(r.campaign, [[], []]);
        campaigns.get(r.campaign)[side].push(r);
      }
    }
    const scorecard = d.noCampaigns ? [] : [...campaigns].map(([name, [a, b]]) => [name, totals(a), totals(b)])
      .filter(([, a, b]) => a.cost || b.cost).sort((x, y) => y[1].cost - x[1].cost);

    const terms = new Map();
    for (const t of d.terms || []) {
      const sum = terms.get(t.term) || { clicks: 0, impr: 0, cost: 0, conv: 0 };
      sum.clicks += t.clicks; sum.impr += t.impr || 0; sum.cost += t.cost; sum.conv += t.conv;
      terms.set(t.term, sum);
    }
    const best = [...terms].filter(([, t]) => t.conv > 0).sort((a, b) => b[1].conv - a[1].conv).slice(0, 10);
    const clicked = [...terms].sort((a, b) => b[1].clicks - a[1].clicks).slice(0, 5);
    const waste = [...terms].filter(([, t]) => t.conv === 0 && t.cost > 0).sort((a, b) => b[1].cost - a[1].cost).slice(0, 3);

    const o = d.organic, engines = d.ranking ? d.ranking.engines : [];
    const keywords = engines.flatMap((e) => e.keywords);
    const top = (list, key, n) => list.filter((r) => r[key] && r[key] <= n).length;

    const drops = keywords.filter((r) => r.before && ((!r.now && r.now_date) || r.now > r.before))
      .sort((a, b) => ((b.now || 101) - b.before) - ((a.now || 101) - a.before));
    const hasAds = now.cost > 0 || before.cost > 0;
    // Search Console covers slightly different dates from Google Ads, so it gets its own labels.
    const oEnd = o && (o.prevEnd || addDays(o.start, -1));
    const oNowName = o ? span(o.start, o.end) : '';
    const oWasName = o ? span(o.prevStart || addDays(oEnd, 1 - daysIn(o.start, o.end)), oEnd) : '';
    const oWas = (text) => `${oWasName}: ${text}`;

    // "What matters": fixed rules, no free-hand opinion.
    const moveWords = (a, b, format) => {
      const p = change(a, b);
      if (p == null) return `${format(a)} (no earlier figure)`;
      return Math.abs(p) < 0.5 ? `flat at ${format(a)}` : `${p > 0 ? 'rose' : 'fell'} ${num(Math.abs(p))}% (${format(b)} → ${format(a)})`;
    };
    const small = before.calls < 30 && before.conv < 30 ? ' Small numbers, so read with care.' : '';
    const matters = [];
    if (hasAds) matters.push([nowName, `calls from ads ${moveWords(now.calls, before.calls, (v) => num(v))}; conversions ${moveWords(now.conv, before.conv, conv)}; spend ${moveWords(now.cost, before.cost, (v) => money(v))}.${client ? '' : small}`]);
    if (o && o.now) matters.push([`Organic, ${oNowName}`, `clicks ${moveWords(o.now.clicks, o.prev.clicks, (v) => num(v))}.`]);
    const act = scorecard.filter(([, a]) => a.cost > 0 && a.conv === 0).slice(0, 3).map(([name, a]) => `"${name}" spent ${money(a.cost)} with no conversions`);
    if (tone === 'bad') act.unshift('results are down 30% or more against the previous period');
    if (act.length) matters.push(['Act now', act.join('; ') + '.']);
    const watch = [];
    if (tone === 'watch') watch.push('results are down 15–30%');
    if (miss != null && miss >= 15) watch.push(`${num(miss)}% of ${num(d.calls.length)} tracked calls were missed${missBefore != null ? ` (was ${num(missBefore)}%)` : ''}`);
    if (o && o.now && o.now.position - o.prev.position >= 3 && o.prev.position) watch.push(`average organic position slipped from ${num(o.prev.position, 1)} to ${num(o.now.position, 1)}`);
    const convChange = change(now.conv, before.conv);
    if (convChange != null && Math.abs(convChange) > 50) watch.push('the conversion change is large, so check whether conversion settings changed');
    if (watch.length) matters.push(['Watch', watch.join('; ') + '.']);
    if (waste.length) matters.push(['Paid terms to review', `${waste.map(([term, t]) => `"${term}" (${money(t.cost)})`).join(', ')} spent without converting.`]);
    const well = [];
    if (change(now.calls, before.calls) >= 10) well.push('calls from ads');
    if (change(now.conv, before.conv) >= 10) well.push('conversions');
    if (o && o.now && change(o.now.clicks, o.prev.clicks) >= 10) well.push('organic clicks');
    if (well.length) matters.push(['Doing well', `${well.join(', ')} up.`]);

    if (client) matters.splice((hasAds ? 1 : 0) + (o && o.now ? 1 : 0)); // facts only: no advice or warnings

    const was = (text) => `${wasName}: ${text}`;
    let html = `<header><h1>${esc(d.account)}: rundown</h1><div>${esc(nowName)} ${esc(d.end.slice(0, 4))} compared with ${esc(wasName)}. Paid and organic reported separately.</div></header>`;
    html += `<h2>What matters</h2><div class="card"><ul>${matters.map(([k, v]) => `<li><b>${esc(k)}:</b> ${esc(v)}</li>`).join('')}</ul></div>`;
    if (d.partial) html += '<div class="verdict">The period includes today, so the latest figures are still arriving.</div>';

    if (!client) html += nextSteps(d, { scorecard, waste, best, miss, now, before, drops, keywords, money, hasAds });

    // Part 1: paid
    const callWords = change(now.calls, before.calls);
    const paidVerdict = (callWords == null ? `${num(now.calls)} calls from ads.` : `Calls ${Math.abs(callWords) < 0.5 ? 'were flat' : `${callWords > 0 ? 'up' : 'down'} ${num(Math.abs(callWords))}%`} against ${wasName}.`)
      + (miss != null ? ` Missed calls: ${missBefore != null ? `${num(missBefore)}% → ` : ''}${num(miss)}%.` : '');
    const paidStart = html.length;
    html += `<h1 class="band paid" style="break-before:auto">Part 1: Paid (Google Ads)</h1><h2>${esc(d.account)} ${client ? '' : chip(tone)}</h2><div class="verdict">${esc(paidVerdict)}</div><div class="tiles">`
      + tile('Calls from ads', num(now.calls), delta(now.calls, before.calls), was(num(before.calls)))
      + tile('Ad spend', money(now.cost), delta(now.cost, before.cost, false, true), was(money(before.cost)))
      + tile('Cost per call', show(ratio(now.cost, now.calls), cpc), delta(ratio(now.cost, now.calls), ratio(before.cost, before.calls), true), was(show(ratio(before.cost, before.calls), cpc)))
      + tile('Paid CTR', show(ratio(now.clicks, now.impr, 100), (v) => num(v, 2) + '%'), delta(ratio(now.clicks, now.impr), ratio(before.clicks, before.impr)), was(show(ratio(before.clicks, before.impr, 100), (v) => num(v, 2) + '%')))
      + tile('Conversions', conv(now.conv), delta(now.conv, before.conv), was(conv(before.conv)))
      + tile('Conv. rate', show(ratio(now.conv, now.clicks, 100), pct), delta(ratio(now.conv, now.clicks), ratio(before.conv, before.clicks)), was(show(ratio(before.conv, before.clicks, 100), pct)))
      + '</div><div class="two">'
      + card('Calls per day', pair(now.calls / length, before.calls / beforeLength, (v) => num(v, 1)))
      + card(`Spend per day (${d.currency === 'USD' ? '$' : d.currency})`, pair(now.cost / length, before.cost / beforeLength, (v) => num(v)))
      + card('Conversions per day', pair(now.conv / length, before.conv / beforeLength, (v) => num(v, v < 10 ? 1 : 0)))
      + '</div>'
      + card(step === 1 ? 'Calls by day' : step === 7 ? 'Calls per day, by week' : 'Calls per day, by 4 weeks', bars(buckets, (v) => num(v, step === 1 ? 0 : 1), 1080, 164), 'light = previous period, blue = this period');

    if (!d.noCampaigns) html += '<h2>Paid scorecard</h2><div class="card">'
      + table(['Campaign', ...(client ? [] : ['Status']), 'Calls', 'vs previous', 'Spend', 'Cost/call', 'Clicks', 'CTR', 'Conv.', 'Conv. rate'],
        scorecard.map(([name, a, b]) => [`<b>${esc(name)}</b>`, ...(client ? [] : [chip(judge(a, b))]), num(a.calls), delta(a.calls, b.calls), money(a.cost), show(ratio(a.cost, a.calls), cpc),
          num(a.clicks), show(ratio(a.clicks, a.impr, 100), pct), conv(a.conv), show(ratio(a.conv, a.clicks, 100), (v) => num(v) + '%')]))
      + '<p class="note">Conversions can include page views, directions and store visits, so conversion rate can pass 100%. Calls are the fairer measure.</p></div>';

    if (d.terms) html += '<h2>Paid keywords that worked</h2><div class="two">'
      + card('Top 10 search terms, by conversions', hbars(best.map(([term, t]) => [term, t.conv]), 'conv.'))
      + (isAppliance(d.account) ? card('Clicks by theme', hbars(themes(d.account, [...terms].map(([term, t]) => [term, t.clicks])), 'clicks')) : '')
      + '</div>'
      + card('Top paid search terms', table(['Search term', 'Clicks', 'CTR', 'Conv.', 'Conv. rate'],
        clicked.map(([term, t]) => [esc(term), num(t.clicks), show(ratio(t.clicks, t.impr, 100), (v) => num(v) + '%'), conv(t.conv), show(ratio(t.conv, t.clicks, 100), (v) => num(v) + '%')])))
      + '<p class="note">Search terms cover campaigns that report them; Performance Max terms are not included.</p>';

    if (!hasAds) html = html.slice(0, paidStart);

    // Part 2: organic (left out when the account has neither source)
    if (o || engines.length) {
      const words = [];
      if (o && o.now) words.push(`Clicks (${oNowName}) ${moveWords(o.now.clicks, o.prev.clicks, (v) => num(v))}.`);
      if (keywords.length) words.push(`Tracked keywords in the top 10: ${top(keywords, 'before', 10)} → ${top(keywords, 'now', 10)} of ${keywords.length}; top 3: ${top(keywords, 'before', 3)} → ${top(keywords, 'now', 3)}.`);
      html += `<h1 class="band org">Part 2: Organic (Google Search)</h1><h2>${esc(d.account)}</h2><div class="verdict">${esc(words.join(' '))}</div><div class="tiles">`;
      if (o && o.now) {
        const n = o.now, p = o.prev;
        html += tile('Organic clicks', num(n.clicks), delta(n.clicks, p.clicks), oWas(num(p.clicks)))
          + tile('Impressions', num(n.impressions), delta(n.impressions, p.impressions), oWas(num(p.impressions)))
          + tile('Organic CTR', num(n.ctr * 100, 2) + '%', delta(n.ctr, p.ctr), oWas(num(p.ctr * 100, 2) + '%'))
          + tile('Avg position', n.position ? num(n.position, 1) : '–', delta(n.position, p.position, true), oWas(p.position ? num(p.position, 1) : '–') + ' (lower is better)');
      }
      if (keywords.length) {
        html += tile('Tracked keywords in top 3', `${top(keywords, 'now', 3)} of ${keywords.length}`, delta(top(keywords, 'now', 3), top(keywords, 'before', 3)), `At start: ${top(keywords, 'before', 3)}`)
          + tile('Tracked keywords in top 10', `${top(keywords, 'now', 10)} of ${keywords.length}`, delta(top(keywords, 'now', 10), top(keywords, 'before', 10)), `At start: ${top(keywords, 'before', 10)}`);
      }
      html += '</div>';
      if (o && o.now) {
        const days = daysIn(o.start, o.end);
        const oPair = (a, b, format) => bars([{ label: oWasName, value: b }, { label: oNowName, value: a, now: true }], format);
        html += '<div class="two">' + card('Organic clicks per day', oPair(o.now.clicks / days, o.prev.clicks / days, (v) => num(v, v < 10 ? 1 : 0)))
          + card('Impressions per day', oPair(o.now.impressions / days, o.prev.impressions / days, (v) => num(v))) + '</div>'
          + `<p class="note">Search Console: ${esc(o.site)}, ${esc(span(o.start, o.end))} (the last days are incomplete, so they are left out).</p>`;
      }
      if (engines.length) {
        const moves = (k, up) => k.filter((r) => r.now && r.before && (up ? r.before - r.now >= 3 : r.now - r.before >= 3)).length;
        html += '<h2>Keyword rankings (SE Ranking)</h2><div class="card">' + table(['Location', 'Tracked', 'Top 3 at start', 'Top 3 now', 'Top 10 at start', 'Top 10 now', 'Up 3+ places', 'Down 3+ places'],
          engines.map((e) => [esc(e.engine), num(e.keywords.length), num(top(e.keywords, 'before', 3)), num(top(e.keywords, 'now', 3)),
            num(top(e.keywords, 'before', 10)), num(top(e.keywords, 'now', 10)), num(moves(e.keywords, true)), num(moves(e.keywords, false))]));
        if (!client && drops.length) html += `<p class="note">Slipped: ${drops.slice(0, 5).map((r) => esc(`${r.keyword} ${r.before} → ${r.now || 'not found'}`)).join('; ')}.</p>`;
        html += `<p class="note">SE Ranking project ${esc(d.ranking.project)}; position at the start and end of the period.</p></div>`;
      }
      if (o && o.queries.length) {
        html += '<h2>Organic keywords that worked</h2><div class="two">'
          + card('Top 10 queries, by clicks', hbars(o.queries.slice(0, 10).map((q) => [q.key, q.clicks]), 'clicks'))
          + (isAppliance(d.account) ? card('Clicks by theme', hbars(themes(d.account, o.queries.map((q) => [q.key, q.clicks])), 'clicks')) : '')
          + '</div>'
          + card('Top organic queries', table(['Search query', 'Clicks', 'Impr.', 'CTR', 'Position'],
            o.queries.slice(0, 5).map((q) => [esc(q.key), num(q.clicks), num(q.impressions), num(q.ctr * 100, 1) + '%', num(q.position, 1)])))
          + (isAppliance(d.account) ? '<p class="note">Themes count the top queries only.</p>' : '');
      }
    }
    // Others read this file, so name the missing part only; the technical reason stays in the run log.
    const left = (d.missing || []).map((m) => `${m.split(':')[0]}: not available for this report`);
    if (!client && left.length) html += `<div class="card"><h3>Not in this report</h3><ul>${left.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>`;
    html += `<p class="note">Sources: Google Ads, Search Console and SE Ranking, read ${esc(d.readOn)}. Platform-reported conversions. Dates follow each account’s own time zone.${client ? '' : ' Internal: do not forward to clients.'}</p>`;
    if (client) html = plain(html);
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(d.account)} rundown: ${esc(d.start)} to ${esc(d.end)}</title><style>${CSS}</style><main>${html}</main>`;
  };

  const parseCsv = (text) => {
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
  };
  const toDaily = (rows) => rows.map((r) => ({ day: r.Day, campaign: r.Campaign, cost: +r.Cost || 0, clicks: +r.Clicks || 0,
    impr: +r['Impr.'] || 0, conv: +r.Conversions || 0, calls: +r['Phone calls'] || 0, currency: r['Currency code'] }));

  // Reads one account's figures and builds its report. Used by the page and by scripts/scheduled_reports.js.
  const collect = async ({ get, searchRange, connection, account, start, end, today, siteUrl, projectId, projectTitle }) => {
    const length = daysIn(start, end);
    const prevEnd = addDays(start, -1), prevStart = addDays(prevEnd, 1 - length);
    const json = async (path, params) => (await get(path, params)).json();
    const csv = async (kind, from, to) => {
      const res = await get('/api/google-ads/report.csv', { connection_id: connection, customer_id: account.customer_id, start: from, end: to, kind });
      const [head = [], ...rows] = parseCsv(await res.text());
      return rows.map((r) => Object.fromEntries(head.map((h, i) => [h, r[i]])));
    };
    const missing = [];
    const optional = async (label, work) => {
      try { return await work(); } catch (e) {
        if (e.message !== 'No ranking checks in this period.') failed.push(`${label}: ${e.message}`);
        missing.push(`${label}: ${e.message}`);
        return null;
      }
    };
    const failed = [];
    const [daily, dailyBefore] = await Promise.all([csv('daily', start, end), csv('daily', prevStart, prevEnd)]);
    const terms = (await optional('Search terms', () => csv('search_terms', start, end)) || [])
      .map((r) => ({ term: r['Search term'], impr: +r['Impr.'] || 0, clicks: +r.Clicks || 0, cost: +r.Cost || 0, conv: +r.Conversions || 0 }));
    const calls = await optional('Call details', async () => (await csv('call_details', start, end)).map((r) => r['Call status']));
    const callsBefore = await optional('Earlier call details', async () => (await csv('call_details', prevStart, prevEnd)).map((r) => r['Call status']));

    let organic = null;
    if (siteUrl) {
      organic = await optional('Search Console', async () => {
        const range = searchRange(start, end);
        const [all, one] = await Promise.all([json('/api/gsc/report', range), json('/api/gsc/report', { ...range, site: siteUrl })]);
        const row = (all.sites || []).find((s) => s.site === siteUrl);
        if (!row || row.error) throw new Error(row ? row.error : 'Property not available.');
        return { site: siteUrl, ...range, prevStart: all.prev_start, prevEnd: all.prev_end, now: row.now, prev: row.prev, queries: one.query || [], pages: one.page || [] };
      });
    } else missing.push('Search Console: no property chosen.');

    let ranking = null;
    if (projectId) {
      ranking = await optional('SE Ranking', async () => {
        const data = await json('/api/seranking/report', { site_id: projectId, start, end });
        if (!data.engines.length) throw new Error('No ranking checks in this period.');
        return { project: projectTitle, engines: data.engines };
      });
    } else missing.push('SE Ranking: no project chosen.');

    const rows = toDaily(daily), earlier = toDaily(dailyBefore);
    // A part that could not be read would show as zero or empty, which misleads. Make no report instead.
    if (failed.length) throw new Error(failed[0]);
    const data = {
      account: account.name, currency: (rows[0] || earlier[0] || {}).currency || account.currency || 'USD',
      start, end, prevStart, prevEnd, partial: end >= today, daily: rows, dailyBefore: earlier, terms, calls, callsBefore,
      organic, ranking, missing, readOn: nice(today),
    };
    return { internal: buildReport({ ...data, audience: 'internal' }), client: buildReport({ ...data, audience: 'client' }), missing, spent: [...rows, ...earlier].some((r) => r.cost > 0) };
  };
  const slug = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  if (typeof module !== 'undefined') module.exports = { buildReport, collect, slug }; // for the test and the scheduled script
  if (typeof document === 'undefined') return;

  const $ = (id) => document.getElementById(id);
  let theme = null;
  try { theme = localStorage.getItem('mmi-theme'); } catch { /* private window */ }
  document.documentElement.dataset.theme = theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
  const today = iso(new Date());
  $('end').value = addDays(today, -1);
  $('start').value = addDays(today, -30);

  let connection, accounts = [];
  const get = async (path, params) => {
    const res = await fetch(path + '?' + new URLSearchParams(params), { headers: { 'X-MMI-Request': '1' }, cache: 'no-store' });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).detail || 'HTTP ' + res.status);
    return res;
  };
  const json = async (path, params) => (await get(path, params)).json();

  const option = (select, value, label) => {
    const o = document.createElement('option');
    o.value = value;
    o.textContent = label;
    $(select).append(o);
  };

  let sites = [], projects = [];
  // Only an exact name match is preselected, so one client's figures never land in another's report.
  const match = () => {
    const account = accounts.find((a) => a.customer_id === $('account').value);
    if (!account) return;
    const site = window.MMI_SITES.site(account.name, sites);
    $('site').value = site ? site.site : '';
    const key = window.MMI_SITES.key(account.name);
    const project = projects.find((p) => window.MMI_SITES.key(p.title) === key);
    $('project').value = project ? String(project.id) : '';
  };

  // Opens the browser's print window on the report only; the page title becomes the suggested PDF name.
  // The app makes the PDF and the browser saves it straight to Downloads: no print window.
  const savePdf = async (html, name) => {
    const res = await fetch('/api/report/pdf', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-MMI-Request': '1' },
      body: JSON.stringify({ html, name }),
    });
    if (!res.ok) {
      let why = '';
      try { why = (await res.json()).detail || ''; } catch { /* not JSON */ }
      throw new Error(why || `The PDF could not be made (${res.status}).`);
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement('a');
    a.href = url; a.download = name + '.pdf';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const download = async () => {
    const account = accounts.find((a) => a.customer_id === $('account').value);
    const start = $('start').value, end = $('end').value;
    if (!account || !start || !end || start > end) { $('msg').textContent = 'Choose an account and a valid date range.'; return; }
    const length = daysIn(start, end);
    if (length > 400) { $('msg').textContent = 'Choose a period of 400 days or less.'; return; }
    const siteUrl = $('site').value, projectId = $('project').value;
    $('download').disabled = true;
    $('msg').textContent = `Preparing ${account.name}… this can take half a minute.`;
    try {
      const audience = $('audience').value;
      const made = await collect({
        get, searchRange: window.MMI_SITES.searchRange, connection, account, start, end, today, siteUrl, projectId,
        projectTitle: (projects.find((p) => String(p.id) === projectId) || {}).title,
      });
      const { missing } = made;
      const fileName = `${account.name} - ${start} to ${end} - ${audience === 'internal' ? 'Internal' : 'Client'}`.replace(/[\\/:*?"<>|]+/g, ' ');
      await savePdf(made[audience], fileName);
      $('msg').textContent = `Saved as "${fileName}.pdf" in your Downloads folder.` + (missing.length ? ` Left out: ${missing.length} part(s), listed at the end of the report.` : '');
    } catch (e) { $('msg').textContent = 'Report failed. ' + e.message; }
    $('download').disabled = false;
  };

  const start = async () => {
    $('msg').textContent = 'Loading accounts…';
    try {
      const status = await (await fetch('/api/status', { cache: 'no-store' })).json();
      const conn = status.connections.find((c) => c.ads_scope_granted);
      if (!conn) throw new Error('No Google account is connected. Connect it on the full dashboard.');
      connection = conn.connection_id;
      const list = await json('/api/google-ads/accounts', { connection_id: connection });
      accounts = (list.accounts || []).filter((a) => !a.manager && a.status === 'ENABLED').sort((a, b) => a.name.localeCompare(b.name));
      accounts.forEach((a) => option('account', a.customer_id, a.name));
      $('account').disabled = $('download').disabled = !accounts.length;
      $('msg').textContent = accounts.length ? '' : 'No accounts found.';
    } catch (e) { $('msg').textContent = e.message; return; }
    // The two organic lists are optional: the paid report works without them.
    option('site', '', 'None');
    option('project', '', 'None');
    const range = window.MMI_SITES.searchRange($('start').value, $('end').value);
    const [gsc, se] = await Promise.all([
      json('/api/gsc/report', range).catch(() => ({})), json('/api/seranking/report', {}).catch(() => ({}))]);
    sites = (gsc.sites || []).filter((s) => !s.error);
    projects = se.projects || [];
    sites.forEach((s) => option('site', s.site, s.site));
    projects.forEach((p) => option('project', String(p.id), p.title));
    $('site').disabled = $('project').disabled = false;
    match();
  };

  $('account').addEventListener('change', match);
  $('download').addEventListener('click', download);
  start();
})();

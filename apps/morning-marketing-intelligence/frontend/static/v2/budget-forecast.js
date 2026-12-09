// V2 Budget Intelligence: month-to-date pacing and month-end forecast for the live client. Everything forecast is labelled
// an estimate; actual spend comes from Google Ads. One read-only report per load (daily campaign data, 1st → yesterday,
// in the account's time zone). Nothing changes any budget.
(function () {
  'use strict';
  const shift = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const monthDays = (iso) => new Date(Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7), 0)).getUTCDate();

  // days: [{ day, cost, conv }] for complete days of this month (one row per day, account totals).
  // plan: monthly budget or null. Returns actuals, run-rate forecast, confidence and scenarios.
  function forecast(days, today, plan) {
    const first = today.slice(0, 8) + '01', last = shift(today, -1);
    if (last < first) return null; // the 1st: no complete day yet
    const total = monthDays(today), elapsed = +last.slice(8), remaining = total - elapsed;
    const byDay = {}; days.forEach((d) => { byDay[d.day] = d; });
    const series = []; for (let x = first; x <= last; x = shift(x, 1)) series.push(byDay[x] ? byDay[x].cost : 0); // no row = no spend that day
    const mtd = series.reduce((s, v) => s + v, 0), conv = days.reduce((s, d) => s + (d.conv || 0), 0);
    const recent = series.slice(-7), rate = recent.reduce((s, v) => s + v, 0) / recent.length;
    const mean = rate, sd = Math.sqrt(recent.reduce((s, v) => s + (v - mean) * (v - mean), 0) / recent.length), cv = mean ? sd / mean : 0;
    const confidence = elapsed < 7 ? 'Low: under 7 days of data' : cv > 0.5 ? 'Low: daily spend varies a lot' : cv > 0.25 ? 'Medium' : 'High: steady daily spend';
    const cpa = conv >= 10 ? mtd / conv : null; // conversions estimate only with 10+ conversions so far
    const scenario = (name, daily) => ({ name, daily, monthEnd: mtd + daily * remaining, conv: cpa ? conv + (daily * remaining) / cpa : null });
    const required = plan != null && remaining > 0 ? Math.max(0, (plan - mtd) / remaining) : null;
    const scenarios = [scenario('Keep current daily spend', rate), scenario('Increase daily spend 20%', rate * 1.2), scenario('Reduce daily spend 20%', rate * 0.8)]
      .concat(required != null ? [scenario('Spend exactly the monthly budget', required)] : []);
    const median = series.slice().sort((a, b) => a - b)[Math.floor(series.length / 2)] || 0;
    const spikes = series.map((v, i) => ({ day: shift(first, i), cost: v })).filter((x) => median > 0 && x.cost > median * 2);
    return { first, last, total, elapsed, remaining, mtd, conv, rate, cpa, confidence, projected: mtd + rate * remaining,
      required, pace: plan ? mtd / (plan * elapsed / total) : null, scenarios, spikes, series };
  }
  window.MMI_BUDGET = { forecast };

  // ------------------------------------------------------------------ page part
  if (!window.MMI || !window.MMI.ui) return;
  const { h, card, table, kpiRow, money, fmt } = window.MMI.ui;
  const H = { 'X-MMI-Request': '1', 'Content-Type': 'application/json' };

  // ctx: { cid, client, currency, budgetRows (this period's campaign report rows), render }
  window.MMI_BUDGET.card = function (o, ctx) {
    if (!ctx.cid) return card('Month-to-date forecast', 'Load the client live (Load live data) to see month-to-date pacing and a month-end forecast.', null);
    const acc = window.MMI.current().accounts.filter((a) => a.customer_id === ctx.cid)[0] || {};
    const today = window.MMI_COMPARE ? window.MMI_COMPARE.todayIn(acc.time_zone) : new Date().toISOString().slice(0, 10);
    const load = async () => {
      o.mtdBusy = true; o.mtdMsg = 'Loading month to date (1 read-only report)…'; ctx.render();
      try {
        const first = today.slice(0, 8) + '01', last = shift(today, -1);
        if (last < first) throw new Error('No complete day this month yet (today is the 1st in the account’s time zone).');
        const q = new URLSearchParams({ connection_id: window.MMI.current().connection, customer_id: ctx.cid, start: first, end: last, kind: 'campaign_daily' });
        const [res, prof] = await Promise.all([fetch('/api/google-ads/report.csv?' + q, { headers: H, cache: 'no-store' }),
          fetch('/api/workspace/profile?customer_id=' + ctx.cid, { headers: H, cache: 'no-store' })]);
        if (!res.ok) { let d = 'HTTP ' + res.status; try { d = (await res.json()).detail || d; } catch (e) { /* not JSON */ } throw new Error(d); }
        o.mtd = { cid: ctx.cid, today, rows: window.MMI_COMPARE.parseReport(await res.text()), at: new Date() };
        o.profile = prof.ok ? (await prof.json()).profile || {} : {};
        o.mtdMsg = '';
      } catch (e) { o.mtdMsg = 'Could not load: ' + e.message; }
      o.mtdBusy = false; ctx.render();
    };
    const head = h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', disabled: !!o.mtdBusy, text: o.mtdBusy ? 'Loading…' : (o.mtd && o.mtd.cid === ctx.cid ? 'Reload' : 'Load month to date'), onclick: load }));
    if (!o.mtd || o.mtd.cid !== ctx.cid) return card('Month-to-date forecast', o.mtdMsg || `Month to date for ${ctx.client}, 1st to yesterday in the account’s time zone (${acc.time_zone || 'not reported'}).`, head);

    const num = window.MMI.num, cur = ctx.currency, profile = o.profile || {};
    const days = {}; const camps = {};
    o.mtd.rows.forEach((r) => {
      const d = days[r.Day] || (days[r.Day] = { day: r.Day, cost: 0, conv: 0 }); d.cost += num(r.Cost) || 0; d.conv += num(r.Conversions) || 0;
      const c = camps[r.Campaign] || (camps[r.Campaign] = { name: r.Campaign, cost: 0, conv: 0 }); c.cost += num(r.Cost) || 0; c.conv += num(r.Conversions) || 0;
    });
    const f = forecast(Object.values(days), o.mtd.today, profile.monthly_budget != null ? profile.monthly_budget : null);
    if (!f) return card('Month-to-date forecast', 'No complete day this month yet.', head);
    const planIn = h('input', { type: 'number', min: '0', step: 'any', 'aria-label': 'Monthly budget', placeholder: 'e.g. 3000' });
    planIn.value = profile.monthly_budget != null ? profile.monthly_budget : '';
    const tcpaIn = h('input', { type: 'number', min: '0', step: 'any', 'aria-label': 'Target CPA', placeholder: 'optional' });
    tcpaIn.value = profile.target_cpa != null ? profile.target_cpa : '';
    const save = async () => {
      const next = Object.assign({}, profile, { monthly_budget: planIn.value === '' ? null : +planIn.value, target_cpa: tcpaIn.value === '' ? null : +tcpaIn.value });
      const r = await fetch('/api/workspace/profile', { method: 'POST', headers: H, body: JSON.stringify({ customer_id: ctx.cid, profile: next }) }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (r) { o.profile = r.profile; ctx.render(); } else window.alert('Could not save the targets.');
    };
    const cpa = f.conv ? f.mtd / f.conv : null, tcpa = profile.target_cpa;
    const budgetByName = {}; (ctx.budgetRows || []).forEach((r) => { if (/daily/i.test(r.budgetType || 'Daily')) budgetByName[r.campaign] = num(r.budget); });
    const campRows = Object.values(camps).sort((a, b) => b.cost - a.cost).map((c) => {
      const b = budgetByName[c.name], expected = b ? b * f.elapsed : null, use = expected ? c.cost / expected : null;
      return [c.name, money(c.cost, cur), fmt(c.conv, 1), money(c.conv ? c.cost / c.conv : null, cur), b ? money(b, cur) : '—', money(expected, cur),
        use == null ? '—' : fmt(use * 100) + '%' + (use < 0.85 ? ' · under' : use > 1.15 ? ' · over' : '')];
    });
    return h('div', null, card('Month-to-date forecast', `${f.first} to ${f.last} (${f.elapsed} of ${f.total} days) · actual spend from Google Ads, forecasts are estimates from the last 7 days’ run rate · confidence: ${f.confidence}.` +
        (o.mtdMsg ? ' ' + o.mtdMsg : ''), head,
      h('div', { class: 'pad' },
        kpiRow([['Spend so far (actual)', money(f.mtd, cur), fmt(f.conv, 1) + ' conversions · CPA ' + money(cpa, cur) + (tcpa ? ' vs target ' + money(tcpa, cur) : '')],
          ['Month-end forecast (estimate)', money(f.projected, cur), 'at ' + money(f.rate, cur) + ' a day'],
          ['Monthly budget', profile.monthly_budget != null ? money(profile.monthly_budget, cur) : 'not set', f.pace != null ? 'pace ' + fmt(f.pace * 100) + '% of plan to date' : 'enter it below'],
          ['Needed per day to hit budget', f.required != null ? money(f.required, cur) : '—', f.remaining + ' days left']]),
        h('div', { class: 'filters' }, h('div', { class: 'filterbox' }, h('label', { text: 'Monthly budget' }), planIn),
          h('div', { class: 'filterbox' }, h('label', { text: 'Target CPA' }), tcpaIn),
          h('button', { class: 'btn', type: 'button', text: 'Save targets', onclick: save }), h('span', { class: 'sub', text: 'Saved in this client’s profile on this computer.' })),
        table(['Scenario (estimate)', 'Daily spend', 'Month-end spend', 'Month-end conversions'], f.scenarios.map((s) => [s.name, money(s.daily, cur), money(s.monthEnd, cur),
          s.conv == null ? 'not estimated (under 10 conversions so far)' : '≈ ' + fmt(s.conv, 0) + ' if CPA stays at ' + money(f.cpa, cur)])),
        f.spikes.length ? h('div', { class: 'connmsg warn', text: 'Unusual days (over twice the median daily spend): ' + f.spikes.map((x) => x.day + ' ' + money(x.cost, cur)).join(', ') }) : null)),
      card('Campaign pacing this month', 'Spend so far against today’s daily budget × days elapsed. A budget changed during the month makes this approximate.', null,
        table(['Campaign', 'Spend so far', 'Conversions', 'CPA', 'Daily budget', 'Expected by now', 'Budget used'], campRows)));
  };
})();

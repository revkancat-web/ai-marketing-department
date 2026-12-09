// Morning Intelligence: one row per client, each judged only against its own previous period.
// Live Google Ads only: when live data is unavailable the page says why and how to fix it.
// Nothing is summed or compared across clients (CLAUDE.md rule 3), and currencies stay per client.
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);

  const view = { live: false, rows: [], meta: null, loading: true, error: '', ledger: {}, ledgerError: '' };
  const offline = (why) => { view.error = why; view.loading = false; render(); };

  // ------------------------------------------------------------------ numbers
  const div = (a, b) => (a == null || b == null || !b ? null : a / b);
  const chg = (a, b) => (a == null || b == null || !b ? null : ((a - b) / b) * 100);
  const fmt = (n, d) => (n == null || !isFinite(n) ? '—' : n.toLocaleString(undefined, { maximumFractionDigits: d || 0 }));
  const pct = (n) => (n == null ? '—' : (n > 0 ? '+' : '') + fmt(n, 0) + '%');
  function money(n, cur) {
    if (n == null || !isFinite(n)) return '—';
    try { if (/^[A-Z]{3}$/.test(cur || '')) return n.toLocaleString(undefined, { style: 'currency', currency: cur, maximumFractionDigits: n >= 100 ? 0 : 2 }); } catch (e) { /* unknown code */ }
    return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
  }

  // Health of one client against its own previous period. Thresholds are starting points, not rules.
  // Each rule also yields a structured finding (V2): metric, current, comparison, confidence, where to look next.
  function assess(r) {
    if (r.error) return { health: 'Error', reason: r.error, findings: [] };
    const c = r.current, p = r.previous;
    if (!c || (!c.cost && !c.impressions)) return { health: 'No activity', reason: 'No spend or impressions in this period.', findings: [] };
    const cur = r.currency, cpa = div(c.cost, c.conversions), pcpa = p ? div(p.cost, p.conversions) : null;
    const cpaCh = chg(cpa, pcpa), convCh = p ? chg(c.conversions, p.conversions) : null, costCh = p ? chg(c.cost, p.cost) : null;
    const weak = c.conversions < 30 && (!p || p.conversions < 30);
    const low = p ? Math.min(c.conversions, p.conversions) : c.conversions;
    const confidence = !p ? 'low' : low >= 30 ? 'high' : low >= 10 ? 'medium' : 'low';
    const reasons = [], F = [];
    const found = (rule, sev, title, metric, unit, current, comparison, investigate, module) =>
      F.push({ rule, sev, title, metric, unit, current, comparison, investigate, module, confidence, kind: 'actual' });
    let level = 0; // 0 stable, 1 needs attention, 2 critical
    if (c.cost > 0 && !c.conversions && p && p.conversions > 0) {
      level = 2; reasons.push('Conversions dropped to zero while spending ' + money(c.cost, cur) + '. Check tracking first.');
      found('conv_zero', 'critical', 'Conversions dropped to zero', 'Conversions', 'n', c.conversions, p.conversions,
        'Check conversion tracking first: tag firing, recent site changes, conversion action status.', 'tracking');
    }
    if (cpaCh != null && cpaCh > 15) {
      const l = cpaCh > 30 && !weak ? 2 : 1;
      level = Math.max(level, l); reasons.push('CPA ' + money(pcpa, cur) + ' → ' + money(cpa, cur) + ' (' + pct(cpaCh) + ').');
      found('cpa_up', l === 2 ? 'critical' : weak ? 'medium' : 'high', 'CPA up ' + pct(cpaCh), 'CPA', 'money', cpa, pcpa,
        'Look for changes in this period (Change History), new wasted search terms, then budget limits.', 'changes');
    }
    if (convCh != null && convCh < -15 && c.conversions > 0) {
      const l = convCh < -30 && !weak ? 2 : 1;
      level = Math.max(level, l); reasons.push('Conversions ' + fmt(p.conversions, 1) + ' → ' + fmt(c.conversions, 1) + ' (' + pct(convCh) + ').');
      found('conv_down', l === 2 ? 'critical' : weak ? 'medium' : 'high', 'Conversions down ' + pct(convCh), 'Conversions', 'n', c.conversions, p.conversions,
        'Compare campaigns in Client Reporting to see where the drop is, then check Change History and tracking.', 'reporting');
    }
    if (costCh != null && costCh > 30) {
      level = Math.max(level, 1); reasons.push('Spend up ' + pct(costCh) + '.');
      found('spend_up', 'medium', 'Spend up ' + pct(costCh), 'Spend', 'money', c.cost, p.cost,
        'Check budget changes in Change History and whether conversions grew with spend.', 'changes');
    }
    if (weak && level) reasons.push('Under 30 conversions: weak evidence.');
    if (!p && !level) return { health: 'No comparison', reason: 'No comparison period chosen, so changes cannot be judged. Turn on Compare in the date picker.', cpa, cpaCh, findings: F };
    return { health: ['Stable', 'Needs attention', 'Critical'][level], reason: reasons.join(' ') || 'Within normal range against its comparison period.', cpa, cpaCh, findings: F };
  }
  // Signs that "conversions" is not counting leads, or that tracking broke. Each client against itself only.
  const MICRO = /page.?view|engag|scroll|session|first.?visit|store visit|view.?item|time on site/i;
  function sanityFindings(r) {
    const c = r.current, p = r.previous, F = [];
    if (!c || r.error) return F;
    const found = (rule, sev, title, evidence, metric, current, comparison, confidence) => F.push({ rule, sev, title, evidence, metric, unit: 'n',
      current, comparison, confidence, module: 'tracking', kind: 'calculated', investigate: 'Open Conversion Tracking Doctor for this client and check which actions are primary.' });
    // Calls, store visits and directions are counted without a site click, so only the rest must stay below clicks.
    const nonLead = (r.by_action || []).filter((a) => /phone call|store visit|directions|local action/i.test(a.category + ' ' + a.action)).reduce((s, a) => s + a.conversions, 0);
    if (c.conversions >= 10 && c.clicks && c.conversions - nonLead > c.clicks)
      found('conv_exceeds_clicks', 'high', 'Conversions exceed clicks', 'Conversions (' + fmt(c.conversions) + ') exceed clicks (' + fmt(c.clicks) + '): a non-lead action such as a page view, store visit or engagement is probably counted as a primary conversion.',
        'Conversions vs clicks', c.conversions, c.clicks, 'high');
    if (c.clicks >= 50 && !c.conversions && (!p || !p.conversions))
      found('no_conversions', 'high', 'No conversions recorded', 'No conversions from ' + fmt(c.clicks) + ' clicks' + (p ? ' in either period' : '') + ': conversion tracking may be missing.',
        'Conversions', c.conversions, p ? p.conversions : null, 'medium');
    const costCh = p ? chg(c.cost, p.cost) : null;
    if (p && p.conversions >= 10 && c.conversions >= 3 * p.conversions && (costCh == null || costCh < 50))
      found('conv_tripled', 'medium', 'Conversions tripled on flat spend', 'Conversions tripled (' + fmt(p.conversions, 1) + ' → ' + fmt(c.conversions, 1) + ') while spend changed ' + pct(costCh) + ': check for a duplicate tag or a newly primary action.',
        'Conversions', c.conversions, p.conversions, 'medium');
    const by = r.by_action || [], all = by.reduce((s, a) => s + a.conversions, 0);
    // Google's automatic "Local actions - ..." are secondary by default, so they would only add noise here.
    if (by[0] && all >= 10 && by[0].conversions / all >= 0.5 && MICRO.test(by[0].action) && !/^local actions/i.test(by[0].action))
      found('micro_top_action', 'low', 'Browsing action leads all conversions', '"' + by[0].action + '" is ' + fmt((by[0].conversions / all) * 100) + '% of all conversions: make sure it is not a primary action.',
        'Share of all conversions', by[0].conversions, all, 'low');
    return F;
  }
  const sanity = (r) => sanityFindings(r).map((f) => f.evidence);

  const SEVRANK = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
  const OPEN = { new: 1, reviewed: 1, in_progress: 1 };
  const ORDER = { Critical: 0, 'Needs attention': 1, Error: 2, Stable: 3, 'No comparison': 4, 'No activity': 5 };
  window.MMI_ASSESS = assess; // for static/selftest.html
  window.MMI_SANITY = sanity;
  window.MMI_SANITY_FINDINGS = sanityFindings;
})();

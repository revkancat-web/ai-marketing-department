// Assert-based self-check for static/modules.js. Open static/selftest.html in any browser.
(function () {
  'use strict';
  const M = window.MMI, F = window.MMI_FIXTURES, results = [];
  const check = (name, ok) => results.push([name, !!ok]);
  const eq = (name, got, want) => check(name + ' → ' + JSON.stringify(got), JSON.stringify(got) === JSON.stringify(want));
  const safely = (name, fn) => { try { fn(); } catch (e) { check(name + ' threw: ' + e.message, false); } };

  safely('numbers', () => {
    eq('num 1,234.56', M.num('1,234.56'), 1234.56);
    eq('num Indian 1,23,456.78', M.num('1,23,456.78'), 123456.78);
    eq('num European 1.234,56', M.num('1.234,56'), 1234.56);
    eq('num decimal comma 12,5', M.num('12,5'), 12.5);
    eq('num dot thousands 1.234.567', M.num('1.234.567'), 1234567);
    eq('num 34.10%', M.num('34.10%'), 34.1);
    eq('num "< 10%"', M.num('< 10%'), 10);
    eq('num ₹ 2,150.00', M.num('₹ 2,150.00'), 2150);
    eq('num -12.5', M.num('-12.5'), -12.5);
    eq('num "--" is missing', M.num('--'), null);
    eq('num blank is missing', M.num(''), null);
    eq('num 0 stays 0', M.num('0'), 0);
  });

  safely('csv', () => {
    eq('quoted commas, quotes and newlines', M.parseDelimited('a,"b,""c"""\r\n1,"x\ny"', ','), [['a', 'b,"c"'], ['1', 'x\ny']]);
  });

  safely('utf-16 tab export', () => {
    const t = 'Report\n1 Oct - 31 Oct\nSearch term\tCost\tConversions\nfoo bar\t"1,000.00"\t0\nTotal: Search terms\t1000\t0\n';
    const buf = new Uint8Array(2 + t.length * 2);
    buf[0] = 0xff; buf[1] = 0xfe;
    for (let i = 0; i < t.length; i++) { buf[2 + i * 2] = t.charCodeAt(i) & 255; buf[3 + i * 2] = t.charCodeAt(i) >> 8; }
    const p = M.parseText(M.decode(buf.buffer), { required: ['term', 'cost'], optional: ['conv'] });
    eq('data rows', p.rows.length, 1);
    eq('total row ignored', p.skipped, 1);
    eq('cost parsed', M.num(p.rows[0].cost), 1000);
    eq('title lines kept', p.preamble, ['Report', '1 Oct - 31 Oct']);
  });

  safely('semicolon export', () => {
    const p = M.parseText('Search term;Cost\nabc;"1.234,50"\n', { required: ['term', 'cost'], optional: [] });
    eq('semicolon cost', M.num(p.rows[0].cost), 1234.5);
  });

  safely('missing column', () => {
    let message = '';
    try { M.parseText('x,y\n1,2\n', { required: ['term'], optional: [] }); } catch (e) { message = e.message; }
    check('error names the missing column', /Search term/.test(message));
  });

  safely('empty data', () => {
    let message = '';
    try { M.parseText('Search term,Cost\nTotal: Account,10\n', { required: ['term', 'cost'], optional: [] }); } catch (e) { message = e.message; }
    check('header-only / totals-only file says it has no data rows', /no data rows \(only total rows\)/.test(message));
  });

  safely('live report period', () => {
    const p = M.parseText('Campaign report (Google Ads API) for customer 1\n2026-10-01 - 2026-10-31\nCampaign,Cost\nA,1\n', { required: ['campaign', 'cost'], optional: [] });
    eq('period read from a live report header', M.periodOf(p), ['2026-10-01', '2026-10-31']);
  });

  safely('health (each client against its own comparison period)', () => {
    const A = window.MMI_ASSESS;
    const row = (cost, conv, pcost, pconv, extra) => Object.assign({ currency: 'USD', error: null,
      current: { cost, conversions: conv, impressions: 100 }, previous: pcost == null ? null : { cost: pcost, conversions: pconv } }, extra);
    const hl = (r) => A(r).health;
    eq('CPA +40% on 50 conversions → Critical', hl(row(1400, 50, 1000, 50)), 'Critical');
    eq('CPA +20% → Needs attention', hl(row(1200, 50, 1000, 50)), 'Needs attention');
    eq('CPA +40% but under 30 conversions → only Needs attention', hl(row(1400, 20, 1000, 20)), 'Needs attention');
    check('… and says the evidence is weak', /weak evidence/.test(A(row(1400, 20, 1000, 20)).reason));
    eq('Conversions -40% on 50 → Critical', hl(row(1000, 30, 1000, 50)), 'Critical');
    eq('Conversions fell to zero while spending → Critical', hl(row(500, 0, 500, 12)), 'Critical');
    eq('Spend up 35%, CPA flat → Needs attention', hl(row(1350, 67.5, 1000, 50)), 'Needs attention');
    eq('Small changes → Stable', hl(row(1050, 50, 1000, 50)), 'Stable');
    eq('CPA improved 30% → Stable', hl(row(700, 50, 1000, 50)), 'Stable');
    eq('No spend and no impressions → No activity', hl({ current: { cost: 0, conversions: 0, impressions: 0 }, previous: null, error: null }), 'No activity');
    eq('Account could not load → Error', hl(row(1, 1, 1, 1, { error: 'HTTP 403' })), 'Error');
    eq('Compare turned off → No comparison (not Stable)', hl(row(1000, 50, null, null)), 'No comparison');
    eq('Compare off still catches zero conversions? (needs a comparison) → No comparison', hl(row(500, 0, null, null)), 'No comparison');
  });

  safely('date presets (today is Sunday 15 Nov 2026, weeks start Monday)', () => {
    const D = window.MMI_DATES, t = '2026-11-15', r = (k, n) => D.resolve(k, t, n);
    eq('Today', r('today'), [t, t]);
    eq('Yesterday', r('yesterday'), ['2026-11-14', '2026-11-14']);
    eq('This week (Mon – today)', r('this_week'), ['2026-11-09', t]);
    eq('Last 7 days (to yesterday)', r('last_7'), ['2026-11-08', '2026-11-14']);
    eq('Last week (Mon – Sun)', r('last_week'), ['2026-11-02', '2026-11-08']);
    eq('Last 14 days', r('last_14'), ['2026-11-01', '2026-11-14']);
    eq('This month', r('this_month'), ['2026-11-01', t]);
    eq('Last 30 days (same as Google Ads)', r('last_30'), ['2026-10-16', '2026-11-14']);
    eq('Last month', r('last_month'), ['2026-10-01', '2026-10-31']);
    eq('Last month from 31 March', D.resolve('last_month', '2026-03-31'), ['2026-02-01', '2026-02-28']);
    eq('Last month from January', D.resolve('last_month', '2026-01-10'), ['2025-12-01', '2025-12-31']);
    eq('30 days up to today', r('n_today', 30), ['2026-10-17', t]);
    eq('30 days up to yesterday', r('n_yesterday', 30), ['2026-10-16', '2026-11-14']);
    eq('This week on a Monday', D.resolve('this_week', '2026-11-09'), ['2026-11-09', '2026-11-09']);
    eq('Compare: previous period', D.compareRange('2026-10-16', '2026-11-14', 'previous'), ['2026-09-16', '2026-10-15']);
    eq('Compare: same period last year', D.compareRange('2026-10-16', '2026-11-14', 'year'), ['2025-10-16', '2025-11-14']);
    eq('Compare: off', D.compareRange('2026-10-16', '2026-11-14', 'off'), null);
    eq('Days counted inclusively across a clock change', D.days('2026-10-20', '2026-11-05'), 17);
  });

  safely('optimisation plan', () => {
    const parse = (id, key, text) => { const inp = M.MODULES[id].inputs.filter((i) => i.key === key)[0]; return M.parseText(text, inp.fields); };
    const data = {
      reporting: { current: parse('reporting', 'current', F.campaigns), previous: parse('reporting', 'previous', F.campaignsPrev) },
      budget: { main: parse('budget', 'main', F.campaigns) },
      tracking: { main: parse('tracking', 'main', F.tracking +
        'Shop (web) page_view,Primary action,Google Analytics 4 (web),One,Page view,Recording conversions,4700\n') },
      'search-terms': { main: parse('search-terms', 'main', F.searchTerms) },
      qa: { keywords: parse('qa', 'keywords', F.keywords), ads: parse('qa', 'ads', F.ads) }
    };
    const { steps, missing } = M.planSteps(data, { budget: { days: '31' } });
    const has = (re, pri) => steps.some((s) => re.test(s.action) && (pri == null || s.pri === pri));
    check('plan: GA4 page_view as primary → make secondary (do first)', has(/Make "Shop \(web\) page_view" a secondary/, 1));
    check('plan: double-counted lead category → keep one primary', has(/Keep one primary action for "Submit lead form"/, 1));
    check('plan: lead action counting Every → One', has(/Set "Lead form submit" to count "One"/));
    check('plan: 6 costly non-converting terms to review as negatives', has(/^Review 6 costly non-converting search terms as negative candidates$/, 1));
    check('plan: raise budget of limited low-CPA campaign (not "do first" while browsing events count as conversions)', has(/Raise "DEMO Search - Brand" daily budget/, 2));
    check('plan: budget step warns that tracking must be fixed first', steps.some((s) => /Raise "DEMO Search - Brand"/.test(s.action) && /Fix the tracking steps first/.test(s.why)));
    const clean = M.planSteps(Object.assign({}, data, { tracking: { main: parse('tracking', 'main', F.tracking) } }), { budget: { days: '31' } }).steps;
    check('plan: with clean tracking the budget raise is "do first"', clean.some((s) => /Raise "DEMO Search - Brand"/.test(s.action) && s.pri === 1));
    const many = M.planSteps({ tracking: { main: parse('tracking', 'main', 'Conversion action,Action optimization,Category,Conversions\nA,Primary action,Purchase,0\nB,Primary action,Purchase,0\nC,Primary action,Purchase,0\nCall,Primary action,Contact,0\nForm,Primary action,Contact,5\n') } }, {}).steps;
    check('plan: several dead actions become one step', many.filter((s) => /Fix or demote/.test(s.action)).length === 1 && many.some((s) => /Fix or demote 4 primary actions/.test(s.action)));
    check('plan: tighten expensive full-budget campaign', has(/Tighten "DEMO PMax - Leads"/));
    check('plan: disapproved ad fixed first', has(/Fix 1 disapproved ad/, 1));
    check('plan: CPA rise investigated first', has(/Investigate the CPA rise/, 1));
    check('plan: nothing reported missing when all data loaded', missing.length === 0);
    check('plan: sorted with "do first" steps on top', steps.every((s, i) => !i || steps[i - 1].pri <= s.pri));
  });

  safely('previous period', () => {
    eq('Oct 1–31 compares with the 31 days before', M.previousPeriod('2026-10-01', '2026-10-31'), ['2026-08-31', '2026-09-30']);
    eq('1–15 Nov compares with 17–31 Oct', M.previousPeriod('2026-11-01', '2026-11-15'), ['2026-10-17', '2026-10-31']);
    eq('single day compares with the day before', M.previousPeriod('2026-03-01', '2026-03-01'), ['2026-02-28', '2026-02-28']);
    eq('crosses a year boundary', M.previousPeriod('2026-01-01', '2026-01-31'), ['2025-12-01', '2025-12-31']);
  });

  const LIVE ='Campaign report (Google Ads API) for customer 1\n2026-10-01 - 2026-10-31\n' +
    'Campaign,Campaign status,Budget,Budget type,Budget name,Cost,Clicks,Impr.,Conversions,Conv. value,Search lost IS (budget),Currency code\n' +
    'Paused one,Paused,10.0,Daily,,0.0,0,0,0.0,0.0,,USD\nLive one,Enabled,30.0,Daily,,911.4,700,30000,95,95,21.5%,USD\n';
  safely('paused campaigns', () => {
    const f = M.runWith('budget', { main: LIVE }, { days: '31' }).map((x) => x.title);
    check('paused campaign is not flagged for unused budget', !f.some((t) => /Paused one/.test(t)));
  });
  safely('value of 1 per conversion', () => {
    const el = document.createElement('div');
    const f = M.runWith('reporting', { current: LIVE }, {}, el).map((x) => x.title);
    check('ROAS flagged as not meaningful when value equals conversions', f.some((t) => /ROAS is not meaningful/.test(t)));
    check('ROAS card shows a dash', /ROAS—/.test(el.querySelector('.kpis').textContent));
  });

  safely('untrusted text', () => {
    const el = document.createElement('div');
    M.runWith('search-terms', { main: 'Search term,Cost,Conversions\n<img src=x onerror=alert(1)>,100,0\nconstructor toString,50,0\nconstructor proto,60,0\n' }, {}, el);
    check('file text is never turned into HTML', !el.querySelector('img') && el.textContent.indexOf('<img src=x') > -1);
    check('"constructor" n-gram counted safely', el.textContent.indexOf('constructor') > -1);
  });

  // Each module run on its test files, with the options a user would set.
  const SAMPLE = {
    'search-terms': [{ main: F.searchTerms }, { brand: 'demodent' }],
    reporting: [{ current: F.campaigns, previous: F.campaignsPrev }, { from: '2026-10-01', to: '2026-10-31', pfrom: '2026-08-31', pto: '2026-09-30' }],
    budget: [{ main: F.campaigns }, { days: '31' }],
    tracking: [{ main: F.tracking }, {}],
    qa: [{ keywords: F.keywords, ads: F.ads }, {}]
  };
  const titles = (id, o) => M.runWith(id, SAMPLE[id][0], Object.assign({}, SAMPLE[id][1], o)).map((f) => f.sev + ': ' + f.title);
  const has = (id, re, o) => safely(id, () => { const t = titles(id, o); check(id + ' finds ' + re, t.some((x) => re.test(x))); });
  has('search-terms', /^high: 6 non-converting search term rows/);
  has('search-terms', /^medium: "free" spent/);
  has('search-terms', /^medium: "jobs" spent/);
  has('search-terms', /^info: Brand terms take/);
  has('reporting', /^high: CPA up \+29\.7%/);
  has('reporting', /^high: CPA is more than 20% above target/, { targetCpa: '500' });
  has('budget', /^high: "DEMO PMax - Leads" spends its full budget/);
  has('budget', /^medium: "DEMO Search - Brand" is limited by budget/);
  has('budget', /^medium: "DEMO Search - Cosmetic" used 51% of its daily budget/);
  has('budget', /^info: Days not entered/, { days: '' });
  has('tracking', /^critical: "Submit lead form" is counted by both GA4/);
  has('tracking', /^critical: Primary action "Calls from ads" is "No recent conversions"/);
  has('tracking', /^high: 2 conversion actions are named/);
  has('tracking', /^high: Lead action "Lead form submit" counts every conversion/);
  has('qa', /^critical: Disapproved ads: 1$/);
  has('qa', /^high: Keywords duplicated across ad groups: 1$/);
  has('qa', /^high: Headlines over 30 characters: 1$/);
  has('qa', /^high: Ads without a final URL: 1$/);
  has('qa', /^high: Final URLs without HTTPS: 1$/);
  has('qa', /^medium: Keywords using the retired broad match modifier/);
  safely('budget skips totals', () => {
    const el = document.createElement('div');
    M.runWith('budget', { main: F.campaigns }, { days: '31' }, el);
    check('budget table has 5 campaigns, no total row', el.querySelectorAll('tbody tr').length === 5 && el.textContent.indexOf('Total:') < 0);
  });
  safely('report draft', () => {
    const el = document.createElement('div');
    M.runWith('reporting', { current: F.campaigns }, {}, el);
    const md = el.querySelector('pre').textContent;
    check('draft has every template section', ['## 1.', '## 2.', '## 3.', '## 4.', '## 5.', '## 6.', '## 7.', '## Appendix'].every((s) => md.indexOf(s) > -1));
    check('draft is marked DRAFT — not sent', md.indexOf('DRAFT — not sent') > -1);
    check('missing period is flagged, not guessed', md.indexOf('Reporting period not entered') > -1);
  });
  safely('change verdicts', () => {
    const v = (bc, bv, ac, av) => M.changeVerdict({ cost: bc, conv: bv }, { cost: ac, conv: av }).label;
    eq('conversions up 50%, CPA down', v(100, 10, 100, 15), 'Positive Movement');
    eq('CPA up 50%, conversions flat', v(100, 10, 150, 10), 'Negative Movement');
    eq('conversions to zero', v(100, 12, 100, 0), 'Negative Movement');
    eq('small move', v(100, 10, 105, 10.5), 'No Clear Movement');
    eq('under 10 conversions in total', v(100, 4, 100, 5), 'Insufficient Data');
  });
  safely('change history module', () => {
    const el = document.createElement('div');
    const changes = { rows: [{ changeTime: '2026-11-05 10:00:00', resourceType: 'Campaign Budget', operation: 'Update', campaignId: '55', campaign: 'Sofas', changedFields: 'amountMicros' }], map: {} };
    const days = [];
    for (let i = 1; i <= 14; i++) { const d = '2026-11-' + String(i).padStart(2, '0'); days.push({ day: d, campaignId: '55', cost: '10', conv: i < 5 ? '2' : i > 5 ? '1' : '0', phoneCalls: '0' }); }
    M.MODULES.changes.run({ changes, daily: { rows: days, map: {} } }, { dTo: '2026-11-14' }, el);
    check('budget change with conversions halving reads "Negative Movement"', el.textContent.indexOf('Negative Movement') > -1);
  });
  safely('tracking sanity flags', () => {
    const S = window.MMI_SANITY;
    eq('healthy client has no flag', S({ current: { cost: 100, clicks: 200, conversions: 20 }, previous: { cost: 100, conversions: 18 }, by_action: [] }).length, 0);
    check('conversions above clicks flagged', S({ current: { cost: 100, clicks: 50, conversions: 19000 }, by_action: [] })[0].indexOf('exceed clicks') > -1);
    check('no conversions from 80 clicks flagged', S({ current: { cost: 100, clicks: 80, conversions: 0 }, previous: { cost: 90, conversions: 0 }, by_action: [] })[0].indexOf('tracking may be missing') > -1);
    check('tripled conversions on flat spend flagged', S({ current: { cost: 100, clicks: 500, conversions: 60 }, previous: { cost: 100, conversions: 15 }, by_action: [] })[0].indexOf('tripled') > -1);
  });

  safely('V2 structured findings', () => {
    const A = window.MMI_ASSESS;
    const cpa = A({ currency: 'USD', current: { cost: 1400, conversions: 100, impressions: 1 }, previous: { cost: 1000, conversions: 100 } });
    eq('health unchanged by V2', cpa.health, 'Critical');
    const f = cpa.findings[0];
    eq('CPA rise becomes rule cpa_up', [f.rule, f.sev, f.metric, f.current, f.comparison, f.confidence, f.module], ['cpa_up', 'critical', 'CPA', 14, 10, 'high', 'changes']);
    const weak = A({ current: { cost: 140, conversions: 10, impressions: 1 }, previous: { cost: 100, conversions: 10 } }).findings[0];
    eq('weak data: medium severity, medium confidence', [weak.sev, weak.confidence], ['medium', 'medium']);
    eq('stable client has no findings', A({ current: { cost: 100, conversions: 50, impressions: 1 }, previous: { cost: 100, conversions: 50 } }).findings, []);
    const S = window.MMI_SANITY_FINDINGS({ current: { cost: 100, clicks: 50, conversions: 19000 }, by_action: [] })[0];
    eq('tracking flag becomes a finding', [S.rule, S.sev, S.module, S.kind], ['conv_exceeds_clicks', 'high', 'tracking', 'calculated']);
  });
  safely('V2 stable rule keys', () => {
    const R = window.MMI_WS.ruleOf;
    check('numbers do not change the rule', R({ title: 'CPA up 40%' }) === R({ title: 'CPA up 55%' }));
    check('money does not change the rule', R({ title: '"Brand" spends $1,234.50 at CPA $12' }) === R({ title: '"Brand" spends $980 at CPA $9.99' }));
    check('different entities stay different', R({ title: '"Brand" is limited by budget' }) !== R({ title: '"Generic" is limited by budget' }));
    eq('explicit rule wins', R({ rule: 'cpa_up', title: 'anything' }), 'cpa_up');
  });

  safely('V2 campaign comparison', () => {
    const P = window.MMI_COMPARE;
    eq('last 7 days vs previous 7 (complete days only)', P.periods('last_7', '2026-11-18'), { cur: ['2026-11-11', '2026-11-17'], prev: ['2026-11-04', '2026-11-10'] });
    eq('yesterday vs the day before', P.periods('yesterday', '2026-11-18'), { cur: ['2026-11-17', '2026-11-17'], prev: ['2026-11-16', '2026-11-16'] });
    eq('month to date vs same elapsed days', P.periods('mtd', '2026-11-18'), { cur: ['2026-11-01', '2026-11-17'], prev: ['2026-10-01', '2026-10-17'] });
    eq('MTD on 31 March clamps to February', P.periods('mtd', '2027-03-31'), { cur: ['2027-03-01', '2027-03-30'], prev: ['2027-02-01', '2027-02-28'] });
    eq('MTD on the 1st has no complete day', P.periods('mtd', '2026-12-01'), null);
    eq('last month vs month before (January)', P.periods('last_month', '2027-01-05'), { cur: ['2026-12-01', '2026-12-31'], prev: ['2026-11-01', '2026-11-30'] });
    eq('custom range vs previous equal length', P.periods('custom', '2026-11-18', ['2026-11-10', '2026-11-12']), { cur: ['2026-11-10', '2026-11-12'], prev: ['2026-11-07', '2026-11-09'] });
    const csv = (rows) => 'Campaign comparison (Google Ads API) for customer 1\r\n2026-11-01 - 2026-11-07\r\n' +
      '"Campaign ID","Campaign","Campaign type","Campaign status","Budget","Budget type","Shared budget","Cost","Impr.","Clicks","Conversions","Conv. value","Search impr. share","Search lost IS (budget)","Search lost IS (rank)","Currency code","Time zone"\r\n' + rows.join('\r\n');
    const cur = P.parseReport(csv(['1,"Brand",Search,Enabled,50,Daily,No,1000,10000,500,50,5000,"< 10%","12.00%","",USD,America/Denver',
      '2,"Generic",Search,Enabled,20,Daily,No,600,4000,200,10,900,"40.00%","",,USD,America/Denver',
      '3,"PMax",Performance Max,Enabled,30,Daily,No,900,20000,300,30,3000,,,,USD,America/Denver']));
    const prev = P.parseReport(csv(['1,"Brand",Search,Enabled,50,Daily,No,800,9000,450,40,4000,"20.00%","",,USD,UTC']));
    const ok = P.valueValid(cur), items = P.merge(cur, prev, ok), brand = items[0];
    eq('KPIs: CTR, CPC, CVR, CPA, ROAS', [brand.cur.ctr, brand.cur.cpc, brand.cur.cvr, brand.cur.cpa, brand.cur.roas], [0.05, 2, 0.1, 20, 5]);
    eq('"< 10%" is a range, not 10', [brand.cur.sis, brand.cur.sisN], ['< 10%', null]);
    eq('no previous row is null, not zero', items[1].prev, null);
    eq('previous period matched by campaign ID', [brand.prev.cost, brand.prev.conv], [800, 40]);
    eq('CPA up is bad, CPA down is good, spend is neutral', [P.change('cpa', 20, 16).tone, P.change('cpa', 16, 20).tone, P.change('cost', 1000, 800).tone, P.change('conv', 50, 40).tone], ['bad', 'good', 'flat', 'good']);
    eq('value = conversions means ROAS is not valid', P.valueValid(P.parseReport(csv(['1,"A",Search,Enabled,1,Daily,No,10,1,1,11,11,,,,USD,UTC']))), false);
    const F = (k, v) => String(v), ins = P.insights(items, { format: F, period: 'p', okValue: ok, days: 7 }).map((x) => x.title);
    check('lowest CPA only within one type', ins.some((t) => t === 'Lowest CPA among Search campaigns: Brand') && !ins.some((t) => /Lowest CPA.*PMax/.test(t)));
    check('budget-limited campaign flagged (lost IS 12%)', ins.indexOf('Limited by budget: Brand') > -1);
    const heat = P.heat(items, 'cpa');
    eq('heatmap ranks within type only; a lone type is not ranked', [heat['1'], heat['2'], heat['3']], [1, -1, null]);
  });

  safely('V2 optimisation checklists', () => {
    const C = M.planChecklist;
    check('search-term step gets search-term items only', C({ area: 'Search terms' }).some((t) => /negatives/i.test(t)) && !C({ area: 'Search terms' }).some((t) => /budget|call asset/i.test(t)));
    check('tracking step gets tracking items only', C({ area: 'Tracking' }).some((t) => /Goals/.test(t)) && !C({ area: 'Tracking' }).some((t) => /negative/i.test(t)));
    check('every area records the date of the change', ['Tracking', 'Search terms', 'Budget', 'Calls', 'Keywords', 'Ads', 'Conversion value'].every((a) => C({ area: a }).some((t) => /date|record/i.test(t))));
    check('item text has no numbers (stable across periods)', Object.values(['Tracking', 'Search terms', 'Budget', 'Calls', 'Keywords', 'Ads', 'Performance', 'Conversion value']).every((a) => C({ area: a }).every((t) => !/\d/.test(t))));
    const steps = M.planSteps({ tracking: { main: window.MMI.parseText(F.tracking, M.MODULES.tracking.inputs[0].fields) } }, {}).steps;
    check('real plan steps map to a checklist', steps.length > 0 && steps.every((s) => C(s).length >= 3));
    eq('plan statuses keep the stored values', window.MMI_WS.PLAN_STATUSES.map((p) => p[0]), ['new', 'accepted', 'in_progress', 'awaiting_validation', 'on_hold', 'resolved', 'dismissed']);
  });
  safely('V2 intent-based negatives', () => {
    const N = window.MMI_NEG, I = (t, p) => N.classify(t, p).intent;
    eq('intents from built-in rules', ['appliance store jobs', 'how to fix fridge yourself', 'free fridge pdf', 'free delivery fridge', 'buy fridge near me', 'fridge installation company', 'best fridge 2026', 'what is a fridge', 'xyz'].map((t) => I(t)),
      ['job', 'diy', 'freebie', 'unclear', 'purchase', 'service', 'research', 'educational', 'unclear']); // "free delivery" is not a freebie search
    const retailer = { services: ['fridge', 'washer'], excluded_services: ['repair'], brand_terms: ['acme'], competitor_terms: ['best buy'], never_exclude: ['outlet'] };
    eq('business context decides: repair is irrelevant for a retailer', I('fridge repair near me', retailer), 'irrelevant');
    eq('…but a service for a repair business', I('fridge repair near me', { services: ['fridge repair'] }), 'purchase');
    eq('brand and competitor from the profile', [I('acme store', retailer), I('best buy fridge', retailer), I("Best Buy's refrigerators", retailer)], ['navigational', 'competitor', 'competitor']);
    const row = (term, cost, conv, extra) => Object.assign({ term, cost: String(cost), clicks: '20', conv: String(conv), campaign: 'C', adGroup: 'G' }, extra);
    const c = N.candidates([row('fridge jobs', 50, 0), row('buy fridge near me', 400, 0), row('buy fridge cheap', 5, 0), row('fridge repair', 30, 0),
      row('outlet fridge repair', 30, 0), row('free fridge', 300, 2), row('fridge manual pdf', 2, 0, { clicks: '1' }), row('washer jobs', 10, 0, { termStatus: 'Excluded' }), row('best buy fridge', 40, 0)],
    retailer, { threshold: 100, keywords: [], num: M.num });
    const cls = {}; c.forEach((x) => { cls[x.term] = x.cls; });
    eq('candidate classes', [cls['fridge jobs'], cls['buy fridge near me'], cls['buy fridge cheap'], cls['fridge repair'], cls['outlet fridge repair'], cls['free fridge'], cls['fridge manual pdf'], cls['washer jobs'], cls['best buy fridge']],
      ['Strong Negative', 'Performance Review', 'Keep', 'Strong Negative', 'Keep', 'Keep', 'Insufficient Data', 'Already Excluded', 'Strong Negative']);
    check('zero conversions alone never makes a Strong Negative', c.filter((x) => x.cls === 'Strong Negative').every((x) => x.intent !== 'purchase' && x.intent !== 'service'));
    const jobs = c.filter((x) => x.term === 'fridge jobs')[0];
    eq('safe trigger word suggested as phrase at campaign level', [jobs.negative, jobs.match, jobs.level], ['jobs', 'Phrase', 'Campaign']);
    const clash = N.candidates([row('free fridge pdf', 50, 0), row('free fridge delivery quote', 10, 3)], {}, { threshold: 10, keywords: ['free fridge'], num: M.num })[0];
    eq('trigger used by an active keyword falls back to exact match', [clash.match, !!clash.conflict], ['Exact', true]);
    eq('competitor searches are kept when the client bids on competitors', N.candidates([row('best buy fridge', 40, 0)], Object.assign({}, retailer, { target_competitors: true }), { threshold: 100, num: M.num })[0].cls, 'Keep');
  });
  safely('V2 change advice', () => {
    const A = (label, extra) => M.changeAdvice(Object.assign({ what: 'Campaign Budget · Update', fields: { amountMicros: 1 }, v: { label }, days: 7, overlap: 0, lag: false, b: { conv: 40 }, a: { conv: 30 } }, extra), '2026-11-18');
    eq('negative movement on a budget change, plenty of data', [A('Negative Movement').action, A('Negative Movement').priority], ['Review budget, or consider manually reverting', 'High']);
    eq('keyword change points at search terms', A('Negative Movement', { what: 'Ad Group Criterion · Create', fields: {}, b: { conv: 5 }, a: { conv: 6 } }).action, 'Investigate search terms and keywords');
    eq('too early: keep monitoring, look again in 7 days', [A('Too Early to Evaluate').action, A('Too Early to Evaluate').review], ['Continue monitoring', '2026-11-25']);
    eq('overlap: investigate, never revert', A('Requires Investigation', { overlap: 2 }).action, 'Investigate the overlapping changes');
    eq('positive: no action', A('Positive Movement').action, 'No action required');
  });
  safely('V2 campaign settings checks', () => {
    const r = (o) => Object.assign({ Campaign: 'C', 'Campaign status': 'Enabled', 'Campaign type': 'Search', 'Bidding strategy': 'Manual Cpc', 'Display network': 'No',
      'Search partners': 'No', 'Auto-tagging': 'Yes', 'Tracking template': '', 'Account tracking template': '', 'Target CPA': '', _conv: 50, _cost: 1000 }, o);
    const types = (rows) => M.qaSettings(rows).map((x) => x[1]);
    check('Search on Display flagged', types([r({ 'Display network': 'Yes' })]).indexOf('Search campaigns also showing on the Display Network') > -1);
    check('auto-tagging off is high', M.qaSettings([r({ 'Auto-tagging': 'No' })])[0][0] === 'high');
    check('Smart Bidding with 8 conversions flagged', types([r({ 'Bidding strategy': 'Maximize Conversions', _conv: 8 })]).some((t) => /under 15/.test(t)));
    check('CPA 40 vs target 25 flagged', types([r({ 'Target CPA': '25', _conv: 25, _cost: 1000 })]).some((t) => /target CPA/.test(t)));
    check('paused campaigns ignored', M.qaSettings([r({ 'Campaign status': 'Paused', 'Display network': 'Yes' })]).length === 0);
    check('clean campaign has no issues except the Manual CPC note', types([r({})]).join() === 'Manual CPC on a campaign with 30+ conversions');
  });
  safely('V2 budget forecast', () => {
    const B = window.MMI_BUDGET.forecast, days = [];
    for (let i = 1; i <= 17; i++) days.push({ day: '2026-11-' + String(i).padStart(2, '0'), cost: 100, conv: 2 });
    const f = B(days, '2026-11-18', 3000);
    eq('MTD, run rate, month-end forecast', [f.mtd, f.rate, f.elapsed, f.remaining, f.projected], [1700, 100, 17, 13, 3000]);
    eq('required daily and pace', [f.required, Math.round(f.pace * 100)], [100, 100]);
    eq('scenarios with conversion estimate at current CPA', f.scenarios.map((s) => Math.round(s.monthEnd)), [3000, 3260, 2740, 3000]);
    eq('steady spend = high confidence', f.confidence.slice(0, 4), 'High');
    eq('missing day counts as no spend, not skipped', B(days.slice(1), '2026-11-18', null).mtd, 1600);
    eq('the 1st has no complete day', B([], '2026-12-01', 1000), null);
    eq('few conversions: no conversion estimate', B([{ day: '2026-11-01', cost: 50, conv: 1 }], '2026-11-03', null).scenarios[0].conv, null);
  });
  safely('V2 conversion health score', () => {
    const csv = (rows) => M.parseText('Conversion action,Action optimization,Conversion source,Count,Category,Status,Conversions\n' + rows.join('\n'), M.MODULES.tracking.inputs[0].fields);
    const clean = csv(['Lead form,Primary action,Website,One,Submit lead form,Enabled,40', 'Calls from ads,Primary action,Call from ads,One,Phone call lead,Enabled,12',
      'Page view,Secondary action,Website,Every,Page view,Enabled,900']);
    const S = (p, rep) => M.trackingScore(p.rows, p.map, rep);
    const good = S(clean, null);
    eq('clean setup scores 100 on what can be checked', [good.score, good.counted], [100, 7]);
    check('passing primary actions with conversions read "Verified: recording conversions"', good.checks.some((c) => c.verification === 'Verified: recording conversions'));
    check('GTM/GA4/forms/calls are listed as not verified and left out', good.checks.filter((c) => c.verification === 'Not verified').length === 4 && good.checks.filter((c) => c.verification === 'Not verified').every((c) => !c.weight));
    check('missing campaign data is "Data unavailable", not a pass', good.checks.filter((c) => c.verification === 'Data unavailable').length === 2);
    const bad = S(csv(['Page view,Primary action,Website,Every,Page view,Enabled,900', 'Lead form,Primary action,Website,Every,Submit lead form,Enabled,0']),
      [{ conv: '900', clicks: '300', value: '900' }]);
    eq('broken setup: 40 = weights passed (15 + 10 + 15) of 100, six failed checks', [bad.score, bad.checks.filter((c) => c.status === 'issue').length], [40, 6]);
  });
  safely('V2 report sections', () => {
    const el = document.createElement('div');
    M.runWith('reporting', { current: F.campaigns, previous: F.campaignsPrev }, {}, el);
    const md = el.querySelector('pre').textContent;
    check('draft keeps every template section', ['## 1.', '## 2.', '## 3.', '## 4.', '## 5.', '## 6.', '## 7.', '## Appendix'].every((x) => md.indexOf(x) > -1));
    check('positive developments and areas requiring attention are present', md.indexOf('### Positive developments') > -1 && md.indexOf('### Areas requiring attention') > -1);
    const pos = md.split('### Positive developments')[1].split('###')[0], att = md.split('### Areas requiring attention')[1].split('###')[0];
    check('each observation states before → after and a % change', (pos + att).split('\n').filter((l) => l.indexOf('- ') === 0).every((l) => /→/.test(l) && /%/.test(l) || /No (metric|comparison)/.test(l)));
    check('breakdowns without live data say "not available", never zero', /Device breakdown: not available/.test(md));
    check('CSV export button present', [...el.querySelectorAll('button')].some((b) => b.textContent === 'Export CSV'));
  });
  safely('V2 sortable headers', () => {
    const K = window.MMI_COLLAPSE, box = document.createElement('div'), t = document.createElement('table');
    t.innerHTML = '<thead><tr><th>Campaign</th><th>Spend</th></tr></thead><tbody></tbody>';
    [['Beta', '$1,200.00'], ['alpha', '—'], ['Gamma', '$95.50'], ['Delta', '$12,000'], ['Eps', '$3'], ['Zeta', '$40']].forEach(([a, b]) => {
      const tr = t.tBodies[0].insertRow(); tr.insertCell().textContent = a; tr.insertCell().textContent = b; });
    box.appendChild(t);
    const order = () => Array.from(t.tBodies[0].rows).map((r) => r.cells[0].textContent);
    K.collapse(t.tBodies[0], 'selftest|sort-collapse');
    K.sortable(t, 'selftest|sort');
    const spend = t.tHead.rows[0].cells[1].querySelector('button');
    spend.click();
    eq('first click sorts descending by value, blanks last', [order(), spend.textContent, t.tHead.rows[0].cells[1].getAttribute('aria-sort')], [['Delta', 'Beta', 'Gamma', 'Zeta', 'Eps', 'alpha'], 'Spend ↓', 'descending']);
    eq('collapse keeps the top 4 of the new order', Array.from(t.tBodies[0].rows).filter((r) => !r.hidden).map((r) => r.cells[0].textContent), ['Delta', 'Beta', 'Gamma', 'Zeta']);
    spend.click();
    eq('second click ascending, blanks still last', [order(), spend.textContent], [['Eps', 'Zeta', 'Gamma', 'Beta', 'Delta', 'alpha'], 'Spend ↑']);
    t.tHead.rows[0].cells[0].querySelector('button').click();
    eq('text sorts alphabetically, case-insensitive', order(), ['Zeta', 'Gamma', 'Eps', 'Delta', 'Beta', 'alpha']);
  });
  safely('V2 morning sanity rules', () => {
    eq('morning rule: calls explain conversions above clicks', window.MMI_SANITY_FINDINGS({ current: { cost: 100, clicks: 50, conversions: 60 },
      by_action: [{ action: 'Calls from ads', category: 'Phone Call Lead', conversions: 20 }] }).filter((f) => f.rule === 'conv_exceeds_clicks').length, 0);
  });
  safely('website matching', () => {
    const S = window.MMI_SITES, props = [{ name: 'Store A', account: 'x' }, { name: 'one', account: 'Shared' }, { name: 'two', account: 'Shared' }];
    eq('property by name', S.property('Store A', props).name, 'Store A');
    eq('a GA4 account with two properties is never guessed', S.property('Shared', props), null);
    eq('site by domain', S.site('Example Shop', [{ site: 'sc-domain:example-shop.com' }]).site, 'sc-domain:example-shop.com');
    eq('another store is not matched', S.site('Store B', [{ site: 'https://www.example-store.com/' }]), null);
    eq('search dates move back to complete days, same length', S.searchRange('2026-12-01', '2026-12-07', Date.parse('2026-12-08T06:00:00Z')),
      { start: '2026-11-29', end: '2026-12-05' });
  });

  safely('V2 collapsible lists', () => {
    const K = window.MMI_COLLAPSE, make = (n) => {
      const box = document.createElement('div'), list = document.createElement('div');
      for (let i = 0; i < n; i++) { const d = document.createElement('div'); d.textContent = 'row ' + i; list.appendChild(d); }
      box.appendChild(list); return { box, list };
    };
    const visible = (list) => Array.from(list.children).filter((e) => !e.hidden).length;
    const four = make(4);
    eq('4 rows: all shown, no control', [K.collapse(four.list, 'selftest|four'), visible(four.list)], [null, 4]);
    const many = make(24), ctl = K.collapse(many.list, 'selftest|many'), btn = ctl.querySelector('button');
    eq('24 rows: 4 shown with a count and a labelled control', [visible(many.list), ctl.querySelector('span').textContent, btn.textContent, btn.getAttribute('aria-expanded'), btn.getAttribute('aria-controls') === many.list.id],
      [4, 'Showing 4 of 24', 'Show all (24)', 'false', true]);
    btn.click();
    eq('Show all expands', [visible(many.list), btn.textContent, btn.getAttribute('aria-expanded')], [24, 'Show less', 'true']);
    const again = K.collapse(many.list, 'selftest|many');
    eq('re-render keeps it open, one control only', [visible(many.list), many.box.querySelectorAll('.collapsectl').length], [24, 1]);
    again.querySelector('button').click();
    eq('Show less collapses', visible(many.list), 4);
    const crit = make(10);
    K.collapse(crit.list, 'selftest|crit', { keep: 7 });
    eq('critical items are never hidden (7 critical of 10)', visible(crit.list), 7);
  });

  const out = document.getElementById('out');
  results.forEach((r) => {
    const li = document.createElement('li');
    li.className = r[1] ? 'pass' : 'fail';
    li.textContent = (r[1] ? 'PASS  ' : 'FAIL  ') + r[0];
    out.appendChild(li);
  });
  const fails = results.filter((r) => !r[1]).length;
  document.getElementById('summary').textContent = fails ? fails + ' of ' + results.length + ' checks failed' : 'All ' + results.length + ' checks passed';
  document.title = (fails ? 'FAIL' : 'PASS') + ' · Marketing OS self-test';
})();

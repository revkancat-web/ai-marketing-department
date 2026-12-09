// Daily Ad Watchdog: rules. Pure functions, no network. The same file runs in Node (run.js)
// and is pasted into the n8n Code node by build-workflow.js, so both use identical logic.
// The rules decide RED / AMBER / OK. Nothing here changes any ad account.

/* ----------------------------------------------------------------- CSV from the app */
function parseCsvLine(line) {
  var out = [], cur = '', q = false;
  for (var i = 0; i < line.length; i++) {
    var ch = line[i];
    if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

/** The app's report.csv has 2 title lines, then a header row. firstCol = name of the header's first column. */
function parseReport(text, firstCol) {
  var lines = String(text || '').split(/\r?\n/).filter(function (l) { return l.trim() !== ''; });
  var h = -1;
  for (var i = 0; i < lines.length; i++) if (parseCsvLine(lines[i])[0] === firstCol) { h = i; break; }
  if (h < 0) return [];
  var head = parseCsvLine(lines[h]);
  return lines.slice(h + 1).map(function (l) {
    var c = parseCsvLine(l), o = {};
    head.forEach(function (k, j) { o[k] = c[j]; });
    return o;
  });
}

/* ----------------------------------------------------------------- dates */
function addDays(iso, n) {
  var d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** asOf = the account's last complete day (in its own time zone).
 *  recent / base       : spend, clicks, impressions, CTR, budgets (3 days vs the 7 before).
 *  sameDaysLastWeek    : the same 3 weekdays one week earlier (for "spend stopped", so ad schedules don't alarm).
 *  convRecent / convBase: conversions. They end conversion_lag_days earlier, because Google reports store
 *  visits, local actions and imports late (measured live: one account on one day = 1-2 conv vs ~25 normal), and
 *  the baseline is longer (conversion_baseline_days) so one unusual week doesn't become "normal". */
function windows(asOf, cfg) {
  var r = cfg.recent_days || 3, b = cfg.baseline_days || 7, lag = cfg.conversion_lag_days || 0, cb = cfg.conversion_baseline_days || b;
  var cEnd = addDays(asOf, -lag);
  return {
    recent: { start: addDays(asOf, -(r - 1)), end: asOf, days: r },
    base: { start: addDays(asOf, -(r + b - 1)), end: addDays(asOf, -r), days: b },
    sameDaysLastWeek: { start: addDays(asOf, -(r - 1) - 7), end: addDays(asOf, -7), days: r },
    convRecent: { start: addDays(cEnd, -(r - 1)), end: cEnd, days: r },
    convBase: { start: addDays(cEnd, -(r + cb - 1)), end: addDays(cEnd, -r), days: cb },
    fetch: { start: addDays(cEnd, -(r + cb - 1)) < addDays(asOf, -(r + b - 1)) ? addDays(cEnd, -(r + cb - 1)) : addDays(asOf, -(r + b - 1)), end: asOf }
  };
}
/** Last complete day in an IANA time zone, e.g. 'America/Denver'. */
function lastCompleteDay(timeZone, now) {
  var parts = new Intl.DateTimeFormat('en-CA', { timeZone: timeZone || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now || new Date());
  return addDays(parts, -1);
}

/* ----------------------------------------------------------------- maths */
function num(x) { var v = Number(x); return isFinite(v) ? v : 0; }
var SYMBOL = { USD: '$', INR: '₹', EUR: '€', GBP: '£', AUD: 'A$', CAD: 'C$' };
function money(v, cur) {
  var s = (Math.round(v * 100) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (SYMBOL[cur] || (cur ? cur + ' ' : '')) + s;
}
var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function shortDate(iso) { return Number(iso.slice(8, 10)) + ' ' + MON[Number(iso.slice(5, 7)) - 1]; }
function span(x) { return shortDate(x.start) + '–' + shortDate(x.end); }
function pct(a, b) { return b ? Math.round((a / b - 1) * 100) : null; }
function r1(v) { return Math.round(v * 10) / 10; }
/** P(X <= k) for a Poisson count with mean lambda. */
function poissonCdf(k, lambda) {
  k = Math.floor(k);
  if (k < 0) return 0;
  var term = Math.exp(-lambda), sum = term;
  for (var i = 1; i <= k; i++) { term *= lambda / i; sum += term; }
  return Math.min(1, sum);
}
/** P(X >= k) for a Poisson count with mean lambda. */
function poissonSf(k, lambda) { return 1 - poissonCdf(Math.ceil(k) - 1, lambda); }
function sumRows(rows) {
  var t = { cost: 0, impr: 0, clicks: 0, conv: 0 };
  rows.forEach(function (r) { t.cost += r.cost; t.impr += r.impr; t.clicks += r.clicks; t.conv += r.conv; });
  t.cpa = t.conv > 0 ? t.cost / t.conv : null;
  t.ctr = t.impr > 0 ? t.clicks / t.impr : null;
  return t;
}
/** CPA up only counts if the conversion count is too low to be chance at the normal CPA. */
function cpaCheck(recent, base, C) {
  var expected = recent.cost / base.cpa, p = poissonCdf(recent.conv, expected), up = pct(recent.cost / Math.max(recent.conv, 0.0001), base.cpa);
  var level = null;
  if (recent.conv > 0 && up >= C.red_pct && p < C.red_p) level = 'RED';
  else if (recent.conv > 0 && up >= C.amber_pct && p < C.amber_p) level = 'AMBER';
  return { level: level, up: up, expected: expected, p: p };
}

/**
 * Evaluate one account. input = {
 *   name, customerId, currency, asOf,
 *   dailyCsv      (kind=campaign_daily for windows().fetch),
 *   campaignsCsv  (kind=campaigns, for budgets; optional),
 *   convRecentCsv, convBaseCsv (kind=conversion_actions for convRecent / convBase; optional)
 * }
 * Returns { account, customerId, currency, asOf, windows, status, flags:[{level, rule, scope, why}], kpis }.
 */
function evaluateAccount(input, cfg) {
  var R = cfg.rules, w = windows(input.asOf, cfg), cur = input.currency || '';
  var scale = (cfg.currency_scale || {})[cur] || 1;           // money thresholds are in USD; INR etc. scale up
  function M(x) { return (x || 0) * scale; }
  var acctCfg = (cfg.accounts || {})[input.name] || {};
  var off = acctCfg.disable_rules || [];
  var flags = [];
  function flag(level, rule, scope, why) { if (off.indexOf(rule) < 0) flags.push({ level: level, rule: rule, scope: scope, why: why }); }

  var daily = parseReport(input.dailyCsv, 'Day').map(function (r) {
    return { day: r['Day'], id: r['Campaign ID'], name: r['Campaign'], cost: num(r['Cost']), impr: num(r['Impr.']), clicks: num(r['Clicks']), conv: num(r['Conversions']), calls: num(r['Phone calls']) };
  });
  function callsIn(x) { return daily.filter(function (r) { return r.day >= x.start && r.day <= x.end; }).reduce(function (s, r) { return s + r.calls; }, 0); }
  function inW(x) { return function (r) { return r.day >= x.start && r.day <= x.end; }; }

  // acct = spend side, cacct = conversion side (lag-shifted, longer baseline).
  var acct = { recent: sumRows(daily.filter(inW(w.recent))), base: sumRows(daily.filter(inW(w.base))), lastWeek: sumRows(daily.filter(inW(w.sameDaysLastWeek))) };
  var cacct = { recent: sumRows(daily.filter(inW(w.convRecent))), base: sumRows(daily.filter(inW(w.convBase))) };
  var kpis = {
    recent_spend: acct.recent.cost, base_spend_per_day: acct.base.cost / w.base.days,
    recent_conv: cacct.recent.conv, recent_cpa: cacct.recent.cpa, base_cpa: cacct.base.cpa,
    recent_ctr: acct.recent.ctr, base_ctr: acct.base.ctr
  };

  // Phone calls (last 3 days, same window as spend): calls from ads, missed calls, call conversions.
  kpis.calls = callsIn(w.recent);
  kpis.calls_normal = callsIn(w.base) / w.base.days * w.recent.days;
  if (input.callDetailsCsv != null) {
    var cd = parseReport(input.callDetailsCsv, 'Call status');
    kpis.call_records = cd.length;
    kpis.missed = cd.filter(function (c) { return c['Call status'] === 'Missed'; }).length;
  }
  if (input.convSpendRecentCsv != null) {
    var CS = (cfg.call_conversions || {});
    kpis.call_conv = parseReport(input.convSpendRecentCsv, 'Conversion action').filter(function (a) {
      var src = a['Conversion source'] || '', name = a['Conversion action'] || '';
      return a['Status'] === 'Enabled' && ((CS.sources || []).some(function (p) { return src.indexOf(p) === 0; }) || /call/i.test(name));
    }).reduce(function (s, a) { return s + num(a['Conversions']); }, 0);
  }
  var rAvg = acct.recent.cost / w.recent.days, bAvg = acct.base.cost / w.base.days, lwAvg = acct.lastWeek.cost / w.sameDaysLastWeek.days;

  // 1. Spend stopped: compared with the SAME weekdays last week, so weekend ad schedules don't alarm.
  if (lwAvg >= M(R.spend_stopped.min_baseline_daily_spend) && rAvg < lwAvg * R.spend_stopped.below_pct_of_baseline / 100) {
    flag('RED', 'spend_stopped', 'Account', 'Spend fell to ' + money(rAvg, cur) + '/day vs ' + money(lwAvg, cur) + '/day on the same days last week. Check billing, disapprovals or paused campaigns.');
  }

  // 2. Account CPA up (significance-tested) vs a 28-day normal.
  if (cacct.recent.cost >= M(R.cpa_up.min_recent_spend) && cacct.base.conv >= R.cpa_up.min_baseline_conv_account && cacct.base.cpa >= M(R.cpa_up.min_baseline_cpa)) {
    var ck = cpaCheck(cacct.recent, cacct.base, R.cpa_up);
    if (ck.level) flag(ck.level, 'cpa_up', 'Account', 'CPA ' + money(cacct.recent.cpa, cur) + ' vs ' + money(cacct.base.cpa, cur) + ' normal (+' + ck.up + '%): ' +
      r1(cacct.recent.conv) + ' conversions where ~' + Math.round(ck.expected) + ' were expected for the spend.');
  }

  // 3. Conversion spike: far more conversions than the spend explains. Often duplicate tracking or a junk action.
  if (cacct.base.conv >= R.conv_spike.min_baseline_conv && cacct.base.cpa) {
    var exp = cacct.recent.cost / cacct.base.cpa;
    if (cacct.recent.conv >= R.conv_spike.times_expected * exp && cacct.recent.conv >= R.conv_spike.min_recent_conv && poissonSf(cacct.recent.conv, exp) < R.conv_spike.max_p) {
      flag('AMBER', 'conv_spike', 'Account', r1(cacct.recent.conv) + ' conversions where ~' + Math.round(exp) + ' were expected for the spend (CPA ' + money(cacct.recent.cpa, cur) +
        ' vs ' + money(cacct.base.cpa, cur) + '). Check for duplicate or low-value conversion actions before trusting this.');
    }
  }

  // 4. Account CPA vs a target set in config.
  if (acctCfg.target_cpa && cacct.recent.cost >= M(R.target_cpa.min_recent_spend) && cacct.recent.cpa) {
    var over = pct(cacct.recent.cpa, acctCfg.target_cpa);
    if (over >= R.target_cpa.red_pct) flag('RED', 'target_cpa', 'Account', 'CPA ' + money(cacct.recent.cpa, cur) + ' is ' + over + '% over the ' + money(acctCfg.target_cpa, cur) + ' target.');
    else if (over >= R.target_cpa.amber_pct) flag('AMBER', 'target_cpa', 'Account', 'CPA ' + money(cacct.recent.cpa, cur) + ' is ' + over + '% over the ' + money(acctCfg.target_cpa, cur) + ' target.');
  }

  // 5. Account had conversions before, now spending with none (too much spend for 0 to be chance).
  if (cacct.recent.conv === 0 && cacct.base.conv >= R.zero_conv.min_baseline_conv && cacct.recent.cost >= M(R.zero_conv.min_recent_spend) &&
      Math.exp(-cacct.recent.cost / cacct.base.cpa) < R.zero_conv.max_p) {
    flag('RED', 'zero_conv', 'Account', money(cacct.recent.cost, cur) + ' spent in ' + w.convRecent.days + ' days with 0 conversions (~' + Math.round(cacct.recent.cost / cacct.base.cpa) +
      ' expected at the normal ' + money(cacct.base.cpa, cur) + '). Possible tracking break.');
  }

  // Conversions down against the 28-day normal (lag-shifted window). Zero is left to zero_conv when that fired.
  function down(rule, got, normal, what) {
    var c = R[rule];
    if (!c || normal < c.min_normal) return;
    var drop = Math.round((1 - got / normal) * 100);
    if (drop >= c.amber_pct) flag(drop >= c.red_pct ? 'RED' : 'AMBER', rule, 'Account', what + ' down ' + drop + '%: ' + r1(got) + ' vs ' + r1(normal) + ' normal.');
  }
  if (!flags.some(function (f) { return f.rule === 'zero_conv'; })) {
    down('conv_down', cacct.recent.conv, cacct.base.conv / w.convBase.days * w.convRecent.days,
      'Conversions (' + w.convRecent.start + ' to ' + w.convRecent.end + ')');
  }
  // Calls from ads, against the same weekdays last week so closed weekends don't alarm.
  down('calls_down', kpis.calls, callsIn(w.sameDaysLastWeek), 'Phone calls (' + w.recent.start + ' to ' + w.recent.end + ', against the same days last week)');

  // 6. Account spends but never converts.
  var spendAll = cacct.recent.cost + cacct.base.cost;
  if (cacct.recent.conv + cacct.base.conv === 0 && spendAll >= M(R.never_converts.min_spend)) {
    flag('AMBER', 'never_converts', 'Account', money(spendAll, cur) + ' spent in ' + (w.convRecent.days + w.convBase.days) + ' days with 0 conversions. Is conversion tracking working?');
  }

  // 7. Impression spike without results (e.g. a Display/PMax burst).
  if (acct.recent.impr >= R.impression_spike.min_recent_impressions) {
    var rImpr = acct.recent.impr / w.recent.days, bImpr = acct.base.impr / w.base.days;
    var rConvD = cacct.recent.conv / w.convRecent.days, bConvD = cacct.base.conv / w.convBase.days;
    if (bImpr > 0 && rImpr >= R.impression_spike.times_baseline * bImpr && rConvD <= R.impression_spike.max_conv_growth * bConvD) {
      flag('AMBER', 'impression_spike', 'Account', 'Impressions ' + Math.round(rImpr) + '/day vs ' + Math.round(bImpr) + '/day normal, with no rise in conversions. Likely low-quality placements.');
    }
  }

  // Campaign-level rules.
  var byCamp = {};
  daily.forEach(function (r) { (byCamp[r.id] = byCamp[r.id] || { id: r.id, name: r.name, rows: [] }).rows.push(r); });
  var budgets = {};
  parseReport(input.campaignsCsv, 'Campaign').forEach(function (c) {
    budgets[c['Campaign']] = { budget: num(c['Budget']), type: c['Budget type'], shared: !!c['Budget name'], status: c['Campaign status'] };
  });

  Object.keys(byCamp).forEach(function (id) {
    var c = byCamp[id], scope = 'Campaign: ' + c.name;
    var rc = sumRows(c.rows.filter(inW(w.recent))), bc = sumRows(c.rows.filter(inW(w.base)));
    var crc = sumRows(c.rows.filter(inW(w.convRecent))), cbc = sumRows(c.rows.filter(inW(w.convBase)));

    if (crc.cost >= M(R.cpa_up.min_recent_spend) && cbc.conv >= R.cpa_up.min_baseline_conv_campaign && cbc.cpa >= M(R.cpa_up.min_baseline_cpa)) {
      if (crc.conv === 0) {
        if (crc.cost >= M(R.zero_conv.min_recent_spend) && Math.exp(-crc.cost / cbc.cpa) < R.zero_conv.max_p) {
          flag('RED', 'zero_conv', scope, money(crc.cost, cur) + ' in ' + w.convRecent.days + ' days, 0 conversions (~' + Math.round(crc.cost / cbc.cpa) + ' expected at the normal ' + money(cbc.cpa, cur) + ').');
        }
      } else {
        var cck = cpaCheck(crc, cbc, R.cpa_up);
        // A single campaign's CPA tops out at AMBER: it is noisier, and the account rule catches real damage.
        if (cck.level) flag(R.cpa_up.campaign_max_level === 'RED' ? cck.level : 'AMBER', 'cpa_up', scope, 'CPA ' + money(crc.cpa, cur) + ' vs ' + money(cbc.cpa, cur) + ' normal (+' + cck.up + '%).');
      }
    }

    if (rc.impr >= R.ctr_drop.min_recent_impressions && bc.clicks >= (R.ctr_drop.min_baseline_clicks || 0) && bc.ctr && rc.ctr !== null && rc.ctr < bc.ctr * R.ctr_drop.below_pct_of_baseline / 100) {
      flag('AMBER', 'ctr_drop', scope, 'CTR ' + (rc.ctr * 100).toFixed(2) + '% vs ' + (bc.ctr * 100).toFixed(2) + '% normal. Ads may be tired or placements changed.');
    }

    var b = budgets[c.name];
    if (b && !b.shared && b.type === 'Daily' && b.budget > 0) {
      var avg = rc.cost / w.recent.days;
      if (avg > b.budget * R.overspend.amber_pct_of_daily_budget / 100) {
        flag('AMBER', 'overspend', scope, 'Averaging ' + money(avg, cur) + '/day for ' + w.recent.days + ' days on a ' + money(b.budget, cur) + ' daily budget (' + Math.round(avg / b.budget * 100) +
          '%). Google may spend up to 2x on single days; check whether the budget was just lowered.');
      }
    }
  });

  // Budget exhaustion: Google's own "search impression share lost to budget". One line per account, worst first.
  var limited = parseReport(input.campaignsCsv, 'Campaign').map(function (c) {
    return { name: c['Campaign'], lost: parseFloat(c['Search lost IS (budget)']), cost: num(c['Cost']) };
  }).filter(function (c) { return c.lost >= R.budget_limited.lost_is_pct && c.cost >= M(R.budget_limited.min_recent_spend); })
    .sort(function (x, y) { return y.lost - x.lost; });
  if (limited.length) {
    flag('AMBER', 'budget_limited', 'Budget', limited.length + (limited.length === 1 ? ' campaign' : ' campaigns') + ' lost search impressions to budget in the last ' + w.recent.days + ' days: ' +
      limited.slice(0, 3).map(function (c) { return c.name + ' (' + Math.round(c.lost) + '%)'; }).join(', ') + (limited.length > 3 ? ' +' + (limited.length - 3) + ' more' : '') + '.');
  }

  // A campaign that spends with no conversion over the whole conversion window (the account itself does convert).
  if (cacct.recent.conv + cacct.base.conv > 0) {
    Object.keys(byCamp).forEach(function (id) {
      var t = sumRows(byCamp[id].rows.filter(inW({ start: w.convBase.start, end: w.convRecent.end })));
      if (t.conv === 0 && t.cost >= M(R.campaign_never_converts.min_spend)) {
        flag('AMBER', 'campaign_never_converts', 'Campaign: ' + byCamp[id].name, money(t.cost, cur) + ' spent from ' + w.convBase.start + ' to ' + w.convRecent.end + ' with 0 conversions.');
      }
    });
  }

  // ROAS (account), only where conversion value is recorded. AMBER at most: value is lumpy.
  var values = parseReport(input.valueCsv, 'Day');
  function roasIn(x) {
    var rows = values.filter(function (r) { return r['Day'] >= x.start && r['Day'] <= x.end; });
    var cost = rows.reduce(function (s, r) { return s + num(r['Cost']); }, 0), value = rows.reduce(function (s, r) { return s + num(r['Conv. value']); }, 0);
    return { cost: cost, roas: cost ? value / cost : 0 };
  }
  var vr = roasIn(w.convRecent), vb = roasIn(w.convBase);
  if (vb.roas >= R.roas_drop.min_baseline_roas && cacct.base.conv >= R.roas_drop.min_baseline_conv && vr.cost >= M(R.roas_drop.min_recent_spend) && vr.roas < vb.roas * R.roas_drop.below_pct_of_baseline / 100) {
    flag('AMBER', 'roas_drop', 'Account', 'ROAS ' + vr.roas.toFixed(2) + ' vs ' + vb.roas.toFixed(2) + ' normal (conversion value / spend).');
  }

  // Tracking break: a primary, tag-based conversion action that was recording, now 0.
  if (input.convRecentCsv && input.convBaseCsv) {
    var rec = {};
    parseReport(input.convRecentCsv, 'Conversion action').forEach(function (a) { rec[a['Conversion action']] = num(a['Conversions']); });
    parseReport(input.convBaseCsv, 'Conversion action').forEach(function (a) {
      if (a['Action optimization'] !== 'Primary action' || a['Status'] !== 'Enabled') return;
      // Only tag-based sources can "break". Google-modelled ones (store visits, local actions, Smart
      // campaign map actions, offline uploads) arrive days late and would raise false alarms.
      var src = a['Conversion source'] || '';
      if (!(R.tracking_break.tag_sources || []).some(function (p) { return src.indexOf(p) === 0; })) return;
      var bConv = num(a['Conversions']), rConv = rec[a['Conversion action']] || 0;
      var expected = bConv / w.convBase.days * w.convRecent.days;      // per-day rate x recent days
      if (bConv >= R.tracking_break.min_baseline_conv && rConv <= R.tracking_break.recent_conv_at_most && Math.exp(-expected) < R.tracking_break.max_p && cacct.recent.clicks > 0) {
        var got = 'Recorded ' + Math.round(bConv) + ' in ' + w.convBase.start + ' to ' + w.convBase.end + ' (~' + r1(expected) + ' expected per ' + w.convRecent.days + ' days), but 0 in ' + w.convRecent.start + ' to ' + w.convRecent.end;
        var callsThen = callsIn(w.convRecent);
        if (src.indexOf('Ad Call') === 0 && callsThen > 0) {
          // Calls are arriving, they just don't count: usually calls shorter than the conversion's minimum length.
          flag('AMBER', 'call_conv_drop', 'Conversion: ' + a['Conversion action'], got + ', although ' + callsThen + ' calls came in. Calls are arriving but none counted: check call length / who answers, not the tag.');
        } else {
          flag('RED', 'tracking_break', 'Conversion: ' + a['Conversion action'], got + ' while ads kept getting clicks. Check the tag / site.');
        }
      }
    });
  }

  var status = flags.some(function (f) { return f.level === 'RED'; }) ? 'RED' : flags.length ? 'AMBER' : 'OK';
  var cid = String(input.customerId || '').replace(/\D/g, '');
  return { account: input.name, customerId: input.customerId, ocid: (cfg.account_ocid || {})[cid] || null, mccOcid: cfg.mcc_ocid || null,
    currency: cur, asOf: input.asOf, windows: w, status: status, flags: flags, kpis: kpis };
}

/* ----------------------------------------------------------------- hints, links, recent changes */
/** What to do for each rule (shown under every alert). Suggestions only; nothing is changed. */
var HINTS = {
  spend_stopped: 'Fix billing or disapprovals, and re-enable anything paused by mistake.',
  zero_conv: 'Send a test lead to confirm tracking; if it records, add negatives for the junk search terms.',
  tracking_break: 'Send a test lead with Tag Assistant and repair the tag or form before changing bids.',
  call_conv_drop: 'Lower the minimum call length if good calls are shorter, and make sure calls are answered.',
  cpa_up: 'Undo the recent change that matches the rise, then add negatives and cut the weak device or location.',
  target_cpa: 'Cut the most expensive search terms and keywords; do not raise the target yet.',
  conv_spike: 'Set the duplicate or low-value conversion action to secondary.',
  never_converts: 'Set up or repair a primary conversion action before spending more.',
  impression_spike: 'Exclude the low-quality placements and tighten the asset groups.',
  ctr_drop: 'Add new headlines and replace the low-rated ones.',
  overspend: 'Confirm the daily budget is what you intend, and lower it if not.',
  budget_limited: 'If cost per conversion is acceptable, raise the budget; if not, narrow keywords or locations first.',
  campaign_never_converts: 'Pause it or move its budget to a campaign that converts, after checking its search terms.',
  roas_drop: 'Check which campaigns lost value and move budget to those still returning.',
  conv_down: 'Check tracking first, then recent changes, budgets and the search terms.',
  calls_down: 'Check call assets, ad schedule, budgets and recent changes.'
};
/** Link that opens the account in Google Ads. Google's links need the internal account number (ocid), kept in
 *  config.account_ocid; an account not listed there opens the MCC Accounts list instead. */
function accountLink(r) {
  return r.ocid ? 'https://ads.google.com/aw/overview?ocid=' + r.ocid
    : 'https://ads.google.com/aw/accounts' + (r.mccOcid ? '?ocid=' + r.mccOcid : '');
}

/** Summarise the app's change-history CSV (kind=changes) into a few readable lines, newest first. */
function summariseChanges(csv, maxLines) {
  var rows = parseReport(csv, 'Change time'), groups = {}, order = [];
  rows.forEach(function (r) {
    var type = r['Resource type'] || '', op = r['Operation'] || '', fields = r['Changed fields'] || '', after = r['After'] || '';
    var tool = r['Tool'] || '', who = /recommend|auto ?apply/i.test(tool) ? 'auto-apply' : /rule/i.test(tool) ? 'automated rule' :
      (r['Changed by'] ? r['Changed by'].split('@')[0] : (tool || 'Google'));
    var what;
    if (type === 'Campaign Budget') what = 'Budget changed' + (r['Before'] && after ? ' (' + r['Before'].replace(/^.*?: /, '') + ' → ' + after.replace(/^.*?: /, '') + ')' : '');
    else if (type === 'Campaign Criterion' && /negative/i.test(fields + after)) what = op === 'Remove' ? 'Negative keywords removed' : 'Negative keywords added';
    else if (type === 'Campaign Criterion') what = 'Targeting ' + (op === 'Remove' ? 'removed' : op === 'Create' ? 'added' : 'changed');
    else if (type === 'Ad Group Criterion') what = op === 'Create' ? 'Keywords added' : op === 'Remove' ? 'Keywords removed' : /PAUSED/.test(after) ? 'Keywords paused' : 'Keywords changed';
    else if (type === 'Campaign') what = op === 'Create' ? 'Campaign created' : /status/.test(fields) ? 'Campaign ' + (/PAUSED/.test(after) ? 'paused' : /ENABLED/.test(after) ? 'enabled' : 'status changed') :
      'Campaign settings changed (' + fields.split(',').slice(0, 2).join(', ') + ')';
    else if (/Ad Group Ad|^Ad$/.test(type)) what = op === 'Create' ? 'Ads added' : 'Ads changed';
    else if (/Asset/.test(type)) what = 'Assets ' + (op === 'Create' ? 'added' : op === 'Remove' ? 'removed' : 'changed');
    else what = type + ' ' + op.toLowerCase();
    var day = (r['Change time'] || '').slice(0, 10);
    var key = day + '|' + what + '|' + (r['Campaign'] || '') + '|' + who;
    if (!groups[key]) { groups[key] = { day: day, what: what, campaign: r['Campaign'] || '', who: who, n: 0 }; order.push(key); }
    groups[key].n++;
  });
  var lines = order.map(function (k) {
    var g = groups[k];
    return (g.day ? shortDate(g.day) + ': ' : '') + g.what + (g.n > 1 ? ' ×' + g.n : '') + (g.campaign ? ' (' + g.campaign + ')' : '') + ' – by ' + g.who;
  });
  var max = maxLines || 6;
  return lines.length > max ? lines.slice(0, max).concat(['+' + (lines.length - max) + ' more changes']) : lines;
}

/** Mark flags that already fired last run as ongoing. prev = { "<account>": ["RED:rule:scope", ...] } from history. */
function markOngoing(results, prev) {
  results.forEach(function (r) {
    var before = (prev || {})[r.account] || [];
    r.flags.forEach(function (f) { f.ongoing = before.indexOf(f.level + ':' + f.rule + ':' + f.scope) >= 0; });
    r.newRed = r.flags.some(function (f) { return f.level === 'RED' && !f.ongoing; });
  });
  return results;
}
function flagKeys(results) {
  var o = {};
  results.forEach(function (r) { o[r.account] = r.flags.map(function (f) { return f.level + ':' + f.rule + ':' + f.scope; }); });
  return o;
}

/* ----------------------------------------------------------------- digest (rule-based summary, no AI) */
function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

function buildDigest(results, asOf) {
  var order = { RED: 0, AMBER: 1, OK: 2 };
  results = results.slice().sort(function (a, b) { return (b.newRed ? 1 : 0) - (a.newRed ? 1 : 0) || order[a.status] - order[b.status] || a.account.localeCompare(b.account); });
  var red = results.filter(function (r) { return r.status === 'RED'; }), amber = results.filter(function (r) { return r.status === 'AMBER'; });
  var newRed = results.filter(function (r) { return r.newRed; });
  var w = results[0] ? results[0].windows : null;
  var period = w ? 'Spend, clicks and calls: last ' + w.recent.days + ' days (' + span(w.recent) + ') compared with the ' + w.base.days + ' days before (' + span(w.base) + '). ' +
    'Conversions: ' + span(w.convRecent) + ' compared with the ' + w.convBase.days + ' days before (' + span(w.convBase) + '); checked ' +
    (w.convRecent.days ? Math.round((Date.parse(w.recent.end) - Date.parse(w.convRecent.end)) / 864e5) : 0) +
    ' days behind because Google adds store visits and some calls late' : '';
  // Subject: action + the first few account names, e.g. "🔴 6 accounts need attention – Store A, Store B, Store C +3 | Google Ads 25 Nov"
  function shortName(n) {
    var s = n.trim() || n;
    var words = s.split(/\s+/);
    return s.length > 18 && words.length > 2 ? words.slice(0, 2).join(' ') : s;
  }
  function names(list) { var ns = list.map(function (r) { return shortName(r.account); }); return ns.slice(0, 3).join(', ') + (ns.length > 3 ? ' +' + (ns.length - 3) : ''); }
  var day = ' | Google Ads ' + shortDate(asOf), subject;
  if (newRed.length) subject = '🔴 ' + newRed.length + (newRed.length === 1 ? ' account needs' : ' accounts need') + ' attention – ' + names(newRed) + day;
  else if (red.length) subject = '🟠 No new issues – ' + red.length + ' ongoing RED, ' + amber.length + ' AMBER' + day;
  else if (amber.length) subject = '🟠 ' + amber.length + (amber.length === 1 ? ' account to look at' : ' accounts to look at') + ' – ' + names(amber) + day;
  else subject = '🟢 All ' + results.length + ' accounts OK' + day;
  function tag(f) { return f.ongoing ? ' (ongoing)' : ' (new)'; }
  function callsLine(k) {
    return 'Phone calls ' + Math.round(k.calls) + ' (normal ~' + Math.round(k.calls_normal) + ')' +
      ' | Missed ' + (k.missed == null ? '-' : k.missed + (k.call_records ? ' of ' + k.call_records + ' (' + Math.round(k.missed / k.call_records * 100) + '%)' : '')) +
      ' | Call conversions ' + (k.call_conv == null ? '-' : r1(k.call_conv));
  }

  var text = [subject, period + '.', 'Each account is compared only with its own normal, never with other clients. Read-only: nothing in Google Ads was changed.', ''];
  results.filter(function (r) { return r.status !== 'OK'; }).forEach(function (r) {
    text.push(r.status + ' - ' + r.account);
    text.push('  ' + callsLine(r.kpis));
    r.flags.forEach(function (f) {
      text.push('  [' + f.level + tag(f) + '] ' + f.scope + ': ' + f.why);
      if (HINTS[f.rule]) text.push('      Do this: ' + HINTS[f.rule]);
    });
    if (r.status === 'RED' && r.changes) {
      text.push('  Changed in the last 7 days:' + (r.changes.length ? '' : ' nothing'));
      r.changes.forEach(function (c) { text.push('    - ' + c); });
    }
    text.push('  Open account: ' + accountLink(r));
    text.push('');
  });
  text.push('OK accounts:');
  results.filter(function (r) { return r.status === 'OK'; }).forEach(function (r) { text.push('  ' + r.account + ' - ' + callsLine(r.kpis)); });
  text.push('', 'Phone calls, missed calls and call conversions are for ' + (w ? w.recent.start + ' to ' + w.recent.end : 'the last 3 days') +
    '. Call conversions = calls that met each call action\'s rules (e.g. minimum length); Google reports some of them late.');
  text.push('', 'Read-only report. No changes were made to any account.');

  var colour = { RED: '#c62828', AMBER: '#b26a00', OK: '#2e7d32' };
  var html = '<div style="font-family:Arial,sans-serif;font-size:14px;color:#222">' +
    '<h2 style="margin:0 0 4px">' + esc(subject) + '</h2>' +
    '<p style="margin:0 0 4px;color:#555">' + esc(period) + '.</p>' +
    '<p style="margin:0 0 12px;color:#555">Each account is compared only with its own normal, never with other clients. Read-only: nothing in Google Ads was changed.</p>' +
    '<table cellpadding="6" style="border-collapse:collapse;border:1px solid #ddd">' +
    '<tr style="background:#f5f5f5"><th align="left">Account</th><th>Status</th><th align="right">Spend (3 days)</th><th align="right">Conv.</th><th align="right">CPA (normal)</th>' +
    '<th align="right">Phone calls (normal)</th><th align="right">Missed</th><th align="right">Call conv.</th><th align="left">Why</th></tr>' +
    results.map(function (r) {
      var k = r.kpis, cur = r.currency;
      return '<tr style="border-top:1px solid #eee"><td><a href="' + accountLink(r) + '" style="color:#1a56b0">' + esc(r.account) + '</a>' +
        (r.newRed ? ' <b style="color:#c62828">NEW</b>' : '') + '</td>' +
        '<td align="center" style="color:#fff;background:' + colour[r.status] + ';font-weight:bold">' + r.status + '</td>' +
        '<td align="right">' + money(k.recent_spend, cur) + '</td><td align="right">' + r1(k.recent_conv) + '</td>' +
        '<td align="right">' + (k.recent_cpa ? money(k.recent_cpa, cur) : '-') + ' (' + (k.base_cpa ? money(k.base_cpa, cur) : '-') + ')</td>' +
        '<td align="right">' + Math.round(k.calls) + ' (' + Math.round(k.calls_normal) + ')</td>' +
        '<td align="right"' + (k.missed ? ' style="color:#c62828;font-weight:bold"' : '') + '>' + (k.missed == null ? '-' : k.missed + (k.call_records ? ' / ' + k.call_records : '')) + '</td>' +
        '<td align="right">' + (k.call_conv == null ? '-' : r1(k.call_conv)) + '</td>' +
        '<td>' + (r.flags.length ? r.flags.map(function (f) {
          return '<b style="color:' + colour[f.level] + '">' + f.level + '</b>' + (f.ongoing ? ' <i>ongoing</i>' : '') + ' ' + esc(f.scope) + ': ' + esc(f.why) +
            (HINTS[f.rule] ? '<br><span style="color:#777">→ Do this: ' + esc(HINTS[f.rule]) + '</span>' : '');
        }).join('<br>') : 'No issues') +
        (r.status === 'RED' && r.changes ? '<div style="margin-top:6px;padding:6px;background:#f7f7f7;color:#444"><b>Changed in the last 7 days:</b>' +
          (r.changes.length ? '<br>' + r.changes.map(esc).join('<br>') : ' nothing') + '</div>' : '') + '</td></tr>';
    }).join('') + '</table></div>';

  return { subject: subject, text: text.join('\n'), html: html, hasRed: red.length > 0, hasNewRed: newRed.length > 0, newRed: newRed.length, red: red.length, amber: amber.length, total: results.length };
}

if (typeof module !== 'undefined') module.exports = {
  parseReport: parseReport, windows: windows, addDays: addDays, lastCompleteDay: lastCompleteDay,
  evaluateAccount: evaluateAccount, markOngoing: markOngoing, flagKeys: flagKeys, buildDigest: buildDigest,
  summariseChanges: summariseChanges, cpaCheck: cpaCheck, accountLink: accountLink
};

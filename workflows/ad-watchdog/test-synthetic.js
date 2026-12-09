// False-alarm test: 100 random STABLE accounts (nothing is wrong), 40 days each. Every RED is a false alarm.
// Then the same accounts with 3 planted problems in the last 3 days, to check they are caught.
//   node test-synthetic.js
var rules = require('./rules.js');
var cfg = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'config.json'), 'utf8'));

var seed = 42;
function rand() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }
function normal() { var u = 1 - rand(), v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
function poisson(l) { if (l > 50) return Math.max(0, Math.round(l + Math.sqrt(l) * normal())); var L = Math.exp(-l), k = 0, p = 1; do { k++; p *= rand(); } while (p > L); return k - 1; }

var START = '2026-09-01', DAYS = 50;
function makeAccount(i, planted) {
  var spendDay = 30 + rand() * 900, cpa = 5 + rand() * 55, ctr = 0.02 + rand() * 0.06, cpm = 15 + rand() * 30, nCamp = 1 + Math.floor(rand() * 3);
  var lines = ['Daily campaign trend (SAMPLE DATA)', 'synthetic', 'Day,Campaign ID,Campaign,Cost,Impr.,Clicks,Conversions,Conv. value,Currency code'];
  var budgets = ['Campaign report (SAMPLE DATA)', 'synthetic', 'Campaign,Campaign status,Budget,Budget type,Budget name,Cost,Clicks,Impr.,Conversions,Conv. value,Search lost IS (budget),Phone calls,Currency code'];
  for (var c = 0; c < nCamp; c++) {
    var share = 1 / nCamp, budget = spendDay * share;
    budgets.push('Camp ' + c + ',Enabled,' + budget.toFixed(2) + ',Daily,,0,0,0,0,0,,0,USD');
    for (var d = 0; d < DAYS; d++) {
      var day = rules.addDays(START, d), last3 = d >= DAYS - 3;
      var cost = Math.max(0, budget * (1 + 0.2 * normal()));
      var myCpa = cpa, myCtr = ctr;
      if (planted && last3 && c === 0) { myCpa = cpa * 2.5; myCtr = ctr * 0.45; }          // tired creative: CTR down, CPA up
      if (planted && last3 && c === nCamp - 1 && nCamp > 1) cost = budget * 1.9;              // overspend
      var impr = Math.round(cost / cpm * 1000), clicks = poisson(impr * myCtr), conv = poisson(cost / myCpa);
      lines.push([day, 'c' + c, 'Camp ' + c, cost.toFixed(2), impr, clicks, conv, 0, 'USD'].join(','));
    }
  }
  return { name: 'Synthetic ' + i, currency: 'USD', dailyCsv: lines.join('\n'), campaignsCsv: budgets.join('\n') };
}

function run(planted) {
  var red = 0, amber = 0, total = 0, byRule = {}, caught = { cpa_up: 0, ctr_drop: 0, overspend: 0 }, eligible = { overspend: 0 };
  for (var i = 0; i < 100; i++) {
    var a = makeAccount(i, planted);
    var from = planted ? rules.addDays(START, DAYS - 1) : rules.addDays(START, 35);
    for (var day = from; day <= rules.addDays(START, DAYS - 1); day = rules.addDays(day, 1)) {
      // Planted problems are in the last 3 days; with the 2-day conversion lag the CPA rule sees them later,
      // so for the planted run also check conversion rules with lag 0 (i.e. after the data has settled).
      var c2 = planted ? Object.assign({}, cfg, { conversion_lag_days: 0 }) : cfg;
      var r = rules.evaluateAccount(Object.assign({ asOf: day }, a), c2);
      total++;
      if (r.status === 'RED') red++; else if (r.status === 'AMBER') amber++;
      r.flags.forEach(function (f) { var k = f.level + ' ' + f.rule; byRule[k] = (byRule[k] || 0) + 1; });
      if (planted) {
        if (r.flags.some(function (f) { return f.rule === 'cpa_up'; })) caught.cpa_up++;
        if (r.flags.some(function (f) { return f.rule === 'ctr_drop'; })) caught.ctr_drop++;
        if (a.campaignsCsv.split('\n').length > 4) { eligible.overspend++; if (r.flags.some(function (f) { return f.rule === 'overspend'; })) caught.overspend++; }
      }
    }
  }
  return { red: red, amber: amber, total: total, byRule: byRule, caught: caught, eligible: eligible };
}

var stable = run(false);
console.log('STABLE accounts (no problems): ' + stable.total + ' account-days');
console.log('  False RED: ' + stable.red + ' (' + (stable.red / stable.total * 100).toFixed(1) + '%) | AMBER: ' + stable.amber + ' (' + (stable.amber / stable.total * 100).toFixed(1) + '%)');
Object.keys(stable.byRule).forEach(function (k) { console.log('    ' + stable.byRule[k] + '  ' + k); });

var bad = run(true);
console.log('PLANTED problems on the last day, 100 accounts:');
console.log('  CPA up caught: ' + bad.caught.cpa_up + '/100 | CTR drop caught: ' + bad.caught.ctr_drop + '/100 | Overspend caught: ' + bad.caught.overspend + '/' + bad.eligible.overspend + ' (accounts with 2+ campaigns)');

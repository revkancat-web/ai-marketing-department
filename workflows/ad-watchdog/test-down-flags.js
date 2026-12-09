// conv_down and calls_down on made-up data: node test-down-flags.js
const assert = require('assert');
const R = require('./rules.js'), cfg = require('./config.json');
const asOf = '2026-12-04', w = R.windows(asOf, cfg);

// 20 conversions and 20 calls a day, except inside the recent windows.
function run(convPerDay, callsPerDay) {
  const rows = ['Day,Campaign ID,Campaign,Cost,Clicks,Impr.,Conversions,Phone calls'];
  for (let d = w.fetch.start < w.convBase.start ? w.fetch.start : w.convBase.start; d <= asOf; d = R.addDays(d, 1)) {
    const conv = d >= w.convRecent.start && d <= w.convRecent.end ? convPerDay : 20;
    const calls = d >= w.recent.start && d <= w.recent.end ? callsPerDay : 20;
    rows.push([d, '1', 'C', 100, 200, 3000, conv, calls].join(','));
  }
  const out = R.evaluateAccount({ name: 'made up', customerId: '1', currency: 'USD', asOf, dailyCsv: rows.join('\n') }, cfg);
  return Object.fromEntries(out.flags.filter((f) => /_down$/.test(f.rule)).map((f) => [f.rule, f.level]));
}
assert.deepStrictEqual(run(20, 20), {});
assert.deepStrictEqual(run(10, 10), { conv_down: 'AMBER', calls_down: 'AMBER' });
assert.deepStrictEqual(run(4, 4), { conv_down: 'RED', calls_down: 'RED' });
assert.deepStrictEqual(run(0, 20), {}); // zero conversions is zero_conv's job
console.log('down flags OK');

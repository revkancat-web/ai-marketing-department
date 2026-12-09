// Run: node tests/check_seranking_summary.js
const assert = require('assert');
const { summarise, drops } = require('../frontend/static/seranking.js');
const r = (now, before, date = '2026-12-01') => ({ now, before, now_date: date, before_date: date });
// The last row was never checked, so it must not count as "not found".
const s = summarise([r(2, 5), r(12, 8), r(4, 4), r(9, null), r(null, 3), r(null, null), r(null, null, null)]);
assert.deepStrictEqual(s, { top3: [1, 1], top10: [3, 4], notFound: [2, 2], average: ['6.0', '5.7'], improved: 1, declined: 1, gained: 1, lost: 1 });
assert.deepStrictEqual(summarise([]).average, ['–', '–']);
// Dropped out first, then most places lost; improved, new and never-checked rows are left out.
const worst = drops([r(6, 5), r(30, 8), r(null, 9), r(null, 3), r(2, 5), r(4, null), r(null, 7, null)]);
assert.deepStrictEqual(worst.map((x) => [x.now, x.before]), [[null, 3], [null, 9], [30, 8], [6, 5]]);
console.log('ok');

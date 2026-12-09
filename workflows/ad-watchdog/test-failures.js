// Runs the two report nodes of the patched workflow with forced failures. Reads the local app only; sends nothing.
//   node test-failures.js
const fs = require('fs'), path = require('path'), assert = require('assert');
const d = JSON.parse(fs.readFileSync(path.join(__dirname, '../../backups/watchdog_2026-12-04_with-rag.json'), 'utf8'));
const wf = Array.isArray(d) ? d[0] : d;
const AsyncFn = Object.getPrototypeOf(async function () {}).constructor;
const realTimeout = global.setTimeout, fast = f => realTimeout(f, 1); // skip retry waits
let bad;

async function run(node, mode) {
  const store = {};
  const helpers = { httpRequest: async o => {
    if (mode === 'appdown') throw new Error('app down');
    if (mode === 'noaccounts' && o.url.includes('/accounts?')) return JSON.stringify({ accounts: [] });
    if (o.url.includes('report.csv') && (mode === 'allbad' || (mode === 'onebad' && o.url.includes('customer_id=' + bad + '&')))) throw new Error('503');
    const t = await (await fetch(o.url, { headers: o.headers })).text();
    if (o.url.includes('/accounts?')) bad = JSON.parse(t).accounts.find(a => a.name === 'Store C').customer_id;
    return t;
  } };
  const code = wf.nodes.find(n => n.name === node).parameters.jsCode;
  return new AsyncFn('items', '$getWorkflowStaticData', 'setTimeout', code).call({ helpers }, [{ json: {} }], () => store, fast);
}

(async () => {
  for (const node of ['Read Google Ads + apply rules', 'Build 7-day and 2-day emails'])
    for (const mode of ['ok', 'onebad', 'allbad', 'noaccounts', 'appdown']) {
      let out, err;
      try { out = await run(node, mode); } catch (e) { err = e.message; }
      console.log(node, '|', mode, '|', err ? 'fails (alert + retry): ' + err : 'sends: ' + out.map(i => i.json.subject).join(' / '));
      assert.strictEqual(!err, mode === 'ok' || mode === 'onebad', node + ' ' + mode);
      if (mode === 'onebad') assert(out.some(i => /NOT READ|could not be read/.test(i.json.subject + i.json.html)), 'failed account is shown');
    }
  console.log('all failure scenarios passed');
})().catch(e => { console.error(e.message); process.exit(1); });

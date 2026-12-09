// Runs the n8n Code node's script OUTSIDE n8n (n8n is not installed here), with stand-ins for
// this.helpers.httpRequest and $getWorkflowStaticData, against the live local app. This checks the
// script itself; it does NOT prove the workflow imports or schedules correctly in n8n.
//   node test-n8n-code.js
var fs = require('fs'), path = require('path');
var wf = JSON.parse(fs.readFileSync(path.join(__dirname, 'ad-watchdog.n8n.json'), 'utf8'));
var code = wf.nodes.filter(function (n) { return n.type === 'n8n-nodes-base.code'; })[0].parameters.jsCode;

var store = {};
var ctx = { helpers: { httpRequest: async function (o) {
  if (o.method !== 'GET') throw new Error('Only GET is allowed, got ' + o.method);
  var r = await fetch(o.url, { headers: o.headers });
  if (!r.ok) throw new Error(r.status + ' ' + o.url);
  return r.text();
} } };
var AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
var fn = new AsyncFunction('$getWorkflowStaticData', code);

(async function () {
  var out = await fn.call(ctx, function () { return store; });
  var j = out[0].json;
  console.log(j.subject);
  console.log('hasNewRed=' + j.hasNewRed + ' | took ' + j.seconds + ' s (n8n limit 300 s) | skipped: ' + j.skipped.join(', '));
  console.log(j.text.split('\n').slice(2, 30).join('\n'));
})().catch(function (e) { console.error('FAILED: ' + e.stack); process.exit(1); });

// node scripts/scheduled_reports.js weekly|monthly [--only "Account name"]
// Saves one rundown per account to <project>/reports/scheduled/. Read-only; nothing is sent anywhere.
const fs = require('fs');
const path = require('path');
global.window = {};
require('../frontend/static/site-match.js');
const { collect, slug } = require('../frontend/static/export.js');

const os = require('os');
const { execFileSync } = require('child_process');
const { pathToFileURL } = require('url');

// Edge (already on this PC) prints the local report file to PDF. Its own throwaway profile; nothing is uploaded.
const EDGE = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const savePdf = (html, target) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mmi-pdf-'));
  try {
    const source = path.join(work, 'report.html');
    fs.writeFileSync(source, html, 'utf8');
    fs.rmSync(target, { force: true });
    execFileSync(EDGE, ['--headless', '--disable-gpu', '--no-first-run', '--no-pdf-header-footer',
      `--user-data-dir=${path.join(work, 'profile')}`, `--print-to-pdf=${target}`, pathToFileURL(source).href],
    { timeout: 60000, stdio: 'ignore' });
    if (!fs.existsSync(target)) throw new Error('The PDF was not created.');
  } finally {
    try { fs.rmSync(work, { recursive: true, force: true }); } catch { /* Edge may still hold a file */ }
  }
};

const APP = 'http://127.0.0.1:8000';
const OUT = path.resolve(__dirname, '../../..', 'reports', 'scheduled');
const iso = (d) => d.toISOString().slice(0, 10);

// Weekly: the last full Monday–Sunday. Monthly: the last full calendar month.
const period = (kind, now) => {
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const day = (d, n) => new Date(d.getTime() + n * 864e5);
  if (kind === 'monthly') {
    const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const end = day(first, -1);
    return { start: iso(new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1))), end: iso(end), today: iso(today) };
  }
  const end = day(today, -(today.getUTCDay() || 7));
  return { start: iso(day(end, -6)), end: iso(end), today: iso(today) };
};

// Same answer for the same question within one run (the all-sites Search Console call is shared).
const seen = new Map();
const get = async (route, params) => {
  const url = APP + route + '?' + new URLSearchParams(params);
  if (!seen.has(url)) {
    const once = async () => {
      const res = await fetch(url, { headers: { 'X-MMI-Request': '1' } });
      const body = await res.text();
      if (res.ok) return body;
      let detail;
      try { detail = JSON.parse(body).detail; } catch { /* not JSON */ }
      throw new Error(detail || 'HTTP ' + res.status);
    };
    // Google sometimes fails for a moment: try once more after 10 seconds, except for quota or permission errors.
    seen.set(url, once().catch((e) => {
      if (/quota|exhausted|permission|denied/i.test(e.message)) throw e;
      return new Promise((resolve) => setTimeout(resolve, 10000)).then(once);
    }));
  }
  const body = await seen.get(url);
  return { text: async () => body, json: async () => JSON.parse(body) };
};
const json = async (route, params) => (await get(route, params)).json();

const main = async () => {
  const kind = process.argv[2];
  // "convert <folder>": turn already saved .html reports into PDFs without reading the data again.
  if (kind === 'convert') {
    const dir = path.join(OUT, path.basename(process.argv[3]));
    const files = fs.readdirSync(dir).filter((f) => f.endsWith('.html'));
    for (const file of files) {
      savePdf(fs.readFileSync(path.join(dir, file), 'utf8'), path.join(dir, file.replace(/\.html$/, '.pdf')));
      fs.rmSync(path.join(dir, file));
    }
    console.log(`${files.length} converted in ${dir}`);
    return;
  }
  if (kind !== 'weekly' && kind !== 'monthly') throw new Error('Say weekly or monthly.');
  const only = process.argv[3] === '--only' ? process.argv[4] : null;
  const { start, end, today } = period(kind, new Date());
  const { searchRange, site, key } = window.MMI_SITES;

  const connection = (await json('/api/status', {})).connections.find((c) => c.ads_scope_granted)?.connection_id;
  if (!connection) throw new Error('No Google account is connected in the app.');
  const accounts = (await json('/api/google-ads/accounts', { connection_id: connection })).accounts
    .filter((a) => !a.manager && a.status === 'ENABLED' && (!only || a.name === only))
    .sort((a, b) => a.name.localeCompare(b.name));
  const sites = ((await json('/api/gsc/report', searchRange(start, end)).catch(() => ({}))).sites || []).filter((s) => !s.error);
  const projects = (await json('/api/seranking/report', {}).catch(() => ({}))).projects || [];

  const folder = path.join(OUT, `${kind}_${start}_to_${end}`);
  for (const audience of ['internal', 'client']) fs.mkdirSync(path.join(folder, audience), { recursive: true });
  const log = [`${kind} reports, ${start} to ${end}, run ${new Date().toString()}`];
  let failed = 0;
  for (const account of accounts) {
    try {
      // Exact name match only, so one client's figures never land in another's report.
      const property = site(account.name, sites);
      const project = projects.find((p) => key(p.title) === key(account.name));
      const made = await collect({
        get, searchRange, connection, account, start, end, today,
        siteUrl: property ? property.site : '', projectId: project ? String(project.id) : '', projectTitle: project && project.title,
      });
      const { spent, missing } = made;
      if (!spent && !property && !project) { log.push(`skipped (no ads, no organic data): ${account.name}`); continue; }
      for (const audience of ['internal', 'client']) savePdf(made[audience], path.join(folder, audience, `${slug(account.name)}_${audience}.pdf`));
      log.push(`saved: ${account.name}${missing.length ? ' | left out: ' + missing.join('; ') : ''}`);
    } catch (e) { failed++; log.push(`FAILED: ${account.name} | ${e.message}`); }
  }
  log.push(`done: ${log.filter((l) => l.startsWith('saved')).length} saved, ${failed} failed`);
  fs.appendFileSync(path.join(folder, '_run-log.txt'), log.join('\r\n') + '\r\n\r\n', 'utf8');
  console.log(folder + '\n' + log.join('\n'));
  if (failed) process.exitCode = 1;
};

if (require.main === module) main().catch((e) => { console.error(e.message); process.exitCode = 1; });
module.exports = { period };

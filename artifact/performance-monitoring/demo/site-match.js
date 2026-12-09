// Which GA4 property and Search Console site belong to a Google Ads account. Used by the home page table and the
// Overview page. Only an EXACT normalised name matches, so one client's figures never show under another.
(() => {
  const key = (s) => String(s || '').toLowerCase()
    .replace(/^(sc-domain:|https?:\/\/)/, '').replace(/^www\./, '').replace(/\/.*$/, '')
    .replace(/\.(com|net|org|app|co|us|test|example)$/, '').replace(/[^a-z0-9]/g, '');

  // By property name; by GA4 account name only when that account holds a single property.
  const property = (name, properties) => {
    const k = key(name), inAccount = properties.filter((p) => key(p.account) === k);
    return properties.find((p) => key(p.name) === k) || (inAccount.length === 1 ? inAccount[0] : null);
  };
  const site = (name, sites) => sites.find((s) => key(s.site) === key(name)) || null;

  // Search Console's last days are incomplete and would read as a drop: same length, ending 3 days ago at latest.
  const searchRange = (start, end, now = Date.now()) => {
    const latest = new Date(now - 3 * 864e5).toISOString().slice(0, 10);
    const late = Math.max(0, Date.parse(end) - Date.parse(latest));
    const back = (d) => new Date(Date.parse(d) - late).toISOString().slice(0, 10);
    return { start: back(start), end: back(end) };
  };

  window.MMI_SITES = { key, property, site, searchRange };
})();

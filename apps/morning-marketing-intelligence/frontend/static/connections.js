// Google connection panel. Talks only to this app's own backend; never sees tokens.
(function () {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const REASONS = {
    config: 'OAuth settings are missing in .env. See the README.',
    cross_site: 'The connection was started from another website, so it was refused.',
    denied: 'Google sign-in was cancelled or not approved.',
    state: 'The sign-in attempt expired or did not match this browser. Start the connection again.',
    token_exchange: 'Google rejected the sign-in. Check the OAuth client ID, secret and redirect URI.',
    scope: 'The Google Ads permission was not granted, so nothing was stored.',
    profile: 'Google did not return a verified account identity.',
    no_refresh_token: 'Google did not return a long-lived token. Remove this app at myaccount.google.com/permissions, then connect again.',
    storage: 'The token could not be stored securely. Check TOKEN_ENCRYPTION_KEY in .env.'
  };

  const connectBtn = $('#connectBtn');
  const statusEl = $('#connStatus');
  const listEl = $('#connList');
  const msgEl = $('#connMsg');

  function showMessage(kind, text) {
    msgEl.hidden = false;
    msgEl.className = 'connmsg ' + kind;
    msgEl.textContent = text;
  }

  function readRedirectResult() {
    const params = new URLSearchParams(location.search);
    const result = params.get('google_connection');
    if (!result) return;
    if (result === 'success') {
      showMessage('ok', 'Google account connected.');
    } else {
      showMessage('err', REASONS[params.get('reason')] || 'The Google connection did not complete.');
    }
    history.replaceState(null, '', location.pathname + '#connections');
  }

  function setConnectEnabled(enabled) {
    if (enabled) {
      connectBtn.removeAttribute('aria-disabled');
      connectBtn.removeAttribute('tabindex');
    } else {
      connectBtn.setAttribute('aria-disabled', 'true');
      connectBtn.setAttribute('tabindex', '-1');
    }
  }

  function formatDate(iso) {
    const d = new Date(iso);
    return isNaN(d) ? '' : d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  function renderConnections(connections) {
    listEl.replaceChildren(...connections.map((c) => {
      const li = document.createElement('li');
      const who = document.createElement('div');
      who.className = 'who';
      who.textContent = c.email;
      const meta = document.createElement('small');
      meta.textContent = 'Connected ' + formatDate(c.connected_at) +
        (c.ads_scope_granted ? ' · Google Ads permission granted' : ' · Google Ads permission missing');
      who.appendChild(meta);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn';
      btn.textContent = 'Disconnect';
      btn.addEventListener('click', () => disconnect(c, btn));
      li.append(who, btn);
      return li;
    }));
  }

  async function load() {
    try {
      const res = await fetch('/api/status', { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const s = await res.json();
      $('#connProject').textContent = s.oauth.cloud_project || 'not set';
      $('#connApi').textContent = s.google_ads.api_version;
      const n = s.connections.length;
      let text;
      if (!s.oauth.configured) {
        text = 'Not configured. Missing or invalid in .env: ' + s.oauth.missing.join(', ') + '.';
      } else if (n === 0) {
        text = 'Ready to connect. No Google account is connected yet.';
      } else {
        text = n + ' Google account' + (n === 1 ? '' : 's') + ' connected.';
      }
      if (s.storage_error) text += ' ' + s.storage_error;
      // Google sends sign-ins back to 127.0.0.1, which only the laptop can open.
      const onLaptop = ['127.0.0.1', 'localhost'].indexOf(location.hostname) > -1;
      if (!onLaptop) text += ' To connect another Google account, use the app on the laptop.';
      statusEl.textContent = text + ' ' + s.google_ads.message;
      setConnectEnabled(s.oauth.configured && onLaptop);
      renderConnections(s.connections);
      // shortcut: reports use the first connection with the Ads permission; add a picker if you connect several.
      const conn = s.connections.filter((c) => c.ads_scope_granted)[0];
      reportConnection = s.google_ads.enabled && conn ? conn.connection_id : null;
      $('#adsReport').hidden = !reportConnection;
      if (reportConnection) loadAccounts();
    } catch (err) {
      statusEl.textContent = 'The local server is not reachable. Start it with the command in the README, then click Check status.';
      setConnectEnabled(false);
      listEl.replaceChildren();
      $('#adsReport').hidden = true;
    }
  }

  // ---------------------------------------------------------------- campaign report (read-only)
  let reportConnection = null;
  const READ_HEADERS = { 'X-MMI-Request': '1' };
  const adsMsg = (text) => { $('#adsMsg').textContent = text; };
  const errorText = async (res) => { try { return (await res.json()).detail || 'HTTP ' + res.status; } catch (e) { return 'HTTP ' + res.status; } };

  // The CSV download uses the shared date picker's range; the boxes can still be edited for one download.
  const syncDates = () => { const r = window.MMI_DATES && window.MMI_DATES.get(); if (r) { $('#adsStart').value = r.start; $('#adsEnd').value = r.end; } };
  syncDates();
  window.addEventListener('mmi:dates', syncDates);

  async function loadAccounts() {
    const select = $('#adsAccount');
    adsMsg('Loading accounts…');
    try {
      const res = await fetch('/api/google-ads/accounts?connection_id=' + encodeURIComponent(reportConnection), { headers: READ_HEADERS, cache: 'no-store' });
      if (!res.ok) throw new Error(await errorText(res));
      const accounts = (await res.json()).accounts.filter((a) => !a.manager && (!a.status || a.status === 'ENABLED'));
      select.replaceChildren(...accounts.map((a) => {
        const o = document.createElement('option');
        o.value = a.customer_id;
        o.textContent = (a.name || 'Unnamed account') + ' · ' + a.customer_id.replace(/(\d{3})(\d{3})(\d{4})/, '$1-$2-$3') + (a.test_account ? ' · TEST' : '');
        return o;
      }));
      adsMsg(accounts.length ? '' : 'No client accounts found under the manager account.');
    } catch (err) {
      select.replaceChildren();
      adsMsg('Could not list accounts. ' + err.message);
    }
  }

  async function downloadReport() {
    const btn = $('#adsDownload'), customer = $('#adsAccount').value;
    if (!customer) { adsMsg('Choose an account first.'); return; }
    btn.disabled = true;
    adsMsg('Fetching the report from Google Ads…');
    try {
      const q = new URLSearchParams({ connection_id: reportConnection, customer_id: customer, start: $('#adsStart').value, end: $('#adsEnd').value });
      const res = await fetch('/api/google-ads/report.csv?' + q, { headers: READ_HEADERS, cache: 'no-store' });
      if (!res.ok) throw new Error(await errorText(res));
      const name = (/filename="([^"]+)"/.exec(res.headers.get('content-disposition') || '') || [])[1] || 'google-ads_campaigns.csv';
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await res.blob());
      a.download = name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      adsMsg('Downloaded ' + name + '. Load it into Client Reporting or Budget Intelligence.');
    } catch (err) {
      adsMsg('Report failed. ' + err.message);
    } finally {
      btn.disabled = false;
    }
  }
  $('#adsDownload').addEventListener('click', downloadReport);

  async function disconnect(connection, btn) {
    const ok = window.confirm('Disconnect ' + connection.email + '?\n\nThe app asks Google to revoke its access and deletes the stored token from this computer.');
    if (!ok) return;
    btn.disabled = true;
    try {
      const res = await fetch('/api/google/connections/' + encodeURIComponent(connection.connection_id), {
        method: 'DELETE',
        headers: { 'X-MMI-Request': '1', Accept: 'application/json' },
        cache: 'no-store'
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const body = await res.json();
      showMessage(body.revoked_at_google ? 'ok' : 'err', body.revoked_at_google
        ? connection.email + ' disconnected and revoked at Google.'
        : connection.email + ' was removed from this computer, but Google did not confirm revocation. Remove access at myaccount.google.com/permissions.');
    } catch (err) {
      showMessage('err', 'Disconnect failed. Try again, or remove access at myaccount.google.com/permissions.');
    }
    load();
  }

  connectBtn.addEventListener('click', (e) => {
    if (connectBtn.getAttribute('aria-disabled') === 'true') e.preventDefault();
  });
  $('#connCheck').addEventListener('click', load);

  readRedirectResult();
  load();
})();

// V2 workspace client: the local findings ledger (statuses) on this app's server. Never talks to Google.
// Every call resolves to null when the ledger is unavailable, so pages keep working without statuses.
(function () {
  'use strict';
  const HEADERS = { 'X-MMI-Request': '1', 'Content-Type': 'application/json' };
  async function call(method, path, body) {
    try {
      const res = await fetch('/api/workspace' + path, { method, headers: HEADERS, cache: 'no-store', body: body ? JSON.stringify(body) : undefined });
      return res.ok ? await res.json() : null;
    } catch (e) { return null; }
  }
  const STATUSES = [['new', 'New'], ['reviewed', 'Reviewed'], ['in_progress', 'In progress'], ['resolved', 'Resolved'], ['dismissed', 'Dismissed']];
  // Optimisation Plan items: same stored values, plan wording (new = Suggested, resolved = Completed, dismissed = Rejected).
  const PLAN_STATUSES = [['new', 'Suggested'], ['accepted', 'Accepted'], ['in_progress', 'In progress'], ['awaiting_validation', 'Awaiting validation'],
    ['on_hold', 'On hold'], ['resolved', 'Completed'], ['dismissed', 'Rejected']];
  const OPEN = { new: 1, reviewed: 1, in_progress: 1, accepted: 1, awaiting_validation: 1, on_hold: 1 };
  // A finding's rule key must not change when only its numbers or money change ("CPA up 40%" = "CPA up 55%").
  // shortcut: strips digits and amounts from a title; give findings an explicit `rule` where wording varies otherwise.
  const ruleOf = (f) => f.rule || String(f.title).toLowerCase().replace(/[^\p{L}\s"'%-]+/gu, '#').replace(/#[#\s]*/g, '#').trim().slice(0, 200);

  window.MMI_WS = {
    STATUSES, PLAN_STATUSES, OPEN, ruleOf,
    checklist: async (customerId) => { const r = await call('GET', '/checklist?customer_id=' + encodeURIComponent(customerId)); return r && r.items; },
    addItems: async (customerId, items) => { const r = await call('POST', '/checklist', { customer_id: customerId, items }); return r && r.items; },
    updateItem: async (id, customerId, change) => { const r = await call('POST', '/checklist/' + encodeURIComponent(id), Object.assign({ customer_id: customerId }, change)); return r && r.item; },
    // sync (optional): { sync_module, sync_clients } resolves that module's New/Reviewed findings not sent now, for those clients.
    record: async (items, sync) => { const r = await call('POST', '/findings', Object.assign({ findings: items }, sync)); return r && r.findings; },
    list: async (customerId) => { const r = await call('GET', '/findings?customer_id=' + encodeURIComponent(customerId)); return r && r.findings; },
    queue: async (exclude) => { const r = await call('GET', '/queue' + (exclude ? '?exclude=' + encodeURIComponent(exclude) : '')); return r && r.clients; },
    // implemented_on: 'YYYY-MM-DD', '' to clear, or undefined to leave as is. The note is kept unless a new one is given.
    setStatus: async (id, customerId, status, note, implementedOn) => {
      const r = await call('POST', '/findings/' + encodeURIComponent(id) + '/status', { customer_id: customerId, status, note: note || '', implemented_on: implementedOn });
      return r && r.finding;
    },
    // <select> bound to one stored finding; calls onSaved(updated) or reverts and reports failure. Plan items pass PLAN_STATUSES.
    statusSelect(stored, onSaved, options) {
      const s = document.createElement('select');
      s.className = 'statussel';
      s.setAttribute('aria-label', 'Status');
      (options || (stored.module === 'plan' ? PLAN_STATUSES : STATUSES)).forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; s.appendChild(o); });
      s.value = stored.status;
      s.addEventListener('change', async () => {
        s.disabled = true;
        const updated = await window.MMI_WS.setStatus(stored.id, stored.customer_id, s.value, stored.note);
        s.disabled = false;
        if (updated) { stored.status = updated.status; if (onSaved) onSaved(updated); }
        else { s.value = stored.status; s.title = 'Could not save the status. Is the app server running?'; }
      });
      return s;
    }
  };
})();

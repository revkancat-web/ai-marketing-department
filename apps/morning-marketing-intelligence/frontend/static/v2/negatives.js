// V2 intent-based negative keyword candidates (Search Term Intelligence). Rules, not AI: each search term gets an intent
// from the client's business profile first, then built-in word patterns. Zero conversions alone never makes a Strong
// Negative. Advisory only: nothing is sent to Google Ads; approved candidates export as a Google Ads Editor CSV.
(function () {
  'use strict';
  const INTENTS = [['purchase', 'High purchase intent'], ['service', 'High service intent'], ['research', 'Commercial research'],
    ['informational', 'Informational'], ['navigational', 'Navigational (brand)'], ['job', 'Job / career'], ['educational', 'Educational / research'],
    ['freebie', 'Freebie / download'], ['diy', 'DIY / repair'], ['irrelevant', 'Irrelevant'], ['competitor', 'Competitor'], ['unclear', 'Unclear']];
  const LABEL = {}; INTENTS.forEach(([k, v]) => { LABEL[k] = v; });
  // What each intent means for a typical lead-generation client; every client can change it in its profile.
  const DEFAULT_POLICY = { purchase: 'keep', service: 'keep', research: 'review', informational: 'review', navigational: 'keep', job: 'negative',
    educational: 'review', freebie: 'review', diy: 'review', irrelevant: 'negative', competitor: 'review', unclear: 'review' };
  // Order matters: the first match wins (a "repair jobs" search is a job search, "how to repair" is DIY).
  const PATTERNS = [
    ['job', /\b(jobs?|careers?|hiring|salary|salaries|wages?|employment|vacanc(?:y|ies)|internships?|resume|recruit\w*)\b/],
    ['diy', /\b(diy|yourself|how to (?:fix|repair|replace|install|clean)|tutorial|manual|troubleshoot\w*)\b/],
    ['freebie', /\bfree\b(?! (?:estimate|quote|consultation|delivery|shipping|installation|inspection|check ?-?up|trial))|\b(?:download|pdf|template|torrent)\b/],
    ['educational', /\b(what is|definition|meaning|courses?|class(?:es)?|degree|certification|training|school|wiki|history of)\b/],
    ['purchase', /\b(buy|prices?|pricing|cost|cheap|deals?|sales?|discounts?|stores?|shops?|order|financ\w*|near me|outlets?|dealers?|showrooms?)\b/],
    ['service', /\b(services?|installation|install|company|companies|contractor|appointment|book(?:ing)?|quote|estimate|emergency|repair)\b/],
    ['research', /\b(best|top|reviews?|vs|versus|compare|comparison|alternatives?|ratings?)\b/],
    ['informational', /\b(how|what|why|when|ideas|tips|guide)\b/]
  ];
  // "Best Buy's" -> "best buy": drop possessives and punctuation so whole-word matching still finds the phrase.
  const norm = (s) => String(s || '').toLowerCase().replace(/['’]s\b/g, '').replace(/[^\p{L}\p{N}&\s-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const contains = (term, phrase) => !!phrase && (' ' + term + ' ').indexOf(' ' + norm(phrase) + ' ') > -1; // whole words only
  const find = (term, list) => (list || []).filter((x) => contains(term, x))[0];

  // -> { intent, reason, trigger, fromProfile, protectedBy }
  function classify(term, profile) {
    const t = norm(term), p = profile || {};
    const out = (intent, reason, trigger, fromProfile) => ({ intent, reason, trigger: trigger || '', fromProfile: !!fromProfile,
      protectedBy: find(t, p.never_exclude) || find(t, p.brand_terms) || '' });
    let m;
    if ((m = find(t, p.brand_terms))) return out('navigational', `contains your brand term "${m}"`, m, true);
    if ((m = find(t, p.competitor_terms))) return out('competitor', `contains competitor "${m}"`, m, true);
    if ((m = find(t, p.excluded_services))) return out('irrelevant', `asks for "${m}", a service the business does not offer`, m, true);
    if ((m = find(t, p.excluded_locations))) return out('irrelevant', `mentions "${m}", outside the service area`, m, true);
    if ((m = find(t, p.irrelevant_terms))) return out('irrelevant', `contains "${m}", marked irrelevant in the profile`, m, true);
    for (const [intent, re] of PATTERNS) {
      const hit = t.match(re);
      if (hit) {
        // A search naming one of the client's own services is about that service unless it is a job/DIY/free/education search.
        if ((intent === 'research' || intent === 'informational') && (m = find(t, p.services))) return out('service', `names your service "${m}"`, m, true);
        return out(intent, `contains "${hit[0].trim()}"`, hit[0].trim(), false);
      }
    }
    if ((m = find(t, p.services))) return out('service', `names your service "${m}"`, m, true);
    return out('unclear', 'no rule matched', '', false);
  }

  const ORDER = ['Strong Negative', 'Review Before Excluding', 'Performance Review', 'Insufficient Data', 'Keep', 'Already Excluded'];
  // rows: parsed search-term rows. ctx: { threshold (min cost), keywords (active keyword texts), num }
  function candidates(rows, profile, ctx) {
    const p = profile || {}, num = ctx.num, thr = ctx.threshold || 0;
    const converting = rows.filter((r) => (num(r.conv) || 0) > 0).map((r) => norm(r.term));
    const keywords = (ctx.keywords || []).map(norm);
    return rows.map((r) => {
      const c = classify(r.term, p), cost = num(r.cost) || 0, clicks = num(r.clicks) || 0, conv = num(r.conv) || 0;
      const policy = c.intent === 'competitor' ? (p.target_competitors ? 'keep' : (p.policy && p.policy.competitor) || 'negative')
        : (p.policy && p.policy[c.intent]) || DEFAULT_POLICY[c.intent];
      let cls, why;
      if (/excluded/i.test(r.termStatus || '')) { cls = 'Already Excluded'; why = 'Already a negative in the account.'; }
      else if (c.protectedBy) { cls = 'Keep'; why = `Protected: contains "${c.protectedBy}" (never exclude / brand).`; }
      else if (conv > 0) { cls = 'Keep'; why = `Converted (${conv}) in this period.`; }
      else if (policy === 'negative') { cls = 'Strong Negative'; why = `${LABEL[c.intent]}: ${c.reason}.`; }
      else if (policy === 'keep') {
        cls = cost > 0 && cost >= thr ? 'Performance Review' : 'Keep';
        why = cls === 'Keep' ? `${LABEL[c.intent]}: relevant (${c.reason}).` : `${LABEL[c.intent]} (${c.reason}) but no conversions on ${cost.toFixed(2)} spend: a performance question, not an irrelevant search.`;
      } else if (clicks < 3 && cost < thr / 2) { cls = 'Insufficient Data'; why = `${LABEL[c.intent]} (${c.reason}); too few clicks to judge.`; }
      else { cls = 'Review Before Excluding'; why = `${LABEL[c.intent]}: ${c.reason}. Could still bring customers; check before excluding.`; }
      // Suggested negative: the triggering word as phrase match when it is safe, else the whole search as exact match.
      const trigger = c.trigger && c.intent !== 'service' && c.intent !== 'purchase' ? norm(c.trigger) : '';
      const clash = trigger && (converting.some((t) => contains(t, trigger)) || keywords.some((k) => contains(k, trigger)) ||
        (p.services || []).some((s) => contains(norm(s), trigger)));
      const phrase = !!trigger && !clash;
      const confidence = cls === 'Strong Negative' ? (c.fromProfile || c.intent === 'job' ? 'High' : 'Medium')
        : cls === 'Insufficient Data' ? 'Low' : cls === 'Keep' || cls === 'Already Excluded' ? '—' : 'Medium';
      return { row: r, term: r.term, intent: c.intent, intentLabel: LABEL[c.intent], cls, why, cost, clicks, conv, cpa: conv ? cost / conv : null,
        negative: phrase ? trigger : norm(r.term), match: phrase ? 'Phrase' : 'Exact', level: phrase ? 'Campaign' : 'Ad group', confidence,
        conflict: clash ? `"${trigger}" also appears in a converting search, an active keyword or one of your services, so only this exact search is suggested.` : '' };
    }).sort((a, b) => ORDER.indexOf(a.cls) - ORDER.indexOf(b.cls) || b.cost - a.cost);
  }
  const MATCH_NOTE = { Phrase: 'Phrase: blocks any search containing these words in this order (campaign level).',
    Exact: 'Exact: blocks only this exact search (ad group level).', Broad: 'Broad: blocks any search containing all these words; use sparingly.' };

  window.MMI_NEG = { classify, candidates, DEFAULT_POLICY, INTENTS, ORDER, MATCH_NOTE, card: null };

  // ------------------------------------------------------------------ page part (needs modules.js helpers)
  if (!window.MMI || !window.MMI.ui) return;
  const { h, table, download, toCsv, money, fmt } = window.MMI.ui;
  const LISTS = [['services', 'Services and products you sell'], ['excluded_services', 'Services you do NOT offer'], ['service_areas', 'Service areas'],
    ['excluded_locations', 'Locations to exclude'], ['brand_terms', 'Brand terms'], ['competitor_terms', 'Competitor names'],
    ['never_exclude', 'Never exclude (protected words)'], ['irrelevant_terms', 'Other irrelevant words']];
  const store = (client) => 'mmi-neg:' + client;
  const loadDecisions = (client) => { try { return JSON.parse(localStorage.getItem(store(client)) || '{}') || {}; } catch (e) { return {}; } };

  // ctx: { client, cid, currency, threshold, period: [from, to] | null, keywords, brand (old control), render }
  window.MMI_NEG.card = function (rows, o, ctx) {
    const WS = window.MMI_WS;
    if (ctx.cid && WS && o.profileFor !== ctx.cid) {
      o.profileFor = ctx.cid; o.profile = null;
      (async () => {
        const r = await fetch('/api/workspace/profile?customer_id=' + ctx.cid, { headers: { 'X-MMI-Request': '1' }, cache: 'no-store' }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
        if (o.profileFor !== ctx.cid) return;
        o.profile = (r && r.profile) || {}; o.profileSaved = r && r.updated_at; ctx.render();
      })();
    }
    const profile = Object.assign({}, ctx.cid ? o.profile || {} : o.profile || {});
    if (!(profile.brand_terms || []).length && ctx.brand) profile.brand_terms = String(ctx.brand).split(',').map((s) => s.trim()).filter(Boolean);
    const list = candidates(rows, profile, { threshold: ctx.threshold, keywords: ctx.keywords, num: window.MMI.num });
    const decisions = o.decisions || (o.decisions = loadDecisions(ctx.client));
    const keep = () => { try { localStorage.setItem(store(ctx.client), JSON.stringify(decisions)); } catch (e) { /* this visit only */ } };
    const idOf = (c) => [c.term, c.row.campaign || '', c.row.adGroup || ''].join('|');
    const counts = {}; window.MMI_NEG.ORDER.forEach((k) => { counts[k] = list.filter((c) => c.cls === k).length; });
    const fCls = o.negClass || 'actionable';
    const ACTIONABLE = ['Strong Negative', 'Review Before Excluding', 'Performance Review'];
    const shown = list.filter((c) => fCls === 'all' || (fCls === 'actionable' ? ACTIONABLE.indexOf(c.cls) > -1 : c.cls === fCls));
    const total = (k) => rows.reduce((s, r) => s + (window.MMI.num(r[k]) || 0), 0);

    const rowsOut = shown.map((c) => {
      const dec = decisions[idOf(c)] || (decisions[idOf(c)] = { status: 'pending', negative: c.negative, match: c.match, note: '' });
      const neg = h('input', { type: 'text', value: dec.negative, maxlength: '80', 'aria-label': 'Negative keyword for ' + c.term, onchange: () => { dec.negative = neg.value.trim() || c.negative; keep(); } });
      const match = h('select', { 'aria-label': 'Match type', onchange: () => { dec.match = match.value; keep(); } }, ['Exact', 'Phrase', 'Broad'].map((m) => h('option', { value: m, text: m })));
      match.value = dec.match;
      const status = h('select', { 'aria-label': 'Decision for ' + c.term, onchange: () => { dec.status = status.value; keep(); } },
        [['pending', 'Pending'], ['approved', 'Approve'], ['rejected', 'Reject']].map(([v, t]) => h('option', { value: v, text: t })));
      status.value = dec.status;
      const note = h('input', { type: 'text', value: dec.note, maxlength: '200', placeholder: 'note', 'aria-label': 'Note for ' + c.term, onchange: () => { dec.note = note.value; keep(); } });
      const actionable = c.cls !== 'Keep' && c.cls !== 'Already Excluded';
      return [h('span', { class: 'pill ' + (c.cls === 'Strong Negative' ? 'critical' : /Review/.test(c.cls) ? 'high' : 'neutral'), text: c.cls }),
        h('strong', { text: c.term }), c.intentLabel, h('span', { class: 'actionsmall', text: c.why + (c.conflict ? ' ' + c.conflict : '') }),
        [c.row.campaign || '—', h('br'), h('small', { text: c.row.adGroup || '' })], c.row.matchType || '—', fmt(window.MMI.num(c.row.impr)), fmt(c.clicks),
        money(c.cost, ctx.currency), fmt(c.conv, 2), money(c.cpa, ctx.currency),
        actionable ? h('div', { class: 'negedit' }, neg, match, h('small', { text: (dec.match === 'Phrase' ? 'Campaign' : dec.match === 'Exact' ? 'Ad group' : 'Campaign') + ' level · ' + window.MMI_NEG.MATCH_NOTE[dec.match] })) : '—',
        actionable ? c.confidence : '—', actionable ? h('div', { class: 'negedit' }, status, note) : '—'];
    });
    const exportApproved = () => {
      const picked = list.filter((c) => (decisions[idOf(c)] || {}).status === 'approved');
      if (!picked.length) { window.alert('Approve at least one candidate first.'); return; }
      const lines = picked.map((c) => { const d = decisions[idOf(c)], campaignLevel = d.match !== 'Exact';
        return [c.row.campaign || '', campaignLevel ? '' : (c.row.adGroup || ''), d.negative, (campaignLevel ? 'Campaign Negative ' : 'Negative ') + d.match]; });
      const seen = {}, unique = lines.filter((l) => { const k = l.join('|').toLowerCase(); return seen[k] ? false : (seen[k] = true); }); // one phrase negative per campaign
      download(new Date().toISOString().slice(0, 10) + '_' + ctx.client.toLowerCase().replace(/[^a-z0-9]+/g, '-') + '_editor_approved-negatives.csv',
        toCsv(['Campaign', 'Ad group', 'Keyword', 'Criterion Type'], unique), 'text/csv');
    };
    const pick = h('select', { 'aria-label': 'Show', onchange: () => { o.negClass = pick.value; ctx.render(); } },
      [['actionable', 'To review (negatives and reviews)'], ['all', 'All search terms']].concat(window.MMI_NEG.ORDER.map((k) => [k, `${k} (${counts[k]})`])).map(([v, t]) => h('option', { value: v, text: t })));
    pick.value = fCls;

    const editor = profileEditor(o, ctx, profile);
    const card = h('section', { class: 'card section' },
      h('div', { class: 'cardhead' }, h('div', null, h('div', { class: 'cardtitle', text: 'Negative keyword candidates (by search intent)' }),
        h('div', { class: 'carddesc', text: `Search terms from ${ctx.period ? ctx.period[0] + ' to ' + ctx.period[1] : 'the loaded file (period not stated)'}: ${fmt(rows.length)} rows, ${fmt(total('clicks'))} clicks, ${money(total('cost'), ctx.currency)} spend, ${fmt(total('conv'), 2)} conversions. ` +
          'Intent comes from the business profile, then built-in word rules. Zero conversions alone never makes a Strong Negative. Nothing is sent to Google Ads.' })),
      h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', text: 'Export approved for Editor', onclick: exportApproved }))),
      h('div', { class: 'ccfilters' }, h('div', { class: 'filterbox' }, h('label', { text: 'Show' }), pick),
        h('span', { class: 'sub', text: window.MMI_NEG.ORDER.map((k) => `${k}: ${counts[k]}`).join(' · ') })),
      table(['Class', 'Search term', 'Intent', 'Why', 'Campaign / ad group', 'Match type', 'Impr.', 'Clicks', 'Cost', 'Conv.', 'CPA', 'Suggested negative', 'Confidence', 'Decision'], rowsOut, 500),
      h('div', { class: 'hint pad', text: 'Decisions are kept in this browser until you export. Live search terms cover Search campaigns only (no Performance Max); Google hides some low-volume terms.' }));
    return [editor, card];
  };

  function profileEditor(o, ctx, profile) {
    const WS = window.MMI_WS, draft = JSON.parse(JSON.stringify(o.profile || profile || {}));
    const fields = LISTS.map(([k, label]) => {
      const ta = h('textarea', { rows: '2', 'aria-label': label, placeholder: 'comma separated', onchange: () => { draft[k] = ta.value.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 300); } });
      ta.value = (draft[k] || []).join(', ');
      return h('label', null, label, ta);
    });
    const comp = h('input', { type: 'checkbox', onchange: () => { draft.target_competitors = comp.checked; } });
    comp.checked = !!draft.target_competitors;
    const policies = window.MMI_NEG.INTENTS.filter(([k]) => k !== 'competitor').map(([k, label]) => {
      const s = h('select', { 'aria-label': label, onchange: () => { draft.policy = Object.assign({}, draft.policy, { [k]: s.value }); } },
        [['keep', 'Keep'], ['review', 'Review'], ['negative', 'Negative']].map(([v, t]) => h('option', { value: v, text: t })));
      s.value = (draft.policy && draft.policy[k]) || window.MMI_NEG.DEFAULT_POLICY[k];
      return h('label', null, label, s);
    });
    const msg = h('span', { class: 'sub', role: 'status', text: ctx.cid ? (o.profileSaved ? 'Saved ' + String(o.profileSaved).slice(0, 10) : o.profile ? 'Not saved yet for this client' : 'Loading…') : 'File-only client: used for this session only (load the client live to save it).' });
    const save = async () => {
      if (!ctx.cid || !WS) { o.profile = draft; ctx.render(); return; }
      msg.textContent = 'Saving…';
      const r = await fetch('/api/workspace/profile', { method: 'POST', headers: { 'X-MMI-Request': '1', 'Content-Type': 'application/json' },
        body: JSON.stringify({ customer_id: ctx.cid, profile: draft }) }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      if (!r) { msg.textContent = 'Could not save (check that no entry is longer than 80 characters).'; return; }
      o.profile = r.profile; o.profileSaved = r.updated_at; ctx.render();
    };
    return h('details', { class: 'card section negprofile', open: o.profileOpen ? true : null, ontoggle: (e) => { o.profileOpen = e.target.open; } },
      h('summary', { class: 'cardtitle', text: 'Business profile for search intent' + (ctx.client ? ' · ' + ctx.client : '') }),
      h('div', { class: 'pad' }, h('div', { class: 'carddesc', text: 'What this client sells and never wants. Saved per client on this computer and used only for this client.' }),
        h('div', { class: 'negfields' }, fields), h('label', { class: 'cmpcheck' }, comp, ' The client bids on competitor names (otherwise competitor searches are negatives)'),
        h('div', { class: 'carddesc', text: 'What to do with each intent:' }), h('div', { class: 'negfields' }, policies),
        h('div', { class: 'actions' }, h('button', { class: 'btn primary', type: 'button', text: 'Save profile', onclick: save }), msg)));
  }
})();

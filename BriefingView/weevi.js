/* Briefing View — helper on the Weevi dashboard (dash.weevi.com).
   When the agent presses "Weevi" on the briefing, this:
     1. checks Weevi is logged into the right brand,
     2. lists every copy of the linked items (delivery + Dine In + meals),
     3. ticks the ones that still need changing,
     4. opens Weevi's own "Make Sold Out In Branch" (or "Make In Stock In
        Branch") window and selects the branch.
   Items: the agent checks and presses APPLY (the extension never does).
   Options & modifiers: applied automatically once Weevi shows exactly the expected window
   (right branch, right options, right action); the result is then checked in Weevi. */
(function () {
  'use strict';
  if (window.__bxwLoaded) return;
  window.__bxwLoaded = true;

  var running = null, panel = null;
  /* ---- test support: step log + Safe test mode (stops before Confirm / Apply) ---- */
  var TEST_DRY = false;
  var beat = Date.now(), itemBeat = Date.now(), agentWait = false;   // 4.45.1 tab health: last sign of life / waiting for an agent on purpose
  function LOG(e, d) { beat = Date.now(); if (!/^span/.test(String(e))) itemBeat = beat; try { if (window.BXLOG) window.BXLOG(e, d); } catch (x) {} }
  function tabSick(why) { try { chrome.runtime.sendMessage({ type: 'tabSick', sys: 'weevi', why: why }, function () { void chrome.runtime.lastError; }); } catch (e) {} }
  function weeviSignedIn() { try { var i = JSON.parse(localStorage.getItem('ss-bk.userinfo')); return !!(i && i.access_token); } catch (e) { return false; } }
  try {
    chrome.storage.local.get(['bxv-test-dryrun'], function (r) { TEST_DRY = !!(r && r['bxv-test-dryrun']); });
    chrome.storage.onChanged.addListener(function (c, a) { if (a === 'local' && c['bxv-test-dryrun']) TEST_DRY = !!c['bxv-test-dryrun'].newValue; });
  } catch (e) {}
  var lastLogged = '';

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  // 4.45.1: accents folded first ("Éclair" = "Eclair", "Bûche" = "Buche"). Before, É / û were cut out, so
  // "Dark Chocolate Éclair" never matched Weevi (Dec 15 BT Broumana: 2 of 4 items "not in Weevi", left ON)
  function fold(s) { s = String(s == null ? '' : s); try { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { return s; } }
  function key(s) {
    return norm(fold(s)).toLowerCase().replace(/[‘’ʼ`´]/g, "'").replace(/'n'/g, ' n ')
      .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  var reportedHk = null;
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function waitFor(fn, ms) {
    var end = Date.now() + (ms || 10000);
    return new Promise(function (res) {
      var t = null, mo = null, busy = false;
      function stop() { clearTimeout(t); if (mo) { mo.disconnect(); mo = null; } }
      function loop() { var v = null; try { v = fn(); } catch (e) { v = null; }
        if (v) { stop(); return res(v); } if (Date.now() > end) { stop(); return res(null); } t = setTimeout(loop, 150); }
      // In a background tab Chrome slows timers down: also check on every page change
      try { mo = new MutationObserver(function () { if (busy) return; busy = true; Promise.resolve().then(function () { busy = false; if (mo) { clearTimeout(t); loop(); } }); });
        mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true }); } catch (e) {}
      loop();
    });
  }

  /* ---------- talk to weevi-page.js (inside the page) ---------- */
  var helperAdded = false, seq = 0, waiting = {};
  function addHelper() {
    if (helperAdded) return; helperAdded = true;
    try {
      var sc = document.createElement('script');
      sc.src = chrome.runtime.getURL('weevi-page.js');
      sc.onload = function () { sc.remove(); };
      (document.head || document.documentElement).appendChild(sc);
    } catch (e) {}
  }
  document.addEventListener('bxw-res', function (ev) {
    var r; try { r = JSON.parse(ev.detail); } catch (e) { return; }
    if (r && waiting[r.id]) { waiting[r.id](r.data); delete waiting[r.id]; }
  });
  function page(cmd, args, ms) {
    var id = 'w' + (++seq);
    return new Promise(function (res) {
      var t = setTimeout(function () { delete waiting[id]; res(null); }, ms || 8000);
      waiting[id] = function (d) { clearTimeout(t); res(d); };
      document.dispatchEvent(new CustomEvent('bxw-cmd', { detail: JSON.stringify({ id: id, cmd: cmd, args: args || {} }) }));
    });
  }
  addHelper();

  /* ---------- panel ---------- */
  function closePanel() { if (panel) { panel.remove(); panel = null; } running = null; page('select', { ids: [] }); }
  function render(task, st) {
    if (TEST_DRY && st.msg && !/^TEST/.test(st.msg)) st.msg = 'TEST MODE · ' + st.msg;
    var sig = (st.status || '') + ' | ' + (st.msg || '');
    if (sig !== lastLogged) { lastLogged = sig; LOG(st.bad || st.msgBad ? 'msg-bad' : 'msg', { branch: task.branchName, brand: String(task.brand || ''), status: st.status, text: st.msg }); }
    if (!panel) { panel = el('aside', 'bxt-panel bxw-panel'); panel.setAttribute('role', 'region'); panel.setAttribute('aria-label', 'Briefing Weevi checklist'); document.body.appendChild(panel); }
    panel.textContent = '';
    var off = task.mode !== 'on';
    var psig = task.mode + '|' + task.branch + '|' + task.what;   // 4.42.0: a new task always opens unfolded
    if (panel._sig !== psig) { panel._sig = psig; panel.classList.remove('bxt-min'); }
    var head = el('div', 'bxt-head ' + (off ? 'bxt-off' : 'bxt-on'));
    var t = el('div', 'bxt-titles');
    t.appendChild(el('div', 'bxt-eyebrow', 'Weevi · ' + (off ? '86 → Sold out' : 'Back in stock')));
    t.appendChild(el('div', 'bxt-title', task.branch + ' · ' + task.what));
    head.appendChild(t);
    var nRows = (st.rows || []).length, nDone = (st.rows || []).filter(function (r) { return r.done; }).length;
    head.appendChild(el('span', 'bxt-count', nRows ? nDone + '/' + nRows : ''));
    var mini = panel.classList.contains('bxt-min');
    var fold = el('button', 'bxt-x bxt-fold', mini ? '▾' : '–'); fold.type = 'button';
    fold.title = mini ? 'Show the list' : 'Fold into a small bar'; fold.setAttribute('aria-label', fold.title); fold.setAttribute('aria-expanded', mini ? 'false' : 'true');
    fold.addEventListener('click', function () { panel.classList.toggle('bxt-min'); render(task, st); });
    head.appendChild(fold);
    var x = el('button', 'bxt-x', '✕'); x.type = 'button'; x.setAttribute('aria-label', 'Close'); x.addEventListener('click', closePanel);
    head.appendChild(x); panel.appendChild(head);

    panel.appendChild(el('div', 'bxt-store' + (st.bad ? ' bxt-bad' : ''), st.status || ('Branch: ' + task.branchName)));
    panel.appendChild(el('div', 'bxt-how', off
      ? 'I tick the items and open "Make Sold Out In Branch" for ' + task.branchName + '. You check it and press APPLY.'
      : 'I tick the items and open "Make In Stock In Branch" for ' + task.branchName + '. You check it and press APPLY.'));
    if (st.msg) panel.appendChild(el('div', 'bxt-msg' + (st.msgBad ? ' bxt-bad' : ''), st.msg));

    var ul = el('ul', 'bxt-list');
    (st.rows || []).forEach(function (r) {
      var li = el('li', 'bxt-item' + (r.done ? ' bxt-done' : ''));
      li.appendChild(el('span', 'bxt-name', r.name));
      if (r.note) li.appendChild(el('span', r.bad ? 'bxt-miss' : 'bxt-note', r.note));
      ul.appendChild(li);
    });
    panel.appendChild(ul);
    if (st.again) {
      var b = el('button', 'bxt-go bxw-again', '↻ Prepare again'); b.type = 'button';
      b.addEventListener('click', function () { prepare(task); });
      panel.appendChild(b);
    }
    var done = (st.rows || []).filter(function (r) { return r.done; }).length;
    // Unhandled-86 alarm: every item sold out (or not on Weevi) = finished on Weevi
    if (!TEST_DRY && task.hk && (st.rows || []).length && !st.again && st.rows.every(function (r) { return r.done || r.bad; }) && reportedHk !== task.id) {
      reportedHk = task.id;
      try { var o = {}; [task.hk].concat(task.hks || []).forEach(function (k) { if (k) o['h|' + (task.mode === 'on' ? 'on' : 'off') + '|weevi|' + k] = Date.now(); }); chrome.storage.local.set(o); } catch (e) {}
    }
    if ((st.rows || []).length || st.allDone) panel.appendChild(el('div', 'bxt-foot', st.allDone ? '✓ All done. You can close this.' : done + ' of ' + (st.rows || []).length + ' done'));
  }

  /* ---------- matching ---------- */
  function branchList(s) { return String(s || '').split(',').map(key).filter(Boolean); }
  function inBranch(s, name) { return branchList(s).indexOf(key(name)) >= 0; }
  // Nightly reset: EVERY published item sold out in this branch / option unavailable in it, whoever closed it
  // (the briefing, an agent by hand, the branch). The branch is found by its links-file name AND its real
  // Weevi name (read from Weevi's Branches list), so a spelling difference never hides it.
  function matchAll(task, all, field, what) {
    var names = [task.branchName].concat(task.altNames || []);
    var ids = all.filter(function (w) {
      return w.published !== false && names.some(function (n) { return inBranch(w[field], n); });
    }).map(function (w) { return w.id; });
    var row = { name: task.branchName + ' · ' + what };
    if (ids.length) row.note = ids.length + ' to turn on'; else { row.done = true; row.note = 'all on ✓'; }
    return { rows: [row], ids: ids };
  }
  function matchItems(task, all) {
    if (task.resetAll) return matchAll(task, all, 'soldOut', 'items');
    var rows = [], ids = [], off = task.mode !== 'on';
    task.items.forEach(function (it) {
      var names = (it.weevi && it.weevi.length ? it.weevi : [it.name]).map(key);
      var copies = all.filter(function (w) {
        if (w.published === false) return false;          // not published on Weevi: not on the menu, never touch it
        var k = key(w.title);
        return names.some(function (n) { return k === n || k === n + ' burger meal' || k === n + ' meal'; });
      });
      var pending = copies.filter(function (w) { return off ? !inBranch(w.soldOut, task.branchName) : inBranch(w.soldOut, task.branchName); });
      pending.forEach(function (w) { if (ids.indexOf(w.id) < 0) ids.push(w.id); });
      var row = { name: it.name, copies: copies.length, pending: pending.map(function (w) { return w.id; }) };
      if (!copies.length) { row.note = 'not in Weevi'; row.bad = true; }
      else if (!pending.length) { row.done = true; row.note = off ? 'already sold out' : 'already in stock'; }
      else row.note = pending.length + (pending.length > 1 ? ' copies' : ' copy');
      rows.push(row);
    });
    return { rows: rows, ids: ids };
  }

  /* Options & modifiers (shared options like "Orange Juice"): unavailable in a branch */
  function matchOptions(task, all) {
    if (task.resetAll) return matchAll(task, all, 'notAvailable', 'options');
    var rows = [], ids = [], off = task.mode !== 'on';
    (task.opts || []).forEach(function (o) {
      var names = (o.weevi && o.weevi.length ? o.weevi : [o.name]).map(key);
      var copies = all.filter(function (w) { return w.published !== false && names.indexOf(key(w.title)) >= 0; });
      var pending = copies.filter(function (w) { return off ? !inBranch(w.notAvailable, task.branchName) : inBranch(w.notAvailable, task.branchName); });
      pending.forEach(function (w) { if (ids.indexOf(w.id) < 0) ids.push(w.id); });
      var row = { name: o.name + ' (option)', copies: copies.length, pending: pending.map(function (w) { return w.id; }) };
      if (!copies.length) { row.note = 'not in Weevi'; row.bad = true; }
      else if (!pending.length) { row.done = true; row.note = off ? 'already unavailable' : 'already available'; }
      else row.note = pending.length > 1 ? pending.length + ' options' : 'to change';
      rows.push(row);
    });
    return { rows: rows, ids: ids };
  }
  var KINDS = {
    products: { hash: '#/products', re: /^#\/products/, match: matchItems, type: 'stockManagment', op: function (off) { return off; },
      what: 'item', doneOff: 'sold out ✓', doneOn: 'in stock ✓', page: 'Items' },
    options: { hash: '#/customoptiontitles', re: /^#\/customoptiontitles/, match: matchOptions, type: 'availability', op: function (off) { return !off; },
      what: 'option', doneOff: 'unavailable ✓', doneOn: 'available ✓', page: 'Options & modifiers' }
  };


  /* ---------- 4.46.0 Weevi FAST turn-off (direct) ----------
     Instead of ticking rows and opening Weevi's window, send Weevi the same request its own page sends
     on APPLY (taken from Weevi's page code, checked live on Dec 16 2026 with no change: 0.3 s):
       items:   POST <api>/api/ekomproducts/SetSoldOutPerBranch?branchId=<id>&soldOut=true&countryId=<c>        [ids]
       options: POST <api>/api/ekomcustomoptiontitles/SetAvailabilityPerBranch?branchId=<id>&available=false&countryId=<c>  [ids]
     Only when the brand's "Weevi fast turn-off" switch is ON, only for turning OFF (not the night job, not
     turning ON). The ids come from Weevi's own server list with the same matching as the normal way
     (published copies only, Dine-In copies included). After the request the server list is read again:
     everything must show sold out / unavailable in this branch. Anything still not done = the normal way. */
  async function weeviApi(path, opt) {
    var base = String(lsGet('ss-bk.theBaseUrl') || '').replace(/\/+$/, ''), info = lsGet('ss-bk.userinfo');
    if (!/^https:\/\/[a-z0-9-]+\.weevi\.com$/i.test(base) || !info || !info.access_token) throw new Error('not signed in');
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var tm = setTimeout(function () { try { ctl && ctl.abort(); } catch (e) {} }, 30000);
    try {
      var h = { Authorization: (info.token_type || 'bearer') + ' ' + info.access_token, Accept: 'application/json, text/plain, */*' };
      if (opt && opt.body) h['Content-Type'] = 'application/json;charset=UTF-8';
      var r = await fetch(base + path, { method: opt && opt.method || 'GET', headers: h, body: opt && opt.body, credentials: 'omit', cache: 'no-store', signal: ctl ? ctl.signal : undefined });
      var txt = await r.text(), j = null; try { j = txt ? JSON.parse(txt) : null; } catch (e) {}
      return { status: r.status, json: j, text: r.status !== 200 ? String(txt || '').replace(/\s+/g, ' ').slice(0, 160) : '' };
    } finally { clearTimeout(tm); }
  }
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }
  async function serverList(K) {
    var country = lsGet('ss-bk.countryId');
    var q = 'take=3000&skip=0&page=1&pageSize=3000';
    var r = await weeviApi(K === KINDS.options ? '/api/ekomcustomoptiontitles/GetAll?' + q
      : '/api/ekomproducts/GetAllByCountry?' + (country ? 'countryId=' + encodeURIComponent(country) + '&' : '') + q);
    var arr = r.json && (Array.isArray(r.json) ? r.json : (r.json.Data || r.json.data));
    if (r.status !== 200 || !Array.isArray(arr)) return null;
    return arr.map(function (x) { return { id: String(x.id), title: String(x.title || ''), published: !!x.isPublished,
      soldOut: String(x.soldOutInBranches || ''), notAvailable: String(x.notAvailableInBranches || '') }; });
  }
  async function directPhase(task, K) {
    if (task.resetAll || TEST_DRY || !(task.auto && task.auto.weeviDirect === true)) return null;
    var bid = parseInt(task.branchId, 10), country = lsGet('ss-bk.countryId');
    if (!(bid > 0) || !country) return null;
    if (task.api && String(lsGet('ss-bk.theBaseUrl') || '').replace(/\/+$/, '') !== String(task.api).replace(/\/+$/, '')) return null;
    var t0 = Date.now();
    try {
      var all = await serverList(K);
      if (!all) { LOG('direct-weevi', { branch: task.branchName, kind: K.what, why: 'could not read Weevi' }); return null; }
      var m = K.match(task, all), was = {};
      m.rows.forEach(function (r) { if (r.pending && r.pending.length) was[r.name] = 1; });
      if (m.ids.length) {
        if (m.ids.length > 120) { LOG('direct-weevi', { branch: task.branchName, kind: K.what, why: 'too many (' + m.ids.length + ')' }); return null; }
        var off = task.mode !== 'on';                  // ON checked live too (Dec 16: in stock 0.3 s, available 0.2 s, no other change)
        var path = K === KINDS.options
          ? '/api/ekomcustomoptiontitles/SetAvailabilityPerBranch?branchId=' + bid + '&available=' + (off ? 'false' : 'true') + '&countryId=' + encodeURIComponent(country)
          : '/api/ekomproducts/SetSoldOutPerBranch?branchId=' + bid + '&soldOut=' + (off ? 'true' : 'false') + '&countryId=' + encodeURIComponent(country);
        var r = await weeviApi(path, { method: 'POST', body: JSON.stringify(m.ids.map(function (x) { return Number(x); })) });
        if (r.status !== 200) { LOG('direct-weevi', { branch: task.branchName, kind: K.what, n: m.ids.length, ok: false, status: r.status }); return null; }
        all = await serverList(K);
        if (!all) return null;
        m = K.match(task, all);
      }
      var left = m.ids.length;
      LOG('direct-weevi', { branch: task.branchName, kind: K.what, ok: !left, left: left, rows: m.rows.length, secs: Math.round((Date.now() - t0) / 100) / 10 });
      if (!left) m.rows.forEach(function (r) { if (r.done && was[r.name]) r.note = (task.mode === 'on' ? K.doneOn : K.doneOff) + ' (fast)'; });
      return left ? null : m.rows;                       // not all done: the normal way does the rest
    } catch (e) { LOG('direct-weevi', { branch: task.branchName, kind: K.what, why: String(e && e.message || e) }); return null; }
  }


  /* ---------- the job ---------- */
  async function prepare(task) {
    var id = task.id;
    var st = { rows: [], status: 'Opening Weevi…' };
    render(task, st);

    var info = null;
    for (var i = 0; i < 20 && !info; i++) { info = await page('info', {}, 1500); if (!info) { helperAdded = false; addHelper(); await sleep(500); } }
    if (running !== id) return;
    if (!info) { render(task, { bad: true, status: '⚠ Weevi did not answer. Reload this page, then press the button on the briefing again.' });
      LOG('page-not-open', { branch: task.branchName, why: 'Weevi page helper did not answer' });
      if (weeviSignedIn() && !TEST_DRY) tabSick('Weevi page did not answer');   // 4.45.1: a new Weevi tab is opened, the job continues there
      return; }
    if (task.api && String(info.api).replace(/\/+$/, '') !== String(task.api).replace(/\/+$/, '')) {
      render(task, { bad: true, status: '⚠ This Weevi is logged into another brand. Log into ' + (task.brand || 'the right brand') + ', then press the button again.' }); return;
    }
    if (info.open) {
      render(task, { bad: true, status: 'A Weevi window is open. Finish it (Apply or Cancel) and I will continue.' });
      var free = null;
      agentWait = true;                                  // waiting for a person on purpose: not a frozen tab
      try { for (var w = 0; w < 600 && running === id; w++) { var inf = await page('info', {}, 1500); if (inf && !inf.open) { free = true; break; } await sleep(1000); } }
      finally { agentWait = false; beat = itemBeat = Date.now(); }
      if (running !== id || !free) return;
    }
    // Items first, then the shared options (modifiers). Rows of a finished part stay on the list.
    var kept = [];
    var parts = [];
    if ((task.items || []).length) parts.push('products');
    if ((task.opts || []).length) parts.push('options');
    for (var pi = 0; pi < parts.length; pi++) {
      var r = await phase(task, KINDS[parts[pi]], kept, pi === parts.length - 1);
      if (running !== id || !r) return;                       // stopped: message already shown
      kept = kept.concat(r);
    }
    var allDone = kept.every(function (x) { return x.done; });
    render(task, { rows: kept, status: 'Branch: ' + task.branchName, allDone: allDone,
      msg: allDone ? (task.mode !== 'on' ? (parts.length > 1 || parts[0] === 'options' ? '✓ Done in ' : '✓ Sold out in ') + task.branchName + '.'
                                         : (parts.length > 1 || parts[0] === 'options' ? '✓ Back on in ' : '✓ Back in stock in ') + task.branchName + '.')
                   : 'Done. Some names are not in Weevi (see the list).', msgBad: !allDone && !kept.some(function (x) { return x.done; }) });
  }

  // One part (products or options). Returns the finished rows, or null when it stopped.
  async function phase(task, K, kept, last) {
    // 4.46.0: fast turn-off first (only when switched on); not all done = the normal way below
    var fast = await directPhase(task, K);
    if (running !== task.id) return null;
    if (fast) { render(task, { status: 'Branch: ' + task.branchName, rows: kept.concat(fast), msg: 'Fast mode: ' + K.what + 's done ✓' }); return fast; }
    LOG('phase', { branch: task.branchName, kind: K.what, mode: task.mode, reset: !!task.resetAll });
    var id = task.id, off = task.mode !== 'on';
    var show = function (extra) { render(task, Object.assign({ status: 'Branch: ' + task.branchName }, extra, { rows: kept.concat(extra.rows || []) })); };
    if (!K.re.test(location.hash)) location.hash = K.hash;
    // wait for the right page AND its own data (the old grid can stay a moment after the page changes)
    var res = null, t0 = Date.now(), lastLoad = null, told = false;
    // 4.42.7: up to 60 s by the clock (a slow answer used to eat the whole wait); one list request at a time
    while (running === id && Date.now() - t0 < 60000) {
      await sleep(300);
      if (!told && Date.now() - t0 > 10000) { told = true; show({ status: 'Waiting for Weevi ' + K.page + ' to load… (Weevi is slow right now)' }); }
      if (!K.re.test(location.hash) || !document.querySelector('.tableGrid tbody tr')) continue;
      // 4.45.1: the first read asks Weevi's server (fresh). The list already in the tab can be old: Dec 16 00:18
      // the DD night job pressed by hand read that old list, saw rotisserie "in stock" and changed nothing.
      var r0 = await page('load', { fresh: !lastLoad }, 32000);
      lastLoad = r0 ? { ok: r0.ok, kind: r0.kind, n: r0.items ? r0.items.length : null, why: r0.why || r0.err } : 'no answer';
      if (r0 && r0.ok && r0.kind === (K === KINDS.options ? 'options' : 'products')) { res = r0; break; }
    }
    if (running !== id) return null;
    if (!res) {
      // tell apart "helper not loaded" from "page did not open"
      var ping = await page('info', {}, 3000);
      if (running !== id) return null;
      LOG('page-not-open', { branch: task.branchName, page: K.page, secs: Math.round((Date.now() - t0) / 1000), hash: location.hash, grid: ping && ping.grid, helper: !!ping, last: lastLoad });
      if (weeviSignedIn() && !TEST_DRY) tabSick('Weevi ' + K.page + ' page did not open');   // 4.45.1: a new Weevi tab is opened, the job continues there
      show({ bad: true, status: !ping
        ? '⚠ The Briefing View helper did not load in this Weevi tab. Close this Weevi tab, reload the extension in chrome://extensions, then press the button again.'
        : '⚠ Weevi ' + K.page + ' page did not open' + (ping.grid ? ' (its list did not load in time). Press the button again.' : '. Are you signed in?') });
      return null;
    }
    var m = K.match(task, res.items);
    if (!m.ids.length) {
      // Not on Weevi (or already done): nothing to change, so a one-row task counts as done here straight away
      if (!TEST_DRY && task.hk && task.hks && task.hks.length === 1 && m.rows.length && m.rows.every(function (r) { return r.bad || r.done; })) {
        try { var o = {}; o['h|' + (task.mode === 'on' ? 'on' : 'off') + '|weevi|' + task.hk] = Date.now(); chrome.storage.local.set(o); } catch (e) {}
      }
      return m.rows;
    }                         // nothing to change here (done / not in Weevi)

    var sel = await page('select', { ids: m.ids });
    if (running !== id) return null;
    if (!sel || sel.found !== m.ids.length) {
      await page('select', { ids: [] });
      show({ rows: m.rows, msg: 'Could not tick all the ' + K.what + 's. Nothing was changed.', msgBad: true, again: true }); return null;
    }
    var op = await page('open', { op: K.op(off), branchId: task.branchId, type: K.type }, 8000);
    if (running !== id) return null;
    var same = op && op.ok && op.type === K.type && op.op === K.op(off) && String(op.branchId) === String(task.branchId) &&
      op.ids.length === m.ids.length && m.ids.every(function (x) { return op.ids.indexOf(x) >= 0; });
    if (!same) {
      await page('cancel'); await page('select', { ids: [] });
      show({ rows: m.rows, msg: 'Weevi did not show the expected window (' + ((op && op.why) || 'different branch or ' + K.what + 's') + '). Nothing was changed.', msgBad: true, again: true });
      return null;
    }

    if (TEST_DRY) {                                   // Safe test mode: the window was right, but never Apply
      LOG('dry-apply', { branch: task.branchName, kind: K.what, n: m.ids.length, mode: task.mode });
      await page('cancel'); await page('select', { ids: [] });
      m.rows.forEach(function (r) { if (!r.bad) { r.done = true; r.note = 'TEST ok · not applied (' + (r.pending ? r.pending.length : m.ids.length) + ')'; } });
      return m.rows;
    }
    // ready: the agent presses Apply
    var apply = await waitFor(function () {
      return Array.prototype.filter.call(document.querySelectorAll('.availabilityModal [ng-click]'), function (e) {
        return /ApplyChangeToBranch/.test(e.getAttribute('ng-click') || '');
      })[0];
    }, 3000);
    if (apply) apply.classList.add('bxw-apply');
    var pressed = false;
    var onClick = function (e) { if (apply && (e.target === apply || apply.contains(e.target))) pressed = true; };
    document.addEventListener('click', onClick, true);
    var label = K === KINDS.options ? (off ? 'Make Unavailable In Branch' : 'Make Available In Branch') : (off ? 'Make Sold Out In Branch' : 'Make In Stock In Branch');
    var au = task.auto || {};
    var autoOk = K === KINDS.options ? au.weeviOpts !== false : au.weeviItems === true;   // set per brand in the editor
    if (autoOk && apply) {
      // everything was checked above, apply it without waiting for the agent
      show({ rows: m.rows, msg: label + ': ' + m.ids.length + ' ' + K.what + (m.ids.length > 1 ? 's' : '') + ', branch ' + op.branchName + '. Applying…' });
      await sleep(400);
      if (running !== id) { document.removeEventListener('click', onClick, true); return null; }
      pressed = true;
      apply.click();
    } else {
      show({ rows: m.rows, msg: '👉 ' + label + ': ' + m.ids.length + ' ' + K.what + (m.ids.length > 1 ? 's' : '') + ' ticked, branch ' + op.branchName +
        '. Press APPLY in the Weevi window. Cancel = nothing changes.' + (!last ? ' Then I do the options.' : '') });
    }

    agentWait = true;
    try { await waitFor(function () { var md = document.querySelector('.availabilityModal'); return running !== id || !md || md.classList.contains('ng-hide'); }, 30 * 60 * 1000); } finally { agentWait = false; beat = itemBeat = Date.now(); }
    document.removeEventListener('click', onClick, true);
    if (apply) apply.classList.remove('bxw-apply');
    if (running !== id) return null;
    if (!pressed) {                                  // Apply by keyboard? Check Weevi itself before saying "cancelled"
      await sleep(1200);
      var chk = await page('load', { fresh: true }, 32000);
      if (running !== id) return null;
      if (chk && chk.ok && chk.fresh && !K.match(task, chk.items).ids.length) pressed = true;
    }
    if (!pressed) {
      await page('select', { ids: [] });
      show({ rows: m.rows, msg: 'Cancelled: nothing was changed. Press "Prepare again" to retry.', msgBad: false, again: true }); return null;
    }

    // check that Weevi really changed them
    // 4.42.7: Weevi refreshes its list by itself after Apply, but when it is slow the old list stayed and we said
    // "could not confirm". Now: quick looks first, then ask Weevi again (fresh) for up to 45 s.
    var ok = false, again = null, v0 = Date.now(), vTold = false;
    for (var k = 0; !ok && running === id && Date.now() - v0 < 45000; k++) {
      await sleep(k ? 1500 : 800);
      if (!vTold && Date.now() - v0 > 8000) { vTold = true; show({ rows: m.rows, msg: 'Checking that Weevi saved it… (Weevi is slow right now)' }); }
      // 4.45.1: always ask Weevi's server. The tab's own list changes on Apply even when Weevi did not save,
      // so "✓" could be shown for a change that never happened.
      again = await page('load', { fresh: true }, 32000);
      if (again && again.ok && again.fresh) { var mm = K.match(task, again.items); ok = !mm.ids.length; if (ok) m = mm; }
    }
    if (running !== id) return null;
    if (ok && Date.now() - v0 > 8000) LOG('verify-slow', { branch: task.branchName, kind: K.what, secs: Math.round((Date.now() - v0) / 1000) });
    if (!ok) {
      LOG('verify-fail', { branch: task.branchName, kind: K.what, secs: Math.round((Date.now() - v0) / 1000), last: again ? { ok: again.ok, kind: again.kind, why: again.why } : 'no answer' });
      var lastM = again && again.ok ? K.match(task, again.items) : m;
      show({ rows: lastM.rows, msg: 'Could not confirm every ' + K.what + ' changed yet. Please check the list in Weevi.', msgBad: true, again: true });
      return null;
    }
    m.rows.forEach(function (r) { if (!r.bad) { r.done = true; r.note = off ? K.doneOff : K.doneOn; } });
    return m.rows;
  }

  /* Nightly reset: for every branch of the brand this Weevi is logged into,
     Items → "Make In Stock In Branch" and Options → "Make Available In Branch". */
  async function prepareAll(task) {
    var id = task.id;
    render(task, { rows: [], status: 'Opening Weevi…' });
    var info = null;
    for (var i = 0; i < 20 && !info; i++) { info = await page('info', {}, 1500); if (!info) { helperAdded = false; addHelper(); await sleep(500); } }
    if (running !== id) return;
    if (!info) { render(task, { bad: true, status: '⚠ Weevi did not answer. Reload this page and try again.' }); return; }
    var api = String(info.api || '').replace(/\/+$/, '');
    var g = (task.groups || []).filter(function (x) { return String(x.api).replace(/\/+$/, '') === api; })[0];
    if (!g) {
      render(task, { bad: true, status: '⚠ This Weevi is logged into a brand that is not in this job (' + (task.groups || []).map(function (x) { return x.brand; }).join(', ') + '). Nothing was changed.' });
      return;
    }
    if (info.open) { await page('cancel'); await sleep(500); }
    // the branches' real names in Weevi (the sold-out lists use them), from Weevi's own Branches page
    var titles = {};
    try {
      location.hash = '#/branches?type=locations';
      var bl = await spanWaitList(false);
      if (bl && bl.rows) bl.rows.forEach(function (x) { titles[String(x.id)] = x.title; });
    } catch (e) {}
    if (running !== id) return;
    LOG('nightly-start', { brand: g.brand, branches: g.branches.map(function (x) { return x.branchName + (titles[String(x.branchId)] && key(titles[String(x.branchId)]) !== key(x.branchName) ? ' = ' + titles[String(x.branchId)] : ''); }), named: Object.keys(titles).length });
    var kept = [], failed = [];
    function subOf(br) {
      var real = titles[String(br.branchId)];
      return { id: id, resetAll: true, mode: 'on', branch: g.brand, what: 'Everything back ON', branchId: br.branchId, branchName: br.branchName,
        altNames: real && key(real) !== key(br.branchName) ? [real] : [], auto: { weeviItems: true, weeviOpts: true }, items: [], opts: [] };
    }
    // Items of every branch first (staying on the Items page = fast), then the options of every branch.
    // Then Weevi is read again: anything still sold out / unavailable gets one more round.
    var parts = [KINDS.products, KINDS.options];
    for (var round = 1; round <= 2; round++) {
      failed = [];
      for (var p = 0; p < parts.length; p++) {
        for (var b = 0; b < g.branches.length; b++) {
          if (running !== id) return;
          var br = g.branches[b];
          await curBeat('nightly ' + (p ? 'options' : 'items') + ' · ' + br.branchName);
          var r = await phase(subOf(br), parts[p], round === 1 ? kept : [], false);
          if (running !== id) return;
          if (r) { if (round === 1) kept = kept.concat(r); }
          else { failed.push(br.branchName + ' ' + (p ? 'options' : 'items')); if (round === 1) kept.push({ name: br.branchName + ' · ' + (p ? 'options' : 'items'), note: 'failed, check it', bad: true }); await page('cancel'); await page('select', { ids: [] }); }
        }
      }
      // the check: what is still off in these branches?
      var left = [];
      for (var q = 0; q < parts.length; q++) {
        if (!parts[q].re.test(location.hash)) location.hash = parts[q].hash;
        var ld = null;
        for (var t2 = 0; t2 < 40 && running === id && !ld; t2++) {
          await sleep(300);
          if (!parts[q].re.test(location.hash) || !document.querySelector('.tableGrid tbody tr')) continue;
          var r1 = await page('load', { fresh: true }, 30000);   // 4.45.1: the night check reads Weevi's server, not the tab's old list
          if (r1 && r1.ok && r1.fresh && r1.kind === (q ? 'options' : 'products')) ld = r1;
        }
        if (running !== id) return;
        if (!ld) { left.push((q ? 'options' : 'items') + ': Weevi list did not load'); continue; }
        g.branches.forEach(function (br) {
          var n = parts[q].match(subOf(br), ld.items).ids.length;
          if (n) left.push(br.branchName + ' ' + (q ? 'options' : 'items') + ' ' + n);
        });
      }
      LOG('nightly-check', { brand: g.brand, round: round, left: left });
      if (!left.length) { failed = []; break; }
      failed = left;
    }
    var res = { at: Date.now(), brand: g.brand, ok: !failed.length, failed: failed };
    LOG('nightly-done', { brand: g.brand, failed: failed, rows: kept.map(function (r) { return r.name + ': ' + (r.note || ''); }).slice(0, 40) });
    try {
      chrome.storage.local.set({ 'bxv-nightly-last': res });
      if (!failed.length && !TEST_DRY) chrome.storage.local.get(['bxv-nightly-day'], function (r) {   // tell the briefing: no retry needed tonight
        var L = r && r['bxv-nightly-day'];
        if (L && typeof L === 'object') { L.ok = true; chrome.storage.local.set({ 'bxv-nightly-day': L }); }
      });
    } catch (e) {}
    render(task, { rows: kept, status: g.brand + ' · ' + g.branches.length + ' branches', allDone: !failed.length,
      msg: failed.length ? 'Done, but these did not finish: ' + failed.join(', ') + '. Check them in Weevi.' : '✓ Everything is back ON in every ' + g.brand + ' branch.',
      msgBad: !!failed.length });
  }

  /* Automatic jobs (auto turn off/on, auto-fix, the nightly) are written down in "bxv-cur-weevi" before they
     start and removed when they end. Chrome crashed or the tab reloaded in the middle? When the Weevi tab
     is back, the job is done again first (it only changes what is still pending), then the delivery times.
     Jobs started by an agent's button are not resumed (the agent may have cancelled on purpose). */
  var CUR = 'bxv-cur-weevi', curRec = null;
  // a job saved before the last 00:10 is never redone after it (the nightly turned everything back ON)
  function cutAt() { var d = new Date(), c = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 10, 0, 0); if (d < c) c.setDate(c.getDate() - 1); return c.getTime(); }
  function curFresh(c) { return !!(c && c.task && (c.at || 0) >= cutAt() && Date.now() - (c.beat || c.at || 0) < (c.task.resetAll ? 20 : 10) * 60000 && (c.tries || 0) < 3); }
  async function curBeat(step) {
    if (!curRec) return;
    curRec.beat = Date.now(); if (step) curRec.step = step;
    var o = {}; o[CUR] = curRec; await sset(o);
  }
  function curClear(id) {
    if (curRec && curRec.task.id === id) { curRec = null; try { chrome.storage.local.remove(CUR); } catch (e) {} }
  }
  function run(task) {
    if (!task || !task.id || task.id === running) return;
    if (itemReset && running && task.resetAll) { LOG('task-skip', { why: 'the nightly is already running here' }); return; }
    running = task.id;
    if (task.quiet || task.resetAll) {
      curRec = { task: task, at: Date.now(), beat: Date.now(), tries: task.__tries || 0, step: 'start' };
      var co = {}; co[CUR] = curRec; try { chrome.storage.local.set(co); } catch (e) {}
    }
    LOG('task', { id: task.id, branch: task.branchName || task.branch, mode: task.mode, reset: !!task.resetAll, items: (task.items || []).map(function (x) { return x.name; }).slice(0, 15), opts: (task.opts || []).map(function (x) { return x.name; }).slice(0, 15), test: TEST_DRY });
    itemBusy = true; itemSince = Date.now(); itemReset = !!task.resetAll;
    // a delivery-time change in progress finishes first: both use this tab. It stops before its next branch
    // (itemBusy); at most 4 min of waiting, then the items job goes anyway.
    Promise.race([Promise.resolve(spanBusy), sleep(240000)]).then(function () {
      itemSince = Date.now();
      return task.resetAll ? prepareAll(task) : prepare(task);
    })
      .catch(function (e) { LOG('error', { where: 'item', msg: String(e && e.message || e) }); })
      .then(function () { if (running === task.id) curClear(task.id); curPending = null; itemBusy = false; itemReset = false; setTimeout(spanKick, 1500); });
  }

  /* ---------- Delivery time sync (briefing "Time Given" → Weevi branch "Delivery Span") ----------
     Jobs come from the briefing through chrome.storage.local "bxv-span-jobs" (one per branch, latest wins).
     want = minutes, or "normal" = back to the time the branch had before the briefing changed it. */
  var curPending = null;                                     // a written-down job found when this tab loaded (until it is redone)
  try { chrome.storage.local.get(['bxv-cur-weevi'], function (r) { curPending = r && r['bxv-cur-weevi'] || null; }); } catch (e) {}
  var itemReset = false;                                     // the running items job is the nightly "everything back ON"
  var itemBusy = false, spanBusy = null, spanNote = null, spanSkipped = {};
  var SPAN_JOBS = 'bxv-span-jobs';
  /* 4.60.0: delivery times are done by timing.js (the new engine, exact values only). This file only runs the
     queue (one Weevi tab at a time, items jobs first) and hands each job to it. */
  function sget(keys) { return new Promise(function (res) { try { chrome.storage.local.get(keys, function (r) { res(r || {}); }); } catch (e) { res({}); } }); }
  function sset(o) { return new Promise(function (res) { try { chrome.storage.local.set(o, function () { res(); }); } catch (e) { res(); } }); }
  function showSpan(text, bad) {
    if (!spanNote) { spanNote = el('div', 'bxt-panel bxw-span'); spanNote.setAttribute('role', 'status'); document.body.appendChild(spanNote); }
    spanNote.textContent = text; spanNote.classList.toggle('bxt-bad', !!bad);
    clearTimeout(spanNote._t); spanNote._t = setTimeout(function () { if (spanNote) { spanNote.remove(); spanNote = null; } }, bad ? 60000 : 12000);
  }
  function hm(min) { min = Number(min); return { d: Math.floor(min / 1440), h: Math.floor((min % 1440) / 60), m: min % 60 }; }
  async function spanWaitList(refresh) {
    for (var t = 0; t < 40; t++) {
      if (/^#\/branches/.test(location.hash) && document.querySelector('.tableGrid tbody tr')) {
        var r = await page('spanList', { refresh: !!refresh }, 20000);
        if (r && r.ok) return r;
      }
      await sleep(500);
    }
    return null;
  }
  var waitSaid = {}, spanSince = 0, itemSince = 0;
  function spanWait(why, d) {                                // every wait is written to the step log (once a minute per reason)
    var now = Date.now(); if (waitSaid[why] && now - waitSaid[why] < 60000) return;
    waitSaid[why] = now; var o = { why: why }; if (d) for (var x in d) o[x] = d[x]; LOG('span-wait', o);
  }
  function spanKick() {
    var now = Date.now();
    // never stay stuck. 4.42.8: spanSince is renewed at every branch, and one branch may take up to ~7 min when Weevi
    // is slow (save 60 s + 8 server reads of up to 30 s): 4 min counted from the start of the whole run used to start a
    // SECOND run in this same tab while the first was still typing in the branch form (the lock belongs to the tab)
    if (spanBusy && now - spanSince > 480000) { LOG('span-stuck', { secs: Math.round((now - spanSince) / 1000) }); spanBusy = null; }
    if (!itemBusy && curFresh(curPending)) return spanWait('an items job from before a reload is being finished first', { step: curPending.step });
    if (itemBusy && itemReset && now - itemSince < 30 * 60000) return spanWait('the nightly "everything back ON" is running in this tab', { secs: Math.round((now - itemSince) / 1000) });
    if (itemBusy && !itemReset && now - itemSince < 300000) return spanWait('an items job is running in this tab', { secs: Math.round((now - itemSince) / 1000) });
    if (itemBusy) spanWait('an items job has waited over 5 min (for a hand tick?): delivery times go ahead');
    if (spanBusy) return;
    spanSince = now;
    var me = spanBusy = spanRun().catch(function (e) { LOG('error', { where: 'span', msg: String(e && e.message || e) }); })
      .then(function () { if (spanBusy === me) spanBusy = null; });
  }
  /* Every Weevi tab on this PC sees the jobs. Only one may do them at a time, or the
     "Add/Remove time" minutes would be added twice: a lock in chrome.storage, renewed per job. */
  // 4.48.1: the lock belongs to the TAB, not to the page load. Dec 16 13:03 the BT Weevi tab reloaded in the middle
  // of Badaro; the reloaded page had a new id and waited 8 min for its own old lock (Badaro late 13:03 -> 13:11).
  var SPAN_LOCK = 'bxv-span-lock', LOCK_ID = (function () {
    var id = null; try { id = sessionStorage.getItem('bxv-lock-id'); } catch (e) {}
    if (!id) { id = 'w' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); try { sessionStorage.setItem('bxv-lock-id', id); } catch (e) {} }
    return id;
  })();
  async function takeLock() {
    var r = await sget([SPAN_LOCK]), L = r[SPAN_LOCK], now = Date.now();
    if (L && L.id !== LOCK_ID && L.until > now) return false;
    var o = {}; o[SPAN_LOCK] = { id: LOCK_ID, until: now + 480000 }; await sset(o);   // 4.42.8: as long as one slow branch can take (was 3 min)
    await sleep(300);                                        // two tabs at the same moment: the last write wins
    var r2 = await sget([SPAN_LOCK]);
    return !!(r2[SPAN_LOCK] && r2[SPAN_LOCK].id === LOCK_ID);
  }
  async function dropLock() {
    var r = await sget([SPAN_LOCK]);
    if (r[SPAN_LOCK] && r[SPAN_LOCK].id === LOCK_ID) await new Promise(function (res) { try { chrome.storage.local.remove(SPAN_LOCK, function () { res(); }); } catch (e) { res(); } });
  }
  async function spanRun() {
    var r = await sget([SPAN_JOBS]); var jobs = r[SPAN_JOBS] || {};
    var keys = Object.keys(jobs); if (!keys.length) return;
    var info = await page('info', {}, 3000);
    if (!info) { helperAdded = false; addHelper(); await sleep(800); info = await page('info', {}, 3000); }
    if (!info) return spanWait('the Weevi page helper does not answer (refresh Weevi)', { jobs: keys.length });
    var api = String(info.api || '').replace(/\/+$/, '');
    var mine = keys.filter(function (k) { return String(jobs[k].api).replace(/\/+$/, '') === api; })
      .sort(function (a, b) { return (jobs[a].at || 0) - (jobs[b].at || 0); });
    keys.forEach(function (k) { if (mine.indexOf(k) < 0 && !spanSkipped[k]) { spanSkipped[k] = 1; LOG('span-skip', { branch: jobs[k].branchName, why: 'Weevi here is logged into another brand' }); } });
    if (!mine.length) return;
    if (!info.api) return spanWait('Weevi is not logged in here', { jobs: mine.length });
    if (info.open) return spanWait('an items window is open in Weevi', { jobs: mine.length });   // try again later
    if (!(await takeLock())) return spanWait('another Weevi tab on this PC is doing the delivery times', { jobs: mine.length });
    var back = location.hash;
    try {
      for (var i = 0; i < mine.length; i++) {
        if (itemBusy && (itemReset || Date.now() - itemSince < 300000)) break;  // an 86 job / the nightly arrived: it goes first
        if (!(await takeLock())) break;                          // renew the lock for this job
        if (!window.__bxTiming) { spanWait('timing.js is not loaded (reload the extension)'); break; }
        if (!window.__bxTiming.due(mine[i], jobs[mine[i]])) continue;   // its next look is not due yet
        spanSince = Date.now();                                  // heartbeat: this run is alive (see spanKick)
        await window.__bxTiming.run(mine[i], jobs[mine[i]]);
      }
    } finally { await dropLock(); }
    if (!itemBusy && back && !/^#\/branches/.test(back)) location.hash = back;
  }
  // Every delivery-time result, for the self-check and the Health panel (last 80): ok = Weevi already right, fixed, fail
  async function spanReport(job, kind, text) {
    try {
      var r = await sget(['bxv-span-report']); var L = Array.isArray(r['bxv-span-report']) ? r['bxv-span-report'] : [];
      L.push({ at: Date.now(), branch: String(job.branchName || ''), brand: String(job.brand || ''), want: String(job.want || ''), kind: kind, text: String(text || '').slice(0, 120), verify: !!job.verify });
      if (L.length > 80) L = L.slice(L.length - 80);
      await sset({ 'bxv-span-report': L });
    } catch (e) {}
  }
  // Main zone of each RD branch and its normal time (Mohammad's list, Dec 11 2026) — the proof zone.
  // 4.40.11: DD and BT too (Mohammad's list, Dec 12 2026). Keyed per brand: each brand is its own Weevi account.
  function wTitle(o, what, branch) {   // 4.42.0 notification titles: Brand · What · Branch
    var b = String(o && (o.brand || o.api || o.k) || ''), k = /(^rd|roadster)/i.test(b) ? 'RD' : /(^dd|deek)/i.test(b) ? 'DD' : /(^bt|bartartine)/i.test(b) ? 'BT' : '';
    return (k ? k + ' · ' : 'Weevi · ') + what + ' · ' + String(branch || '').replace(/^(rd|dd|bt)\s+/i, '');
  }
  var ZONE_MAIN = {
    rd: { 686: ['Dekwaneh', 35], 764: ['Ein El Mreisseh', 35], 842: ['Antelias', 35], 904: ['Broumana', 35],
          928: ['Batroun', 35], 969: ['Dam w Farez', 35], 871: ['Jounieh', 35], 962: ['Biyada', 45] },
    dd: { 669: ['Hamra', 40], 591: ['Achrafieh', 40], 747: ['Antelias', 40], 1276: ['Kaslik', 40] },
    bt: { 1599: ['Badaro', 40], 1287: ['Hazmieh', 50], 1227: ['Dbayeh', 40], 1289: ['Broumana', 35], 1149: ['Wata El Msaytbeh', 50] } };   // live Weevi Dec 12: 56 of 60 Dunes zones at 50, branch normal 50, not Busy
  function zoneMain(job) {
    var b = String(job.brand || ''), k = /^(rd|roadster)/i.test(b) ? 'rd' : /^(dd|deek)/i.test(b) ? 'dd' : /^(bt|bartartine)/i.test(b) ? 'bt' : '';
    if (!k) return null;
    var z = job.zone;                                        // 4.41.0: from the links file (links editor) first
    if (z && typeof z === 'object' && String(z.name || '').trim() && Number(z.base) > 0) return [String(z.name).trim(), Number(z.base)];
    return ZONE_MAIN[k][Number(job.branchId)] || null;
  }
  // what timing.js needs from this file (same content-script world; Weevi's page cannot see it)
  window.__bxwBridge = {
    page: page, weeviApi: weeviApi, lsGet: lsGet, LOG: LOG, sget: sget, sset: sset, sleep: sleep, showSpan: showSpan, hm: hm,
    wTitle: wTitle, spanReport: spanReport, spanWaitList: spanWaitList, zoneMain: zoneMain, heartbeat: function () { spanSince = Date.now(); },
    dry: function () { return TEST_DRY; }, itemWaiting: function () { return itemBusy && (itemReset || Date.now() - itemSince < 300000); }
  };
  try {
    chrome.storage.onChanged.addListener(function (c, a) {
      if (a !== 'local') return;
      if (c['bxv-cur-weevi'] && !c['bxv-cur-weevi'].newValue) curPending = null;   // the written-down job ended (any tab)
      if (c[SPAN_JOBS]) setTimeout(spanKick, 500);
    });
  } catch (e) {}
  setInterval(spanKick, 60000);

  /* Branches page: show each branch's Weevi ID (display only) so it can be typed into the Toters Links Editor.
     Weevi never shows it; it is only inside the row's own Edit link. Re-added when Weevi redraws the list. */
  function showBranchIds() {
    if (!/^#\/branches/.test(location.hash)) return;
    Array.prototype.forEach.call(document.querySelectorAll('a[onclick*="OpenBranchEditSlider"]'), function (a) {
      var m = /OpenBranchEditSlider\(\s*["']branch["']\s*,\s*(\d+)\s*\)/.exec(a.getAttribute('onclick') || '');
      if (!m) return;
      var nx = a.nextElementSibling;
      if (nx && nx.classList.contains('bxw-id')) return;
      var tag = document.createElement('span'); tag.className = 'bxw-id'; tag.textContent = 'ID ' + m[1];
      tag.title = 'Weevi branch ID (shown by Briefing View, for the Toters Links Editor)';
      a.insertAdjacentElement('afterend', tag);
    });
  }
  setInterval(function () { try { showBranchIds(); } catch (e) {} }, 1500);
  setTimeout(spanKick, 4000);

  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (msg && msg.type === 'bxvPing') {                    // 4.45.1 tab health check from the extension
        try { sendResponse({ ok: true, sys: 'weevi', busy: !!(itemBusy || spanBusy), items: !!itemBusy, wait: agentWait, beat: itemBusy ? itemBeat : beat, signedIn: weeviSignedIn(), task: running }); } catch (e) {}
        return;
      }
      if (!msg || (msg.type !== 'weeviTask' && msg.type !== 'weeviSpanPoke')) return;   // other messages (the checker's bxvScan) are answered by their own script
      if (msg.type === 'weeviTask') run(msg.task);
      if (msg.type === 'weeviSpanPoke') { LOG('span-poke', { busy: !!spanBusy, item: !!itemBusy }); setTimeout(spanKick, 300); }
      try { sendResponse({ ok: true }); } catch (e) { /* sender gone */ }   // answer, so Briefing View does not reload this tab
    });
    chrome.runtime.sendMessage({ type: 'weeviHello' }, function (r) {
      void chrome.runtime.lastError;
      if (r && r.task) { run(r.task); return; }
      sget([CUR]).then(function (c) {
        var rec = c[CUR];
        if (!curFresh(rec)) { curPending = null; if (rec) try { chrome.storage.local.remove(CUR); } catch (e) {} return; }
        var t = rec.task; t.__tries = (rec.tries || 0) + 1;
        LOG('task-resume', { branch: t.branchName || t.branch, mode: t.mode, reset: !!t.resetAll, step: rec.step, try: t.__tries });
        curPending = null; running = null;
        setTimeout(function () { run(t); }, 2500);                // let Weevi finish loading
      });
    });
  } catch (e) {}
})();

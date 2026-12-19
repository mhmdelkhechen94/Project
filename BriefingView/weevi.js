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


  /* ---------- 4.46.0 Weevi FAST delivery time (direct save) ----------
     Weevi's Location Settings SAVE sends the whole branch record back to Weevi:
       GET  <api>/api/branches/getbyid?id=<branch>&countryId=<c>        (what the form opens with)
       POST <api>/api/branches/UpdateBranch?submissionType=saveAndGoBack  (the record, with the form's changes)
     (taken from Weevi's page code, Dec 16 2026). Here the record is read fresh, ONLY Busy (isRush), the Busy
     minutes (rushDeliverySpan), the delivery span when it must be reset, and "Add/Remove time for all related
     zones" (deliverySpanChanges) are changed, exactly like the form, and it is sent back. "Paused" (isBusy) and
     every other setting are sent back as they were.
     Safety: right after, the record is read again and EVERY field is compared with before. Anything changed
     that should not have = the original record is sent back at once, fast delivery time is switched off on
     this PC (back to the normal way) and the manager gets an alert. Only when "Weevi fast delivery time" is ON
     for the brand. The zones proof (Weevi's server must show the new zone time) runs after, as always. */
  var FAST_SPAN_OFF = 'bxv-fast-span-off', fastBad = {};
  /* 4.51.0: the "switched off after a bad save" flags (fast delivery time, exact zone times) are kept PER BRAND
     (per Weevi account). Before, one flag served every brand on the PC: a bad save on RD stopped DD too, and any
     job of a brand whose switch was OFF cleared the flag for every brand, so a brand that had just been stopped for
     safety was switched straight back on. A flag in the old single format ({ at, branch, ... }) is still honoured
     for every brand, and cleared like before. */
  function flagBrand(job) { return String(job && job.api || '').replace(/\/+$/, '') || String(job && job.brand || ''); }
  async function flagOn(name, job) {
    var v = (await sget([name]))[name];
    if (!v || typeof v !== 'object') return false;
    if (typeof v.at === 'number') return true;                       // old single flag: every brand
    return !!v[flagBrand(job)];
  }
  async function flagSet(name, job, info) {
    var v = (await sget([name]))[name];
    if (!v || typeof v !== 'object' || typeof v.at === 'number') v = {};
    v[flagBrand(job)] = info; var o = {}; o[name] = v; await sset(o);
  }
  async function flagClear(name, job) {
    var v = (await sget([name]))[name];
    if (!v || typeof v !== 'object') return;
    if (typeof v.at === 'number') { try { chrome.storage.local.remove(name); } catch (e) {} return; }
    var b = flagBrand(job); if (!v[b]) return;
    delete v[b]; var o = {}; o[name] = v; await sset(o);
  }
  var SPAN_FIELDS = ['isRush', 'rushDeliverySpan', 'deliverySpan', 'deliverySpanChanges'];
  /* 4.48.1 (logs Dec 16 13:09 / 13:11): Weevi's form sends the branch picture as TEXT (the uploader's value,
     e.g. "[]"), not as a list. Sent as a list, Weevi stored a fake picture named "[]" (Badaro, Level Two) and the
     safety check put the save back. The map pin gets a new id on EVERY save (the normal form too: MDC, Dunes,
     Broumana all have fresh pin ids, same place), so pins are compared by place, not by id. */
  function formBody(b) {
    b.positions = b.BranchPositions; b.enableUploader = true; b.digitalMenuURL = '';
    b.imgSrc = (b.imgSrc == null || typeof b.imgSrc === 'string') ? b.imgSrc : JSON.stringify(b.imgSrc);
    return b;
  }
  function pics(v) {
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return [v]; } }
    return (Array.isArray(v) ? v : v == null ? [] : [v]).map(function (x) { return x && typeof x === 'object' ? String(x.name || '') : String(x); }).sort();
  }
  function pins(v) {
    return (Array.isArray(v) ? v : []).map(function (x) { return x ? Number(x.lat).toFixed(6) + ',' + Number(x.lng).toFixed(6) : ''; }).sort();
  }
  function sameKey(k, a, b) {
    if (k === 'BranchPositions') return JSON.stringify(pins(a)) === JSON.stringify(pins(b));
    if (k === 'imgSrc') return JSON.stringify(pics(a)) === JSON.stringify(pics(b));
    return JSON.stringify(a) === JSON.stringify(b);
  }
  async function fastSpanSave(job, p) {
    var bid = parseInt(job.branchId, 10), country = lsGet('ss-bk.countryId');
    if (!(bid > 0) || !country) return { ok: false, why: 'no branch / country' };
    var g0 = await weeviApi('/api/branches/getbyid?id=' + bid + '&countryId=' + encodeURIComponent(country));
    var B0 = g0.json && g0.json.model;
    if (g0.status !== 200 || !B0 || Number(B0.id) !== bid) return { ok: false, why: 'could not read the branch (' + g0.status + ')' };
    var body = JSON.parse(JSON.stringify(B0));
    body.isRush = !!p.busy;
    if (p.busy) body.rushDeliverySpan = p.rush;
    if (p.span != null) body.deliverySpan = p.span;
    body.deliverySpanChanges = p.changes ? String(p.changes) : '';
    formBody(body);                                                                 // what the form adds
    var t0 = Date.now();
    var r = await weeviApi('/api/branches/UpdateBranch?submissionType=saveAndGoBack', { method: 'POST', body: JSON.stringify(body) });
    if (r.status !== 200) return { ok: false, answered: true, why: 'Weevi answered ' + r.status + (r.text ? ': ' + r.text : '') };
    var g1 = await weeviApi('/api/branches/getbyid?id=' + bid + '&countryId=' + encodeURIComponent(country));
    var B1 = g1.json && g1.json.model;
    if (!B1) return { ok: true, unchecked: true, secs: (Date.now() - t0) / 1000 };   // saved; the zones proof decides
    var bad = Object.keys(Object.assign({}, B0, B1)).filter(function (k) {
      if (SPAN_FIELDS.indexOf(k) >= 0 || /^date|modified|timingdisplay|rush/i.test(k)) return false;   // fields that follow the change
      return sameKey(k, B0[k], B1[k]) ? false : true;
    });
    if (bad.length) {
      var back = JSON.parse(JSON.stringify(B0)); formBody(back); back.deliverySpanChanges = '';
      var rb = await weeviApi('/api/branches/UpdateBranch?submissionType=saveAndGoBack', { method: 'POST', body: JSON.stringify(back) });
      await flagSet(FAST_SPAN_OFF, job, { at: Date.now(), branch: job.branchName, fields: bad.slice(0, 12) });
      LOG('fast-span-restore', { branch: job.branchName, changed: bad.slice(0, 12), restored: rb.status });
      try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', sticky: true, title: wTitle(job, 'Fast delivery time switched off', job.branchName),
        message: 'Weevi changed other settings too (' + bad.slice(0, 4).join(', ') + '). They were put back and this PC uses the normal way again. Please check the branch in Weevi.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
      return { ok: false, answered: true, restored: true, why: 'other settings changed: put back' };
    }
    return { ok: true, secs: Math.round((Date.now() - t0) / 100) / 10, busy: !!B1.isRush, rush: B1.rushDeliverySpan, span: B1.deliverySpan };
  }

  /* ---------- 4.50.0 EXACT zone times (the final fix for slow Weevi) ----------
     Weevi's Location Settings form only "adds / removes minutes" for all zones of a branch. When Weevi is slow
     (SAVEs seen 7-22 min late, Dec 16-18) a change sent again landed twice and zones ran away (-55 / 125 min).
     Here nothing is ever added: each city zone is a record of its own in Weevi (Delivery zones screen, its own
     Delivery Span), and each one is SET to its exact time = its normal time + the Busy minutes. Busy itself is
     set (on/off + minutes), never added. Sending the same thing twice gives the same result, so a slow Weevi can
     only make a change late, never wrong. A zone's normal time is learned from Weevi when the branch is normal
     (Busy off, main zone = its normal), so a manager's change in Weevi at normal time is kept.
     Safety, like fast mode: every zone record is read again after its save and EVERY field compared; anything
     else changed = the zone is put back, exact zone times stop on this PC, the normal way takes over, and an alert
     is shown. Only when "Weevi exact zone times" is ON for the brand in the links editor. */
  /* 4.52.0 (logs Dec 19, 18:25 DD Achrafieh / 16:57 BT Dunes): ONE zone save that Weevi changed a little (it wrote
     the zone title into publicName_3; our save had dropped a zone picture) switched the WHOLE brand back to the old
     "add / remove minutes" way for the rest of the night, and that way ran away again: DD Achrafieh -10, Jounieh
     0 / 120 / 25, BT Hazmieh 25, Broumana 5. Now exact zone times are the ONLY way for every brand, always: no switch,
     no stored flag and no failure can bring the old way back. A zone that cannot be saved safely is left alone
     (alert with the time to type by hand) and every other zone is still set. */
  function exactMode(job) { return !TEST_DRY; }
  var EXACT_OFF = 'bxv-exact-off', ZONE_NORMALS = 'bxv-zone-normals', exactAt = {}, exactBad = {}, exactTold = {};
  var EXACT_BAD_MS = 30 * 60000;                            // 4.51.0: after Weevi refuses a zone save, exact is tried again after 30 min (never the old way)
  var EXACT_RESEND_MS = 3 * 60000, EXACT_TELL_MS = 8 * 60000;
  function empty(v) { return v == null || v === '' || v === 0 || v === '[]' || (Array.isArray(v) && !v.length); }
  function short(v) { var t = typeof v === 'string' ? v : JSON.stringify(v); return String(t).slice(0, 40); }
  async function zoneSaveExact(job, zid, target) {
    var country = lsGet('ss-bk.countryId'), bid = Number(job.branchId);
    var g0 = await weeviApi('/api/branches/getbyid?id=' + zid + '&countryId=' + encodeURIComponent(country));
    var Z0 = g0.json && g0.json.model;
    if (g0.status !== 200 || !Z0 || Number(Z0.id) !== Number(zid)) return { ok: false, why: 'could not read zone ' + zid + ' (' + g0.status + ')' };
    if (Z0.branchId != null && Number(Z0.branchId) !== bid) return { ok: false, why: 'zone ' + zid + ' belongs to another branch' };
    if (Number(Z0.deliverySpan) === target) return { ok: true, same: true };
    var body = JSON.parse(JSON.stringify(Z0)); body.deliverySpan = target; body.deliverySpanChanges = ''; formBody(body);
    if (empty(Z0.imgSrc) || pics(Z0.imgSrc).join('') === '') body.imgSrc = null;   // 4.52.0: a zone WITH a picture keeps it (null removed it: BT Dunes Dec 19)
    var r = await weeviApi('/api/branches/UpdateBranch?submissionType=saveAndGoBack', { method: 'POST', body: JSON.stringify(body) });
    if (r.status !== 200) return { ok: false, refused: true, why: 'Weevi answered ' + r.status + ' (zone ' + (Z0.title || zid) + ')' + (r.text ? ': ' + r.text : '') };
    var g1 = await weeviApi('/api/branches/getbyid?id=' + zid + '&countryId=' + encodeURIComponent(country));
    var Z1 = g1.json && g1.json.model;
    if (!Z1) return { ok: true, unchecked: true };
    var bad = Object.keys(Object.assign({}, Z0, Z1)).filter(function (k) {
      if (k === 'deliverySpan' || k === 'deliverySpanChanges' || /^date|modified|timingdisplay/i.test(k)) return false;
      if (empty(Z0[k]) && empty(Z1[k])) return false;        // null / '' / 0 / [] / "[]": nothing either way
      if (/^publicname/i.test(k)) return false;               // 4.52.0: Weevi itself rewrites the public names from the zone title on every save (DD Achrafieh Dec 19)
      return sameKey(k, Z0[k], Z1[k]) ? false : true;
    });
    var seenX = bad.slice(0, 6).map(function (f) { return f + ' ' + short(Z0[f]) + '→' + short(Z1[f]); });
    if (bad.length) {
      var back = JSON.parse(JSON.stringify(Z0)); formBody(back); back.deliverySpanChanges = '';
      var rb = await weeviApi('/api/branches/UpdateBranch?submissionType=saveAndGoBack', { method: 'POST', body: JSON.stringify(back) });
      LOG('exact-zone-restore', { branch: job.branchName, zone: Z0.title || zid, changed: seenX, restored: rb.status });
      return { ok: false, refused: true, restored: true, why: 'saving zone ' + (Z0.title || zid) + ' changed ' + bad.slice(0, 3).join(', ') + ' (put back)' };
    }
    return { ok: true, span: Number(Z1.deliverySpan) };
  }
  /* 4.51.0: the last exact save per branch is kept in chrome.storage (it was only in the tab's memory). After a
     Weevi tab reload in the middle of a change (a zone save failed, or not proven yet) the next run "learned" the
     half-changed zones as the branch's normal times, and from then on those zones stayed wrong. Now normal times
     are only learned when the last exact save was PROVEN and is over 30 min old. */
  var EXACT_LAST = 'bxv-exact-last', ZONE_BAD = 'bxv-exact-badzones', ZONE_BAD_MS = 6 * 3600000;
  async function zoneBadList() {
    var all = (await sget([ZONE_BAD]))[ZONE_BAD] || {}, now = Date.now(), out = {};
    Object.keys(all).forEach(function (z) { if (now - (Number(all[z]) || 0) < ZONE_BAD_MS) out[z] = all[z]; });
    return out;
  }
  async function zoneBadAdd(ids) {
    var all = await zoneBadList(); ids.forEach(function (z) { all[String(z)] = Date.now(); });
    var o = {}; o[ZONE_BAD] = all; await sset(o);
  }
  async function exactLastSet(k, ok) {
    try { var all = (await sget([EXACT_LAST]))[EXACT_LAST] || {}, now = Date.now();
      all[k] = { at: now, ok: !!ok };
      Object.keys(all).forEach(function (x) { if (now - (Number(all[x].at) || 0) > 7 * 86400000) delete all[x]; });
      var o = {}; o[EXACT_LAST] = all; await sset(o); } catch (e) {}
  }
  // all zones of the branch, from the fresh server read; their normal times (learned, or worked out once)
  async function exactPlan(k, job, sv0, extra, quiet) {
    var id = Number(job.branchId);
    var badZ = await zoneBadList();
    var rowsAll = (zoneCache && zoneCache.rows || []).filter(function (x) { return x.kind === 'zone' && Number(x.branchId) === id && isFinite(x.span) && !badZ[String(x.id)]; });   // a zone Weevi refused: left alone 6 h
    var rows = rowsAll.filter(function (x) { return x.span !== 0; });   // learning: 0 = no time set
    if (!rows.length) return { ok: false, why: 'no zones' };
    var st = await sget([ZONE_NORMALS, EXACT_LAST]), all = st[ZONE_NORMALS] || {}, nm = all[k], now = Date.now();
    var last = (st[EXACT_LAST] || {})[k];
    var oneMain = !(sv0.zones && sv0.zones.length > 1);
    // learn only when it is surely settled: Busy off, main zone normal, briefing normal, the last exact save proven
    // and over 30 min old (kept in storage, so a reloaded tab knows it too)
    var settled = !(exactAt[k] && now - exactAt[k].at < 30 * 60000) && !(last && (!last.ok || now - (Number(last.at) || 0) < 30 * 60000));
    var atNormal = !!quiet && !sv0.busy && sv0.zone === sv0.base && oneMain && settled;
    if (atNormal) {                                         // learn: this is what Weevi has when the branch is normal
      var spans = {}; rows.forEach(function (z) { spans[z.id] = z.span; });
      if (!nm || nm.derived || JSON.stringify(nm.spans) !== JSON.stringify(spans)) { all[k] = nm = { at: now, spans: spans }; var o = {}; o[ZONE_NORMALS] = all; await sset(o); LOG('exact-normals', { branch: job.branchName, zones: rows.length }); }
    }
    /* 4.51.0 worked out ONCE when nothing was learned yet. Before, exact zone times could not run until the branch
       had been normal and settled for a while, and in the meantime the old "add / remove minutes" way ran (the way
       that runs away when Weevi is slow: BT Broumana Dec 19). Up to now every zone change was made with Weevi's
       "Add/Remove time for all related zones", which moves ALL zones of the branch by the same minutes, so each
       zone's normal = its time now - (main zone now - main zone normal). Only when the main zones agree, this PC never
       made an exact save on the branch (no half-done state), and the result is sane; stored, and replaced by what is
       really seen in Weevi the first time the branch is normal and settled. */
    if ((!nm || !nm.spans) && oneMain && !last && isFinite(sv0.zone) && isFinite(sv0.base)) {
      var shift = sv0.zone - sv0.base, dsp = {}, odd = [];
      if (Math.abs(shift) <= 120) {
        rows.forEach(function (z) { var n = z.span - shift; if (n >= 5 && n <= 200) dsp[z.id] = n; else odd.push(z.title + ' ' + z.span); });
        if (Object.keys(dsp).length) {
          all[k] = nm = { at: now, spans: dsp, derived: true, shift: shift }; var od = {}; od[ZONE_NORMALS] = all; await sset(od);
          LOG('exact-normals-derived', { branch: job.branchName, zones: Object.keys(dsp).length, shift: shift, main: sv0.zoneName + ' ' + sv0.zone + ' (normal ' + sv0.base + ')', skipped: odd.slice(0, 6) });
        }
      }
    }
    if (!nm || !nm.spans) return { ok: false, why: 'zone normal times unknown: ' + (!oneMain ? 'the main zones differ (' + (sv0.zones || []).join('/') + ')' : last ? 'an earlier exact change was not proven' : 'the main zone is ' + sv0.zone + ', far from its normal ' + sv0.base) };
    var plan = rowsAll.filter(function (z) { return nm.spans[z.id] > 0; }).map(function (z) {   // 4.52.0: a zone pushed to 0 by the old way (DD Jounieh Dec 19) is set back too
      var n = nm.spans[z.id];
      return { id: z.id, title: z.title, now: z.span, normal: n, want: n + extra };
    });
    if (!plan.length) return { ok: false, why: 'no learned zones' };
    var silly = plan.filter(function (p) { return !(p.normal >= 5 && p.normal <= 200 && p.want >= 5 && p.want <= 240); });
    if (silly.length) return { ok: false, why: 'zone times look wrong: ' + silly.slice(0, 3).map(function (p) { return p.title + ' ' + p.now + '→' + p.want; }).join(', ') };
    return { ok: true, plan: plan, todo: plan.filter(function (p) { return p.now !== p.want; }) };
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
  var SPAN_JOBS = 'bxv-span-jobs', SPAN_NORMAL = 'bxv-span-normal', SPAN_STATE = 'bxv-span-state', SPAN_ADDED = 'bxv-span-added', SPAN_PEND = 'bxv-span-pend';
  // Busy minutes this PC SAVED itself (Weevi answered) per branch, with the time. For 10 minutes after such a save
  // Weevi's list is NOT trusted over it: the list can answer late, and adopting a late list made the extension
  // apply the same +/-15 to the zones twice (DD MDC 12:53 +15 twice, BT MDC 22:46 -15 twice, 9 Dec).
  var SPAN_MINE = 'bxv-span-mine', MINE_MS = 10 * 60000, LATE_MAX_MS = 6 * 3600000, PEND_WAIT_MS = 30 * 60000, waitUnsureSaid = {};
  async function mineSet(k, extra, prev) {
    try { var r = await sget([SPAN_MINE]); var m = r[SPAN_MINE] || {}; m[k] = { extra: Number(extra) || 0, prev: Array.isArray(prev) ? prev.map(function (x) { return Number(x) || 0; }) : null, seen: false, at: Date.now() };
      Object.keys(m).forEach(function (x) { if (Date.now() - m[x].at > 86400000) delete m[x]; }); var o = {}; o[SPAN_MINE] = m; await sset(o); } catch (e) {}
  }
  /* 4.40.8 Zones ledger: every zones change this PC SAVED, per branch. With the Busy method the zones total must
     always equal the Busy minutes (Busy 15 = zones +15, Busy off = 0). If they differ (Kaslik Dec 10: zones +30 with
     Busy 15, +15 left after the night) the manager gets a Chrome alert with the exact fix, and it shows in the Health
     panel until "Fixed it" is pressed. It only knows what this extension did: a change by hand also shows as a difference. */
  var SPAN_ZONES = 'bxv-span-zones', zonesSaid = {};
  async function ledgerAdd(k, job, base, d, busy, why) {
    if (TEST_DRY) return;
    try {
      var L = (await sget([SPAN_ZONES]))[SPAN_ZONES] || {}, e = L[k];
      if (!e) e = L[k] = { net: Number(base) || 0, hist: [] };      // first time: start from what Busy shows now
      e.name = String(job.branchName || ''); e.brand = String(job.brand || '');
      e.net += Number(d) || 0; e.busy = Number(busy) || 0; e.at = Date.now();
      e.hist.push({ at: Date.now(), d: Number(d) || 0, busy: Number(busy) || 0, why: String(why || '') });
      if (e.hist.length > 12) e.hist = e.hist.slice(e.hist.length - 12);
      var o = {}; o[SPAN_ZONES] = L; await sset(o);
    } catch (x) {}
    await zonesCheck(k, job, Number(busy) || 0);
  }
  async function zonesCheck(k, job, busyNow, force) {
    if (TEST_DRY || (zoneBrand(job) && !force)) return;
    try {
      var r = await sget([SPAN_ZONES, SPAN_ADDED]), L = r[SPAN_ZONES] || {}, e = L[k]; if (!e) return;
      // the Busy minutes just saved when given (the stored value may not be written yet), else what is stored
      var want = busyNow != null ? busyNow : Number((r[SPAN_ADDED] || {})[k]) || 0, off = e.net - want;
      if (off === (Number(e.off) || 0)) return;
      e.off = off; e.offAt = off ? Date.now() : 0; e.busy = want;
      var o = {}; o[SPAN_ZONES] = L; await sset(o);
      if (!off) { LOG('zones-ok', { branch: e.name, net: e.net, busy: want }); return; }
      LOG('zones-off', { branch: e.name, zones: e.net, busy: want, off: off, hist: e.hist.slice(-6) });
      var sig = k + '|' + off;
      if (zonesSaid[sig]) return; zonesSaid[sig] = 1;
      var fix = (off > 0 ? '-' : '+') + Math.abs(off);
      try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', title: wTitle(e, 'Zones ' + (off > 0 ? '+' : '') + off + ' min off', e.name), sticky: true,
        message: 'Zones total ' + (e.net >= 0 ? '+' : '') + e.net + ' but Busy ' + (want || 'off') + '. In Weevi type ' + fix + ' in "Add/Remove time for all related zones" (Busy unchanged), Save, then press Fixed it in Health.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
      showSpan('⚠ Weevi · ' + e.name + ': zones look ' + (off > 0 ? '+' : '') + off + ' min off. Type ' + fix + ' in "Add/Remove time for all related zones", Save, then press "Fixed it" in Health.', true);
    } catch (x) {}
  }
  // "Fixed it" (Health panel → request → briefing.js): the manager corrected the zones by hand: zones = Busy again
  async function zonesFixed(k) {
    try {
      var r = await sget([SPAN_ZONES, SPAN_ADDED]), L = r[SPAN_ZONES] || {}, e = L[k]; if (!e) return;
      var want = Number((r[SPAN_ADDED] || {})[k]) || 0;
      e.hist.push({ at: Date.now(), d: want - e.net, busy: want, why: 'fixed by hand' }); if (e.hist.length > 12) e.hist = e.hist.slice(e.hist.length - 12);
      LOG('zones-fixed', { branch: e.name, was: e.net, now: want });
      e.net = want; e.off = 0; e.offAt = 0; var o = {}; o[SPAN_ZONES] = L; await sset(o);
    } catch (x) {}
  }
  async function recheckIn(k, ms) {
    try { var rc = (await sget(['bxv-span-recheck']))['bxv-span-recheck'] || {}; rc[k] = Date.now() + ms; await sset({ 'bxv-span-recheck': rc }); } catch (e) {}
  }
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
  var spanHold = {};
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
        var hd = spanHold[mine[i]];
        if (hd && hd.at === jobs[mine[i]].at && hd.until > Date.now()) continue;   // waiting for an earlier save to land
        if (hd && hd.at !== jobs[mine[i]].at) delete spanHold[mine[i]];             // a new time came: no more waiting on hold
        spanSince = Date.now();                                  // heartbeat: this run is alive (see spanKick)
        await spanOne(mine[i], jobs[mine[i]]);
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
  /* 4.40.9 ZONES = THE EVIDENCE (Mohammad, Dec 11): Branches → Zones shows the delivery time customers really get.
     For RD it must equal the branch's normal time + its Busy minutes (BDC1 Busy 15 → 35 + 15 = 50m). After every
     change and every 10-min check the Zones list is read; when a branch's zone time is wrong it is FIXED here:
     the difference is typed in "Add/Remove time for all related zones" (Busy left as it is) and saved.
     Safety: only after the SAME wrong time was read twice ≥ 2 min apart, ≥ 3 min after this PC's last save on that
     branch (25 min when it is the OLD time: the list may be late), at most one fix per branch per 10 min (25 min for
     the same value after a fix), never more than 120 min at once. Every read / fix is logged. */
  var ZONE_OBS = 'bxv-zone-obs', zoneCache = null;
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
  function zoneBrand(job) { return !!zoneMain(job); }
  async function zonesRead() {
    if (zoneCache && Date.now() - zoneCache.at < 60000) return zoneCache;
    var r = await page('zonesList', {}, 30000);
    if (r && r.ok) zoneCache = r;
    return r;
  }
  async function zoneVerify(k, job) {
    if (TEST_DRY || !zoneBrand(job) || !job.branchId) return true;
    try {
      var st = await sget([SPAN_ADDED, ZONE_OBS, SPAN_MINE]);
      var main = zoneMain(job), base = main[1];
      var extra = Number((st[SPAN_ADDED] || {})[k]) || 0, want = base + extra;
      var zr = await zonesRead();
      if (!zr || !zr.ok) { LOG('zone-read-fail', { branch: job.branchName, why: zr ? zr.why : 'no answer' }); return false; }
      var rows = zr.rows.filter(function (z) { return z.kind === 'zone' && Number(z.branchId) === Number(job.branchId) && z.title.trim().toLowerCase() === main[0].toLowerCase(); });
      if (!rows.length) { LOG('zone-missing', { branch: job.branchName, zone: main[0] }); return false; }
      var vals = rows.map(function (z) { return z.span; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
      var obs = st[ZONE_OBS] || {}, o = obs[k] || {}, now = Date.now(), save = async function () { var x = {}; x[ZONE_OBS] = obs; await sset(x); };
      if (vals.length === 1 && vals[0] === want) {
        if (o.bad != null) LOG('zone-ok', { branch: job.branchName, zone: want, busy: extra });
        obs[k] = { okAt: now, mins: want, fixAt: o.fixAt || 0 }; await save();
        await zonesResync(k, extra);                          // the zones are proven right: the ledger agrees again
        return true;
      }
      var seen = vals.length === 1 ? vals[0] : null;
      LOG('zone-off', { branch: job.branchName, zone: main[0] + ' ' + vals.join('/'), should: want, normal: base, busy: extra });
      // 4.50.0: with exact zone times, a wrong zone is never "fixed by adding minutes" here: the delivery-time job
      // runs again and SETS every zone to its exact time (safe even if Weevi is slow)
      if (exactMode(job)) { zoneCache = null; await recheckIn(k, 60000); return true; }
      var mine = (st[SPAN_MINE] || {})[k], lastSave = mine ? Number(mine.at) || 0 : 0;
      var twice = seen != null && o.bad === seen && now - (o.badAt || now) >= 120000;
      // the OLD time (from before this PC's last save, or before its last zone fix) may only mean the Zones list is
      // late, like the Branches list (17 min on Dec 11): then wait 25 min before touching it. Any OTHER wrong time
      // (e.g. 65m when 50m is right) cannot be lateness: fixed after the 2 reads.
      var oldTimes = (mine && Array.isArray(mine.prev) ? mine.prev : []).map(function (x) { return base + (Number(x) || 0); });
      var maybeLate = seen != null && oldTimes.indexOf(seen) >= 0 && now - lastSave < 25 * 60000;
      var afterFix = o.fixAt && o.bad === seen && now - o.fixAt < 25 * 60000;
      if (!twice || maybeLate || afterFix || now - lastSave < 180000 || now - (o.fixAt || 0) < 600000) {
        obs[k] = { bad: seen, badAt: o.bad === seen && o.badAt ? o.badAt : now, fixAt: o.fixAt || 0 }; await save();
        zoneCache = null;                                     // the next look reads the list again
        await recheckIn(k, 180000);
        return true;
      }
      var delta = want - seen;
      if (Math.abs(delta) > 120) {
        LOG('zone-too-big', { branch: job.branchName, zone: seen, should: want });
        try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', title: wTitle(job, 'Check zone time (' + seen + 'm)', job.branchName), sticky: true, message: 'It should be ' + want + 'm. The difference is too big to fix by itself: please check it in Weevi.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
        obs[k] = { bad: seen, badAt: o.badAt, fixAt: now }; await save(); return true;
      }
      obs[k] = { bad: seen, badAt: o.badAt, fixAt: now }; await save();   // written BEFORE saving: never typed twice
      var op = await page('spanOpen', { id: String(job.branchId) }, 15000);
      if (!op || !op.ok) { await page('spanClose', {}, 5000); LOG('zone-fix-fail', { branch: job.branchName, why: 'settings did not open' }); return true; }
      var bv = hm(extra);
      var bs = await page('busySet', { id: String(job.branchId), busy: extra > 0, bd: bv.d, bh: bv.h, bm: extra > 0 ? bv.m : null, changes: String(delta) }, 8000);
      if (!bs || !bs.ok) { await page('spanClose', {}, 5000); LOG('zone-fix-fail', { branch: job.branchName, why: 'zones field did not stick' }); return true; }
      var sv = await page('spanSave', { id: String(job.branchId) }, 60000);
      if (!sv || !sv.ok) await page('spanClose', {}, 5000);
      zoneCache = null;
      LOG('zone-fix', { branch: job.branchName, brand: String(job.brand || ''), zone: seen, should: want, typed: delta, saved: !!(sv && sv.ok), busy: extra });
      showSpan('✓ Weevi · ' + job.branchName + ': zone time was ' + seen + 'm, should be ' + want + 'm → typed ' + (delta > 0 ? '+' : '') + delta + ' in zones and saved.');
      try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', title: wTitle(job, 'Time fixed', job.branchName), message: main[0] + ' showed ' + seen + 'm, should be ' + want + 'm (normal ' + base + ' + Busy ' + (extra || 0) + '). Typed ' + (delta > 0 ? '+' : '') + delta + ' in zones and saved.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
      await recheckIn(k, 180000);                              // read the Zones list again to prove it
    } catch (e) { LOG('error', { where: 'zone-verify', msg: String(e && e.message || e) }); return false; }
    return true;
  }
  async function zonesResync(k, busy) {
    try { var r = await sget([SPAN_ZONES]), L = r[SPAN_ZONES] || {}, e = L[k]; if (!e || (e.net === busy && !e.off)) return;
      e.net = busy; e.off = 0; e.offAt = 0; var o = {}; o[SPAN_ZONES] = L; await sset(o); } catch (x) {}
  }
  async function spanDone(k, job, result, opt) {
    var r = await sget([SPAN_JOBS]); var jobs = r[SPAN_JOBS] || {};
    if (jobs[k] && jobs[k].at === job.at) { delete jobs[k]; var o = {}; o[SPAN_JOBS] = jobs; await sset(o); }
    LOG('span-done', { branch: job.branchName, want: job.want, result: result, verify: !!job.verify, engine: opt && opt.target ? 'target' : 'classic' });
    if (!TEST_DRY) await spanReport(job, /^already/i.test(String(result || '')) ? 'ok' : 'fixed', result);
    if (opt && opt.target) return;                           // the target engine compared with Weevi's server itself
    // the Zones list is the proof (and the fix); when it cannot be read, the zones ledger still alerts
    if (!zoneBrand(job) || !(await zoneVerify(k, job))) await zonesCheck(k, job, null, true);
  }

  /* ================= 4.41.0 TARGET ENGINE =================
     No more "add / remove minutes and remember what was done". For every branch there is ONE target:
       Busy  = the extra minutes from the briefing (or off),
       main zone time = its normal (links file / defaults) + those minutes,
       Delivery Span  = the branch's normal.
     Each run reads Weevi's SERVER (api/branches/GetAll: branch + zones, fresh) and types exactly the difference.
     Saving twice can never double anything: the next run sees the zone already right and does nothing.
     A hand change in Weevi is put back to the target and logged (span-drift) for the nightly report.
     Safety: after pressing SAVE the old and the expected zone time are written down first (bxv-span-tpend);
     while the server still shows the OLD time (it may be late) nothing is typed again for 6 min.
     Never more than 120 min typed at once; a briefing time over 3 h is refused (typo). */
  var SPAN_TPEND = 'bxv-span-tpend', SPAN_CONV = 'bxv-span-conv', TPEND_WAIT_MS = 30 * 60000, TPEND_TELL_MS = 8 * 60000;   // 4.49.2: back to 30 min (see below). 4.45.1 had made it 6 min, was 25 min. Every late SAVE that really landed showed within 106-186 s; the ones still old after that never landed (RD BDC2 stayed at 35 instead of 45 for 25 min on Dec 15)
  async function serverBranch(job) {
    zoneCache = null;                                       // always fresh here
    var zr = await zonesRead();
    if (!zr || !zr.ok) return { ok: false, why: zr ? zr.why : 'no answer' };
    var main = zoneMain(job), id = Number(job.branchId);
    var br = zr.rows.filter(function (x) { return x.kind === 'branch' && Number(x.id) === id; })[0];
    var zs = zr.rows.filter(function (x) { return x.kind === 'zone' && Number(x.branchId) === id && x.title.trim().toLowerCase() === main[0].toLowerCase(); });
    if (!br) return { ok: false, why: 'branch not in server data' };
    if (!zs.length) return { ok: false, why: 'main zone "' + main[0] + '" not found' };
    var vals = zs.map(function (z) { return z.span; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    return { ok: true, busy: br.busy ? br.busySpan : 0, span: br.span, zone: vals.length === 1 ? vals[0] : null, zones: vals, base: main[1], zoneName: main[0] };
  }
  /* 4.51.0 exact zone times: Busy (on / off + minutes) and, when needed, the delivery span through Weevi's own
     Location Settings form, with "Add/Remove time for all related zones" left EMPTY: every value is SET, nothing is
     added, so it is safe to send again. Used when Weevi's direct request is stopped for this brand or fails
     (before, exact mode only had the direct request: when Weevi refused it, Busy never changed). */
  async function busyFormSave(job, extra, spanTo) {
    var id = String(job.branchId);
    var op = await page('spanOpen', { id: id }, 15000);
    if (!op || !op.ok) { await page('spanClose', {}, 5000); return { ok: false, why: 'settings did not open (' + ((op && op.why) || 'no answer') + ')' }; }
    var undo = async function () {
      await page('busySet', { id: id, busy: op.busy, bd: op.bd, bh: op.bh, bm: op.bm, changes: '' }, 8000);
      await page('spanSet', { id: id, d: op.d, h: op.h, m: op.m }, 5000);
      await page('spanClose', {}, 5000);
    };
    if (spanTo != null) {
      var v = hm(spanTo), set = await page('spanSet', { id: id, d: v.d, h: v.h, m: v.m }, 5000);
      if (!set || !set.ok) { await undo(); return { ok: false, why: 'delivery time did not stick' }; }
    }
    var bv = hm(extra);
    var bs = await page('busySet', { id: id, busy: extra > 0, bd: bv.d, bh: bv.h, bm: extra > 0 ? bv.m : null, changes: '' }, 8000);
    if (!bs || !bs.ok) { await undo(); return { ok: false, why: 'Busy did not stick (' + ((bs && bs.why) || 'no answer') + ')' }; }
    var sv = await page('spanSave', { id: id }, 60000);
    if (sv && sv.clicked === false) { await undo(); return { ok: false, why: 'SAVE button not found' }; }
    if (!sv || !sv.ok) { await page('spanClose', {}, 5000); return { ok: false, why: 'SAVE did not finish' }; }
    return { ok: true };
  }
  async function spanTarget(k, job) {
    var sv0 = await serverBranch(job);
    if (!sv0.ok) { LOG('span-target-fallback', { branch: job.branchName, why: sv0.why }); return 'fallback'; }
    if (sv0.zone == null && exactMode(job)) sv0.zone = sv0.zones[0];   // exact: every zone is set anyway
    if (sv0.zone == null) { LOG('span-target-fallback', { branch: job.branchName, why: 'main zones differ: ' + sv0.zones.join('/') }); return 'fallback'; }
    var normal = Number(job.normal);
    var own = job.own != null ? Number(job.own) : (typeof job.want === 'number' ? job.want : null);
    var plus = Number(job.plus) || 0, backToNormal = own == null && plus <= 0;
    var target = backToNormal ? normal : (plus > 0 ? Math.max(own || 0, normal + plus) : own);
    if (!(target > 0)) { await spanFail(k, job, 'bad time ' + target); return; }
    if (target < normal) target = normal;                   // never below the app's normal (briefing 30 → Weevi 35)
    if (target > 180) { await spanFail(k, job, target + ' min looks wrong (a typo?), over 3 hours'); return; }
    var extra = target - normal, wantZone = sv0.base + extra;
    var st = await sget([SPAN_TPEND, SPAN_CONV, SPAN_STATE, SPAN_ADDED]);
    var tp = st[SPAN_TPEND] || {}, conv = st[SPAN_CONV] || {}, states = st[SPAN_STATE] || {}, adds = st[SPAN_ADDED] || {};
    var pend = tp[k], now = Date.now();
    var keep = async function () { var o = {}; o[SPAN_TPEND] = tp; o[SPAN_CONV] = conv; o[SPAN_STATE] = states; o[SPAN_ADDED] = adds; await sset(o); };
    // an earlier SAVE: landed (server shows its zone) / maybe late (still the old zone, < 30 min) / something else
    // 4.49.2 (logs Dec 17-18): Weevi showed some SAVEs 7-22 min late. With only 6 min of waiting the same zone change
    // was sent again, then BOTH landed (zone changes are "add / remove minutes"), so zones ran away: Rd MDC and BT MDC
    // swung between -55 / -20 and 125 / 70 min (Dec 17 18:00-19:35), Level Two went to 15, Jounieh to 20. Now nothing
    // is sent again for 30 min while Weevi still shows the old zone; after 8 min the agents get a note to check Weevi.
    var exactOn = exactMode(job);
    // 4.50.1: the 30-min wait after an "add / remove minutes" save is NEVER dropped for that way.
    // 4.51.0: with exact zone times the wait is not needed: exact values are SET, so sending them while an old
    // "add / remove" save may still land is safe. The old save is watched for its 30 min instead: Weevi is read
    // again every 3 min and, if it lands late and moves the zones, they are set back to their exact times.
    var pendWatch = false;
    if (pend) {
      if (sv0.zone === pend.expect) { delete tp[k]; delete spanHold[k]; LOG('span-target-landed', { branch: job.branchName, brand: String(job.brand || ''), zone: sv0.zone, ago: Math.round((now - pend.at) / 1000) + 's' }); }
      else if (now - pend.at < TPEND_WAIT_MS && (exactOn || sv0.zone === pend.from)) {
        if (exactOn) {
          pendWatch = true;
          if (!pend.watchSaid) { pend.watchSaid = true; await keep(); LOG('exact-watch-old-save', { branch: job.branchName, zone: sv0.zone, oldSave: pend.from + '→' + pend.expect, ago: Math.round((now - pend.at) / 1000) + 's' }); }
        } else {
          if (!spanHold[k]) LOG('span-target-wait', { branch: job.branchName, zone: sv0.zone, expected: pend.expect, ago: Math.round((now - pend.at) / 1000) + 's' });
          if (!pend.told && now - pend.at > TPEND_TELL_MS) {
            pend.told = true; await keep();
            LOG('span-target-late', { branch: job.branchName, zone: sv0.zone, expected: pend.expect, ago: Math.round((now - pend.at) / 60000) + 'm' });
            try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', title: wTitle(job, 'Weevi is slow (' + sv0.zone + 'm)', job.branchName), message: 'Saved ' + Math.round((now - pend.at) / 60000) + ' min ago as ' + pend.expect + 'm, Weevi still shows ' + sv0.zone + 'm. The extension will not send it again (that would add the minutes twice). If it is urgent, check it in Weevi.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
          }
          spanHold[k] = { until: now + 2 * 60000, at: job.at };   // read Weevi again in 2 min, not every few seconds
          await recheckIn(k, 3 * 60000); return;
        }
      } else { LOG('span-target-pend-drop', { branch: job.branchName, zone: sv0.zone, expected: pend.expect, from: pend.from }); delete tp[k]; delete spanHold[k]; }
    }
    var zDelta = wantZone - sv0.zone;
    var busyOk = extra > 0 ? sv0.busy === extra : !sv0.busy;
    var needSpan = sv0.span !== normal;
    var done = function (msg) { states[k] = backToNormal ? 'normal' : target; adds[k] = extra; if (!extra) delete adds[k]; conv[k] = { zone: wantZone, busy: extra, at: now }; };
    if (exactOn) {
      if (itemBusy) return;
      /* 4.51.0: with exact zone times ON the old "add / remove minutes" way is NEVER used as a fallback (it is the
         way that runs away when Weevi is slow or a save lands twice). When exact cannot run, nothing is changed,
         the agents are told, and it is tried again. 4.52.0: there is no way back to the old way at all. */
      var tellOnce = function (what, text) {
        var t = exactTold[k + '|' + what]; if (t && Date.now() - t < 3600000) return; exactTold[k + '|' + what] = Date.now();
        try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', sticky: true, title: wTitle(job, what, job.branchName), message: text }, function () { void chrome.runtime.lastError; }); } catch (x) {}
      };
      if (exactBad[k] && Date.now() - exactBad[k] < EXACT_BAD_MS) {
        return spanFail(k, job, 'exact: Weevi refused a zone save ' + Math.round((Date.now() - exactBad[k]) / 60000) + ' min ago, tried again after ' + Math.round(EXACT_BAD_MS / 60000) + ' min');
      }
      var quietX = backToNormal && states[k] === 'normal' && !tp[k];          // + the last exact save proven, 30 min old (exactPlan)
      var xp = await exactPlan(k, job, sv0, extra, quietX);
      if (!xp.ok) {
        LOG('exact-skip', { branch: job.branchName, why: xp.why });
        tellOnce('Check zone times', 'Delivery time ' + (extra ? '(Busy ' + extra + ' min)' : '(back to normal)') + ' NOT changed: ' + xp.why + '. Please check the zones in Weevi. It is tried again by itself.');
        return spanFail(k, job, 'exact: ' + xp.why);
      }
      if (!xp.todo.length && busyOk && !needSpan) {
        done(); if (!pendWatch) delete tp[k]; await keep(); await zonesResync(k, extra);
        var lastX = ((await sget([EXACT_LAST]))[EXACT_LAST] || {})[k];
        if (lastX && !lastX.ok) await exactLastSet(k, true);           // a slow save, proven now: learning may go on again
        if (pendWatch) await recheckIn(k, 3 * 60000);
        return spanDone(k, job, (extra ? 'busy +' + extra + ' min' : 'normal') + ', all ' + xp.plan.length + ' zones exact (' + sv0.zoneName + ' ' + sv0.zone + 'm)', { target: true });
      }
      var sigX = JSON.stringify(xp.plan.map(function (p) { return p.want; })) + '|' + extra;
      var sinceX = exactAt[k] ? Date.now() - exactAt[k].at : 0;
      if (exactAt[k] && exactAt[k].sig === sigX && sinceX < EXACT_RESEND_MS) {
        // just sent the same: Weevi is slow. Read again soon; sending again later is safe (same exact values)
        await recheckIn(k, 60000); return;
      }
      var sayX = extra ? 'Busy ' + extra + ' min' : 'Busy off';
      showSpan('Weevi · ' + job.branchName + ': ' + sayX + ', ' + xp.todo.length + ' zone' + (xp.todo.length !== 1 ? 's' : '') + ' set exactly…');
      var tx = Date.now(), errX = '', restored = false, refused = false, sent = 0, busyHow = '';
      await exactLastSet(k, false);                                    // written BEFORE saving: a reload never learns a half-done state
      if (!busyOk || needSpan) {
        // Busy is SET (on / off + minutes), never added: safe to send again. 4.51.1: through Weevi's own Location
        // Settings form (zones field EMPTY). The direct request only when "Weevi fast delivery time" is ON: on live
        // Weevi (Dec 19 18:44, RD BDC2) the direct save changed the branch picture (put back by the safety check).
        var fb = null, apiOk = job.fast === true && !(fastBad[k] && Date.now() - fastBad[k] < 6 * 3600000) && !(await flagOn(FAST_SPAN_OFF, job));
        if (apiOk) {
          try { fb = await fastSpanSave(job, { busy: extra > 0, rush: extra, span: needSpan ? normal : null, changes: '' }); } catch (e) { fb = { ok: false, why: String(e && e.message || e) }; }
          if (fb && !fb.ok && !fb.restored) fastBad[k] = Date.now();
          busyHow = fb && fb.ok ? 'direct' : '';
        }
        if (!fb || !fb.ok) {
          spanSince = Date.now();
          var ff = await busyFormSave(job, extra, needSpan ? normal : null);
          busyHow = ff.ok ? 'form' : '';
          if (!ff.ok) errX = 'Busy: ' + (fb && fb.why ? fb.why + ' / ' : '') + 'form: ' + ff.why;
        }
      }
      // 4 cities at a time (each one still read back and checked); the first city alone, as a check of the way
      var EXACT_PAR = 4;
      var refusedZ = [];
      for (var zi = 0; zi < xp.todo.length && !restored;) {
        spanSince = Date.now();                                        // heartbeat: a branch with many zones is still alive (spanKick)
        var group = xp.todo.slice(zi, zi + (zi === 0 ? 1 : EXACT_PAR)); zi += group.length;
        var res = await Promise.all(group.map(function (t) {
          return zoneSaveExact(job, t.id, t.want).catch(function (e) { return { ok: false, why: String(e && e.message || e) }; });
        }));
        res.forEach(function (zr2, gi) {
          if (zr2 && zr2.ok) { if (!zr2.same) sent++; }
          else if (zr2 && zr2.refused) refusedZ.push({ t: group[gi], why: zr2.why });
          else { errX = errX || (zr2 && zr2.why) || 'no answer'; if (zr2 && zr2.restored) restored = true; }
        });
        await sleep(150);
      }
      /* 4.51.1 (live Weevi Dec 19 18:45, RD BDC2): Weevi refused ONE zone (Salim El Hos, 400, no reason) and the whole
         branch stopped there, half changed (20 of 77 zones). Now a refused zone is tried once more ALONE; if Weevi still
         refuses it, only that zone is left as it is for 6 h (alert with the time to type by hand), the others go on. */
      var stillRefused = [];
      for (var ri = 0; ri < refusedZ.length && !restored; ri++) {
        if (/put back/.test(refusedZ[ri].why)) { stillRefused.push(refusedZ[ri]); continue; }   // changed other settings: not tried again
        await sleep(1500);
        var again = null; try { again = await zoneSaveExact(job, refusedZ[ri].t.id, refusedZ[ri].t.want); } catch (e) { again = { ok: false, why: String(e && e.message || e) }; }
        if (again && again.ok) { if (!again.same) sent++; continue; }
        stillRefused.push(again && again.why ? { t: refusedZ[ri].t, why: again.why } : refusedZ[ri]);
      }
      if (stillRefused.length) {
        await zoneBadAdd(stillRefused.map(function (r) { return r.t.id; }));
        LOG('exact-zone-refused', { branch: job.branchName, zones: stillRefused.map(function (r) { return r.t.title + ' ' + r.t.now + '→' + r.t.want; }), why: stillRefused[0].why });
        tellOnce('Weevi refused ' + stillRefused.length + ' zone' + (stillRefused.length > 1 ? 's' : ''), 'Could not be saved safely in Weevi: ' + stillRefused.slice(0, 5).map(function (r) { return r.t.title + ' (should be ' + r.t.want + ' min)'; }).join(', ') + (stillRefused.length > 5 ? ' …' : '') + '. Every other zone was set. Please type ' + (stillRefused.length > 1 ? 'these' : 'this one') + ' by hand in Weevi; the extension leaves ' + (stillRefused.length > 1 ? 'them' : 'it') + ' alone for 6 h.');
        refused = stillRefused.length === xp.todo.length && !sent;          // Weevi refused EVERY zone: the branch waits 30 min
        if (refused) errX = errX || stillRefused[0].why;
      }
      var prevX = exactAt[k];
      exactAt[k] = { at: Date.now(), sig: sigX, first: prevX && prevX.sig === sigX ? prevX.first : Date.now(), told: !!(prevX && prevX.sig === sigX && prevX.told) };
      if (!exactAt[k].told && Date.now() - exactAt[k].first > EXACT_TELL_MS) {
        exactAt[k].told = true;
        LOG('exact-late', { branch: job.branchName, mins: Math.round((Date.now() - exactAt[k].first) / 60000) });
        try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', title: wTitle(job, 'Weevi is slow', job.branchName), message: 'The zone times were set ' + Math.round((Date.now() - exactAt[k].first) / 60000) + ' min ago and Weevi does not show them yet. They are sent again every 3 min (safe: exact values). If it is urgent, check Weevi.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
      }
      LOG('exact-save', { branch: job.branchName, busy: extra, busyBy: busyHow || (busyOk && !needSpan ? 'same' : 'failed'), zones: xp.todo.length, sent: sent, plan: xp.todo.slice(0, 6).map(function (p) { return p.title + ' ' + p.now + '→' + p.want; }), ok: !errX, why: errX, secs: Math.round((Date.now() - tx) / 100) / 10 });
      if (refused) {
        exactBad[k] = Date.now();
        tellOnce('Weevi refused a zone time', 'Weevi refused to save a zone of this branch (' + errX + '). The delivery time may be wrong: please check the zones in Weevi. Tried again in ' + Math.round(EXACT_BAD_MS / 60000) + ' min.');
        states[k] = backToNormal ? 'normal' : target; adds[k] = extra; if (!extra) delete adds[k]; await keep();
        return spanFail(k, job, 'exact: ' + errX);
      }
      if (!restored) {
        for (var xt = 0; xt < 6; xt++) {                        // proof: Weevi's server shows every zone exact
          await sleep(xt < 2 ? 2000 : 5000);
          var sv1 = await serverBranch(job);
          if (!sv1.ok) continue;
          var xp1 = await exactPlan(k, job, sv1, extra, false);
          if (xp1.ok && !xp1.todo.length && (extra > 0 ? sv1.busy === extra : !sv1.busy)) {
            done(); if (!pendWatch) delete tp[k]; await keep(); await exactLastSet(k, true); await mineSet(k, extra, [sv0.busy, sv0.busy]); await zonesResync(k, extra);
            if (pendWatch) await recheckIn(k, 3 * 60000);
            showSpan('✓ Weevi · ' + job.branchName + ': ' + sayX + ' — all ' + xp1.plan.length + ' zones exact.');
            return spanDone(k, job, sayX + ', ' + xp.todo.length + ' zones set exactly (' + sv0.zoneName + ' ' + sv0.zone + '→' + wantZone + 'm, exact)', { target: true });
          }
        }
        states[k] = backToNormal ? 'normal' : target; adds[k] = extra; if (!extra) delete adds[k]; await keep();
        await recheckIn(k, 2 * 60000);                         // Weevi slow: checked again, and sent again (safe) after 3 min
        return spanFail(k, job, errX ? 'exact: ' + errX : 'exact: saved, Weevi not showing it yet (checked again in 2 min)');
      }
      // 4.52.0: never back to the old way: read Weevi fresh and set the exact times again
      await recheckIn(k, 60000);
      return spanFail(k, job, 'exact: ' + errX + ' (tried again in 1 min)');
    }
    if (!zDelta && busyOk && !needSpan) {
      done(); await keep();
      await zonesResync(k, extra);
      return spanDone(k, job, extra ? 'already busy +' + extra + ' min (' + sv0.zoneName + ' ' + sv0.zone + 'm)' : 'already normal (' + sv0.zoneName + ' ' + sv0.zone + 'm)', { target: true });
    }
    // it was right before and the briefing did not change: someone / something changed Weevi (put back, logged)
    var c = conv[k];
    if (c && c.zone === wantZone && c.busy === extra) LOG('span-drift', { branch: job.branchName, brand: String(job.brand || ''), zone: sv0.zone, should: wantZone, busy: sv0.busy, busyShould: extra, span: sv0.span });
    if (Math.abs(zDelta) > 120) {
      LOG('span-target-too-big', { branch: job.branchName, zone: sv0.zone, should: wantZone });
      try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', title: wTitle(job, 'Check zone time (' + sv0.zone + 'm)', job.branchName), sticky: true, message: 'It should be ' + wantZone + 'm. The difference is too big to fix by itself: please check it in Weevi.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
      await spanFail(k, job, 'zone difference too big (' + sv0.zone + ' → ' + wantZone + ')'); return;
    }
    if (itemBusy) return;
    var because = plus > 0 && job.why ? ' (' + job.why + ' +' + plus + ')' : '';
    var say = extra ? 'Busy ' + extra + ' min' : 'Busy off', sayZ = zDelta ? ', zones ' + (zDelta > 0 ? '+' : '') + zDelta : '';
    showSpan('Weevi · ' + job.branchName + ': ' + say + sayZ + because + '…');
    // 4.46.0 fast delivery time: one direct save instead of the Location Settings form (falls back to the form).
    // Stopped after a bad save: it starts again only after the manager switches it OFF (and ON) in the links editor.
    if (job.fast === false) await flagClear(FAST_SPAN_OFF, job);
    // 4.49.1 (logs Dec 16, DD Achrafieh): Weevi refused the fast save (400) 29 times in a row and each time the job
    // stopped there, so Busy +15 never reached Weevi. Now a refused save goes on with the normal form at once, and
    // that branch skips the fast way for 6 hours.
    var fastSkip = fastBad[k] && Date.now() - fastBad[k] < 6 * 3600000;
    if (job.fast === true && !TEST_DRY && !fastSkip && !(await flagOn(FAST_SPAN_OFF, job))) {
      tp[k] = { from: sv0.zone, expect: wantZone, at: Date.now(), busy: extra }; await keep();   // before saving: never typed twice
      var fs = null;
      try { fs = await fastSpanSave(job, { busy: extra > 0, rush: extra, span: needSpan ? normal : null, changes: zDelta || '' }); }
      catch (e) { fs = { ok: false, why: String(e && e.message || e) }; }
      LOG('fast-span', { branch: job.branchName, busy: extra, zones: zDelta, span: needSpan ? normal : 'same', ok: !!(fs && fs.ok), why: fs && fs.why || '', secs: fs && fs.secs });
      if (fs && !fs.ok && !fs.restored) fastBad[k] = Date.now();      // refused / no answer: nothing was saved
      if (fs && (fs.ok || fs.restored)) {
        var fproof = null;
        if (fs.ok) for (var ft = 0; ft < 8; ft++) {
          await sleep(ft < 2 ? 1500 : 4000);
          var fv = await serverBranch(job);
          if (fv.ok && fv.zone === wantZone && fv.busy === extra) { fproof = fv; break; }
        }
        LOG(fproof ? 'span-saved' : 'span-unsure', { branch: job.branchName, brand: String(job.brand || ''), busy: extra, zones: zDelta, zone: sv0.zone + '→' + wantZone, proven: !!fproof, answered: !!fs.ok, engine: 'fast' });
        await mineSet(k, extra, [sv0.busy, sv0.busy]);
        if (fproof) {
          delete tp[k]; done(); await keep();
          await zonesResync(k, extra);
          showSpan('✓ Weevi · ' + job.branchName + ': ' + say + sayZ + because + ' — ' + sv0.zoneName + ' now ' + wantZone + 'm.');
          return spanDone(k, job, say + sayZ + ' (' + sv0.zoneName + ' ' + sv0.zone + '→' + wantZone + 'm, fast)', { target: true });
        }
        states[k] = backToNormal ? 'normal' : target; adds[k] = extra; if (!extra) delete adds[k]; await keep();
        await recheckIn(k, 3 * 60000);
        return spanFail(k, job, fs.restored ? 'fast save changed other settings (put back)' : fs.ok ? 'saved, Weevi server not showing it yet' : 'fast save: ' + (fs.why || 'no answer'));
      }
      delete tp[k]; await keep();                        // Weevi never got it: the normal way below
    }
    var op = await page('spanOpen', { id: String(job.branchId) }, 15000);
    if (!op || !op.ok) { await page('spanClose', {}, 5000); await spanFail(k, job, 'settings did not open (' + ((op && op.why) || 'no answer') + ')'); return; }
    LOG('span-form', { branch: job.branchName, server: sv0.busy, form: op.busy ? (Number(op.bd) || 0) * 1440 + (Number(op.bh) || 0) * 60 + (Number(op.bm) || 0) : 0, zone: sv0.zone, should: wantZone, engine: 'target' });
    var undo = async function () {
      await page('busySet', { id: String(job.branchId), busy: op.busy, bd: op.bd, bh: op.bh, bm: op.bm, changes: op.changes }, 8000);
      await page('spanSet', { id: String(job.branchId), d: op.d, h: op.h, m: op.m }, 5000);
      await page('spanClose', {}, 5000);
    };
    if (needSpan) {
      var v = hm(normal);
      var set = await page('spanSet', { id: String(job.branchId), d: v.d, h: v.h, m: v.m }, 5000);
      if (!set || !set.ok) { await undo(); await spanFail(k, job, 'the delivery time did not stick (' + ((set && set.why) || 'no answer') + ')'); return; }
    }
    var bv = hm(extra);
    var bs = await page('busySet', { id: String(job.branchId), busy: extra > 0, bd: bv.d, bh: bv.h, bm: extra > 0 ? bv.m : null, changes: zDelta ? String(zDelta) : '' }, 8000);
    if (!bs || !bs.ok) { await undo(); await spanFail(k, job, 'Busy / zones did not stick (' + ((bs && bs.why) || 'no answer') + ')'); return; }
    if (TEST_DRY) {
      await undo();
      LOG('dry-span', { branch: job.branchName, busy: extra, zones: zDelta, span: needSpan ? sv0.span + '→' + normal : 'same', engine: 'target' });
      showSpan('TEST MODE · ' + job.branchName + ': would set ' + say + sayZ + '. Not saved.');
      return spanDone(k, job, 'TEST ok · not saved', { target: true });
    }
    // written BEFORE pressing SAVE: whatever happens next, the same minutes are never typed twice
    tp[k] = { from: sv0.zone, expect: wantZone, at: Date.now(), busy: extra }; await keep();
    var sv = await page('spanSave', { id: String(job.branchId) }, 60000);
    if (sv && sv.clicked === false) { delete tp[k]; await keep(); await undo(); await spanFail(k, job, 'SAVE button not found'); return; }
    if (!sv || !sv.ok) await page('spanClose', {}, 5000);
    // proof: Weevi's server must show the expected zone time
    var proof = null;
    for (var t = 0; t < 8; t++) {
      await sleep(t < 2 ? 1500 : 4000);
      var sv1 = await serverBranch(job);
      if (sv1.ok && sv1.zone === wantZone && sv1.busy === extra) { proof = sv1; break; }
    }
    LOG(proof ? 'span-saved' : 'span-unsure', { branch: job.branchName, brand: String(job.brand || ''), busy: extra, zones: zDelta, zone: sv0.zone + '→' + wantZone, proven: !!proof, answered: !!(sv && sv.ok), engine: 'target' });
    await mineSet(k, extra, [sv0.busy, sv0.busy]);
    if (proof) {
      delete tp[k]; done(); await keep();
      await zonesResync(k, extra);
      showSpan('✓ Weevi · ' + job.branchName + ': ' + say + sayZ + because + ' — ' + sv0.zoneName + ' now ' + wantZone + 'm.');
      return spanDone(k, job, say + sayZ + ' (' + sv0.zoneName + ' ' + sv0.zone + '→' + wantZone + 'm)', { target: true });
    }
    // no proof yet: the pending note stays; the next run waits for the server instead of typing again
    states[k] = backToNormal ? 'normal' : target; adds[k] = extra; if (!extra) delete adds[k]; await keep();
    await recheckIn(k, 3 * 60000);
    await spanFail(k, job, sv && sv.ok ? 'saved, Weevi server not showing it yet' : 'SAVE did not finish');
  }
  async function spanFail(k, job, why) {
    var r = await sget([SPAN_JOBS]); var jobs = r[SPAN_JOBS] || {};
    var j = jobs[k];
    if (j && j.at === job.at) {
      j.tries = (j.tries || 0) + 1; j.why = why;
      if (j.tries >= 3) delete jobs[k];
      var o = {}; o[SPAN_JOBS] = jobs; await sset(o);
    }
    // a save that timed out may still land later at Weevi: ask the briefing to check this branch again in 3 minutes
    try { var rc = (await sget(['bxv-span-recheck']))['bxv-span-recheck'] || {}; rc[k] = Date.now() + 180000; await sset({ 'bxv-span-recheck': rc }); } catch (e) {}
    LOG('span-fail', { branch: job.branchName, brand: String(job.brand || ''), want: job.want, why: why, tries: j ? j.tries : '?' });
    await spanReport(job, 'fail', why);
    showSpan('⚠ Delivery time for ' + job.branchName + ' was NOT changed in Weevi (' + why + '). Please set it by hand' + (j && j.tries < 3 ? ' — I will try again.' : '.'), true);
  }
  async function spanOne(k, job) {
    LOG('span-start', { branch: job.branchName, want: job.want, test: TEST_DRY });
    if (!/^#\/branches/.test(location.hash)) location.hash = '#/branches?type=locations';
    // always a freshly reloaded list: an old one (Dec 8: a late save had turned Busy off, the old list still
    // showed Busy 15, so "already busy" and DD MDC stayed at normal)
    var list = await spanWaitList(true);
    if (!list) return spanFail(k, job, 'the Branches page did not load');
    if (!list.fresh) return spanFail(k, job, 'Weevi did not reload the branch list (slow): nothing changed, trying again');
    var row = list.rows.filter(function (x) { return x.id === String(job.branchId); })[0];
    if (!row) return spanFail(k, job, 'branch ' + job.branchName + ' not found in Weevi');
    // 4.41.0: every branch with a main zone runs on the TARGET ENGINE (spanTarget). It falls back here only when
    // Weevi's server data could not be read, so a bad moment never stops the delivery times.
    if (zoneBrand(job) && job.normal != null) {
      var tr = await spanTarget(k, job); if (tr !== 'fallback') return;
      // 4.50.0: with exact zone times the old "add / remove minutes" way is never used when Weevi could not be read:
      // read again in 2 min (that way could add the minutes twice when Weevi is slow)
      if (exactMode(job)) { await recheckIn(k, 2 * 60000); return spanFail(k, job, 'Weevi zones could not be read: tried again in 2 min'); }
    }
    var st = await sget([SPAN_NORMAL, SPAN_STATE]);
    var normals = st[SPAN_NORMAL] || {}, states = st[SPAN_STATE] || {};
    // own = the time this branch posted (null = none); plus = minutes added because a linked branch went up
    var own = job.own != null ? Number(job.own) : (typeof job.want === 'number' ? job.want : null);
    var plus = Number(job.plus) || 0, backToNormal = own == null && plus <= 0;
    // first change after a normal period: keep what Weevi has now as this branch's normal
    var fixed = job.normal != null && Number(job.normal) > 0 ? Number(job.normal) : null;   // the branch's set normal (RD: 35, Bayada 45)
    if (fixed == null && !backToNormal && !TEST_DRY && (states[k] == null || states[k] === 'normal') && row.span != null) {
      normals[k] = row.span; var on = {}; on[SPAN_NORMAL] = normals; await sset(on);
      LOG('span-normal', { branch: job.branchName, normal: row.span });
    }
    var normal = fixed != null ? fixed : normals[k] != null ? Number(normals[k]) : (TEST_DRY && row.span != null ? row.span : null);
    var target;
    var adds = (await sget([SPAN_ADDED]))[SPAN_ADDED] || {};
    // a SAVE that looked failed but went through later: Weevi now shows its Busy -> count it, never add twice
    var pn = (await sget([SPAN_PEND]))[SPAN_PEND] || {}, pk = pn[k];
    if (pk) {
      var pkNow = row.busy && Number(row.busySpan) > 0 ? Number(row.busySpan) : 0;
      if (pk.extra > 0 ? row.busy && row.busySpan === pk.extra : !row.busy) {
        adds[k] = pk.extra; if (!pk.extra) delete adds[k];
        LOG('span-saved', { branch: job.branchName, brand: String(job.brand || ''), busy: pk.extra, added: pk.extra, late: true });
        if (!TEST_DRY) await mineSet(k, pk.extra, null);
        if (pk.delta != null) await ledgerAdd(k, job, pk.base, pk.delta, pk.extra, 'saved (Weevi answered late)');
      } else if (Array.isArray(pk.prev) && pk.prev.indexOf(pkNow) >= 0 && Date.now() - pk.at < PEND_WAIT_MS) {
        // 4.40.7: the list still shows the value from BEFORE that unanswered SAVE. It may be late (Weevi lists stay
        // late up to ~16 min), so saving again now could add / remove the same minutes twice. Wait for the list.
        if (!waitUnsureSaid[k] || Date.now() - waitUnsureSaid[k] > 120000) { waitUnsureSaid[k] = Date.now(); LOG('span-wait-unsure', { branch: job.branchName, list: pkNow, saved: pk.extra, ago: Math.round((Date.now() - pk.at) / 1000) + 's' }); }
        await recheckIn(k, 3 * 60000);
        return;
      }
      delete pn[k];
      var po = {}; po[SPAN_PEND] = pn; po[SPAN_ADDED] = adds; await sset(po);
    }
    // With the Busy method Weevi's Busy tick IS what is in the zones: Busy on = its minutes were added,
    // Busy off = nothing added. Weevi (freshly read) is trusted over this PC's memory, which can be wrong
    // after a late save, a cleared memory or a change by hand.
    var added = row.busy && Number(row.busySpan) > 0 ? Number(row.busySpan) : 0;
    var listAdded = added;                                   // what the list showed, before any "list is late" correction
    var mine = ((await sget([SPAN_MINE]))[SPAN_MINE] || {})[k];
    // 4.40.3: only when the list still shows what was there BEFORE that save. Any other value = Weevi really
    // changed since (a hand change): trust the list, or the zones get the same minutes removed/added twice.
    // 4.40.7: Weevi's list can stay late for MORE than 10 min (Kaslik Dec 10: 16 min, zones +15 applied twice).
    // So this PC's save is trusted until the list has shown it once ("seen"), up to 6 hours; after that the
    // list wins again (a change by hand).
    if (mine && !mine.seen && added === mine.extra) {
      try { var mm = (await sget([SPAN_MINE]))[SPAN_MINE] || {}; if (mm[k]) { mm[k].seen = true; var mo = {}; mo[SPAN_MINE] = mm; await sset(mo); } } catch (e) {}
    }
    if (mine && !mine.seen && Date.now() - mine.at < LATE_MAX_MS && added !== mine.extra && (!Array.isArray(mine.prev) || mine.prev.indexOf(added) >= 0)) {
      // this PC saved Busy = mine.extra a few minutes ago and Weevi answered: the list is late, not wrong.
      // Count what was saved (never apply the same zones change again) and read Weevi again when the 10 min are over.
      LOG('span-list-late', { branch: job.branchName, list: added, saved: mine.extra, ago: Math.round((Date.now() - mine.at) / 1000) + 's' });
      added = mine.extra;
      await recheckIn(k, MINE_MS);
    }
    if (added !== (Number(adds[k]) || 0)) LOG('span-adopt', { branch: job.branchName, busy: added, memory: Number(adds[k]) || 0 });
    if (added) adds[k] = added; else delete adds[k];
    if (backToNormal) {
      if (normal == null && !added) return spanDone(k, job, 'no normal time saved yet: nothing to restore');
      target = normal;                                       // null: only Busy off and the added minutes removed
    } else if (plus > 0) {
      if (normal == null) return spanFail(k, job, 'normal time unknown');
      target = Math.max(own || 0, normal + plus);
    } else target = own;
    if (!backToNormal && fixed != null && target < fixed) target = fixed;    // never below the app's normal (briefing 30 → Weevi 35)
    if (!(backToNormal && normal == null) && !(target > 0 && target < 1440 * 3)) return spanFail(k, job, 'bad time ' + target);
    if (!backToNormal && target > 180) return spanFail(k, job, target + ' min looks wrong (a typo?), over 3 hours');   // never put a typo like 450 for 45 into Weevi
    /* Busy method (Dec 2026): the Delivery time stays at the branch's normal. The extra minutes go to
       Busy (on, with the extra as its time) + "Add/Remove time for all related zones" (+extra).
       Back to normal: Busy off + the zones field gets minus what was added. A change while raised
       only adds/removes the difference. What was added is kept per branch in bxv-span-added. */
    var extra = backToNormal ? 0 : (normal != null ? target - normal : null);
    if (extra == null) return spanFail(k, job, 'normal time unknown');
    if (extra < 0) extra = 0;
    var delta = extra - added;
    var needSpan = normal != null && row.span !== normal;
    var busyOk = extra > 0 ? (row.busy && row.busySpan === extra) : !row.busy;
    // 4.40.7: when the list disagrees with this PC's save, Busy is saved again with zones 0 (delta 0): harmless if the
    // list is only late, and it fixes Busy if Weevi kept the zones but not the Busy tick (Kaslik / DD Jounieh, Dec 10 19:00).
    var setState = async function () {
      if (TEST_DRY) return;
      states[k] = backToNormal ? 'normal' : target; adds[k] = extra; if (!extra) delete adds[k];
      var o = {}; o[SPAN_STATE] = states; o[SPAN_ADDED] = adds; await sset(o);
    };
    if (!needSpan && !delta && busyOk) { await setState(); return spanDone(k, job, extra ? 'already busy +' + extra + ' min' : 'already normal'); }
    if (itemBusy) return;
    var because = plus > 0 && job.why ? ' (' + job.why + ' +' + plus + ')' : '';
    var say = extra ? 'Busy ' + extra + ' min' : 'Busy off';
    var sayZ = delta ? ', zones ' + (delta > 0 ? '+' : '') + delta : '';
    showSpan('Weevi · ' + job.branchName + ': ' + say + sayZ + because + '…');
    var op = await page('spanOpen', { id: String(job.branchId) }, 15000);
    if (!op || !op.ok) { await page('spanClose', {}, 5000); return spanFail(k, job, 'settings did not open (' + ((op && op.why) || 'no answer') + ')'); }
    // 4.40.8: what Weevi's own form shows next to what the list shows (tells "list late" from "Busy did not stick")
    LOG('span-form', { branch: job.branchName, list: row.busy ? row.busySpan : 0, form: op.busy ? (Number(op.bd) || 0) * 1440 + (Number(op.bh) || 0) * 60 + (Number(op.bm) || 0) : 0,
      formSpan: (Number(op.d) || 0) * 1440 + (Number(op.h) || 0) * 60 + (Number(op.m) || 0), listSpan: row.span, changes: op.changes, memory: added });
    // Weevi keeps unsaved values in its panel after Cancel: always put the originals back before cancelling
    var undo = async function () {
      await page('busySet', { id: String(job.branchId), busy: op.busy, bd: op.bd, bh: op.bh, bm: op.bm, changes: op.changes }, 8000);
      await page('spanSet', { id: String(job.branchId), d: op.d, h: op.h, m: op.m }, 5000);
      await page('spanClose', {}, 5000);
    };
    if (needSpan) {
      var v = hm(normal);
      var set = await page('spanSet', { id: String(job.branchId), d: v.d, h: v.h, m: v.m }, 5000);
      if (!set || !set.ok) { await undo(); return spanFail(k, job, 'the delivery time did not stick (' + ((set && set.why) || 'no answer') + ')'); }
    }
    var bv = hm(extra);
    // 4.52.0: "add / remove minutes" is never sent any more (it ran away when Weevi was slow). A branch with no main
    // zone in the links editor only gets Busy + delivery time here; its zones are not touched (alert once).
    if (delta && exactMode(job)) {
      LOG('exact-no-main-zone', { branch: job.branchName, delta: delta });
      try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', title: wTitle(job, 'Zones not changed', job.branchName), message: 'This branch has no main zone in the links editor, so its zone times were not changed (only Busy). Add its main zone in the links editor.' }, function () { void chrome.runtime.lastError; }); } catch (x) {}
      delta = 0;
    }
    var bs = await page('busySet', { id: String(job.branchId), busy: extra > 0, bd: bv.d, bh: bv.h, bm: extra > 0 ? bv.m : null, changes: delta ? String(delta) : '' }, 8000);
    if (!bs || !bs.ok) { await undo(); return spanFail(k, job, 'Busy / zones did not stick (' + ((bs && bs.why) || 'no answer') + ')'); }
    if (TEST_DRY) {
      await undo();
      LOG('dry-span', { branch: job.branchName, busy: extra, zones: delta, span: needSpan ? row.span + '→' + normal : 'same' });
      showSpan('TEST MODE · ' + job.branchName + ': would set ' + say + sayZ + '. Not saved.');
      return spanDone(k, job, 'TEST ok · not saved');
    }
    /* The zones field is not a setting but an action: once SAVE is pressed Weevi may apply it even when
       it answers late. So what was added is written down BEFORE pressing SAVE, and a retry never adds it
       again (Dec 2026: a slow save + 3 retries put +10 three times on one branch). */
    var before = { st: states[k], add: adds[k] };
    await setState();
    var sv = await page('spanSave', { id: String(job.branchId) }, 60000);
    if (!sv || !sv.ok) {
      if (sv && sv.clicked === false) {                       // SAVE was never pressed: nothing changed in Weevi
        if (before.st == null) delete states[k]; else states[k] = before.st;
        if (before.add == null) delete adds[k]; else adds[k] = before.add;
        var ro = {}; ro[SPAN_STATE] = states; ro[SPAN_ADDED] = adds; await sset(ro);
        await undo(); return spanFail(k, job, 'SAVE button not found');
      }
      // pressed but no clear answer: close the panel and look at the Branches list. Busy shows the new
      // minutes = saved (zones included). Busy was already right before (the record was lost) = keep it
      // counted, never add twice. Otherwise not saved: undo the record, keep a "maybe" note checked next run.
      await page('spanClose', {}, 5000);
      var landed = busyOk;
      for (var lt = 0; lt < 6 && !landed; lt++) {
        await sleep(5000);
        var chk = await spanWaitList(true);
        if (!chk || !chk.fresh) continue;                   // an old list proves nothing
        var rr = chk.rows.filter(function (x) { return x.id === String(job.branchId); })[0];
        landed = !!(rr && (extra > 0 ? rr.busy && rr.busySpan === extra : !rr.busy));
      }
      LOG('span-unsure', { branch: job.branchName, brand: String(job.brand || ''), busy: extra, zones: delta, landed: landed, why: (sv && sv.why) || 'no answer' });
      if (landed) {
        await mineSet(k, extra, [listAdded, added]);
        await ledgerAdd(k, job, added, delta, extra, 'saved (Weevi slow)');                   // 4.40.3: was missing (zones -5 / +25 after a slow save, then a change < 10 min)
        showSpan('✓ Weevi · ' + job.branchName + ': ' + say + sayZ + because + ' (Weevi was slow).');
        return spanDone(k, job, say + sayZ + ' (saved, Weevi answered late)');
      }
      if (before.st == null) delete states[k]; else states[k] = before.st;
      if (before.add == null) delete adds[k]; else adds[k] = before.add;
      pn = (await sget([SPAN_PEND]))[SPAN_PEND] || {};
      pn[k] = { extra: extra, at: Date.now(), prev: [listAdded, added], delta: delta, base: added };
      var ro2 = {}; ro2[SPAN_STATE] = states; ro2[SPAN_ADDED] = adds; ro2[SPAN_PEND] = pn; await sset(ro2);
      return spanFail(k, job, 'SAVE did not finish');
    }
    LOG('span-saved', { branch: job.branchName, brand: String(job.brand || ''), busy: extra, zones: delta, added: extra, span: needSpan ? normal : row.span });
    await mineSet(k, extra, [listAdded, added]);                       // Weevi answered the SAVE: this is now what the zones hold
    await ledgerAdd(k, job, added, delta, extra, 'saved');
    var ok = false, r2 = null;
    for (var t = 0; t < 6 && !ok; t++) {
      await sleep(1200);
      var again = await spanWaitList(true);
      r2 = again && again.rows.filter(function (x) { return x.id === String(job.branchId); })[0];
      ok = !!(r2 && (extra > 0 ? r2.busy && r2.busySpan === extra : !r2.busy) && (normal == null || r2.span === normal));
    }
    if (!ok) {
      // Weevi answered the SAVE but its list is still old: NOT a failure, and never a reason to save the zones
      // change again. The branch is read again in 10 minutes, when the list has caught up.
      LOG('span-list-late', { branch: job.branchName, saved: extra, list: r2 ? (r2.busy ? r2.busySpan : 0) : '?' });
      await recheckIn(k, MINE_MS + 30000);
      showSpan('✓ Weevi · ' + job.branchName + ': saved (' + say + '); Weevi is slow to show it, checked again in 10 min.');
      return spanDone(k, job, say + sayZ + ' (saved; Weevi list late, checked again in 10 min)');
    }
    showSpan('✓ Weevi · ' + job.branchName + ': ' + (extra ? 'Busy ' + extra + ' min' : 'back to normal, Busy off') + sayZ + because + '.');
    return spanDone(k, job, say + sayZ + (needSpan ? ', delivery ' + row.span + ' → ' + normal : ''));
  }
  try {
    chrome.storage.onChanged.addListener(function (c, a) {
      if (a !== 'local') return;
      if (c['bxv-cur-weevi'] && !c['bxv-cur-weevi'].newValue) curPending = null;   // the written-down job ended (any tab)
      if (c[SPAN_JOBS]) setTimeout(spanKick, 500);
      if (c['bxv-zones-fixed'] && c['bxv-zones-fixed'].newValue) {
        var zf = c['bxv-zones-fixed'].newValue || {};
        Object.keys(zf).forEach(function (zk) { if (Date.now() - Number(zf[zk]) < 120000) zonesFixed(zk); });
      }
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
        try { sendResponse({ ok: true, sys: 'weevi', busy: !!(itemBusy || spanBusy), wait: agentWait, beat: itemBusy ? itemBeat : beat, signedIn: weeviSignedIn(), task: running }); } catch (e) {}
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

/* Briefing View — runs inside the Weevi page (it needs Weevi's own grid and
   window). It answers requests from weevi.js (the extension helper) through
   page events. What it may do:
     - list the items of the Items grid (all on one page),
     - tick / untick item checkboxes,
     - open Weevi's own "Make Sold Out In Branch" / "Make In Stock In Branch"
       window (Items) or "Make Unavailable / Available In Branch" (Options &
       modifiers) and choose the branch, or close that window (Cancel).
   It NEVER presses "Apply": the agent does (or weevi.js after its checks).
   Branches page (delivery time sync): list the branches with their Delivery Span,
   open one branch's Location Settings, set its Delivery Span, SAVE / close it. */
(function () {
  if (window.chrome && chrome.runtime && typeof chrome.runtime.getManifest === 'function') return;   // old Chrome: this copy is in the extension's world, the page copy is injected separately
  if (window.__bxwPageHelper) return;
  window.__bxwPageHelper = true;

  function reply(id, data) {
    document.dispatchEvent(new CustomEvent('bxw-res', { detail: JSON.stringify({ id: id, data: data }) }));
  }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function grid() {
    var $ = window.jQuery; if (!$) return null;
    var g = $('.tableGrid').first().data('kendoGrid');
    return g && g.dataSource ? g : null;
  }
  function modal() { return document.querySelector('.availabilityModal'); }
  function modalOpen() { var m = modal(); if (!m || m.classList.contains('ng-hide')) return false; var r = m.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(m).display !== 'none'; }
  function api() { try { return JSON.parse(localStorage.getItem('ss-bk.theBaseUrl')) || ''; } catch (e) { return ''; } }

  // 4.42.7: one "load all" request at a time (a second one used to start a new 5000-row query while the first was
  // still running on a slow Weevi, so neither finished in time). fresh = ask Weevi again (after Apply).
  var inFlight = null;
  function queryAll(g) {
    if (inFlight && inFlight.g === g) return inFlight.p;
    var ds = g.dataSource;
    var p = new Promise(function (res) {
      var done = false; var fin = function (ok) { if (!done) { done = true; res(ok === true); } };
      g.one('dataBound', function () { fin(true); }); setTimeout(function () { fin(false); }, 28000);
      ds.query({ page: 1, pageSize: 5000, sort: ds.sort(), filter: [] });
    });
    var me = { g: g, p: p };
    inFlight = me;
    p.then(function () { if (inFlight === me) inFlight = null; });
    return p;
  }
  async function loadAll(fresh) {
    var g = grid(); if (!g) return { ok: false, why: 'no-grid' };
    var ds = g.dataSource, got = false;
    if (fresh || ds.pageSize() < 5000 || (ds.filter() && (ds.filter().filters || []).length) || ds.total() > ds.data().length) {
      got = await queryAll(g);                          // 4.45.1: true only when Weevi really answered (not the 28 s timeout)
      if (grid() !== g) return { ok: false, why: 'page changed' };
    }
    if (ds.total() > ds.data().length) return { ok: false, why: 'not-all-loaded (' + ds.data().length + ' of ' + ds.total() + ')' };
    var items = ds.data().map(function (x) {
      return { id: String(x.id), title: String(x.title || ''), published: !!x.isPublished,
        soldOut: String(x.soldOutInBranches || ''), notAvailable: String(x.notAvailableInBranches || '') };
    });
    // which page this grid belongs to: options have no "sold out" column
    var first = ds.data()[0];
    var kind = first && first.soldOutInBranches === undefined && first.availableInBranches !== undefined ? 'options' : 'products';
    return { ok: true, items: items, total: ds.total(), kind: kind, fresh: got };
  }

  function boxes() { return document.querySelectorAll('.tableGrid tbody tr .for-controls'); }
  function select(ids) {
    var $ = window.jQuery, want = {}, found = 0;
    (ids || []).forEach(function (i) { want[String(i)] = true; });
    Array.prototype.forEach.call(boxes(), function (cb) {
      var on = !!want[cb.value];
      if (cb.checked !== on) { cb.checked = on; $(cb).trigger('change'); }
      if (on) found++;
    });
    return { ok: true, found: found };
  }

  async function open(op, branchId, type) {
    var $ = window.jQuery;
    type = type === 'availability' ? 'availability' : 'stockManagment';   // options page / items page
    var call = "OpenAvailabilityModal('" + type + "', " + (op ? 'true' : 'false') + ')';
    var a = Array.prototype.filter.call(document.querySelectorAll('[ng-click]'), function (e) {
      return (e.getAttribute('ng-click') || '').replace(/\s+/g, ' ').indexOf(call) >= 0;
    })[0];
    if (!a) return { ok: false, why: 'no-menu' };
    a.click();
    for (var i = 0; i < 20 && !modalOpen(); i++) await sleep(150);
    if (!modalOpen()) return { ok: false, why: 'no-window' };
    var sel = modal().querySelector('select');
    if (!sel || !sel.querySelector('option[value="' + String(branchId) + '"]')) return { ok: false, why: 'no-branch' };
    $(sel).val(String(branchId)).trigger('change');
    await sleep(250);
    var sc = window.angular ? window.angular.element(sel).scope() : null;
    var pick = function (k) { var s = sc; while (s) { if (s[k] !== undefined) return s[k]; s = s.$parent; } return undefined; };
    return { ok: true,
      title: (modal().innerText || '').replace(/\s+/g, ' ').slice(0, 40),
      branchId: String(pick('availabilityBranchId') || ''),
      branchName: sel.options[sel.selectedIndex] ? sel.options[sel.selectedIndex].textContent.trim() : '',
      type: String(pick('branchChangeType') || ''), op: pick('branchChangeOperation'),
      ids: (pick('branchChangeIds') || []).map(String) };
  }

  function cancel() {
    var m = modal(); if (!m || !modalOpen()) return { ok: true };
    var c = Array.prototype.filter.call(m.querySelectorAll('[ng-click]'), function (e) {
      return /CloseAvailabilityModal/.test(e.getAttribute('ng-click') || '');
    })[0];
    if (c) c.click();
    return { ok: true };
  }

  /* ---------- Branches page: Delivery Span ---------- */
  // 4.40.6: Branches is a paged list. A branch on page 2 (Tripoli, the newest) was "not found in Weevi" and its
  // Location Settings row was not on screen. Show every branch on one page (no search filter) before reading / opening.
  async function allBranches(g) {
    var ds = g.dataSource;
    var filtered = ds.filter() && (ds.filter().filters || []).length;
    if (ds.pageSize() && ds.pageSize() < 500 || filtered || ds.total() > ds.view().length) {
      await new Promise(function (res) {
        var done = false; var fin = function () { if (!done) { done = true; res(); } };
        g.one('dataBound', fin); setTimeout(fin, 25000);
        ds.query({ page: 1, pageSize: 500, sort: ds.sort(), filter: [] });
      });
    }
    return ds.total() <= ds.view().length;
  }
  // 4.40.9: Weevi's own server data (api/branches/GetAll, what the Branches and Zones screens are built from),
  // read fresh with Weevi's own sign-in: every branch (Busy, Busy minutes) and every zone (delivery span) at once.
  // Read only, no screen change (checked live on dash.weevi.com, Dec 11 2026: 311 rows, ~1 s).
  async function serverAll() {
    var ng = window.angular, inj = ng && ng.element(document.body).injector && ng.element(document.body).injector();
    if (!inj) return { ok: false, why: 'no-angular' };
    var base = String(api() || '').replace(/\/+$/, ''); if (!/^https:\/\/[a-z0-9.-]+\.weevi\.com$/i.test(base)) return { ok: false, why: 'no-api' };
    var cid = ''; try { cid = String(JSON.parse(localStorage.getItem('ss-bk.countryId')) || ''); } catch (e) {}
    if (!/^\d{1,6}$/.test(cid)) return { ok: false, why: 'no-country' };
    var r = await inj.get('$http').get(base + '/api/branches/GetAll?countryId=' + cid + '&_=' + Date.now(), { cache: false });
    var a = r && Array.isArray(r.data) ? r.data : null;
    if (!a || !a.length) return { ok: false, why: 'empty answer' };
    return { ok: true, at: Date.now(), all: a };
  }
  async function zonesList() {
    var r = await serverAll(); if (!r.ok) return r;
    return { ok: true, at: r.at, rows: r.all.map(function (x) {
      return { kind: x.elementType === 'polygon' ? 'zone' : 'branch', id: x.id, branchId: x.branchId, title: String(x.title || ''),
        span: Number(x.deliverySpan), busy: !!x.isRush, busySpan: Number(x.rushDeliverySpan) || 0 };
    }) };
  }
  async function spanList(refresh) {
    var g = grid(); if (!g) return { ok: false, why: 'no-grid' };
    var first = g.dataSource.data()[0];
    if (!first || first.deliverySpan === undefined) return { ok: false, why: 'not-branches' };
    if (!formBranch() && !(await allBranches(g))) return { ok: false, why: 'not-all-branches (' + g.dataSource.view().length + ' of ' + g.dataSource.total() + ')' };
    var fresh = false;
    if (refresh) {
      // fresh = Weevi really sent the list again (dataBound); a timeout keeps the OLD list = not fresh
      await new Promise(function (res) {
        var done = false; var fin = function (ok) { if (!done) { done = true; fresh = !!ok; res(); } };
        g.one('dataBound', function () { fin(true); }); setTimeout(function () { fin(false); }, 25000); g.dataSource.read();
      });
    }
    // 4.40.9: the table keeps its own copy and was found stale for 17 min (Dec 10-11). Weevi's server answer is the
    // truth: when it answers, the branches come from it (same fields); the table is only the fallback.
    if (refresh) {
      try {
        var sv = await serverAll();
        var br = sv.ok ? sv.all.filter(function (x) { return x.elementType !== 'polygon'; }) : [];
        if (br.length) return { ok: true, fresh: true, server: true, rows: br.map(function (x) {
          return { id: String(x.id), title: String(x.title || ''), span: x.deliverySpan == null ? null : Number(x.deliverySpan), delivery: !!x.deliveryBranch,
            busy: !!x.isRush, paused: !!x.isBusy, busySpan: x.rushDeliverySpan == null ? null : Number(x.rushDeliverySpan) };
        }) };
      } catch (e) {}
    }
    return { ok: true, fresh: fresh, rows: g.dataSource.data().map(function (x) {
      return { id: String(x.id), title: String(x.title || ''), span: x.deliverySpan == null ? null : Number(x.deliverySpan), delivery: !!x.deliveryBranch,
        busy: !!x.isRush, paused: !!x.isBusy, busySpan: x.rushDeliverySpan == null ? null : Number(x.rushDeliverySpan) };
    }) };
  }
  // Weevi's edit panel stays in the page when closed: it only slides off the screen to the right.
  // So "open" = the panel is on the screen, not just present.
  function onScreen(el) {
    var box = el && (el.closest('.editSlider-container') || el.closest('.editSlider') || el);
    if (!box) return false;
    var r = box.getBoundingClientRect();
    return r.width > 0 && r.left < window.innerWidth - 20 && r.right > 20;
  }
  function formBranch() {
    var sel = Array.prototype.filter.call(document.querySelectorAll('[ng-model="branch.deliverySpanMinute"]'), onScreen)[0] || null;
    var sc = sel && window.angular ? window.angular.element(sel).scope() : null;
    return sc && sc.branch ? { sel: sel, sc: sc, b: sc.branch } : null;
  }
  async function spanOpen(id) {
    var g = grid(); if (!g) return { ok: false, why: 'no-grid' };
    if (formBranch()) return { ok: false, why: 'form-open' };
    await allBranches(g);
    var tr = Array.prototype.filter.call(g.tbody[0].querySelectorAll('tr'), function (r) { var di = g.dataItem(r); return di && String(di.id) === String(id); })[0];
    if (!tr) return { ok: false, why: 'no-row' };
    var btn = Array.prototype.filter.call(tr.querySelectorAll('div'), function (e) { return e.textContent.trim() === 'Location Settings'; })[0];
    if (!btn) return { ok: false, why: 'no-settings-button' };
    btn.click();
    var f = null;
    for (var i = 0; i < 50; i++) { f = formBranch(); if (f && String(f.b.id) === String(id)) break; await sleep(150); }
    if (!f) return { ok: false, why: 'no-form' };
    if (String(f.b.id) !== String(id)) return { ok: false, why: 'other-branch', got: String(f.b.id) };
    await sleep(300);
    return { ok: true, id: String(f.b.id), title: String(f.b.title || ''), d: Number(f.b.deliverySpanDay) || 0, h: Number(f.b.deliverySpanHour) || 0, m: Number(f.b.deliverySpanMinute) || 0,
      busy: !!f.b.isRush, bd: Number(f.b.rushDeliverySpanDay) || 0, bh: Number(f.b.rushDeliverySpanHour) || 0, bm: Number(f.b.rushDeliverySpanMinute) || 0,
      changes: f.b.deliverySpanChanges == null ? '' : String(f.b.deliverySpanChanges) };
  }
  /* Busy method: Busy on/off, the Busy time (d/h/m) and "Add/Remove time for all related zones"
     (+/- minutes). Busy is switched with its own toggle (like the agent); the rest is set in the form. */
  async function busySet(p) {
    var f = formBranch(); if (!f) return { ok: false, why: 'no-form' };
    if (String(f.b.id) !== String(p.id)) return { ok: false, why: 'other-branch' };
    // Weevi: "Busy" = branch.isRush (its time = rushDeliverySpan). branch.isBusy is the PAUSED toggle: never touched.
    var paused = !!f.b.isBusy;
    if (!!f.b.isRush !== !!p.busy) {
      var box = Array.prototype.filter.call(document.querySelectorAll('[ng-model="branch.isRush"]'), onScreen)[0];
      if (!box) return { ok: false, why: 'no-busy-toggle' };
      box.click();
      for (var i = 0; i < 20 && !!f.b.isRush !== !!p.busy; i++) await sleep(100);
      if (!!f.b.isRush !== !!p.busy) f.sc.$apply(function () { f.b.isRush = !!p.busy; });
      await sleep(400);
    }
    if (!!f.b.isBusy !== paused) f.sc.$apply(function () { f.b.isBusy = paused; });   // Paused stays exactly as it was
    var put = function (k, v) { var cur = f.b[k]; f.b[k] = typeof cur === 'string' ? String(v) : Number(v); };
    if (p.busy && p.bm != null) f.sc.$apply(function () { put('rushDeliverySpanDay', p.bd || 0); put('rushDeliverySpanHour', p.bh || 0); put('rushDeliverySpanMinute', p.bm); });
    var txt = p.changes == null ? '' : String(p.changes);
    var inp = Array.prototype.filter.call(document.querySelectorAll('[ng-model="branch.deliverySpanChanges"]'), onScreen)[0];
    if (txt !== '' && !inp) return { ok: false, why: 'no-zones-field' };
    if (inp) {
      inp.focus(); inp.value = txt;
      inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); inp.blur();
    }
    if (String(f.b.deliverySpanChanges == null ? '' : f.b.deliverySpanChanges) !== txt) f.sc.$apply(function () { f.b.deliverySpanChanges = txt; });
    await sleep(200);
    var ok = !!f.b.isRush === !!p.busy && !!f.b.isBusy === paused && String(f.b.deliverySpanChanges == null ? '' : f.b.deliverySpanChanges) === txt &&
      (!p.busy || p.bm == null || (Number(f.b.rushDeliverySpanDay) === (p.bd || 0) && Number(f.b.rushDeliverySpanHour) === (p.bh || 0) && Number(f.b.rushDeliverySpanMinute) === p.bm));
    return { ok: ok, why: ok ? '' : 'value-did-not-stick', busy: !!f.b.isRush, paused: !!f.b.isBusy, changes: f.b.deliverySpanChanges,
      b: [f.b.rushDeliverySpanDay, f.b.rushDeliverySpanHour, f.b.rushDeliverySpanMinute] };
  }
  function spanSet(p) {
    var f = formBranch(); if (!f) return { ok: false, why: 'no-form' };
    if (String(f.b.id) !== String(p.id)) return { ok: false, why: 'other-branch' };
    var put = function (k, v) { var cur = f.b[k]; f.b[k] = typeof cur === 'string' ? String(v) : Number(v); };
    f.sc.$apply(function () { put('deliverySpanDay', p.d); put('deliverySpanHour', p.h); put('deliverySpanMinute', p.m); });
    var dSel = Array.prototype.filter.call(document.querySelectorAll('[ng-model="branch.deliverySpanDay"]'), onScreen)[0];
    var hSel = Array.prototype.filter.call(document.querySelectorAll('[ng-model="branch.deliverySpanHour"]'), onScreen)[0];
    var ok = Number(f.b.deliverySpanDay) === p.d && Number(f.b.deliverySpanHour) === p.h && Number(f.b.deliverySpanMinute) === p.m &&
      (!dSel || dSel.value === String(p.d)) && (!hSel || hSel.value === String(p.h)) && f.sel.value === String(p.m);
    return { ok: ok, why: ok ? '' : 'value-did-not-stick', d: f.b.deliverySpanDay, h: f.b.deliverySpanHour, m: f.b.deliverySpanMinute, shown: [dSel && dSel.value, hSel && hSel.value, f.sel.value] };
  }
  async function spanSave(id) {
    var f = formBranch(); if (!f || String(f.b.id) !== String(id)) return { ok: false, why: 'no-form' };
    var save = Array.prototype.filter.call(document.querySelectorAll('[ng-click]'), function (e) {
      return onScreen(e) && /SubmitBranchForm\(submissionOptions\.saveAndGoBack\)/.test(e.getAttribute('ng-click') || '') && /save/i.test(e.textContent);
    })[0];
    if (!save) return { ok: false, why: 'no-save-button', clicked: false };
    save.click();
    // Weevi can take long when "Add/Remove time for all related zones" has minutes: wait up to 45 s
    for (var i = 0; i < 300 && formBranch(); i++) await sleep(150);
    if (!formBranch()) return { ok: true, clicked: true };
    // 4.62.6: what Weevi shows on the screen (a red message / toast), so the log says WHY it did not save
    var msg = Array.prototype.filter.call(document.querySelectorAll('.toast, .toast-message, .alert-danger, .text-danger, .has-error, .help-block, [class*="error"]'), onScreen)
      .map(function (e) { return (e.textContent || '').replace(/\s+/g, ' ').trim(); }).filter(Boolean).join(' | ').slice(0, 160);
    return { ok: false, why: 'form-still-open' + (msg ? ': ' + msg : ''), clicked: true };
  }
  async function spanClose() {
    if (!formBranch()) return { ok: true };
    // the branch panel's own CANCEL sits next to its SAVE (same action bar)
    var save = Array.prototype.filter.call(document.querySelectorAll('[ng-click="SubmitBranchForm(submissionOptions.saveAndGoBack)"]'), onScreen)[0];
    var bar = save, c = null;
    for (var i = 0; i < 5 && bar && !c; i++) { bar = bar.parentElement; c = bar && bar.querySelector('.btn-cancel'); }
    if (!c) c = Array.prototype.filter.call(document.querySelectorAll('[ng-click="CloseSlider()"]'), onScreen)[0];
    if (c) c.click();
    for (var w = 0; w < 30 && formBranch(); w++) await sleep(100);
    return { ok: !formBranch() };
  }

  /* Every command and its values are checked before anything runs: only the commands the Weevi helper sends,
     with numbers in a sane range (a branch id, days ≤ 9, hours ≤ 99, minutes ≤ 999, zones change ±240).
     Anything else is refused and nothing on the page is touched. */
  var IDRX = /^\d{1,9}$/;
  function intIn(v, lo, hi) { return v === null || v === undefined || v === '' || (/^-?\d+$/.test(String(v)) && Number(v) >= lo && Number(v) <= hi); }
  function badArgs(cmd, p) {
    switch (cmd) {
      case 'load': return p.fresh !== undefined && typeof p.fresh !== 'boolean';
      case 'info': case 'cancel': case 'spanClose': case 'zonesList': return false;
      case 'spanList': return p.refresh !== undefined && typeof p.refresh !== 'boolean';
      case 'select': return !Array.isArray(p.ids) || p.ids.length > 5000 || !p.ids.every(function (x) { return /^\d{1,12}$/.test(String(x)); });
      case 'open': return !IDRX.test(String(p.branchId)) || ['availability', 'stockManagment'].indexOf(p.type) < 0;
      case 'spanOpen': case 'spanSave': return !IDRX.test(String(p.id));
      case 'spanSet': return !IDRX.test(String(p.id)) || !intIn(p.d, 0, 9) || !intIn(p.h, 0, 99) || !intIn(p.m, 0, 999);
      case 'busySet': return !IDRX.test(String(p.id)) || [true, false, null, undefined, 0, 1].indexOf(p.busy) < 0 || !intIn(p.bd, 0, 9) || !intIn(p.bh, 0, 99) || !intIn(p.bm, 0, 999) ||
        !(p.changes === '' || p.changes === undefined || p.changes === null);   // 4.60.0: "Add/Remove time for all related zones" is NEVER typed (it ran away when Weevi was slow)
      default: return true;
    }
  }
  document.addEventListener('bxw-cmd', function (ev) {
    if (typeof ev.detail !== 'string' || ev.detail.length > 200000) return;
    var req; try { req = JSON.parse(ev.detail); } catch (e) { return; }
    if (!req || typeof req !== 'object' || typeof req.cmd !== 'string') return;
    var id = req.id, p = req.args && typeof req.args === 'object' ? req.args : {};
    if (typeof id !== 'string' || id.length > 80) return;
    if (badArgs(req.cmd, p)) { reply(id, { ok: false, why: 'refused: bad command or values' }); return; }
    Promise.resolve().then(function () {
      if (req.cmd === 'info') return { ok: true, api: api(), grid: !!grid(), open: modalOpen() };
      if (req.cmd === 'load') return loadAll(p.fresh === true);
      if (req.cmd === 'select') return select(p.ids);
      if (req.cmd === 'open') return open(!!p.op, p.branchId, p.type);
      if (req.cmd === 'cancel') return cancel();
      if (req.cmd === 'spanList') return spanList(!!p.refresh);
      if (req.cmd === 'spanOpen') return spanOpen(p.id);
      if (req.cmd === 'spanSet') return spanSet(p);
      if (req.cmd === 'busySet') return busySet(p);
      if (req.cmd === 'spanSave') return spanSave(p.id);
      if (req.cmd === 'spanClose') return spanClose();
      if (req.cmd === 'zonesList') return zonesList();
      return { ok: false, why: 'unknown' };
    }).then(function (d) { reply(id, d); }, function (e) { reply(id, { ok: false, why: String(e && e.message || e) }); });
  });
})();

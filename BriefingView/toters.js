/* Briefing View — Toters helper (runs on merchant.totersapp.com)
   What it does:
   1. picks the right store in the "Store Restriction" list,
   2. types an item name in the Items search box and presses Search,
   3. shows a small checklist of the items the agent has to change,
   4. Fast mode (on by default): opens the item's availability window, chooses
      "Unavailable Today" (or "Available"), presses "Update availability" and
      checks that "Update only in <this store>" is selected.
   For ITEMS it never presses "Confirm changes": the agent checks the window and
   presses it. For MODIFIERS (set one by one by the manager in the links editor)
   it presses Confirm itself, but only after every check passed (right option
   shown, right store, "Update only in" selected, "all stores" not selected),
   then re-opens the add-ons to check the option really changed, and logs it.
   It never touches "Update in all available stores". */
(function () {
  'use strict';
  if (window.__bxvTotersLoaded) return;
  window.__bxvTotersLoaded = true;

  var running = null;          // id of the task being shown
  var panel = null;

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  // ‘N’ = 'N'; emoji Toters adds to names are ignored ("No Bun Burger🌶️" = "No Bun Burger")
  function key(s) { return norm(String(s == null ? '' : s).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, '')).replace(/[\u2018\u2019\u02BC`´]/g, "'").toLowerCase(); }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function waitFor(fn, timeout) {
    var end = Date.now() + (timeout || 10000);
    return new Promise(function (resolve) {
      function check() {
        var v = null;
        try { v = fn(); } catch (e) { v = null; }
        if (v) { stop(); return resolve(v); }
        if (Date.now() > end) { stop(); return resolve(null); }
        t = setTimeout(check, 80);
      }
      // In a background tab Chrome slows timers down: also check on every page change
      var t = null, mo = null, busy = false;
      function stop() { clearTimeout(t); if (mo) { mo.disconnect(); mo = null; } }
      try { mo = new MutationObserver(function () { if (busy) return; busy = true; Promise.resolve().then(function () { busy = false; if (mo) { clearTimeout(t); check(); } }); });
        mo.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true }); } catch (e) {}
      (function () { check(); })();
    });
  }

  /* ---------------- page pieces ---------------- */
  function storeSelect() { return document.querySelector('md-select.md-select-store'); }
  function storeLabel() {
    var v = document.querySelector('md-select.md-select-store md-select-value');
    return v ? norm(v.textContent) : '';
  }
  function searchBox() { return document.getElementById('search'); }
  function searchButton() {
    var bs = document.querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) {
      if (/vm\.search\(\)/.test(bs[i].getAttribute('ng-click') || '')) return bs[i];
    }
    return null;
  }
  // Every item row in the table, hidden ones included (to know when Toters redrew it)
  function rawRows() {
    return Array.prototype.filter.call(document.querySelectorAll('table tbody tr, md-table-container tbody tr'),
      function (tr) { return tr.querySelectorAll('td').length >= 3; });
  }
  function rowNames() {
    // Item names shown in the Items table
    var out = [];
    document.querySelectorAll('table tbody tr, md-table-container tbody tr').forEach(function (tr) {
      var tds = tr.querySelectorAll('td');
      if (tds.length < 3) return;
      // An item set to "Hidden Permanent" in Toters is not on the menu: never use it
      var av = tr.querySelector('availability-selection');
      if (av && /hidden\s*permanent/i.test(av.textContent)) return;
      out.push({ tr: tr, name: norm(tds[1].textContent), id: norm(tds[0].textContent), cat: norm(tds[2].textContent) });
    });
    return out;
  }

  function dialogTitle(d) { var h = d.querySelector('h2'); return h ? key(h.textContent) : ''; }
  function findDialog(title) {
    var ds = document.querySelectorAll('md-dialog'), hit = null;
    for (var i = 0; i < ds.length; i++) if (dialogTitle(ds[i]) === title) hit = ds[i];
    return hit;
  }
  // A dialog is ready when its opening animation is over (or after 2.5 s at most)
  async function settled(d) {
    await waitFor(function () {
      if (!document.body.contains(d)) return true;
      return !/md-transition-in-add|ng-enter|ng-animate/.test(d.className + ' ' +
        Array.prototype.map.call(d.querySelectorAll('.ng-enter, .ng-animate'), function () { return 'ng-enter'; }).join(' '));
    }, 2500);
    await sleep(120);
  }
  function anyDialog() { return !!document.querySelector('md-dialog'); }
  // An availability option is chosen: class "active", or its radio is checked
  function isOn(o) {
    return !!(o && (o.classList.contains('active') || o.classList.contains('selected') ||
      o.querySelector('.active, .md-checked, [aria-checked="true"], input:checked')));
  }
  function buttonIn(d, re) {
    var bs = d.querySelectorAll('button');
    for (var i = 0; i < bs.length; i++) if (re.test(norm(bs[i].textContent))) return bs[i];
    return null;
  }
  function rowStatus(tr) {
    var a = tr && tr.querySelector('availability-selection');
    return a ? norm(a.textContent).replace(/^edit\s*/i, '') : '';
  }
  function statusIs(st, off) { return off ? /^(unavailable|hid)/i.test(st) : /^available/i.test(st); }
  function exactRow(name, cat) {          // only an exact (case-insensitive) name match
    var want = key(name);
    var m = rowNames().filter(function (r) { return key(r.name) === want; });
    if (cat) m = m.filter(function (r) { return key(r.cat) === key(cat); });   // e.g. Chicken Burger: Burgers vs Kid's Specials
    return m.length === 1 ? m[0] : null;
  }
  function itemLabel(it) {
    var n = it.name + (it.cat && /kid/i.test(it.cat) ? ' (Kids)' : '');
    return it.mod ? it.mod.option + ' · in ' + n : n;            // a modifier: "Orange Juice · in Beef Burger (Kids)"
  }

  /* ---------- modifiers (add-ons of an item) ----------
     Item row -> 📝 add-ons window -> group tab (e.g. "Choose Beverage") -> the
     option's own Availability pencil. Only that pencil is ever clicked: the
     option's name and price cells in that window are editable. */
  function addonsDialog() {
    var ds = document.querySelectorAll('md-dialog');
    for (var k = ds.length - 1; k >= 0; k--) if (ds[k].querySelector('md-tab-item')) return ds[k];
    return null;
  }
  function closeAddons() {
    var d = addonsDialog(); if (!d) return;
    var ev = { key: 'Escape', keyCode: 27, which: 27, bubbles: true };
    try { d.dispatchEvent(new KeyboardEvent('keydown', ev)); document.body.dispatchEvent(new KeyboardEvent('keydown', ev)); } catch (e) {}
  }
  async function openModifier(row, mod) {
    var btn = row.tr.querySelector('[ng-click^="vm.showItemAddonsDialog"]');
    if (!btn) return { err: 'This item has no add-ons button on Toters.' };
    click(btn);
    var d = await waitFor(addonsDialog, 6000);
    if (!d) return { err: 'The add-ons window did not open.' };
    await settled(d);
    var tab = null;
    d.querySelectorAll('md-tab-item').forEach(function (t) { if (key(t.textContent) === key(mod.group)) tab = t; });
    if (!tab) { closeAddons(); return { err: 'Group "' + mod.group + '" is not in this item\'s add-ons.' }; }
    if (!/md-active/.test(tab.className)) click(tab);
    var optRow = await waitFor(function () {
      var cont = d.querySelector('md-tab-content.md-active') || d;
      var rows = cont.querySelectorAll('table tbody tr'), hit = null;
      for (var k = 0; k < rows.length; k++) {
        var td = rows[k].querySelector('td');
        if (td && key(td.textContent) === key(mod.option) && rows[k].querySelector('availability-selection')) hit = rows[k];
      }
      return hit;
    }, 4000);
    if (!optRow) { closeAddons(); return { err: 'Option "' + mod.option + '" is not in ' + mod.group + '.' }; }
    var av = optRow.querySelector('availability-selection');
    if (/hidden\s*permanent/i.test(av.textContent)) { closeAddons(); return { err: 'hidden' }; }
    var pen = optRow.querySelector('[ng-click*="selectAvailabilityStatus"]');
    if (!pen) { closeAddons(); return { err: 'The option\'s edit button was not found.' }; }
    return { pen: pen, status: rowStatus(optRow) };
  }
  function setFast(v) { try { localStorage.setItem('bxt-fast', v ? '1' : '0'); } catch (e) {} }
  function isFast() { try { return localStorage.getItem('bxt-fast') !== '0'; } catch (e) { return true; } }

  /* Clicks on Toters run inside the page itself (like a real click by the agent).
     A click sent from the extension's own side is sometimes ignored by Toters'
     windows, which is why "Unavailable Today" did not stick on some PCs.
     The page helper only clicks elements the extension marked; it never
     clicks "Confirm changes". The one automatic Confirm (Toters modifiers, after
     all checks) is a plain click from this script, see prepare(). */
  // toters-page.js is a tiny file from the extension, loaded into the page.
  // (An inline script is not allowed by Chrome for extensions, so it must be a file.)
  var pageHelper = false;
  function installPageHelper() {
    if (pageHelper) return;
    pageHelper = true;
    try {
      var sc = document.createElement('script');
      sc.src = chrome.runtime.getURL('toters-page.js');
      sc.onload = function () { sc.remove(); };
      (document.head || document.documentElement).appendChild(sc);
    } catch (e) { /* not possible: plain clicks are used */ }
  }
  installPageHelper();                     // load it early, so it is ready for the first click
  function click(el) {
    if (!el) return;
    installPageHelper();
    var old = document.querySelectorAll('[data-bxt-click]');
    for (var i = 0; i < old.length; i++) old[i].removeAttribute('data-bxt-click');
    document.documentElement.removeAttribute('data-bxt-clicked');
    el.setAttribute('data-bxt-click', '1');
    document.dispatchEvent(new CustomEvent('bxt-click'));
    if (document.documentElement.getAttribute('data-bxt-clicked') !== '1') {   // helper not there
      el.removeAttribute('data-bxt-click');
      el.click();
    }
    document.documentElement.removeAttribute('data-bxt-clicked');
  }
  function storeListOpen() { return !!document.querySelector('.md-select-menu-container.md-active'); }

  /* ---------------- actions ---------------- */
  // The store is really selected only when: the label shows it, the list is
  // closed, and Toters marks that store's option as the selected one.
  function storeIsSelected(id, name) {
    if (storeListOpen()) return false;
    if (key(storeLabel()) !== key(name)) return false;
    var o = document.querySelector('md-option[value="' + String(id) + '"]');
    return !o || o.getAttribute('aria-selected') === 'true' || o.hasAttribute('selected');
  }
  async function closeStoreList() {
    for (var n = 0; n < 3 && storeListOpen(); n++) {
      var bd = document.querySelector('.md-select-backdrop');
      if (bd) click(bd);
      else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));
      await waitFor(function () { return !storeListOpen(); }, 1500);
    }
    return !storeListOpen();
  }
  async function selectStore(id, name) {
    await closeStoreList();
    if (storeIsSelected(id, name)) return true;
    for (var attempt = 0; attempt < 3; attempt++) {
      var sel = storeSelect();
      if (!sel) return false;
      var before = rowNames().map(function (r) { return r.id; }).join('|');
      click(sel);                                         // opens the list
      var opt = await waitFor(function () {
        return storeListOpen() && document.querySelector('md-option[value="' + String(id) + '"]');
      }, 6000);
      if (!opt) { await closeStoreList(); continue; }
      click(opt);                                         // same as choosing it by hand
      await sleep(200);
      await closeStoreList();                             // close the list (keeps the choice)
      var ok = await waitFor(function () { return storeIsSelected(id, name); }, 8000);
      if (!ok) continue;
      // wait for the items table to reload for the new store
      await waitFor(function () { return rowNames().map(function (r) { return r.id; }).join('|') !== before; }, 5000);
      await sleep(300);
      if (storeIsSelected(id, name)) return true;
    }
    return false;
  }
  // Used before every item: the agent may have changed the store by hand
  async function ensureStore(task, state) {
    if (storeIsSelected(task.storeId, task.storeName)) return true;
    state.storeOk = await selectStore(task.storeId, task.storeName);
    renderPanel(task, state);
    return state.storeOk;
  }

  // The Items table is redrawn by Toters after a search and after every change:
  // wait until it stops changing before using its rows (old rows get replaced,
  // so a row picked too early can vanish or be reused for another item).
  async function tableSettled() {
    var sig = null, since = 0;
    await waitFor(function () {
      var raw = rawRows();
      var now = raw.length + '#' + raw.map(function (tr) { return norm(tr.textContent).slice(0, 80); }).join('|');
      if (now !== sig) { sig = now; since = Date.now(); return null; }
      return Date.now() - since >= (raw.length ? 450 : 1500) ? true : null;   // an empty table must stay empty longer
    }, 12000);
  }
  /* ---- test support: step log + Safe test mode (stops before Confirm / Apply) ---- */
  var TEST_DRY = false;
  var beat = Date.now(), agentWait = false;            // 4.45.1 tab health: last sign of life / waiting for an agent on purpose
  function LOG(e, d) { beat = Date.now(); try { if (window.BXLOG) window.BXLOG(e, d); } catch (x) {} }
  // tell the extension this tab is broken (the page did not open although Toters is signed in): it opens a new one
  function tabSick(why) { try { chrome.runtime.sendMessage({ type: 'tabSick', sys: 'toters', why: why }, function () { void chrome.runtime.lastError; }); } catch (e) {} }
  function totersSignedIn() { try { var u = JSON.parse(localStorage.getItem('ngStorage-user')); return !!(u && typeof u.token === 'string' && u.token); } catch (e) { return false; } }
  try {
    chrome.storage.local.get(['bxv-test-dryrun'], function (r) { TEST_DRY = !!(r && r['bxv-test-dryrun']); });
    chrome.storage.onChanged.addListener(function (c, a) { if (a === 'local' && c['bxv-test-dryrun']) TEST_DRY = !!c['bxv-test-dryrun'].newValue; });
  } catch (e) {}
  var lastSearchHidden = false;                  // the item is only there as "Hidden Permanent"
  var lastSearchEmpty = false;                   // Toters answered with an empty table (stayed empty 4 s)
  async function search(text) {
    var t0 = Date.now(), r = await searchRaw(text);
    LOG('search', { item: text, found: !!r, empty: lastSearchEmpty, hidden: lastSearchHidden, ms: Date.now() - t0 });
    return r;
  }
  async function searchRaw(text) {
    var box = searchBox(), btn = searchButton();
    if (!box || !btn) return false;
    var want = key(text);
    // Same search again (e.g. several Super Sampler modifiers in a row): do not search
    // again; just let the table settle (it may be reloading after the last change).
    if (key(box.value) === want && rowNames().some(function (r) { return key(r.name) === want; })) {
      await tableSettled();
      keepHighlight(text);
      return rowNames().some(function (r) { return key(r.name) === want; }) || !!(await search2());
    }
    return search2();
    async function search2() {
    var oldRaw = rawRows();
    box.focus();
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
    box.dispatchEvent(new Event('change', { bubbles: true }));
    click(btn);
    var t0 = Date.now(), emptied = false, emptySince = 0;
    // Use the table only once Toters has redrawn it for this search, so an old table
    // is never taken for the answer. An empty table that stays empty = nothing found.
    // If Toters does not redraw at all within 2 s, the table on screen is the answer.
    var found = await waitFor(function () {
      var raw = rawRows(), now = Date.now();
      if (!raw.length) { emptied = true; emptySince = emptySince || now; return now - emptySince > 4000 ? 'empty' : null; }
      emptySince = 0;
      if (emptied || raw.some(function (tr) { return oldRaw.indexOf(tr) < 0; })) return 'redrawn';
      var rows = rowNames();
      if (rows.some(function (r) { return key(r.name) === want; }) && now - t0 > 1200) return 'same';
      return now - t0 > 4000 ? 'same' : null;
    }, 15000);                                    // Toters can be slow to answer a search
    if (found === 'empty') { lastSearchEmpty = true; keepHighlight(text); return false; }
    if (found) await tableSettled();
    keepHighlight(text);
    var hit = rowNames().some(function (r) { return key(r.name).indexOf(want) >= 0; });
    lastSearchHidden = !hit && rawRows().some(function (tr) {
      var tds = tr.querySelectorAll('td'), av = tr.querySelector('availability-selection');
      return tds[1] && key(norm(tds[1].textContent)) === want && av && /hidden\s*permanent/i.test(av.textContent);
    });
    return !!found && hit;
    }
  }

  // The table can redraw a moment later: keep the highlight on for a few seconds
  var hlObserver = null;
  function keepHighlight(text) {
    highlight(text);
    if (hlObserver) hlObserver.disconnect();
    var body = document.querySelector('table tbody') || document.body;
    hlObserver = new MutationObserver(function () { highlight(text); });
    hlObserver.observe(body.parentNode || body, { childList: true, subtree: true });
    setTimeout(function () { if (hlObserver) { hlObserver.disconnect(); hlObserver = null; } }, 8000);
  }

  function highlight(text) {
    var want = key(text);
    rowNames().forEach(function (r) {
      var hit = key(r.name) === want || key(r.name).indexOf(want) >= 0;
      r.tr.classList.toggle('bxt-hit', hit);
    });
  }

  /* ---------------- panel ---------------- */
  function closePanel() { if (panel) { panel.remove(); panel = null; } running = null; }

  function renderPanel(task, state) {
    if (!panel) {
      panel = el('aside', 'bxt-panel');
      panel.setAttribute('role', 'region');
      panel.setAttribute('aria-label', 'Briefing checklist');
      document.body.appendChild(panel);
    }
    panel.textContent = '';
    var off = task.mode !== 'on';
    var psig = task.mode + '|' + task.branch + '|' + task.what;   // 4.42.0: a new task always opens unfolded
    if (panel._sig !== psig) { panel._sig = psig; panel.classList.remove('bxt-min'); }

    var head = el('div', 'bxt-head' + (off ? ' bxt-off' : ' bxt-on'));
    var t = el('div', 'bxt-titles');
    t.appendChild(el('div', 'bxt-eyebrow', off ? 'Briefing · 86' : 'Briefing · back in stock'));
    t.appendChild(el('div', 'bxt-title', task.branch + ' · ' + task.what));
    head.appendChild(t);
    var cnt = el('span', 'bxt-count', '');
    head.appendChild(cnt);
    var fold = el('button', 'bxt-x bxt-fold', panel.classList.contains('bxt-min') ? '▾' : '–');
    fold.type = 'button'; fold.title = panel.classList.contains('bxt-min') ? 'Show the list' : 'Fold into a small bar';
    fold.setAttribute('aria-label', fold.title); fold.setAttribute('aria-expanded', panel.classList.contains('bxt-min') ? 'false' : 'true');
    fold.addEventListener('click', function () { panel.classList.toggle('bxt-min'); renderPanel(task, state); });
    head.appendChild(fold);
    var x = el('button', 'bxt-x', '✕');
    x.type = 'button'; x.title = 'Close'; x.setAttribute('aria-label', 'Close checklist');
    x.addEventListener('click', closePanel);
    head.appendChild(x);
    panel.appendChild(head);

    var store = el('div', 'bxt-store' + (state.storeOk === false ? ' bxt-bad' : ''));
    store.textContent = state.storeOk === false
      ? '⚠ Could not switch the store. Please choose "' + task.storeName + '" in Store Restriction.'
      : (state.storeOk ? '✓ Store: ' : 'Opening store: ') + task.storeName;
    panel.appendChild(store);

    var fast = isFast();
    var fl = el('label', 'bxt-fast');
    var fc = el('input'); fc.type = 'checkbox'; fc.checked = fast;
    fc.addEventListener('change', function () { setFast(fc.checked); renderPanel(task, state); });
    fl.appendChild(fc);
    fl.appendChild(el('span', null, '⚡ Fast mode: open the change window for me'));
    panel.appendChild(fl);

    var how = el('div', 'bxt-how');
    how.textContent = fast
      ? 'I choose "' + (off ? 'Unavailable Today' : 'Available') + '" for ' + task.storeName + '. ' + (task.auto && task.auto.totersItems ? 'Auto approve is ON: I press CONFIRM CHANGES myself and check the result.' : 'You check it and press CONFIRM CHANGES.') + ' Then I go to the next item.'
      : (off
        ? 'For each item: ✏️ → Unavailable Today → Update availability → "Update only in" → Confirm changes. Then tick it here.'
        : 'For each item: ✏️ → Available → Update availability → "Update only in" → Confirm changes. Then tick it here.');
    panel.appendChild(how);

    if (state.msg) panel.appendChild(el('div', 'bxt-msg' + (state.msgBad ? ' bxt-bad' : ''), state.msg));

    var ul = el('ul', 'bxt-list');
    task.items.forEach(function (it, i) {
      var li = el('li', 'bxt-item' + (state.done[i] ? ' bxt-done' : '') + (state.current === i ? ' bxt-cur' : ''));
      var cb = el('input'); cb.type = 'checkbox'; cb.checked = !!state.done[i];
      cb.setAttribute('aria-label', (off ? 'Turned off: ' : 'Turned on: ') + itemLabel(it));
      cb.addEventListener('change', function () { state.done[i] = cb.checked; if (cb.checked) state.note[i] = ''; renderPanel(task, state); });
      li.appendChild(cb);
      var nm = el('span', 'bxt-name', itemLabel(it));
      li.appendChild(nm);
      if (state.missing[i]) li.appendChild(el('span', 'bxt-miss', 'not found'));
      else if (state.note[i]) li.appendChild(el('span', 'bxt-note', state.note[i]));
      var go = el('button', 'bxt-go', state.current === i ? (state.waiting === i ? 'Waiting…' : 'Showing') : (fast ? 'Go' : 'Search'));
      go.type = 'button';
      go.addEventListener('click', function () { showItem(task, state, i); });
      li.appendChild(go);
      ul.appendChild(li);
    });
    panel.appendChild(ul);

    var doneN = state.done.filter(Boolean).length;
    cnt.textContent = doneN + '/' + task.items.length;
    reportHandled('toters', task, state);
    if (task.items.every(function (x, i) { return state.done[i] || state.missing[i] || state.note[i] === 'not found'; })) curDone(task);
    var foot = el('div', 'bxt-foot', doneN === task.items.length
      ? (task.withWeevi ? '✓ All ' + doneN + ' done on Toters. Now go to the Weevi tab and press APPLY.' : '✓ All ' + doneN + ' done. You can close this.')
      : doneN + ' of ' + task.items.length + ' done');
    panel.appendChild(foot);
  }

  // Unhandled-86 alarm: tell the briefing this 86 is finished on Toters
  // (every item turned off/on, or not on Toters at all). Skipped items do not count.
  function reportHandled(sys, task, state) {
    if (!task.hk || state.reported || TEST_DRY) return;          // test mode: nothing really changed, no done tick
    var finished = task.items.every(function (x, i) { return state.done[i] || state.missing[i] || state.note[i] === 'not found'; });
    if (!finished) return;
    state.reported = true;
    // "Turn off all": one task for several rows -> every row is done
    try { var o = {}; [task.hk].concat(task.hks || []).forEach(function (k) { if (k) o['h|' + task.mode + '|' + sys + '|' + k] = Date.now(); }); chrome.storage.local.set(o); } catch (e) {}
  }

  // Not found, or set to Hidden Permanent ("Inhibit") on Toters: there is nothing to change, so this
  // item counts as done for Toters straight away. Only for one-item tasks; bulk tasks use reportHandled.
  function markResolved(task) {
    if (TEST_DRY || !task.hk || task.items.length !== 1 || !task.hks || task.hks.length !== 1) return;
    try { var o = {}; o['h|' + (task.mode === 'on' ? 'on' : 'off') + '|toters|' + task.hk] = Date.now(); chrome.storage.local.set(o); } catch (e) {}
  }

  async function showItem(task, state, i) {
    if (state.busy) return;
    // 4.42.7: the add-ons window of the item just done can still be closing (Toters is slow): close it and wait, do not stop the job
    if (anyDialog()) {
      state.busy = true;
      if (addonsDialog()) closeAddons();
      var clear = await waitFor(function () { return !anyDialog() || running !== task.id; }, 4000);
      if (!clear && addonsDialog()) { closeAddons(); clear = await waitFor(function () { return !anyDialog() || running !== task.id; }, 6000); }
      state.busy = false;
      if (running !== task.id) return;
      // 4.45.1: an automatic job does not stop here (Dec 15: Dekwaneh stopped at item 14 of 32): GO BACK and go on
      if (!clear && task.quiet) {
        state.busy = true; await closeDialogs(); closeAddons();
        clear = await waitFor(function () { return !anyDialog() || running !== task.id; }, 4000);
        state.busy = false;
        if (running !== task.id) return;
      }
      if (!clear) { LOG('dialog-stuck', { store: task.storeName, i: i, addons: !!addonsDialog(), guide: !!document.querySelector('md-dialog.merchant-guide-popup') });
        say(task, state, 'Close the open Toters window first (GO BACK), then press Go again.', true); return; }
    }
    state.busy = true; state.current = i; state.msg = ''; state.note[i] = ''; if (state.notExact === i) state.notExact = null; renderPanel(task, state);
    try {
      if (!(await ensureStore(task, state))) {
        state.storeFail = true;                          // a wrong / missing store is not retried item by item
        say(task, state, 'Could not select the store "' + task.storeName + '". Choose it in Store Restriction, then press Go.', true);
        return;
      }
      lastSearchHidden = false; lastSearchEmpty = false;
      var ok = await search(task.items[i].name);
      // retry only when the answer was unclear; an empty table (already waited 4 s) is a real "not found"
      if (!ok && !lastSearchHidden && !lastSearchEmpty && running === task.id) {   // slow answer or a redraw: try the search once more
        await tableSettled();
        if (searchBox()) searchBox().value = '';
        ok = await search(task.items[i].name);
      }
      state.missing[i] = !ok;
      if (!ok) markResolved(task);
      renderPanel(task, state);
      if (ok && isFast() && running === task.id) await prepare(task, state, i);
    } finally { state.busy = false; }
    /* 4.45.1: an AUTOMATIC job never stops on one item. Before, any Toters hiccup ("The stores window did not open",
       "could not see it change", a window that would not close) ended the whole job and every item after it stayed
       ON (Dec 14 DD Ashrafieh rotisserie: 3 of 8 left ON; Dec 15 RD Broumana 4 of 5, Black Barn 20 of 21).
       Now: close Toters' windows, try that item once more, then go on with the rest. Still not done after 2 tries =
       left for the agents ("pick by hand"); the briefing tries the whole row again 10 min later as before. */
    if (task.quiet && isFast() && running === task.id && !state.storeFail && !state.done[i] && !state.missing[i] && state.note[i] !== 'not found' && state.waiting == null) {
      state.fails = state.fails || {};
      state.fails[i] = (state.fails[i] || 0) + 1;
      LOG('item-retry', { store: task.storeName, i: i, item: task.items[i] && itemLabel(task.items[i]), try: state.fails[i], why: state.msg || state.note[i] || '' });
      state.busy = true;
      try { await closeDialogs(); closeAddons(); await waitFor(function () { return !anyDialog() || running !== task.id; }, 4000); await tableSettled(); }
      finally { state.busy = false; }
      if (running !== task.id) return;
      if (state.fails[i] < 2) { state.note[i] = ''; if (state.notExact === i) state.notExact = null; return showItem(task, state, i); }
      state.note[i] = state.notExact === i ? 'not found' : 'pick by hand';   // not on Toters exactly = nothing to change (as before)
      renderPanel(task, state);
      if (nextOpen(task, state, i) >= 0) return goNext(task, state, i);
      return;
    }
    // Fast mode: an item that is not found is skipped, and the next one starts
    // 4.42.8: only THIS item's own result counts. The shared message used to be read here: after the next items had
    // run, an earlier item could be relabelled "not found" (and the open items run again) because a LATER item said
    // "Could not find exactly".
    var lost = state.missing[i] || state.notExact === i;
    if (lost && isFast() && running === task.id && nextOpen(task, state, i) >= 0) {
      state.note[i] = 'not found';                       // shown on the item; Go retries it
      await goNext(task, state, i);
    }
  }

  function say(task, state, text, bad) {
    if (TEST_DRY && text && !/^TEST/.test(text)) text = 'TEST MODE · ' + text;
    LOG(bad ? 'msg-bad' : 'msg', { store: task.storeName, text: text });
    state.msg = text; state.msgBad = !!bad; renderPanel(task, state);
  }

  async function closeDialogs() {
    for (var n = 0; n < 3 && anyDialog(); n++) {
      var ds = document.querySelectorAll('md-dialog'), d = ds[ds.length - 1];
      var back = buttonIn(d, /^go back$/i) || buttonIn(d, /^(cancel|close)$/i);
      if (!back) {                                   // 4.45.1: no Go back button: Escape closes an Angular Material window
        try { d.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, which: 27, bubbles: true })); } catch (e) {}
        await waitFor(function () { return !document.body.contains(d); }, 2000);
        if (document.body.contains(d)) break;
        continue;
      }
      click(back);
      await waitFor(function () { return !document.body.contains(d); }, 3000);
    }
  }

  function nextOpen(task, state, from) {
    for (var k = 1; k <= task.items.length; k++) {
      var j = (from + k) % task.items.length;
      if (!state.done[j] && !state.missing[j] && !state.note[j]) return j;
    }
    return -1;
  }

  // Fast mode: fill the Toters windows for one item and stop before "Confirm changes".
  async function prepare(task, state, i) {
    var off = task.mode !== 'on', name = task.items[i].name, cat = task.items[i].cat || '', id = task.id;
    var want = off ? 'unavailable today' : 'available';
    var row = exactRow(name, cat);
    if (!row) { await waitFor(function () { return exactRow(name, cat); }, 2500); row = exactRow(name, cat); }   // table may still be redrawing
    if (!row) { state.note[i] = 'pick by hand'; state.notExact = i; say(task, state, 'Could not find exactly "' + name + '". Change it by hand, then tick it.', true); return; }
    var mod = task.items[i].mod, label = itemLabel(task.items[i]), expect = mod ? mod.option : name;
    if (!storeIsSelected(task.storeId, task.storeName)) {   // never change an item in the wrong store
      say(task, state, 'The store is not "' + task.storeName + '" any more. Press Go to select it again.', true); return;
    }
    var pen;
    if (mod) {
      var mt = await openModifier(row, mod);
      if (running !== id) return;
      if (mt.err && /did not open|no add-ons button/i.test(mt.err)) {   // the row was being redrawn: try once more
        closeAddons(); await tableSettled();
        var row2 = exactRow(name, cat);
        if (row2) { mt = await openModifier(row2, mod); if (running !== id) return; }
      }
      if (mt.err === 'hidden') { state.note[i] = 'not found'; say(task, state, '"' + label + '" is hidden on Toters. Skipped.'); return goNext(task, state, i); }
      if (mt.err) { state.note[i] = 'pick by hand'; say(task, state, mt.err + ' Change "' + label + '" by hand, then tick it.', true); return; }
      if (statusIs(mt.status, off)) {
        closeAddons();
        await waitFor(function () { return !addonsDialog(); }, 2500);
        state.done[i] = true; state.note[i] = off ? 'already off' : 'already on';
        renderPanel(task, state);
        return goNext(task, state, i);
      }
      pen = mt.pen;
    } else {
      if (statusIs(rowStatus(row.tr), off)) {
        state.done[i] = true; state.note[i] = off ? 'already off' : 'already on';
        renderPanel(task, state);
        return goNext(task, state, i);
      }
      pen = row.tr.querySelector('[ng-click*="selectAvailabilityStatus"]');
    }
    if (!pen) { state.note[i] = 'pick by hand'; say(task, state, 'The edit button was not found. Change it by hand.', true); return; }
    click(pen);
    var d1 = await waitFor(function () { return findDialog('change availability'); }, 6000);
    if (running !== id) return;
    if (!d1) { say(task, state, 'The availability window did not open. Change it by hand.', true); return; }
    var info = d1.querySelectorAll('.AvailabilitySelection-itemInfo');
    var shown = info.length ? norm(info[info.length - 1].textContent) : '';
    if (key(shown) !== key(expect)) { await closeDialogs(); closeAddons(); state.note[i] = 'pick by hand'; say(task, state, 'Toters opened another item ("' + shown + '"). Nothing was changed.', true); return; }
    // Toters' windows open with an animation and fill their texts a moment later.
    // Clicking too early can be ignored or undone, so wait until the window has
    // settled, then pick, and check the choice really stuck (retry a few times).
    await settled(d1);
    if (running !== id) return;
    var findOpt = function () {
      var hit = null;
      d1.querySelectorAll('.AvailabilitySelection-option').forEach(function (o) {
        var t = o.querySelector('.AvailabilitySelection-optionTitle');
        if (t && key(t.textContent) === want) hit = o;
      });
      return hit;
    };
    if (!findOpt()) { await closeDialogs(); say(task, state, 'The option "' + want + '" was not found. Nothing was changed.', true); return; }
    var picked = false;
    for (var tries = 0; tries < 4 && !picked; tries++) {
      var o1 = findOpt();
      if (o1 && !isOn(o1)) click(o1);
      await waitFor(function () { var o = findOpt(); return o && isOn(o); }, 1500);
      await sleep(180);                                     // make sure Toters did not reset it
      var o2 = findOpt();
      picked = !!(o2 && isOn(o2));
    }
    var upd = buttonIn(d1, /^update availability$/i);
    // New Toters window (one step): CONFIRM CHANGES is in this same window, no stores step
    var oneStep = !upd && buttonIn(d1, /^confirm changes$/i);
    if (!picked || !(upd || oneStep) || !document.body.contains(d1)) { await closeDialogs(); say(task, state, 'Could not choose "' + (off ? 'Unavailable Today' : 'Available') + '". Nothing was changed. Do this item by hand.', true); state.note[i] = 'pick by hand'; renderPanel(task, state); return; }
    var d2, only, all, confirm;
    if (oneStep) {
      // only the selected store (checked above) is changed in this window
      d2 = d1; confirm = oneStep; only = { checked: true }; all = null;
    } else {
    click(upd);
    d2 = await waitFor(function () { return findDialog('select stores'); }, 8000);
    if (running !== id) return;
    if (!d2) { say(task, state, 'The stores window did not open. Finish it by hand.', true); return; }
    await settled(d2);
    // the store name is filled in a moment after the window opens
    only = await waitFor(function () {
      var r = d2.querySelector('#only-selected-store'), l = r && r.closest('label');
      return r && l && key(l.textContent).indexOf(key(task.storeName)) >= 0 ? r : null;
    }, 5000);
    if (running !== id) return;
    if (!only) {
      await closeDialogs(); state.note[i] = 'pick by hand';
      say(task, state, 'The stores window does not show "' + task.storeName + '". Nothing was changed.', true); return;
    }
    if (!only.checked) click(only);
    all = d2.querySelector('#select-stores');
    confirm = buttonIn(d2, /^confirm changes$/i);
    if (!only.checked || (all && all.checked) || !confirm) {
      await closeDialogs(); say(task, state, 'Could not select "Update only in". Nothing was changed.', true); return;
    }
    }
    if (TEST_DRY) {                                   // Safe test mode: every check passed, but never Confirm
      LOG('dry-confirm', { store: task.storeName, mode: task.mode, item: label });
      await closeDialogs(); closeAddons();
      state.done[i] = true; state.note[i] = 'TEST ok · not confirmed'; state.msg = '';
      renderPanel(task, state); return goNext(task, state, i);
    }
    // Confirmed automatically when the editor allows it for this brand (all checks above passed):
    // modifiers by default, items only when "Auto approve Toters items" is on
    var au = task.auto || {};
    var autoOk = mod ? au.totersMods !== false : au.totersItems === true;
    if (autoOk && !mod) {
      say(task, state, 'Confirming "' + label + '"…');
      if (only.checked && !(all && all.checked) && key(shown) === key(expect) && storeIsSelected(task.storeId, task.storeName)) click(confirm);
      var goneI = await waitFor(function () { return !document.body.contains(d2) || running !== id; }, 8000);
      if (running !== id) return;
      if (goneI) {
        var okI = await waitFor(function () { var r = exactRow(name, cat); return r && statusIs(rowStatus(r.tr), off); }, 8000);
        if (running !== id) return;
        logAuto(task, label, !!okI);
        if (okI) { state.done[i] = true; state.note[i] = 'auto-confirmed'; state.msg = ''; renderPanel(task, state); return goNext(task, state, i); }
        state.note[i] = 'check it';
        say(task, state, 'Confirmed "' + label + '" but could not see it change. Please check it on Toters.', true); return;
      }
      // window still open: leave it to the agent (below). 4.45.1: an automatic job has no agent: close it, it is tried again
      if (task.quiet) { await closeDialogs(); closeAddons(); say(task, state, 'Toters did not close the window for "' + label + '". Trying again.', true); return; }
    }
    if (autoOk && mod) {
      say(task, state, 'Confirming "' + label + '"…');
      if (only.checked && !(all && all.checked) && key(shown) === key(expect) && storeIsSelected(task.storeId, task.storeName)) click(confirm);
      var gone = await waitFor(function () { return !document.body.contains(d2) || running !== id; }, 8000);
      if (running !== id) return;
      if (gone) {
        var ok = await checkModifier(task, name, cat, mod, off);
        if (running !== id) return;
        logAuto(task, label, ok);
        if (ok) { state.done[i] = true; state.note[i] = 'auto-confirmed'; state.msg = ''; renderPanel(task, state); return goNext(task, state, i); }
        state.note[i] = 'check it';
        say(task, state, 'Confirmed "' + label + '" but could not see it change. Please check it on Toters.', true); return;
      }
      // window still open: leave it to the agent (below)
      if (task.quiet) { await closeDialogs(); closeAddons(); say(task, state, 'Toters did not close the window for "' + label + '". Trying again.', true); return; }
    }
    confirm.classList.add('bxt-confirm');
    // Note the agent's Confirm even if Toters redraws the button or Enter is used
    var pressed = false;
    var isConfirm = function (t) { var bt = t && t.closest && t.closest('button'); return !!(bt && d2.contains(bt) && /^confirm changes$/i.test(norm(bt.textContent))); };
    var back = false;
    var onClick = function (e) {
      if (isConfirm(e.target)) pressed = true;
      var bt = e.target && e.target.closest && e.target.closest('button');
      if (bt && d2.contains(bt) && /^go back$/i.test(norm(bt.textContent))) back = true;
    };
    var onKey = function (e) { if ((e.key === 'Enter' || e.keyCode === 13) && document.body.contains(d2)) pressed = true; };
    document.addEventListener('click', onClick, true);
    document.addEventListener('keydown', onKey, true);
    state.waiting = i;
    say(task, state, '👉 Check the window and press CONFIRM CHANGES for "' + label + '". GO BACK skips it.');
    agentWait = true;
    try { await waitFor(function () { return !document.body.contains(d2) || running !== id; }, 30 * 60 * 1000); } finally { agentWait = false; beat = Date.now(); }
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('keydown', onKey, true);
    if (running !== id) return;
    state.waiting = null;
    // The table decides, not the button: if the item really changed, it is done.
    // (a modifier is not in the table: for it only the agent's Confirm counts)
    var changed = function () { if (mod) return false; var r = exactRow(name, cat); return r && statusIs(rowStatus(r.tr), off); };
    if (!pressed) {
      await closeDialogs();
      if (back || !(await waitFor(changed, 3000))) { closeAddons(); state.note[i] = 'skipped'; say(task, state, 'Skipped "' + label + '". Press Go to try again.'); return; }
    }
    if (mod) {                                               // Confirm pressed for the modifier
      closeAddons();
      state.done[i] = true; state.note[i] = ''; state.msg = '';
      renderPanel(task, state);
      return goNext(task, state, i);
    }
    // Confirmed by the agent: check the row really changed
    var done = await waitFor(changed, 8000);
    if (!done) { await search(name); done = !!(function () { var r = exactRow(name, cat); return r && statusIs(rowStatus(r.tr), off); })(); }
    if (done) { state.done[i] = true; state.note[i] = ''; state.msg = ''; }
    else { state.note[i] = 'check it'; say(task, state, 'Could not see "' + name + '" change yet. Please check it.', true); return; }
    renderPanel(task, state);
    return goNext(task, state, i);
  }

  // After an automatic Confirm: open the add-ons again and read the option's status
  async function checkModifier(task, name, cat, mod, off) {
    for (var t = 0; t < 3; t++) {
      await sleep(t ? 900 : 400);
      closeAddons(); await waitFor(function () { return !addonsDialog(); }, 2500);
      var r = await waitFor(function () { return exactRow(name, cat); }, 5000);
      if (!r) continue;
      var mt = await openModifier(r, mod);
      closeAddons(); if (!(await waitFor(function () { return !addonsDialog(); }, 4000))) { closeAddons(); await waitFor(function () { return !addonsDialog(); }, 4000); }
      if (!mt.err && statusIs(mt.status, off)) return true;
    }
    return false;
  }
  function logAuto(task, label, ok) {               // last 300 automatic Confirms, kept on this PC
    try {
      chrome.storage.local.get('bxt-autolog', function (a) {
        var L = (a && a['bxt-autolog']) || [];
        L.push({ t: Date.now(), store: task.storeName, mode: task.mode, what: label, ok: ok });
        LOG('confirmed', { store: task.storeName, mode: task.mode, item: label, ok: ok });
        chrome.storage.local.set({ 'bxt-autolog': L.slice(-300) });
      });
    } catch (e) {}
  }

  async function goNext(task, state, i) {
    var j = nextOpen(task, state, i);
    if (j < 0) { state.current = null; renderPanel(task, state); return; }
    state.busy = false;
    await showItem(task, state, j);
  }

  /* Automatic jobs are written down in "bxv-cur-toters" before they start and removed when every item is done.
     Chrome crashed or this tab reloaded in the middle? When the Toters tab is back the job is done again
     (items already right are skipped). At most 3 tries, only within 10 min. Agents' button jobs are not resumed. */
  var CUR = 'bxv-cur-toters';
  function cutAt() { var d = new Date(), c = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 10, 0, 0); if (d < c) c.setDate(c.getDate() - 1); return c.getTime(); }
  function curSave(task) {
    if (!task.quiet) return;
    try { var o = {}; o[CUR] = { task: task, at: Date.now(), tries: task.__tries || 0 }; chrome.storage.local.set(o); } catch (e) {}
  }
  function curDone(task) {
    try { chrome.storage.local.get([CUR], function (r) { var c = r && r[CUR]; if (c && c.task && c.task.id === task.id) chrome.storage.local.remove(CUR); }); } catch (e) {}
  }
  function curResume() {
    try {
      chrome.storage.local.get([CUR], function (r) {
        var c = r && r[CUR];
        if (!c || !c.task) return;
        if (Date.now() - (c.at || 0) > 10 * 60000 || (c.tries || 0) >= 3 || (c.at || 0) < cutAt()) { chrome.storage.local.remove(CUR); return; }
        var t = c.task; t.__tries = (c.tries || 0) + 1;
        LOG('task-resume', { store: t.storeName, mode: t.mode, n: (t.items || []).length, try: t.__tries });
        setTimeout(function () { run(t); }, 2500);
      });
    } catch (e) {}
  }
  /* 4.45.1: a new job never cuts into a running AUTOMATIC job in this tab (Dec 14 20:51 and Dec 15 12:51, DD: a
     second Toters job for the same row started 2-13 s later and took over in the middle of an item).
     Same store + same mode + nothing new in it = already covered: dropped. Anything else waits (max 4 min). */
  var job = null;                                      // { id, task, end }
  function jobBusyAny() { return !!(job && !job.end && running === job.id); }
  function jobBusy(next) { return !!(job && !job.end && running === job.id && (job.task.quiet || (next && next.quiet))); }
  async function run(task) {
    if (!task || !task.id || task.id === running) return;
    if (jobBusy(task)) {
      var cur = job.task, names = {};
      (cur.items || []).forEach(function (x) { names[itemLabel(x)] = 1; });
      var covered = String(cur.storeId) === String(task.storeId) && cur.mode === task.mode &&
        (task.items || []).every(function (x) { return names[itemLabel(x)]; });
      LOG(covered ? 'task-dup' : 'task-wait', { id: task.id, store: task.storeName, mode: task.mode, n: (task.items || []).length, busy: cur.id });
      if (covered) return;
      await waitFor(function () { return !jobBusy(task); }, 4 * 60000);
      if (task.id === running) return;
    }
    running = task.id;
    var me = job = { id: task.id, task: task, end: false };
    try { await runJob(task); } finally { me.end = true; }
  }
  async function runJob(task) {
    curSave(task);
    LOG('task', { id: task.id, store: task.storeName, mode: task.mode, n: (task.items || []).length, items: (task.items || []).slice(0, 15).map(function (x) { return x.name + (x.mod ? ' > ' + x.mod.option : ''); }), test: TEST_DRY });
    // The agent may be in the middle of a change in this same tab: never close
    // their window. Wait until they finish it (Confirm or Go back).
    if (anyDialog()) {
      var st0 = { storeOk: null, current: null, done: task.items.map(function () { return false; }), missing: {}, note: {}, busy: true, waiting: null,
                  msg: 'A Toters window is open. Finish it (Confirm changes or Go back), then I will continue.', msgBad: true };
      renderPanel(task, st0);
      agentWait = true;
      try { await waitFor(function () { return !anyDialog() || running !== task.id; }, 10 * 60 * 1000); } finally { agentWait = false; beat = Date.now(); }
      if (running !== task.id) return;
    }
    var state = { storeOk: null, current: 0, done: task.items.map(function () { return false; }), missing: {}, note: {}, msg: '', busy: false, waiting: null };
    renderPanel(task, state);
    // 4.46.0: fast turn-off first (only when switched on); whatever it could not do is clicked as before
    try { await directOff(task, state); } catch (e) { LOG('direct', { store: task.storeName, why: String(e && e.message || e) }); }
    if (running !== task.id) return;
    if (task.items.every(function (x, i) { return state.done[i]; })) { state.current = null; renderPanel(task, state); return; }
    if (!/^#\/retailer-items/.test(location.hash)) location.hash = '#/retailer-items';
    var ready = await waitFor(function () { return storeSelect() && searchBox() && searchButton(); }, 20000);
    if (running !== task.id) return;
    if (!ready) {
      state.storeOk = false;
      renderPanel(task, state);
      var p = panel.querySelector('.bxt-store');
      if (p) p.textContent = '⚠ Toters Items page did not open. Are you signed in? Sign in, then click the button in the briefing again.';
      LOG('page-not-open', { store: task.storeName, signedIn: totersSignedIn() });
      if (totersSignedIn() && !TEST_DRY) tabSick('Items page did not open');   // signed in but the page is broken: a new tab is opened
      return;
    }
    state.storeOk = await selectStore(task.storeId, task.storeName);
    renderPanel(task, state);
    if (state.storeOk) { var f0 = state.done[0] ? nextOpen(task, state, 0) : 0; if (f0 >= 0) await showItem(task, state, f0); }
  }


  /* ---------------- 4.46.0 Toters FAST turn-off (direct) ----------------
     Instead of clicking through Toters' windows, send Toters the same request its own page sends when
     "Unavailable Today" + "Update only in this store" + Confirm is pressed (taken from Toters' page code,
     checked live on Dec 16 2026: 0.7 s, answer "unavailable until 02:00", only that store):
       PUT https://dashboard.toters-api.com/api/stores/<store>/items/<item>
           { is_available: true, is_visible: true, hours_unavailable: 24, all_stores: [<store>] }
     Only when the brand's "Toters fast turn-off" switch is ON in the Toters Links Editor, only for
     turning items OFF (not modifiers, not turning ON), only with Toters' own sign-in in this tab.
     Safety: the store is the one from the links file and nothing else; an item is sent only when exactly
     one row of that store has that name and it is not hidden; Toters' answer must show the same store,
     the same item and "unavailable until" in the future. Anything else is left to the normal clicking,
     which runs right after for whatever is left. */
  var TAPI = 'https://dashboard.toters-api.com/api';
  function tHeaders(json) {
    var u = null; try { u = JSON.parse(localStorage.getItem('ngStorage-user')); } catch (e) {}
    var h = { Authorization: 'Bearer ' + (u && u.token || ''), Accept: 'application/x.toters.v1+json' };
    if (json) h['Content-Type'] = 'application/json';
    return h;
  }
  async function tCall(method, path, body) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var tm = setTimeout(function () { try { ctl && ctl.abort(); } catch (e) {} }, 15000);
    try {
      var r = await fetch(TAPI + path, { method: method, headers: tHeaders(!!body), body: body ? JSON.stringify(body) : undefined,
        credentials: 'omit', cache: 'no-store', signal: ctl ? ctl.signal : undefined });
      var j = null; try { j = await r.json(); } catch (e) {}
      return { status: r.status, json: j };
    } finally { clearTimeout(tm); }
  }
  function tOffToday(until) {                                 // same reading as the Toters check (local time)
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(until || ''));
    return !!m && new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() > Date.now();
  }
  async function directOff(task, state) {
    // 4.46.0: items and modifiers, turning OFF and ON. Checked live (Dec 16 2026, no change): item OFF 0.7 s,
    // modifier "Available" 0.4 s. Item ON and modifier OFF use the same two addresses with the values Toters' own
    // page sends; every answer is checked (same store, same item / option, the new state) and anything not
    // proven is done by clicking. ON also sets stock 1, exactly like pressing "Available" by hand.
    if (!(task.auto && task.auto.totersDirect === true) || TEST_DRY || !totersSignedIn()) return;
    var off = task.mode !== 'on', sid = parseInt(task.storeId, 10);
    if (!(sid > 0)) return;
    var todo = [];
    task.items.forEach(function (it, i) { if (!state.done[i]) todo.push(i); });
    if (!todo.length) return;
    var t0 = Date.now(), ok = 0, already = 0, left = [];
    state.msg = 'Fast mode: turning ' + todo.length + ' ' + (off ? 'off' : 'on') + '…'; state.msgBad = false;
    renderPanel(task, state);
    var rows = {};
    try {
      var first = await tCall('GET', '/stores/' + sid + '/items?page=1');
      var si = first.json && first.json.data && first.json.data.store_items;
      if (first.status !== 200 || !si || !Array.isArray(si.data)) { LOG('direct', { store: task.storeName, why: 'could not read the store (' + first.status + ')' }); return; }
      var pages = [si], last = Math.min(parseInt(si.last_page, 10) || 1, 40);
      for (var p = 2; p <= last && running === task.id; p++) {
        var r = await tCall('GET', '/stores/' + sid + '/items?page=' + p);
        var s2 = r.json && r.json.data && r.json.data.store_items;
        if (r.status !== 200 || !s2 || !Array.isArray(s2.data)) { LOG('direct', { store: task.storeName, why: 'could not read page ' + p }); return; }
        pages.push(s2);
      }
      pages.forEach(function (pg) { pg.data.forEach(function (x) {
        if (Number(x.store_id) !== sid) return;
        var k = norm(x.item && x.item.ref).toLowerCase(); if (!k) return;
        (rows[k] = rows[k] || []).push(x);
      }); });
    } catch (e) { LOG('direct', { store: task.storeName, why: 'read failed: ' + String(e && e.message || e) }); return; }
    if (running !== task.id) return;
    var hidden = function (x) { return x.is_available === false || x.is_visible === false || x.is_permanently_hidden; };
    var isRight = function (x) { return off ? tOffToday(x.unavailable_until) : !tOffToday(x.unavailable_until); };
    var body = off ? { is_available: true, is_visible: true, hours_unavailable: 24 }
                   : { stock_level: 1, is_available: true, is_visible: true, hours_unavailable: 0 };
    var addons = {}, optDone = {};
    for (var n = 0; n < todo.length && running === task.id; n++) {
      var i = todo[n], it = task.items[i], list = rows[norm(it.name).toLowerCase()] || [], label = itemLabel(it);
      if (list.length !== 1) { left.push(label + (list.length ? ' (2 rows)' : ' (not found)')); continue; }
      var x = list[0];
      try {
        if (!it.mod) {                                             // ---- an item
          if (hidden(x)) { left.push(label + ' (hidden)'); continue; }
          if (isRight(x)) { state.done[i] = true; already++; continue; }
          var a = await tCall('PUT', '/stores/' + sid + '/items/' + x.item_id, Object.assign({ all_stores: [sid] }, body));
          var y = a.json && a.json.data && a.json.data.store_item;
          var good = a.status === 200 && y && Number(y.store_id) === sid && Number(y.item_id) === Number(x.item_id) && !hidden(y) && isRight(y);
          LOG('direct-item', { store: task.storeName, item: label, mode: task.mode, ok: !!good, status: a.status, until: y && y.unavailable_until || '' });
          if (good) { state.done[i] = true; ok++; } else left.push(label + ' (answer ' + a.status + ')');
        } else {                                                   // ---- a modifier inside this item
          if (!addons[x.item_id]) {
            var ad = await tCall('GET', '/items/' + x.item_id + '/addons?store_id=' + sid);
            addons[x.item_id] = (ad.status === 200 && ad.json && ad.json.data && ad.json.data.item && ad.json.data.item.addon_groups) || [];
          }
          var g = addons[x.item_id].filter(function (q) { return norm(q.ref).toLowerCase() === norm(it.mod.group).toLowerCase(); });
          var os = g.length === 1 ? (g[0].addon_options || []).filter(function (q) { return norm(q.ref).toLowerCase() === norm(it.mod.option).toLowerCase(); }) : [];
          if (os.length !== 1) { left.push(label + ' (option not found)'); continue; }
          var o = os[0];
          if (hidden(o)) { left.push(label + ' (hidden)'); continue; }
          if (isRight(o) || optDone[o.id]) { state.done[i] = true; already++; continue; }
          var b = await tCall('PUT', '/addons/options/' + o.id, Object.assign({ store_ids: [sid], store_id: sid }, body));
          var z = b.json && b.json.data && b.json.data.addon_option;
          var good2 = b.status === 200 && z && Number(z.id) === Number(o.id) && (z.store_id == null || Number(z.store_id) === sid) && !hidden(z) && isRight(z);
          LOG('direct-item', { store: task.storeName, item: label, mode: task.mode, ok: !!good2, status: b.status, until: z && z.unavailable_until || '' });
          if (good2) { state.done[i] = true; optDone[o.id] = 1; ok++; } else left.push(label + ' (answer ' + b.status + ')');
        }
      } catch (e) { left.push(label + ' (no answer)'); LOG('direct-item', { store: task.storeName, item: label, ok: false, err: String(e && e.message || e) }); }
      renderPanel(task, state);
    }
    LOG('direct', { store: task.storeName, mode: task.mode, n: todo.length, ok: ok, already: already, left: left.slice(0, 15), secs: Math.round((Date.now() - t0) / 100) / 10 });
    state.msg = 'Fast mode: ' + (ok + already) + ' of ' + todo.length + ' ' + (off ? 'off' : 'on') + (left.length ? ' · the rest the normal way' : ' ✓');
    renderPanel(task, state);
  }

  /* ---------------- talk to Briefing View ---------------- */
  /* Toters shows a popup when an order is cancelled ("… cancelled …" + CONFIRM). It blocks this page until someone
     presses Confirm. It is only information, so it is confirmed here at once and the work goes on.
     Only that kind of popup: never our own windows (Change availability, Select stores, add-ons), never one with
     a text box or a choice, never one without the word "cancel". Every click is written to the step log. */
  var OUR_DIALOGS = ['change availability', 'select stores'];
  function cancelPopups() {
    var ds = document.querySelectorAll('md-dialog, [role="alertdialog"], [role="dialog"]');
    for (var i = 0; i < ds.length; i++) {
      var d = ds[i];
      if (d.getAttribute('data-bxt-ack') || d === addonsDialog() || OUR_DIALOGS.indexOf(dialogTitle(d)) >= 0) continue;
      if (panel && panel.contains(d)) continue;
      var r = d.getBoundingClientRect(); if (!(r.width > 0 && r.height > 0)) continue;
      var text = norm(d.textContent || '');
      if (!/\bcancell?ed\b/i.test(text) || /are you sure|do you want|would you like/i.test(text)) continue;   // only "order … has been cancelled" notices, never a question
      if (d.querySelector('input:not([type=hidden]), textarea, select, md-checkbox, md-radio-button')) continue;
      var btns = [].slice.call(d.querySelectorAll('button')).filter(function (b) { var br = b.getBoundingClientRect(); return br.width > 0 && !b.disabled; });
      var ok = btns.filter(function (b) { return /^(confirm|ok|okay|got it)$/i.test(norm(b.textContent)); });
      if (ok.length !== 1 || btns.length > 2) continue;                    // one clear Confirm (maybe with a Close): nothing else
      d.setAttribute('data-bxt-ack', '1');
      var ord = /#\s*[\d-]{4,}/.exec(text);                              // order number only: the notice also holds the customer's name
      LOG('cancel-popup', { order: ord ? ord[0].replace(/\s+/g, '') : '', button: norm(ok[0].textContent) });
      click(ok[0]);
    }
  }
  setInterval(cancelPopups, 1000);

  /* 4.40.10: Toters' "Merchant guide" tour (Countdown to handover, 1 of 5 … NEXT) covers the page and blocks the
     extension. It is only a guide, so its X is pressed at once. Only a window whose title is exactly
     "Merchant guide"; only its close (X) button, never NEXT or anything else. Logged as guide-closed. */
  /* 4.42.2: tested on the live Toters page (Dec 12). The guide is <md-dialog class="merchant-guide-popup"> and
     its X is <img src="…/close.svg" ng-click="vm.closePopup()" role="button">: no text and no label, so the
     close.svg / closePopup() is what identifies it. A click that did not close it is tried again (3 times). */
  var guideTries = 0, guideAt = 0;
  function guideX(box) {
    var direct = box.querySelector('[ng-click*="closePopup"], [ng-click*="close"], img[src*="close"], .popup-header [role="button"]');
    if (direct && direct.getBoundingClientRect().width > 0) return direct;
    var x = [].slice.call(box.querySelectorAll('button, [role="button"], a, md-icon, i, span, svg, img')).filter(function (b) {
      var br = b.getBoundingClientRect(); if (!(br.width > 0 && br.height > 0)) return false;
      var t = norm(b.textContent), lab = [b.getAttribute('aria-label'), b.getAttribute('title'), b.getAttribute('src'), b.getAttribute('ng-click'), b.getAttribute('alt'),
        typeof b.className === 'string' ? b.className : (b.className && b.className.baseVal)].join(' ');
      return /^(x|×|✕|✖|close|clear)$/i.test(t) || (!t && /close|dismiss/i.test(lab)) || (/close|dismiss/i.test(lab) && t.length <= 5);
    });
    if (!x.length) return null;
    return x[0].closest ? (x[0].closest('button, [role="button"], a') || x[0]) : x[0];
  }
  function guideClose() {
    // 4.42.6: cheap. The 4.42.2 version searched every div/span of the page every 1.5 s (the "Merchant Guide" menu
    // tab is always on the page), which slowed big Toters pages. Now: only the guide dialog itself, or an open dialog.
    var box = document.querySelector('md-dialog.merchant-guide-popup');
    if (!box) {
      var ds = document.querySelectorAll('md-dialog, [role="dialog"], .modal');
      for (var i = 0; i < ds.length && !box; i++) {
        var t = ds[i].querySelector('.popup-header-title, h1, h2, h3, h4, md-toolbar, .modal-title');
        if (t && norm(t.textContent).toLowerCase() === 'merchant guide') box = ds[i];
      }
    }
    if (!box || !(box.getBoundingClientRect().width > 0)) { guideTries = 0; return; }
    if (guideTries >= 3 || Date.now() - guideAt < 2500) return;   // give the last click time to work; stop after 3 tries
    var btn = guideX(box);
    if (!btn) { if (!guideTries) LOG('guide-no-x', { html: String(box.outerHTML || '').slice(0, 300) }); guideTries = 3; return; }
    guideTries++; guideAt = Date.now();
    LOG('guide-closed', { try: guideTries, button: norm(btn.textContent) || String(btn.getAttribute('aria-label') || btn.getAttribute('src') || 'X') });
    click(btn);
  }
  setInterval(guideClose, 1500);

  /* Store list: show each store's Toters ID next to its name while the list is open (display only, CSS ::after,
     so the store name read by storeLabel() / storeIsSelected() never changes). For the Toters Links Editor. */
  setInterval(function () {
    try {
      var s = storeSelect(), id = s && s.getAttribute('aria-owns'), m = id && document.getElementById(id);
      var c = m && m.closest('.md-select-menu-container');
      if (c && !c.classList.contains('bxv-store-ids')) c.classList.add('bxv-store-ids');
    } catch (e) {}
  }, 1000);

  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (msg && msg.type === 'bxvPing') {                    // 4.45.1 tab health check from the extension
        try { sendResponse({ ok: true, sys: 'toters', busy: !!jobBusyAny(), items: !!jobBusyAny(), wait: agentWait, beat: beat, signedIn: totersSignedIn(), task: running }); } catch (e) {}
        return;
      }
      if (!msg || msg.type !== 'totersTask') return;          // other messages (the checker's bxvScan) are answered by their own script
      run(msg.task);
      try { sendResponse({ ok: true }); } catch (e) { /* sender gone */ }   // answer, so Briefing View does not reload this tab
    });
    chrome.runtime.sendMessage({ type: 'totersHello' }, function (r) {
      void chrome.runtime.lastError;
      if (r && r.task) run(r.task); else curResume();
    });
  } catch (e) { /* extension reloaded: nothing to do */ }
})();

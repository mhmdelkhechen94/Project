/* Briefing View — background worker
   Only two jobs:
   1. the red number on the extension's toolbar icon (how many items are 86)
   2. Windows pop-up notifications for new alerts
   It accepts messages only from Briefing View's own page script. It has no
   access to any website and sends nothing anywhere. */
try { importScripts('log.js'); } catch (e) {}
function LOG(e, d) { try { if (self.BXLOG) self.BXLOG(e, d); } catch (x) {} }

'use strict';

var counts = {};            // tabId -> { n: number, stale: boolean }
var awake = {};             // tabIds already protected from Chrome's Memory Saver
var recentNotif = {};       // title|message -> time shown (duplicate filter)
var notifTabs = {};         // notificationId -> tabId

function refreshBadge() {
  var ids = Object.keys(counts);
  // The same briefing open in several tabs counts once; different briefing links add up
  var perLink = {}, total = 0, stale = false;
  ids.forEach(function (id) {
    var c = counts[id];
    perLink[c.url] = Math.max(perLink[c.url] || 0, c.n);
    if (c.stale) stale = true;
  });
  Object.keys(perLink).forEach(function (u) { total += perLink[u]; });
  if (!ids.length) {
    chrome.action.setBadgeText({ text: '' });
    chrome.action.setTitle({ title: 'Briefing View' });
    return;
  }
  if (stale) {
    chrome.action.setBadgeText({ text: '!' });
    chrome.action.setBadgeBackgroundColor({ color: '#f59e0b' });
    chrome.action.setTitle({ title: 'Briefing View: the briefing stopped refreshing' });
    return;
  }
  chrome.action.setBadgeText({ text: total ? String(Math.min(total, 99)) : '' });
  chrome.action.setBadgeBackgroundColor({ color: '#dc2626' });
  chrome.action.setTitle({ title: total ? 'Briefing View: ' + total + ' item' + (total > 1 ? 's' : '') + ' 86' : 'Briefing View: nothing 86' });
}

function clip(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

chrome.runtime.onMessage.addListener(function (msg, sender) {
  if (!sender || sender.id !== chrome.runtime.id || !sender.tab || !msg || typeof msg !== 'object') return;
  var tabId = sender.tab.id;

  if (msg.type === 'badge') {
    // Never let Chrome put the briefing tab to sleep (it would stop all alerts)
    if (!awake[tabId]) {
      awake[tabId] = 1;
      chrome.tabs.update(tabId, { autoDiscardable: false }, function () { void chrome.runtime.lastError; });
    }
    var n = Number(msg.count);
    counts[tabId] = { n: isFinite(n) && n > 0 ? Math.floor(n) : 0, stale: msg.stale === true,
      url: String(sender.url || sender.tab.url || tabId).split('#')[0].toLowerCase() };
    refreshBadge();
  } else if (msg.type === 'notify') {
    // Same alert from a second briefing tab within 15 s: show it only once
    var sig = String(msg.title) + '|' + String(msg.message), now = Date.now();
    Object.keys(recentNotif).forEach(function (k) { if (now - recentNotif[k] > 15000) delete recentNotif[k]; });
    if (!msg.test && recentNotif[sig]) return;
    recentNotif[sig] = now;
    // 4.43.0: EVERY pop-up closes by itself after 5 seconds, on every PC. A critical one ("you must act": an 86 not
    // turned off / on in time, Toters / Weevi not matching the briefing, Weevi zones wrong) is also kept inside the
    // briefing page ("Needs attention" box, responsible PCs only) until it is solved or dismissed.
    var critical = msg.sticky === true && !msg.test;
    if (critical) addCritical(msg, sender);
    chrome.notifications.create('', {
      type: 'basic',
      iconUrl: msg.kind === 'back' ? 'icon-back.png' : msg.kind === 'time' ? 'icon-time.png' : 'icon128.png',
      title: clip(msg.title, 54),
      message: clip(String(msg.message || '').split('\n').slice(0, 2).join('\n'), 90),
      silent: false,
      priority: critical ? 1 : 0,
      requireInteraction: false
    }, function (id) {
      if (chrome.runtime.lastError || !id) return;
      setTimeout(function () { chrome.notifications.clear(id, function () { void chrome.runtime.lastError; }); }, 5000);
      var hks = Array.isArray(msg.hks) ? msg.hks.filter(function (x) { return typeof x === 'string'; }).slice(0, 50) : [];
      notifTabs[id] = { tabId: tabId, windowId: sender.tab.windowId, sticky: msg.sticky === true, hks: hks, at: Date.now() };
      saveNotifs();
    });
    // Responsible PC: flash Chrome on the taskbar until someone opens it
    if (msg.sticky === true && !msg.test) {
      chrome.windows.get(sender.tab.windowId, function (w) {
        if (chrome.runtime.lastError || !w || (w.focused && w.state !== 'minimized')) return;
        chrome.windows.update(w.id, { drawAttention: true }, function () { void chrome.runtime.lastError; });
      });
    }
  } else if (msg.type === 'stillOpen') {
    // Items finished (here or on another responsible PC): close their pop-ups
    var open = {};
    (Array.isArray(msg.hks) ? msg.hks : []).forEach(function (k) { open[k] = 1; });
    withNotifs(function () {
      var changed = false;
      Object.keys(notifTabs).forEach(function (id) {
        var t = notifTabs[id];
        if (!t || t.tabId !== tabId || !t.sticky || !t.hks || !t.hks.length) return;
        if (t.hks.some(function (k) { return open[k]; })) return;
        chrome.notifications.clear(id);
        delete notifTabs[id]; changed = true;
      });
      if (changed) saveNotifs();
      if (!Object.keys(open).length) {
        chrome.windows.update(sender.tab.windowId, { drawAttention: false }, function () { void chrome.runtime.lastError; });
      }
    });
  } else if (msg.type === 'bye') {
    delete counts[tabId];
    refreshBadge();
  }
});

/* Critical alerts for the briefing's "Needs attention" box (4.43.0). Kept in chrome.storage.local
   'bxv-critical' (newest last, max 40, 24 h). Solved / dismissed ones are listed by the briefing pages in
   'bxv-critical-gone' and never written back here. page = the briefing page that raised it (rd, dd, bt, btb);
   brand = from the title ("RD · …") when it came from the Toters / Weevi tab. */
var CRIT = 'bxv-critical', CRIT_GONE = 'bxv-critical-gone', critQueue = Promise.resolve();
function addCritical(msg, sender) {
  var page = /^(rd|dd|bt|btb)$/.test(String(msg.page || '')) ? msg.page : '';
  var bm = /^(RD|DD|BT)\b/.exec(String(msg.title || ''));
  var e = { id: 'C' + Date.now() + Math.random().toString(36).slice(2, 6), at: Date.now(),
    title: clip(msg.title, 80), message: clip(String(msg.message || ''), 400), kind: String(msg.kind || '').slice(0, 10),
    hks: Array.isArray(msg.hks) ? msg.hks.filter(function (x) { return typeof x === 'string'; }).slice(0, 50) : [],
    page: page, brand: page ? (page === 'btb' ? 'bt' : page) : bm ? bm[1].toLowerCase() : '',
    from: /caterinsight|test\.html/.test(String((sender && sender.url) || '')) ? 'briefing' : /weevi/.test(String((sender && sender.url) || '')) ? 'weevi' : 'toters' };
  // one save at a time: two alerts sent together (e.g. "not turned off" + "not turned on") both read the old list,
  // and the second write erased the first
  critQueue = critQueue.then(function () { return new Promise(function (done) {
  chrome.storage.local.get([CRIT, CRIT_GONE], function (r) {
    var gone = (r && r[CRIT_GONE]) || {}, cut = Date.now() - 24 * 3600000;
    var list = (Array.isArray(r && r[CRIT]) ? r[CRIT] : []).filter(function (x) { return x && x.at > cut && !gone[x.id]; });
    // the same alert again (repeat reminder): one entry, moved to the top with the new time
    list = list.filter(function (x) { return !(x.title === e.title && x.message === e.message && x.page === e.page); });
    list.push(e);
    var o = {}; o[CRIT] = list.slice(-40);
    // the briefing pages own 'bxv-critical-gone' (and clean it): never written here, so a dismiss is never lost
    chrome.storage.local.set(o, function () { void chrome.runtime.lastError; done(); });
  });
  }); });
}

// Pop-ups are remembered in storage: a pop-up that stays on screen may be clicked
// long after the background went to sleep and forgot it.
var notifLoaded = false;
function withNotifs(fn) {
  if (notifLoaded) { fn(); return; }
  chrome.storage.local.get('bxv-notif', function (d) {
    if (!notifLoaded) {
      notifLoaded = true;
      var saved = (d && d['bxv-notif']) || {}, cut = Date.now() - 24 * 3600 * 1000;
      Object.keys(saved).forEach(function (id) {
        if (!notifTabs[id] && saved[id] && saved[id].at > cut) notifTabs[id] = saved[id];
      });
    }
    fn();
  });
}
function saveNotifs() { withNotifs(function () { chrome.storage.local.set({ 'bxv-notif': notifTabs }); }); }

// Clicking a pop-up brings Chrome up (even from minimized), opens the briefing tab
// and shows the item
chrome.notifications.onClicked.addListener(function (id) {
  chrome.notifications.clear(id);
  withNotifs(function () {
    var t = notifTabs[id];
    delete notifTabs[id];
    saveNotifs();
    if (!t) return;
    chrome.tabs.update(t.tabId, { active: true }, function (tab) {
      if (chrome.runtime.lastError || !tab) return;
      var wid = tab.windowId;
      chrome.windows.update(wid, { focused: true, drawAttention: false }, function () {
        void chrome.runtime.lastError;
        setTimeout(function () {
          chrome.windows.get(wid, function (w) {
            if (chrome.runtime.lastError || !w || w.state !== 'minimized') return;
            chrome.windows.update(wid, { state: 'maximized', focused: true }, function () { void chrome.runtime.lastError; });
          });
        }, 300);
      });
      if (t.hks && t.hks[0]) chrome.tabs.sendMessage(t.tabId, { type: 'jump', hk: t.hks[0] }, function () { void chrome.runtime.lastError; });
    });
  });
});
chrome.notifications.onClosed.addListener(function (id) {
  withNotifs(function () { if (notifTabs[id]) { delete notifTabs[id]; saveNotifs(); } });
});

// A closed briefing tab must not leave an old number on the icon
chrome.tabs.onRemoved.addListener(function (tabId) {
  delete awake[tabId];
  if (counts[tabId]) delete counts[tabId];
  else if (!Object.keys(counts).length) { /* worker restarted and lost its list */ }
  refreshBadge();
});

/* ===================== AUTO-UPDATE FROM THE SHARED FOLDER =====================
   When every PC loads the extension from the same shared folder, replacing the
   files there is enough: the extension notices the new version number and
   reloads itself. Safety checks before reloading:
   - the new manifest must be complete and readable,
   - every file it lists must exist and not be empty,
   - the same new version must still be there 15 seconds later
     (so it never reloads in the middle of a copy).
   It only reads its own folder. */
var updateBusy = false;
var lastUpdateCheck = 0;

function readOwn(path) {
  return fetch(chrome.runtime.getURL(path) + '?t=' + Date.now(), { cache: 'no-store' })
    .then(function (r) { if (!r.ok) throw new Error(path + ' missing'); return r.text(); });
}

function newVersionReady() {
  return readOwn('manifest.json').then(function (txt) {
    var m = JSON.parse(txt);                       // half-copied file -> throws -> no update
    if (!m || !m.version) throw new Error('no version');
    if (m.version === chrome.runtime.getManifest().version) return null;
    var files = [];
    if (m.background && m.background.service_worker) files.push(m.background.service_worker);
    (m.content_scripts || []).forEach(function (cs) {
      (cs.js || []).forEach(function (f) { files.push(f); });
      (cs.css || []).forEach(function (f) { files.push(f); });
    });
    (m.web_accessible_resources || []).forEach(function (w) {   // page helpers (toters-page.js, weevi-page.js)
      (w.resources || []).forEach(function (f) { if (files.indexOf(f) < 0) files.push(f); });
    });
    if (!files.length) throw new Error('no files listed');
    ['sync.html', 'sync.js', 'test.html', 'test.js', 'test.css', 'report.html', 'report.js', 'icon-back.png', 'icon-time.png'].forEach(function (f) { if (files.indexOf(f) < 0) files.push(f); });   // sync, test and report pages
    var ic = m.icons || {};
    Object.keys(ic).forEach(function (k) { if (files.indexOf(ic[k]) < 0) files.push(ic[k]); });
    return Promise.all(files.map(readOwn)).then(function (bodies) {
      if (bodies.some(function (b) { return !b || b.length < 50; })) throw new Error('empty file');
      // 4.41.0 safe update: a fingerprint of every file. The reload happens only when it is the same 15 s later,
      // so copying a zip file by file (manifest first or last) never reloads half old, half new.
      var sig = bodies.map(function (b) { var h = 0; for (var i = 0; i < b.length; i += 7) h = (h * 31 + b.charCodeAt(i)) | 0; return b.length + ':' + h; }).join('|');
      bodies.forEach(function (b, i) { if (/\.js$/.test(files[i]) && !/[;})\]]\s*$/.test(b)) throw new Error(files[i] + ' looks cut off'); });
      return { v: m.version, sig: sig };
    });
  });
}

// report(status, folderVersion) is optional: used by "Check for update now"
function checkForUpdate(force, report) {
  report = report || function () {};
  var running = chrome.runtime.getManifest().version;
  if (updateBusy) { report('busy', null); return; }
  if (!force && Date.now() - lastUpdateCheck < 45000) return;
  lastUpdateCheck = Date.now();
  updateBusy = true;
  newVersionReady().then(function (v1) {
    if (!v1) { updateBusy = false; report('current', running); return; }
    report('updating', v1.v);
    setTimeout(function () {                       // confirm the copy has finished: same version AND same files
      newVersionReady().then(function (v2) {
        if (v2 && v2.v === v1.v && v2.sig === v1.sig) {
          try { chrome.storage.local.set({ 'bxv-updated': { from: running, to: v2.v, at: Date.now() } }); } catch (e) {}
          chrome.runtime.reload();
        } else updateBusy = false;                 // still copying: the next check (within a minute) tries again
      }, function () { updateBusy = false; });
    }, 15000);
  }, function () { updateBusy = false; report('unreadable', null); });
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!sender || sender.id !== chrome.runtime.id || !msg) return;
  if (msg.type === 'checkUpdate') { checkForUpdate(false); tabHealth(); }   // every minute from each briefing page
  if (msg.type === 'checkUpdateNow') {
    checkForUpdate(true, function (status, v) { sendResponse({ status: status, version: v }); });
    return true;                                   // answer comes back asynchronously
  }
});
/* ---------------- Toters links (toters-links.json) ----------------
   Read fresh from the extension folder, so a new file saved by the links
   editor reaches every PC within a minute, without any reload. A broken file
   is ignored and the last good one is kept. */
var linksGood = null, linksAt = 0, linksBusy = null;
function validLinks(d) {
  return d && typeof d === 'object' && d.branches && typeof d.branches === 'object' &&
    d.ingredients && typeof d.ingredients === 'object' && !Array.isArray(d.ingredients);
}
function getLinks(force) {
  if (!force && linksGood && Date.now() - linksAt < 20000) return Promise.resolve(linksGood);
  if (linksBusy) return linksBusy;
  linksBusy = readOwn('toters-links.json').then(function (txt) {
    var d = JSON.parse(txt);
    if (!validLinks(d)) throw new Error('bad links file');
    linksGood = d; linksAt = Date.now();
    try { chrome.storage.local.set({ linksBackup: txt }); } catch (e) {}   // last good copy
    return d;
  }).catch(function () {
    linksAt = Date.now();
    if (linksGood) return linksGood;
    return new Promise(function (res) {                     // file broken right after a restart: use the backup
      try {
        chrome.storage.local.get(['linksBackup'], function (r) {
          try { var d = JSON.parse(r && r.linksBackup); if (validLinks(d)) linksGood = d; } catch (e) {}
          res(linksGood);
        });
      } catch (e) { res(null); }
    });
  })
    .then(function (d) { linksBusy = null; return d; });
  return linksBusy;
}
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!sender || sender.id !== chrome.runtime.id || !msg) return;
  if (msg.type === 'getLinks') {
    getLinks(!!msg.force).then(function (d) {
      sendResponse(d ? { updated: d.updated || '', enabled: d.enabled !== false, branches: d.branches, ingredients: d.ingredients, weevi: d.weevi || null, brands: d.brands || null, auto: d.auto || null, autoRun: d.autoRun === true, autoPcs: d.autoPcs && typeof d.autoPcs === 'object' ? d.autoPcs : null, autoRunPc: typeof d.autoRunPc === 'string' ? d.autoRunPc : '', totersItems: d.totersItems || null, spanFollow: Array.isArray(d.spanFollow) ? d.spanFollow : null, spanNormal: d.spanNormal && typeof d.spanNormal === 'object' ? d.spanNormal : null, spanExtra: d.spanExtra && typeof d.spanExtra === 'object' ? d.spanExtra : null,
        // 4.42.8: the editor's "Main zone in Weevi" / "Zone normal time" (spanZone) and the hub names were never passed on
        spanZone: d.spanZone && typeof d.spanZone === 'object' ? d.spanZone : null, hubNames: d.hubNames && typeof d.hubNames === 'object' ? d.hubNames : null,
        email: d.email && typeof d.email === 'object' ? d.email : null,          // 4.44.0 briefing picture by email
        emails: Array.isArray(d.emails) ? d.emails.filter(function (x) { return x && typeof x === 'object'; }).slice(0, 20) : null,   // 4.45.0 several emails

        logEmail: d.logEmail && typeof d.logEmail === 'object' ? d.logEmail : null,   // 4.49.0 step-log email times
        responsible: respList(d) } : null);
    });
    return true;
  }
});

chrome.runtime.onStartup.addListener(function () { checkForUpdate(false); });
checkForUpdate(false);

/* ---------------- Open in Toters ----------------
   A briefing card asks to open Toters for a store + list of items.
   Everything happens in ONE Toters tab: the one we used last, or else any
   Toters tab that is already open. A new tab is opened only when there is
   no Toters tab at all. The Toters helper fills the store, the search and
   (Fast mode) the availability window; the agent presses Confirm. */
var TOTERS_URL = 'https://merchant.totersapp.com/#/retailer-items';
var TOTERS_RE = /^https:\/\/merchant\.totersapp\.com\//;
// storage.session needs Chrome 102+; older Chrome falls back to storage.local
function sess() { return chrome.storage && (chrome.storage.session || chrome.storage.local) || null; }
var openingToters = false;                    // stops a double click opening 2 tabs
var latestTotersTask = null;

function findTotersTab(savedId, cb) {
  var fromQuery = function () {
    chrome.tabs.query({ url: 'https://merchant.totersapp.com/*' }, function (tabs) {
      if (chrome.runtime.lastError || !tabs || !tabs.length) return cb(null);
      tabs.sort(function (a, b) {               // the one used most recently first
        return (b.active ? 1 : 0) - (a.active ? 1 : 0) || (b.lastAccessed || 0) - (a.lastAccessed || 0);
      });
      cb(tabs[0]);
    });
  };
  if (!savedId) return fromQuery();
  chrome.tabs.get(savedId, function (tab) {
    if (chrome.runtime.lastError || !tab) return fromQuery();
    var u = tab.pendingUrl || tab.url || '';
    // a tab we just opened can still be loading (no address yet): it is still ours
    if (!TOTERS_RE.test(u) && !(u === '' || u === 'about:blank' || /^chrome-error:/.test(u))) return fromQuery();
    cb(tab);
  });
}

// Hand the latest task to the Toters tab. The helper answers the message, so a reply
// error means the page is not listening (closed / loading): only then reload it.
// A newer task that arrived while this message was in flight is sent again.
function deliverToters(tabId) {
  var sentId = latestTotersTask && latestTotersTask.id;
  chrome.tabs.sendMessage(tabId, { type: 'totersTask', task: latestTotersTask }, function () {
    var err = chrome.runtime.lastError;
    LOG('deliver-toters', { id: sentId, err: err ? String(err.message || err) : '' });
    if (err && /Receiving end does not exist|Could not establish connection/i.test(String(err.message || err))) {
      // the tab was open before the extension was updated / reloaded: it has no helper. Changing only the
      // part after # does not reload a page, so reload it for real; the helper then asks for the job (hello).
      chrome.tabs.update(tabId, { url: TOTERS_URL }, function () {
        void chrome.runtime.lastError;
        chrome.tabs.reload(tabId, {}, function () { void chrome.runtime.lastError; LOG('tab-reload', { tab: tabId, why: 'no helper' }); });
      });
      openingToters = false;
      return;
    }
    if (latestTotersTask && latestTotersTask.id !== sentId) return deliverToters(tabId);
    openingToters = false;
  });
}

function openToters(task) {
  var store = sess();
  var save = function (obj, cb) { if (store) store.set(obj, cb || function () {}); else if (cb) cb(); };
  var load = function (cb) { if (store) store.get(['totersTabId'], function (r) { cb((r && r.totersTabId) || null); }); else cb(null); };
  task.id = 'T' + Date.now() + Math.random().toString(36).slice(2, 6);
  task.at = Date.now();
  latestTotersTask = task;
  LOG('open-toters', { id: task.id, store: task.storeName, mode: task.mode, n: (task.items || []).length, busy: openingToters });
  if (openingToters) { save({ totersTask: task }); return; }   // busy: the tab gets the latest task
  openingToters = true;
  save({ totersTask: task }, function () {
    load(function (savedId) {
      findTotersTab(savedId, function (tab) {
        if (!tab) {
          if (store) store.remove('totersTabId');                 // an old closed tab must not take the new tab's job
          chrome.tabs.create({ url: TOTERS_URL, active: true }, function (t) {
            if (chrome.runtime.lastError || !t) { openingToters = false; return; }
            save({ totersTabId: t.id }, function () { openingToters = false; });
          });
          return;
        }
        save({ totersTabId: tab.id }, function () {
          if (!task.quiet) {
            chrome.tabs.update(tab.id, { active: true }, function () { void chrome.runtime.lastError; });
            chrome.windows.update(tab.windowId, { focused: true }, function () { void chrome.runtime.lastError; });
          }
          deliverToters(tab.id);
        });
      });
    });
  });
}

// A job bigger than its size limit is cut: say so in the step log (and the Health panel's problems), never silently
function capWarn(kind, t, limits) {
  var over = [];
  Object.keys(limits).forEach(function (k) { var a = t && t[k]; if (Array.isArray(a) && a.length > limits[k]) over.push(k + ' ' + a.length + ' > ' + limits[k]); });
  if (over.length) LOG('msg-bad', { branch: String(t.branch || t.branchName || 'all'), text: kind + ' job too big, cut: ' + over.join(', ') + '. The rest must be done by hand.' });
}
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!sender || sender.id !== chrome.runtime.id || !msg) return;
  if (msg.type === 'openToters' && msg.task && typeof msg.task === 'object') {
    var t = msg.task;
    capWarn('Toters', t, { items: 200, hks: 40 });
    var clean = {
      mode: t.mode === 'on' ? 'on' : 'off',
      branch: String(t.branch || '').slice(0, 80),
      what: String(t.what || '').slice(0, 120),
      hk: String(t.hk || '').slice(0, 240),
      hks: (Array.isArray(t.hks) ? t.hks : []).slice(0, 40).map(function (x) { return String(x).slice(0, 240); }).filter(Boolean),
      auto: { totersItems: !!(t.auto && t.auto.totersItems === true), totersMods: !(t.auto && t.auto.totersMods === false), totersDirect: !!(t.auto && t.auto.totersDirect === true),
        weeviItems: !!(t.auto && t.auto.weeviItems === true), weeviOpts: !(t.auto && t.auto.weeviOpts === false) },
      withWeevi: t.withWeevi === true,
      quiet: t.quiet === true,
      storeId: Number(t.storeId),
      storeName: String(t.storeName || '').slice(0, 80),
      items: (Array.isArray(t.items) ? t.items : []).slice(0, 200).map(function (x) {
        var it = { name: String(x && x.name || '').slice(0, 120) };
        if (x && x.cat) it.cat = String(x.cat).slice(0, 60);       // only when 2 Toters items share a name
        if (x && x.mod && x.mod.group && x.mod.option)              // a modifier inside this item's add-ons
          it.mod = { group: String(x.mod.group).slice(0, 80), option: String(x.mod.option).slice(0, 80) };
        return it;
      }).filter(function (x) { return x.name; })
    };
    if (isFinite(clean.storeId) && clean.storeId > 0 && clean.items.length) openToters(clean);
    return;
  }
  if (msg.type === 'totersHello' && sender.tab) {
    var st = sess();
    if (!st) { sendResponse({}); return; }
    st.get(['totersTask', 'totersTabId'], function (r) {
      var task = r && r.totersTask;
      // Only the dedicated tab, and only a task asked for in the last 2 minutes
      var fresh = task && Date.now() - task.at < 120000;
      // The tab we are opening can load faster than chrome.tabs.create answers: no tab saved yet,
      // a Toters tab is being opened, so this is it (no other Toters tab existed, or it would be reused)
      if (fresh && !r.totersTabId && openingToters) { st.set({ totersTabId: sender.tab.id }); LOG('hello-early', { sys: 'toters', tab: sender.tab.id }); }
      if (fresh && (r.totersTabId === sender.tab.id || (!r.totersTabId && openingToters))) sendResponse({ task: task });
      else sendResponse({});
    });
    return true;
  }
});
chrome.tabs.onRemoved.addListener(function (tabId) {
  var st = sess(); if (!st) return;
  st.get(['totersTabId'], function (r) { if (r && r.totersTabId === tabId) st.remove('totersTabId'); });
});

/* ---------------- Open in Weevi ----------------
   Same idea as Toters: ONE Weevi tab (the last used, or any open Weevi tab),
   a new one only when none is open. The Weevi helper ticks the items and
   opens "Make Sold Out In Branch"; the agent presses Apply. */
var WEEVI_URL = 'https://dash.weevi.com/#/products';
var WEEVI_RE = /^https:\/\/dash\.weevi\.com\//;
var openingWeevi = false, latestWeeviTask = null;

function findWeeviTab(savedId, cb) {
  var fromQuery = function () {
    chrome.tabs.query({ url: 'https://dash.weevi.com/*' }, function (tabs) {
      if (chrome.runtime.lastError || !tabs || !tabs.length) return cb(null);
      tabs.sort(function (a, b) { return (b.active ? 1 : 0) - (a.active ? 1 : 0) || (b.lastAccessed || 0) - (a.lastAccessed || 0); });
      cb(tabs[0]);
    });
  };
  if (!savedId) return fromQuery();
  chrome.tabs.get(savedId, function (tab) {
    if (chrome.runtime.lastError || !tab) return fromQuery();
    var u = tab.pendingUrl || tab.url || '';
    if (!WEEVI_RE.test(u) && !(u === '' || u === 'about:blank' || /^chrome-error:/.test(u))) return fromQuery();
    cb(tab);
  });
}

// Same as deliverToters: the helper answers; reload only when no page is listening.
function deliverWeevi(tabId) {
  var sentId = latestWeeviTask && latestWeeviTask.id;
  chrome.tabs.sendMessage(tabId, { type: 'weeviTask', task: latestWeeviTask }, function () {
    var err = chrome.runtime.lastError;
    LOG('deliver-weevi', { id: sentId, err: err ? String(err.message || err) : '' });
    if (err && /Receiving end does not exist|Could not establish connection/i.test(String(err.message || err))) {
      // the tab was open before the extension was updated / reloaded: it has no helper. Changing only the
      // part after # does not reload a page, so reload it for real; the helper then asks for the job (hello).
      chrome.tabs.update(tabId, { url: WEEVI_URL }, function () {
        void chrome.runtime.lastError;
        chrome.tabs.reload(tabId, {}, function () { void chrome.runtime.lastError; LOG('tab-reload', { tab: tabId, why: 'no helper' }); });
      });
      openingWeevi = false;
      return;
    }
    if (latestWeeviTask && latestWeeviTask.id !== sentId) return deliverWeevi(tabId);
    openingWeevi = false;
  });
}

function openWeevi(task) {
  var store = sess();
  var save = function (obj, cb) { if (store) store.set(obj, cb || function () {}); else if (cb) cb(); };
  var load = function (cb) { if (store) store.get(['weeviTabId'], function (r) { cb((r && r.weeviTabId) || null); }); else cb(null); };
  task.id = 'W' + Date.now() + Math.random().toString(36).slice(2, 6);
  task.at = Date.now();
  latestWeeviTask = task;
  LOG('open-weevi', { id: task.id, branch: task.branchName || task.branch, mode: task.mode, reset: !!task.resetAll, busy: openingWeevi });
  if (openingWeevi) { save({ weeviTask: task }); return; }
  openingWeevi = true;
  save({ weeviTask: task }, function () {
    load(function (savedId) {
      findWeeviTab(savedId, function (tab) {
        if (!tab) {
          if (store) store.remove('weeviTabId');                 // an old closed tab must not take the new tab's job
          chrome.tabs.create({ url: WEEVI_URL, active: true }, function (t) {
            if (chrome.runtime.lastError || !t) { openingWeevi = false; return; }
            save({ weeviTabId: t.id }, function () { openingWeevi = false; });
          });
          return;
        }
        save({ weeviTabId: tab.id }, function () {
          if (!task.quiet) {
            chrome.tabs.update(tab.id, { active: true }, function () { void chrome.runtime.lastError; });
            chrome.windows.update(tab.windowId, { focused: true }, function () { void chrome.runtime.lastError; });
          }
          deliverWeevi(tab.id);
        });
      });
    });
  });
}

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!sender || sender.id !== chrome.runtime.id || !msg) return;
  if (msg.type === 'openWeevi' && msg.task && typeof msg.task === 'object') {
    var t = msg.task;
    capWarn('Weevi', t, { items: 200, opts: 120, hks: 40 });
    var clean = {
      mode: t.mode === 'on' ? 'on' : 'off',
      branch: String(t.branch || '').slice(0, 80),
      what: String(t.what || '').slice(0, 120),
      hk: String(t.hk || '').slice(0, 240),
      hks: (Array.isArray(t.hks) ? t.hks : []).slice(0, 40).map(function (x) { return String(x).slice(0, 240); }).filter(Boolean),
      auto: { totersItems: !!(t.auto && t.auto.totersItems === true), totersMods: !(t.auto && t.auto.totersMods === false),
        weeviItems: !!(t.auto && t.auto.weeviItems === true), weeviOpts: !(t.auto && t.auto.weeviOpts === false),
        weeviDirect: !!(t.auto && t.auto.weeviDirect === true) },
      branchId: Number(t.branchId),
      quiet: t.quiet === true,
      branchName: String(t.branchName || '').slice(0, 80),
      api: /^https:\/\/[a-z0-9-]+\.weevi\.com\/?$/i.test(String(t.api || '')) ? String(t.api) : '',
      brand: String(t.brand || '').slice(0, 60),
      items: (Array.isArray(t.items) ? t.items : []).slice(0, 200).map(function (x) {
        return { name: String(x && x.name || '').slice(0, 120),
          weevi: (Array.isArray(x && x.weevi) ? x.weevi : []).slice(0, 6).map(function (n) { return String(n).slice(0, 120); }) };
      }).filter(function (x) { return x.name; }),
      opts: (Array.isArray(t.opts) ? t.opts : []).slice(0, 120).map(function (x) {
        return { name: String(x && x.name || '').slice(0, 80),
          weevi: (Array.isArray(x && x.weevi) ? x.weevi : []).slice(0, 6).map(function (n) { return String(n).slice(0, 80); }) };
      }).filter(function (x) { return x.name; })
    };
    if (isFinite(clean.branchId) && clean.branchId > 0 && clean.branchName && clean.api && (clean.items.length || clean.opts.length)) openWeevi(clean);
    return;
  }
  if (msg.type === 'weeviNightly' && msg.task && typeof msg.task === 'object') {
    (Array.isArray(msg.task.groups) ? msg.task.groups : []).forEach(function (g) { capWarn('Nightly', { branch: g && g.brand, branches: g && g.branches }, { branches: 40 }); });
    var groups = (Array.isArray(msg.task.groups) ? msg.task.groups : []).slice(0, 6).map(function (g) {
      return { api: /^https:\/\/[a-z0-9-]+\.weevi\.com\/?$/i.test(String(g && g.api || '')) ? String(g.api) : '',
        brand: String(g && g.brand || '').slice(0, 60),
        branches: (Array.isArray(g && g.branches) ? g.branches : []).slice(0, 40).map(function (b) {
          return { branchId: Number(b && b.branchId), branchName: String(b && b.branchName || '').slice(0, 80) };
        }).filter(function (b) { return isFinite(b.branchId) && b.branchId > 0 && b.branchName; }) };
    }).filter(function (g) { return g.api && g.branches.length; });
    if (groups.length) openWeevi({ resetAll: true, mode: 'on', quiet: msg.task.quiet === true, groups: groups,
      branch: 'All branches', what: 'Everything back ON', branchName: '', api: '', items: [], opts: [],
      auto: { totersItems: false, totersMods: false, weeviItems: true, weeviOpts: true } });
    return;
  }
  if (msg.type === 'tabSick' && sender.tab && (msg.sys === 'toters' || msg.sys === 'weevi')) {   // a helper says its page is broken
    tabSickReport(msg.sys, sender.tab.id, String(msg.why || '').slice(0, 80));
    return;
  }
  if (msg.type === 'weeviSpanEnsure') {          // delivery-time jobs are waiting: make sure a Weevi tab is there to do them
    ensureWeeviTab();
    return;
  }
  if (msg.type === 'weeviHello' && sender.tab) {
    var st = sess();
    if (!st) { sendResponse({}); return; }
    st.get(['weeviTask', 'weeviTabId'], function (r) {
      var task = r && r.weeviTask;
      var fresh = task && Date.now() - task.at < 120000;
      if (fresh && !r.weeviTabId && openingWeevi) { st.set({ weeviTabId: sender.tab.id }); LOG('hello-early', { sys: 'weevi', tab: sender.tab.id }); }
      if (fresh && (r.weeviTabId === sender.tab.id || (!r.weeviTabId && openingWeevi))) sendResponse({ task: task });
      else sendResponse({});
    });
    return true;
  }
});
// Delivery-time sync: use the Weevi tab we already use (or any Weevi tab); open one in the background if none.
// Never steals focus. The helper takes the jobs from chrome.storage.local when it is free.
function ensureWeeviTab() {
  if (openingWeevi) return;                      // an items job is opening the tab right now: it picks the jobs up too
  var store = sess();
  var load = function (cb) { if (store) store.get(['weeviTabId'], function (r) { cb((r && r.weeviTabId) || null); }); else cb(null); };
  load(function (savedId) {
    findWeeviTab(savedId, function (tab) {
      if (tab) {
        chrome.tabs.sendMessage(tab.id, { type: 'weeviSpanPoke' }, function () {
          var err = chrome.runtime.lastError;
          LOG('span-ensure', { tab: tab.id, err: err ? String(err.message || err) : '' });
          // the page has no helper (extension updated, or an error page): load Weevi again
          if (err && /Receiving end does not exist|Could not establish connection/i.test(String(err.message || err)) && !openingWeevi)
            chrome.tabs.get(tab.id, function (t) {          // a change of the '#' part only does NOT reload: reload for real
              void chrome.runtime.lastError;
              if (t && /^https:\/\/dash\.weevi\.com\//.test(t.url || '')) chrome.tabs.reload(tab.id, {}, function () { void chrome.runtime.lastError; });
              else chrome.tabs.update(tab.id, { url: WEEVI_URL }, function () { void chrome.runtime.lastError; });
              LOG('span-reload', { tab: tab.id });
            });
        });
        return;
      }
      if (store) store.remove('weeviTabId');
      openingWeevi = true;
      chrome.tabs.create({ url: WEEVI_URL, active: false }, function (t) {
        if (chrome.runtime.lastError || !t) { openingWeevi = false; return; }
        LOG('span-ensure', { opened: t.id });
        if (store) store.set({ weeviTabId: t.id }, function () { openingWeevi = false; }); else openingWeevi = false;
      });
    });
  });
}

chrome.tabs.onRemoved.addListener(function (tabId) {
  var st = sess(); if (!st) return;
  st.get(['weeviTabId'], function (r) { if (r && r.weeviTabId === tabId) st.remove('weeviTabId'); });
});

/* ===================== TAB HEALTH (4.45.1) =====================
   The Toters and Weevi tabs this extension works in can crash ("Aw, Snap"), freeze, or load half
   (white page, list that never comes). Before, someone had to notice and refresh the tab by hand.
   Now, about every minute (when a briefing page checks for updates), each of those two tabs is asked
   "are you OK?" (bxvPing). A tab is replaced when, on 2 checks in a row:
     - it does not answer at all (crashed / error page / no helper)       -> "no answer"
     - it does not answer within 15 s (frozen page)                      -> "frozen"
     - it is in the middle of a job but did nothing for 8 min            -> "job stuck"
   or at once when the helper itself reports that Toters / Weevi did not open although signed in.
   Replaced = a NEW tab is opened at the same place, the old one is closed, and the job continues:
     - automatic jobs (auto turn off/on, auto-fix, the 00:10 night job) are picked up by the new tab
       from their saved record (bxv-cur-toters / bxv-cur-weevi), as after a reload;
     - an agent's job younger than 15 min is handed to the new tab again (items already right are skipped);
     - delivery-time jobs are kept in storage and done by the new Weevi tab.
   Never: while an agent is in the middle of a window on purpose (Confirm / Apply waiting), while signed
   out (a new tab cannot sign in: written to the log instead), more than 3 times an hour per site, or
   within 3 min of the last replacement. Every replacement is written to the step log (tab-recover). */
var HEALTH_EVERY = 55000, HEALTH_PING_MS = 15000, HEALTH_STUCK_MS = 8 * 60000, HEALTH_MAX_HOUR = 3, HEALTH_GAP_MS = 3 * 60000;
var healthAt = 0, healthStrike = { toters: null, weevi: null }, signedOutSaid = { toters: 0, weevi: 0 };
var HEALTH_SYS = {
  toters: { idKey: 'totersTabId', taskKey: 'totersTask', url: function () { return TOTERS_URL; }, re: TOTERS_RE,
            opening: function (v) { if (v !== undefined) openingToters = v; return openingToters; } },
  weevi:  { idKey: 'weeviTabId', taskKey: 'weeviTask', url: function () { return WEEVI_URL; }, re: /^https:\/\/dash\.weevi\.com\//,
            opening: function (v) { if (v !== undefined) openingWeevi = v; return openingWeevi; } }
};
function tabHealth() {
  var now = Date.now();
  if (now - healthAt < HEALTH_EVERY) return;
  healthAt = now;
  var st = sess(); if (!st) return;
  st.get(['totersTabId', 'weeviTabId'], function (r) {
    if (chrome.runtime.lastError || !r) return;
    ['toters', 'weevi'].forEach(function (sys) {
      var S = HEALTH_SYS[sys], id = r[S.idKey];
      if (!id || S.opening()) { healthStrike[sys] = null; return; }
      chrome.tabs.get(id, function (tab) {
        if (chrome.runtime.lastError || !tab) { healthStrike[sys] = null; return; }   // closed: the next job opens a new one
        var u = tab.pendingUrl || tab.url || '';
        if (/^chrome-error:/.test(u) || tab.discarded) return healthBad(sys, tab, tab.discarded ? 'tab unloaded by Chrome' : 'error page');
        if (u && !S.re.test(u)) { healthStrike[sys] = null; return; }                 // someone used the tab for another site
        if (tab.status === 'loading') {                                                  // loading: fine for 90 s
          var ls = healthStrike[sys];
          if (!ls || ls.why !== 'still loading') healthStrike[sys] = { n: 0, why: 'still loading', since: now };
          else if (now - ls.since > 90000) healthBad(sys, tab, 'page stuck loading');
          return;
        }
        var answered = false;
        var timer = setTimeout(function () { if (!answered) { answered = true; healthBad(sys, tab, 'frozen (no answer in 15 s)'); } }, HEALTH_PING_MS);
        chrome.tabs.sendMessage(tab.id, { type: 'bxvPing' }, function (rep) {
          var err = chrome.runtime.lastError;
          if (answered) return;
          answered = true; clearTimeout(timer);
          if (err || !rep || !rep.ok) return healthBad(sys, tab, 'no answer (crashed or page not loaded)');
          if (!rep.signedIn) {                                                            // a new tab cannot fix this
            healthStrike[sys] = null;
            if (now - signedOutSaid[sys] > 30 * 60000) { signedOutSaid[sys] = now; LOG('tab-signed-out', { sys: sys, tab: tab.id }); }
            return;
          }
          if (rep.busy && !rep.wait && rep.beat && now - rep.beat > HEALTH_STUCK_MS)
            return healthBad(sys, tab, 'job stuck (nothing done for ' + Math.round((now - rep.beat) / 60000) + ' min)');
          healthStrike[sys] = null;                                                       // healthy
        });
      });
    });
  });
}
/* 4.63.1: "is the Toters / Weevi tab still working on an items job?" for the auto queues of the briefing pages.
   A job that takes longer than 4 min keeps its turn while the tab is still doing something (or waits for an
   agent on purpose), so the next job can no longer replace it halfway. A tab that did nothing for 8 min is
   "stuck" (the same rule as the tab health check) and is not waited for. */
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!msg || msg.type !== 'tabWork' || !sender || sender.id !== chrome.runtime.id) return;
  var S = HEALTH_SYS[msg.sys], st = sess();
  if (!S || !st) { sendResponse({ ok: false }); return; }
  var done = false, reply = function (o) { if (!done) { done = true; try { sendResponse(o); } catch (e) {} } };
  if (S.opening()) { reply({ ok: true, working: true, why: 'opening' }); return true; }
  st.get([S.idKey], function (r) {
    var id = r && r[S.idKey];
    if (chrome.runtime.lastError || !id) return reply({ ok: true, working: false, why: 'no tab' });
    var timer = setTimeout(function () { reply({ ok: true, working: false, why: 'no answer' }); }, HEALTH_PING_MS);
    chrome.tabs.sendMessage(id, { type: 'bxvPing' }, function (rep) {
      clearTimeout(timer);
      if (chrome.runtime.lastError || !rep || !rep.ok) return reply({ ok: true, working: false, why: 'no answer' });
      var items = rep.items != null ? rep.items : rep.busy, idle = rep.beat ? Date.now() - rep.beat : 0;
      if (!items) return reply({ ok: true, working: false, why: 'idle' });
      if (!rep.wait && idle > HEALTH_STUCK_MS) return reply({ ok: true, working: false, why: 'stuck' });
      reply({ ok: true, working: true, why: rep.wait ? 'waiting for agent' : 'working', idle: idle });
    });
  });
  return true;
});
function healthBad(sys, tab, why) {
  var s = healthStrike[sys];
  if (!s || s.tab !== tab.id || s.why === 'still loading') s = healthStrike[sys] = { n: 0, tab: tab.id, why: why, since: Date.now() };
  s.n++; s.why = why;
  LOG('tab-unwell', { sys: sys, tab: tab.id, why: why, n: s.n });
  if (s.n >= 2) recoverTab(sys, tab.id, why);
}
function tabSickReport(sys, tabId, why) {
  var st = sess(); if (!st) return;
  st.get([HEALTH_SYS[sys].idKey], function (r) {
    if (!r || r[HEALTH_SYS[sys].idKey] !== tabId) return;          // only the tab this extension works in
    LOG('tab-unwell', { sys: sys, tab: tabId, why: why, n: 'helper' });
    recoverTab(sys, tabId, why);
  });
}
function recoverTab(sys, oldId, why) {
  var S = HEALTH_SYS[sys], st = sess(); if (!st) return;
  if (S.opening()) return;
  st.get(['bxv-recover-' + sys, S.taskKey, S.idKey], function (r) {
    if (chrome.runtime.lastError || !r || r[S.idKey] !== oldId) return;
    var now = Date.now(), hist = (r['bxv-recover-' + sys] || []).filter(function (t) { return now - t < 3600000; });
    if (hist.length && now - hist[hist.length - 1] < HEALTH_GAP_MS) return;
    if (hist.length >= HEALTH_MAX_HOUR) {
      if (healthStrike[sys] && !healthStrike[sys].limitSaid) { healthStrike[sys].limitSaid = true; LOG('msg-bad', { branch: sys === 'toters' ? 'Toters' : 'Weevi', text: (sys === 'toters' ? 'Toters' : 'Weevi') + ' tab replaced 3 times this hour and still not working (' + why + '). Check it by hand.' }); }
      return;
    }
    hist.push(now);
    healthStrike[sys] = null;
    // an agent's job younger than 15 min goes to the new tab again (automatic jobs resume from their own record)
    var task = r[S.taskKey], resend = !!(task && now - (task.at || 0) < 15 * 60000);
    var o = {}; o['bxv-recover-' + sys] = hist;
    if (resend) { task.at = now; o[S.taskKey] = task; }
    S.opening(true);
    st.remove(S.idKey, function () {
      st.set(o, function () {
        chrome.tabs.get(oldId, function (old) {
          void chrome.runtime.lastError;
          var where = { url: S.url(), active: !!(old && old.active) };
          if (old) { where.windowId = old.windowId; where.index = old.index; }
          chrome.tabs.create(where, function (t) {
            if (chrome.runtime.lastError || !t) {                    // window gone: any window
              chrome.tabs.create({ url: S.url(), active: false }, function (t2) { void chrome.runtime.lastError; done(t2); });
              return;
            }
            done(t);
          });
          function done(t) {
            if (!t) { S.opening(false); return; }
            var so = {}; so[S.idKey] = t.id;
            st.set(so, function () {
              S.opening(false);
              chrome.tabs.remove(oldId, function () { void chrome.runtime.lastError; });
              LOG('tab-recover', { sys: sys, why: why, old: oldId, tab: t.id, job: resend ? task.id : '', n: hist.length });
            });
          }
        });
      });
    });
  });
}


/* ===================== PC CODE, RESPONSIBLE PCs, SYNC =====================
   Every PC gets a short code (PC-7K3F), kept in chrome.storage.local, shown in
   the briefing settings. The manager lists the responsible codes in the links
   editor ("responsible" in toters-links.json). Only those PCs get the Toters /
   Weevi buttons and the alarm, and only they write a sync file:
     <extension folder>/sync/<code>.json  (written by sync.html, see sync.js)
   Every PC reads the files of the responsible PCs every few seconds, so an 86
   finished (or an item turned back on) on one PC shows on all PCs.
   No responsible PC listed = every PC acts as before and nothing is shared. */
var CODE_RE = /^PC-[A-HJ-NP-Z2-9]{4}$/;
var codeBusy = null;
function myCode() {
  if (codeBusy) return codeBusy;
  codeBusy = new Promise(function (res) {
    chrome.storage.local.get(['bxv-pc'], function (r) {
      var c = r && r['bxv-pc'];
      if (typeof c === 'string' && CODE_RE.test(c)) return res(c);
      var abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789', n = new Uint32Array(4);
      crypto.getRandomValues(n);
      c = 'PC-' + Array.prototype.map.call(n, function (x) { return abc[x % abc.length]; }).join('');
      chrome.storage.local.set({ 'bxv-pc': c }, function () { res(c); });
    });
  });
  return codeBusy;
}
function respList(d) {                              // [{code, name}] from the links file, cleaned
  var out = [], seen = {};
  ((d && d.responsible) || []).forEach(function (x) {
    var code = String(x && (x.code || x) || '').trim().toUpperCase();
    if (!CODE_RE.test(code) || seen[code]) return;
    seen[code] = 1;
    out.push({ code: code, name: String((x && x.name) || '').slice(0, 40) });
  });
  return out;
}
function whoAmI() {
  return Promise.all([myCode(), getLinks(false)]).then(function (r) {
    var code = r[0], list = respList(r[1]);
    var mine = list.some(function (x) { return x.code === code; });
    // the PC chosen for each brand turns that brand's items off/on by itself
    // ("autoPcs": {rd, dd, bt}; older files: one "autoRunPc" for all brands)
    var d = r[1] || {}, per = d.autoPcs && typeof d.autoPcs === 'object' ? d.autoPcs : {}, brands = [];
    ['rd', 'dd', 'bt'].forEach(function (b) {
      var pc = String((typeof per[b] === 'string' ? per[b] : d.autoRunPc) || '').trim().toUpperCase();
      if (pc && pc === code) brands.push(b);
    });
    return { code: code, list: list, responsible: !list.length || mine, listed: mine, sharing: list.length > 0,
      autoRun: brands.length > 0, autoBrands: brands };
  });
}

// Read the sync files of the responsible PCs (not our own: our own data is local)
var pullCache = null, pullAt = 0, pullBusy = null;
var SYNC_KEEP_MS = 24 * 3600 * 1000;
function cleanMap(m, now) {
  var out = {};
  if (!m || typeof m !== 'object') return out;
  Object.keys(m).forEach(function (k) {
    var t = Number(m[k]);
    if (typeof k === 'string' && k.length < 400 && isFinite(t) && t > now - SYNC_KEEP_MS && t < now + 3600000) out[k] = t;
  });
  return out;
}
function syncPull() {
  if (pullCache && Date.now() - pullAt < 4000) return Promise.resolve(pullCache);
  if (pullBusy) return pullBusy;
  pullBusy = whoAmI().then(function (me) {
    var now = Date.now(), res = { h: {}, ack: {}, pcs: {}, me: me, check: {}, times: {}, reqs: {} };
    var others = me.list.filter(function (x) { return x.code !== me.code; });
    return Promise.all(others.map(function (x) {
      return readOwn('sync/' + x.code + '.json').then(function (txt) {
        var d = JSON.parse(txt);
        if (!d || d.pc !== x.code) throw new Error('not this PC');
        var h = cleanMap(d.h, now), a = cleanMap(d.ack, now);
        Object.keys(h).forEach(function (k) { if (k.indexOf('h|') === 0 && !(res.h[k] >= h[k])) res.h[k] = h[k]; });
        Object.keys(a).forEach(function (k) { if (!(res.ack[k] >= a[k])) res.ack[k] = a[k]; });
        res.pcs[x.code] = { name: x.name, updated: Number(d.updated) || 0, v: String(d.v || 'old'), times: Object.keys(d.times && typeof d.times === 'object' ? d.times : {}).join(',') };
        // Health report of each briefing page of that PC (for the sync page's Health panel), kept small
        var hl = d.health && typeof d.health === 'object' ? d.health : {}, hOut = {};
        Object.keys(hl).forEach(function (pk) {
          var x2 = hl[pk];
          if (!/^(rd|dd|bt|btb)$/.test(pk) || !x2 || typeof x2 !== 'object' || !(Number(x2.at) > now - 2 * 3600000)) return;
          try { var j = JSON.stringify(x2); if (j.length < 80000) hOut[pk] = JSON.parse(j); } catch (e) {}   // 4.42.4: was 24000, night reports made it bigger
        });
        res.pcs[x.code].health = hOut;
        // requests pressed on that PC ("Check timing now", "Return to normal", "Back to briefing times")
        var rq = d.req && typeof d.req === 'object' ? d.req : {};
        Object.keys(rq).slice(0, 30).forEach(function (id) {
          var q = rq[id];
          if (!q || typeof q !== 'object' || String(q.id) !== id || !/^(check|reset|resume|full|zones-ok)$/.test(q.type) || !/^(rd|dd|bt|all)$/.test(q.brand)) return;
          if (!(Number(q.at) > now - 30 * 60000 && Number(q.at) < now + 60000)) return;
          res.reqs[id] = { id: id, type: q.type, brand: q.brand, at: Number(q.at), by: String(q.by || x.code).slice(0, 20) };
          if (q.type === 'zones-ok' && typeof q.k === 'string') res.reqs[id].k = q.k.slice(0, 120);   // "Fixed it" pressed on another PC
        });
        // newest Toters / Weevi check of any PC, one per briefing page (rd, dd, bt, btb)
        var cs = d.check && typeof d.check === 'object' ? (Array.isArray(d.check.list) ? { rd: d.check } : d.check) : {};
        Object.keys(cs).forEach(function (pk) {
          var c = cs[pk];
          if (!/^(rd|dd|bt|btb)$/.test(pk) || !c || typeof c !== 'object' || !Array.isArray(c.list) || c.list.length > 500 || !(Number(c.at) > now - 3600000)) return;
          if (!res.check[pk] || c.at > res.check[pk].at) res.check[pk] = c;
        });
        // delivery times another PC sees on its briefing (for branches linked to another brand's branch)
        var ts = d.times && typeof d.times === 'object' ? d.times : {};
        Object.keys(ts).forEach(function (pk) {
          var t = ts[pk];
          if (!/^(rd|dd|bt|btb)$/.test(pk) || !t || typeof t !== 'object' || !t.branches || typeof t.branches !== 'object' || !(Number(t.at) > now - 600000)) return;
          if (!res.times[pk] || t.at > res.times[pk].at) res.times[pk] = t;
        });
      }).catch(function () { res.pcs[x.code] = { name: x.name, updated: 0, missing: true }; });
    })).then(function () {
      pullCache = res; pullAt = Date.now();
      return res;
    });
  }).catch(function () { return pullCache || { h: {}, ack: {}, pcs: {}, me: null, check: {}, times: {}, reqs: {} }; })
    .then(function (r) { pullBusy = null; return r; });
  return pullBusy;
}

// The sync page: one pinned tab on each responsible PC (it writes this PC's file)
var SYNC_URL = chrome.runtime.getURL('sync.html');
function openSyncPage(focus) {
  // the sync page saves its own tab id (bxv-sync-tab); reuse that tab when it is still open
  chrome.storage.local.get(['bxv-sync-tab'], function (r) {
    var id = r && r['bxv-sync-tab'];
    function create() { chrome.tabs.create({ url: SYNC_URL, pinned: true, active: !!focus }, function () { void chrome.runtime.lastError; }); }
    if (typeof id !== 'number') return create();
    chrome.tabs.get(id, function (t) {
      if (chrome.runtime.lastError || !t || (t.url && t.url.indexOf(SYNC_URL) !== 0)) return create();
      if (focus) {
        chrome.tabs.update(t.id, { active: true }, function () { void chrome.runtime.lastError; });
        chrome.windows.update(t.windowId, { focused: true }, function () { void chrome.runtime.lastError; });
      }
    });
  });
}
// After a Chrome start or an update, a responsible PC that used sync before gets its sync tab back
function reopenSyncIfUsed() {
  chrome.storage.local.get(['bxv-sync-used'], function (r) {
    if (!r || !r['bxv-sync-used']) return;
    whoAmI().then(function (me) { if (me.sharing && me.listed) openSyncPage(false); });
  });
}
chrome.runtime.onStartup.addListener(function () {   // tab ids start again after a restart: forget the old one
  chrome.storage.local.remove('bxv-sync-tab', reopenSyncIfUsed);
});
chrome.runtime.onInstalled.addListener(function (d) { if (d && d.reason === 'update') reopenSyncIfUsed(); });

chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!sender || sender.id !== chrome.runtime.id || !msg) return;
  if (msg.type === 'whoAmI') { whoAmI().then(sendResponse, function () { sendResponse(null); }); return true; }
  if (msg.type === 'syncPull') { syncPull().then(sendResponse); return true; }
  if (msg.type === 'openSync') { openSyncPage(true); sendResponse({ ok: true }); }
  if (msg.type === 'openReport') {   // 4.41.0 operations report (read only)
    var b = /^(rd|dd|bt)$/.test(msg.brand) ? '?brand=' + msg.brand : '';
    chrome.tabs.create({ url: chrome.runtime.getURL('report.html') + b, active: true }, function () { void chrome.runtime.lastError; });
    sendResponse({ ok: true });
  }
});

/* ---- Toters / Weevi checker ----
   The briefing (responsible PC) asks every 10 minutes: the Toters tab and the Weevi tab
   read what is OFF right now (checker.js, read only). No tab open = that side is skipped
   (no tab is ever opened for it). */
function scanIn(findTab, savedKey, req) {
  return new Promise(function (resolve) {
    var store = sess(), done = false;
    var finish = function (r) { if (!done) { done = true; resolve(r); } };
    setTimeout(function () { finish({ ok: false, why: 'no answer in 5 minutes' }); }, 300000);   // 4.42.5: was 3 min
    var go = function (savedId) {
      findTab(savedId, function (tab) {
        if (!tab) return finish({ ok: false, why: 'not open', notOpen: true });
        var ask = function (again) {
          chrome.tabs.sendMessage(tab.id, { type: 'bxvScan', req: req }, function (r) {
            var err = chrome.runtime.lastError;
            if (!err && r) return finish(r);
            // the tab was open before the extension was updated / reloaded: it has no helper. Reload it once
            // (nothing can be running in it), wait for it to load, then read it again.
            if (!again && err && /Receiving end does not exist|Could not establish connection/i.test(String(err.message || err))) {
              LOG('check-reload', { tab: tab.id, why: 'no helper' });
              chrome.tabs.reload(tab.id, {}, function () {
                void chrome.runtime.lastError;
                var waited = 0, t = setInterval(function () {
                  waited += 1000;
                  chrome.tabs.get(tab.id, function (x) {
                    void chrome.runtime.lastError;
                    if ((x && x.status === 'complete' && waited >= 4000) || waited >= 45000) { clearInterval(t); setTimeout(function () { ask(true); }, 3000); }
                  });
                }, 1000);
              });
              return;
            }
            finish({ ok: false, why: 'tab needs a reload (F5)' });
          });
        };
        ask(false);
      });
    };
    if (store) store.get([savedKey], function (r) { go((r && r[savedKey]) || null); }); else go(null);
  });
}
chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
  if (!sender || sender.id !== chrome.runtime.id || !msg || msg.type !== 'checkRun') return;
  var t = msg.toters && Array.isArray(msg.toters.stores) && msg.toters.stores.length
    ? scanIn(findTotersTab, 'totersTabId', { stores: msg.toters.stores.slice(0, 40) }) : Promise.resolve(null);
  var w = msg.weevi ? scanIn(findWeeviTab, 'weeviTabId', { apis: [].concat(msg.weevi.apis || msg.weevi.api || []) }) : Promise.resolve(null);
  Promise.all([t, w]).then(function (r) { sendResponse({ toters: r[0], weevi: r[1] }); });
  return true;
});

/* Briefing View 2.0
   Redesigns the CaterInsight "Message From Briefing Sheet" page so agents can
   read it at a glance.

   SAFETY RULES THIS SCRIPT FOLLOWS
   - Read-only: it never clicks, submits, edits or sends anything. The original
     page and its auto-refresh keep running untouched underneath.
   - It only reads text. Data from the server is turned into text (textContent);
     it is never inserted as HTML, so nothing in the briefing can run as code.
   - Nothing is ever hidden silently: any line it does not recognise is shown
     as a note, and if the page cannot be read at all it switches back to the
     original page with a warning.
   - It warns when the briefing stops refreshing, so nobody trusts old data.
   - The only thing stored is this PC's own settings and "Turned ON" ticks
     (browser localStorage, cleared after 24 hours). Nothing leaves the PC.

   HOW THE BRIEFING IS READ (per branch, entries are listed newest first)
     86 Items       item goes out of stock
     68 Items       item back in stock (removes it from the 86 list)
     Upselling      item added to the upselling list
     Not Upselling  item removed from the upselling list
     Time Given     delivery time for a time window
     Notes          free text from the branch
     anything else  shown as a note, never dropped                        */
(function () {
  'use strict';

  if (window.__briefingViewLoaded) return;

  var SRC_ID = 'lblTime';
  var PANEL_ID = 'UpdatePanel1';
  if (!document.getElementById(SRC_ID) || !document.getElementById(PANEL_ID)) return; // not the briefing page
  window.__briefingViewLoaded = true;

  var NEW_MINUTES = 15;        // an 86 younger than this is marked NEW
  var STALE_SECONDS = 45;      // visible page refreshes every second; warn after this much silence
  var STALE_HIDDEN_SECONDS = 180; // Chrome slows background tabs to ~1 refresh/minute: allow more
  var BACK_GRACE_MS = 15000;   // after switching back to the tab, give the page time to catch up
  var ACK_KEEP_MS = 86400000;  // keep "Turned ON" ticks for 24 hours
  var TIME_CHANGE_MS = 15 * 60000; // how long a delivery-time change stays highlighted
  // Each brand has its own briefing page: 1112 Roadster, 1113 Deek Duke, 1114 Bartartine items,
  // 1115 Bartartine bakery & pastry. The page decides the brand; the name ("DD …", "BT …") is the fallback.
  var PAGE_BRAND = (location.protocol === 'chrome-extension:' && window.__BXV_TEST_BRAND) || { '1112': 'rd', '1113': 'dd', '1114': 'bt', '1115': 'bt' }[location.port] || null;
  var PAGE_KEY = { '1113': 'dd', '1114': 'bt', '1115': 'btb' }[location.port] || 'rd';   // one Toters / Weevi check per page

  /* ================= helpers ================= */
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function btn(cls, text, label) {
    var b = el('button', 'bxv-btn ' + (cls || ''), text);
    b.type = 'button';
    if (label) { b.setAttribute('aria-label', label); b.title = label; }
    return b;
  }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function key(s) { return norm(s).toLowerCase(); }
  /* 4.63.0: names are matched the SAME way the helpers match them when they turn items off/on
     (toters.js key / weevi.js key): emojis and curly quotes ignored on Toters; accents, quotes and signs
     ignored on Weevi. Before, the check compared plain lowercase names, so an item the helper found
     ("Éclair" = "Eclair") showed as "not found" in the check. Same as checker.js; the plain key is still tried for checks from PCs on an older version. */
  function tkey(s) { return norm(String(s == null ? '' : s).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, '')).replace(/[\u2018\u2019\u02BC`´]/g, "'").toLowerCase(); }
  function fold(s) { s = String(s == null ? '' : s); try { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { return s; } }
  function wkey(s) {
    return norm(fold(s)).toLowerCase().replace(/[‘’ʼ`´]/g, "'").replace(/'n'/g, ' n ')
      .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  /* The briefing system replaces the word "red" with a colour code: "Alfredo" arrives as "Alf#00305bo",
     "Quinoa (Red and White)" as "Quinoa (#00305b and White)". Put the word back (view, links and checks).
     At the start of a word it becomes "Red", inside a word "red". */
  function fixRed(s) {
    return String(s == null ? '' : s).replace(/#00305b/gi, function (m, i, all) {
      return /[A-Za-z]/.test(all.charAt(i - 1) || '') ? 'red' : 'Red';
    });
  }
  function src() { return document.getElementById(SRC_ID); }

  function minutesOfDay(t) {
    var m = /(\d{1,2}):(\d{2})\s*([AP]M)/i.exec(t || '');
    if (!m) return null;
    var h = parseInt(m[1], 10) % 12;
    if (m[3].toUpperCase() === 'PM') h += 12;
    return h * 60 + parseInt(m[2], 10);
  }
  // "08:17 PM" -> Date. Times more than 1h in the future belong to yesterday.
  function toDate(t) {
    var mins = minutesOfDay(t);
    if (mins == null) return null;
    var d = new Date();
    d.setHours(Math.floor(mins / 60), mins % 60, 0, 0);
    if (d.getTime() - Date.now() > 3600000) d.setDate(d.getDate() - 1);
    return d;
  }
  function minsAgo(d) { return d ? Math.max(0, Math.round((Date.now() - d.getTime()) / 60000)) : null; }
  function ago(d) {
    var m = minsAgo(d);
    if (m == null) return '';
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.floor(m / 60), r = m % 60;
    return h + 'h' + (r ? ' ' + r + 'm' : '') + ' ago';
  }
  function clock(d) { return d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); }
  function shortTime(t) { return String(t || '').replace(/^0/, ''); }
  // "(N/A BP)" is a branch tag the agents do not need: never shown, never part of an item name
  var NA_BP = /\(\s*n\s*\/?\s*a\s*[-\s]?\s*b\s*\.?\s*p\s*\.?\s*\)|\bn\s*\/\s*a\s*[-\s]\s*b\s*\.?\s*p\b\.?/gi;
  function stripNaBp(s) { return norm(String(s == null ? '' : s).replace(NA_BP, ' ')).replace(/\s+([,;])/g, '$1').replace(/^[,;\s]+|[,;\s]+$/g, ''); }
  function splitItems(v) {
    return stripNaBp(v).split(',').map(norm).filter(function (x) {
      return x && !/^\(?\s*n\s*\/?\s*a\s*\)?$/i.test(x);
    });
  }
  var ABBR = { rd: 1, dd: 1, bt: 1, bdc: 1, mdc: 1, ash: 1, am: 1, pm: 1 };
  function prettyName(n) {
    return norm(n).split(' ').map(function (w) {
      var l = w.toLowerCase();
      return ABBR[l] ? l.toUpperCase() : l.charAt(0).toUpperCase() + l.slice(1);
    }).join(' ');
  }

  /* ================= parsing ================= */
  var TIME_AT_END = /(\d{1,2}:\d{2}\s*[AP]M)\s*$/i;

  function parseLine(text) {
    text = norm(fixRed(text));
    if (!text) return null;
    var time = '', tm = TIME_AT_END.exec(text);
    if (tm) { time = tm[1].toUpperCase().replace(/\s+/, ' '); text = norm(text.slice(0, tm.index)); }
    var c = text.indexOf(':');
    // A colon inside a time ("8:30") is not a label separator
    var label = '', value = text;
    if (c > 0 && c < 40 && !/\d$/.test(text.slice(0, c))) {
      label = norm(text.slice(0, c));
      value = norm(text.slice(c + 1));
    }
    value = stripNaBp(value.replace(/\s+at$/i, ''));
    return { label: label, value: value, time: time, date: toDate(time) };
  }

  function parse(html) {
    // DOMParser builds an inert document: scripts in it never run.
    var doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
    var root = doc.body.firstChild;
    var chunks = [[]];
    Array.prototype.forEach.call(root.childNodes, function (n) {
      if (n.nodeName === 'HR') chunks.push([]);
      else chunks[chunks.length - 1].push(n);
    });
    var branches = [];
    chunks.forEach(function (nodes, order) {
      var lines = [[]];
      nodes.forEach(function (n) {
        if (n.nodeName === 'BR') lines.push([]);
        else lines[lines.length - 1].push(n);
      });
      var texts = lines.map(function (ln) {
        return norm(fixRed(ln.map(function (n) { return n.textContent; }).join(' ')));
      }).filter(Boolean);
      if (!texts.length) return;
      var entries = texts.slice(1).map(parseLine).filter(Boolean);
      branches.push(buildBranch(texts[0], entries, order));
    });
    return branches;
  }

  function buildBranch(rawName, entries, order) {
    var out = {}, back = {}, up = {}, notes = [], ranges = {};
    var latest = null, known = 0;
    // Entries come newest first: replay them oldest -> newest
    for (var i = entries.length - 1; i >= 0; i--) {
      var e = entries[i], L = e.label.toLowerCase();
      if (KNOWN[L]) known++;
      if (e.date && (!latest || e.date > latest)) latest = e.date;

      if (L === '86 items') {
        splitItems(e.value).forEach(function (it) {
          out[key(it)] = { name: it, time: e.time, date: e.date };
          delete back[key(it)];
        });
      } else if (L === '68 items') {
        splitItems(e.value).forEach(function (it) {
          delete out[key(it)];
          back[key(it)] = { name: it, time: e.time, date: e.date };
        });
      } else if (L === 'upselling') {
        splitItems(e.value).forEach(function (it) { up[key(it)] = it; });
      } else if (L === 'not upselling') {
        splitItems(e.value).forEach(function (it) { delete up[key(it)]; });
      } else if (L === 'time given') {
        // 4.40.4: a time posted before the last 00:10 is yesterday's: never applied again (the nightly put every
        // branch back to its default, and a window over midnight or yesterday's 1-3 PM must not raise it again)
        if (e.date && e.date.getTime() < cutAt()) continue;
        var m = /from\s+(\d{1,2}:\d{2}\s*[AP]M)\s+till\s+(\d{1,2}:\d{2}\s*[AP]M)\D*?(\d+)\s*min/i.exec(e.value);
        if (m) {
          // seq = order of posting (higher = posted later)
          ranges[m[1].toUpperCase() + '|' + m[2].toUpperCase()] =
            { from: m[1].toUpperCase(), till: m[2].toUpperCase(), mins: m[3], time: e.time, seq: entries.length - i };
        } else if (e.value) {
          notes.unshift({ text: 'Time given: ' + e.value, time: e.time, date: e.date });
        }
      } else if (L === 'notes') {
        if (e.value) notes.unshift({ text: e.value, time: e.time, date: e.date });
      } else {
        // Unknown line: show it rather than lose it
        var t = e.label ? e.label + ': ' + e.value : e.value;
        if (norm(t)) notes.unshift({ text: t, time: e.time, date: e.date, unknown: true });
      }
    }
    var times = Object.keys(ranges).map(function (k) { var r = ranges[k]; r.active = isActive(r); return r; })
      .sort(function (a, b) { return minutesOfDay(a.from) - minutesOfDay(b.from); });
    // 4.40.4: the window the branch posted LAST that has already started is the real one. Every window posted
    // before it is cancelled for the rest of the day, even after the newer one ends (45 7-10 PM, then 30 8-9 PM:
    // at 9 PM the branch goes back to normal, not up to 45 again). A newer window that has not started yet
    // cancels nothing until it starts.
    var lead = null;
    times.forEach(function (r) { if (hasBegun(r) && (!lead || r.seq > lead.seq)) lead = r; });
    times.forEach(function (r) {
      if (lead && r !== lead && r.seq < lead.seq) { if (r.active) r.replaced = true; r.active = false; }
    });
    var current = null;
    times.forEach(function (r) { if (r.active && (!current || r.seq > current.seq)) current = r; });
    times.forEach(function (r) { if (r.active && r !== current) { r.active = false; r.replaced = true; } });

    return {
      name: prettyName(rawName), order: order, latest: latest, known: known,
      out: values(out).sort(byDateDesc),
      back: values(back).sort(byDateDesc),
      up: values(up),
      notes: notes,
      times: times
    };
  }
  var KNOWN = { '86 items': 1, '68 items': 1, 'upselling': 1, 'not upselling': 1, 'time given': 1, 'notes': 1 };
  function values(o) { return Object.keys(o).map(function (k) { return o[k]; }); }
  function byDateDesc(a, b) { return (b.date || 0) - (a.date || 0); }

  function hasBegun(r) {                        // started today (running now or already ended)
    var f = minutesOfDay(r.from), u = minutesOfDay(r.till);
    if (f == null || u == null) return false;
    var n = new Date(), now = n.getHours() * 60 + n.getMinutes();
    return f <= u ? now >= f : (now >= f || now < u);
  }
  function isActive(r) {
    var f = minutesOfDay(r.from), u = minutesOfDay(r.till);
    if (f == null || u == null) return false;
    var n = new Date(), now = n.getHours() * 60 + n.getMinutes();
    return f <= u ? (now >= f && now < u) : (now >= f || now < u);
  }

  /* ================= stored settings (this PC only) ================= */
  function load(name, fallback) {
    try { var v = JSON.parse(localStorage.getItem(name)); return v == null ? fallback : v; }
    catch (e) { return fallback; }
  }
  function store(name, v) { try { localStorage.setItem(name, JSON.stringify(v)); } catch (e) { /* storage blocked */ } }

  var ui = { filter: '', branch: '', only86: false, original: false, size: 1, dark: false, compact: false,
    popups: true, alertBack: true, alertTime: true };
  (function () {
    var s = load('bxv-ui', {});
    ui.only86 = s && s.only86 === true;
    if (s && typeof s.size === 'number' && s.size >= 0.85 && s.size <= 1.4) ui.size = s.size;
    ui.compact = !!(s && s.compact === true);
    if (s && typeof s.dark === 'boolean') ui.dark = s.dark;
    else ui.dark = !!(window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    ['popups', 'alertBack', 'alertTime'].forEach(function (k) {
      if (s && typeof s[k] === 'boolean') ui[k] = s[k];
    });
  })();
  function saveUi() {
    store('bxv-ui', { only86: ui.only86, size: ui.size, dark: ui.dark, compact: ui.compact,
      popups: ui.popups, alertBack: ui.alertBack, alertTime: ui.alertTime });
  }

  var acks = load('bxv-ack', {});
  if (!acks || typeof acks !== 'object') acks = {};
  (function prune() {
    var cut = Date.now() - ACK_KEEP_MS;
    Object.keys(acks).forEach(function (k) { if (typeof acks[k] !== 'number' || acks[k] < cut) delete acks[k]; });
    store('bxv-ack', acks);
  })();
  // Keys of done items. Roadster keeps the old keys; the other brand pages add their page,
  // so "Broumana" on the Bartartine page never mixes with a Roadster "Broumana".
  function brKey(b) { return (PAGE_KEY === 'rd' ? '' : PAGE_KEY + '#') + key(b.name); }
  function ackKey(b, o) { return brKey(b) + '|' + key(o.name) + '|' + (o.time || ''); }
  // "Turned ON" ticks are kept in this page (localStorage) and copied to chrome.storage
  // so the sync page can share them; ticks from the other PCs come in REMOTE.ack.
  function saveAcks() {
    store('bxv-ack', acks);
    try { chrome.storage.local.set({ 'bxv-ack-sync': acks }); } catch (e) { /* extension reloading */ }
  }
  saveAcks();
  function isAck(k) { return !!(acks[k] || REMOTE.ack[k]); }
  function isH(k) { return !!(HANDLED[k] || REMOTE.h[k]); }
  function pendingBack(b) { return b.back.filter(function (o) { return !isAck(ackKey(b, o)) && !onState(b, o).done; }); }

  /* ---- this PC: code, role, shared state from the other PCs ----
     ME comes from the background (whoAmI). No responsible PCs in the links file =
     every PC is responsible (as before). REMOTE = what the responsible PCs saved
     in their sync files (read every 8 s). */
  var ME = load('bxv-me', null);                    // last known role: no flash of buttons on a viewer PC
  if (!ME || typeof ME !== 'object' || typeof ME.responsible !== 'boolean') ME = { code: '', responsible: true, listed: false, sharing: false, list: [] };
  var REMOTE = { h: {}, ack: {}, pcs: {} };
  var SYNC = { state: '', at: 0, text: '' };
  var TEST_PAGE = location.protocol === 'chrome-extension:';   // the test page inside the extension
  function canAct() { return TEST_PAGE || ME.responsible !== false; }
  /* The test page (extension options) shows a made-up briefing. It must never act on the real Toters / Weevi
     by itself: no automatic turn off / on, no 00:10 job, no delivery times, no shared times, no check.
     Only the automated test runs switch that on ("bxv-test-auto"); the test page's own buttons still work. */
  var TEST_AUTO = false;
  if (TEST_PAGE) try {
    chrome.storage.local.get(['bxv-test-auto'], function (r) { TEST_AUTO = !!(r && r['bxv-test-auto'] === true); });
    chrome.storage.onChanged.addListener(function (c, a) { if (a === 'local' && c['bxv-test-auto']) TEST_AUTO = c['bxv-test-auto'].newValue === true; });
  } catch (e) {}
  function realAuto() { return !TEST_PAGE || TEST_AUTO; }
  // Back in stock: turned ON = every Toters/Weevi side the item has was finished from this PC
  function onState(b, o) {
    var hk = ackKey(b, o), need = [], missing = [];
    try {
      if (totersButton(b, o.name, 'on', hk)) need.push('Toters');
      if (weeviButton(b, o.name, 'on', hk)) need.push('Weevi');
    } catch (e) { /* links not loaded yet */ }
    need.forEach(function (sys) { if (!isH('h|on|' + sys.toLowerCase() + '|' + hk)) missing.push(sys); });
    return { need: need, missing: missing, done: need.length > 0 && !missing.length, partial: missing.length > 0 && missing.length < need.length };
  }
  var showTurnedOn = false;                          // "show turned on" link: bring the hidden rows back

  /* ================= page shell ================= */
  var app = el('div', 'bxv-app');
  app.setAttribute('role', 'region');
  app.setAttribute('aria-label', 'Briefing');

  var bar = el('header', 'bxv-bar');
  var brand = el('div', 'bxv-brand');
  var titles = el('div', 'bxv-titles');
  titles.appendChild(el('span', 'bxv-eyebrow', 'CaterInsight · Operations'));
  titles.appendChild(el('span', 'bxv-title', 'Briefing Command Center'));
  brand.appendChild(titles);
  var live = el('span', 'bxv-live', 'Live');
  brand.appendChild(live);
  var verTag = el('span', 'bxv-ver', '');
  try { verTag.textContent = 'v' + chrome.runtime.getManifest().version; } catch (e) { /* not available */ }
  verTag.title = 'Briefing View version running on this PC';
  brand.appendChild(verTag);
  // Sync status (responsible PCs only, when sharing is set up): green = on, orange = open the sync page
  var syncPill = btn('bxv-sync', '', '');
  syncPill.hidden = true;
  syncPill.addEventListener('click', function () { toBackground({ type: 'openSync' }); });
  brand.appendChild(syncPill);
  var search = el('input', 'bxv-search');
  search.type = 'search';
  search.placeholder = 'Search branch or item…  ( / )';
  search.setAttribute('aria-label', 'Search branch or item');
  search.autocomplete = 'off';
  var tools = el('div', 'bxv-tools');
  var only = btn('bxv-only', '86 only', 'Show only branches with something to act on');
  var smaller = btn('bxv-sq', 'A−', 'Smaller text');
  var bigger = btn('bxv-sq', 'A+', 'Bigger text');
  var theme = btn('bxv-theme', '', '');
  var compact = btn('bxv-ghost bxv-compact-btn', '', '');
  var gear = btn('bxv-gear', '⚙', 'Alert settings');
  gear.setAttribute('aria-haspopup', 'true');
  gear.setAttribute('aria-expanded', 'false');
  var orig = btn('bxv-ghost', 'Original', 'Show the original briefing page');
  var sizeGroup = el('div', 'bxv-seg');
  sizeGroup.setAttribute('role', 'group');
  sizeGroup.setAttribute('aria-label', 'Text size');
  sizeGroup.appendChild(smaller); sizeGroup.appendChild(bigger);
  [only, sizeGroup, compact, theme, gear, orig].forEach(function (b) { tools.appendChild(b); });
  // Branch picker: on a call, choose the branch and see only its card
  var pick = el('select', 'bxv-pick');
  pick.setAttribute('aria-label', 'Show one branch');
  pick.title = 'Show one branch (for a call)';
  bar.appendChild(brand); bar.appendChild(pick); bar.appendChild(search); bar.appendChild(tools);

  var alertBox = el('div', 'bxv-alert');
  alertBox.setAttribute('role', 'alert');
  alertBox.hidden = true;
  var pcCode = null, pcRole = null, pcSyncBtn = null;
  var panelBox = el('div', 'bxv-settings');
  panelBox.setAttribute('role', 'dialog');
  panelBox.setAttribute('aria-label', 'Settings');
  panelBox.hidden = true;
  (function buildSettings() {
    /* 4.42.0 grouped panel: most used first (delivery times, Toters / Weevi, reports); alerts and the test /
       log tools folded away. Risky buttons ask first, inside the panel. Same elements and handlers as before. */
    function sec(title, cls) { var s0 = el('div', 'bxv-s2-sec' + (cls ? ' ' + cls : '')); if (title) s0.appendChild(el('div', 'bxv-s2-h', title)); panelBox.appendChild(s0); return s0; }
    function row2(a, b) { var r = el('div', 'bxv-s2-row'); r.appendChild(a); if (b) r.appendChild(b); return r; }
    function fold(title, sub) {
      var d = el('details', 'bxv-s2-sec bxv-s2-fold'), sm = el('summary');
      sm.appendChild(el('span', 'bxv-s2-h', title)); var subEl = el('span', 'bxv-s2-sub', sub || ''); sm.appendChild(subEl);
      d.appendChild(sm); var inner = el('div', 'bxv-s2-in'); d.appendChild(inner); panelBox.appendChild(d); return { box: inner, sub: subEl };
    }
    // Ask inside the panel (no browser dialog): the row is swapped for a short question with Yes / Cancel
    function askFirst(rowEl, question, yesText, onYes) {
      var q = el('div', 'bxv-s2-ask'); q.setAttribute('role', 'alertdialog');
      q.appendChild(el('div', 'bxv-s2-askt', question));
      var yes = btn('bxv-s2-yes', yesText), no = btn('', 'Cancel');
      yes.addEventListener('click', function (e) { e.stopPropagation(); q.remove(); rowEl.hidden = false; onYes(); });
      no.addEventListener('click', function (e) { e.stopPropagation(); q.remove(); rowEl.hidden = false; });
      q.appendChild(row2(yes, no));
      rowEl.hidden = true; rowEl.parentNode.insertBefore(q, rowEl.nextSibling); yes.focus();
    }
    // head: title + this PC's code
    var head = el('div', 'bxv-s2-head');
    head.appendChild(el('div', 'bxv-s2-title', 'Settings'));
    var pcLine = el('div', 'bxv-set-pcline');
    pcCode = el('span', 'bxv-pc-code', '…');
    pcCode.title = 'Put this code in the links editor (Responsible PCs) to give this PC the Toters / Weevi buttons';
    var copy = btn('bxv-set-copy', 'Copy', 'Copy this PC code');
    copy.addEventListener('click', function () {
      var t = pcCode.textContent;
      function done() { copy.textContent = 'Copied'; setTimeout(function () { copy.textContent = 'Copy'; }, 1500); }
      try { navigator.clipboard.writeText(t).then(done, function () { selectCode(); }); } catch (e) { selectCode(); }
    });
    function selectCode() { var r = document.createRange(); r.selectNodeContents(pcCode); var sel = getSelection(); sel.removeAllRanges(); sel.addRange(r); }
    pcLine.appendChild(pcCode); pcLine.appendChild(copy);
    head.appendChild(pcLine);
    panelBox.appendChild(head);
    pcRole = el('div', 'bxv-set-help', '');               // kept as the PC code's tooltip only
    pcRole.hidden = true;

    // 1 · Delivery times of this page's brand (the request goes to the brand's auto PC)
    var spBrand = function () { return (PAGE_BRAND || 'rd'); };
    var spBox = sec('');
    spTitle = el('div', 'bxv-s2-h', 'Delivery times · ' + spBrand().toUpperCase());
    spBox.appendChild(spTitle);
    spLine = el('div', 'bxv-s2-st', 'Checked by the auto PC every 10 min.');
    spBox.appendChild(spLine);
    var spCheck = btn('bxv-s2-pri', 'Check timing now', 'The auto PC reads every branch in Weevi now and corrects any that is wrong');
    spCheck.addEventListener('click', function () { spSend('check'); });
    spBox.appendChild(spCheck);
    var spReset = btn('bxv-s2-warn', 'Return to normal…', 'Every ' + spBrand().toUpperCase() + ' branch back to its normal delivery time in Weevi, until something new is posted for it');
    var spBack = btn('', 'Back to briefing times', 'Cancel "Return to normal": use the briefing times again');
    var spRow = row2(spReset, spBack);
    spReset.addEventListener('click', function (e) {
      e.stopPropagation();
      askFirst(spRow, 'Return every ' + spBrand().toUpperCase() + ' branch to normal? Each one goes back to its normal Weevi time until the briefing posts a new one (or until tonight). Linked branches follow.', 'Yes, return to normal', function () { spSend('reset'); });
    });
    spBack.addEventListener('click', function () { spSend('resume'); });
    spBox.appendChild(spRow);

    // 2 · Toters / Weevi
    var twBox = sec('Toters / Weevi');
    var chkBox = el('div', 'bxv-s2-chk');
    chkLine = el('div', 'bxv-s2-st', '');
    chkBox.appendChild(chkLine);
    chkNowBtn = btn('', 'Check items now', 'Read Toters and Weevi now (read only, in their open tabs)');
    chkNowBtn.addEventListener('click', function () { runCheck('button'); });
    chkBox.appendChild(chkNowBtn);
    chkBox.hidden = true;
    twBox.appendChild(chkBox);
    var nb = btn('', 'Turn everything ON in Weevi…');
    nb.title = 'Same as the 00:10 nightly job: every sold-out item → In Stock and every unavailable option → Available, in every Weevi branch of the brand this Weevi is logged into.';
    var nbRow = row2(nb);
    nb.addEventListener('click', function (e) {
      e.stopPropagation();
      var brands = nightlyBrands();
      if (!brands.length) brands = ['rd', 'dd', 'bt'];
      askFirst(nbRow, 'Turn EVERY sold-out item and unavailable option back ON in Weevi, in all branches of ' + brands.join(', ').toUpperCase() + '?', 'Yes, turn all ON', function () {
        if (!sendNightly(brands, false)) window.alert('No Weevi branches found in the links file.');
      });
    });
    twBox.appendChild(nbRow);

    // 3 · Reports
    var rpBox = sec('Reports');
    var spHealth = btn('', 'Health panel', 'Open the Health panel (sync page)');
    spHealth.addEventListener('click', function () { toBackground({ type: 'openSync' }); });
    var spReport = btn('', 'Operations report', 'Night by night: items 86, hours off, how fast they were handled, delivery-time raises per branch');
    spReport.addEventListener('click', function () { toBackground({ type: 'openReport', brand: spBrand() }); });
    rpBox.appendChild(row2(spHealth, spReport));
    snapBox = el('div', 'bxv-s2-snap');                   // responsible PCs only
    snapBtn = btn('', 'Download briefing picture', 'Save a PNG picture of all branches and their 86 items (no top bar, no buttons)');
    snapBtn.addEventListener('click', function () { snapBriefing(); });
    snapBox.appendChild(snapBtn);
    mailNowBtn = btn('', 'Email the picture now', 'Send this briefing picture by email now (the email PC only, Outlook sends it within a minute)');
    mailNowBtn.hidden = true;
    mailNowBtn.addEventListener('click', function () { mailNow(mailNowBtn); });
    snapBox.appendChild(mailNowBtn);
    snapBox.hidden = true;
    rpBox.appendChild(snapBox);

    // 4 · Alerts (folded)
    var al = fold('Alerts on this PC', '');
    var ALERTS = [['popups', 'Chrome notifications', 'Small pop-up for a few seconds, even when the briefing is behind other windows'],
     ['alertBack', 'Alert when an item is back in stock', 'So it can be turned ON again'],
     ['alertTime', 'Alert when a delivery time changes', 'e.g. 30 min raised to 70 min']];
    function alSub() { var n = ALERTS.filter(function (r) { return !!ui[r[0]]; }).length; al.sub.textContent = n + ' of ' + ALERTS.length + ' on'; }
    ALERTS.forEach(function (row) {
      var lab = el('label', 'bxv-set-row');
      var cb = el('input');
      cb.type = 'checkbox';
      cb.checked = !!ui[row[0]];
      cb.addEventListener('change', function () { ui[row[0]] = cb.checked; saveUi(); alSub(); });
      var txt = el('span', 'bxv-set-txt');
      txt.appendChild(el('span', 'bxv-set-name', row[1]));
      txt.appendChild(el('span', 'bxv-set-help', row[2]));
      lab.appendChild(cb); lab.appendChild(txt);
      al.box.appendChild(lab);
    });
    al.box.appendChild(el('div', 'bxv-set-note', 'New 86 items always flash and show on the toolbar icon.'));
    alSub();

    // 5 · Advanced (folded): test, sync page, snapshot, log
    var adv = fold('Advanced', 'test, log, sync page');
    var test = btn('', 'Send a test notification');
    test.addEventListener('click', function () { alertUser([{ kind: '86', branch: 'Test', text: 'This is a test alert' }], true); });
    pcSyncBtn = btn('', 'Open the sync page');
    pcSyncBtn.hidden = true;
    pcSyncBtn.addEventListener('click', function () { toBackground({ type: 'openSync' }); });
    var snap = btn('', 'Save test snapshot');
    snap.title = 'Saves this briefing exactly as it is now into a file, to test it on another PC with the test page.';
    snap.addEventListener('click', function () {
      var s = document.getElementById(SRC_ID);
      downloadJson('BriefingView_snapshot_' + (PAGE_BRAND || 'x') + '_' + stamp() + '.json',
        { format: 'bxv-snapshot', brand: PAGE_BRAND || 'rd', port: location.port, saved: new Date().toString(), version: chrome.runtime.getManifest().version, html: s ? s.innerHTML : '' });
    });
    var lg = btn('', 'Export step log');
    lg.title = 'Everything the extension did on this PC (briefing, Toters, Weevi), with times. Send this file to report a bug.';
    lg.addEventListener('click', exportLog);
    adv.box.appendChild(row2(test, lg));
    adv.box.appendChild(row2(snap, pcSyncBtn));

    // footer: version + update check
    var upd = el('div', 'bxv-s2-foot');
    var updBtn = btn('bxv-s2-link', 'Check for update');
    var updMsg = el('div', 'bxv-set-updmsg', '');
    updMsg.setAttribute('role', 'status');
    updBtn.addEventListener('click', function () {
      updMsg.textContent = 'Checking the shared folder…';
      var answered = false;
      try {
        chrome.runtime.sendMessage({ type: 'checkUpdateNow' }, function (r) {
          answered = true;
          if (chrome.runtime.lastError || !r) { updMsg.textContent = 'Could not check. Press F5 and try again.'; return; }
          var mine = verTag.textContent;
          updMsg.textContent =
            r.status === 'current' ? 'Up to date (' + mine + '). The folder has the same version.' :
            r.status === 'updating' ? 'New version ' + r.version + ' found. Updating in about 15 seconds…' :
            r.status === 'busy' ? 'An update is already in progress…' :
            'Could not read the extension folder. Is the shared drive reachable?';
        });
      } catch (e) { updMsg.textContent = 'Could not check. Press F5 and try again.'; }
      setTimeout(function () { if (!answered) updMsg.textContent = 'No answer. Press F5 and try again.'; }, 8000);
    });
    var vline = el('div', 'bxv-s2-vline');
    vline.appendChild(el('span', null, 'Version ' + chrome.runtime.getManifest().version));
    vline.appendChild(updBtn);
    upd.appendChild(vline); upd.appendChild(updMsg);
    panelBox.appendChild(upd);
  })();
  var filterBar = el('div', 'bxv-filterbar');
  filterBar.hidden = true;
  var todoBar = el('div', 'bxv-todo');
  todoBar.hidden = true;
  todoBar.setAttribute('aria-label', 'Waiting to be done');

  var body = el('main', 'bxv-body');
  var grid = el('div', 'bxv-grid');
  body.appendChild(grid);

  var critBox = el('section', 'bxv-crit');            // "Needs attention" corner card (responsible PCs only)
  critBox.setAttribute('role', 'region'); critBox.setAttribute('aria-label', 'Needs attention');
  critBox.hidden = true;
  if (location.protocol === 'chrome-extension:') critBox.classList.add('bxv-crit-test');   // test page: above its 🧪 TEST button

  app.appendChild(bar); app.appendChild(panelBox); app.appendChild(alertBox); app.appendChild(critBox); app.appendChild(todoBar); app.appendChild(filterBar); app.appendChild(body);
  document.body.insertBefore(app, document.body.firstChild);
  document.documentElement.classList.add('bxv-on');

  function applySize() { body.style.zoom = String(ui.size); }
  applySize();

  function applyTheme() {
    document.documentElement.classList.toggle('bxv-dark', ui.dark);
    theme.textContent = ui.dark ? '☀ Light' : '☾ Dark';
    theme.setAttribute('aria-label', ui.dark ? 'Switch to light mode' : 'Switch to dark mode');
    theme.title = theme.getAttribute('aria-label');
  }
  applyTheme();
  theme.addEventListener('click', function () { ui.dark = !ui.dark; saveUi(); applyTheme(); });
  // 4.62.0 compact cards: more branches on one screen
  function applyCompact() {
    document.documentElement.classList.toggle('bxv-compact', ui.compact);
    compact.textContent = ui.compact ? '▤ Normal' : '▦ Compact';
    compact.setAttribute('aria-pressed', ui.compact ? 'true' : 'false');
    compact.title = ui.compact ? 'Normal-size cards' : 'Smaller cards: more branches on one screen';
  }
  applyCompact();
  compact.addEventListener('click', function () { ui.compact = !ui.compact; saveUi(); applyCompact(); try { draw(); } catch (e) {} });

  pick.addEventListener('change', function () { ui.branch = pick.value; draw(); window.scrollTo(0, 0); });
  pick.addEventListener('keydown', function (e) { if (e.key === 'Escape' && ui.branch) { ui.branch = ''; draw(); } });
  // Options: all branches A-Z, with what is going on there
  var pickSig = null;
  function fillPick() {
    var opts = branches.slice().sort(function (a, b) { return a.name.localeCompare(b.name); }).map(function (b) {
      var n86 = b.out.length, nOn = pendingBack(b).length;
      var info = n86 ? ' — ' + n86 + ' out of stock' : nOn ? ' — ' + nOn + ' to turn on' : '';
      return [key(b.name), displayName(b.name) + info];
    });
    if (ui.branch && !opts.some(function (o) { return o[0] === ui.branch; })) ui.branch = '';   // branch left the briefing
    var sig = JSON.stringify([opts, ui.branch]);
    if (sig === pickSig) return;
    pickSig = sig;
    pick.textContent = '';
    var all = el('option', '', 'All branches (' + branches.length + ')');
    all.value = '';
    pick.appendChild(all);
    opts.forEach(function (o) { var x = el('option', '', o[1]); x.value = o[0]; pick.appendChild(x); });
    pick.value = ui.branch;
    pick.classList.toggle('bxv-pick-on', !!ui.branch);
  }
  search.addEventListener('input', function () { ui.filter = key(search.value); draw(); });
  search.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') { search.value = ''; ui.filter = ''; draw(); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== '/' || e.ctrlKey || e.altKey || e.metaKey || ui.original) return;
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    e.preventDefault(); search.focus(); search.select();
  });
  only.addEventListener('click', function () { ui.only86 = !ui.only86; saveUi(); draw(); });
  smaller.addEventListener('click', function () { ui.size = Math.max(0.85, +(ui.size - 0.1).toFixed(2)); saveUi(); applySize(); });
  bigger.addEventListener('click', function () { ui.size = Math.min(1.4, +(ui.size + 0.1).toFixed(2)); saveUi(); applySize(); });
  orig.addEventListener('click', function () { setOriginal(true); backBtn.focus(); });
  // 4.42.0: the panel is fixed under the top bar and scrolls by itself, so every button is reachable
  // without zooming the page, whatever the screen size
  function placePanel() {
    var r = bar.getBoundingClientRect(), top = Math.max(8, Math.round(r.bottom) + 6);
    panelBox.style.top = top + 'px';
    panelBox.style.maxHeight = Math.max(200, window.innerHeight - top - 12) + 'px';
  }
  window.addEventListener('resize', function () { if (!panelBox.hidden) placePanel(); });
  function setPanel(open) {
    if (open) placePanel();
    panelBox.hidden = !open;
    if (open) { try { paintCheck(); } catch (e) {} }
    gear.setAttribute('aria-expanded', open ? 'true' : 'false');
    gear.classList.toggle('bxv-on-btn2', open);
  }
  gear.addEventListener('click', function (e) { e.stopPropagation(); setPanel(panelBox.hidden); });
  document.addEventListener('click', function (e) {
    if (!panelBox.hidden && !panelBox.contains(e.target) && e.target !== gear) setPanel(false);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !panelBox.hidden) { setPanel(false); gear.focus(); }
  });

  /* ================= alerts: Chrome notifications + toolbar badge ================= */
  var extOk = true;
  function extensionGone() {
    // The extension was updated/reloaded: this copy of the script is now old.
    // Refresh the page once (plain GET, no form resubmission) so the new
    // version takes over. If the extension was removed, the page simply
    // comes back as the original briefing.
    if (!extOk) return;
    extOk = false;
    setTimeout(function () { location.replace(location.href); }, 1500);
  }
  function LOG(e, d) { try { if (window.BXLOG) window.BXLOG(e, d); } catch (x) {} }
  function downloadJson(name, obj) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 1)], { type: 'application/json' }));
    a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  }
  function stamp() { var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; }; return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()); }
  function exportLog() {
    try {
      chrome.storage.local.get(null, function (all) {
        var lines = [];
        Object.keys(all || {}).forEach(function (k) { if (/^bxv-log-/.test(k) && Array.isArray(all[k])) lines = lines.concat(all[k]); });
        lines.sort(function (a, b) { return a.t - b.t; });
        lines.forEach(function (x) { x.time = new Date(x.t).toLocaleTimeString(); });
        downloadJson('BriefingView_log_' + stamp() + '.json', { version: chrome.runtime.getManifest().version, pc: ME.code || '', exported: new Date().toString(), lines: lines });
      });
    } catch (e) {}
  }
  function nTitle(what, branch) {   // "RD · Not turned off · Tripoli"
    try { branch = displayName(branch) || branch; } catch (x) {}
    var m = /^(rd|dd|bt)\s+(.+)$/i.exec(String(branch || '')), b = m ? m[1].toUpperCase() : (PAGE_BRAND || '').toUpperCase();
    return (b ? b + ' · ' : '') + what + (m ? ' · ' + m[2] : branch ? ' · ' + branch : '');
  }
  function toBackground(msg) {
    if (msg && /^(openToters|openWeevi|weeviNightly|check)$/.test(msg.type))   // 4.45.1: no line for the every-10-min weeviSpanEnsure / notify (they filled the log)
      LOG('send', { type: msg.type, branch: msg.task && (msg.task.branch || msg.task.storeName), mode: msg.task && msg.task.mode, n: msg.task && msg.task.items ? msg.task.items.length : undefined, groups: msg.task && msg.task.groups ? msg.task.groups.length : undefined });
    if (!extOk) return;
    try {
      if (!(window.chrome && chrome.runtime && chrome.runtime.id)) { extensionGone(); return; }
      chrome.runtime.sendMessage(msg, function () { void chrome.runtime.lastError; });
    } catch (e) { extensionGone(); }
  }

  function alertUser(events, isTest) {
    if (!events.length) return;
    var kinds = {};
    events.forEach(function (e) { kinds[e.kind] = 1; });
    var top = kinds['86'] ? '86' : kinds.time ? 'time' : 'back';
    if (!ui.popups) return;
    // Kept SHORT on purpose: Windows shows the notification smaller when the text is 1-2 lines
    function word(k) { return k === '86' ? '86' : k === 'back' ? 'Back ON' : 'Time'; }
    // 4.42.0 titles: Brand · What · Branch ("RD · 86 · BDC1")
    function nice(b) { try { return displayName(b) || b; } catch (x) { return b; } }
    function brTitle(what, branch) { var m = /^(rd|dd|bt)\s+(.+)$/i.exec(String(branch || '')); return m ? m[1].toUpperCase() + ' · ' + what + ' · ' + m[2] : (PAGE_BRAND ? PAGE_BRAND.toUpperCase() + ' · ' : '') + what + (branch ? ' · ' + branch : ''); }
    var title, message;
    if (isTest) { title = 'Briefing View'; message = 'Test notification'; }
    else if (events.length === 1) {
      var e0 = events[0];
      title = brTitle(word(e0.kind), nice(e0.branch));
      message = e0.kind === 'time' ? (e0.detail || 'Delivery time changed') : e0.text;
    } else {
      title = (PAGE_BRAND ? PAGE_BRAND.toUpperCase() + ' · ' : '') + events.length + ' updates';
      var lines = events.slice(0, 2).map(function (e) { return word(e.kind) + ' · ' + nice(e.branch) + ': ' + e.text; });
      if (events.length > 2) lines.push('+ ' + (events.length - 2) + ' more');
      message = lines.join('\n');
    }
    // Responsible PCs: an 86 / back-in-stock pop-up stays until clicked and the taskbar flashes
    // (only for items that have Toters/Weevi work, i.e. are in the "To do" bar)
    var open = {}, hks = [];
    if (!isTest && canAct()) {
      var td = todoList();
      td.off.concat(td.on).forEach(function (t) { open[t.hk] = 1; });
      events.forEach(function (e) { if (e.hk && open[e.hk]) hks.push(e.hk); });
    }
    toBackground({ type: 'notify', kind: top, title: title, test: !!isTest, message: message,
      sticky: false, hks: hks });   // 4.43.0: a new 86 is a normal 5 s pop-up (it is in the To do bar); critical = overdue / check problems
  }

  /* ---- Chrome tab: title and icon ----
     Title shows how many items are 86, e.g. "(3) Briefing".
     When something new arrives the title blinks until someone looks at the page.
     The tab icon becomes a small red counter. */
  var BASE_TITLE = 'Briefing';
  var blinkText = '', blinkUntil = 0, blinkOn = false;
  function count86() { var n = 0; branches.forEach(function (b) { n += b.out.length; }); return n; }
  function problem() { return isStale || readError; }
  function baseTitle() {
    if (readError) return '⚠ CHECK BRIEFING · ' + BASE_TITLE;
    if (isStale) return '⚠ NOT UPDATING · ' + BASE_TITLE;
    var n = count86();
    return n ? '(' + n + ') ' + BASE_TITLE + ' · 86' : BASE_TITLE;
  }
  function paintTitle() {
    var blinking = blinkText && Date.now() < blinkUntil;
    if (!blinking) blinkText = '';
    var t = blinking && blinkOn ? blinkText : baseTitle();
    if (document.title !== t) document.title = t;
  }
  function startBlink(events) {
    var e = events[0];
    blinkText = e.kind === '86' ? '🔴 NEW 86: ' + e.text + ' · ' + e.branch :
      e.kind === 'back' ? '🟢 BACK: ' + e.text + ' · ' + e.branch :
      '🟠 TIME: ' + e.branch + ' ' + e.text;
    if (events.length > 1) blinkText = '(' + events.length + ' new) ' + blinkText;
    // If someone is already looking at the page, blink 10 s; otherwise until they come back
    blinkUntil = document.visibilityState === 'visible' && document.hasFocus() ? Date.now() + 10000 : Infinity;
    blinkOn = true; paintTitle();
  }
  function seen() { if (blinkText) blinkUntil = Math.min(blinkUntil, Date.now() + 3000); }
  window.addEventListener('focus', seen);
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && document.hasFocus()) seen(); });
  ['pointerdown', 'keydown'].forEach(function (ev) { document.addEventListener(ev, seen, true); });
  setInterval(function () { blinkOn = !blinkOn; paintTitle(); }, 1000);

  var favLink = null, lastFav = '';
  /* 4.42.9 tab icon, redesigned to read at 16 px:
     - all fine:     deep indigo → violet tile with a white "briefing list" (3 bullets + lines)
     - items 86:     the whole tile turns red and shows the number BIG (a corner badge is unreadable at 16 px)
     - not updating: amber tile with a big "!"
     Rounded corners are drawn by hand (arcTo): roundRect() needs Chrome 99, some PCs run older Chrome. */
  function drawTabIcon(g, S, mode, n) {
    var k = S / 64;
    function rr(x, y, w, h, r) {
      x *= k; y *= k; w *= k; h *= k; r *= k;
      g.beginPath(); g.moveTo(x + r, y);
      g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
      g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
    }
    var C = mode === 'stale' ? ['#fbbf24', '#ea580c'] : mode === 'count' ? ['#ff5a6e', '#d1123f'] : ['#6366f1', '#7c3aed'];
    g.clearRect(0, 0, S, S);
    // tile with a soft diagonal gradient
    var grad = g.createLinearGradient(0, 0, S, S); grad.addColorStop(0, C[0]); grad.addColorStop(1, C[1]);
    rr(1, 1, 62, 62, 16); g.fillStyle = grad; g.fill();
    // subtle top light (glass) + thin inner edge
    var hi = g.createLinearGradient(0, 0, 0, S * 0.55); hi.addColorStop(0, 'rgba(255,255,255,0.28)'); hi.addColorStop(1, 'rgba(255,255,255,0)');
    rr(1, 1, 62, 62, 16); g.fillStyle = hi; g.fill();
    rr(1.5, 1.5, 61, 61, 15.5); g.lineWidth = 1.5 * k; g.strokeStyle = 'rgba(255,255,255,0.22)'; g.stroke();
    g.fillStyle = '#fff';
    if (mode === 'ok') {
      // briefing list: bullet + line, three rows (the last one shorter)
      [[19, 30], [32, 24], [45, 16]].forEach(function (row) {
        g.beginPath(); g.arc(15 * k, row[0] * k, 4.2 * k, 0, Math.PI * 2); g.fill();
        rr(24, row[0] - 3.4, row[1], 6.8, 3.4); g.fill();
      });
      return;
    }
    var text = mode === 'stale' ? '!' : n > 99 ? '99+' : String(n);
    var size = text === '!' ? 46 : text.length === 1 ? 46 : text.length === 2 ? 38 : 25;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.font = '800 ' + Math.round(size * k) + 'px "Segoe UI", system-ui, Arial, sans-serif';
    g.shadowColor = 'rgba(0,0,0,0.25)'; g.shadowBlur = 3 * k; g.shadowOffsetY = 1.5 * k;
    g.fillText(text, 32 * k, 34.5 * k);
    g.shadowColor = 'transparent'; g.shadowBlur = 0; g.shadowOffsetY = 0;
  }
  function paintFavicon() {
    var n = count86(), sig = (problem() ? 's' : '') + n;
    if (sig === lastFav) return;
    lastFav = sig;
    try {
      var S = 64, cv = document.createElement('canvas'); cv.width = cv.height = S;
      drawTabIcon(cv.getContext('2d'), S, problem() ? 'stale' : n ? 'count' : 'ok', n);
      if (!favLink) {
        // the briefing page's own icon would win over ours: remove it once
        Array.prototype.forEach.call(document.querySelectorAll('link[rel~="icon"]'), function (l) { l.remove(); });
        favLink = document.createElement('link'); favLink.rel = 'icon'; favLink.type = 'image/png';
        document.head.appendChild(favLink);
      }
      favLink.href = cv.toDataURL('image/png');
    } catch (e) { /* icon is optional */ }
  }

  function sendBadge() {
    paintTitle(); paintFavicon();
    var n = 0;
    branches.forEach(function (b) { n += b.out.length; });
    toBackground({ type: 'badge', count: n, stale: problem() });
  }
  window.addEventListener('pagehide', function () { toBackground({ type: 'bye' }); });

  // Small button shown only on the original page, to come back
  var backBtn = el('button', 'bxv-back', '◀ Clear view');
  backBtn.type = 'button';
  backBtn.setAttribute('aria-label', 'Back to the clear Briefing View');
  backBtn.addEventListener('click', function () { setOriginal(false); orig.focus(); });
  document.body.appendChild(backBtn);

  function setOriginal(on) {
    ui.original = on;
    if (on) setPanel(false);
    document.documentElement.classList.toggle('bxv-show-original', on);
    orig.setAttribute('aria-pressed', on ? 'true' : 'false');
  }

  // Event delegation: one listener for every "Turned ON" button
  grid.addEventListener('click', function (e) {
    var b = e.target.closest ? e.target.closest('[data-ack]') : null;
    if (!b) return;
    var k = b.getAttribute('data-ack');
    if (acks[k]) delete acks[k]; else acks[k] = Date.now();
    saveAcks();
    draw();
    var again = grid.querySelector('[data-ack="' + cssEscape(k) + '"]');
    if (again) again.focus();
  });
  function cssEscape(s) { return window.CSS && CSS.escape ? CSS.escape(s) : s.replace(/["\\]/g, '\\$&'); }

  /* ================= alerts ================= */
  var alertState = '';
  function showAlert(kind, text, withOriginal) {
    if (alertState === kind + text) return;
    alertState = kind + text;
    alertBox.textContent = '';
    alertBox.className = 'bxv-alert bxv-alert-' + kind;
    alertBox.appendChild(el('span', 'bxv-alert-t', text));
    if (withOriginal) {
      var b = btn('bxv-alert-btn', 'Show original page');
      b.addEventListener('click', function () { setOriginal(true); });
      alertBox.appendChild(b);
    }
    alertBox.hidden = false;
  }
  function clearAlert() { alertState = ''; alertBox.hidden = true; alertBox.textContent = ''; alertBox.className = 'bxv-alert'; }

  /* ================= rendering ================= */
  var branches = [], readError = false;
  var flashUntil = {}, known86 = null, knownBack = null, knownTimes = null;
  var timeChanged = {};        // branch|from|till -> { until, was }
  var isStale = false;

  function matches(b) {
    if (!ui.filter) return true;
    if (key(b.name).indexOf(ui.filter) >= 0) return true;
    var words = b.out.map(function (x) { return x.name; })
      .concat(b.up, b.back.map(function (x) { return x.name; }), b.notes.map(function (n) { return n.text; }));
    return words.some(function (s) { return key(s).indexOf(ui.filter) >= 0; });
  }
  function needsAction(b) { return b.out.length || pendingBack(b).length; }

  // "BEFORE PUNCHING AN ORDER..." -> "Before punching an order..." (only for text typed in capitals)
  function readable(t) {
    var letters = t.replace(/[^A-Za-z]/g, '');
    if (letters.length < 12 || letters.replace(/[^A-Z]/g, '').length / letters.length < 0.8) return t;
    return t.toLowerCase().replace(/(^\s*|[.!?]\s+)([a-z])/g, function (m, a, c) { return a + c.toUpperCase(); });
  }

  function section(label, cls) {
    var s = el('div', 'bxv-sec ' + cls);
    s.appendChild(el('div', 'bxv-sec-lbl', label));
    return s;
  }

  // A redraw rebuilds every button. A click that started on an old button (mouse or finger still down)
  // would then never fire, so redraws wait until the press is over and the click has been handled.
  var pressing = false, drawWaiting = false, pressTimer = null;
  function pressEnd() {
    clearTimeout(pressTimer);
    if (!pressing) return;
    pressing = false;
    if (drawWaiting) { drawWaiting = false; setTimeout(function () { drawNow(); }, 60); }
  }
  document.addEventListener('pointerdown', function () {
    pressing = true;
    clearTimeout(pressTimer); pressTimer = setTimeout(pressEnd, 3000);   // safety: never stuck
  }, true);
  document.addEventListener('pointerup', pressEnd, true);
  document.addEventListener('pointercancel', pressEnd, true);
  window.addEventListener('blur', pressEnd);
  function draw() {
    if (pressing) { drawWaiting = true; return; }
    drawNow();
  }
  function drawNow() {
    try { publishOut(); } catch (e) {}
    try { drawTodo(); } catch (e) { /* links not loaded yet */ }
    only.setAttribute('aria-pressed', ui.only86 ? 'true' : 'false');
    only.classList.toggle('bxv-on-btn', ui.only86);

    try { fillPick(); } catch (e) {}
    // One branch chosen: show it whatever the other filters say
    var shown = branches;
    try { var ex = linkedExtras(); if (ex.length) { shown = branches.concat(ex); assignColors(shown); } } catch (e) {}   // 4.61.3: an added linked card gets a colour too
    var list = ui.branch ? shown.filter(function (b) { return key(b.name) === ui.branch; }) : shown.filter(matches);
    if (ui.only86 && !ui.branch) list = list.filter(needsAction);
    grid.classList.toggle('bxv-grid-one', !!ui.branch);
    // Order: items 86 first — the branch with the NEWEST 86 on top — then "turn ON" waiting,
    // then time changed, then the rest (A-Z inside those groups, so they don't jump around)
    function group(b) { return b.out.length ? 0 : pendingBack(b).length ? 1 : timeChangedNow(b) || linkedNow(b) ? 2 : 3; }
    function newest86(b) {
      var t = 0;
      b.out.forEach(function (o) { var d = o.date && o.date.getTime ? o.date.getTime() : 0; if (d > t) t = d; });
      return t;
    }
    list.sort(function (a, b) {
      var ga = group(a), gb = group(b);
      if (ga !== gb) return ga - gb;
      if (ga === 0) { var d = newest86(b) - newest86(a); if (d) return d; }
      return a.name.localeCompare(b.name);
    });

    // Never let a filter hide branches without saying so
    filterBar.textContent = '';
    if (ui.branch && list.length) {
      filterBar.appendChild(el('span', '', 'Showing ' + list[0].name + ' only'));
      var allB = btn('bxv-link', 'Show all branches');
      allB.addEventListener('click', function () { ui.branch = ''; draw(); pick.focus(); });
      filterBar.appendChild(allB);
      filterBar.hidden = false;
    } else if (ui.filter || ui.only86) {
      var parts = [];
      if (ui.only86) parts.push('86 only');
      if (ui.filter) parts.push('search "' + norm(search.value) + '"');
      filterBar.appendChild(el('span', '', 'Showing ' + list.length + ' of ' + branches.length +
        ' branches · ' + parts.join(' · ')));
      var all = btn('bxv-link', 'Show all');
      all.addEventListener('click', function () {
        ui.only86 = false; ui.filter = ''; ui.branch = ''; search.value = ''; saveUi(); draw();
      });
      filterBar.appendChild(all);
      filterBar.hidden = false;
    } else {
      filterBar.hidden = true;
    }

    grid.textContent = '';
    if (!list.length) {
      var msg = readError ? 'The briefing could not be read.' :
        !branches.length ? 'Waiting for briefing data…' :
        ui.only86 && !ui.filter ? 'Nothing to act on: no 86 items and nothing waiting to be turned back on.' :
        'No branch matches this search.';
      grid.appendChild(el('div', 'bxv-empty', msg));
      return;
    }
    layoutCards(list.map(card));
  }

  var lastCards = [];
  function layoutCards(cards) {
    lastCards = cards;
    grid.textContent = '';
    var w = grid.clientWidth || body.clientWidth || 1200;
    var cw = ui.compact ? 210 : 262, n = ui.branch ? 1 : Math.max(1, Math.floor((w + 10) / (cw + 10)));   // one branch chosen: one wide card; compact: narrower
    var cols = [];
    for (var i = 0; i < n; i++) { var c = el('div', 'bxv-col'); grid.appendChild(c); cols.push(c); }
    cards.forEach(function (cd) {
      var target = cols[0];
      cols.forEach(function (c) { if (c.offsetHeight < target.offsetHeight) target = c; });
      target.appendChild(cd);
    });
  }
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () { if (lastCards.length) layoutCards(lastCards); }, 120);
  });

  // Short code for the badge: location name, without the brand prefix
  function timeChangedNow(b) {
    return b.times.some(function (r) {
      var ch = timeChanged[key(b.name) + '|' + r.from + '|' + r.till];
      return ch && ch.until > Date.now();
    });
  }

  /* ---- Branch colours: fixed, and never two branches with the same colour ----
     Known branches keep their own colour. Any other branch (e.g. a new DD/BT
     branch) gets the next free colour, assigned in alphabetical order so every
     PC shows the same result. No red / green / amber: those mean 86 / turn ON /
     time changed. */
  var BRANCH_COLORS = {
    'black barn': '#8b5e3c', 'jbeil': '#7c3aed', 'bdc ash': '#d6409f', 'hazmieh': '#0f8f86',
    'bdc am': '#4f46e5', 'batroun': '#0891b2', 'tripoli': '#86198f', 'bayada': '#3f6f8f',
    'broumana': '#475569', 'mdc': '#2563eb', 'jounieh': '#a8794f'
  };
  var EXTRA_COLORS = ['#0369a1', '#a21caf', '#57534e', '#6d28d9', '#155e75', '#78716c',
    '#1e3a8a', '#c026d3', '#0f766e', '#7e22ce', '#334155', '#5b21b6'];
  var colorOf = {};
  function baseKey(name) { return key(name).replace(/^(rd|dd|bt)\s+/, ''); }
  function assignColors(list) {
    var used = {}, map = {}, unknown = [];
    list.forEach(function (b) {
      var c = BRANCH_COLORS[baseKey(b.name)];
      if (c && !used[c]) { map[b.name] = c; used[c] = 1; } else unknown.push(b.name);
    });
    unknown.sort().forEach(function (n, i) {
      var c = null;
      for (var j = 0; j < EXTRA_COLORS.length; j++) if (!used[EXTRA_COLORS[j]]) { c = EXTRA_COLORS[j]; break; }
      if (!c) {                                  // ran out: spread extra hues, skipping red/green/amber
        var k = 0;
        do { var hue = 185 + ((i * 47 + k * 13) % 140); c = 'hsl(' + hue + ',45%,42%)'; k++; } while (used[c] && k < 50);
      }
      map[n] = c; used[c] = 1;
    });
    colorOf = map;
  }

  /* ---- Unhandled 86 alarm ----
     An 86 that has a Toters and/or Weevi button must be finished there within
     OVERDUE_MIN minutes of the branch posting it. Finished = the Toters / Weevi
     helper confirmed every linked item (saved in chrome.storage on this PC).
     Not finished in time: the row turns red and a notification is shown
     (again every OVERDUE_MIN minutes, at most OVERDUE_REPEAT times). */
  var OVERDUE_MIN = 5, OVERDUE_REPEAT = 3, OVERDUE_MAX_AGE = 180;
  var HANDLED = {}, firstSeen = {}, overdueAlarm = {};
  // Minutes since the branch posted it (or since this page first saw it, if no time)
  function ageOf(hk, o) {
    if (o.date) return minsAgo(o.date);
    if (!firstSeen[hk]) firstSeen[hk] = Date.now();
    return Math.round((Date.now() - firstSeen[hk]) / 60000);
  }
  function hkOf(b, o) { return brKey(b) + '|' + key(o.name) + '|' + (o.time || ''); }
  /* Yesterday's 86s. The briefing keeps yesterday's 86 lists after midnight, and the 00:10 nightly turns
     everything back ON. Those 86s must then be left alone: never turned off again, never "auto-fixed", never
     reported by the check (Dec 9: the auto-fix closed them all again at 00:15). Yesterday's = posted before
     the last 00:10 (when it has a time), or on this page when the nightly ran (no time: written down then). */
  var OLD86_KEY = 'bxv-old86', old86 = load(OLD86_KEY, null);
  function cutAt() {                                     // the last 00:10, Beirut / this PC's clock
    var d = new Date(); d.setSeconds(0, 0);
    var c = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, 10, 0, 0);
    if (d < c) c.setDate(c.getDate() - 1);
    return c.getTime();
  }
  function isOld86(o, hk) {
    var cut = cutAt();
    if (o && o.date) return o.date.getTime() < cut - 60000;          // timed: by its time only
    if (old86 && old86.cut === cut && old86.hks && old86.hks[hk]) return true;
    if (old86 && old86.cut === cut && old86.gone && old86.gone[hk]) return false;   // left the briefing since: posted again = new
    var m = HANDLED['h|old|' + hk] || REMOTE.h['h|old|' + hk];      // written down by another PC at the nightly
    return !!(m && m >= cut);
  }
  function oldTick() {                                    // 00:10 to 05:00: write yesterday's 86s down before anything acts
    var d = new Date(), m = d.getHours() * 60 + d.getMinutes();
    if (m >= 10 && m < 300 && branches.length && !readError && !isStale) markOld86();
    forgetGoneOld86();
  }
  // an untimed 86 written down at the nightly that has left the briefing is forgotten: posted again = a new 86
  function forgetGoneOld86() {
    var cut = cutAt();
    if (!branches.length || readError || isStale) return;
    var here = {};
    branches.forEach(function (b) { b.out.forEach(function (o) { here[hkOf(b, o)] = 1; }); });
    var changed = false, rm = [];
    if (old86 && old86.cut === cut && old86.hks) {
      Object.keys(old86.hks).forEach(function (h) {
        if (!here[h]) { delete old86.hks[h]; old86.gone = old86.gone || {}; old86.gone[h] = 1; rm.push('h|old|' + h); changed = true; }
      });
    }
    // only this page's own notes (the other BT page shares branch names but has its own 86 lists)
    if (changed) store(OLD86_KEY, old86);
    if (rm.length) try { chrome.storage.local.remove(rm); } catch (e) {}
  }
  function markOld86() {                                 // called while the nightly runs: everything on the page now is yesterday's
    var cut = cutAt();
    if (old86 && old86.cut === cut) return;
    var hks = {}, o2 = {}, now = Date.now();
    branches.forEach(function (b) { b.out.forEach(function (o) { if (!o.date) { var h = hkOf(b, o); hks[h] = 1; o2['h|old|' + h] = now; } }); });   // timed 86s go by their time
    old86 = { cut: cut, at: now, hks: hks, gone: {} };
    store(OLD86_KEY, old86);
    try { if (Object.keys(o2).length) chrome.storage.local.set(o2); } catch (e) {}   // shared with the other PCs (sync)
    LOG('old86', { n: Object.keys(hks).length });
  }
  function handledState(b, o, hk, hasT, hasW) {
    var need = [], missing = [];
    if (hasT) need.push('Toters');
    if (hasW) need.push('Weevi');
    if (isOld86(o, hk)) return { need: need, missing: [], age: ageOf(hk, o), done: need.length > 0, partial: false, overdue: false, old: true };
    need.forEach(function (sys) { if (!isH('h|off|' + sys.toLowerCase() + '|' + hk)) missing.push(sys); });
    var age = ageOf(hk, o);
    return { need: need, missing: missing, age: age, done: need.length > 0 && !missing.length,
      partial: missing.length > 0 && missing.length < need.length,
      overdue: canAct() && need.length > 0 && missing.length > 0 && age >= OVERDUE_MIN && age <= OVERDUE_MAX_AGE };
  }
  function loadHandled() {
    try {
      chrome.storage.local.get(null, function (all) {
        if (chrome.runtime.lastError || !all) return;
        var h = {}, old = [], limit = Date.now() - 24 * 3600 * 1000;
        Object.keys(all).forEach(function (k) {
          if (k.indexOf('h|') !== 0) return;
          if (all[k] < limit) old.push(k); else h[k] = all[k];
        });
        if (old.length) chrome.storage.local.remove(old);
        if (JSON.stringify(h) !== JSON.stringify(HANDLED)) { HANDLED = h; try { draw(); } catch (e) {} }
      });
    } catch (e) { /* extension reloading */ }
  }
  try {
    chrome.storage.onChanged.addListener(function (ch, area) {
      if (area === 'local' && Object.keys(ch).some(function (k) { return k.indexOf('h|') === 0; })) loadHandled();
    });
  } catch (e) {}
  // Called after every redraw: alert the overdue 86s (first at 5 min, then every 5 min, max 3)
  function checkOverdue() {
    if (!canAct()) return;                                // only the responsible PCs get the alarm
    var now = Date.now(), due = [];
    branches.forEach(function (b) {
      b.out.forEach(function (o) {
        if (bakeryOnItemsPage(o.name, b)) return;
        var hk = hkOf(b, o);
        var st = handledState(b, o, hk, !!totersButton(b, o.name, 'off', hk), !!weeviButton(b, o.name, 'off', hk));
        if (!st.overdue) { if (st.done) delete overdueAlarm[hk]; return; }
        var a = overdueAlarm[hk] || { n: 0, last: 0 };
        if (a.n < OVERDUE_REPEAT && now - a.last >= OVERDUE_MIN * 60000 - 15000) {
          a.n++; a.last = now; overdueAlarm[hk] = a;
          due.push({ branch: b.name, item: o.name, age: st.age, missing: st.missing, hk: hk });
        }
      });
    });
    var dueOn = [];
    todoList().on.forEach(function (t) {
      if (t.age < OVERDUE_MIN) return;
      var a = overdueAlarm['on|' + t.hk] || { n: 0, last: 0 };
      if (a.n < OVERDUE_REPEAT && now - a.last >= OVERDUE_MIN * 60000 - 15000) {
        a.n++; a.last = now; overdueAlarm['on|' + t.hk] = a;
        dueOn.push({ branch: t.b.name, item: t.o.name, age: t.age, missing: t.missing, hk: t.hk });
      }
    });
    if (!ui.popups) return;
    function lines(list, word) {
      return list.slice(0, 2).map(function (d) {
        return (list.length > 1 ? d.branch + ': ' : '') + d.item + ' · ' + d.age + ' min · still ' + word + ' in ' + d.missing.join(' + ');
      }).join('\n') + (list.length > 2 ? '\n+ ' + (list.length - 2) + ' more' : '');
    }
    if (due.length) toBackground({ type: 'notify', kind: '86', sticky: true, test: false, page: PAGE_KEY,
      hks: due.map(function (d) { return d.hk; }),
      title: due.length === 1 ? nTitle('Not turned off', due[0].branch) : nTitle(due.length + ' items not turned off', ''),
      message: lines(due, 'ON') });
    if (dueOn.length) toBackground({ type: 'notify', kind: 'back', sticky: true, test: false, page: PAGE_KEY,
      hks: dueOn.map(function (d) { return d.hk; }),
      title: dueOn.length === 1 ? nTitle('Not turned on', dueOn[0].branch) : nTitle(dueOn.length + ' items not turned on', ''),
      message: lines(dueOn, 'OFF') });
  }

  /* ---- "To do" bar at the top (responsible PCs only) ----
     Every item still waiting, from every branch, in one place: no scrolling.
     Red line = 86 still ON in Toters/Weevi. Green line = back in stock, still OFF.
     Only items with Toters/Weevi buttons are listed (the others need no action here),
     and only for OVERDUE_MAX_AGE minutes. Done on any responsible PC = gone everywhere. */
  function todoList() {
    var off = [], on = [];
    if (!canAct()) return { off: off, on: on };
    branches.forEach(function (b) {
      b.out.forEach(function (o) {
        if (bakeryOnItemsPage(o.name, b)) return;
        var hk = hkOf(b, o);
        var tb = totersButton(b, o.name, 'off', hk), wb = weeviButton(b, o.name, 'off', hk);
        var st = handledState(b, o, hk, !!tb, !!wb);
        if (!st.need.length || !st.missing.length || st.age > OVERDUE_MAX_AGE) return;
        off.push({ b: b, o: o, hk: hk, tb: tb, wb: wb, age: st.age, missing: st.missing });
      });
      b.back.forEach(function (o) {
        if (bakeryOnItemsPage(o.name, b)) return;
        var hk = ackKey(b, o);
        if (isAck(hk)) return;
        var ons = onState(b, o), age = ageOf(hk, o);
        if (!ons.need.length || ons.done || age > OVERDUE_MAX_AGE) return;
        on.push({ b: b, o: o, hk: hk, tb: totersButton(b, o.name, 'on', hk), wb: weeviButton(b, o.name, 'on', hk),
          age: age, missing: ons.missing });
      });
    });
    function oldest(a, c) { return c.age - a.age; }
    off.sort(oldest); on.sort(oldest);
    return { off: off, on: on };
  }
  var todoOpen = false, lastOpenSig = null;
  function drawTodo() {
    var td = todoList(), ck = chkList(), total = td.off.length + td.on.length + ck.length;
    todoBar.textContent = '';
    todoBar.hidden = !total;
    if (total) {
      [['off', td.off, 'TURN OFF', 'Turn off'], ['on', td.on, 'TURN ON', 'Turn on']].forEach(function (g) {
        if (!g[1].length) return;
        var line = el('div', 'bxv-todo-line bxv-todo-' + g[0]);
        line.appendChild(el('span', 'bxv-todo-tag', g[2] + ' · ' + g[1].length));
        var max = todoOpen ? g[1].length : 4;
        g[1].slice(0, max).forEach(function (t) {
          var late = t.age >= OVERDUE_MIN;
          var chip = el('span', 'bxv-todo-chip' + (late ? ' bxv-todo-late' : ''));
          var name = btn('bxv-todo-name', '', 'Show ' + t.o.name + ' in ' + displayName(t.b.name));
          name.appendChild(el('b', '', t.o.name));
          name.appendChild(el('span', 'bxv-todo-br', displayName(t.b.name)));
          name.appendChild(el('span', 'bxv-todo-age', (late ? '⚠ ' : '') + t.age + ' min'));
          name.addEventListener('click', function () { jumpTo(t.hk); });
          chip.appendChild(name);
          var run = sidesToRun(t.tb, t.wb, t.missing);
          if (run.length) {
            var only = run.length === 1 && t.tb && t.wb ? (run[0] === t.tb ? ' · Toters' : ' · Weevi') : '';
            var go = btn('bxv-main bxv-main-' + g[0] + ' bxv-todo-go', g[3] + only + ' ↗', g[3] + ' ' + t.o.name + ' (' + t.b.name + ')');
            go.addEventListener('click', function () { runSides(run, t.tb); });
            chip.appendChild(go);
          }
          line.appendChild(chip);
        });
        if (g[1].length > max) {
          var more = btn('bxv-link bxv-todo-more', '+ ' + (g[1].length - max) + ' more', 'Show all of them');
          more.addEventListener('click', function () { todoOpen = true; drawTodo(); });
          line.appendChild(more);
        }
        var perBranch = {};
        g[1].forEach(function (t) { (perBranch[t.b.name] = perBranch[t.b.name] || { b: t.b, n: 0 }).n++; });
        Object.keys(perBranch).forEach(function (bn) {
          if (perBranch[bn].n < 2) return;
          var rows = pendingRows(perBranch[bn].b, g[0]);
          if (rows.length < 2) return;
          var bc = el('span', 'bxv-todo-all');
          bc.appendChild(el('span', 'bxv-todo-br', bn));
          bc.appendChild(bulkButton(perBranch[bn].b, g[0], rows));
          line.appendChild(bc);
        });
        todoBar.appendChild(line);
      });
      if (ck.length) {
        var cl = el('div', 'bxv-todo-line bxv-todo-chk');
        var tag = el('span', 'bxv-todo-tag', 'CHECK · ' + ck.length);
        tag.title = 'Toters / Weevi do not match the briefing (' + checkAgo() + ')';
        cl.appendChild(tag);
        var cmax = todoOpen ? ck.length : 4;
        ck.slice(0, cmax).forEach(function (c) {
          var chip = el('span', 'bxv-todo-chip');
          var nm = btn('bxv-todo-name', '', 'Show the branch');
          nm.appendChild(el('b', '', c.kind === 'stillOff' ? c.what[0] : c.ing));
          nm.appendChild(el('span', 'bxv-todo-br', c.branch));
          nm.appendChild(el('span', 'bxv-todo-why', (c.kind === 'stillOff' ? 'OFF in ' + c.sys + ', not 86' : 'still ON in ' + c.sys) + chkAutoNote(c)));
          nm.title = chkText(c, true);
          nm.addEventListener('click', function () {
            var b = branchByName(c.branch), o = b && c.hk ? b.out.filter(function (x) { return hkOf(b, x) === c.hk; })[0] : null;
            if (o) jumpTo(c.hk); else jumpToBranch(c.branch);
          });
          chip.appendChild(nm);
          var fix = btn('bxv-main bxv-main-' + (c.kind === 'stillOff' ? 'on' : 'off') + ' bxv-todo-go',
            (c.kind === 'stillOff' ? 'Turn on' : 'Turn off') + ' · ' + c.sys + ' ↗', chkText(c, true));
          fix.addEventListener('click', function () { chkFix(c); });
          chip.appendChild(fix);
          var okb = btn('bxv-todo-ok', '✓ OK', 'It is OFF / ON on purpose: hide it for today (on all PCs) and the auto PC leaves it');
          okb.addEventListener('click', function () { chkOk(c); });
          chip.appendChild(okb);
          cl.appendChild(chip);
        });
        if (ck.length > cmax) {
          var morec = btn('bxv-link bxv-todo-more', '+ ' + (ck.length - cmax) + ' more', 'Show all of them');
          morec.addEventListener('click', function () { todoOpen = true; drawTodo(); });
          cl.appendChild(morec);
        }
        todoBar.appendChild(cl);
      }
      if (todoOpen && (td.off.length > 4 || td.on.length > 4 || ck.length > 4)) {
        var less = btn('bxv-link bxv-todo-more', 'Show less');
        less.addEventListener('click', function () { todoOpen = false; drawTodo(); });
        todoBar.appendChild(less);
      }
    }
    // Tell the background what is still open: pop-ups for finished items are closed
    if (canAct()) {
      var open = td.off.concat(td.on).map(function (t) { return t.hk; })
        .concat(ck.map(function (c) { return 'chk:' + c.id; })).sort();
      var sig = open.join('\n');
      if (sig !== lastOpenSig) { lastOpenSig = sig; toBackground({ type: 'stillOpen', hks: open }); }
      var openSet = {}; open.forEach(function (h) { openSet[h] = 1; });
      critResolve(openSet);
    }
    paintCrit();
  }

  /* ---- "Needs attention" box (4.43.0, responsible PCs only) ----
     Chrome pop-ups close after 5 s. The critical ones (an 86 not turned off / on in time, Toters / Weevi not
     matching the briefing, Weevi zones wrong) stay here, on the briefing page that raised them (Weevi / Toters
     ones: on their brand's page), until the item is done (it leaves the To do bar) or someone presses ✕. */
  var CRIT = [], CRIT_GONE = {}, critSeen = null, CRIT_KEEP_MS = 12 * 3600000;
  function critLoad() {
    try {
      chrome.storage.local.get(['bxv-critical', 'bxv-critical-gone'], function (r) {
        if (chrome.runtime.lastError) return;
        CRIT = Array.isArray(r && r['bxv-critical']) ? r['bxv-critical'] : [];
        CRIT_GONE = (r && r['bxv-critical-gone']) || {};
        paintCrit();
      });
    } catch (e) { /* extension reloading */ }
  }
  try {
    chrome.storage.onChanged.addListener(function (c, a) { if (a === 'local' && (c['bxv-critical'] || c['bxv-critical-gone'])) critLoad(); });
  } catch (e) {}
  function critMine(e) {
    if (e.page) return e.page === PAGE_KEY;                     // raised by a briefing page: that page only
    if (PAGE_KEY === 'btb') return false;                        // Weevi / Toters alerts: the brand's main page
    return !e.brand || e.brand === (PAGE_BRAND || 'rd');
  }
  function critList() {
    if (!canAct()) return [];
    var cut = Date.now() - CRIT_KEEP_MS;
    var list = CRIT.filter(function (e) { return e && e.at > cut && !CRIT_GONE[e.id] && critMine(e); });
    // 4.43.2: 86 items with no link at all: computed here from the briefing (never stored), so a line goes as soon
    // as the item is linked in the editor or leaves the briefing
    try {
      unlinkedList().forEach(function (u) {
        var id = 'U|' + u.hk;
        if (CRIT_GONE[id]) return;
        list.push({ id: id, local: true, at: u.o.date ? u.o.date.getTime() : (firstSeen[u.hk] || Date.now()), kind: 'link', page: PAGE_KEY, hks: [u.hk],
          title: 'Not linked · ' + displayName(u.b.name).replace(/^(RD|DD|BT)\s+/i, ''),
          message: u.o.name + ' is 86 but not linked to Toters or Weevi: nothing is turned off. Add it in the links editor.' });
      });
    } catch (e) { /* links not loaded yet */ }
    return list;
  }

  /* ---- 86 items that are linked to NOTHING (4.43.2) ----
     The branch writes an 86 but the links file has no Toters item, no Toters modifier and no Weevi option for it
     (and, for Bartartine, it is not a menu item either): no button, nothing is turned off anywhere, and before
     nobody noticed. Only for a branch that is on Toters or Weevi, for brands that have links, and never for
     yesterday's 86s. Shown on the row ("Not linked"), in the corner card, and once as a 5 s pop-up. */
  function linkedToSomething(what, b) {
    var m = findIngredient(what, b);
    if (m && ((m.items || []).length || (m.mods || []).length || (m.wopts || []).length)) return true;
    return !!directItem(what, b);
  }
  function branchOnSystems(b) {
    var L = linksFor(b), bk = baseKey(b.name);
    if (!Object.keys(L.ingredients || {}).length && !(L.totersItems || []).length) return false;   // brand not linked yet
    var W = brandOf(b) === 'rd' ? TL.weevi : L.weevi;
    var onT = !!(L.branches && L.branches[bk] && L.branches[bk].storeId);
    var onW = !!(W && W.branches && W.branches[bk] && W.branches[bk].branchId);
    return onT || onW;
  }
  function isUnlinked(b, o, hk) {
    return !!TL_SIG && branchOnSystems(b) && !isOld86(o, hk) && !linkedToSomething(o.name, b);
  }
  function unlinkedList() {
    var out = [];
    if (!canAct() || !TL_SIG || readError) return out;
    branches.forEach(function (b) {
      if (!branchOnSystems(b)) return;
      b.out.forEach(function (o) { var hk = hkOf(b, o); if (isUnlinked(b, o, hk)) out.push({ b: b, o: o, hk: hk }); });
    });
    return out;
  }
  // one 5 s pop-up per item per day, only for a fresh 86 (posted in the last hour): opening the page never floods
  var UNL_SAID = 'bxv-unlinked-said';
  function alertUnlinked() {
    if (!canAct() || !ui.popups || isStale) return;
    var said = load(UNL_SAID, {}) || {}, cut = Date.now() - 24 * 3600000, now = Date.now(), fresh = [];
    Object.keys(said).forEach(function (k) { if (!(said[k] > cut)) delete said[k]; });
    unlinkedList().forEach(function (u) {
      if (said[u.hk]) return;
      said[u.hk] = now;
      if (u.o.date && now - u.o.date.getTime() > 3600000) return;
      fresh.push(u);
    });
    store(UNL_SAID, said);
    if (!fresh.length) return;
    toBackground({ type: 'notify', kind: '86', sticky: false, test: false, hks: [fresh[0].hk],
      title: fresh.length === 1 ? nTitle('Not linked', fresh[0].b.name) : nTitle(fresh.length + ' items not linked', ''),
      message: fresh.slice(0, 2).map(function (u) { return (fresh.length > 1 ? displayName(u.b.name) + ': ' : '') + u.o.name; }).join('\n') + '\nNot linked to Toters or Weevi.' });
  }
  function critGone(ids) {
    if (!ids.length) return;
    var now = Date.now();
    ids.forEach(function (id) { CRIT_GONE[id] = now; });
    paintCrit();
    try {
      chrome.storage.local.get(['bxv-critical-gone'], function (r) {
        var g = (r && r['bxv-critical-gone']) || {}, cut = now - 24 * 3600000;
        Object.keys(g).forEach(function (id) { if (!(g[id] > cut)) delete g[id]; });
        ids.forEach(function (id) { g[id] = now; });
        chrome.storage.local.set({ 'bxv-critical-gone': g });
      });
    } catch (e) {}
  }
  // done on Toters / Weevi (or no longer on the briefing): its alert goes. Only with a fully read page and links,
  // so a page that is still loading never clears real alerts.
  function critResolve(openSet) {
    if (!branches.length || readError || isStale || !TL_SIG) return;
    var now = Date.now();
    critGone(critList().filter(function (e) {
      return !e.local && e.page === PAGE_KEY && e.hks && e.hks.length && now - e.at > 20000 && !e.hks.some(function (h) { return openSet[h]; });
    }).map(function (e) { return e.id; }));
  }
  function critAgo(t) { var m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? m + ' min ago' : Math.floor(m / 60) + 'h ' + (m % 60) + 'm ago'; }
  // 4.43.1: a small card in the bottom-right corner (never in the way), that folds into a little pill.
  // No blinking, no pulsing: it is there when someone looks, it does not pull anyone's attention.
  var critMin = load('bxv-crit-min', false) === true;
  function paintCrit() {
    var list = critList().slice().sort(function (a, b) { return b.at - a.at; });
    critBox.textContent = '';
    critBox.hidden = !list.length;
    critSeen = {}; list.forEach(function (e) { critSeen[e.id] = 1; });
    if (!list.length) return;
    critBox.classList.toggle('bxv-crit-min', critMin);
    if (critMin) {                                            // folded: one small pill with the count
      var pill = btn('bxv-crit-pill', '⚠ ' + list.length + ' to check', 'Show what needs attention');
      pill.setAttribute('aria-expanded', 'false');
      pill.addEventListener('click', function () { critMin = false; store('bxv-crit-min', false); paintCrit(); });
      critBox.appendChild(pill);
      return;
    }
    var head = el('div', 'bxv-crit-head');
    head.appendChild(el('span', 'bxv-crit-h', '⚠ Needs attention'));
    head.appendChild(el('span', 'bxv-crit-n', String(list.length)));
    head.appendChild(el('span', 'bxv-crit-gap'));
    if (list.length > 1) {
      var all = btn('bxv-crit-all', 'Clear all', 'Hide every alert here (on this PC)');
      all.addEventListener('click', function () { critGone(list.map(function (e) { return e.id; })); });
      head.appendChild(all);
    }
    var fold = btn('bxv-crit-fold', '–', 'Fold into a small pill');
    fold.setAttribute('aria-expanded', 'true');
    fold.addEventListener('click', function () { critMin = true; store('bxv-crit-min', true); paintCrit(); });
    head.appendChild(fold);
    critBox.appendChild(head);
    var box = el('div', 'bxv-crit-list');
    list.forEach(function (e) {
      var row = el('div', 'bxv-crit-row bxv-crit-k-' + (e.kind || 'x'));
      row.appendChild(el('span', 'bxv-crit-dot'));
      var tx = el('div', 'bxv-crit-txt');
      var t = el('div', 'bxv-crit-t', String(e.title || '').replace(/^(RD|DD|BT) · /, ''));
      t.title = String(e.title || '');
      tx.appendChild(t);
      var msg = String(e.message || '').split('\n').map(norm).filter(Boolean).join(' · ');
      var m = el('div', 'bxv-crit-m', critAgo(e.at) + ' · ' + msg); m.title = String(e.message || '');
      tx.appendChild(m);
      if (e.hks && e.hks[0]) {                               // click the text: go to the item
        tx.classList.add('bxv-crit-link'); tx.setAttribute('role', 'button'); tx.tabIndex = 0;
        tx.title = 'Show it on the briefing';
        var go = function () { jumpTo(e.hks[0]); };
        tx.addEventListener('click', go);
        tx.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); } });
      }
      row.appendChild(tx);
      var x = btn('bxv-crit-x', '✕', 'Dismiss (on this PC)');
      x.addEventListener('click', function () { critGone([e.id]); });
      row.appendChild(x);
      box.appendChild(row);
    });
    critBox.appendChild(box);
  }
  critLoad();
  function jumpToBranch(name) {
    if (ui.branch && ui.branch !== key(name)) { ui.branch = ''; draw(); }
    var cards = grid.querySelectorAll('.bxv-card');
    for (var i = 0; i < cards.length; i++) {
      if (key(cards[i].getAttribute('aria-label') || '') !== key(name)) continue;
      try { cards[i].scrollIntoView({ block: 'start', behavior: 'smooth' }); } catch (e) { cards[i].scrollIntoView(); }
      cards[i].classList.remove('bxv-hl'); void cards[i].offsetWidth; cards[i].classList.add('bxv-hl');
      (function (c) { setTimeout(function () { c.classList.remove('bxv-hl'); }, 4000); })(cards[i]);
      return;
    }
  }
  // Scroll to the row of an item and light it up for a few seconds
  function jumpTo(hk) {
    if (hk.indexOf('chk:') === 0) { var c = (CHK && CHK.list || []).filter(function (x) { return 'chk:' + x.id === hk; })[0]; if (c) jumpToBranch(c.branch); return; }
    function find() {
      var rows = grid.querySelectorAll('[data-hk]');
      for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-hk') === hk) return rows[i];
      return null;
    }
    var r = find();
    if (!r && (ui.filter || ui.only86 || ui.branch)) {
      ui.filter = ''; search.value = ''; ui.only86 = false; ui.branch = ''; saveUi(); draw();
      r = find();
    }
    if (!r) return;
    try { r.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { r.scrollIntoView(); }
    r.classList.remove('bxv-hl'); void r.offsetWidth; r.classList.add('bxv-hl');
    setTimeout(function () { r.classList.remove('bxv-hl'); }, 4000);
  }
  // Clicking a pop-up: the background brings this tab up and asks for the item
  try {
    chrome.runtime.onMessage.addListener(function (msg, sender) {
      if (!msg || msg.type !== 'jump' || !sender || sender.id !== chrome.runtime.id) return;
      setTimeout(function () { if (msg.hk) jumpTo(String(msg.hk)); }, 250);
    });
  } catch (e) { /* extension reloading */ }

  /* ---- Toters / Weevi checker (listed responsible PCs) ----
     Every 10 minutes ONE responsible PC reads what is really OFF in Toters and Weevi
     (read only, in their open tabs) and compares it with the briefing, for the linked
     items only:
       "OFF, not 86"  an item is OFF but no 86 at that branch explains it (forgotten = lost sales)
       "still ON"     an 86 was marked done but the item is still ON (orders that can't be made)
     It also marks an 86 / back-in-stock as done when it sees the change was made by hand.
     The result is shared through the sync folder, so the other PCs do not read again. */
  var CHECK_EVERY = 10 * 60000, CHECK_GRACE = 10;      // still ON: only after the 86 is 10 min old
  var CHK = load('bxv-chk-last', null);
  if (!CHK || typeof CHK !== 'object' || !Array.isArray(CHK.list)) CHK = null;
  var checkBusy = false, checkSoon = 0, chkAlerted = load('bxv-chk-alerted', {});
  function chkId(parts) { return (PAGE_KEY === 'rd' ? '' : PAGE_KEY + '#') + parts.map(function (x) { return key(x); }).join('|'); }
  function chkHidden(c) {
    if (isH('h|ok|chk|' + c.id)) return true;                       // "OK, leave it" (today)
    var sys = c.sys.toLowerCase(), mode = c.kind === 'stillOff' ? 'on' : 'off';
    var fixed = HANDLED['h|' + mode + '|' + sys + '|chk|' + c.id] || REMOTE.h['h|' + mode + '|' + sys + '|chk|' + c.id];
    return !!(fixed && CHK && fixed > CHK.at);                       // fixed with the button after this check
  }
  function chkList() {
    if (!CHK || !canAct() || !(ME.listed || ME.autoRun)) return [];   // the auto PC fixes them, even when it is not listed
    if (Date.now() - CHK.at > 3 * CHECK_EVERY) return [];             // too old to trust
    var have = {};
    branches.forEach(function (b) { have[key(b.name)] = 1; });
    return CHK.list.filter(function (c) { return have[key(c.branch)] && !chkHidden(c); });
  }
  function branchByName(n) { return branches.filter(function (b) { return key(b.name) === key(n); })[0] || null; }

  // What to read: the Toters stores of the branches on the briefing, and the modifiers
  // of today's ingredients (86 or back) only: an add-ons read per item is slow.
  function checkRequest() {
    var stores = {}, apis = [];
    branches.forEach(function (b) {
      var st = totersStore(b);
      if (st && linksFor(b).enabled !== false) {
        var x = stores[st.storeId] = stores[st.storeId] || { storeId: st.storeId, storeName: st.storeName, mods: [] };
        b.out.concat(b.back).forEach(function (o) {
          totersItems(o.name, b).forEach(function (it) { if (it.mod) x.mods.push({ item: it.name, group: it.mod.group, option: it.mod.option }); });
        });
      }
      var W = weeviCfg(b);
      if (W && W.branches[baseKey(b.name)] && apis.indexOf(W.api) < 0) apis.push(W.api);
    });
    return { toters: { stores: Object.keys(stores).map(function (k) { return stores[k]; }) },
      weevi: apis.length ? { apis: apis } : null };
  }

  // Compare one branch with what Toters / Weevi say
  function compareBranch(b, T, W, out, marks) {
    var L = linksFor(b);
    var st = totersStore(b), ts = st && T && T.stores ? T.stores[st.storeId] : null;
    var Wcfg = weeviCfg(b), wb = Wcfg ? Wcfg.branches[baseKey(b.name)] : null;
    if (W && W.api && Wcfg && W.api.replace(/\/+$/, '') !== Wcfg.api.replace(/\/+$/, '')) W = null;   // Weevi tab is on another brand
    var wName = wb && wb.branchName, names = (Wcfg && Wcfg.names) || {};
    function tState(it) {                                   // 1 on, 0 off, -1 hidden, null unknown
      if (!ts) return null;
      if (it.mod) {
        var mk = [it.name, it.mod.group, it.mod.option], m = ts.mods[mk.map(tkey).join('|')];
        if (m === undefined) m = ts.mods[mk.map(key).join('|')];
        return m === 'on' ? 1 : m === 'off' ? 0 : m === 'hidden' ? -1 : null;
      }
      var v = ts.items[tkey(it.name)];
      if (v === undefined) v = ts.items[key(it.name)];
      return v === undefined ? null : v;
    }
    function wItemState(it) {                               // Weevi product: 0 = sold out here
      if (!W || !W.products || !wName) return null;
      var ns = [].concat(names[it.name] || it.name), seen = null;
      for (var i = 0; i < ns.length; i++) {
        var p = W.products[wkey(ns[i])] || W.products[key(ns[i])];
        if (!p) continue;
        if (p.na.indexOf(wName) >= 0) return -1;            // not sold at this branch (on purpose)
        seen = p.so.indexOf(wName) >= 0 ? 0 : 1;
        if (seen === 1) return 1;
      }
      return seen;
    }
    function wOptState(n) {
      if (!W || !W.options || !wName) return null;
      var o = W.options[wkey(n)] || W.options[key(n)];
      return o ? (o.indexOf(wName) >= 0 ? 0 : 1) : null;
    }
    function label(it) { return it.mod ? it.mod.option + ' (in ' + it.name + ')' : it.name; }

    // expected OFF: everything linked to an ingredient that is 86 now
    var offT = {}, offW = {}, offWo = {};
    stillOutHere(b).map(function (n) { return { name: n }; }).forEach(function (o) {   // BT: the other page's 86s count too (Morning Pack)
      totersItems(o.name, b).forEach(function (it) {
        offT[key(label(it))] = 1;
        if (!it.mod) offW[key(it.name)] = 1;
      });
      weeviOpts(o.name, b).forEach(function (x) { offWo[key(x.name)] = 1; });
    });

    var btSplit = brandOf(b) === 'bt' && (PAGE_KEY === 'bt' || PAGE_KEY === 'btb');
    // 1) still ON after the 86 (and auto-done when it was made by hand)
    b.out.forEach(function (o) {
      if (btSplit && ingOnOtherPage(o.name, b)) return;
      var hk = hkOf(b, o), age = ageOf(hk, o);
      if (isOld86(o, hk)) return;                          // yesterday's 86: the nightly turned it back ON on purpose
      var tItems = ts ? totersItems(o.name, b) : [];
      var tKnown = tItems.map(function (it) { return { it: it, s: tState(it) }; }).filter(function (x) { return x.s === 1 || x.s === 0 || x.s === -1; });
      var tOn = tKnown.filter(function (x) { return x.s === 1; });
      if (tKnown.length && !tOn.length && !isH('h|off|toters|' + hk) && totersButton(b, o.name, 'off', hk)) marks.push('h|off|toters|' + hk);
      if (tOn.length && age >= CHECK_GRACE && (isH('h|off|toters|' + hk) || age > OVERDUE_MAX_AGE)) {
        out.push({ id: chkId(['on', 'toters', b.name, o.name]), kind: 'stillOn', sys: 'Toters', branch: b.name, ing: o.name, hk: hk,
          what: tOn.map(function (x) { return label(x.it); }) });
      }
      if (W && W.ok && wName) {
        var wItems = totersItems(o.name, b).filter(function (x) { return !x.mod; });
        var wk = wItems.map(function (it) { return { n: it.name, s: wItemState(it) }; })
          .concat(weeviOpts(o.name, b).map(function (x) { return { n: x.name, s: wOptState(x.name) }; }))
          .filter(function (x) { return x.s === 1 || x.s === 0 || x.s === -1; });
        var wOn = wk.filter(function (x) { return x.s === 1; });
        if (wk.length && !wOn.length && !isH('h|off|weevi|' + hk) && weeviButton(b, o.name, 'off', hk)) marks.push('h|off|weevi|' + hk);
        if (wOn.length && age >= CHECK_GRACE && (isH('h|off|weevi|' + hk) || age > OVERDUE_MAX_AGE)) {
          out.push({ id: chkId(['on', 'weevi', b.name, o.name]), kind: 'stillOn', sys: 'Weevi', branch: b.name, ing: o.name, hk: hk,
            what: wOn.map(function (x) { return x.n; }) });
        }
      }
    });

    // 2) back in stock turned on by hand: mark it done
    b.back.forEach(function (o) {
      var hk = ackKey(b, o);
      if (ts && !isH('h|on|toters|' + hk) && totersButton(b, o.name, 'on', hk)) {
        var k = totersItems(o.name, b).map(tState).filter(function (s) { return s === 1 || s === 0; });
        if (k.length && k.every(function (s) { return s === 1; }) && !offTFor(o)) marks.push('h|on|toters|' + hk);
      }
      if (W && W.ok && wName && !isH('h|on|weevi|' + hk) && weeviButton(b, o.name, 'on', hk)) {
        var k2 = totersItems(o.name, b).filter(function (x) { return !x.mod; }).map(wItemState)
          .concat(weeviOpts(o.name, b).map(function (x) { return wOptState(x.name); }))
          .filter(function (s) { return s === 1 || s === 0; });
        if (k2.length && k2.every(function (s) { return s === 1; })) marks.push('h|on|weevi|' + hk);
      }
      // an item still 86 because of another ingredient is not "on" yet
      function offTFor(o2) { return totersItems(o2.name, b).some(function (it) { return offT[key(label(it))] && tState(it) === 0; }); }
    });

    // 3) OFF, but no 86 explains it (linked items only; modifiers of today's ingredients)
    var seen = {};
    var ings = L.ingredients || {};
    var todayMods = {};
    b.out.concat(b.back).forEach(function (o) { totersItems(o.name, b).forEach(function (it) { if (it.mod) todayMods[key(label(it))] = it; }); });
    var linked = [];
    Object.keys(ings).forEach(function (k) {
      totersItems(ings[k].ingredient || k, b).forEach(function (it) { if (!it.mod && !seen[key(it.name)]) { seen[key(it.name)] = 1; linked.push(it); } });
    });
    Object.keys(todayMods).forEach(function (k) { linked.push(todayMods[k]); });
    if (btSplit) linked = linked.filter(function (it) { return !notThisPage(itemIsBakery(it.name, b)); });
    var tOff = linked.filter(function (it) { return tState(it) === 0 && !offT[key(label(it))]; });
    tOff.forEach(function (it) {
      out.push({ id: chkId(['off', 'toters', b.name, label(it)]), kind: 'stillOff', sys: 'Toters', branch: b.name,
        item: it.name, mod: it.mod || null, cat: it.cat || '', what: [label(it)] });
    });
    if (W && W.ok && wName) {
      linked.filter(function (it) { return !it.mod && !offW[key(it.name)] && wItemState(it) === 0; }).forEach(function (it) {
        out.push({ id: chkId(['off', 'weevi', b.name, it.name]), kind: 'stillOff', sys: 'Weevi', branch: b.name,
          item: it.name, weevi: [].concat(names[it.name] || it.name), what: [it.name] });
      });
      var wo = {};
      Object.keys(ings).forEach(function (k) { (ings[k].wopts || []).forEach(function (n) { wo[key(n)] = n; }); });
      Object.keys(wo).forEach(function (k) {
        if (offWo[k] || wOptState(wo[k]) !== 0) return;
        if (btSplit && PAGE_KEY === 'btb') return;             // options belong to the items page
        out.push({ id: chkId(['off', 'weevi', b.name, 'opt', wo[k]]), kind: 'stillOff', sys: 'Weevi', branch: b.name,
          item: wo[k], opt: true, what: [wo[k] + ' (option)'] });
      });
    }
  }

  /* 4.41.0 MENU DRIFT: the item check already reads every item of each Toters store and every Weevi product.
     Compared with the links of this brand:
       missing  = a link points to an item that is not on the menu any more (renamed / deleted): an 86 would
                  never turn it off. Shown in red.
       unlinked = on the menu, but no ingredient links to it (BT: not in its item list). Shown for information.
     Hidden-on-purpose Toters items and unpublished Weevi products are never counted. */
  /* 4.42.1 menu drift, tested on the real menus (Dec 12):
     - names equal apart from punctuation / case count as the same (exactly like the Weevi matcher)
     - a linked name missing from a menu is a warning only when the menu has a near twin (renamed?), shown
       with its suggestion: "Mini Marron Bûche → Mini Bûche Marron", "Margherita Pizza → Marguerita Pizza"
     - Toters: a linked item with no twin was removed from the menu (warning)
     - Weevi: a linked item with no twin is simply not sold on Weevi (RD links hold Toters-only items): info only */
  function dLoose(s) {   // exactly how the Weevi / Toters matchers compare names (weevi.js key)
    return norm(s).toLowerCase().replace(/[‘’ʼ`´]/g, "'").replace(/'n'/g, ' n ').replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function dTkey(s) {    // how the Toters checklist compares names (toters.js key): quotes and emoji only
    return norm(String(s == null ? '' : s).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, '')).replace(/[\u2018\u2019\u02BC`´]/g, "'").toLowerCase();
  }
  function dTokens(s) { return key(s).replace(/&/g, ' and ').replace(/[^a-z0-9à-ÿ]+/g, ' ').trim().split(' ').filter(Boolean).sort().join(' '); }
  function dLev(a, b) {
    var m = a.length, n = b.length; if (!m || !n) return m + n; if (Math.abs(m - n) > 3) return 99;
    var p = [], i, j; for (j = 0; j <= n; j++) p[j] = j;
    for (i = 1; i <= m; i++) { var c = [i]; for (j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
    return p[n];
  }
  function dTwin(name, menuNames) {        // the menu name that is probably the same item, or null
    var l = dLoose(name), t = dTokens(name), best = null, bd = 99;
    for (var i = 0; i < menuNames.length; i++) {
      var m = menuNames[i];
      if (dTokens(m) === t) return m;
      var d = dLev(l, dLoose(m)); if (d < bd) { bd = d; best = m; }
    }
    return bd <= Math.max(1, Math.floor(l.length * 0.12)) ? best : null;
  }
  function menuDrift(T, W) {
    var b0 = branches.filter(function (b) { return !!totersStore(b) || !!weeviCfg(b); })[0];
    if (!b0) return null;
    var L = linksFor(b0), ings = L.ingredients || {}, Wcfg = weeviCfg(b0), names = (Wcfg && Wcfg.names) || {}, bt = brandOf(b0) === 'bt';
    var linked = {}, linkedW = {}, wopts = {};
    function addItem(n) { n = norm(n); if (!n) return; linked[key(n)] = n; [].concat(names[n] || n).forEach(function (w) { if (norm(w)) linkedW[key(w)] = norm(w); }); }
    if (bt) (L.totersItems || []).forEach(function (t) { if (t && t.name) addItem(t.name); });
    else Object.keys(ings).forEach(function (k) {
      var m = ings[k] || {};
      (m.items || []).forEach(function (x) { if (x && x.name) addItem(x.name); });
      (m.wopts || []).forEach(function (n) { if (norm(n)) wopts[key(n)] = norm(n); });
    });
    if (!Object.keys(linked).length) return null;
    var out = { at: Date.now(), brand: brandOf(b0), v: 2 };
    function fits(k, set, looseSet, meal, f) {
      if (set[k]) return true;
      var l = (f || dLoose)(k); if (looseSet[l]) return true;
      return !!meal && !!(set[k + ' meal'] || set[k + ' burger meal'] || looseSet[l + ' meal'] || looseSet[l + ' burger meal']);
    }
    function looseOf(set, f) { var o = {}; Object.keys(set).forEach(function (k) { o[(f || dLoose)(k)] = 1; }); return o; }
    if (T && T.stores && Object.keys(T.stores).length) {
      var all = {}, menu = {};
      Object.keys(T.stores).forEach(function (sid) { var it = (T.stores[sid] && T.stores[sid].items) || {}; Object.keys(it).forEach(function (n) { all[key(n)] = n; if (it[n] !== -1) menu[key(n)] = n; }); });
      var allL = looseOf(all, dTkey), linkedL = looseOf(linked, dTkey), allNames = Object.keys(all).map(function (k) { return all[k]; });
      var miss = [], fix = [];
      Object.keys(linked).forEach(function (k) {
        if (fits(k, all, allL, false, dTkey)) return;
        var tw = dTwin(linked[k], allNames);
        miss.push(linked[k]); fix.push(linked[k] + (tw ? ' → ' + tw : ' (not on the menu any more)'));
      });
      var unl = Object.keys(menu).filter(function (k) { return !fits(k, linked, linkedL, false, dTkey); }).map(function (k) { return menu[k]; }).sort();
      out.toters = { stores: Object.keys(T.stores).length, nMenu: Object.keys(menu).length, nMissing: miss.length, missing: fix.sort().slice(0, 40), nUnlinked: unl.length, unlinked: unl.slice(0, 80) };
    }
    if (W && W.products && Wcfg && String(W.api || '').replace(/\/+$/, '') === String(Wcfg.api || '').replace(/\/+$/, '')) {
      var pL = looseOf(W.products), pNames = Object.keys(W.products), lwL = looseOf(linkedW);
      var ren = [], notW = 0;
      Object.keys(linkedW).forEach(function (k) {
        if (fits(k, W.products, pL, true)) return;
        var tw = dTwin(linkedW[k], pNames);
        if (tw) ren.push(linkedW[k] + ' → ' + tw); else notW++;
      });
      var unlW = Object.keys(W.products).filter(function (k) { var base = k.replace(/ (burger )?meal$/, ''); return !fits(k, linkedW, lwL) && !(base !== k && fits(base, linkedW, lwL)); }).sort();
      var renO = [], oNames = W.options ? Object.keys(W.options) : [], oL = W.options ? looseOf(W.options) : {};
      if (W.options) Object.keys(wopts).forEach(function (k) {
        if (fits(k, W.options, oL)) return;
        var tw = dTwin(wopts[k], oNames);
        renO.push(wopts[k] + (tw ? ' → ' + tw : ' (not in Weevi)'));
      });
      out.weevi = { nMenu: Object.keys(W.products).length, nMissing: ren.length, missing: ren.sort().slice(0, 40), nNotSold: notW,
        nUnlinked: unlW.length, unlinked: unlW.slice(0, 80), nMissingOpts: renO.length, missingOpts: renO.sort().slice(0, 30) };
    }
    return out.toters || out.weevi ? out : null;
  }
  function chkSet(c) {
    CHK = c; store('bxv-chk-last', c);
    try { var o = {}; o['bxv-check|' + PAGE_KEY] = c; chrome.storage.local.set(o); } catch (e) {}
  }
  function runCheck(why) {
    if (checkBusy || !extOk || !canAct() || !ME.listed || !branches.length || !TL || !TL.branches) return;
    oldTick();
    var req = checkRequest();
    if (!req.toters.stores.length && !req.weevi) return;
    checkBusy = true; paintCheck();
    var started = Date.now();
    try {
      chrome.runtime.sendMessage({ type: 'checkRun', toters: req.toters, weevi: req.weevi }, function (r) {
        checkBusy = false;
        if (chrome.runtime.lastError || !r) { paintCheck(); return; }
        var T = r.toters && r.toters.ok ? r.toters : null, W = r.weevi && r.weevi.ok ? r.weevi : null;
        var list = [], marks = [];
        if (T || W) branches.forEach(function (b) { try { compareBranch(b, T, W, list, marks); } catch (e) { /* bad link data */ } });
        if (marks.length) {
          var o = {}; marks.forEach(function (k) { o[k] = Date.now(); });
          try { chrome.storage.local.set(o); } catch (e) {}
        }
        function side(x, wanted) {
          if (!wanted) return { ok: false, why: 'not used' };
          return x ? (x.ok ? { ok: true, failed: x.failed || [], partial: Array.isArray(x.partial) ? x.partial.slice(0, 10) : [] } : { ok: false, why: x.notOpen ? 'tab not open' : x.why || 'no answer' }) : { ok: false, why: 'no answer' };
        }
        var drift = null; try { drift = menuDrift(T, W); } catch (e) { drift = null; }
        chkSet({ at: started, by: ME.code, list: list, auto: marks.length, drift: drift,
          toters: side(r.toters, req.toters.stores.length), weevi: side(r.weevi, !!req.weevi) });
        draw(); alertChecks();
      });
    } catch (e) { checkBusy = false; }
  }
  // One PC reads, the others use its result: the newest result (here or shared) wins.
  function newestCheck() {
    var r = REMOTE.check && REMOTE.check[PAGE_KEY];
    if (r && r.at && (!CHK || r.at > CHK.at) && Array.isArray(r.list)) { CHK = r; store('bxv-chk-last', r); try { draw(); } catch (e) {} alertChecks(); }
  }
  function checkTick() {
    newestCheck();
    if (!canAct() || !ME.listed || !realAuto()) return;
    // 4.62.6: the timed check runs only on the brand's auto PC (the one with Toters / Weevi open). A leader PC without a
    // Toters tab used to run it too, and its "Toters: tab not open" replaced the auto PC's good result in Health (Dec 20, RD).
    // "Check now" still works on any responsible PC.
    if (nightlyBrands().indexOf(PAGE_BRAND || 'rd') < 0) return;
    var last = CHK ? CHK.at : 0;
    // a small delay per PC so two PCs do not read at the same moment
    var spread = 0; for (var i = 0; i < (ME.code || '').length; i++) spread = (spread * 31 + ME.code.charCodeAt(i)) % 90000;
    if ((checkSoon && Date.now() >= checkSoon) || Date.now() - last >= CHECK_EVERY + spread) { checkSoon = 0; runCheck('timer'); }
  }
  // New problems: one pop-up (it stays), then nothing more for the same problem today
  function alertChecks() {
    var list = chkList(), fresh = list.filter(function (c) { return !chkAlerted[c.id]; });
    var cut = Date.now() - 24 * 3600000;
    Object.keys(chkAlerted).forEach(function (k) { if (chkAlerted[k] < cut) delete chkAlerted[k]; });
    if (!fresh.length) { store('bxv-chk-alerted', chkAlerted); return; }
    fresh.forEach(function (c) { chkAlerted[c.id] = Date.now(); });
    store('bxv-chk-alerted', chkAlerted);
    if (!ui.popups) return;
    var one = fresh[0];
    toBackground({ type: 'notify', kind: 'check', sticky: true, test: false, page: PAGE_KEY, hks: fresh.map(function (c) { return 'chk:' + c.id; }),
      title: fresh.length === 1 ? nTitle(one.kind === 'stillOff' ? 'OFF but not 86' : 'Still ON', one.branch) : nTitle(fresh.length + ' Toters / Weevi problems', ''),
      message: fresh.slice(0, 2).map(function (c) { return chkText(c, fresh.length > 1); }).join('\n') + (fresh.length > 2 ? '\n+ ' + (fresh.length - 2) + ' more' : '') +
        (fresh.some(function (c) { return c.kind === 'stillOff' && chkAutoBrand(c); }) ? '\nAuto turns it back ON in 5 min. OFF on purpose? Press ✓ OK on the briefing.' : '') });
  }
  function chkText(c, withBranch) {
    var w = c.what.slice(0, 2).join(', ') + (c.what.length > 2 ? ' +' + (c.what.length - 2) : '');
    return (withBranch ? c.branch + ': ' : '') + (c.kind === 'stillOff' ? w + ' · OFF in ' + c.sys + ', not 86' : c.ing + ' · still ON in ' + c.sys + ' (' + w + ')');
  }
  // The brand's auto PC fixes it by itself (see fixJob): a short note on the To do chip and the pop-up
  function chkAutoBrand(c) { var b = branchByName(c.branch); return !!(b && linksFor(b).autoRun === true); }
  function chkAutoNote(c) {
    if (!chkAutoBrand(c)) return '';
    if (c.kind === 'stillOn') return ' · 🤖 auto turns it OFF';
    var left = CHK ? Math.ceil((CHK.at + (FIX_WAIT_ON || 300000) + 60000 - Date.now()) / 60000) : 0;
    return left > 0 ? ' · 🤖 auto turns it ON in ~' + left + ' min (✓ OK = leave it)' : ' · 🤖 auto turns it ON';
  }
  // Fix buttons: turn the one item back on, or turn the 86 off again
  function chkFix(c) {
    var b = branchByName(c.branch);
    if (!b) return;
    checkSoon = Date.now() + 3 * 60000;                     // read again a few minutes later
    if (c.kind === 'stillOn') {
      var hk = c.hk || '';
      var btnX = c.sys === 'Toters' ? totersButton(b, c.ing, 'off', hk) : weeviButton(b, c.ing, 'off', hk);
      if (btnX) btnX.click();
      return;
    }
    var hkc = 'chk|' + c.id;
    if (c.sys === 'Toters') {
      var st = totersStore(b);
      if (!st) return;
      var it = { name: c.item };
      if (c.cat) it.cat = c.cat;
      if (c.mod) it.mod = c.mod;
      toBackground({ type: 'openToters', task: { auto: autoOf(b), mode: 'on', branch: b.name, what: c.item, hk: hkc, withWeevi: false,
        storeId: st.storeId, storeName: st.storeName, items: [it] } });
    } else {
      var W = weeviCfg(b), br = W && W.branches[baseKey(b.name)];
      if (!br) return;
      toBackground({ type: 'openWeevi', task: { auto: autoOf(b), mode: 'on', branch: b.name, what: c.item, hk: hkc, branchId: br.branchId,
        branchName: br.branchName, api: W.api, brand: W.brand,
        items: c.opt ? [] : [{ name: c.item, weevi: c.weevi || [c.item] }], opts: c.opt ? [{ name: c.item, weevi: [c.item] }] : [] } });
    }
  }
  function chkOk(c) {
    var o = {}; o['h|ok|chk|' + c.id] = Date.now();
    try { chrome.storage.local.set(o); } catch (e) {}
    HANDLED['h|ok|chk|' + c.id] = Date.now(); draw();
  }
  function checkAgo() {
    if (!CHK) return 'not checked yet';
    var m = Math.round((Date.now() - CHK.at) / 60000);
    return 'checked ' + (m < 1 ? 'just now' : m + ' min ago');
  }
  var chkLine, chkNowBtn;                                 // set by the settings panel (built earlier)
  function paintCheck() {
    if (!chkLine) return;
    var show = canAct() && ME.listed;
    chkLine.parentNode.hidden = !show;
    if (!show) return;
    var t = CHK && CHK.toters, w = CHK && CHK.weevi;
    function part(name, x) { return !x ? '' : name + ': ' + (x.ok ? (x.failed && x.failed.length ? 'some stores not read (' + x.failed.join(', ') + ')' : 'OK') : x.why === 'not used' ? '-' : x.why); }
    chkLine.textContent = checkBusy ? 'Checking now…' : (CHK ? 'Last ' + checkAgo() + '. ' + [part('Toters', t), part('Weevi', w)].filter(Boolean).join(' · ') + '.' : 'Not checked yet.');
    chkNowBtn.disabled = checkBusy;
  }

  /* ---- Open in Toters ----
     Branch -> Toters store and ingredient -> Toters items / modifiers come from
     toters-links.json. The Toters helper prepares each change: the agent presses
     Confirm for items; modifiers are confirmed automatically after every check. */
  // Toters links come from toters-links.json (through the background), checked every minute
  var TL = { branches: {}, ingredients: {}, updated: '', enabled: false }, TL_SIG = '';
  function loadLinks(force) {
    if (!extOk) return;
    try {
      chrome.runtime.sendMessage({ type: 'getLinks', force: !!force }, function (d) {
        if (chrome.runtime.lastError || !d || !d.branches || !d.ingredients) return;
        // 4.42.8: the whole answer decides (before: a few fields only, so a changed normal time, zone, linked time
        // or auto PC was missed until "updated" changed)
        var sig = JSON.stringify(d);
        if (sig === TL_SIG && Object.keys(TL.ingredients).length) return;
        TL_SIG = sig;
        TL = d; ING_INDEX = {};
        try { draw(); } catch (e) {}
        refreshMe();                                     // the responsible list may have changed
      });
    } catch (e) { /* extension reloading */ }
  }
  // This PC's code and role; the shared state of the responsible PCs; this PC's sync page status
  function refreshMe() {
    if (!extOk) return;
    try {
      chrome.runtime.sendMessage({ type: 'whoAmI' }, function (r) {
        if (chrome.runtime.lastError || !r || !r.code) return;
        var changed = r.responsible !== ME.responsible || r.sharing !== ME.sharing || r.code !== ME.code || !!r.autoRun !== !!ME.autoRun || (r.autoBrands || []).join() !== (ME.autoBrands || []).join();
        ME = r;
        store('bxv-me', { code: r.code, responsible: r.responsible, listed: r.listed, sharing: r.sharing, list: r.list || [] });
        paintMe();
        if (changed) { try { draw(); } catch (e) {} pullRemote(); }
      });
    } catch (e) { /* extension reloading */ }
  }
  function pullRemote() {
    if (!extOk || !ME.sharing) { if (Object.keys(REMOTE.h).length || Object.keys(REMOTE.ack).length) { REMOTE = { h: {}, ack: {}, pcs: {} }; try { draw(); } catch (e) {} } return; }
    try {
      chrome.runtime.sendMessage({ type: 'syncPull' }, function (r) {
        if (chrome.runtime.lastError || !r || !r.h) return;
        var was = JSON.stringify([REMOTE.h, REMOTE.ack]);
        REMOTE = { h: r.h, ack: r.ack || {}, pcs: r.pcs || {}, check: r.check || null, times: r.times || {}, reqs: r.reqs || {} };
        newestCheck();
        if (JSON.stringify([REMOTE.h, REMOTE.ack]) !== was) { try { draw(); } catch (e) {} }
        paintMe();
      });
    } catch (e) { /* extension reloading */ }
  }
  function loadSyncStatus() {
    try {
      chrome.storage.local.get(['bxv-sync-status'], function (r) {
        var st = r && r['bxv-sync-status'];
        SYNC = st && typeof st === 'object' ? st : { state: '', at: 0, text: '' };
        paintMe();
      });
    } catch (e) {}
  }
  try {
    chrome.storage.onChanged.addListener(function (ch, area) { if (area === 'local' && ch['bxv-sync-status']) loadSyncStatus(); });
  } catch (e) {}
  function syncIsOn() { return SYNC.state === 'on' && Date.now() - (SYNC.at || 0) < 95000; }   // the page saves every 30 s
  function paintMe() {
    var showPill = ME.sharing && ME.listed;
    syncPill.hidden = !showPill;
    if (showPill) {
      var on = syncIsOn();
      syncPill.className = 'bxv-sync ' + (on ? 'bxv-sync-on' : 'bxv-sync-off');
      syncPill.textContent = on ? 'Sync on' : 'Sync off · open';
      syncPill.title = on ? 'This PC shares what it turns off / on with all PCs' :
        'This PC is NOT sharing: the other PCs do not see what you turn off / on. Click to open the sync page.';
    }
    if (!pcCode) return;
    pcCode.textContent = ME.code || '…';
    var others = Object.keys(REMOTE.pcs || {}).map(function (c) {
      var p = REMOTE.pcs[c], age = p.updated ? Math.round((Date.now() - p.updated) / 60000) : null;
      return (p.name || c) + (p.missing || age == null ? ' (not shared yet)' : age > 2 ? ' (last seen ' + age + ' min ago)' : ' (online)');
    });
    pcRole.textContent = !ME.sharing ? 'Sharing between PCs is not set up: every PC has the buttons.' :
      ME.listed ? 'Responsible: this PC has the Toters / Weevi buttons and the alarms. Sync: ' + (syncIsOn() ? 'on.' : 'OFF (open the sync page).') +
        (others.length ? ' Other responsible PCs: ' + others.join(', ') + '.' : '') :
      'Not responsible: this PC only shows the briefing. Responsible PCs: ' + ME.list.map(function (x) { return x.name || x.code; }).join(', ') + '.';
    pcCode.title = pcRole.textContent;                   // hover the code to see the role and the other PCs
    pcSyncBtn.hidden = !(ME.sharing && ME.listed);
    paintCheck();
  }

  // Each brand has its own links: Roadster at the top of the file, Deek Duke (and later
  // Bartartine) under "brands". "RD Jounieh" and "DD Jounieh" never mix.
  // Each brand has its own briefing page: 1112 Roadster, 1113 Deek Duke, 1114 Bartartine items,
  // 1115 Bartartine bakery & pastry. The page decides the brand; the name ("DD …", "BT …") is the fallback.
  // PAGE_BRAND / PAGE_KEY are set at the top of this file (4.42.8: they were set here, after the settings panel
  // had already been built with "RD" in its texts on the DD / BT pages)
  function brandOf(b) {
    if (PAGE_BRAND) return PAGE_BRAND;
    var n = key(b.name || b); return /^dd\b/.test(n) ? 'dd' : /^bt\b/.test(n) ? 'bt' : 'rd';
  }
  function linksFor(b) {
    var br = brandOf(b);
    if (br === 'rd') return TL;
    var x = TL.brands && TL.brands[br];
    return x && x.branches && x.ingredients ? x : { branches: {}, ingredients: {}, enabled: false };
  }
  function totersStore(b) { var s = linksFor(b).branches[baseKey(b.name)]; return s && s.storeId ? s : null; }
  // Find the ingredient even when the branch writes it a bit differently:
  // "Hazelnut" / "Hazelnuts", "black rice" / "Black Rice", "Wings (all)".
  function sing(w) { return w.replace(/(ies)$/, 'y').replace(/([^s])s$/, '$1'); }
  function ingKey(s) { s = String(s == null ? '' : s); try { s = s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) {} return key(s).replace(/[\u2018\u2019`´]/g, "'").replace(/[^a-z0-9' ]+/g, ' ').replace(/\s+/g, ' ').trim().split(' ').map(sing).join(' '); }
  var ING_INDEX = {};                                    // one index per brand
  function findIngredient(what, b) {
    var L = linksFor(b), brand = brandOf(b), ings = L.ingredients || {};
    if (ings[key(what)]) return ings[key(what)];
    if (!ING_INDEX[brand]) {
      ING_INDEX[brand] = {};
      Object.keys(ings).forEach(function (k) { ING_INDEX[brand][ingKey(k)] = ings[k]; });
    }
    var IDX = ING_INDEX[brand];
    var w = ingKey(what);
    if (IDX[w]) return IDX[w];
    // Bartartine: the text is an item name ("Kale Quinoa Celebration") -> that item only, never "Kale"
    if (directItem(what, b)) return null;
    // the briefing text STARTS with a known ingredient, followed by extra words
    // ("Brown Bun (Kaslik only)" -> Brown Bun). A name only inside the text does not
    // count: "Traditional Arabic Bread" is not "Arabic Bread".
    var hits = Object.keys(IDX).filter(function (k) { return k && (w + ' ').indexOf(k + ' ') === 0; });
    hits.sort(function (a, b) { return b.length - a.length; });
    return hits.length && (hits.length === 1 || hits[0].length > hits[1].length) ? IDX[hits[0]] : null;
  }
  // Black Barn sells Roadster + Deek Duke + pizzas; the Roadster stores only Roadster.
  // totersItems in the links file says where each item is sold ("where": RD / BB),
  // so Kaslik never searches Dukey burgers and Black Barn never searches Roadster-only items.
  function placeOf(b) { return baseKey(b.name) === 'black barn' ? 'BB' : 'RD'; }
  function soldAt(L, it, place) {
    if (!L.__where) {
      L.__where = {};
      (L.totersItems || []).forEach(function (t) {
        var w = t.where && t.where.length ? t.where : ['RD'];
        [key(t.name), key(t.name) + '|' + key(t.cat || '')].forEach(function (k) { (L.__where[k] = L.__where[k] || []).push(w); });
      });
    }
    var lists = L.__where[it.cat ? key(it.name) + '|' + key(it.cat) : key(it.name)];
    if (!lists) return true;                          // not in the list: keep it
    return lists.some(function (w) { return w.indexOf(place) >= 0; });
  }
  // Items + modifiers linked to the ingredient. A modifier is an option inside an
  // item's add-ons, e.g. { item: "Beef Burger", cat: "Kid's Specials", group: "Choose Beverage", option: "Orange Juice" }.
  // Bartartine branches usually write the item itself ("Kale Quinoa Celebration"), not the
  // ingredient: an exact Toters item name of the brand counts as a link to that one item.
  function itemKey(s) { return ingKey(String(s || '').replace(/\[\s*half\s*\]/i, '').replace(/^\s*half\s+/i, '')) + (/\bhalf\b/i.test(String(s || '')) ? '#half' : ''); }
  function directItem(what, b) {
    if (brandOf(b) !== 'bt') return null;
    var L = linksFor(b), want = itemKey(what);
    if (!want || !L.totersItems) return null;
    if (!L.__itemIdx) {
      var idx = {};
      L.totersItems.forEach(function (t) { var k = itemKey(t.name); if (k && !idx[k]) idx[k] = t; });
      try { Object.defineProperty(L, '__itemIdx', { value: idx, enumerable: false }); } catch (e) { L.__itemIdx = idx; }
    }
    return L.__itemIdx[want] || L.__itemIdx[want.replace(/^sourdough /, '')] || L.__itemIdx['sourdough ' + want] || null;
  }
  // Bartartine bakery & pastry: done on the bakery page (:1115), so the items page (:1114)
  // leaves them out of its To do bar and reminders.
  var BAKERY_CATS = { 'our bread': 1, 'our viennoiseries': 1, 'project sweet stuff': 1, 'christmas specialties': 1, 'galette des rois': 1 };
  function bakeryOnItemsPage(what, b) {
    if (PAGE_KEY !== 'bt' || brandOf(b) !== 'bt') return false;
    var m = findIngredient(what, b);
    if (m) return m.section === 'bakery';
    var t = directItem(what, b);
    return !!(t && BAKERY_CATS[key(t.cat || '')]);
  }
  // The two Bartartine pages split the work: :1114 judges the items, :1115 bakery & pastry.
  function itemIsBakery(name, b) {
    var L = linksFor(b), k = key(name);
    var t = (L.totersItems || []).filter(function (x) { return key(x.name) === k; })[0];
    return !!(t && BAKERY_CATS[key(t.cat || '')]);
  }
  function notThisPage(isBakery) { return (PAGE_KEY === 'bt' && isBakery) || (PAGE_KEY === 'btb' && !isBakery); }
  function ingOnOtherPage(what, b) {
    if (brandOf(b) !== 'bt' || (PAGE_KEY !== 'bt' && PAGE_KEY !== 'btb')) return false;
    var m = findIngredient(what, b);
    if (m) return notThisPage(m.section === 'bakery');
    var t = directItem(what, b);
    return t ? notThisPage(!!BAKERY_CATS[key(t.cat || '')]) : false;
  }
  function totersItems(what, b) {
    var m = findIngredient(what, b);
    if (!m) { var d = directItem(what, b); return d ? [d.cat ? { name: d.name, cat: d.cat } : { name: d.name }] : []; }
    var list = (m.items || []).map(function (x) { return x.cat ? { name: x.name, cat: x.cat } : { name: x.name }; });
    (m.mods || []).forEach(function (x) {
      if (!x || !x.item || !x.group || !x.option) return;
      var it = { name: x.item, mod: { group: x.group, option: x.option } };
      if (x.cat) it.cat = x.cat;
      list.push(it);
    });
    if (brandOf(b) === 'rd') {
      var L = linksFor(b), place = placeOf(b);
      list = list.filter(function (x) { return soldAt(L, x, place); });
    }
    return list;
  }
  // Weevi options (shared, one per branch): their own list in the links file ("wopts"),
  // because Weevi names options differently from Toters (e.g. "Send Blue Cheese").
  function weeviOpts(what, b) {
    var m = findIngredient(what, b), seen = {}, out = [];
    ((m && m.wopts) || []).forEach(function (n) {
      n = String(n || '').trim();
      if (!n || seen[key(n)]) return;
      seen[key(n)] = 1;
      out.push({ name: n, weevi: [n] });
    });
    return out;
  }
  // "Both": prepare Weevi and Toters together (Weevi first, Toters last so its tab is in front)
  var withWeeviNext = false;
  // Which buttons still have work: both, or only the side that is left
  function sidesToRun(tb, wb, missing) {
    var run = [];
    if (tb && (!missing.length || missing.indexOf('Toters') >= 0)) run.push(tb);
    if (wb && (!missing.length || missing.indexOf('Weevi') >= 0)) run.push(wb);
    return run;
  }
  function runSides(run, tb) {
    if (!run.length) return;
    if (run.length === 2) { run[1].click(); setTimeout(function () { withWeeviNext = true; tb.click(); }, 700); }
    else run[0].click();
  }
  // One clear action per row: "Turn off" / "Turn on" runs Toters and Weevi together
  // (or only the side still left). The single-system buttons sit behind "⋯".
  function actionBar(tb, wb, mode, what, st, stat, extra) {
    var bar = el('div', 'bxv-acts');
    if (stat) bar.appendChild(stat);
    bar.appendChild(el('span', 'bxv-acts-gap'));
    var missing = (st && st.missing) || [];
    var run = sidesToRun(tb, wb, missing);
    if ((tb || wb) && !(st && st.done)) {
      var word = mode === 'off' ? 'Turn off' : 'Turn on';
      var only = run.length === 1 ? (run[0] === tb ? ' · Toters' : ' · Weevi') : '';
      var main = btn('bxv-main bxv-main-' + mode, word + only + ' ↗',
        word + ' ' + what + ' in ' + run.map(function (x) { return x.textContent.replace(' ↗', ''); }).join(' and ') + ' (items to change). Press ⋯ for only one of them.');
      main.addEventListener('click', function () { runSides(run, tb); });
      bar.appendChild(main);
    }
    if (tb || wb) {
      var moreBox = el('div', 'bxv-more');
      if (tb) moreBox.appendChild(tb);
      if (wb) moreBox.appendChild(wb);
      var more = btn('bxv-more-btn', '⋯', 'Only Toters or only Weevi');
      more.setAttribute('aria-expanded', 'false');
      more.addEventListener('click', function () {
        var open = !bar.classList.contains('bxv-acts-open');
        bar.classList.toggle('bxv-acts-open', open);
        more.setAttribute('aria-expanded', open ? 'true' : 'false');
      });
      bar.appendChild(more);
      if (extra) bar.appendChild(extra);
      bar.appendChild(moreBox);
    } else if (extra) bar.appendChild(extra);
    return bar.childNodes.length > 1 ? bar : null;
  }
  // Back in stock, but another ingredient of the same item is STILL 86 at this branch
  // (e.g. Protein Bun back, Double Crunch Portion still out): what the other 86 needs off
  // stays off. It is turned on when that last ingredient comes back.
  // The two Bartartine pages (items :1114, bakery :1115) share their current 86 lists,
  // so an 86 posted on one page also holds shared items on the other.
  var OTHER_OUT = {}, outSig = null, outAt = 0;
  var OTHER_PAGE = { bt: 'btb', btb: 'bt' }[PAGE_KEY] || null;
  function branchOutKey(b) { return baseKey(b.name); }
  function publishOut() {
    if (!OTHER_PAGE || !extOk) return;
    var m = {};
    branches.forEach(function (b) { if (b.out.length) m[branchOutKey(b)] = b.out.map(function (o) { return o.name; }); });
    var sig = JSON.stringify(m);
    if (sig === outSig && Date.now() - outAt < 120000) return;     // refreshed every 2 min: a closed page goes stale
    outSig = sig; outAt = Date.now();
    var o = {}; o['bxv-out|' + PAGE_KEY] = { at: outAt, b: m };
    try { chrome.storage.local.set(o); } catch (e) {}
  }
  function loadOtherOut(v) { OTHER_OUT = v && typeof v === 'object' && v.b ? v : {}; }
  if (OTHER_PAGE) {
    try {
      chrome.storage.local.get('bxv-out|' + OTHER_PAGE, function (r) { loadOtherOut(r && r['bxv-out|' + OTHER_PAGE]); try { draw(); } catch (e) {} });
      chrome.storage.onChanged.addListener(function (ch, area) {
        if (area === 'local' && ch['bxv-out|' + OTHER_PAGE]) { loadOtherOut(ch['bxv-out|' + OTHER_PAGE].newValue); try { draw(); } catch (e) {} }
      });
    } catch (e) {}
  }
  function stillOutHere(b) {
    var list = b.out.map(function (o) { return o.name; });
    if (OTHER_PAGE && OTHER_OUT.b && Date.now() - (OTHER_OUT.at || 0) < 6 * 60000) {
      (OTHER_OUT.b[branchOutKey(b)] || []).forEach(function (n) { if (list.indexOf(n) < 0) list.push(n); });
    }
    return list;
  }
  function heldOff(b, what) {
    var me = key(what), t = {}, wi = {}, wo = {};
    stillOutHere(b).map(function (n) { return { name: n }; }).forEach(function (o) {
      if (key(o.name) === me) return;
      totersItems(o.name, b).forEach(function (it) {
        var k = it.mod ? key(it.name) + '|' + key(it.mod.group) + '|' + key(it.mod.option) : key(it.name);
        if (!t[k]) t[k] = o.name;
        if (!it.mod && !wi[key(it.name)]) wi[key(it.name)] = o.name;
      });
      weeviOpts(o.name, b).forEach(function (x) { if (!wo[key(x.name)]) wo[key(x.name)] = o.name; });
    });
    return { toters: t, weeviItems: wi, weeviOpts: wo };
  }
  function totersHeldBy(h, it) {
    if (!it.mod) return h.toters[key(it.name)] || null;
    return h.toters[key(it.name) + '|' + key(it.mod.group) + '|' + key(it.mod.option)] || h.toters[key(it.name)] || null;
  }
  // which ingredients still 86 keep part of this back-in-stock item off (for the note on the row)
  function heldNote(b, what) {
    var h = heldOff(b, what), by = {}, n = 0;
    totersItems(what, b).forEach(function (it) { var x = totersHeldBy(h, it); if (x) { by[x] = 1; n++; } });
    weeviOpts(what, b).forEach(function (o) { var x = h.weeviOpts[key(o.name)]; if (x) { by[x] = 1; n++; } });
    return n ? { n: n, by: Object.keys(by) } : null;
  }
  // Automatic approve, set per brand in the editor ("auto" in the links file)
  function autoOf(b) {
    var a = linksFor(b).auto || {};
    return { totersItems: a.totersItems === true, totersMods: a.totersMods !== false, weeviItems: a.weeviItems === true, weeviOpts: a.weeviOpts !== false,
      totersDirect: a.totersDirect === true, weeviDirect: a.weeviDirect === true };          // 4.46.0 Toters fast turn-off (OFF unless switched on)
  }
  // What one row sends to Toters (null = nothing to do there)
  function totersTaskItems(b, what, mode) {
    if (linksFor(b).enabled === false) return null;   // turned off for this brand in the Toters Links Editor
    var st = totersStore(b);
    if (!st) return null;
    var items = totersItems(what, b);
    if (mode === 'on' && items.length) { var hh = heldOff(b, what); items = items.filter(function (it) { return !totersHeldBy(hh, it); }); }
    return items.length ? { st: st, items: items } : null;
  }
  function totersButton(b, what, mode, hk) {
    var tt = totersTaskItems(b, what, mode);
    if (!tt) return null;                            // not in the links file (or all still held by another 86): no Toters button
    var st = tt.st, items = tt.items;
    var label = items.length > 1 ? 'Toters (' + items.length + ')' : 'Toters';
    var t = btn('bxv-toters bxv-toters-' + mode, label + ' ↗',
      'Open ' + st.storeName + ' in Toters and search ' + items.map(function (x) { return x.mod ? x.mod.option + ' (in ' + x.name + ')' : x.name; }).join(', '));
    t.addEventListener('click', function () {
      var ww = withWeeviNext; withWeeviNext = false;
      toBackground({ type: 'openToters', task: { auto: autoOf(b), mode: mode, branch: b.name, what: what, hk: hk || '', withWeevi: ww,
        storeId: st.storeId, storeName: st.storeName, items: items } });
    });
    return t;
  }

  // Weevi set-up of the branch's brand: Roadster at the top of the links file,
  // the others in their own brand ("brands.bt.weevi"); each brand has its own Weevi.
  function weeviCfg(b) {
    var W = brandOf(b) === 'rd' ? TL.weevi : linksFor(b).weevi;
    return W && W.enabled === true && W.branches && W.api ? W : null;
  }
  // Weevi: same linked items, Weevi names from toters-links.json (weevi.names)
  // What one row sends to Weevi (null = nothing to do there)
  function weeviTaskLists(b, what, mode) {
    var W = weeviCfg(b);
    if (!W) return null;
    var br = W.branches[baseKey(b.name)];
    if (!br || !br.branchId) return null;                 // branch not on Weevi / skipped
    var names = W.names || {};
    var hw = mode === 'on' ? heldOff(b, what) : null;
    var list = totersItems(what, b).filter(function (x) { return !x.mod && !(hw && hw.weeviItems[key(x.name)]); })
      .map(function (x) { var n = names[x.name]; return { name: x.name, weevi: n ? [].concat(n) : [x.name] }; });
    var opts = weeviOpts(what, b).filter(function (x) { return !(hw && hw.weeviOpts[key(x.name)]); });
    return list.length + opts.length ? { W: W, br: br, list: list, opts: opts } : null;
  }
  // Several rows of one branch in ONE Toters task and ONE Weevi task ("Turn off all")
  function runBulk(b, mode, rows, autoRun, only) {          // only: 'T' / 'W' = that system only (auto queues)
    var T = null, Wt = null, tSeen = {}, wSeen = {}, oSeen = {};
    rows.forEach(function (r) {
      var miss = r.missing || [];
      if (only !== 'W' && (!miss.length || miss.indexOf('Toters') >= 0)) {
        var tt = totersTaskItems(b, r.o.name, mode);
        if (tt) {
          T = T || { st: tt.st, items: [], hks: [], names: [] };
          tt.items.forEach(function (it) {
            var k = key(it.name) + '|' + key(it.cat || '') + (it.mod ? '|' + key(it.mod.group) + '|' + key(it.mod.option) : '');
            if (!tSeen[k]) { tSeen[k] = 1; T.items.push(it); }
          });
          T.hks.push(r.hk); T.names.push(r.o.name);
        }
      }
      if (only !== 'T' && (!miss.length || miss.indexOf('Weevi') >= 0)) {
        var ww = weeviTaskLists(b, r.o.name, mode);
        if (ww) {
          Wt = Wt || { W: ww.W, br: ww.br, list: [], opts: [], hks: [], names: [] };
          ww.list.forEach(function (x) { if (!wSeen[key(x.name)]) { wSeen[key(x.name)] = 1; Wt.list.push(x); } });
          ww.opts.forEach(function (x) { if (!oSeen[key(x.name)]) { oSeen[key(x.name)] = 1; Wt.opts.push(x); } });
          Wt.hks.push(r.hk); Wt.names.push(r.o.name);
        }
      }
    });
    sendBulk(b, mode, T, Wt, autoRun);
    return !!(T || Wt);
  }
  // One Toters task (T: st, items, hks, names) and one Weevi task (Wt: W, br, list, opts, hks, names) for one branch
  function sendBulk(b, mode, T, Wt, autoRun) {
    function label(n) { var t = n.join(', '); return t.length > 110 ? n.length + ' items: ' + t.slice(0, 90) + '…' : t; }
    var AU = autoRun ? { totersItems: true, totersMods: true, weeviItems: true, weeviOpts: true, totersDirect: autoOf(b).totersDirect, weeviDirect: autoOf(b).weeviDirect } : autoOf(b);
    if (Wt) toBackground({ type: 'openWeevi', task: { auto: AU, quiet: !!autoRun, mode: mode, branch: b.name, what: label(Wt.names), hk: Wt.hks[0], hks: Wt.hks,
      branchId: Wt.br.branchId, branchName: Wt.br.branchName, api: Wt.W.api, brand: Wt.W.brand, items: Wt.list, opts: Wt.opts } });
    if (T) setTimeout(function () {
      toBackground({ type: 'openToters', task: { auto: AU, quiet: !!autoRun, mode: mode, branch: b.name, what: label(T.names), hk: T.hks[0], hks: T.hks, withWeevi: !!Wt,
        storeId: T.st.storeId, storeName: T.st.storeName, items: T.items } });
    }, Wt ? 700 : 0);
    return !!(T || Wt);
  }
  /* ---------- Automatic run: the chosen PC turns items off / on by itself ----------
     Only on the PC chosen in the editor ("autoRunPc") and only for a brand whose
     "Auto turn off / on" switch is ON. One job at a time PER SYSTEM (Toters queue and Weevi
     queue, 4.63.0), shared by all briefing tabs of this PC through a lock each. A row
     that did not finish is left to the agents (To do bar) and tried again in 20 min. */
  var AUTO_STEP_MS = 4 * 60000, AUTO_RETRY_MS = 10 * 60000;   // a failed auto job is tried again after 10 min
  var AUTO_PAGE = PAGE_KEY + '-' + Math.random().toString(36).slice(2, 8);
  var autoTried = load('bxv-autotried', {}) || {};
  var autoPill = null;
  function autoBrandOn(b) { return linksFor(b).autoRun === true && (ME.autoBrands || []).indexOf(brandOf(b)) >= 0; }
  function autoOn() { return !!(ME.autoRun && canAct() && branches.some(autoBrandOn)); }
  function paintAutoPill(text, busy) {
    if (!autoPill) { autoPill = el('div', 'bxv-autopill'); autoPill.setAttribute('role', 'status'); document.body.appendChild(autoPill); }
    autoPill.hidden = !text;
    autoPill.textContent = text || '';
    autoPill.classList.toggle('busy', !!busy);
  }
  /* 4.63.0: Toters and Weevi each have their OWN queue. Before, one lock covered both: the next branch started
     only when the last one was done on Toters AND Weevi, so a branch that needed only Weevi waited for another
     branch's (slow) Toters job. Now a Weevi job starts as soon as the Weevi tab is free, and the same for
     Toters. Each tab still does one job at a time (a second task would replace the running one). */
  var AUTO_LOCKS = { T: 'bxv-autolock-t', W: 'bxv-autolock-w' }, SYS_NAME = { T: 'Toters', W: 'Weevi' };
  /* 4.63.1: when a job's 4 min are over, the tab is asked first: still working (or waiting for an agent)
     = the job keeps its turn for 1 more min, and so on. Only a finished, stuck (8 min with nothing done)
     or closed tab frees the turn. Never longer than 45 min in all. */
  var AUTO_EXTEND_MS = 60000, AUTO_MAX_MS = 45 * 60000, SYS_TAB = { T: 'toters', W: 'weevi' };
  function askTabWork(list, cb) {
    var res = {}, left = list.length;
    if (!left) return cb(res);
    list.forEach(function (s) {
      var fin = false, end = function (v) { if (fin) return; fin = true; res[s] = v; if (--left === 0) cb(res); };
      setTimeout(function () { end(null); }, 20000);
      try { chrome.runtime.sendMessage({ type: 'tabWork', sys: SYS_TAB[s] }, function (r) { end(chrome.runtime.lastError ? null : r); }); }
      catch (e) { end(null); }
    });
  }
  function autoTick() {
    if (!extOk || !realAuto()) { if (!realAuto()) paintAutoPill(''); return; }
    oldTick();
    if (!autoOn()) { paintAutoPill(''); return; }
    var now = Date.now();
    Object.keys(autoTried).forEach(function (k) { if (autoTried[k] < now - AUTO_RETRY_MS) delete autoTried[k]; });
    var pend = { T: {}, W: {} }, jobs = { T: null, W: null };
    seen86(now);
    branches.forEach(function (b) {
      if (!autoBrandOn(b)) return;
      ['off', 'on'].forEach(function (mode) {
        var rows = pendingRows(b, mode);
        ['T', 'W'].forEach(function (s) {
          var mine = rows.filter(function (r) { return (r.missing || []).indexOf(SYS_NAME[s]) >= 0; });
          mine.forEach(function (r) { pend[s][r.hk] = 1; });
          if (jobs[s]) return;
          mine = mine.filter(function (r) { return !autoTried[mode + '|' + s + '|' + r.hk]; });
          if (mine.length) jobs[s] = { b: b, mode: mode, rows: mine, sys: s };
        });
      });
    });
    // Toters / Weevi check problems of this PC's brands: fixed when no turn off / on is waiting
    chkList().forEach(function (c) { var b = branchByName(c.branch); if (b && autoBrandOn(b)) pend[c.sys === 'Toters' ? 'T' : 'W']['chk|' + c.id] = 1; });
    var fix = fixJob(now);                                  // always: it also keeps the 5 min wait counting
    if (jobs.T || jobs.W) fix = null;
    function jobText(j) { return SYS_NAME[j.sys] + ' ' + (j.mode === 'off' ? 'turning OFF ' : 'turning ON ') + j.rows.length + ' at ' + j.b.name; }
    try {
      chrome.storage.local.get([AUTO_LOCKS.T, AUTO_LOCKS.W, 'bxv-autolock'], function (r) {
        if (chrome.runtime.lastError) return;
        var t0 = Date.now(), ask = ['T', 'W'].filter(function (s) {
          var L = r && r[AUTO_LOCKS[s]];
          return L && L.page === AUTO_PAGE && L.until <= t0 && t0 - (L.start || L.until - AUTO_STEP_MS) < AUTO_MAX_MS &&
            (L.hks || []).some(function (h) { return pend[s][h]; });
        });
        askTabWork(ask, function (work) {
        var t = Date.now(), free = {}, texts = [], old = r && r['bxv-autolock'];
        ask.forEach(function (s) {
          var L = r[AUTO_LOCKS[s]], w = work[s];
          if (!w || !w.working) { LOG('auto-turn-free', { sys: SYS_NAME[s], why: w ? w.why : 'no answer', text: L.text, min: Math.round((t - (L.start || t)) / 60000) }); return; }
          L.until = t + AUTO_EXTEND_MS;                      // still working: keep the turn
          if (!L.start) L.start = t - AUTO_STEP_MS;
          if (!L.said) { L.said = 1; LOG('auto-turn-kept', { sys: SYS_NAME[s], why: w.why, text: L.text }); }   // once per job
          var o2 = {}; o2[AUTO_LOCKS[s]] = L; chrome.storage.local.set(o2);
        });
        // the one lock of a briefing tab still on the old version (just after an update): respect it until it ends
        if (old && old.until > t) { paintAutoPill('🤖 Auto ON · busy in another briefing tab', true); return; }
        ['T', 'W'].forEach(function (s) {
          var L = r && r[AUTO_LOCKS[s]], busy = L && L.until > t;
          if (busy && L.page !== AUTO_PAGE) { texts.push(SYS_NAME[s] + ' busy in another briefing tab'); return; }
          if (busy && (L.hks || []).some(function (h) { return pend[s][h]; })) { texts.push(L.text); return; }
          if (L) chrome.storage.local.remove(AUTO_LOCKS[s]);   // finished (or too old): free it for the next branch
          free[s] = true;
        });
        if (fix) {                                          // a check fix uses both tabs: only when both are free
          if (!free.T || !free.W) { paintAutoPill('🤖 Auto ON · ' + texts.join(' · '), true); return; }
          var ftext = (fix.mode === 'off' ? 'check: turning OFF ' : 'check: turning ON ') + fix.ids.length + ' at ' + fix.b.name;
          var fo = {};
          if (fix.T) fo[AUTO_LOCKS.T] = { page: AUTO_PAGE, start: t, until: t + AUTO_STEP_MS, hks: fix.T.hks.slice(), text: ftext };
          if (fix.Wt) fo[AUTO_LOCKS.W] = { page: AUTO_PAGE, start: t, until: t + AUTO_STEP_MS, hks: fix.Wt.hks.slice(), text: ftext };
          chrome.storage.local.set(fo, function () {
            if (chrome.runtime.lastError) return;
            var day = new Date().toDateString();
            fix.ids.forEach(function (id) {
              autoTried['fix|' + id] = t;
              var f = fixLog[id] || (fixLog[id] = { first: t, n: 0, day: day });
              if (f.day !== day) { f.day = day; f.n = 0; }
              f.n++;
            });
            store('bxv-autotried', autoTried); store(FIX_KEY, fixLog);
            LOG('auto-fix', { branch: fix.b.name, mode: fix.mode, n: fix.ids.length, toters: fix.T ? fix.T.items.length : 0, weevi: fix.Wt ? fix.Wt.list.length + fix.Wt.opts.length : 0 });
            sendBulk(fix.b, fix.mode, fix.T, fix.Wt, true);
            checkSoon = Date.now() + 4 * 60000;               // read Toters / Weevi again after the fix
            paintAutoPill('🤖 Auto ON · ' + ftext, true);
          });
          return;
        }
        var go = ['T', 'W'].filter(function (s) { return free[s] && jobs[s]; });
        if (!go.length) { paintAutoPill('🤖 Auto ON · ' + (texts.length ? texts.join(' · ') : 'nothing waiting'), texts.length > 0); return; }
        var o = {};
        go.forEach(function (s) { o[AUTO_LOCKS[s]] = { page: AUTO_PAGE, start: t, until: t + AUTO_STEP_MS, hks: jobs[s].rows.map(function (x) { return x.hk; }), text: jobText(jobs[s]) }; });
        chrome.storage.local.set(o, function () {
          if (chrome.runtime.lastError) return;
          go.forEach(function (s) {
            var j = jobs[s];
            j.rows.forEach(function (x) { autoTried[j.mode + '|' + s + '|' + x.hk] = t; });
            LOG('auto-run', { branch: j.b.name, mode: j.mode, sys: SYS_NAME[s], n: j.rows.length,
              rows: j.rows.map(function (x) { return x.o.name + (x.o.time ? ' @' + x.o.time : '') + ' · ' + (x.missing || []).join('+'); }) });
            runBulk(j.b, j.mode, j.rows, true, s);
            texts.push(jobText(j));
          });
          store('bxv-autotried', autoTried);
          paintAutoPill('🤖 Auto ON · ' + texts.join(' · '), true);
        });
        });
      });
    } catch (e) { /* extension reloading */ }
  }
  /* 4.45.1: every 86 / 68 the auto PC sees is written to the step log ONCE, with what it found for it: linked to
     Toters / Weevi or not, already done, yesterday's. "It was 86 but nothing happened" can then be answered from
     the log (before, a row the extension did not recognise left no trace at all). */
  var SEEN86 = {}, seen86Day = '';
  function seen86(now) {
    if (!TL_SIG) return;                                   // links file not loaded yet: "not linked" would be wrong
    var day = new Date(now).toDateString();
    if (day !== seen86Day) { SEEN86 = {}; seen86Day = day; }
    branches.forEach(function (b) {
      if (!autoBrandOn(b)) return;
      [['off', b.out], ['on', b.back]].forEach(function (p) {
        p[1].forEach(function (o) {
          var hk = p[0] === 'off' ? hkOf(b, o) : ackKey(b, o), k = p[0] + '|' + hk;
          if (SEEN86[k]) return;
          SEEN86[k] = 1;
          var t = false, w = false;
          try { t = !!totersButton(b, o.name, p[0], hk); w = !!weeviButton(b, o.name, p[0], hk); } catch (e) {}
          var st = p[0] === 'off' ? handledState(b, o, hk, t, w) : onState(b, o);
          LOG(p[0] === 'off' ? 'row-86' : 'row-68', { branch: b.name, item: o.name, time: o.time || '', toters: t, weevi: w,
            linked: t || w, done: !!st.done, missing: (st.missing || []).join('+'), old: !!st.old,
            bakery: !!bakeryOnItemsPage(o.name, b), acked: p[0] === 'on' ? isAck(hk) : undefined });
        });
      });
    });
  }
  /* ---------- Automatic fix of the Toters / Weevi check problems (auto PC) ----------
     "still ON"  an 86 that was done but is ON again  -> turned OFF again at once.
     "OFF, not 86" an item OFF with no 86 explaining it -> turned ON after 5 min, so an agent
                 can press "✓ OK" first when it is off on purpose (OK = left alone today).
     Safety: the briefing is read again just before (a new 86 / a back in stock waiting = no fix),
     only results under 15 min old, at most 2 tries per problem a day (then the agents),
     and a branch with more than 10 items OFF-not-86 at once is left to the agents (looks wrong). */
  var FIX_KEY = 'bxv-chkfix', FIX_WAIT_ON = 5 * 60000, FIX_MAX = 2, FIX_BRANCH_MAX = 10, FIX_FRESH = 15 * 60000;
  var fixLog = load(FIX_KEY, {}) || {};                   // id -> { first: first seen, n: tries today, day }
  // c (a stillOff item) is one of the things linked to ingredient o
  function chkLinked(c, b, o) {
    if (c.sys === 'Toters') {
      var lb = key(c.mod ? c.mod.option + ' (in ' + c.item + ')' : c.item);
      return totersItems(o.name, b).some(function (it) { return key(it.mod ? it.mod.option + ' (in ' + it.name + ')' : it.name) === lb; });
    }
    if (c.opt) return weeviOpts(o.name, b).some(function (x) { return key(x.name) === key(c.item); });
    return totersItems(o.name, b).some(function (it) { return !it.mod && key(it.name) === key(c.item); });
  }
  function fixWanted(c, b) {
    if (c.kind === 'stillOn') {                              // the 86 is still on the briefing and was marked done (today's only)
      var o = b.out.filter(function (x) { return hkOf(b, x) === c.hk; })[0];
      return !!(o && !isOld86(o, c.hk) && isH('h|off|' + c.sys.toLowerCase() + '|' + c.hk));
    }
    if (stillOutHere(b).some(function (n) { return chkLinked(c, b, { name: n }); })) return false;   // 86 (here or on the other BT page): stays off
    // Bartartine: never turn ON unless the other page's 86 list is fresh (closed bakery page = unknown)
    if (OTHER_PAGE && brandOf(b) === 'bt' && !(OTHER_OUT.b && Date.now() - (OTHER_OUT.at || 0) < 6 * 60000)) return false;
    return !b.back.some(function (o) { return chkLinked(c, b, o) && !isAck(ackKey(b, o)) && !onState(b, o).done; });   // the normal turn on does it
  }
  function fixJob(now) {
    var day = new Date().toDateString(), list = chkList(), live = {}, offN = {};
    list.forEach(function (c) {
      live[c.id] = 1;
      if (c.kind === 'stillOff') { var ob = offN[key(c.branch)] = offN[key(c.branch)] || {}; ob[key(c.item)] = 1; }   // distinct items
      var f = fixLog[c.id];
      if (!f) fixLog[c.id] = { first: now, n: 0, day: day };
      else if (!f.first) f.first = now;
    });
    Object.keys(fixLog).forEach(function (id) {             // gone: the wait starts again if it comes back; old ones removed
      var f = fixLog[id];
      if (f.day !== day && !live[id]) delete fixLog[id];
      else if (!live[id]) f.first = 0;
    });
    store(FIX_KEY, fixLog);
    if (!CHK || now - CHK.at > FIX_FRESH) return null;
    var pick = null, ids = [];
    list.forEach(function (c) {
      var b = branchByName(c.branch), f = fixLog[c.id];
      if (!b || !autoBrandOn(b) || autoTried['fix|' + c.id]) return;
      if (f.day === day && f.n >= FIX_MAX) return;
      if (c.kind === 'stillOff' && (Object.keys(offN[key(c.branch)]).length > FIX_BRANCH_MAX || now - f.first < FIX_WAIT_ON)) return;
      if (!fixWanted(c, b)) return;
      if (!pick) pick = { b: b, kind: c.kind };
      if (pick.b === b && pick.kind === c.kind) ids.push(c);
    });
    if (!pick) return null;
    var b = pick.b, mode = pick.kind === 'stillOn' ? 'off' : 'on', T = null, Wt = null, seen = {};
    ids.forEach(function (c) {
      if (c.sys === 'Toters') {
        var st = totersStore(b);
        if (!st) return;
        var its = [];
        if (mode === 'off') { var tt = totersTaskItems(b, c.ing, 'off'); its = tt ? tt.items : []; }
        else { var it = { name: c.item }; if (c.cat) it.cat = c.cat; if (c.mod) it.mod = c.mod; its = [it]; }
        if (!its.length) return;
        T = T || { st: st, items: [], hks: [], names: [] };
        its.forEach(function (x) {
          var k = 't|' + key(x.name) + '|' + key(x.cat || '') + (x.mod ? '|' + key(x.mod.group) + '|' + key(x.mod.option) : '');
          if (!seen[k]) { seen[k] = 1; T.items.push(x); }
        });
        T.hks.push('chk|' + c.id); T.names.push(mode === 'off' ? c.ing : c.what[0]);
      } else {
        var W = weeviCfg(b), br = W && W.branches[baseKey(b.name)];
        if (!br || !br.branchId) return;
        var list2 = [], opts = [];
        if (mode === 'off') { var ww = weeviTaskLists(b, c.ing, 'off'); if (ww) { list2 = ww.list; opts = ww.opts; } }
        else if (c.opt) opts = [{ name: c.item, weevi: [c.item] }];
        else list2 = [{ name: c.item, weevi: c.weevi || [c.item] }];
        if (!list2.length && !opts.length) return;
        Wt = Wt || { W: W, br: br, list: [], opts: [], hks: [], names: [] };
        list2.forEach(function (x) { if (!seen['w|' + key(x.name)]) { seen['w|' + key(x.name)] = 1; Wt.list.push(x); } });
        opts.forEach(function (x) { if (!seen['o|' + key(x.name)]) { seen['o|' + key(x.name)] = 1; Wt.opts.push(x); } });
        Wt.hks.push('chk|' + c.id); Wt.names.push(mode === 'off' ? c.ing : c.what[0]);
      }
    });
    if (!T && !Wt) return null;
    var used = [].concat(T ? T.hks : [], Wt ? Wt.hks : []).map(function (h) { return h.slice(4); });
    return { b: b, mode: mode, T: T, Wt: Wt, ids: used };
  }
  // Rows of a branch still waiting, for "Turn off all" / "Turn on all"
  function pendingRows(b, mode) {
    var out = [];
    if (mode === 'off') {
      b.out.forEach(function (o) {
        if (bakeryOnItemsPage(o.name, b)) return;
        var hk = hkOf(b, o), st = handledState(b, o, hk, !!totersButton(b, o.name, 'off', hk), !!weeviButton(b, o.name, 'off', hk));
        if (st.need.length && st.missing.length) out.push({ o: o, hk: hk, missing: st.missing });
      });
    } else {
      b.back.forEach(function (o) {
        if (bakeryOnItemsPage(o.name, b)) return;
        var hk = ackKey(b, o);
        if (isAck(hk)) return;
        var ons = onState(b, o);
        if (ons.need.length && !ons.done) out.push({ o: o, hk: hk, missing: ons.missing });
      });
    }
    return out;
  }
  /* ---------- Nightly reset (00:10): every item and option back ON in Weevi ----------
     Runs on the brand's auto PC (editor "autoPcs") for that PC's brands; when no auto PC
     is set, on any responsible PC for all brands. Once per night per PC, 00:10 to 05:00. */
  var NIGHT_KEY = 'bxv-nightly-day';
  function weeviConf(br) { return br === 'rd' ? TL.weevi : (TL.brands && TL.brands[br] && TL.brands[br].weevi); }
  function nightlyGroups(brands) {
    var out = [];
    brands.forEach(function (br) {
      var w = weeviConf(br);
      if (!w || w.enabled === false || !w.api || !w.branches) return;
      var seen = {}, list = [];
      Object.keys(w.branches).forEach(function (k) {
        var x = w.branches[k];
        if (!x || !x.branchId || seen[x.branchId]) return;
        seen[x.branchId] = 1; list.push({ branchId: x.branchId, branchName: x.branchName || x.branch || k });
      });
      if (list.length) out.push({ api: w.api, brand: w.brand || br.toUpperCase(), branches: list });
    });
    return out;
  }
  function nightlyBrands() {
    var anyPc = TL.autoPcs && Object.keys(TL.autoPcs).some(function (k) { return String(TL.autoPcs[k] || '').trim(); });
    if (anyPc || TL.autoRunPc) return ME.autoRun ? (ME.autoBrands || []) : [];
    return canAct() ? ['rd', 'dd', 'bt'] : [];
  }
  function sendNightly(brands, quiet) {
    var g = nightlyGroups(brands);
    if (!g.length) return false;
    toBackground({ type: 'weeviNightly', task: { quiet: !!quiet, groups: g } });
    spanResetAll(brands);                       // then every branch back to its normal delivery time
    return true;
  }
  /* 00:10: after the items are back on, every branch of this PC's brand goes back to its normal delivery
     time in Weevi (the Weevi helper does it after the items job). A branch that still has a time posted
     on the briefing goes up again on the next check, as usual. */
  function spanResetAll(brands) {
    var page = PAGE_BRAND || 'rd';
    if (!brands || brands.indexOf(page) < 0) return;
    var W = weeviFor(page); if (!W || !W.branches || !W.api) return;
    var api = String(W.api).replace(/\/+$/, ''), now = Date.now(), seen = {}, jobs = {}, sent = {};
    Object.keys(W.branches).forEach(function (bk) {
      var x = W.branches[bk]; if (!x || !x.branchId || seen[x.branchId]) return;
      var n = fixedNormal(page, bk); if (n == null) return;
      seen[x.branchId] = 1;
      var k = api + '|' + x.branchId;
      jobs[k] = { api: W.api, brand: W.brand || page.toUpperCase(), branchId: x.branchId, branchName: x.branchName || x.branch || bk,
        normal: n, own: null, plus: 0, why: '', want: 'normal', at: now, reset: true };
      sent[k] = 'n+0@' + n + '#busy3';
    });
    if (!Object.keys(jobs).length) return;
    try {
      chrome.storage.local.get([SPAN_JOBS, SPAN_SENT], function (r) {
        if (chrome.runtime.lastError) return;
        var J = (r && r[SPAN_JOBS]) || {}, S = (r && r[SPAN_SENT]) || {};
        Object.keys(jobs).forEach(function (k) { J[k] = jobs[k]; S[k] = sent[k]; spanSeen[k] = { sig: sent[k], since: now }; });
        var o = {}; o[SPAN_JOBS] = J; o[SPAN_SENT] = S;
        chrome.storage.local.set(o, function () { LOG('span-reset', { brand: page, n: Object.keys(jobs).length }); toBackground({ type: 'weeviSpanEnsure' }); });
      });
    } catch (e) {}
  }
  function dayKey() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  function nightlyTick() {
    if (!extOk) return;
    var d = new Date(), m = d.getHours() * 60 + d.getMinutes();
    oldTick();                                            // every PC and page, at the nightly: yesterday's 86s are written down
    if (!realAuto()) return;
    if (m < 10 || m >= 300) return;
    var brands = nightlyBrands();
    if (!brands.length || !nightlyGroups(brands).length) return;
    try {
      chrome.storage.local.get([NIGHT_KEY], function (r) {
        if (chrome.runtime.lastError) return;
        // one try per night, plus retries when Weevi did not report "all on" (checked by reading Weevi again)
        var L = r && r[NIGHT_KEY], now = Date.now();
        if (typeof L === 'string') L = { day: L, tries: 1, at: 0, ok: true };
        if (L && L.day === dayKey() && (L.ok || L.tries >= 5 || now - L.at < 8 * 60000)) return;   // up to 5 tries, 8 min apart (a crash is resumed by the Weevi tab itself)
        var o = {}; o[NIGHT_KEY] = { day: dayKey(), tries: (L && L.day === dayKey() ? L.tries : 0) + 1, at: now, ok: false };
        LOG('nightly', { brands: brands, try: o[NIGHT_KEY].tries });
        chrome.storage.local.set(o, function () { if (!chrome.runtime.lastError) sendNightly(brands, true); });
      });
    } catch (e) { /* extension reloading */ }
  }
  /* ---------- Delivery time → Weevi branch "Delivery Span" ----------
     The branch's current delivery window in the briefing ("Time Given … 45 min") is copied to Weevi;
     when no window is active any more, Weevi goes back to the branch's normal time.
     Runs on the brand's auto PC (same rule as the nightly job). A change must stay the same for
     20 s before it is sent, so a page glitch never changes Weevi. */
  var SPAN_JOBS = 'bxv-span-jobs', SPAN_SENT = 'bxv-span-sent', spanSeen = {};
  function spanWant(b) {
    var cur = null;
    (b.times || []).forEach(function (r) { if (r.active && !r.replaced) cur = r; });
    var m = cur ? parseInt(cur.mins, 10) : NaN;
    return isFinite(m) && m > 0 && m < 600 ? m : 'normal';
  }
  /* Linked branches: when the "from" branch posts a time above its normal, the "to" branches go up by the
     same number of minutes above their own normal (e.g. RD BDC1 35 → 45 = +10: DD Achrafieh, BT Badaro and
     BT Hazmieh +10 each). Only raises are copied. The editor can replace this list (links file "spanFollow"). */
  var SPAN_FOLLOW_DEFAULT = [{ from: { brand: 'rd', branch: 'bdc ash' },
    to: [{ brand: 'dd', branch: 'achrafieh' }, { brand: 'bt', branch: 'badaro' }, { brand: 'bt', branch: 'hazmieh' }] }];
  function spanFollow() {   // the editor's list ("Linked times" tab); switched-off rules are skipped
    return (Array.isArray(TL.spanFollow) ? TL.spanFollow : SPAN_FOLLOW_DEFAULT).filter(function (r) { return r && r.on !== false; });
  }
  /* Each branch's normal delivery time IN WEEVI (the app). Weevi never goes below it, even when the briefing
     says less (briefing 30 → Weevi 35). RD: 35 everywhere, Bayada (Level Two) 45. The links file can add/override ("spanNormal"). */
  var SPAN_NORMAL_DEFAULT = {
    rd: { 'bdc ash': 35, 'bdc am': 35, 'mdc': 35, 'jounieh': 35, 'tripoli': 35, 'broumana': 35, 'batroun': 35, 'bayada': 45 },
    dd: { 'achrafieh': 40, 'ashrafieh': 40, 'hamra': 40, 'jounieh': 40, 'mdc': 40 },
    bt: { 'hazmieh': 50, 'badaro': 40, 'bdc': 40, 'broumana': 35, 'mdc': 40, 'dunes': 50, 'verdun': 50, 'dunes verdun': 50 } };
  /* Dine-in branches: the extension never changes their Weevi delivery time (BT Dbayeh, BT Batroun). */
  var SPAN_SKIP = { bt: ['dbayeh', 'batroun'] };
  function spanSkip(brand, bk) { return (SPAN_SKIP[brand] || []).indexOf(bk) >= 0; }
  function fixedNormal(brand, bk) {
    var o = TL.spanNormal && TL.spanNormal[brand], n = o && o[bk] != null ? o[bk] : (SPAN_NORMAL_DEFAULT[brand] || {})[bk];
    n = Number(n); return isFinite(n) && n > 0 ? n : null;
  }
  /* 4.41.0: the main zone of a branch and its normal time, from the links file ("spanZone": { rd: { "bdc ash":
     { "zone": "Dekwaneh", "time": 35 } } }, edited in the links editor). Missing = the built-in list in weevi.js. */
  function fixedZone(brand, bk) {
    var o = TL.spanZone && TL.spanZone[brand], z = o && o[bk];
    if (!z || typeof z !== 'object') return null;
    var name = String(z.zone || '').trim(), t = Number(z.time);
    return name && name.length <= 80 && isFinite(t) && t > 0 && t < 300 ? { name: name, base: t } : null;
  }
  /* Minutes added on top of the briefing time when it goes into Weevi. RD: +5 everywhere (briefing 45 → Weevi 50,
     30 → 35, Bayada 70 → 75). The links file can override ("spanExtra": { rd: { _: 5, bayada: 0 } }). */
  var SPAN_EXTRA_DEFAULT = { rd: { _: 5 }, dd: { _: 5 } };   // 4.62.2: DD like RD (briefing 35 = Weevi 40, briefing 50 = Weevi 55)   // every RD branch, Bayada too: briefing 70 → Weevi 75 (normal 40 → 45)
  function spanExtra(brand, bk) {
    var o = (TL.spanExtra && TL.spanExtra[brand]) || SPAN_EXTRA_DEFAULT[brand] || {};
    var n = Number(o[bk] != null ? o[bk] : o._); return isFinite(n) && n >= 0 && n < 120 ? n : 0;
  }
  function appMins(brand, bk, w) { return w === 'normal' ? 'normal' : w + spanExtra(brand, bk); }
  // 4.40.4: the same branch under its other names (BT Badaro = "BT BDC" on the briefing, KDC = Jounieh …), so a linked
  // time written with one name still finds the branch when the links file uses the other one
  var BRANCH_ALIAS = { rd: { 'kdc': 'jounieh', 'kaslik': 'jounieh', 'bdc1': 'bdc ash', 'bdc 1': 'bdc ash', 'bdc2': 'bdc am', 'bdc 2': 'bdc am', 'level two': 'bayada', 'biyada': 'bayada' },
    dd: { 'ashrafieh': 'achrafieh', 'achrafieh': 'ashrafieh' }, bt: { 'badaro': 'bdc', 'bdc': 'badaro' } };
  function weeviId(brand, branch) {
    var W = weeviFor(brand), b = W && W.branches, k = key(branch), x = b && (b[k] || b[(BRANCH_ALIAS[brand] || {})[k]]);
    return x && x.branchId ? String(x.branchId) : '';
  }
  function weeviFor(brand) { return brand === 'rd' ? TL.weevi : (TL.brands && TL.brands[brand] && TL.brands[brand].weevi); }
  // what this PC publishes for other PCs: every branch's posted time + its saved normal (from the Weevi helper)
  var timesSentAt = 0, timesSig = '';
  function publishTimes(normals) {
    var page = PAGE_BRAND || 'rd', W = weeviFor(page); if (!W || !W.branches) return;
    var out = {};
    branches.forEach(function (b) {
      var bk = baseKey(b.name), x = W.branches[bk];
      if ((!x || !x.branchId) && (BRANCH_ALIAS[page] || {})[bk] && W.branches[BRANCH_ALIAS[page][bk]]) { bk = BRANCH_ALIAS[page][bk]; x = W.branches[bk]; }   // 4.51.0: other name
      if (!x || !x.branchId) return;
      var w = appMins(page, bk, spanWant(b)), fx = fixedNormal(page, bk), n = fx != null ? fx : normals[String(W.api).replace(/\/+$/, '') + '|' + x.branchId];
      if (resetOn(String(W.api).replace(/\/+$/, '') + '|' + x.branchId)) w = 'normal';   // "Return to normal": linked branches follow it down
      out[bk] = { mins: w === 'normal' ? null : w, normal: n == null ? null : Number(n), id: String(x.branchId) };
    });
    var sig = JSON.stringify(out), now = Date.now();
    if (sig === timesSig && now - timesSentAt < 60000) return;
    if (sig !== timesSig || now - (publishTimes.said || 0) > 30 * 60000) { publishTimes.said = now; LOG('span-share', { brand: page, branches: out }); }
    timesSig = sig; timesSentAt = now;
    var o = {}; o['bxv-times|' + page] = { at: now, branches: out };
    try { chrome.storage.local.set(o); } catch (e) {}
  }
  // step log on the linked PCs: what they see from the lead branch (once every 2 min per branch)
  var followSaid = {};
  function followSay(brand, bk, r, T, f) {
    var k = brand + '|' + bk, now = Date.now(), sayKey = (f ? f.mins + '/' + f.normal : 'none') + '|' + (T ? 'data' : 'nodata');
    // only when it changes (or every 30 min): it filled the step log and pushed the night out (Dec 9)
    if (followSaid[k] && followSaid[k].key === sayKey && now - followSaid[k].at < 30 * 60000) return;
    followSaid[k] = { key: sayKey, at: now };
    var pcs = REMOTE.pcs || {}, seen = Object.keys(pcs).filter(function (c) { return !pcs[c].missing && now - (pcs[c].updated || 0) < 3600000; }).map(function (c) { return c + ' ' + Math.round((now - (pcs[c].updated || 0)) / 1000) + 's v' + (pcs[c].v || 'old') + ' times:' + (pcs[c].times || 'none'); });
    LOG('span-follow', { branch: displayName(brand + ' ' + bk), lead: displayName(r.from.brand + ' ' + r.from.branch), sharing: !!ME.sharing,
      data: T ? Math.round((now - Number(T.at)) / 1000) + 's old' : 'none from ' + r.from.brand.toUpperCase(), mins: f ? f.mins : null, normal: f ? f.normal : null, pcs: seen.slice(0, 15) });
  }
  // minutes to add to a linked branch (0 when nothing / unknown / older than 10 min)
  // Last good linked minutes per lead branch. When the lead's data is briefly missing (its PC reloading or being
  // updated, the sync folder busy) the last value is kept for up to 15 minutes instead of dropping to normal.
  // Only real data saying the lead is back to normal brings the linked branch down.
  var FOLLOW_HOLD = {}, FOLLOW_HOLD_MS = 15 * 60000;
  /* 4.42.8: the lead brand's times published by THIS PC ('bxv-times|<brand>' in chrome.storage). The sync folder
     only brings the OTHER PCs' times, so a PC that is the auto PC of both brands (e.g. RD and DD) never saw its own
     RD raise and DD Achrafieh did not follow BDC1. The newest of the two wins. */
  var LOCAL_TIMES = {};
  try {
    chrome.storage.local.get(['bxv-times|rd', 'bxv-times|dd', 'bxv-times|bt'], function (r) {
      Object.keys(r || {}).forEach(function (k) { if (r[k] && typeof r[k] === 'object') LOCAL_TIMES[k.slice(10)] = r[k]; });
    });
    chrome.storage.onChanged.addListener(function (c, a) {
      if (a !== 'local') return;
      Object.keys(c).forEach(function (k) { if (k.indexOf('bxv-times|') === 0) { var v = c[k].newValue; if (v && typeof v === 'object') LOCAL_TIMES[k.slice(10)] = v; else delete LOCAL_TIMES[k.slice(10)]; } });
    });
  } catch (e) {}
  function leadTimes(brand) {
    var R = REMOTE.times && REMOTE.times[brand], L = LOCAL_TIMES[brand];
    if (L && (!L.branches || typeof L.branches !== 'object')) L = null;
    if (R && L) return Number(L.at) > Number(R.at) ? L : R;
    return L || R || null;
  }
  function followPlus(brand, bk) {
    var plus = 0, why = '', myId = weeviId(brand, bk);
    spanFollow().forEach(function (r) {
      if (!r || !r.from || !Array.isArray(r.to)) return;
      // matched by Weevi branch number, so "DD Achrafieh" and "DD Ashrafieh" are the same branch
      if (!r.to.some(function (t) { return t && t.brand === brand && (key(t.branch) === bk || (myId && weeviId(t.brand, t.branch) === myId)); })) return;
      var T = leadTimes(r.from.brand), fromId = weeviId(r.from.brand, r.from.branch), f = null;
      if (T && T.branches) {
        f = T.branches[key(r.from.branch)] || null;
        if (!f && fromId) Object.keys(T.branches).some(function (k2) { var e = T.branches[k2]; if (e && String(e.id) === fromId && e.mins != null) { f = e; return true; } return false; });
      }
      followSay(brand, bk, r, T, f);
      var hk = r.from.brand + '|' + key(r.from.branch), fresh = !!(T && T.branches && Date.now() - Number(T.at) < 600000), p;
      if (fresh && f && f.mins != null && f.normal != null) { p = Number(f.mins) - Number(f.normal); FOLLOW_HOLD[hk] = { p: p, at: Date.now() }; }
      else if (fresh) { p = 0; FOLLOW_HOLD[hk] = { p: 0, at: Date.now() }; }       // the lead's PC answers: nothing posted = normal
      else {                                                                     // no data from the lead's PC right now
        var h = FOLLOW_HOLD[hk];
        if (!h || Date.now() - h.at > FOLLOW_HOLD_MS) return;
        p = h.p;
        if (p > 0 && !h.said) { h.said = 1; LOG('span-follow-hold', { branch: brand + ' ' + bk, lead: r.from.branch, plus: p, since: Math.round((Date.now() - h.at) / 1000) + 's' }); }
      }
      if (p > plus) { plus = p; why = displayName(r.from.brand + ' ' + r.from.branch); }
    });
    return { plus: Math.min(plus, 240), why: why };
  }
  /* ---------- Delivery-time self-check, requests from the Health panel, "Return to normal" ----------
     Self-check: every 10 minutes the auto PC sends every branch of its brand again. Weevi reads its Branches
     list fresh: when it is already right nothing is saved ("already ..."), when it drifted (a late save, a
     change by hand) it is put right. Each result goes to 'bxv-span-report' (weevi.js) for the Health panel.
     Requests ('bxv-req' on any listed PC, shared through the sync folder): check | reset | resume.
     Reset = this brand's branches go back to their normal time and STAY normal until something new is posted
     for that branch (its time or a linked time changes) or until the night cut; resume = the briefing times again. */
  var VERIFY_MS = 10 * 60000, SPAN_RESET = {};
  function hKey() { return PAGE_KEY === 'btb' ? 'btb' : (PAGE_BRAND || 'rd'); }
  function verifyKey() { return 'bxv-span-verify|' + hKey(); }
  try {
    chrome.storage.local.get(['bxv-span-reset'], function (r) { SPAN_RESET = (r && r['bxv-span-reset']) || {}; });
    chrome.storage.onChanged.addListener(function (c, a) { if (a === 'local' && c['bxv-span-reset']) SPAN_RESET = c['bxv-span-reset'].newValue || {}; });
  } catch (e) {}
  function resetOn(k) {
    var r = SPAN_RESET[k];
    return !!(r && r.until > Date.now() && spanSeen[k] && spanSeen[k].sig === r.sig);
  }
  function spanKeyOf(page, bk) {
    var W = weeviFor(page), x = W && W.branches && W.branches[bk];
    return x && x.branchId && W.api ? String(W.api).replace(/\/+$/, '') + '|' + x.branchId : '';
  }
  function saveReset() { try { chrome.storage.local.set({ 'bxv-span-reset': SPAN_RESET }); } catch (e) {} }
  var spLine, spTitle;                                // set by the settings panel (built earlier): never reset here
  var snapBox, snapBtn, mailNowBtn;                   // "Briefing picture" (settings panel)
  /* Picture of the briefing: the branch cards exactly as shown (no top bar, filters, To do bar or buttons),
     drawn into a PNG in the page itself (no screenshot permission needed): every element is copied with its
     computed style, CSS ::before / ::after decorations become real elements, then SVG -> canvas -> PNG. */
  /* makePicture(why, done): the PNG of the branch cards (used by "Download briefing picture" and by the email).
     done(errorText) or done(null, blob, fileName). */
  function makePicture(why, done) {
    setTimeout(function () {
      try {
        var src = grid, W = Math.ceil(src.scrollWidth), Hh = Math.ceil(src.scrollHeight);
        if (!W || !Hh || !src.children.length) return done('Nothing to save yet');
        var SKIP = 'button, .bxv-more, input, select, textarea, [hidden], .bxv-unl';   // the "Not linked" tag is for the responsible PCs, not the picture
        function copyStyle(from, to, pseudo) {
          var cs = getComputedStyle(from, pseudo), out = [];
          for (var i = 0; i < cs.length; i++) { var k = cs[i]; out.push(k + ':' + cs.getPropertyValue(k)); }
          to.setAttribute('style', out.join(';'));
          to.style.animation = 'none'; to.style.transition = 'none';
        }
        function pseudo(from, to, which) {
          var ps = getComputedStyle(from, which), c = ps.getPropertyValue('content');
          if (!c || c === 'none' || c === 'normal') return;
          var sp = document.createElement('span');
          copyStyle(from, sp, which);
          sp.textContent = c.replace(/^["']|["']$/g, '').replace(/\\([0-9a-f]{2,6}) ?/gi, function (m, h) { return String.fromCodePoint(parseInt(h, 16)); });
          if (which === '::before') to.insertBefore(sp, to.firstChild); else to.appendChild(sp);
        }
        function walk(from) {
          if (from.nodeType === 3) return document.createTextNode(from.nodeValue);
          if (from.nodeType !== 1) return null;
          if (from.matches(SKIP) || getComputedStyle(from).display === 'none') return null;
          var to = document.createElement(from.tagName === 'MAIN' ? 'div' : from.tagName.toLowerCase() === 'details' ? 'div' : from.tagName.toLowerCase());
          copyStyle(from, to);
          // 4.44.2: a name cut with "…" on screen is written in full in the picture (it wraps to a second line)
          if (getComputedStyle(from).textOverflow === 'ellipsis') {
            to.style.whiteSpace = 'normal'; to.style.overflow = 'visible'; to.style.textOverflow = 'clip'; to.style.overflowWrap = 'anywhere';
            to.style.height = 'auto'; to.style.blockSize = 'auto'; to.style.minHeight = '0'; to.style.maxHeight = 'none';
          }
          Array.prototype.forEach.call(from.childNodes, function (n) { var c = walk(n); if (c) to.appendChild(c); });
          // a button row that is now empty (its buttons are left out) would leave a gap: drop it
          if (from.classList.contains('bxv-acts') && !to.textContent.trim()) return null;
          // containers take their height from what is left inside (their buttons are gone), not the measured pixels
          if (to.children.length) { to.style.height = 'auto'; to.style.blockSize = 'auto'; to.style.minHeight = '0'; to.style.gridTemplateRows = 'none'; }
          pseudo(from, to, '::before'); pseudo(from, to, '::after');
          return to;
        }
        var clone = walk(src);
        clone.style.width = W + 'px'; clone.style.margin = '0'; clone.style.height = 'auto';
        // a thin caption so the picture says which brand and when (not the page's top bar)
        var cap = document.createElement('div');
        cap.setAttribute('style', 'font:600 15px system-ui,Segoe UI,Arial,sans-serif;color:#1f2937;padding:10px 4px 8px;');
        var d = new Date();
        cap.textContent = (PAGE_KEY === 'btb' ? 'BT Bakery' : (PAGE_BRAND || 'rd').toUpperCase()) + ' briefing · ' + d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' }) + ' ' + clock(d);
        var wrap = document.createElement('div');
        wrap.setAttribute('xmlns', 'http://www.w3.org/1999/xhtml');
        wrap.setAttribute('style', 'background:' + (getComputedStyle(document.body).backgroundColor || '#fff') + ';padding:8px 16px 16px;width:' + (W + 32) + 'px;box-sizing:border-box;');
        wrap.appendChild(cap); wrap.appendChild(clone);
        // measure the real height off screen
        var probe = document.createElement('div');
        probe.setAttribute('style', 'position:fixed;left:-100000px;top:0;');
        probe.appendChild(wrap); document.body.appendChild(probe);
        var TW = W + 32, TH = Math.ceil(wrap.getBoundingClientRect().height) + 4;
        document.body.removeChild(probe);
        var scale = Math.max(1, Math.min(2, 30000 / TH, 16000 / TW));
        var xml = new XMLSerializer().serializeToString(wrap);
        var svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + TW + '" height="' + TH + '"><foreignObject x="0" y="0" width="100%" height="100%">' + xml + '</foreignObject></svg>';
        var img = new Image();
        img.onload = function () {
          try {
            var cv = document.createElement('canvas');
            cv.width = Math.round(TW * scale); cv.height = Math.round(TH * scale);
            var cx = cv.getContext('2d');
            cx.fillStyle = '#ffffff'; cx.fillRect(0, 0, cv.width, cv.height);
            cx.scale(scale, scale); cx.drawImage(img, 0, 0);
            cv.toBlob(function (b) {
              if (!b) return done('Could not make the picture');
              var pad = function (n) { return (n < 10 ? '0' : '') + n; };
              var name = 'Briefing_' + (PAGE_KEY === 'btb' ? 'BT_Bakery' : (PAGE_BRAND || 'rd').toUpperCase()) + '_' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + '.png';
              LOG('snapshot-png', { page: PAGE_KEY, w: cv.width, h: cv.height, kb: Math.round(b.size / 1024), why: why || 'download' });
              done(null, b, name);
            }, 'image/png');
          } catch (e) { LOG('snapshot-png-fail', { why: String(e && e.message || e).slice(0, 120) }); done('Could not make the picture'); }
        };
        img.onerror = function () { done('Could not make the picture'); LOG('snapshot-png-fail', { why: 'svg image' }); };
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      } catch (e) { done('Could not make the picture'); LOG('snapshot-png-fail', { why: String(e && e.message || e).slice(0, 120) }); }
    }, 30);
  }
  function snapBriefing() {
    if (!snapBtn || snapBtn.disabled) return;
    var label = snapBtn.textContent;
    snapBtn.disabled = true; snapBtn.textContent = 'Preparing the picture…';
    var show = function (msg) { snapBtn.textContent = msg; setTimeout(function () { snapBtn.disabled = false; snapBtn.textContent = label; }, 2500); };
    makePicture('download', function (err, b, name) {
      if (err) return show(err);
      var a = document.createElement('a');
      a.href = URL.createObjectURL(b); a.download = name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 10000);
      show('Saved ✓');
    });
  }

  /* ---- Briefing picture by email (4.44.0) ----
     Links editor → Email: on/off, the PC that sends, To / CC / subject, the times, and which briefing pages.
     On that PC, at each time, every chosen briefing page makes its picture and hands it to the sync page
     (sync.html), which saves it in sync\mail\outbox\<day>_<time>\. Send_Briefing_Email.ps1 (Windows scheduled
     task on the same PC, Setup_Briefing_Email.bat) sends each finished folder through the Outlook app that is
     open on that PC: one email per time with every page's picture. Nothing leaves the PC except that email. */
  var MAIL_WIN_MS = 15 * 60000, mailBusy = false, mailWhy = '';
  /* 4.45.0: several emails (links editor → Email: one card per email, e.g. "RD team", "DD team", "BT team"), each
     with its own To / CC / subject / text / times / briefings. Old files with one "email" still work. Each email
     has an id; its pictures go in their own folder (…_<time>_<id>), so each becomes its own email. */
  function mailRules() {
    var list = Array.isArray(TL && TL.emails) ? TL.emails : (TL && TL.email && typeof TL.email === 'object' ? [TL.email] : []);
    var out = [];
    list.forEach(function (e, i) {
      if (!e || typeof e !== 'object' || e.enabled !== true || !String(e.to || '').trim()) return;
      var id = String(e.id || ('m' + i)).replace(/[^A-Za-z0-9-]/g, '').slice(0, 20) || ('m' + i);
      out.push({ e: e, id: id, name: String(e.name || '').trim() || ('Email ' + (i + 1)) });
    });
    return out;
  }
  // the emails that THIS page of THIS PC takes part in
  function mailMine() {
    return mailRules().filter(function (r) { return mailOnThisPc(r.e) && mailPages(r.e).indexOf(PAGE_KEY) >= 0; });
  }
  function mailOnThisPc(e) {
    return !!(e && ME && ME.code && String(e.pc || '').trim().toUpperCase() === String(ME.code).toUpperCase());
  }
  function mailPages(e) { return (Array.isArray(e.pages) ? e.pages : []).filter(function (p) { return /^(rd|dd|bt|btb)$/.test(p); }); }
  function mailTimes(e) {
    var out = [];
    (Array.isArray(e.times) ? e.times : []).forEach(function (t) {
      var m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim());
      if (m && +m[1] < 24 && +m[2] < 60) out.push((m[1].length < 2 ? '0' : '') + m[1] + ':' + m[2]);
    });
    return out.filter(function (t, i) { return out.indexOf(t) === i; }).sort();
  }
  function mailPad(n) { return (n < 10 ? '0' : '') + n; }
  function mailDay(d) { return d.getFullYear() + '-' + mailPad(d.getMonth() + 1) + '-' + mailPad(d.getDate()); }
  // the time slot that is due now (from its time until 15 min later), or null
  function mailDue(e) {
    var now = new Date(), due = null;
    mailTimes(e).forEach(function (t) {
      var at = new Date(now); at.setHours(+t.slice(0, 2), +t.slice(3), 0, 0);
      if (now >= at && now - at < MAIL_WIN_MS) due = { time: t, at: at.getTime(), slot: mailDay(at) + '_' + t.replace(':', '') };
    });
    return due;
  }
  function mailSend(slot, e, pages, cb) {
    makePicture('email', function (err, blob, name) {
      if (err) return cb({ ok: false, why: err });
      var fr = new FileReader();
      fr.onerror = function () { cb({ ok: false, why: 'could not read the picture' }); };
      fr.onload = function () {
        try {
          chrome.runtime.sendMessage({ type: 'mailPut', slot: slot.slot, time: slot.time, at: slot.at, page: PAGE_KEY, name: name, dataUrl: fr.result,
            mail: { to: String(e.to || ''), cc: String(e.cc || ''), subject: String(e.subject || ''), body: String(e.body || '').slice(0, 3000), pages: pages } }, function (r) {
            if (chrome.runtime.lastError || !r) return cb({ ok: false, why: 'the sync page (Health) is not open on this PC' });
            cb(r);
          });
        } catch (x) { cb({ ok: false, why: 'extension reloading' }); }
      };
      fr.readAsDataURL(blob);
    });
  }
  function mailTick() {
    if (!extOk || mailBusy || (TEST_PAGE && !TEST_AUTO)) return;
    var cand = [];
    mailMine().forEach(function (r) {
      var slot = mailDue(r.e);
      if (!slot) return;
      slot.slot += '_' + r.id;                                   // one folder = one email
      cand.push({ r: r, slot: slot, key: 'bxv-mail-done|' + slot.slot + '|' + PAGE_KEY });
    });
    if (!cand.length) return;
    chrome.storage.local.get(cand.map(function (c) { return c.key; }), function (got) {
      if (chrome.runtime.lastError) return;
      var c = cand.filter(function (x) { return !(got && got[x.key]); })[0];   // one email per tick (30 s)
      if (!c) return;
      var slot = c.slot, key = c.key, e = c.r.e, pages = mailPages(e);
      var late = Date.now() - slot.at > MAIL_WIN_MS - 120000;          // last 2 minutes of the window
      if ((isStale || readError || !branches.length) && !late) { mailWhy = 'waiting for the briefing to refresh'; return; }
      mailBusy = true;
      mailSend(slot, e, pages, function (res) {
        mailBusy = false;
        if (res && res.ok) {
          var o = {}; o[key] = Date.now(); chrome.storage.local.set(o);
          mailWhy = '';
          LOG('mail-put', { slot: slot.slot, page: PAGE_KEY, email: c.r.name });
          setTimeout(function () { try { mailTick(); } catch (x) {} }, 1500);   // the next email of the same time
          return;
        }
        mailWhy = (res && res.why) || 'unknown';
        LOG('mail-put-fail', { slot: slot.slot, page: PAGE_KEY, email: c.r.name, why: mailWhy });
        if (late) {                                                    // give up on this time: say it once
          var o2 = {}; o2[key] = -Date.now(); chrome.storage.local.set(o2);
          toBackground({ type: 'notify', kind: 'check', sticky: true, test: false, page: PAGE_KEY,
            title: nTitle('Email not sent', ''), message: '"' + c.r.name + '" ' + slot.time + ': the briefing picture was not emailed: ' + mailWhy + '.' });
        }
      });
    });
  }
  // "Email the picture now" (settings panel, the email PC only): THIS page's picture, to every email that has it
  function mailNow(btnEl) {
    var rules = mailMine();
    if (!rules.length) { btnEl.textContent = 'This briefing is in no email (links editor)'; return; }
    var d = new Date(), base = mailDay(d) + '_' + mailPad(d.getHours()) + mailPad(d.getMinutes()) + '_now_' + PAGE_KEY, ok = 0, why = '';
    btnEl.disabled = true; btnEl.textContent = 'Preparing…';
    (function next(i) {
      if (i >= rules.length) {
        btnEl.textContent = ok === rules.length ? 'Handed to Outlook ✓ (' + ok + ' email' + (ok === 1 ? '' : 's') + ', within 1 min)' : 'Not sent: ' + (why || 'error');
        setTimeout(function () { btnEl.disabled = false; btnEl.textContent = 'Email the picture now'; }, 5000);
        return;
      }
      var r = rules[i], slot = { time: clock(d), at: d.getTime(), slot: base + '_' + r.id };
      mailSend(slot, r.e, [PAGE_KEY], function (res) { if (res && res.ok) ok++; else why = (res && res.why) || 'error'; next(i + 1); });
    })(0);
  }
  setInterval(function () { try { mailTick(); } catch (x) {} }, 30000);
  setTimeout(function () { try { mailTick(); } catch (x) {} }, 15000);
  // responsible PCs only (the PCs in the editor's list; with no list every PC is responsible)
  setInterval(function () { try { if (snapBox) snapBox.hidden = !(ME && ME.responsible); if (mailNowBtn) mailNowBtn.hidden = !mailMine().length; } catch (e) {} }, 3000);
  function spSend(type) {
    var page = PAGE_BRAND || 'rd', id = 'Q' + Date.now() + Math.random().toString(36).slice(2, 6), now = Date.now();
    var isAuto = nightlyBrands().indexOf(page) >= 0;
    if (!isAuto && !ME.listed) { window.alert('This PC is not in the sync list, so the request cannot reach the auto PC.\nUse the Health panel on a responsible PC, or the auto PC itself.'); return; }
    chrome.storage.local.get(['bxv-req'], function (r) {
      var all = (r && r['bxv-req']) || {};
      Object.keys(all).forEach(function (k) { if (!(all[k] && now - all[k].at < 30 * 60000)) delete all[k]; });
      all[id] = { id: id, type: type, brand: page, at: now, by: ME.code || '' };
      chrome.storage.local.set({ 'bxv-req': all }, function () {
        spPending = { id: id, type: type, at: now };
        [4, 10, 20, 40, 70, 100].forEach(function (sec) { setTimeout(function () { try { spPaint(); } catch (e) {} }, sec * 1000); });
        if (spLine) spLine.textContent = (type === 'reset' ? 'Return to normal' : type === 'resume' ? 'Back to briefing times' : 'Check timing') + ': sent at ' + clock(new Date(now)) + (isAuto ? ', this is the auto PC: starting now.' : ', waiting for the auto PC (about 30 s)…');
        if (isAuto) { try { reqTick(); } catch (e) {} }
      });
    });
  }
  var spPending = null;
  function spPaint() {
    if (!spLine) return;
    var page = PAGE_BRAND || 'rd', best = null;
    if (spTitle) spTitle.textContent = 'Delivery times (' + page.toUpperCase() + ')';
    function look(h) { if (h && h.brand === page && h.auto && h.page !== 'btb' && (!best || h.at > best.at)) best = h; }
    chrome.storage.local.get(['bxv-health|' + page, 'bxv-req-log'], function (r) {
      look(r && r['bxv-health|' + page]);
      if (spPending) {                                   // on the auto PC itself: its own request log answers at once
        var mineLog = (Array.isArray(r && r['bxv-req-log']) ? r['bxv-req-log'] : []).filter(function (q) { return q.id === spPending.id; })[0];
        if (mineLog) { spLine.textContent = '✓ Done at ' + clock(new Date(mineLog.done)) + '. Weevi is being updated now (about a minute).'; spPending = null; return; }
      }
      Object.keys(REMOTE.pcs || {}).forEach(function (c) { var hh = (REMOTE.pcs[c] || {}).health || {}; Object.keys(hh).forEach(function (k) { look(hh[k]); }); });
      if (!best) { if (!spPending) spLine.textContent = 'No report from the ' + page.toUpperCase() + ' auto PC yet (needs 4.39.7 there).'; return; }
      if (spPending) {
        var took = (best.reqs || []).filter(function (q) { return q.id === spPending.id; })[0];
        if (took) { spLine.textContent = '✓ Done by the auto PC at ' + clock(new Date(took.done)) + '. The result shows in about a minute.'; spPending = null; return; }
        if (Date.now() - spPending.at < 3 * 60000) return;
        spLine.textContent = '⚠ The auto PC did not take it yet. Open the Health panel to see why.'; spPending = null; return;
      }
      var v = best.verify || {}, t = [];
      if (best.reset && best.reset.length) t.push('Returned to normal: ' + best.reset.join(', ') + '.');
      t.push(v.at ? 'Last check ' + clock(new Date(v.at)) + ': ' + (v.ok || 0) + ' OK' + (v.fixed ? ', ' + v.fixed + ' fixed' : '') + (v.failed ? ', ' + v.failed + ' FAILED' : '') + '.' : 'Not checked yet.');
      spLine.textContent = t.join(' ');
    });
  }
  setTimeout(function () { try { spPaint(); } catch (e) {} }, 3000);
  setInterval(function () { try { spPaint(); } catch (e) {} }, 15000);
  function reqTick() {
    if (!extOk || PAGE_KEY === 'btb' || (TEST_PAGE && !TEST_AUTO)) return;
    var page = PAGE_BRAND || 'rd';
    if (nightlyBrands().indexOf(page) < 0) return;              // only the auto PC of this brand acts
    try {
      chrome.storage.local.get(['bxv-req', 'bxv-req-done', 'bxv-req-log'], function (r) {
        if (chrome.runtime.lastError) return;
        var all = {}, mine = (r && r['bxv-req']) || {}, rem = REMOTE.reqs || {};
        Object.keys(rem).forEach(function (id) { all[id] = rem[id]; });
        Object.keys(mine).forEach(function (id) { all[id] = mine[id]; });
        var done = (r && r['bxv-req-done']) || {}, log = Array.isArray(r && r['bxv-req-log']) ? r['bxv-req-log'] : [], now = Date.now(), did = false;
        Object.keys(done).forEach(function (id) { if (now - done[id] > 2 * 86400000) delete done[id]; });
        Object.keys(all).map(function (id) { return all[id]; }).filter(function (q) {
          return q && q.id && !done[q.id] && (q.brand === page || q.brand === 'all') && now - Number(q.at) < 30 * 60000 && Number(q.at) < now + 60000;
        }).sort(function (x, y) { return x.at - y.at; }).forEach(function (q) {
          done[q.id] = now; did = true;
          var W = weeviFor(page), n = 0;
          if (q.type === 'reset' && W && W.branches) {
            Object.keys(W.branches).forEach(function (bk) {
              var k = spanKeyOf(page, bk); if (!k || spanSkip(page, bk) || !spanSeen[k]) return;
              SPAN_RESET[k] = { sig: spanSeen[k].sig, until: cutAt() + 86400000, at: now, by: String(q.by || '') }; n++;
            });
            saveReset();
          } else if (q.type === 'zones-ok' && q.k) {          // 4.40.8: "Fixed it" in Health: the manager corrected the zones in Weevi
            var zf = {}; zf[String(q.k)] = now; chrome.storage.local.set({ 'bxv-zones-fixed': zf }); n = 1;
          } else if (q.type === 'normals-reset' && q.k && W && W.api && String(q.k).indexOf(String(W.api).replace(/\/+$/, '') + '|') === 0) {
            // 4.62.0 "Relearn" in Health: the zone normal times of this branch are forgotten and worked out again
            (function (zk) { chrome.storage.local.get(['bxv-t-normals', 'bxv-t-last'], function (x) {
              var N = (x && x['bxv-t-normals']) || {}, L2 = (x && x['bxv-t-last']) || {}; delete N[zk]; delete L2[zk];
              chrome.storage.local.set({ 'bxv-t-normals': N, 'bxv-t-last': L2 });
            }); })(String(q.k)); n = 1;
          } else if (q.type === 'resume') {
            Object.keys(SPAN_RESET).forEach(function (k) { if (W && W.api && k.indexOf(String(W.api).replace(/\/+$/, '') + '|') === 0) { delete SPAN_RESET[k]; n++; } });
            saveReset();
          }
          var o = {}; o[verifyKey()] = { at: 0, why: q.type };            // check every branch now
          if (q.type === 'full') { try { runCheck('full'); } catch (e) {} }   // items too: Toters + Weevi read now
          chrome.storage.local.set(o);
          LOG('req-' + q.type, { brand: page, by: q.by, branches: n });
          log.push({ id: q.id, type: q.type, brand: page, by: String(q.by || ''), at: Number(q.at), done: now });
        });
        if (!did) return;
        if (log.length > 12) log = log.slice(log.length - 12);
        chrome.storage.local.set({ 'bxv-req-done': done, 'bxv-req-log': log }, function () { setTimeout(function () { try { healthTick(); } catch (e) {} }, 1500); });
        try { spanTick(); } catch (e) {}
      });
    } catch (e) {}
  }
  function spanTick(onlyBrands) {
    // never from a briefing that could not be read (every branch would look "normal"),
    // and only from the Bartartine items page (:1114), not the bakery page (:1115)
    // An EMPTY briefing (nothing posted yet, e.g. after the night reset) still counts once it has stayed empty
    // and live for 3 minutes: every branch is then normal, and linked times (DD MDC follows RD MDC) still apply.
    // A page that cannot be read (readError) or stopped refreshing (isStale) still does nothing.
    var emptyOk = !branches.length && emptySince > 0 && (Date.now() - emptySince >= EMPTY_OK_MS || !!onlyBrands);
    if (!extOk || isStale || readError || (!branches.length && !emptyOk) || PAGE_KEY === 'btb') return;
    if (!onlyBrands && !realAuto()) return;           // test page: only its own "Sync delivery times now" button
    var force = !!onlyBrands, brands = onlyBrands || nightlyBrands();
    if (!brands.length) return;
    var now = Date.now(), ready = [], page = PAGE_BRAND || 'rd';
    if (brands.indexOf(page) < 0) return;
    if (!force && PAGE_KEY !== 'btb') hubTick(now, page);   // Operations hubs: same times into delays.js (written by the sync page); 4.62.3: RD, DD and BT
    var W = weeviFor(page); if (!W || !W.branches || !W.api) return;
    var api = String(W.api).replace(/\/+$/, '');
    // every Weevi branch of this brand once (a linked branch can move even with nothing posted for it)
    var seen = {};
    Object.keys(W.branches).forEach(function (bk) {
      var x = W.branches[bk]; if (!x || !x.branchId || seen[x.branchId]) return;
      if (spanSkip(page, bk)) return;                     // dine-in branch: its Weevi time is never touched
      var b = null, alias = BRANCH_ALIAS[page] || {};
      branches.forEach(function (y) { if (!b && baseKey(y.name) === bk) b = y; });
      // 4.51.0: the same branch under its other name on the briefing (BT "BDC" = Badaro, RD "KDC" = Jounieh …):
      // before, its posted time was not found and Weevi was kept at normal
      if (!b) branches.forEach(function (y) { if (!b && alias[baseKey(y.name)] === bk) b = y; });
      if (!b) { var others = Object.keys(W.branches).filter(function (k2) { return W.branches[k2] && W.branches[k2].branchId === x.branchId; });
        branches.forEach(function (y) { if (!b && others.indexOf(baseKey(y.name)) >= 0) b = y; }); }
      seen[x.branchId] = 1;
      var own = b ? appMins(page, bk, spanWant(b)) : 'normal', fp = followPlus(page, bk);
      var fxN = fixedNormal(page, bk), sig = (own === 'normal' ? 'n' : own) + '+' + fp.plus + (fxN != null ? '@' + fxN : '') + '#busy3';   // a new normal sends again; '#busy' = Busy method (4.36): every branch is checked once after the update
      var k = api + '|' + x.branchId, s = spanSeen[k];
      if (!s || s.sig !== sig) { s = spanSeen[k] = { sig: sig, since: now }; }
      if (!force && now - s.since < 20000) return;
      var bName = x.branchName || x.branch || bk;
      if (SPAN_RESET[k] && !resetOn(k)) {                  // something new was posted (or the night cut): the reset ends
        LOG('span-reset-end', { branch: bName, why: SPAN_RESET[k].until <= now ? 'night' : 'new time posted' });
        delete SPAN_RESET[k]; saveReset();
      }
      if (resetOn(k)) {                                    // "Return to normal" pressed: normal until something new is posted
        ready.push({ k: k, sig: 'R|' + sig, job: { api: W.api, brand: W.brand || page.toUpperCase(), branchId: x.branchId, branchName: bName, normal: fixedNormal(page, bk), zone: fixedZone(page, bk),
          own: null, plus: 0, why: 'reset', want: 'normal' } });
        return;
      }
      ready.push({ k: k, sig: sig, job: { api: W.api, brand: W.brand || page.toUpperCase(), branchId: x.branchId, branchName: bName, normal: fixedNormal(page, bk), zone: fixedZone(page, bk),
        own: own === 'normal' ? null : own, plus: fp.plus, why: fp.why, want: own === 'normal' && !fp.plus ? 'normal' : sig } });
    });
    try {
      chrome.storage.local.get([SPAN_SENT, SPAN_JOBS, 'bxv-span-normal', 'bxv-span-recheck', verifyKey()], function (r) {
        if (chrome.runtime.lastError) return;
        publishTimes((r && r['bxv-span-normal']) || {});
        if (!ready.length) return;
        var sent = (r && r[SPAN_SENT]) || {}, jobs = (r && r[SPAN_JOBS]) || {}, changed = false, newJob = false;
        var rc = (r && r['bxv-span-recheck']) || {}, rcChanged = false;
        ready.forEach(function (x) {
          if (rc[x.k] && rc[x.k] <= now) {                    // a save timed out 3 min ago: read Weevi again (it may have landed late)
            delete rc[x.k]; rcChanged = true;
            if (!jobs[x.k]) { x.job.at = now; jobs[x.k] = x.job; changed = newJob = true; LOG('span-recheck', { branch: x.job.branchName, want: x.sig }); return; }
          }
          if (!force && sent[x.k] === x.sig) return;
          if (!force && sent[x.k] === undefined && /^n\+0(#busy\d?)?$/.test(x.sig)) { sent[x.k] = x.sig; changed = true; return; }   // no default known: leave Weevi as it is   // first look, nothing posted: nothing to do
          sent[x.k] = x.sig; x.job.at = now; jobs[x.k] = x.job; changed = newJob = true;
          LOG('span-job', { branch: x.job.branchName, own: x.job.own, plus: x.job.plus, from: x.job.why, forced: force });
        });
        if (rcChanged) { var o2 = {}; o2['bxv-span-recheck'] = rc; chrome.storage.local.set(o2); }
        // self-check: every 10 min (or at once after "Check timing now") every branch is read again in Weevi
        var vr = (r && r[verifyKey()]) || { at: 0 };
        if (!force && now - (Number(vr.at) || 0) >= VERIFY_MS && ready.length) {
          var vn = 0;
          ready.forEach(function (x) {
            if (jobs[x.k]) return;                            // already waiting: it is read fresh anyway
            if (/^n\+0(#busy\d?)?$/.test(x.sig)) return;      // no normal known for this branch: never touched
            sent[x.k] = x.sig; x.job.at = now; x.job.verify = true; jobs[x.k] = x.job; vn++;
          });
          var ov = {}; ov[verifyKey()] = { at: now, n: vn, why: vr.why || 'every 10 min' }; chrome.storage.local.set(ov);
          if (vn) { changed = newJob = true; LOG('span-verify', { brand: page, branches: vn, why: vr.why || 'every 10 min' }); }
        }
        if (!changed) return;
        var o = {}; o[SPAN_SENT] = sent; o[SPAN_JOBS] = jobs;
        chrome.storage.local.set(o, function () { if (newJob) toBackground({ type: 'weeviSpanEnsure' }); });
      });
    } catch (e) { /* extension reloading */ }
  }
  /* ---------- RD Operations hub (delays.js) ----------
     The RD auto PC tells the sync page how many minutes each RD branch is above its normal, so the hub
     shows the same delay as Weevi. Only RD branches: the hub itself passes them on to DD / BT (its own links).
     Same 20 s wait as Weevi. The sync page does the safe read-merge-write (sync.js, hubSync). */
  var HUB_NAME_DEFAULT = { 'bdc ash': 'BDC 1', 'bdc1': 'BDC 1', 'bdc 1': 'BDC 1', 'bdc am': 'BDC2', 'bdc2': 'BDC2', 'bdc 2': 'BDC2',
    'mdc': 'MDC', 'jounieh': 'Kaslik', 'kaslik': 'Kaslik', 'kdc': 'Kaslik', 'tripoli': 'Tripoli', 'broumana': 'Broumana',
    'batroun': 'Batroun', 'bayada': 'Biyada', 'biyada': 'Biyada', 'level two': 'Biyada', 'black barn': 'Black Barn' };
  // 4.62.3: DD and BT write in the same delays.js (keys "DD:DD Achrafieh", "BT:Badaro"). Only each branch's OWN briefing
  // time: the hubs add the linked times themselves (their "links": BDC 1 → DD Achrafieh, BT Hazmieh, BT Badaro …).
  var HUB_NAMES_BY = {
    dd: { 'achrafieh': 'DD Achrafieh', 'ashrafieh': 'DD Achrafieh', 'hamra': 'DD Hamra', 'jounieh': 'DD Jounieh', 'kdc': 'DD Jounieh', 'kaslik': 'DD Jounieh', 'mdc': 'DD MDC' },
    bt: { 'badaro': 'Badaro', 'bdc': 'Badaro', 'broumana': 'Broumana', 'dunes': 'Dunes', 'verdun': 'Dunes', 'dunes verdun': 'Dunes', 'hazmieh': 'Hazmieh', 'mdc': 'MDC' } };
  var hubSeen = { sig: null, since: 0 }, hubSentSig = '', hubSentAt = 0;
  function hubTick(now, page) {
    page = page || 'rd';
    var map = page === 'rd' ? ((TL.hubNames && typeof TL.hubNames === 'object') ? TL.hubNames : HUB_NAME_DEFAULT)
      : ((TL.hubNamesBy && TL.hubNamesBy[page] && typeof TL.hubNamesBy[page] === 'object') ? TL.hubNamesBy[page] : HUB_NAMES_BY[page]);
    if (!map) return;
    var want = {}, typo = {};
    Object.keys(map).forEach(function (k) { want[map[k]] = 0; });
    branches.forEach(function (b) {
      if (brandOf(b) !== page) return;
      var hub = map[baseKey(b.name)]; if (!hub) return;
      var w = spanWant(b), vn = viewNormal(b), rk = spanKeyOf(page, baseKey(b.name));
      var m = w === 'normal' || vn == null || (rk && resetOn(rk)) ? 0 : Math.max(0, w - vn);
      if (m > 180) { typo[hub] = 1; return; }             // a typo (450 for 45): the hub is left as it is
      if (m > want[hub]) want[hub] = m;
    });
    Object.keys(typo).forEach(function (h) { delete want[h]; });   // not in the list = not touched
    var sig = JSON.stringify(want);
    if (hubSeen.sig !== sig) { hubSeen = { sig: sig, since: now }; return; }
    if (now - hubSeen.since < 20000) return;
    if (sig === hubSentSig && now - hubSentAt < 60000) return;   // refreshed every minute: a closed briefing goes stale
    hubSentSig = sig; hubSentAt = now;
    var o = {}; o['bxv-hub-want|' + page] = { at: now, brand: page.toUpperCase(), want: want };
    try { chrome.storage.local.set(o); } catch (e) {}
  }
  function spanPending() {                    // jobs still waiting (Weevi tab closed / busy): make sure a tab is there
    if (!extOk || !realAuto() || !nightlyBrands().length) return;
    try {
      chrome.storage.local.get([SPAN_JOBS], function (r) {
        if (chrome.runtime.lastError) return;
        var jobs = (r && r[SPAN_JOBS]) || {}, old = Object.keys(jobs).some(function (k) { return Date.now() - (jobs[k].at || 0) > 120000; });
        if (old) toBackground({ type: 'weeviSpanEnsure' });
      });
    } catch (e) {}
  }
  function bulkButton(b, mode, rows, only) {
    var x = btn('bxv-bulk bxv-bulk-' + mode, (mode === 'off' ? 'Turn off all ' : 'Turn on all ') + rows.length + ' ↗',
      (mode === 'off' ? 'Turn off together: ' : 'Turn on together: ') + rows.map(function (r) { return r.o.name; }).join(', ') +
      ' (one Toters task and one Weevi task for ' + b.name + ')');
    x.addEventListener('click', function () { runBulk(b, mode, pendingRows(b, mode).filter(function (r) { return !only || only(r.o.name); })); });
    return x;
  }
  function weeviButton(b, what, mode, hk) {
    var ww = weeviTaskLists(b, what, mode);
    if (!ww) return null;
    var W = ww.W, br = ww.br, list = ww.list, opts = ww.opts;
    var n = list.length + opts.length;
    var t = btn('bxv-toters bxv-weevi bxv-weevi-' + mode, 'Weevi' + (n > 1 ? ' (' + n + ')' : '') + ' ↗',
      (mode === 'off' ? 'Make sold out in ' : 'Make in stock in ') + br.branchName + ' on Weevi: ' +
      list.map(function (x) { return x.name; }).concat(opts.map(function (x) { return x.name + ' (option)'; })).join(', '));
    t.addEventListener('click', function () {
      toBackground({ type: 'openWeevi', task: { auto: autoOf(b), mode: mode, branch: b.name, what: what, hk: hk || '', branchId: br.branchId,
        branchName: br.branchName, api: W.api, brand: W.brand, items: list, opts: opts } });
    });
    return t;
  }

  // Branch name as shown on the card (RD only: the two BDC branches are shown as BDC1 / BDC2)
  var SHOW_NAME = { 'rd bdc ash': 'RD BDC1', 'rd bdc am': 'RD BDC2', 'rd jounieh': 'RD KDC' };
  function displayName(n) { return SHOW_NAME[key(n)] || n; }
  // Delivery time in the card header: the window active now (or the last posted one, dimmed when none is active)
  /* The branch's normal time AS SHOWN IN THE BRIEFING (view only; Weevi is not affected):
     RD: Weevi normal minus 5 (35 → 30, Bayada 45 → 40). DD / BT: the Weevi default as it is (DD 40, BT Hazmieh 50 …). */
  var VIEW_LESS = { rd: { _: 5 }, dd: { _: 5 } };   // 4.62.2: DD too (normal shows 35, Weevi 40)   // RD only (briefing 30 = Weevi 35, Bayada 40 = 45). DD / BT: the card shows the Weevi default itself (4.40.4)
  function viewNormal(b) {
    var br = brandOf(b), bk = baseKey(b.name), n = fixedNormal(br, bk);
    if (n == null) return null;
    var o = VIEW_LESS[br] || {}, less = o[bk] != null ? o[bk] : (o._ || 0);
    return n - less > 0 ? n - less : null;
  }
  function normalBadge(b, ended) {
    var vn = viewNormal(b), x = el('span', 'bxv-head-time bxv-head-time-idle');
    x.appendChild(el('span', 'bxv-head-m', vn != null ? vn + ' MIN' : '30 MIN'));
    x.title = (ended ? 'Delivery window ended (' + ended.mins + ' min, ' + shortTime(ended.from) + ' – ' + shortTime(ended.till) + '). ' : 'No delivery time given for this branch. ') +
      (vn != null ? 'Normal: ' + vn + ' min' : 'Default: 30 min');
    return x;
  }
  /* 4.61.0 LINKED TIME IN THE VIEW: when the lead branch (e.g. RD BDC1) raises its time, the linked DD / BT branches
     show the raised time on their card at once (their normal + the same minutes, "via RD BDC1"), even when that
     branch posted nothing (a card is added for it). As soon as the branch posts its own time, its own time shows
     as usual. Same rules and minutes as the Weevi sync (Links editor "Linked times"). View only. */
  // the lead's extra minutes for this branch (0 when none)
  function linkedPlus(b) {
    var br = brandOf(b), bk = baseKey(b.name), fp = null;
    try { fp = followPlus(br, bk); if (!(fp.plus > 0) && (BRANCH_ALIAS[br] || {})[bk]) fp = followPlus(br, BRANCH_ALIAS[br][bk]); } catch (e) { return null; }
    return fp && fp.plus > 0 ? fp : null;
  }
  function linkedNow(b) {
    if (b.times.some(function (r) { return r.active && !r.replaced; })) return null;   // its own time is running: see timingBadge (own + linked)
    var br = brandOf(b), bk = baseKey(b.name), fp = linkedPlus(b);
    if (!fp) return null;
    var vn = viewNormal(b);
    if (vn == null) { var a = (BRANCH_ALIAS[br] || {})[bk]; var n2 = a ? fixedNormal(br, a) : null; vn = n2; }
    return vn == null ? null : { mins: vn + fp.plus, plus: fp.plus, why: fp.why, normal: vn };
  }
  function linkedBadge(b, lk) {
    var x = el('span', 'bxv-head-time bxv-head-linked');
    x.appendChild(el('span', 'bxv-head-m', lk.mins + ' MIN'));
    x.title = 'Linked time: ' + displayName(lk.why) + ' is +' + lk.plus + ' min, so this branch is ' + lk.normal + ' + ' + lk.plus + ' = ' + lk.mins + ' min. ' +
      'It stays until ' + displayName(lk.why) + ' goes back to normal, or until this branch posts its own time.';
    return x;
  }
  // the linked branches of this page that are raised but have no card (nothing posted yet): a card for each
  function linkedExtras() {
    var page = PAGE_BRAND || 'rd', out = [], have = {};
    if (PAGE_KEY === 'btb') return out;
    branches.forEach(function (b) { if (brandOf(b) !== page) return; var bk = baseKey(b.name); have[bk] = 1; var a = (BRANCH_ALIAS[page] || {})[bk]; if (a) have[a] = 1; var id = weeviId(page, bk); if (id) have['#' + id] = 1; });
    var seen = {};
    spanFollow().forEach(function (r) {
      (r && Array.isArray(r.to) ? r.to : []).forEach(function (t) {
        if (!t || t.brand !== page) return;
        var bk = key(t.branch), id = weeviId(page, bk), a = (BRANCH_ALIAS[page] || {})[bk];
        if (have[bk] || (a && have[a]) || (id && have['#' + id]) || seen[id || bk]) return;
        seen[id || bk] = 1;
        var v = buildBranch(page.toUpperCase() + ' ' + t.branch, [], 9999);
        v.linkedOnly = true;
        if (linkedNow(v)) out.push(v);
      });
    });
    return out;
  }
  function timingBadge(b) {
    var lk = linkedNow(b);
    if (lk) return linkedBadge(b, lk);                   // the lead branch raised it and this branch has no time of its own now
    if (!b.times.length) return normalBadge(b, null);   // nothing posted: the branch's normal
    var cur = null;
    b.times.forEach(function (r) { if (r.active && !r.replaced) cur = r; });
    var idle = !cur;
    if (!cur) {                                          // the window ended: back to normal (the old window only in the tooltip)
      var last = b.times.reduce(function (a, r) { return r.seq > a.seq ? r : a; });
      if (viewNormal(b) != null) return normalBadge(b, last);
      cur = last;
    }
    var ch = timeChanged[key(b.name) + '|' + cur.from + '|' + cur.till];
    var changed = !!(ch && ch.until > Date.now());
    var span = el('span', 'bxv-head-time' + (idle ? ' bxv-head-time-idle' : '') + (changed ? ' bxv-changed' : ''));
    // 4.62.4: its own time AND the lead's raise are ADDED (DD Achrafieh +15 of its own + RD BDC1 +15 = +30), like the Operations hub and Weevi
    var lp = idle ? null : linkedPlus(b), shown = lp ? Number(cur.mins) + Number(lp.plus) : cur.mins;   // numbers, not text ("30" + 0 = "300")
    span.appendChild(el('span', 'bxv-head-m', shown + ' MIN'));
    if (changed && ch.was) span.appendChild(el('span', 'bxv-head-was', 'was ' + ch.was));
    span.title = (idle ? 'No delivery window active now. Last posted: ' : 'Delivery time now: ') +
      shown + ' min' + (lp ? ' (posted ' + cur.mins + ' + ' + lp.plus + ' from ' + displayName(lp.why) + ')' : '') + ', ' + shortTime(cur.from) + ' – ' + shortTime(cur.till) + (changed ? ' (changed)' : '');
    return span;
  }
  // Rows the agent clicked: only then the ⋯ (separate Toters / Weevi) buttons show. Kept while the page redraws.
  var picked = {};
  function pickRow(e) {
    if (e.target.closest && e.target.closest('button, a, input, select, textarea, label')) return;
    var li = e.currentTarget, k = li.getAttribute('data-hk');
    if (!k) return;
    picked[k] = !picked[k];
    li.classList.toggle('bxv-picked', !!picked[k]);
  }
  // Tick shown before an item name when it is finished on this PC (no word)
  function tickMark(title) {
    var t = el('span', 'bxv-check', '✓');
    t.title = title; t.setAttribute('aria-label', title);
    return t;
  }

  function card(b) {
    var has86 = b.out.length > 0, pend = pendingBack(b);
    var lkNow = linkedNow(b);
    var quiet = !has86 && !pendingBack(b).length && !timeChangedNow(b) && !b.times.some(function (r) { return r.active; }) && !lkNow;
    var c = el('section', 'bxv-card' + (has86 ? ' bxv-has86' : pend.length ? ' bxv-hasback' : '') + (quiet ? ' bxv-card-quiet' : ''));
    c.setAttribute('aria-label', b.name);
    c.style.setProperty('--bc', colorOf[b.name] || '#64748b');

    var tChg = timeChangedNow(b);
    var head = el('div', 'bxv-head');
    var who = el('div', 'bxv-who');
    who.appendChild(el('h2', 'bxv-name', displayName(b.name)));
    var pills = el('div', 'bxv-pills');
    if (has86) pills.appendChild(el('span', 'bxv-pill bxv-pill-out', b.out.length + ' OUT OF STOCK'));
    if (pend.length) pills.appendChild(el('span', 'bxv-pill bxv-pill-back', pend.length + ' TO TURN ON'));
    if (tChg) pills.appendChild(el('span', 'bxv-pill bxv-pill-time', 'TIME CHANGED'));
    if (lkNow && !tChg) pills.appendChild(el('span', 'bxv-pill bxv-pill-time', 'TIME CHANGED'));
    if (!has86 && !pend.length && !tChg) pills.appendChild(el('span', 'bxv-pill bxv-pill-ok', 'ALL AVAILABLE'));
    if (b.latest) pills.appendChild(el('span', 'bxv-upd', ago(b.latest)));
    who.appendChild(pills);
    head.appendChild(who);
    var tBadge = timingBadge(b);
    if (tBadge) head.appendChild(tBadge);
    c.appendChild(head);

    var inner = el('div', 'bxv-inner');
    // Search for an item ("chocolate"): only the matching rows. Search for the branch: everything.
    var itemF = ui.filter && key(b.name).indexOf(ui.filter) < 0 ? ui.filter : '';
    function hit(t) { return !itemF || key(t).indexOf(itemF) >= 0; }
    var outShown = b.out.filter(function (o) { return hit(o.name); });

    if (outShown.length) {
      var s = el('div', 'bxv-sec bxv-sec-red');            // the red pill already says "OUT OF STOCK"
      s.setAttribute('aria-label', 'Out of stock');
      var pendOff = canAct() ? pendingRows(b, 'off').filter(function (r) { return hit(r.o.name); }) : [];
      if (pendOff.length >= 2) { var bh = el('div', 'bxv-bulkbar'); bh.appendChild(bulkButton(b, 'off', pendOff, itemF ? hit : null)); s.appendChild(bh); }
      var ul = el('ul', 'bxv-list');
      outShown.forEach(function (o) {
        var m = minsAgo(o.date), fk = key(b.name) + '|' + key(o.name);
        var isNew = m != null && m <= NEW_MINUTES;
        var li = el('li', 'bxv-item bxv-row' + (isNew ? ' bxv-new' : '') + ((flashUntil[fk] || 0) > Date.now() ? ' bxv-flash' : ''));
        // line 1: name + time
        var top = el('div', 'bxv-row-top');
        var n = el('span', 'bxv-item-n');
        if (isNew) n.appendChild(el('span', 'bxv-badge', 'NEW'));
        n.appendChild(document.createTextNode(o.name));
        top.appendChild(n);
        if (o.time) {
          var t = el('span', 'bxv-item-t', shortTime(o.time));
          t.title = '86 since ' + o.time + ' (' + ago(o.date) + ')';
          top.appendChild(t);
        }
        li.appendChild(top);
        // line 2: status + one button
        var hk = hkOf(b, o);
        li.setAttribute('data-hk', hk);
        if (picked[hk]) li.classList.add('bxv-picked');
        li.addEventListener('click', pickRow);
        var tb = totersButton(b, o.name, 'off', hk);
        var wb = weeviButton(b, o.name, 'off', hk);
        var st86 = handledState(b, o, hk, !!tb, !!wb);
        if (st86.done) top.insertBefore(tickMark('Finished on ' + st86.need.join(' and ') + ' from this PC.'), n);
        if (canAct() && !tb && !wb && isUnlinked(b, o, hk)) {   // 4.43.2: nothing would be turned off for it
          var unlTag = el('span', 'bxv-unl', 'Not linked');
          unlTag.title = 'This 86 is not linked to any Toters item or Weevi option, so nothing is turned off. Add it in the links editor (Ingredients).';
          top.insertBefore(unlTag, top.lastChild && top.lastChild.classList && top.lastChild.classList.contains('bxv-item-t') ? top.lastChild : null);
        }
        var stat = null;
        if (st86.overdue) {
          li.classList.add('bxv-overdue');
          stat = el('span', 'bxv-od', '⚠ ' + (st86.missing.length < st86.need.length ? st86.missing.join(' + ') + ' not off' : 'Not turned off') + ' · ' + st86.age + ' min');
          stat.title = 'This 86 is ' + st86.age + ' minutes old and is still ON (not turned off) in ' + st86.missing.join(' and ') + '.';
        } else if (st86.partial) {
          stat = el('span', 'bxv-od bxv-od-part', st86.missing.join(' + ') + ' left');
          stat.title = 'Done in ' + st86.need.filter(function (x) { return st86.missing.indexOf(x) < 0; }).join(' and ') + ', not turned off in ' + st86.missing.join(' and ') + ' yet.';
        }
        if (!canAct()) {                                  // not responsible: no buttons, no alarm
          stat = st86.done ? stat : null;
          tb = wb = null;
        }
        var bar = actionBar(tb, wb, 'off', o.name, st86, stat);
        if (bar) li.appendChild(bar);
        ul.appendChild(li);
      });
      s.appendChild(ul); inner.appendChild(s);
    }

    // Turned back ON (by the Toters/Weevi buttons, or ticked) = removed from the briefing view
    var hiddenOn = b.back.filter(function (o) { return hit(o.name) && (isAck(ackKey(b, o)) || onState(b, o).done); });
    var backShown = (ui.only86 ? pend : b.back).filter(function (o) { return hit(o.name) && (showTurnedOn || hiddenOn.indexOf(o) < 0); });
    if (backShown.length || hiddenOn.length) {
      var sb = section('Back in stock · turn ON', 'bxv-sec-green');
      var pendOn = canAct() ? pendingRows(b, 'on').filter(function (r) { return hit(r.o.name); }) : [];
      if (pendOn.length >= 2) { var bh2 = el('div', 'bxv-bulkbar'); bh2.appendChild(bulkButton(b, 'on', pendOn, itemF ? hit : null)); sb.appendChild(bh2); }
      var bl = el('ul', 'bxv-list bxv-list-back');
      backShown.forEach(function (o) {
        var k = ackKey(b, o), ons = onState(b, o), done = isAck(k) || ons.done;
        var li = el('li', 'bxv-item bxv-row bxv-backrow' + (done ? ' bxv-done' : ''));
        li.setAttribute('data-hk', k);
        if (picked[k]) li.classList.add('bxv-picked');
        li.addEventListener('click', pickRow);
        var top = el('div', 'bxv-row-top');
        if (done) top.appendChild(tickMark('Turned on'));
        top.appendChild(el('span', 'bxv-item-n', o.name));
        if (o.time) top.appendChild(el('span', 'bxv-item-t', 'back ' + shortTime(o.time)));
        li.appendChild(top);
        var stat2 = null;
        var bAge = ageOf(k, o);
        if (!done && canAct() && ons.need.length && bAge >= OVERDUE_MIN && bAge <= OVERDUE_MAX_AGE) {
          li.classList.add('bxv-overdue');
          stat2 = el('span', 'bxv-od', '⚠ ' + (ons.partial ? ons.missing.join(' + ') + ' not on' : 'Not turned on') + ' · ' + bAge + ' min');
          stat2.title = 'Back in stock ' + bAge + ' minutes ago and still OFF in ' + ons.missing.join(' and ') + '.';
        } else if (!done && ons.partial) {
          stat2 = el('span', 'bxv-od bxv-od-part', ons.missing.join(' + ') + ' left');
          stat2.title = 'Turned back on in ' + ons.need.filter(function (x) { return ons.missing.indexOf(x) < 0; }).join(' and ') + ', not yet in ' + ons.missing.join(' and ') + '.';
        }
        var act = canAct();
        var tb2 = done || !act ? null : totersButton(b, o.name, 'on', k);
        var wb2 = done || !act ? null : weeviButton(b, o.name, 'on', k);
        if (!act) stat2 = null;
        // no manual "Turned ON?" tick: a row leaves the list once it is turned on with the buttons
        var bar2 = actionBar(tb2, wb2, 'on', o.name, { missing: ons.partial ? ons.missing : [], done: false }, stat2);
        if (bar2) li.appendChild(bar2);
        var held = done ? null : heldNote(b, o.name);
        if (held) {
          var hn = el('div', 'bxv-held', (tb2 || wb2 ? held.n + ' kept OFF: ' : 'Stays OFF: ') + held.by.join(', ') + ' still 86');
          hn.title = 'These items also need ' + held.by.join(', ') + ', which is still out of stock here. They are turned on when it comes back.';
          li.appendChild(hn);
        }
        bl.appendChild(li);
      });
      sb.appendChild(bl);
      if (hiddenOn.length) {
        var sh = btn('bxv-showon', showTurnedOn ? 'Hide turned on' : 'Show turned on (' + hiddenOn.length + ')',
          showTurnedOn ? 'Hide the items already turned back on' : hiddenOn.map(function (o) { return o.name; }).join(', ') + ': already turned back on');
        sh.addEventListener('click', function () { showTurnedOn = !showTurnedOn; draw(); });
        sb.appendChild(sh);
      }
      inner.appendChild(sb);
    }

    if (!ui.only86) {
      var upShown = b.up.filter(hit);
      if (upShown.length) {
        var su = section('Upsell', 'bxv-sec-blue');
        var uw = el('div', 'bxv-upline', upShown.join(' · '));
        su.appendChild(uw); inner.appendChild(su);
      }
      var notesShown = b.notes.filter(function (n) { return hit(n.text); });
      if (notesShown.length) {
        var sn = section('Notes', 'bxv-sec-yellow');
        notesShown.forEach(function (n, i) {
          var p = el('div', 'bxv-note' + (i ? ' bxv-note-old' : ''));
          var nt = el('span', 'bxv-note-t', readable(n.text));
          if (nt.textContent !== n.text) nt.title = n.text;
          p.appendChild(nt);
          if (n.time) p.appendChild(el('span', 'bxv-note-time', shortTime(n.time)));
          sn.appendChild(p);
        });
        inner.appendChild(sn);
      }
    }

    if (!inner.childNodes.length) inner.appendChild(el('div', 'bxv-quiet', 'No updates'));
    c.appendChild(inner);
    return c;
  }

  /* ================= reading the page ================= */
  var lastHtml = null, lastServerTick = Date.now();
  var emptySince = 0, EMPTY_OK_MS = 3 * 60000;   // when the briefing was first read as empty (0 = it has branches)

  function read(force) {
    var s = src();
    if (!s) {
      readError = true;
      branches = [];                 // never leave old cards on screen
      showAlert('bad', 'The briefing data is missing from the page. Press F5 to reload it.', true);
      draw();
      sendBadge();
      return;
    }
    var html = s.innerHTML;
    if (!force && html === lastHtml) return;
    lastHtml = html;

    var parsed;
    try { parsed = parse(html); }
    catch (err) {
      readError = true;
      branches = [];
      setOriginal(true);
      backBtn.textContent = '⚠ Briefing View could not read this page · showing original';
      showAlert('bad', 'Briefing View could not read this update, so the original page is shown.', false);
      sendBadge();
      return;
    }

    // If the page has text but not one recognised briefing line, the format
    // has changed or the server sent an error: show the original instead.
    var recognised = parsed.reduce(function (n, b) { return n + b.known; }, 0);
    if (!recognised && norm(s.textContent)) {
      readError = true;
      branches = [];
      setOriginal(true);
      backBtn.textContent = '⚠ Briefing View could not read this page · showing original';
      showAlert('bad', 'Briefing View could not read this page, so the original page is shown.', false);
      sendBadge();
      return;
    }
    if (readError) { readError = false; clearAlert(); backBtn.textContent = '◀ Clear view'; }

    if (!parsed.length && !norm(s.textContent)) { if (!emptySince) { emptySince = Date.now(); LOG('briefing-empty', { page: PAGE_KEY }); } }
    else if (emptySince) { LOG('briefing-filled', { page: PAGE_KEY, emptyMin: Math.round((Date.now() - emptySince) / 60000) }); emptySince = 0; }
    var events = detectChanges(parsed);
    branches = parsed;
    assignColors(branches);
    draw();
    sendBadge();
    var wanted = events.filter(function (e) {
      return e.kind === '86' || (e.kind === 'back' && ui.alertBack) || (e.kind === 'time' && ui.alertTime);
    });
    if (wanted.length) startBlink(wanted);
    if (events.length) alertUser(events.filter(function (e) {
      return e.kind === '86' || (e.kind === 'back' && ui.alertBack) || (e.kind === 'time' && ui.alertTime);
    }));
  }

  // Compares with the previous update. The first read of the page only
  // remembers what is there, so opening the page never fires old alerts.
  function detectChanges(parsed) {
    var now = Date.now(), events = [];
    var k86 = {}, kBack = {}, kTimes = {};
    parsed.forEach(function (b) {
      var bk = key(b.name);
      b.out.forEach(function (o) {
        var k = bk + '|' + key(o.name);
        k86[k] = 1;
        if (known86 && !known86[k]) {
          flashUntil[k] = now + 8000;
          events.push({ kind: '86', branch: b.name, text: o.name, hk: hkOf(b, o),
            detail: b.name + ': ' + o.name + ' is 86' + (o.time ? ' since ' + shortTime(o.time) : '') });
        }
      });
      b.back.forEach(function (o) {
        var k = bk + '|' + key(o.name) + '|' + (o.time || '');
        kBack[k] = 1;
        if (knownBack && !knownBack[k]) {
          events.push({ kind: 'back', branch: b.name, text: o.name, hk: ackKey(b, o),
            detail: b.name + ': ' + o.name + ' is back' + (o.time ? ' at ' + shortTime(o.time) : '') + '. Turn it ON.' });
        }
      });
      var activeBefore = null;
      if (knownTimes) {
        Object.keys(knownTimes).forEach(function (k) {
          var t = knownTimes[k];
          if (k.indexOf(bk + '|') === 0 && t.active) activeBefore = t.mins;
        });
      }
      b.times.forEach(function (r) {
        var k = bk + '|' + r.from + '|' + r.till;
        kTimes[k] = { mins: r.mins, active: r.active };
        if (!knownTimes) return;
        var prev = knownTimes[k];
        var was = prev ? prev.mins : (r.active ? activeBefore : null);
        if (!prev || prev.mins !== r.mins) {
          timeChanged[k] = { until: now + TIME_CHANGE_MS, was: was && was !== r.mins ? was : null };
          events.push({ kind: 'time', branch: b.name, text: r.mins + ' min',
            detail: b.name + ': delivery time ' + (was && was !== r.mins ? 'changed from ' + was + ' to ' : 'is now ') +
              r.mins + ' min (' + shortTime(r.from) + ' – ' + shortTime(r.till) + ')' });
        }
      });
    });
    known86 = k86; knownBack = kBack; knownTimes = kTimes;
    Object.keys(flashUntil).forEach(function (k) { if (flashUntil[k] < now) delete flashUntil[k]; });
    Object.keys(timeChanged).forEach(function (k) { if (timeChanged[k].until < now) delete timeChanged[k]; });
    return events;
  }

  // The server replaces this panel every second; each replacement is a "tick"
  var panel = document.getElementById(PANEL_ID);
  new MutationObserver(function () { lastServerTick = Date.now(); read(false); if (isStale) checkStale(); })   // back: clear the warning at once
    .observe(panel, { childList: true, subtree: true, characterData: true });

  // Every 5 s: check the page is still refreshing
  var graceUntil = 0;
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible') graceUntil = Date.now() + BACK_GRACE_MS;
  });
  setInterval(function () { checkStale(); }, 5000);
  function checkStale() {
    var silent = (Date.now() - lastServerTick) / 1000;
    var limit = document.visibilityState === 'hidden' ? STALE_HIDDEN_SECONDS : STALE_SECONDS;
    var stale = silent > limit;
    if (stale && !isStale && Date.now() < graceUntil) stale = false;   // just came back: wait a moment
    if (stale !== isStale) { isStale = stale; sendBadge(); }
    live.classList.toggle('bxv-stale', stale);
    live.textContent = stale ? 'Not updating since ' + clock(new Date(lastServerTick)) : 'Live';
    if (stale) {
      showAlert('warn', 'The briefing has not refreshed since ' + clock(new Date(lastServerTick)) +
        '. The information below may be old. Check the connection or press F5.', false);
    } else if (alertState.indexOf('warn') === 0) {
      clearAlert();
    }
  }

  // Every 30 s: redraw so "NEW", "min ago" and the active delivery time stay correct
  setInterval(function () { read(true); sendBadge(); try { checkOverdue(); } catch (e) {} try { alertUnlinked(); } catch (e) {} }, 30000);
  setTimeout(function () { try { alertUnlinked(); } catch (e) {} }, 12000);   // after the links are loaded
  loadHandled();
  // Ask the extension to look for a new version in its folder (and notice if it was reloaded)
  setInterval(function () { toBackground({ type: 'checkUpdate' }); loadLinks(false); refreshMe(); }, 60000);
  loadLinks(true);
  refreshMe(); loadSyncStatus();
  setInterval(pullRemote, 8000);                       // shared state from the responsible PCs
  setInterval(function () { try { checkTick(); paintCheck(); } catch (e) {} }, 30000);   // Toters / Weevi check
  setTimeout(function () { try { autoTick(); } catch (e) {} setInterval(function () { try { autoTick(); } catch (e) {} }, 15000); }, 4000 + Math.random() * 4000);
  setInterval(function () { try { nightlyTick(); } catch (e) {} }, 30000);
  setInterval(function () { try { spanTick(); } catch (e) {} }, 10000);
  // 4.61.0: a linked time comes from another PC (the lead brand): redraw the cards when it changes
  var linkedSig = '';
  setInterval(function () {
    try {
      if (readError) return;
      var sig = JSON.stringify(branches.concat(linkedExtras()).map(function (b) { var l = linkedNow(b), p = l ? null : linkedPlus(b); return l ? b.name + ':' + l.mins : p ? b.name + '+' + p.plus : ''; }).filter(Boolean));
      if (sig !== linkedSig) { linkedSig = sig; draw(); }
    } catch (e) {}
  }, 10000);
  setInterval(function () { try { reqTick(); } catch (e) {} }, 10000);
  /* Health report for the sync page's Health panel (this page, every minute): is the briefing read, is this
     the auto PC, the last self-check and what it had to fix, failures of the last 24 h, the last night run. */
  /* ================= 4.41.0 DAY RECORD + NIGHT REPORT =================
     On the brand's auto briefing page only. Every minute (with the health report) it adds what happened since
     the last minute, so the step logs' size limit can never lose part of the day:
       - 86 items from the briefing: when each went out and came back (68), per branch;
       - when the call center acted on a branch (Toters / Weevi sends) -> minutes to handle each 86;
       - delivery times from the Weevi log: every Busy change (raises, minutes raised, highest), fixes, failures.
     At the 00:10 cut the day is closed into a report: kept 60 days on this PC, the last 8 shared with every PC
     (weekly report), and one notification. Reads only what this PC already has: nothing new is sent anywhere. */
  var DAY_ACC = 'bxv-day-acc|' + hKey(), DAY_LIST = 'bxv-days|' + hKey(), dayAcc = null, dayList = [], dayBusy = false;
  try { chrome.storage.local.get([DAY_ACC, DAY_LIST], function (r) { if (r) { dayAcc = r[DAY_ACC] || null; dayList = Array.isArray(r[DAY_LIST]) ? r[DAY_LIST] : []; } }); } catch (e) {}
  function dayLabel(t) { var d = new Date(t); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function dayNew(cut) { return { v: 1, day: dayLabel(cut), start: cut, lastT: cut, items: {}, times: {}, br: {}, sends: {}, tot: { tOff: 0, tOn: 0, wOps: 0 } }; }
  function dayClose(acc) {
    var close = acc.start + 23 * 3600000 + 50 * 60000;     // branches close at 12:00 AM
    var br = {}, items = [], allMed = [], wmap = acc.wmap || {};
    function nm(n) { return displayName(wmap[n] || n); }
    function B(n) { n = nm(n); return br[n] = br[n] || { n86: 0, offH: 0, med: null, raises: 0, raisedMin: 0, maxBusy: 0, fix: 0, fail: 0 }; }
    Object.keys(acc.items).forEach(function (k) {
      var x = acc.items[k], hrs = 0, first = null;
      (x.iv || []).forEach(function (iv) { var a = iv[0], b = Math.min(iv[1] || close, close); if (b > a) hrs += (b - a) / 3600000; if (first == null || a < first) first = a; });
      var sends = (acc.sends[x.b] || []).filter(function (t) { return first != null && t >= first - 15000 && t <= first + 3 * 3600000; });
      var m = sends.length ? Math.max(0, Math.round((Math.min.apply(null, sends) - first) / 60000)) : null;
      var o = B(x.b); o.n86++; o.offH += hrs; if (m != null) { (o._m = o._m || []).push(m); allMed.push(m); }
      items.push({ b: nm(x.b), i: x.i, h: Math.round(hrs * 10) / 10, m: m });
    });
    function median(a) { if (!a || !a.length) return null; a = a.slice().sort(function (x, y) { return x - y; }); return a[Math.floor(a.length / 2)]; }
    Object.keys(br).forEach(function (n) { br[n].med = median(br[n]._m); delete br[n]._m; br[n].offH = Math.round(br[n].offH * 10) / 10; });
    Object.keys(acc.times).forEach(function (n) {
      var ev = acc.times[n].slice().sort(function (a, b) { return a[0] - b[0]; }), o = B(n), cur = 0, from = acc.start;
      ev.forEach(function (e) { var t = Math.min(e[0], close); if (cur > 0 && t > from) o.raisedMin += Math.round((t - from) / 60000); if (cur === 0 && e[1] > 0) o.raises++; cur = e[1]; from = t; if (cur > o.maxBusy) o.maxBusy = cur; });
      if (cur > 0 && close > from) o.raisedMin += Math.round((close - from) / 60000);
    });
    Object.keys(acc.br).forEach(function (n) { var o = B(n); o.fix += acc.br[n].fix || 0; o.fail += acc.br[n].fail || 0; });
    items.sort(function (a, b) { return b.h - a.h; });
    var tot = { n86: 0, offH: 0, raises: 0, raisedMin: 0, fix: 0, fail: 0, med: median(allMed), tOff: acc.tot.tOff, tOn: acc.tot.tOn, wOps: acc.tot.wOps };
    Object.keys(br).forEach(function (n) { var o = br[n]; tot.n86 += o.n86; tot.offH += o.offH; tot.raises += o.raises; tot.raisedMin += o.raisedMin; tot.fix += o.fix; tot.fail += o.fail; });
    tot.offH = Math.round(tot.offH * 10) / 10;
    var C = CHK && CHK.drift;
    return { v: 1, day: acc.day, page: hKey(), brand: PAGE_BRAND || 'rd', at: Date.now(), br: br, items: items.slice(0, 40), tot: tot,
      drift: C ? { tMissing: C.toters ? C.toters.nMissing : null, wMissing: C.weevi ? C.weevi.nMissing : null, tUnlinked: C.toters ? C.toters.nUnlinked : null, wUnlinked: C.weevi ? C.weevi.nUnlinked : null } : null };
  }
  function dayTick(r) {
    if (dayBusy || (TEST_PAGE && !TEST_AUTO) || !realAuto() || nightlyBrands().indexOf(PAGE_BRAND || 'rd') < 0) return;
    var cut = cutAt(), now = Date.now();
    if (!dayAcc || !dayAcc.items) dayAcc = dayNew(cut);
    var o = {};
    if (dayAcc.start < cut) {                                // the 00:10 cut passed: close yesterday
      var hasData = Object.keys(dayAcc.items).length || Object.keys(dayAcc.times).length || Object.keys(dayAcc.br).length;
      if (hasData && now - cut < 6 * 3600000) {
        var rep = dayClose(dayAcc);
        dayList = dayList.filter(function (x) { return x && x.day !== rep.day; }).concat([rep]).slice(-60);
        o[DAY_LIST] = dayList;
        LOG('night-report', { day: rep.day, n86: rep.tot.n86, raises: rep.tot.raises, raisedMin: rep.tot.raisedMin, fix: rep.tot.fix, fail: rep.tot.fail });
        var B = (PAGE_KEY === 'btb' ? 'BT bakery' : (PAGE_BRAND || 'rd').toUpperCase()), t = rep.tot;
        toBackground({ type: 'notify', kind: 'time', title: B + ' · Night report · ' + rep.day,
          message: t.n86 + ' items 86 (' + t.offH + ' h off' + (t.med != null ? ', handled in ~' + t.med + ' min' : '') + ') · ' + t.raises + ' time raises (' + Math.round(t.raisedMin / 6) / 10 + ' h)' +
            (t.fix ? ' · ' + t.fix + ' fixed by itself' : '') + (t.fail ? ' · ' + t.fail + ' FAILED' : '') + '. Full report: settings → Operations report.' });
      }
      dayAcc = dayNew(cut);
    }
    var acc = dayAcc;
    acc.wmap = acc.wmap || {};
    branches.forEach(function (b) { var Wc = weeviCfg(b), x = Wc && Wc.branches && Wc.branches[baseKey(b.name)]; if (x && x.branchName) acc.wmap[x.branchName] = b.name; });
    // 86 / 68 from the briefing (today's only)
    branches.forEach(function (b) {
      (b.out || []).forEach(function (it) {
        var t = it.date ? it.date.getTime() : now; if (t < acc.start - 60000) return;
        var k = b.name + '|' + key(it.name), x = acc.items[k] = acc.items[k] || { b: b.name, i: it.name, iv: [] }, last = x.iv[x.iv.length - 1];
        if (!last || last[1]) { if (!last || t > last[1] - 1000) x.iv.push([t, null]); }
      });
      (b.back || []).forEach(function (it) {
        var t = it.date ? it.date.getTime() : now; if (t < acc.start - 60000) return;
        var x = acc.items[b.name + '|' + key(it.name)], last = x && x.iv[x.iv.length - 1];
        if (last && !last[1] && t >= last[0]) last[1] = t;
      });
    });
    // what happened since the last minute, from the step logs
    var lg = [].concat(Array.isArray(r['bxv-log-weevi']) ? r['bxv-log-weevi'] : [], Array.isArray(r['bxv-log-toters']) ? r['bxv-log-toters'] : [],
      Array.isArray(r['bxv-log-briefing']) ? r['bxv-log-briefing'] : []).filter(function (l) { return l && l.t > acc.lastT && l.t >= acc.start; }).sort(function (a, b) { return a.t - b.t; });
    lg.forEach(function (l) {
      var d = l.d || {}, n = String(d.branch || '');
      if (l.e === 'span-saved' && n && d.busy != null) { var tv = acc.times[n] = acc.times[n] || [], pv = tv[tv.length - 1]; if (!pv || pv[1] !== Number(d.busy)) tv.push([l.t, Number(d.busy)]); if (tv.length > 300) tv.splice(0, tv.length - 300); }
      else if ((l.e === 'span-drift' || l.e === 'zone-fix') && n) (acc.br[n] = acc.br[n] || {}).fix = ((acc.br[n] || {}).fix || 0) + 1;
      else if (l.e === 'span-fail' && n) (acc.br[n] = acc.br[n] || {}).fail = ((acc.br[n] || {}).fail || 0) + 1;
      else if (l.e === 'confirmed' && d.ok) { if (d.mode === 'off') acc.tot.tOff++; else acc.tot.tOn++; }
      else if (l.e === 'msg' && l.s === 'weevi' && /^✓ (Sold out|Back in stock|Not available|Available)/.test(String(d.text || ''))) acc.tot.wOps++;
      else if (l.e === 'send' && n && /^open(Weevi|Toters)$/.test(String(d.type || '')) && d.mode === 'off') { var sl = acc.sends[n] = acc.sends[n] || []; sl.push(l.t); if (sl.length > 200) sl.splice(0, sl.length - 200); }
      if (l.t > acc.lastT) acc.lastT = l.t;
    });
    o[DAY_ACC] = acc;
    dayBusy = true;
    try { chrome.storage.local.set(o, function () { dayBusy = false; }); } catch (e) { dayBusy = false; }
  }
  // the step logs of the briefing pages (log.js: one key per page, so two pages never overwrite each other's lines)
  var BRIEFING_LOG_KEYS = ['bxv-log-briefing', 'bxv-log-briefing-dd', 'bxv-log-briefing-bt', 'bxv-log-briefing-btb', 'bxv-log-briefing-test', 'bxv-log-briefing-sync', 'bxv-log-briefing-report'];
  function healthTick() {
    if (!extOk || (TEST_PAGE && !TEST_AUTO)) return;
    var page = PAGE_BRAND || 'rd', W = weeviFor(page), wb = W && (W.brand || page.toUpperCase());
    chrome.storage.local.get(['bxv-log-weevi', 'bxv-log-toters', 'bxv-log-background', 'bxv-span-report', 'bxv-req-log', 'bxv-span-zones', 'bxv-t-state', verifyKey()].concat(BRIEFING_LOG_KEYS), function (r) {
      if (chrome.runtime.lastError) return;
      r = r || {};
      // 4.42.8: every briefing page writes its own step log now (they used to overwrite each other's lines): read them all
      r['bxv-log-briefing'] = [].concat.apply([], BRIEFING_LOG_KEYS.map(function (k) { return Array.isArray(r[k]) ? r[k] : []; }));
      // 4.42.8: one PC can be the auto PC of several brands: only THIS brand's Weevi / Toters lines count here
      // (the night report and the Health failures of RD listed DD / BT branches too). Older lines carry no brand: kept.
      var myStores = {}, Lb = page === 'rd' ? TL : (TL.brands && TL.brands[page]) || {};
      Object.keys(Lb.branches || {}).forEach(function (k) { var s = Lb.branches[k]; if (s && s.storeName) myStores[key(s.storeName)] = 1; });
      (Array.isArray(Lb.stores) ? Lb.stores : []).forEach(function (s) { if (s && s.storeName) myStores[key(s.storeName)] = 1; });
      var anyStore = Object.keys(myStores).length > 0;
      if (Array.isArray(r['bxv-log-weevi'])) r['bxv-log-weevi'] = r['bxv-log-weevi'].filter(function (l) { return !(l && l.d && l.d.brand) || l.d.brand === wb; });
      if (Array.isArray(r['bxv-log-toters']) && anyStore) r['bxv-log-toters'] = r['bxv-log-toters'].filter(function (l) { return !(l && l.d && l.d.store) || !!myStores[key(l.d.store)]; });
      var now = Date.now(), day = now - 86400000, vr = (r && r[verifyKey()]) || {};
      var rep = (Array.isArray(r['bxv-span-report']) ? r['bxv-span-report'] : []).filter(function (x) { return x && x.brand === wb; });
      var since = Number(vr.at) || 0, ok = 0, fixed = 0, failed = 0;
      rep.forEach(function (x) { if (x.at >= since - 5000) { if (x.kind === 'ok') ok++; else if (x.kind === 'fixed') fixed++; else failed++; } });
      var fixes = rep.filter(function (x) { return x.verify && x.kind === 'fixed' && x.at > day; }).slice(-5).map(function (x) { return { at: x.at, text: x.branch + ': ' + x.text }; });
      var logs = [].concat(Array.isArray(r['bxv-log-weevi']) ? r['bxv-log-weevi'] : [], Array.isArray(r['bxv-log-toters']) ? r['bxv-log-toters'] : [],
        (Array.isArray(r['bxv-log-background']) ? r['bxv-log-background'] : []).filter(function (l) { return l && l.e === 'msg-bad'; }));
      // 4.42.5: a Weevi save that was slow but landed afterwards (span-target-landed / late span-saved for the same
      // branch within 30 min) is not a failure: Dec 12 log, Level Two 45→75 landed 2 min later but was reported.
      var landed = logs.filter(function (l) { return l && l.t > day && (l.e === 'span-target-landed' || (l.e === 'span-saved' && l.d && (l.d.late || l.d.proven))); });
      var fails = logs.filter(function (l) {
        if (!l || l.t <= day || (l.e !== 'msg-bad' && l.e !== 'span-fail')) return false;
        if (l.e === 'span-fail') { var b = l.d && l.d.branch; if (landed.some(function (x) { return x.d && x.d.branch === b && x.t > l.t && x.t - l.t < 30 * 60000; })) return false; }
        return true;
      }).sort(function (a, b) { return a.t - b.t; });
      var nights = (Array.isArray(r['bxv-log-weevi']) ? r['bxv-log-weevi'] : []).filter(function (l) { return l && /^nightly-(done|check|start)$/.test(l.e) && (!l.d || !l.d.brand || l.d.brand === wb); });
      var nl = nights[nights.length - 1];
      var resetNames = [];
      if (W && W.branches) Object.keys(W.branches).forEach(function (bk) { var k = spanKeyOf(page, bk); if (k && resetOn(k) && resetNames.indexOf(W.branches[bk].branchName || bk) < 0) resetNames.push(W.branches[bk].branchName || bk); });
      // last Toters / Weevi item check on this page
      var C = CHK && CHK.at ? CHK : null, items = null;
      if (C) {
        var lst = Array.isArray(C.list) ? C.list : [];
        items = { at: C.at, stillOn: lst.filter(function (x) { return x.kind === 'stillOn'; }).length, stillOff: lst.filter(function (x) { return x.kind === 'stillOff'; }).length,
          ex: lst.slice(0, 8).map(function (x) { return x.branch + ' · ' + x.sys + ' · ' + (x.what && x.what[0] || x.ing || x.item) + (x.kind === 'stillOn' ? ' still ON (86)' : ' still OFF (back in stock)'); }),
          // 4.62.6: whether the Toters / Weevi TAB is open only counts from this PC's own check (another PC may simply not keep them open)
          toters: C.by && ME.code && C.by !== ME.code ? null : C.toters || null, weevi: C.by && ME.code && C.by !== ME.code ? null : C.weevi || null };
      }
      // the links file against what this briefing shows
      var cfg = [], seenCfg = {};
      // Branches that are simply not on that platform (Mohammad, Dec 12): not a setup problem
      var NOT_ON = { toters: { rd: ['bayada'] }, weevi: { rd: ['jbeil', 'black barn', 'hazmieh'] } };
      function notOn(sys, bk) { return ((NOT_ON[sys] || {})[page] || []).indexOf(bk) >= 0; }
      function addCfg(t) { if (!seenCfg[t]) { seenCfg[t] = 1; cfg.push(t); } }
      branches.forEach(function (b) {
        if (PAGE_KEY === 'btb') return;
        var bk = baseKey(b.name), L = linksFor(b), Wc = weeviCfg(b);
        if (L.enabled === false) addCfg('Toters is switched OFF for ' + page.toUpperCase() + ' in the links editor (no Toters buttons, no Toters auto-fix).');
        else if (!totersStore(b) && !notOn('toters', bk)) addCfg(b.name + ': no Toters store linked (editor → Toters stores).');
        if (Wc && !(Wc.branches && Wc.branches[bk]) && !notOn('weevi', bk)) addCfg(b.name + ': no Weevi branch linked (editor → Weevi).');
        if (Wc && Wc.branches && Wc.branches[bk] && !spanSkip(page, bk) && fixedNormal(page, bk) == null) addCfg(b.name + ': normal delivery time unknown, so its Weevi time is never changed.');
      });
      var KEY_EV = /^(span-(job|start|done|saved|fail|unsure|adopt|verify|recheck|follow-hold|reset-end)|req-|nightly-|auto-fix|auto-run|msg-bad|item-retry|task-wait|tab-recover|tab-signed-out|briefing-(empty|filled))/;
      var recent = [].concat(logs, Array.isArray(r['bxv-log-briefing']) ? r['bxv-log-briefing'] : []).filter(function (l) { return l && l.t > day && KEY_EV.test(l.e); })
        .sort(function (a, b) { return a.t - b.t; }).slice(-40).map(function (l) { return { t: l.t, s: l.s, e: l.e, d: JSON.stringify(l.d || {}).slice(0, 160) }; });
      var h = { at: now, page: hKey(), brand: page, items: items, config: cfg.slice(0, 20), recent: recent,
        auto: nightlyBrands().indexOf(page) >= 0 && PAGE_KEY !== 'btb',
        read: readError ? 'error' : isStale ? 'stale' : branches.length ? 'ok' : emptySince ? 'empty' : 'waiting', branches: branches.length,
        verify: { at: since, ok: ok, fixed: fixed, failed: failed, why: vr.why || '' },
        fixes: fixes, failCount: fails.length,
        fails: fails.slice(-6).map(function (l) { var d = l.d || {}; return { at: l.t, text: (l.s === 'toters' ? 'Toters ' : l.s === 'background' ? '' : 'Weevi ') + (d.store || d.branch || '') + ': ' + String(d.text || d.why || l.e).slice(0, 110) }; }),
        night: nl ? { at: nl.t, e: nl.e, failed: nl.d ? (Array.isArray(nl.d.failed) ? nl.d.failed.length : Number(nl.d.failed) || 0) : 0, left: nl.d && nl.d.left } : null,
        reset: resetNames, reqs: (Array.isArray(r['bxv-req-log']) ? r['bxv-req-log'] : []).slice(-5),
        // 4.40.8: branches whose Weevi zones total does not match their Busy minutes (zones ledger, weevi.js)
        zones: (function () { var Z = r['bxv-span-zones'] || {}, out = [], api = W && W.api ? String(W.api).replace(/\/+$/, '') + '|' : null;
          Object.keys(Z).forEach(function (zk) { var e = Z[zk]; if (e && Number(e.off) && (!api || zk.indexOf(api) === 0)) out.push({ k: zk, branch: e.name, off: Number(e.off), zones: e.net, busy: e.busy, at: e.offAt || e.at }); });
          return out; })() };
      // 4.62.0: what Weevi has now for each branch of this brand (timing.js), for the Health panel's "Weevi now"
      h.timing = (function () { var T = r['bxv-t-state'] || {}, api = W && W.api ? String(W.api).replace(/\/+$/, '') + '|' : null, out = [];
        Object.keys(T).forEach(function (tk) { var e = T[tk]; if (e && (!api || tk.indexOf(api) === 0) && now - Number(e.at) < 6 * 3600000) { var o = { k: tk }; Object.keys(e).forEach(function (f) { o[f] = e[f]; }); out.push(o); } });
        return out.sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }).slice(0, 40); })();
      try { dayTick(r); } catch (e) { LOG('error', { where: 'day-tick', msg: String(e && e.message || e) }); }
      h.days = dayList.slice(-8).map(function (d) {            // night reports for every PC (weekly report), kept small:
        var o = {}; Object.keys(d || {}).forEach(function (k) { o[k] = d[k]; });   // the full ones stay on the auto PC
        o.items = (d && d.items || []).slice(0, 12); return o;
      });
      h.drift = CHK && CHK.drift ? (function (dr) {            // menu drift from the last item check, lists shortened
        var o = JSON.parse(JSON.stringify(dr));
        ['toters', 'weevi'].forEach(function (s) { if (o[s]) ['missing', 'unlinked', 'missingOpts'].forEach(function (k) { if (Array.isArray(o[s][k])) o[s][k] = o[s][k].slice(0, k === 'unlinked' ? 15 : 25); }); });
        return o;
      })(CHK.drift) : null;
      var o = {}; o['bxv-health|' + hKey()] = h;
      try { chrome.storage.local.set(o); } catch (e) {}
    });
  }
  setTimeout(function () { try { healthTick(); } catch (e) {} setInterval(function () { try { healthTick(); } catch (e) {} }, 60000); }, 15000);
  setInterval(function () { try { spanPending(); } catch (e) {} }, 120000);
  try {   // test page: "Sync delivery times to Weevi now"
    chrome.storage.onChanged.addListener(function (c, a) {
      if (a === 'local' && c['bxv-span-force'] && c['bxv-span-force'].newValue && TEST_PAGE) spanTick([PAGE_BRAND || 'rd']);
    });
  } catch (e) {}
  /* 4.62.0: this page follows another brand's times (e.g. BT Hazmieh follows RD BDC1). If that brand's times stop
     coming (its PC off, page closed, sync stopped), say so: otherwise the linked times would just quietly vanish. */
  (function leadBanner() {
    var bar = null, t0 = Date.now(), seen = {};
    function leads() {
      var page = PAGE_BRAND || 'rd', out = [];
      (spanFollow() || []).forEach(function (r) {
        if (r && r.from && r.from.brand && r.from.brand !== page && Array.isArray(r.to) && r.to.some(function (t) { return t && t.brand === page; }) && out.indexOf(r.from.brand) < 0) out.push(r.from.brand);
      });
      return out;
    }
    function tick() {
      var msg = '';
      if (!readError && PAGE_KEY !== 'btb') leads().forEach(function (lb) {
        var T = leadTimes(lb), at = T ? Number(T.at) : 0;
        if (at) seen[lb] = Math.max(seen[lb] || 0, at);
        var last = seen[lb] || 0, quiet = Date.now() - (last || t0);
        var syncing = REMOTE && REMOTE.pcs && Object.keys(REMOTE.pcs).length;
        if (last ? quiet > 10 * 60000 : syncing && Date.now() - t0 > 10 * 60000) msg = '⚠ ' + lb.toUpperCase() + ' delivery times not received ' + (last ? 'for ' + Math.round(quiet / 60000) + ' min' : 'yet') + ': linked times on this page are paused. Check the ' + lb.toUpperCase() + ' PC (briefing page open, sync on).';
      });
      if (msg && !bar) { bar = el('div', 'bxv-leadbar'); bar.setAttribute('role', 'status'); app.insertBefore(bar, body); }
      if (bar) { bar.hidden = !msg; if (msg) bar.textContent = msg; }
    }
    setTimeout(function () { try { tick(); } catch (e) {} }, 12000);
    setInterval(function () { try { tick(); } catch (e) {} }, 30000);
  })();
  (function safeBanner() {
    var bar = null;
    function paint(on) {
      if (on && !bar) { bar = el('div', 'bxv-safebar', '🧪 SAFE TEST MODE: Toters and Weevi go through every step but never press Confirm / Apply. Nothing changes.'); document.body.appendChild(bar); }
      if (bar) bar.hidden = !on;
    }
    try {
      chrome.storage.local.get(['bxv-test-dryrun'], function (r) { paint(!!(r && r['bxv-test-dryrun'])); });
      chrome.storage.onChanged.addListener(function (c, a) { if (a === 'local' && c['bxv-test-dryrun']) paint(!!c['bxv-test-dryrun'].newValue); });
    } catch (e) {}
  })();
  setTimeout(function () { try { checkTick(); paintCheck(); } catch (e) {} }, 20000);
  setInterval(paintMe, 30000);                         // "Sync on" turns orange if the sync page stops
  setTimeout(function () { toBackground({ type: 'checkUpdate' }); }, 5000);

  // Show once which version is running after an update
  (function versionNotice() {
    var v = '';
    try { v = chrome.runtime.getManifest().version; } catch (e) { return; }
    var seen = load('bxv-version', '');
    store('bxv-version', v);
    if (seen && seen !== v) {
      showAlert('info', 'Briefing View updated to version ' + v + '.', false);
      setTimeout(function () { if (alertState.indexOf('info') === 0) clearAlert(); }, 10000);
    }
  })();

  read(true);
})();

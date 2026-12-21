/* Briefing View — step log (for testing and bug reports).
   Every part of the extension (briefing, background, Toters helper, Weevi helper)
   writes short lines here: what it did, for which item/branch, and how long it took.
   Kept only on this PC (chrome.storage.local), last 1500 lines per part.
   Exported from the briefing settings or the test page. Never sent anywhere. */
(function (g) {
  'use strict';
  if (g.BXLOG) return;
  var host = '';
  try { host = String((g.location && g.location.host) || ''); } catch (e) {}
  var SRC = /totersapp/.test(host) ? 'toters' : /weevi/.test(host) ? 'weevi'
    : (typeof g.document === 'undefined' ? 'background' : 'briefing');
  /* 4.42.8: each briefing page has its own key. The 4 briefing pages of an auto PC (and the sync / test page)
     all wrote "bxv-log-briefing" at the same time: read, add, write back, so one page's lines were lost when two
     wrote together. RD keeps the old name; readers take every "bxv-log-briefing…" key. */
  var PART = '';
  try {
    if (SRC === 'briefing') {
      var port = String((g.location && g.location.port) || ''), file = String((g.location && g.location.pathname) || '').replace(/^.*\//, '').replace(/\.html$/, '');
      PART = { '1113': '-dd', '1114': '-bt', '1115': '-btb' }[port] || (/^chrome-extension:/.test(String(g.location.protocol)) && /^(test|sync|report)$/.test(file) ? '-' + file : '');
    }
  } catch (e) { PART = ''; }
  var KEY = 'bxv-log-' + SRC + PART, MAX = 4000, buf = [], timer = null;
  var KEY_OK = /^bxv-log-[a-z]+(-[a-z]+)?$/;

  function clean(d) {
    if (d == null) return undefined;
    try { var s = JSON.stringify(d); return s.length > 600 ? s.slice(0, 600) + '…' : JSON.parse(s); } catch (e) { return String(d).slice(0, 300); }
  }
  /* 4.63.0: ONE writer. Before, every tab read the log, added its lines and wrote it back once a second; two tabs
     of the same part (the Toters tab and a Toters tab an agent opened, or two RD briefing tabs) overwrote each
     other's lines. Now the pages send their lines to the background, which writes every log in turn, one at a time.
     If the background cannot be reached, the page writes the lines itself (the old way). */
  var pend = {}, writing = false, wtimer = null;
  function add(k, lines) {
    pend[k] = (pend[k] || []).concat(lines);
    if (pend[k].length > 1500) pend[k] = pend[k].slice(-1500);
    if (!writing && !wtimer) wtimer = setTimeout(write, 500);
  }
  function write() {
    wtimer = null;
    var keys = Object.keys(pend);
    if (writing || !keys.length) return;
    var take = pend; pend = {}; writing = true;
    var done = function () { writing = false; if (Object.keys(pend).length && !wtimer) wtimer = setTimeout(write, 500); };
    try {
      chrome.storage.local.get(keys, function (r) {
        var o = {};
        keys.forEach(function (k) {
          var L = ((r && Array.isArray(r[k])) ? r[k] : []).concat(take[k]);
          o[k] = L.length > MAX ? L.slice(L.length - MAX) : L;
        });
        chrome.storage.local.set(o, function () { void chrome.runtime.lastError; done(); });
      });
    } catch (e) { done(); }
  }
  if (SRC === 'background') {
    try {
      chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
        if (!msg || msg.type !== 'bxlog' || !sender || sender.id !== chrome.runtime.id) return;
        if (typeof msg.k !== 'string' || !KEY_OK.test(msg.k) || !Array.isArray(msg.lines)) { reply({ ok: false }); return; }
        add(msg.k, msg.lines.slice(-300).filter(function (l) { return l && typeof l === 'object'; }));
        reply({ ok: true });
      });
    } catch (e) {}
  }
  function flush() {
    timer = null;
    if (!buf.length) return;
    var take = buf; buf = [];
    if (SRC === 'background') { add(KEY, take); return; }
    try {
      chrome.runtime.sendMessage({ type: 'bxlog', k: KEY, lines: take }, function (res) {
        if (chrome.runtime.lastError || !res || !res.ok) add(KEY, take);   // background asleep / reloading: write here
      });
    } catch (e) { add(KEY, take); }
  }
  g.BXLOG = function (ev, data) {
    try {
      buf.push({ t: Date.now(), s: SRC, e: String(ev).slice(0, 60), d: clean(data) });
      if (buf.length > 300) buf = buf.slice(-300);
      if (!timer) timer = setTimeout(flush, 1000);
    } catch (e) {}
  };
})(typeof self !== 'undefined' ? self : this);

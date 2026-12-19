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
  var KEY = 'bxv-log-' + SRC + PART, MAX = 4000, buf = [], timer = null, busy = false;

  function clean(d) {
    if (d == null) return undefined;
    try { var s = JSON.stringify(d); return s.length > 600 ? s.slice(0, 600) + '…' : JSON.parse(s); } catch (e) { return String(d).slice(0, 300); }
  }
  function flush() {
    timer = null;
    if (busy || !buf.length) return;
    var take = buf; buf = []; busy = true;
    try {
      chrome.storage.local.get([KEY], function (r) {
        var L = (r && r[KEY]) || [];
        L = L.concat(take);
        if (L.length > MAX) L = L.slice(L.length - MAX);
        var o = {}; o[KEY] = L;
        chrome.storage.local.set(o, function () { busy = false; void chrome.runtime.lastError; if (buf.length && !timer) timer = setTimeout(flush, 1000); });
      });
    } catch (e) { busy = false; }
  }
  g.BXLOG = function (ev, data) {
    try {
      buf.push({ t: Date.now(), s: SRC, e: String(ev).slice(0, 60), d: clean(data) });
      if (buf.length > 300) buf = buf.slice(-300);
      if (!timer) timer = setTimeout(flush, 1000);
    } catch (e) {}
  };
})(typeof self !== 'undefined' ? self : this);

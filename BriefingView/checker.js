/* Briefing View · Toters / Weevi checker (read only)
   Runs inside the Toters and Weevi tabs. When the briefing asks (through the
   background), it reads what is OFF right now, with the tab's own sign-in.
   It only READS (GET): it never changes, confirms or applies anything.

   Toters  "Unavailable Today" = unavailable_until later than now (items and modifiers).
           is_available = false = hidden on purpose (not a briefing change): reported apart.
   Weevi   products: "Sold out in branches"; options: "Not available in branches". */
(function () {
  'use strict';
  if (window.__bxvChecker) return;
  window.__bxvChecker = true;

  var HOST = location.hostname;
  var TOTERS_API = 'https://dashboard.toters-api.com/api';
  var MAX_PAGES = 150;                                 // a store has ~10 pages of 20 items; more than this = reported as partial

  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  // run fn over the list, n at a time; answers come back in the list's order (one failure fails the whole store, as before)
  function pool(list, n, fn) {
    var out = new Array(list.length), next = 0;
    function worker() { if (next >= list.length) return Promise.resolve(); var i = next++; return fn(list[i]).then(function (v) { out[i] = v; return worker(); }); }
    var ws = []; for (var k = 0; k < Math.min(n, list.length); k++) ws.push(worker());
    return Promise.all(ws).then(function () { return out; });
  }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  /* 4.63.0: names are matched the SAME way the helpers match them when they turn items off/on
     (toters.js key / weevi.js key): emojis and curly quotes ignored on Toters; accents, quotes and signs
     ignored on Weevi. Before, the check compared plain lowercase names, so an item the helper found
     ("Éclair" = "Eclair") showed as "not found" in the check. Keep in step with toters.js / weevi.js. */
  function tkey(s) { return norm(String(s == null ? '' : s).replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\uFE0F\u200D]/gu, '')).replace(/[\u2018\u2019\u02BC`´]/g, "'").toLowerCase(); }
  function fold(s) { s = String(s == null ? '' : s); try { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { return s; } }
  function wkey(s) {
    return norm(fold(s)).toLowerCase().replace(/[‘’ʼ`´]/g, "'").replace(/'n'/g, ' n ')
      .replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function lsJson(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } }

  function getJson(url, headers, ms) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctl ? setTimeout(function () { ctl.abort(); }, ms || 20000) : null;
    return fetch(url, { method: 'GET', headers: headers, credentials: 'omit', cache: 'no-store', signal: ctl ? ctl.signal : undefined })
      .then(function (r) {
        if (timer) clearTimeout(timer);
        if (r.status === 401 || r.status === 403) throw new Error('signed-out');
        if (!r.ok) throw new Error('http-' + r.status);
        return r.json();
      }, function (e) { if (timer) clearTimeout(timer); throw e; });
  }

  // "2026-12-02 02:00:00" is Lebanon time (same clock as this PC)
  function offToday(until) {
    if (!until) return false;
    var m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/.exec(String(until));
    if (!m) return false;
    return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime() > Date.now();
  }
  function stateOf(x) {
    if (!x) return null;
    if (x.is_available === false || x.is_visible === false) return 'hidden';
    return offToday(x.unavailable_until) ? 'off' : 'on';
  }

  /* ---------- Toters ---------- */
  async function scanToters(req) {
    var user = lsJson('ngStorage-user');
    var token = user && typeof user.token === 'string' ? user.token : '';
    if (!token) return { ok: false, why: 'Toters is not signed in' };
    var H = { Authorization: 'Bearer ' + token, Accept: 'application/json, text/plain, */*' };
    // signed in at all? (a store of another brand's account answers "not allowed" too)
    try { await getJson(TOTERS_API + '/user-info', H); }
    catch (e) { if (String(e && e.message) === 'signed-out') return { ok: false, why: 'Toters is not signed in' }; }
    var stores = {}, errors = [], other = [], partial = [];
    var list = (req && req.stores) || [];
    for (var s = 0; s < list.length; s++) {
      var st = list[s], sid = parseInt(st.storeId, 10);
      if (!sid) continue;
      try {
        // every item of the store. 4.42.5: page 1 first, then the other pages 3 at a time and with no pauses.
        // The old page-by-page loop slept 120 ms between calls: in a background tab Chrome stretches those
        // sleeps to 1 s or even 1 min, so a full RD check (10 stores + add-ons) ran past the 3-minute limit.
        var items = {};
        function take(si) {
          si.data.forEach(function (x) {
            var name = norm(x.item && x.item.ref);
            if (!name) return;
            var k = tkey(name), now = stateOf(x);
            var was = items[k];
            // same name twice (two categories): ON wins, then OFF, then hidden
            if (!was || now === 'on' || (now === 'off' && was.s === 'hidden')) items[k] = { n: name, s: now, id: x.item_id };
          });
        }
        function pageOf(n) {
          return getJson(TOTERS_API + '/stores/' + sid + '/items?page=' + n, H).then(function (j) {
            var si = j && j.data && j.data.store_items;
            if (!si || !Array.isArray(si.data)) throw new Error('bad-answer');
            return si;
          });
        }
        var first = await pageOf(1);
        var realLast = parseInt(first.last_page, 10) || 1;
        if (realLast > MAX_PAGES) partial.push((st.storeName || sid) + ' (' + MAX_PAGES + ' of ' + realLast + ' pages)');
        var last = Math.min(realLast, MAX_PAGES), rest = [];
        for (var pg = 2; pg <= last; pg++) rest.push(pg);
        var pages = await pool(rest, 2, pageOf);   // 2 at a time: fast, and leaves room for the agent's own Toters work
        [first].concat(pages).forEach(take);                // same order as before, so "ON wins" works the same
        // modifiers asked for this store: one add-ons call per item (3 at a time)
        var mods = {};
        var want = Array.isArray(st.mods) ? st.mods.slice(0, 40) : [];
        var byItem = {};
        want.forEach(function (m) { if (m && m.item) (byItem[tkey(m.item)] = byItem[tkey(m.item)] || []).push(m); });
        var names = Object.keys(byItem).filter(function (n) { return items[n] && items[n].id; });   // not sold in this store: skip
        var answers = await pool(names, 2, function (n) { return getJson(TOTERS_API + '/items/' + items[n].id + '/addons?store_id=' + sid, H); });
        names.forEach(function (n, i) {
          var a = answers[i];
          var groups = (a && a.data && a.data.item && a.data.item.addon_groups) || [];
          byItem[n].forEach(function (m) {
            var g = groups.filter(function (x) { return tkey(x.ref) === tkey(m.group); })[0];
            var o = g && (g.addon_options || []).filter(function (x) { return tkey(x.ref) === tkey(m.option); })[0];
            if (o) mods[[m.item, m.group, m.option].map(tkey).join('|')] = stateOf(o);
          });
        });
        var out = {};
        Object.keys(items).forEach(function (k) { out[k] = items[k].s === 'on' ? 1 : items[k].s === 'off' ? 0 : -1; });
        stores[sid] = { items: out, mods: mods };
      } catch (e) {
        var why = String(e && e.message || e);
        if (why === 'signed-out') other.push(st.storeName || sid);   // store of another Toters account (RD / DD / BT)
        else errors.push(st.storeName || sid);
      }
    }
    return { ok: true, stores: stores, failed: errors, otherAccount: other, partial: partial };
  }

  /* ---------- Weevi ---------- */
  async function scanWeevi(req) {
    var base = String(lsJson('ss-bk.theBaseUrl') || '').replace(/\/+$/, '');
    var info = lsJson('ss-bk.userinfo');
    var token = info && info.access_token;
    if (!base || !token) return { ok: false, why: 'Weevi is not signed in' };
    if (!/^https:\/\/[a-z0-9-]+\.weevi\.com$/i.test(base)) return { ok: false, why: 'Weevi address not recognised' };   // the sign-in never leaves weevi.com
    var want = ((req && req.apis) || []).map(function (a) { return String(a).replace(/\/+$/, ''); });
    if (want.length && want.indexOf(base) < 0) return { ok: false, why: 'Weevi is signed in to another brand' };
    var country = lsJson('ss-bk.countryId');
    var H = { Authorization: 'bearer ' + token, Accept: 'application/json, text/plain, */*' };
    var q = 'take=3000&skip=0&page=1&pageSize=3000';
    try {
      var p = await getJson(base + '/api/ekomproducts/GetAllByCountry?' + (country ? 'countryId=' + encodeURIComponent(country) + '&' : '') + q, H, 30000);
      await sleep(200);
      var o = await getJson(base + '/api/ekomcustomoptiontitles/GetAll?' + q, H, 30000);
      function list(s) { return String(s || '').split(',').map(norm).filter(Boolean); }
      var products = {}, options = {};
      ((p && p.Data) || []).forEach(function (x) {
        var t = wkey(x.title);
        if (!t || x.isPublished === false) return;       // unpublished copy: not on the menu, never touched
        var so = list(x.soldOutInBranches), na = list(x.notAvailableInBranches);
        var was = products[t];
        products[t] = was ? { so: was.so.filter(function (b) { return so.indexOf(b) >= 0; }), na: was.na } : { so: so, na: na };
      });
      ((o && o.Data) || []).forEach(function (x) {
        var t = wkey(x.title);
        if (!t || x.isPublished === false) return;
        var na = list(x.notAvailableInBranches);
        options[t] = options[t] ? options[t].filter(function (b) { return na.indexOf(b) >= 0; }) : na;
      });
      var part = [];
      function cut(x, what) {
        var n = ((x && x.Data) || []).length, tot = Number(x && (x.Total != null ? x.Total : x.total));
        if ((isFinite(tot) && tot > n) || n >= 3000) part.push(what + ' (' + n + (isFinite(tot) && tot > n ? ' of ' + tot : '+') + ')');
      }
      cut(p, 'products'); cut(o, 'options');
      return { ok: true, api: base, products: products, options: options, nProducts: ((p && p.Data) || []).length, partial: part };
    } catch (e) {
      var why = String(e && e.message || e);
      return { ok: false, why: why === 'signed-out' ? 'Weevi is not signed in' : 'Weevi did not answer (' + why + ')' };
    }
  }

  try {
    chrome.runtime.onMessage.addListener(function (msg, sender, reply) {
      if (!msg || msg.type !== 'bxvScan' || !sender || sender.id !== chrome.runtime.id) return;
      var run = /totersapp\.com$/.test(HOST) ? scanToters(msg.req) : /weevi\.com$/.test(HOST) ? scanWeevi(msg.req) : null;
      if (!run) return;
      run.then(function (r) { reply(r); }, function (e) { reply({ ok: false, why: String(e && e.message || e) }); });
      return true;                                       // answer comes later
    });
  } catch (e) { /* extension reloading */ }
})();

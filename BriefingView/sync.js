/* Briefing View — sync page (runs only on the responsible PCs, as a pinned tab)

   What it does
   - Writes this PC's file  <extension folder>/sync/<PC code>.json  with what this
     PC finished today: the Toters / Weevi done marks ("h|off|toters|…",
     "h|on|weevi|…") and the "Turned ON" ticks. Every PC reads these files
     (background.js, syncPull) and shows the same state.
   - Writes again a moment after anything changes, and every 30 s ("still alive").
   - Each PC writes only its own file, so two PCs never overwrite each other.

   Writing to disk needs Chrome's folder permission (File System Access). The
   folder is chosen once ("Connect sync folder") and remembered in IndexedDB.
   On older Chrome the permission ends when Chrome closes: after a restart the
   page shows the button again and one click gives it back.
   Status for the briefing: chrome.storage.local "bxv-sync-status"
     { state: 'on' | 'off' | 'wrong' | 'error' | 'idle', at, text }. */
'use strict';
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var KEEP_MS = 24 * 3600 * 1000;
  var dir = null, me = null, writing = false, again = false, timer = null, beat = null;
  var writes = 0, verified = false;
  var fails = 0, lastWrite = 0, lastBody = '';           // 4.42.4: retry quietly before asking; no needless writes

  /* ---------- IndexedDB: remember the chosen folder ---------- */
  function idb(mode, fn) {
    return new Promise(function (res, rej) {
      var open = indexedDB.open('bxv-sync', 1);
      open.onupgradeneeded = function () { open.result.createObjectStore('kv'); };
      open.onerror = function () { rej(open.error); };
      open.onsuccess = function () {
        var tx, r, out;
        try {
          tx = open.result.transaction('kv', mode);
          r = fn(tx.objectStore('kv'));                  // put() throws at once if the value cannot be stored
        } catch (e) { open.result.close(); rej(e); return; }
        if (r) r.onsuccess = function () { out = r.result; };
        tx.oncomplete = function () { open.result.close(); res(out); };
        tx.onerror = function () { open.result.close(); rej(tx.error); };
      };
    });
  }
  function getDir() { return idb('readonly', function (st) { return st.get('dir'); }).catch(function () { return null; }); }
  function saveDir(h) { return idb('readwrite', function (st) { return st.put(h, 'dir'); }); }
  function getHubDir() { return idb('readonly', function (st) { return st.get('hub'); }).catch(function () { return null; }); }
  function saveHubDir(h) { return idb('readwrite', function (st) { return st.put(h, 'hub'); }); }

  /* ---------- status (page + briefing) ---------- */
  function setState(state, text, detail) {
    var p = $('state');
    p.className = 'pill ' + (state === 'on' ? 'on' : state === 'off' ? 'off' : state === 'idle' ? 'idle' : 'bad');
    p.textContent = text;
    var m = $('msg');
    m.hidden = !detail;
    m.className = 'msg ' + (state === 'on' ? 'on' : state === 'off' ? 'off' : 'bad');
    m.textContent = detail || '';
    try { chrome.storage.local.set({ 'bxv-sync-status': { state: state, at: Date.now(), text: text } }); } catch (e) {}
  }
  var pickNext = false;                                // the button opens the folder chooser (folder replaced)
  function showButton(label, pickNew) {
    pickNext = !!pickNew;
    var b = $('connect');
    b.hidden = !label;
    if (label) b.textContent = label;
    $('change').hidden = !dir;
  }

  /* ---------- who is this PC ---------- */
  function ask(type) {
    return new Promise(function (res) {
      try { chrome.runtime.sendMessage({ type: type }, function (r) { void chrome.runtime.lastError; res(r || null); }); }
      catch (e) { res(null); }
    });
  }

  /* ---------- what to write ---------- */
  function collect() {
    return new Promise(function (res) {
      chrome.storage.local.get(null, function (all) {
        var now = Date.now(), h = {}, ack = {};
        Object.keys(all || {}).forEach(function (k) {
          var t = Number(all[k]);
          if (k.indexOf('h|') === 0 && t > now - KEEP_MS) h[k] = t;
        });
        var a = all && all['bxv-ack-sync'];
        if (a && typeof a === 'object') Object.keys(a).forEach(function (k) {
          var t = Number(a[k]);
          if (t > now - KEEP_MS) ack[k] = t;
        });
        var c = {};                                       // this PC's last Toters / Weevi check, one per briefing page
        Object.keys(all || {}).forEach(function (k) {
          var x = all[k];
          if (k.indexOf('bxv-check|') === 0 && x && typeof x === 'object' && Number(x.at) > now - 3600000) c[k.slice(10)] = x;
        });
        var tm = {};                                      // delivery times this PC sees, one per briefing page (linked branches)
        Object.keys(all || {}).forEach(function (k) {
          var x = all[k];
          if (k.indexOf('bxv-times|') === 0 && x && typeof x === 'object' && Number(x.at) > now - 600000) tm[k.slice(10)] = x;
        });
        var hl = {};                                      // Health report of this PC's briefing pages
        Object.keys(all || {}).forEach(function (k) {
          var x = all[k];
          if (k.indexOf('bxv-health|') === 0 && x && typeof x === 'object' && Number(x.at) > now - 2 * 3600000) hl[k.slice(11)] = x;
        });
        var rq = {}, mine = (all && all['bxv-req']) || {};      // buttons pressed on this PC (kept 30 min)
        Object.keys(mine).forEach(function (id) { var q = mine[id]; if (q && Number(q.at) > now - 30 * 60000) rq[id] = q; });
        var v = ''; try { v = chrome.runtime.getManifest().version; } catch (e) {}
        res({ format: 1, pc: me.code, v: v, updated: now, h: h, ack: ack, check: c, times: tm, health: hl, req: rq });
      });
    });
  }

  // Read back through the extension: proves the chosen folder is really <extension>/sync
  function readBack(stamp) {
    function once() {
      return fetch(chrome.runtime.getURL('sync/' + me.code + '.json') + '?t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { return d && Number(d.updated) >= stamp ? true : false; }, function () { return false; });
    }
    // 4.42.4: a shared drive can show the new file a few seconds late: look again before calling it the wrong folder
    function later(ms) { return new Promise(function (r) { setTimeout(r, ms); }).then(once); }
    return once().then(function (ok) { return ok || later(2000); }).then(function (ok) { return ok || later(5000); });
  }
  var wrongTimes = 0;

  function writeNow(force) {
    if (!dir || !me || !me.listed) return Promise.resolve();
    if (writing) { again = true; return Promise.resolve(); }
    var gap = Date.now() - lastWrite;
    if (!force && gap < 4000) { schedule(4000 - gap); return Promise.resolve(); }   // at most one write every 4 s
    writing = true;
    var data;
    var name = me.code + '.json';
    function put() {
      return dir.getFileHandle(name, { create: true }).then(function (fh) {
        return fh.createWritable();
      }).then(function (w) {
        return w.write(JSON.stringify(data)).then(function () { return w.close(); });
      });
    }
    var skipped = false;
    return collect().then(function (d) {
      data = d;
      var body = JSON.stringify(Object.assign({}, d, { updated: 0 }));
      if (!force && body === lastBody && Date.now() - lastWrite < 25000) { skipped = true; return; }   // nothing new: the 30 s heartbeat is enough
      lastBody = body;
      return put().catch(function (e) {
        // "state had changed since it was read from disk": the file was changed or replaced
        // outside Chrome (an update copied over the folder, antivirus, the network drive).
        // Start a new file and write again once.
        if (!e || (e.name !== 'InvalidStateError' && e.name !== 'InvalidModificationError')) throw e;
        return dir.removeEntry(name).catch(function () {}).then(put);
      });
    }).then(function () {
      if (skipped) return 'skip';
      writes++; fails = 0; lastWrite = Date.now();
      if (verified && writes % 10) return true;          // check the folder at the start and every 10 writes
      return readBack(data.updated);
    }).then(function (ok) {
      if (ok === 'skip') return;
      if (!ok && ++wrongTimes < 3) { verified = false; return; }   // say "wrong folder" only when it is seen 3 times in a row
      if (!ok) {
        verified = false;
        setState('wrong', 'Wrong folder',
          'This is not the "sync" folder inside the Briefing View folder, so the other PCs cannot see it. Press "Choose another folder" and pick Briefing View → sync.');
        return;
      }
      verified = true; wrongTimes = 0;
      try { chrome.storage.local.set({ 'bxv-sync-used': true }); } catch (e) {}
      $('last').textContent = new Date(data.updated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      setState('on', 'On', '');
      showButton('');
    }).catch(function (e) {
      var denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      var gone = e && (e.name === 'NotFoundError' || e.name === 'InvalidStateError' || e.name === 'InvalidModificationError');
      lastBody = '';                                     // write everything again next time
      // 4.42.4: the shared drive often drops a write for a moment. Try again by itself (10 s, 20 s, 40 s) and keep
      // showing it as connected; ask for a click only when it keeps failing, or when Chrome really took the permission away.
      if (!denied && ++fails <= 3) {
        setState('on', 'On · retrying', 'The shared drive did not take the last save (' + ((e && e.name) || 'error') + '). Trying again by itself in ' + (10 * Math.pow(2, fails - 1)) + ' s, nothing to do.');
        schedule(10000 * Math.pow(2, fails - 1));
        return;
      }
      if (denied) {
        setState('off', 'Off', 'Chrome needs your permission again to save in the sync folder.');
        showButton('Connect sync folder');
      } else if (gone) {
        // the folder itself was replaced (for example by copying a new version over it):
        // Chrome needs it to be chosen again
        // 4.40.10: show the exact error too (Dec 11: BT PC kept asking even after the right folder was chosen)
        setState('off', 'Reconnect needed',
          'The sync folder was replaced (usually by copying a new version of Briefing View over the old one). Press "Connect sync folder" and choose Briefing View → sync again. (If it was only the shared drive being busy, it reconnects by itself within a minute.) Details: ' +
          e.name + ' · ' + String(e.message || '').slice(0, 160) + ' · file ' + name);
        showButton('Reconnect sync folder');               // first tries the same folder (one click, no folder window)
      } else {
        setState('error', 'Cannot save', 'Could not save in the sync folder (' + ((e && (e.message || e.name)) || 'error') +
          '). Is the shared drive reachable? It will try again by itself.');
      }
    }).then(function () {
      writing = false;
      if (again) { again = false; schedule(300); }
    });
  }
  function schedule(ms) { clearTimeout(timer); timer = setTimeout(function () { writeNow(); }, ms); }

  function startWriting() {
    clearInterval(beat); fails = 0; lastBody = '';
    beat = setInterval(function () { writeNow(true); }, 30000);   // heartbeat: the others see this PC is alive
    return writeNow(true);
  }

  /* ---------- permission ---------- */
  function hasWrite(h) {
    if (!h || !h.queryPermission) return Promise.resolve(false);
    return h.queryPermission({ mode: 'readwrite' }).then(function (p) { return p === 'granted'; }, function () { return false; });
  }
  function connect(pickNew) {
    var step;
    if (dir && !pickNew) {
      step = dir.requestPermission({ mode: 'readwrite' }).then(function (p) {
        if (p !== 'granted') return null;
        // the remembered folder must still open; if it does not, ask for the folder (one window)
        return dir.getFileHandle('_bxv_test.tmp', { create: true }).then(function () { return dir.removeEntry('_bxv_test.tmp').catch(function () {}); })
          .then(function () { return dir; }, function () { return 'pick'; });
      });
    } else {
      if (!window.showDirectoryPicker) {
        setState('error', 'Not supported', 'This Chrome is too old for sync (Chrome 86 or newer is needed).');
        return;
      }
      step = window.showDirectoryPicker({ id: 'bxv-sync', mode: 'readwrite' }).then(function (h) {
        // keep the folder first: if Chrome refuses the write prompt now (the click is
        // too old after browsing), one more click on "Connect sync folder" is enough
        dir = h; verified = false;
        return saveDir(h).catch(function () {}).then(function () {
          return h.requestPermission({ mode: 'readwrite' });
        }).then(function (p) { return p === 'granted' ? h : null; });
      });
    }
    step.then(function (h) {
      if (h === 'pick') {
        setState('off', 'Choose the folder', 'The saved folder does not open any more. Press the button and choose Briefing View → sync.');
        showButton('Choose sync folder', true);
        return;
      }
      if (!h) {
        setState('off', 'Off', 'Writing was not allowed. Press the button and choose "Allow" / "Edit files".');
        showButton('Connect sync folder');
        return;
      }
      showButton('');
      setState('off', 'Connecting…', '');
      startWriting();
    }).catch(function (e) {
      if (e && e.name === 'AbortError') return;          // the agent closed the folder window
      setState('off', 'Off', 'The folder was not connected (' + ((e && (e.message || e.name)) || 'error') + '). Press the button and try again.');
      showButton('Connect sync folder');
    });
  }
  $('connect').addEventListener('click', function () { connect(pickNext); });
  $('change').addEventListener('click', function () { connect(true); });

  /* ---------- RD Operations hub: delays.js (RD auto PC only) ----------
     The briefing (RD page) puts in "bxv-hub-want" how many minutes each RD branch is above normal.
     Here they are written into delays.js next to RD_Operations.html, the file every hub reads every 20 s.
     Safe like the hubs themselves:
     - read the file first, change only the RD lines this PC manages, keep everything else;
     - a file that is there but cannot be read (busy, half written) = no write, try again in a minute;
       a missing file is only created in the real Operations folder (RD_Operations.html next to it);
     - an agent who changes that branch in the hub after us wins, until the briefing time changes;
     - a delay is cleared only when this PC set it ({del, ts} like the hub, so the clear travels). */
  var hub = null, hubBusy = false, hubAgain = false, hubTimer = null, hubBeat = null;
  var HUB_FILE = 'delays.js', HUB_WANT = 'bxv-hub-want', HUB_MINE = 'bxv-hub-mine';
  // 4.62.3: RD, DD and BT all write delays.js: any auto PC (its brands' own lines only)
  function rdAuto() { return !!(me && (me.autoBrands || []).some(function (b) { return b === 'rd' || b === 'dd' || b === 'bt'; })); }
  function hasOps() {                                  // the Operations folder: RD_, DD_ or BT_Operations.html next to delays.js
    var n = ['RD_Operations.html', 'DD_Operations.html', 'BT_Operations.html'];
    function one(i) { return i >= n.length ? Promise.reject(new Error('none')) : hub.getFileHandle(n[i], { create: false }).catch(function () { return one(i + 1); }); }
    return one(0);
  }
  function hubShow(state, text, detail, button) {
    $('hubrow').hidden = false;
    var p = $('hubstate');
    p.className = 'pill ' + (state === 'on' ? 'on' : state === 'off' ? 'off' : state === 'idle' ? 'idle' : 'bad');
    p.textContent = text;
    var m = $('hubmsg'); m.hidden = !detail; m.className = 'msg ' + (state === 'on' ? 'on' : state === 'off' ? 'off' : 'bad'); m.textContent = detail || '';
    var b = $('hubconnect'); b.hidden = !button; if (button) b.textContent = button;
    $('hubchange').hidden = !hub;
    try { chrome.storage.local.set({ 'bxv-hub-status': { state: state, at: Date.now(), text: text } }); } catch (e) {}
  }
  function parseDelays(t) {
    var i = t.indexOf('='), j = t.lastIndexOf('}');
    if (!/^\s*window\.RD_DELAYS\s*=/.test(t) || i < 0 || j < i) throw new Error('delays.js has an unknown format');
    var d = JSON.parse(t.slice(i + 1, j + 1));
    if (!d || typeof d.state !== 'object' || !d.state) throw new Error('delays.js has no state');
    if (!Array.isArray(d.log)) d.log = [];
    return d;
  }
  function readHub() {
    return hub.getFileHandle(HUB_FILE, { create: false }).then(function (fh) { return fh.getFile(); })
      .then(function (f) { return f.text(); })
      .then(function (t) {
        hubBase = t;                                       // exactly what was read: checked again just before writing
        if (!t.trim()) { var e = new Error('delays.js is empty right now (a hub may be saving it)'); e.name = 'Busy'; throw e; }
        return parseDelays(t);
      }, function (e) {
        if (!e || e.name !== 'NotFoundError') throw e;     // only a file that is really not there may be created
        return hasOps().then(function () {
          hubBase = null;
          return { v: 1, updated: 0, state: {}, log: [], fresh: true };
        }, function () { var w = new Error('wrong folder'); w.name = 'WrongFolder'; throw w; });
      });
  }
  // Read delays.js again right before writing: if a hub (or another PC) saved it after we read it, do NOT write
  // our older copy over theirs; merge again on top of the new file (hubAgain -> hubSync in 0.5 s).
  var hubBase = null;
  function hubUnchanged() {
    var before = hubBase;
    return hub.getFileHandle(HUB_FILE, { create: false }).then(function (fh) { return fh.getFile(); })
      .then(function (f) { return f.text(); }, function (e) { if (e && e.name === 'NotFoundError') return null; throw e; })
      .then(function (now) { return before == null ? now == null || !now.trim() : now === before; });
  }
  function hubWrite(text) {
    function put() {
      return hub.getFileHandle(HUB_FILE, { create: true }).then(function (fh) { return fh.createWritable(); })
        .then(function (w) { return w.write(text).then(function () { return w.close(); }); });
    }
    return put().catch(function (e) {                      // the drive or a hub held the file a moment: once more
      return new Promise(function (r) { setTimeout(r, 2000); }).then(put);
    });
  }
  function hubSync() {
    if (!hub || !rdAuto()) return Promise.resolve();
    if (hubBusy) { hubAgain = true; return Promise.resolve(); }
    hubBusy = true;
    var want, mine, wrote = [];
    return new Promise(function (res) { chrome.storage.local.get([HUB_WANT, HUB_WANT + '|rd', HUB_WANT + '|dd', HUB_WANT + '|bt', HUB_MINE], res); }).then(function (r) {
      mine = (r && r[HUB_MINE]) || {};
      // one list of full hub keys ("RD:BDC 1", "DD:DD Achrafieh", "BT:Badaro") from every brand whose briefing is open and fresh;
      // a brand with no fresh briefing is not touched at all
      want = { want: {} };
      var src = [['RD', r && (r[HUB_WANT + '|rd'] || r[HUB_WANT])], ['DD', r && r[HUB_WANT + '|dd']], ['BT', r && r[HUB_WANT + '|bt']]];
      src.forEach(function (x) { var w = x[1]; if (w && w.want && Date.now() - w.at <= 3 * 60000) Object.keys(w.want).forEach(function (n) { want.want[x[0] + ':' + n] = w.want[n]; }); });
      if (!Object.keys(want.want).length) {
        hubShow('idle', 'Waiting', 'Waiting for a briefing page (RD, DD or BT) on this PC. Nothing is changed in the hub meanwhile.');
        return null;
      }
      return readHub();
    }).then(function (d) {
      if (!d) return;
      var now = Date.now(), changed = false;
      Object.keys(want.want).forEach(function (name) {
        var k = name, m = Number(want.want[name]) || 0, e = d.state[k], my = mine[k];
        var live = e && !e.del ? Number(e.minutes) || 0 : 0;
        var touched = !!(e && my && Number(e.ts) > Number(my.ts));     // someone changed it in the hub after this PC
        if (m > 0) {
          if (my && my.want === m && touched) return;                   // the agent's change stays until the briefing changes
          if (live === m) { if (!my || my.want !== m) mine[k] = { want: m, ts: Number(e.ts) || now }; return; }
          var ts = Math.max(now, (e && Number(e.ts) || 0) + 1);
          d.state[k] = { minutes: m, reason: '', ts: ts };
          d.log.push({ id: k + '@' + ts + '@raise', k: k, act: 'raise', m: m, r: '', ts: ts });
          mine[k] = { want: m, ts: ts }; changed = true; wrote.push(name + ' +' + m);
        } else if (my) {
          if (!touched && live > 0) {
            var tc = Math.max(now, (e && Number(e.ts) || 0) + 1);
            d.state[k] = { del: true, ts: tc };
            d.log.push({ id: k + '@' + tc + '@clear', k: k, act: 'clear', m: 0, r: '', ts: tc });
            changed = true; wrote.push(name + ' normal');
          }
          delete mine[k];
        }
      });
      var save = {}; save[HUB_MINE] = mine;
      if (!changed) { chrome.storage.local.set(save); return 'same'; }
      d.updated = now; delete d.fresh;
      d.log = d.log.filter(function (x) { return x && Number(x.ts) > now - 36 * 3600000; });
      return hubUnchanged().then(function (same) {
        if (!same) { hubAgain = true; var c = new Error('delays.js was changed by a hub a moment ago, merging again'); c.name = 'Changed'; throw c; }
        return hubWrite('window.RD_DELAYS=' + JSON.stringify(d) + ';');
      }).then(function () {
        return readHub();                                  // read back: our lines must be there
      }).then(function (back) {
        var ok = Object.keys(want.want).every(function (name) {
          var k = name, x = back.state[k], y = d.state[k];
          return !y || (x && x.ts === y.ts);
        });
        if (!ok) throw new Error('delays.js did not keep the change (a hub saved at the same moment), trying again');
        chrome.storage.local.set(save);
        return 'wrote';
      });
    }).then(function (how) {
      if (!how) return;
      var active = Object.keys(want.want).filter(function (n) { return want.want[n] > 0; }).map(function (n) { return n + ' +' + want.want[n]; });
      $('hublast').textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) +
        (wrote.length ? ' · ' + wrote.join(', ') : '');
      hubShow('on', 'On', active.length ? 'Raised now: ' + active.join(', ') : '');
    }).catch(function (e) {
      var n = e && e.name;
      if (n === 'NotAllowedError' || n === 'SecurityError') hubShow('off', 'Off', 'Chrome needs your permission again for the Operations folder.', 'Connect Operations folder');
      else if (n === 'WrongFolder') hubShow('bad', 'Wrong folder', 'There is no Operations page (RD_, DD_ or BT_Operations.html) in this folder. Press "Choose another folder" and pick the folder with the Operations pages and delays.js.', 'Connect Operations folder');
      else if (n === 'NotFoundError' || n === 'InvalidStateError') hubShow('off', 'Choose the folder again', 'The Operations folder was replaced or moved. Choose it again.', 'Connect Operations folder');
      else if (n === 'Changed') hubShow('on', 'On', 'A hub saved delays.js at the same moment: merging again (no change is lost).');
      else hubShow('bad', 'Not saved', ((e && e.message) || 'error') + '. It tries again by itself every minute.');
    }).then(function () {
      hubBusy = false;
      if (hubAgain) { hubAgain = false; clearTimeout(hubTimer); hubTimer = setTimeout(hubSync, 500); }
    });
  }
  function hubStart() {
    clearInterval(hubBeat);
    hubBeat = setInterval(hubSync, 60000);
    return hubSync();
  }
  function hubConnect(pickNew) {
    var step;
    if (hub && !pickNew) step = hub.requestPermission({ mode: 'readwrite' }).then(function (p) { return p === 'granted' ? hub : null; });
    else {
      if (!window.showDirectoryPicker) { hubShow('bad', 'Not supported', 'This Chrome is too old (Chrome 86 or newer is needed).'); return; }
      step = window.showDirectoryPicker({ id: 'bxv-hub', mode: 'readwrite' }).then(function (h) {
        hub = h;
        return saveHubDir(h).catch(function () {}).then(function () { return h.requestPermission({ mode: 'readwrite' }); })
          .then(function (p) { return p === 'granted' ? h : null; });
      });
    }
    step.then(function (h) {
      if (!h) { hubShow('off', 'Off', 'Writing was not allowed. Press the button and choose "Allow" / "Edit files".', 'Connect Operations folder'); return; }
      hubShow('off', 'Connecting…', '');
      hubStart();
    }).catch(function (e) {
      if (e && e.name === 'AbortError') return;
      hubShow('off', 'Off', 'The folder was not connected (' + ((e && (e.message || e.name)) || 'error') + ').', 'Connect Operations folder');
    });
  }
  $('hubconnect').addEventListener('click', function () { hubConnect(!hub || $('hubstate').textContent === 'Wrong folder' || $('hubstate').textContent === 'Choose the folder again'); });
  $('hubchange').addEventListener('click', function () { hubConnect(true); });
  function hubBoot() {
    if (!rdAuto()) return;
    return getHubDir().then(function (h) {
      hub = h || null;
      if (!hub) { hubShow('off', 'Not connected', 'Press the button and choose the folder with the Operations pages and delays.js (Y:).', 'Connect Operations folder'); return; }
      return hasWrite(hub).then(function (ok) {
        if (ok) return hubStart();
        hubShow('off', 'Off', 'Chrome needs your permission again (after a restart). Press the button once.', 'Connect Operations folder');
      });
    });
  }

  /* ---------- start ---------- */
  function refreshRole() {
    return ask('whoAmI').then(function (r) {
      if (!r) return;
      me = r;
      $('code').textContent = r.code;
      var mine = (r.list || []).filter(function (x) { return x.code === r.code; })[0];
      $('role').textContent = !r.sharing ? 'Not set up (no responsible PCs in the editor)' :
        r.listed ? 'Responsible' + (mine && mine.name ? ' · ' + mine.name : '') :
        'Not responsible (this PC only reads)';
    });
  }
  try {
    chrome.tabs.getCurrent(function (t) {
      if (!t) return;
      chrome.storage.local.set({ 'bxv-sync-tab': t.id });
      // never let Chrome's Memory Saver put this tab to sleep (it would stop sharing)
      chrome.tabs.update(t.id, { autoDiscardable: false }, function () { void chrome.runtime.lastError; });
    });
  } catch (e) {}

  refreshRole().then(function () { if (me) hubBoot(); return null; }).catch(function () {});
  refreshRole().then(function () {
    if (!me) { setState('error', 'Error', 'The extension did not answer. Close this tab and open it again from the briefing.'); return; }
    if (!me.sharing || !me.listed) {
      setState('idle', 'Not needed', me.sharing ? 'Only the responsible PCs save. Add this PC\'s code in the links editor to make it responsible.' : '');
      return;
    }
    return getDir().then(function (h) {
      dir = h || null;
      if (!dir) { setState('off', 'Not connected', ''); showButton('Connect sync folder'); return; }
      return hasWrite(dir).then(function (ok) {
        if (ok) { showButton(''); setState('off', 'Connecting…', ''); return startWriting(); }
        setState('off', 'Off', 'Chrome needs your permission again (after a restart). Press the button once.');
        showButton('Connect sync folder');
      });
    });
  });

  // Save right after anything changes (an 86 done, an item turned on, a tick)
  chrome.storage.onChanged.addListener(function (ch, area) {
    if (area !== 'local') return;
    if ((ch[HUB_WANT] || ch[HUB_WANT + '|rd'] || ch[HUB_WANT + '|dd'] || ch[HUB_WANT + '|bt']) && hub) { clearTimeout(hubTimer); hubTimer = setTimeout(hubSync, 300); }
    if (Object.keys(ch).some(function (k) { return k.indexOf('h|') === 0 || k === 'bxv-ack-sync' || k.indexOf('bxv-check|') === 0 || k.indexOf('bxv-times|') === 0 || k.indexOf('bxv-health|') === 0 || k === 'bxv-req'; })) schedule(400);
  });
  // The role can change in the editor (a PC added / removed): check every minute
  setInterval(function () {
    var was = me && me.listed;
    refreshRole().then(function () { if (me && me.listed !== was) location.reload(); });
  }, 60000);
  window.addEventListener('pagehide', function () {
    try { chrome.storage.local.set({ 'bxv-sync-status': { state: 'off', at: Date.now(), text: 'Sync page closed' } }); } catch (e) {}
  });

  /* ---- Briefing picture by email (4.44.0) ----
     The briefing pages of the email PC hand their picture here ('mailPut'). Saved in the sync folder:
       mail\outbox\<day>_<time>\<picture>.png  and  request.json (To, CC, subject, the pages expected, the pictures)
     Send_Briefing_Email.ps1 (scheduled task on this PC) sends each folder through Outlook, moves it to mail\sent
     (or mail\failed) and writes mail\status.json, shown here. One save at a time (several pages answer together). */
  var mailQ = Promise.resolve();
  function safeName(x, max) { return String(x || '').replace(/[^A-Za-z0-9._-]/g, '_').slice(0, max || 60); }
  function mailFolder(create) {
    return dir.getDirectoryHandle('mail', { create: create }).then(function (m) {
      return m.getDirectoryHandle('outbox', { create: create }).then(function (o) { return { mail: m, outbox: o }; });
    });
  }
  function writeFile(folder, name, data) {
    return folder.getFileHandle(name, { create: true }).then(function (fh) { return fh.createWritable(); })
      .then(function (w) { return w.write(data).then(function () { return w.close(); }); });
  }
  function readJson(folder, name) {
    return folder.getFileHandle(name, { create: false }).then(function (fh) { return fh.getFile(); })
      .then(function (f) { return f.text(); }).then(function (t) { return JSON.parse(String(t).replace(/^\uFEFF/, '')); }).catch(function () { return null; });
  }
  function mailPut(msg) {
    if (!dir) return Promise.resolve({ ok: false, why: 'the sync folder is not connected on this PC (Health page)' });
    var slot = safeName(msg.slot, 60), page = /^(rd|dd|bt|btb)$/.test(msg.page) ? msg.page : 'x';
    var name = safeName(msg.name, 80); if (!/\.png$/i.test(name)) name += '.png';
    var m = msg.mail || {};
    return fetch(String(msg.dataUrl || '')).then(function (r) { return r.blob(); }).then(function (png) {
      if (!png || png.size < 200) throw new Error('empty picture');
      return mailFolder(true).then(function (F) {
        return F.outbox.getDirectoryHandle(slot, { create: true }).then(function (S) {
          return writeFile(S, name, png).then(function () { return readJson(S, 'request.json'); }).then(function (req) {
            req = req && typeof req === 'object' ? req : {};
            var now = Date.now();
            req.format = 1;
            req.slot = slot;
            req.time = String(msg.time || '').slice(0, 10);
            req.at = Number(msg.at) || now;
            req.created = req.created || now;
            req.updated = now;
            req.pc = me && me.code;
            req.to = String(m.to || '').slice(0, 1000);
            req.cc = String(m.cc || '').slice(0, 1000);
            req.subject = String(m.subject || '').slice(0, 200);
            req.body = String(m.body || '').slice(0, 3000);       // the email text (links editor), above the pictures
            req.expected = (Array.isArray(m.pages) ? m.pages : []).filter(function (x) { return /^(rd|dd|bt|btb)$/.test(x); });
            req.files = req.files && typeof req.files === 'object' ? req.files : {};
            req.files[page] = name;
            return writeFile(S, 'request.json', JSON.stringify(req, null, 1));
          });
        });
      });
    }).then(function () { return { ok: true }; }, function (e) {
      return { ok: false, why: 'could not save in the sync folder (' + String((e && (e.message || e.name)) || e).slice(0, 80) + ')' };
    });
  }
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || msg.type !== 'mailPut' || !sender || sender.id !== chrome.runtime.id) return;
    if (!dir) { sendResponse({ ok: false, why: 'the sync folder is not connected on this PC (Health page)' }); return; }
    mailQ = mailQ.then(function () { return mailPut(msg); }).then(function (r) { sendResponse(r); }, function () { sendResponse({ ok: false, why: 'error' }); });
    return true;
  });
  // what the Outlook script last did (mail\status.json), shown on this page and in the briefing settings
  function mailStatus() {
    if (!dir) return;
    dir.getDirectoryHandle('mail', { create: false }).then(function (m) {
      return Promise.all([readJson(m, 'status.json'), m.getDirectoryHandle('outbox', { create: false }).then(function (o) {
        var n = 0, it = o.keys ? o.keys() : null;
        if (!it) return 0;
        function next() { return it.next().then(function (x) { if (x.done) return n; n++; return next(); }); }
        return next();
      }).catch(function () { return 0; })]);
    }).then(function (r) {
      var st = r[0] || null, waiting = r[1] || 0, row = document.getElementById('mailrow');
      if (!row) return;
      row.hidden = false;
      var pill = document.getElementById('mailstate'), last = document.getElementById('maillast');
      var alive = st && Number(st.at) > Date.now() - 5 * 60000;
      var bad = st && st.lastError && (!st.lastSentAt || Number(st.lastErrorAt) > Number(st.lastSentAt));
      pill.className = 'pill ' + (!st ? 'idle' : !alive ? 'off' : bad ? 'bad' : 'on');
      pill.textContent = !st ? 'Not set up on this PC' : !alive ? 'Script not running' : bad ? 'Last email failed' : 'Ready';
      last.textContent = (st && st.lastSentAt ? new Date(Number(st.lastSentAt)).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + (st.lastSentSlot ? ' (' + st.lastSentSlot + ')' : '') : '–') +
        (waiting ? ' · ' + waiting + ' waiting' : '') + (bad ? ' · ' + String(st.lastError).slice(0, 140) : '');
      try { chrome.storage.local.set({ 'bxv-mail-status': { at: Date.now(), st: st, waiting: waiting } }); } catch (e) {}
    }).catch(function () { /* no mail folder yet: email not used on this PC */ });
  }
  setInterval(mailStatus, 60000);
  setTimeout(mailStatus, 5000);

  /* ---- Nightly step log for the manager (4.48.0) ----
     Every responsible PC (this page) saves its own step log once a night, from 00:15, in the sync folder:
       mail\logs\<night>\<PC code>.json          the last 26 hours of the step log (all parts, oldest first)
       mail\logs\<night>\<PC code>_summary.json  a short count of what happened and of every problem
     <night> = the day that just ended (at 00:15 on 17 Dec: 2026-12-16). A PC asleep at 00:15 saves when it is
     back, until 12:00. Send_Briefing_Email.ps1 -LogsOnly (the manager's PC, task "BriefingView Logs Email")
     zips them and emails them at 00:20. Nothing is sent from here: the file only goes to the shared folder. */
  /* 4.49.0: the times come from the links editor (Email > Nightly step logs > Times, default 00:20). Each PC saves
     5 min before every time (a PC that was asleep: up to 2 h after), in mail\logs\<date>_<HHmm>\. */
  var LOG_HOURS = 26, LOG_DONE = 'bxv-nightlog-done', LOG_BEFORE = 5 * 60000, LOG_LATE = 2 * 3600000;
  var logTimes = ['00:20'];
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function readLogTimes() {
    try { chrome.runtime.sendMessage({ type: 'getLinks' }, function (d) {
      void chrome.runtime.lastError;
      var t = d && d.logEmail && Array.isArray(d.logEmail.times) ? d.logEmail.times.filter(function (x) { return /^\d{2}:\d{2}$/.test(x); }) : [];
      logTimes = t.length ? t : ['00:20'];
    }); } catch (e) {}
  }
  // the slot to save now ('2026-12-17_1400'), or '' when no time is near
  function dueSlot(nowMs) {
    var best = '';
    logTimes.forEach(function (t) {
      for (var dd = -1; dd <= 1; dd++) {
        var x = new Date(nowMs); x.setDate(x.getDate() + dd); x.setHours(+t.slice(0, 2), +t.slice(3, 5), 0, 0);
        var send = x.getTime();
        if (nowMs >= send - LOG_BEFORE && nowMs < send + LOG_LATE)
          best = x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate()) + '_' + t.replace(':', '');
      }
    });
    return best;
  }
  var PROBLEM_EV = ['msg-bad', 'span-fail', 'span-unsure', 'span-stuck', 'span-target-pend-drop', 'span-target-too-big', 'dialog-stuck',
    'item-retry', 'task-wait', 'tab-recover', 'tab-unwell', 'tab-signed-out', 'fast-span-restore', 'page-not-open', 'error',
    'zones-off', 'zone-fix-fail', 'mail-put-fail', 'check-reload', 'tab-reload', 'briefing-empty'];
  var GOOD_EV = ['auto-run', 'auto-fix', 'task', 'confirmed', 'direct', 'direct-weevi', 'fast-span', 'span-saved', 'span-done', 'nightly-done', 'night-report'];
  function nightlyLog(force) {
    if (!dir || !me || !me.code || !me.listed) return;
    var night = dueSlot(Date.now());
    if (!night) { if (!force) return; var n0 = new Date(); night = n0.getFullYear() + '-' + pad2(n0.getMonth() + 1) + '-' + pad2(n0.getDate()) + '_' + pad2(n0.getHours()) + pad2(n0.getMinutes()); }
    chrome.storage.local.get(null, function (all) {
      var doneList = all && Array.isArray(all[LOG_DONE]) ? all[LOG_DONE] : [];
      if (!all || (!force && doneList.indexOf(night) >= 0)) return;
      var since = Date.now() - LOG_HOURS * 3600000, lines = [];
      Object.keys(all).forEach(function (k) {
        if (/^bxv-log-/.test(k) && Array.isArray(all[k])) all[k].forEach(function (x) { if (x && x.t >= since) lines.push(x); });
      });
      lines.sort(function (a, b) { return a.t - b.t; });
      var count = {}, problems = {}, examples = {}, parts = {};
      lines.forEach(function (x) {
        var e = String(x.e || ''), d = x.d && typeof x.d === 'object' ? x.d : {};
        parts[x.s || '?'] = (parts[x.s || '?'] || 0) + 1;
        var bad = PROBLEM_EV.indexOf(e) >= 0 || (e === 'confirmed' && d.ok === false) || (e === 'direct' && Array.isArray(d.left) && d.left.length) ||
          (e === 'direct-weevi' && d.ok === false) || (e === 'fast-span' && d.ok === false) || (/^deliver-/.test(e) && d.err);
        if (bad) {
          var key = e + (e === 'confirmed' ? ' (not confirmed)' : e === 'direct' || e === 'direct-weevi' || e === 'fast-span' ? ' (not all done fast)' : '');
          problems[key] = (problems[key] || 0) + 1;
          if (!examples[key]) examples[key] = new Date(x.t).toLocaleTimeString() + ' ' + JSON.stringify(x.d || '').slice(0, 160);
        } else if (GOOD_EV.indexOf(e) >= 0) count[e] = (count[e] || 0) + 1;
      });
      var ver = ''; try { ver = chrome.runtime.getManifest().version; } catch (e) {}
      var mine = (me.list || []).filter(function (x) { return x.code === me.code; })[0];
      var summary = { format: 1, night: night, pc: me.code, name: mine && mine.name || '', version: ver, saved: Date.now(),
        from: lines.length ? lines[0].t : null, to: lines.length ? lines[lines.length - 1].t : null, lines: lines.length,
        parts: parts, done: count, problems: problems, examples: examples };
      var body = JSON.stringify({ version: ver, pc: me.code, name: summary.name, night: night, exported: new Date().toString(),
        lines: lines.map(function (x) { return { t: x.t, time: new Date(x.t).toLocaleTimeString(), s: x.s, e: x.e, d: x.d }; }) });
      dir.getDirectoryHandle('mail', { create: true }).then(function (m) { return m.getDirectoryHandle('logs', { create: true }); })
        .then(function (L) { return L.getDirectoryHandle(night, { create: true }); })
        .then(function (N) {
          var code = String(me.code).replace(/[^A-Za-z0-9-]/g, '_');
          return writeFile(N, code + '.json', body).then(function () { return writeFile(N, code + '_summary.json', JSON.stringify(summary, null, 1)); });
        })
        .then(function () {
          if (!force) { var o = {}; o[LOG_DONE] = doneList.concat([night]).slice(-60); chrome.storage.local.set(o); }
          LOG_HERE('nightly-log-saved', { night: night, lines: lines.length, problems: Object.keys(problems).length });
        }, function (e) { LOG_HERE('nightly-log-fail', { night: night, why: String((e && (e.message || e.name)) || e).slice(0, 120) }); });
    });
  }
  function LOG_HERE(e, d) {
    try { if (window.BXLOG) window.BXLOG(e, d); } catch (x) {}
    try { chrome.storage.local.set({ 'bxv-nightlog-status': { at: Date.now(), ok: e === 'nightly-log-saved', d: d } }); } catch (x) {}
  }
  function paintLog() {
    var row = document.getElementById('logrow'); if (!row) return;
    row.hidden = !(dir && me && me.listed);
    chrome.storage.local.get(['bxv-nightlog-status'], function (r) {
      var st = r && r['bxv-nightlog-status'], el = document.getElementById('logstate'); if (!el) return;
      el.textContent = !st ? 'Not saved yet' : (st.ok ? 'Saved ' : 'FAILED ') + new Date(st.at).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) +
        (st.d && st.d.night ? ' (night ' + st.d.night + ')' : '') + (st.ok ? '' : ' · ' + String(st.d && st.d.why || ''));
    });
  }
  var lb = document.getElementById('lognow');
  if (lb) lb.addEventListener('click', function () {
    if (!dir) { alert('Connect the sync folder first.'); return; }
    nightlyLog(true); setTimeout(paintLog, 2500);
  });
  setInterval(function () { readLogTimes(); setTimeout(function () { nightlyLog(false); paintLog(); }, 1500); }, 60000);
  readLogTimes(); setTimeout(function () { nightlyLog(false); paintLog(); }, 15000);
})();

/* ---------- Health panel + delivery-time buttons ----------
   Reads this PC's own health ('bxv-health|<page>') and every other PC's (sync folder, through background.js
   syncPull). The buttons write a request into 'bxv-req'; the sync page saves it in this PC's sync file, and the
   brand's auto PC picks it up (briefing.js reqTick). The auto PC reports it back in its health ('reqs'). */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var NAMES = { rd: 'Roadster (RD)', dd: 'Deek Duke (DD)', bt: 'Bartartine (BT)' };
  var pending = null, myCode = '', myV = '';
  try { myV = chrome.runtime.getManifest().version; } catch (e) {}
  function ago(t) {
    if (!t) return 'never';
    var s = Math.round((Date.now() - t) / 1000);
    return s < 60 ? s + ' s ago' : s < 3600 ? Math.round(s / 60) + ' min ago' : Math.round(s / 3600) + ' h ago';
  }
  function clock(t) { var d = new Date(t), h = d.getHours(), m = d.getMinutes(); return (h % 12 || 12) + ':' + (m < 10 ? '0' : '') + m + (h < 12 ? ' AM' : ' PM'); }
  function vnum(v) { return String(v || '0').split('.').map(function (x) { return ('000' + (parseInt(x, 10) || 0)).slice(-4); }).join('.'); }
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function ask(type) {
    return new Promise(function (res) { try { chrome.runtime.sendMessage({ type: type }, function (r) { void chrome.runtime.lastError; res(r || null); }); } catch (e) { res(null); } });
  }

  function gather() {
    return Promise.all([ask('whoAmI'), ask('syncPull'), new Promise(function (res) { chrome.storage.local.get(null, function (a) { res(a || {}); }); })]).then(function (r) {
      var me = r[0] || {}, pull = r[1] || {}, all = r[2], pcs = [];
      myCode = me.code || '';
      var own = {};
      Object.keys(all).forEach(function (k) { if (k.indexOf('bxv-health|') === 0 && all[k] && Number(all[k].at) > Date.now() - 2 * 3600000) own[k.slice(11)] = all[k]; });
      pcs.push({ code: myCode, me: true, updated: Date.now(), v: myV, health: own });
      Object.keys(pull.pcs || {}).forEach(function (c) { var p = pull.pcs[c]; if (c !== myCode) pcs.push({ code: c, name: p.name, updated: p.updated, v: p.v, missing: p.missing, health: p.health || {} }); });
      return { me: me, pcs: pcs };
    });
  }

  /* 4.41.0 Health, redesigned: one short row per brand (status chips), its problems with what to do, last
     night's report. "Return to normal" lives in the
     settings panel only. */
  function brandState(st, br) {
    var autos = [];
    st.pcs.forEach(function (p) { Object.keys(p.health || {}).forEach(function (pk) { var h = p.health[pk]; if (h && h.brand === br && h.auto && pk !== 'btb') autos.push({ pc: p, h: h }); }); });
    autos.sort(function (a, b) { return b.h.at - a.h.at; });
    var a = autos[0], now = Date.now(), chips = [], probs = [];
    function chip(t, c) { chips.push({ t: t, c: c || '' }); }
    function prob(sev, what, fix) { probs.push({ sev: sev, what: what, fix: fix || '' }); }
    if (!a) {
      chip('No auto PC', 'err');
      prob('err', 'Nothing received from the ' + br.toUpperCase() + ' auto PC.', 'On that PC: open the ' + br.toUpperCase() + ' briefing page, keep the sync tab open and connected.');
      return { a: null, chips: chips, probs: probs };
    }
    var h = a.h, p = a.pc, alive = now - h.at < 5 * 60000;
    if (!alive) {   // everything else it says is old: show only this, so the list stays short and clear
      chip('Last seen ' + ago(h.at), 'err');
      prob('err', 'The ' + br.toUpperCase() + ' auto PC (' + p.code + ') stopped reporting ' + ago(h.at) + '.', 'Its briefing page may be closed, Chrome frozen or the PC off. Check ' + p.code + '.');
      probs[0].quiet = now - h.at;
      return { a: a, h: h, chips: chips, probs: probs };
    }
    // briefing
    if (h.read === 'ok') chip('Briefing ✓'); else if (h.read === 'empty') chip('Briefing empty', 'mute');
    else if (h.read === 'stale') { chip('Briefing stuck', 'err'); prob('err', 'The briefing page is not refreshing.', 'Press F5 on the ' + br.toUpperCase() + ' briefing page on ' + p.code + '.'); }
    else if (h.read === 'error') { chip('Briefing error', 'err'); prob('err', 'The briefing page cannot be read.', 'Press F5 on that page. If CaterInsight changed its page, send me the full details.'); }
    else chip('Briefing…', 'mute');
    // delivery times
    var v = h.verify || {}, late = !v.at || now - v.at > 25 * 60000;
    if (late) { chip('Times not checked', 'err'); prob('err', v.at ? 'Delivery times last checked ' + ago(v.at) + '.' : 'Delivery times were never checked.', 'The Weevi tab on ' + p.code + ' may be closed or signed out. Open Weevi there and sign in.'); }
    else if (v.failed) { chip('Times: ' + v.failed + ' failed', 'err'); prob('err', v.failed + ' branch(es) could not be set in the last check.', 'They are tried again by themselves. If it repeats, set them by hand in Weevi.'); }
    else chip('Times ✓ ' + clock(v.at) + (v.fixed ? ' · ' + v.fixed + ' fixed' : ''), v.fixed ? 'warn' : '');
    // items (Toters / Weevi check)
    var it = h.items;
    if (!it) chip('Items: no check yet', 'mute');
    else {
      var bad = [];
      [['Toters', it.toters], ['Weevi', it.weevi]].forEach(function (sd) {
        if (sd[1] && sd[1].ok === false && sd[1].why !== 'not used') { bad.push(sd[0]); prob('err', sd[0] + ' could not be checked (' + sd[1].why + ').', /reload/i.test(sd[1].why) ? 'Press F5 on the ' + sd[0] + ' tab on ' + p.code + '.' : /sign/i.test(sd[1].why) ? 'Sign in again on ' + sd[0] + ' on ' + p.code + '.' : 'Open ' + sd[0] + ' on ' + p.code + ' and keep it open.'); }
      });
      var miss = (it.stillOn || 0) + (it.stillOff || 0);
      if (miss) prob('warn', (it.stillOn ? it.stillOn + ' item(s) still ON that are 86' : '') + (it.stillOn && it.stillOff ? ', ' : '') + (it.stillOff ? it.stillOff + ' OFF but not 86' : '') + '.', 'Auto fixes them; if still listed in 10 min, do them by hand.');
      chip(bad.length ? 'Items: ' + bad.join(' + ') + ' down' : miss ? 'Items: ' + miss + ' to fix' : 'Items ✓', bad.length ? 'err' : miss ? 'warn' : '');
    }
    // night run
    var n = h.night, nf = n ? (Array.isArray(n.failed) ? n.failed.length : Number(n.failed) || 0) : 0;   // older PCs send a list
    var nightOk = n && n.e === 'nightly-done' && !nf && now - n.at < 26 * 3600000;
    chip(nightOk ? 'Night ✓' : n && n.e === 'nightly-done' && nf ? 'Night: ' + nf + ' not done' : 'Night ?', nightOk ? '' : n ? 'warn' : 'mute');
    // menu drift
    var d = h.drift, dm = d ? (d.toters ? d.toters.nMissing : 0) + (d.weevi ? d.weevi.nMissing + (d.weevi.nMissingOpts || 0) : 0) : null;
    if (d) {
      chip(dm ? 'Menu: ' + dm + ' broken link' + (dm > 1 ? 's' : '') : 'Menu ✓', dm ? 'warn' : '');
      if (dm) prob('warn', dm + ' link(s) point to names the menu no longer has: an 86 will not turn them off.',
        'Fix in the links editor ("A → B" = renamed to B): ' + [].concat(d.toters ? d.toters.missing.map(function (x) { return x + ' (Toters)'; }) : [], d.weevi ? d.weevi.missing.map(function (x) { return x + ' (Weevi)'; }).concat((d.weevi.missingOpts || []).map(function (x) { return x + ' (Weevi option)'; })) : []).slice(0, 8).join(', ') + (dm > 8 ? ' …' : ''));
    }
    // zones alerts (ledger)
    (Array.isArray(h.zones) ? h.zones : []).forEach(function (z) {
      prob('err', z.branch + ': Weevi zones ' + (z.off > 0 ? '+' : '') + z.off + ' min off.', 'Type ' + (z.off > 0 ? '-' : '+') + Math.abs(z.off) + ' in "Add/Remove time for all related zones" (Busy unchanged), Save, then "Fixed it".', z);
      probs[probs.length - 1].zone = z;
    });
    // 4.62.0: what Weevi has now (timing.js on the auto PC)
    (Array.isArray(h.timing) ? h.timing : []).forEach(function (t) {
      if (t.status === 'fail') prob('err', t.name + ': the delivery time is not set in Weevi yet.', 'Nothing for now, it keeps trying by itself. If this is still here in 15 minutes, set the time by hand in Weevi.');
      if (t.held && t.held.length) prob('warn', t.name + ': Weevi did not accept the time for ' + t.held.join(', ') + '.', 'In Weevi, open ' + t.name + ' and type the time for ' + (t.held.length > 1 ? 'these areas' : 'this area') + ' by hand (its normal time' + (t.extra ? ' + ' + t.extra + ' min' : '') + ').');
    });
    (h.config || []).slice(0, 4).forEach(function (c) { prob('warn', 'Setup: ' + c, 'Fix it in the links editor, then Save.'); });
    if (h.reset && h.reset.length) chip('Normal by button: ' + h.reset.length, 'warn');
    return { a: a, h: h, chips: chips, probs: probs };
  }
  /* 4.62.0 "Weevi now": per branch, the time wanted against what Weevi shows, and each zone's normal time
     with a "Relearn" button (the auto PC forgets that branch's normals and works them out again) */
  function weeviBox(h, br) {
    var T = Array.isArray(h && h.timing) ? h.timing : [], det = el('details', 'more wnow');
    var bad = T.filter(function (t) { return t.status === 'fail' || (t.held && t.held.length) || t.off; }).length;
    det.appendChild(el('summary', null, 'Weevi now · ' + (T.length ? T.length + ' branch' + (T.length > 1 ? 'es' : '') + (bad ? ' · ' + bad + ' not right' : ' · all right') : 'nothing checked yet')));
    if (!T.length) { det.appendChild(el('div', 'hl', 'Shows after the next delivery-time check (every 10 min).')); return det; }
    var tb = el('table', 'nt'), hd = el('tr');
    ['Branch', 'Wanted', 'Busy in Weevi', 'Zones right', 'State', 'Checked'].forEach(function (x) { hd.appendChild(el('th', null, x)); });
    tb.appendChild(hd);
    T.forEach(function (t) {
      var tr = el('tr'), zr = t.zones != null ? (t.zones - (t.off || 0)) + ' / ' + t.zones : '–';
      var stt = t.status === 'ok' ? '✓ right' : t.status === 'slow' ? '… Weevi slow' : t.status === 'fail' ? '✗ ' + String(t.why || '').slice(0, 60) : '…';
      tr.appendChild(el('td', null, t.name));
      tr.appendChild(el('td', 'n', t.target != null ? t.target + ' min' + (t.extra ? ' (+' + t.extra + ')' : '') : '–'));
      tr.appendChild(el('td', 'n', t.busyNow ? '+' + t.busyNow : 'off'));
      tr.appendChild(el('td', 'n' + (t.off ? ' warn' : ''), zr + (t.held && t.held.length ? ' · ' + t.held.length + ' refused' : '')));
      tr.appendChild(el('td', t.status === 'fail' ? 'err' : null, stt));
      tr.appendChild(el('td', 'n', ago(t.at)));
      tb.appendChild(tr);
    });
    det.appendChild(tb);
    var nd = el('details', 'more'); nd.appendChild(el('summary', null, 'Normal zone times (learned when the branch is at its normal time)'));
    T.forEach(function (t) {
      if (!Array.isArray(t.norm) || !t.norm.length) return;
      var row = el('div', 'nrow'), hdr = el('div', 'nhead');
      hdr.appendChild(el('b', null, t.name + (t.city ? ' · default city ' + t.city : '')));
      var rb = el('button', 'zbtn', 'Relearn'); rb.type = 'button';
      rb.title = 'Forget these normal times; the auto PC works them out again from Weevi';
      rb.addEventListener('click', function () {
        if (!window.confirm('Relearn the normal zone times of ' + t.name + '?\nUse this only if the numbers below look wrong.')) return;
        rb.disabled = true; rb.textContent = 'Sent…'; send('normals-reset', 'Relearn normals: ' + t.name, { brand: br, k: t.k }); setTimeout(refresh, 20000);
      });
      hdr.appendChild(rb); row.appendChild(hdr);
      row.appendChild(el('div', 'nlist', t.norm.map(function (z) { return z[0] + ' ' + (z[1] != null ? z[1] : '?') + (z[2] !== z[1] ? ' (now ' + z[2] + ')' : ''); }).join(' · ')));
      nd.appendChild(row);
    });
    det.appendChild(nd);
    return det;
  }
  function nightBox(h, br) {
    var days = Array.isArray(h && h.days) ? h.days : [], r = days[days.length - 1];
    var box = el('div', 'night');
    if (!r) { box.textContent = 'Night report: the first one comes after tonight\'s 00:10.'; return box; }
    var t = r.tot || {};
    box.appendChild(document.createTextNode('Last night (' + r.day + '): '));
    box.appendChild(el('b', null, t.n86 + ' items 86'));
    box.appendChild(document.createTextNode(' · ' + t.offH + ' h off' + (t.med != null ? ' · handled in ~' + t.med + ' min' : '') + ' · '));
    box.appendChild(el('b', null, t.raises + ' time raises'));
    box.appendChild(document.createTextNode(' (' + Math.round((t.raisedMin || 0) / 6) / 10 + ' h)' + (t.fix ? ' · ' + t.fix + ' fixed by itself' : '') + (t.fail ? ' · ' + t.fail + ' failed' : '')));
    var det = el('details', 'more'); det.appendChild(el('summary', null, 'Details'));
    var tb = el('table', 'nt'), hd = el('tr');
    ['Branch', '86', 'Hours off', 'Handled', 'Raises', 'Raised', 'Max', 'Fixed', 'Failed'].forEach(function (x) { hd.appendChild(el('th', null, x)); });
    tb.appendChild(hd);
    Object.keys(r.br || {}).sort().forEach(function (n) {
      var o = r.br[n], tr = el('tr');
      tr.appendChild(el('td', null, n));
      [o.n86, o.offH, o.med != null ? o.med + ' min' : '–', o.raises, o.raisedMin ? o.raisedMin + ' min' : '–', o.maxBusy ? '+' + o.maxBusy : '–', o.fix || '–', o.fail || '–'].forEach(function (x) { tr.appendChild(el('td', 'n', String(x))); });
      tb.appendChild(tr);
    });
    det.appendChild(tb);
    if ((r.items || []).length) {
      det.appendChild(el('div', null, 'Longest 86 items:'));
      var ul = el('ul');
      r.items.slice(0, 10).forEach(function (x) { ul.appendChild(el('li', null, x.b + ' · ' + x.i + ' · ' + x.h + ' h off' + (x.m != null ? ' · handled in ' + x.m + ' min' : ''))); });
      det.appendChild(ul);
    }
    box.appendChild(det);
    return box;
  }
  function render(st) {
    var box = $('hbrands'); box.textContent = '';
    var newest = st.pcs.reduce(function (m, p) { return vnum(p.v) > vnum(m) ? p.v : m; }, myV);
    var states = {}, totalProbs = 0;
    ['rd', 'dd', 'bt'].forEach(function (br) {
      var S = states[br] = brandState(st, br);
      var errs = S.probs.filter(function (x) { return x.sev === 'err'; }).length, warns = S.probs.length - errs;
      totalProbs += S.probs.length;
      /* 4.62.1: easy to read: one big status, four simple tiles, at most 3 problems shown with what to do,
         everything technical folded under "More details" */
      var c = el('div', 'brow' + (errs ? ' bad' : warns ? ' warnb' : '')), top = el('div', 'top');
      top.appendChild(el('div', 'name', NAMES[br]));
      top.appendChild(el('span', 'big ' + (errs ? 'bad' : warns ? 'off' : 'on'), errs ? '✗ Needs attention' : warns ? '⚠ Check ' + (warns > 1 ? warns + ' things' : '1 thing') : '✓ All good'));
      c.appendChild(top);
      var TILES = [['Briefing', /^Briefing/], ['Delivery times', /^Times/], ['Items', /^Items/], ['Night run', /^Night/]];
      var tl = el('div', 'tiles');
      if (!S.a || S.chips.some(function (x) { return /^(No auto PC|Last seen)/.test(x.t); })) {
        var t0 = el('div', 'tile err'); t0.appendChild(el('span', 'tl', 'Main PC')); t0.appendChild(el('span', 'tv', S.a ? 'Not reporting' : 'Not found')); tl.appendChild(t0);
      } else TILES.forEach(function (T) {
        var x = S.chips.filter(function (y) { return T[1].test(y.t); })[0], cls = x ? x.c : 'mute';
        var t = el('div', 'tile ' + (cls || 'ok')); t.appendChild(el('span', 'tl', T[0]));
        t.appendChild(el('span', 'tv', cls === 'err' ? 'Problem' : cls === 'warn' ? 'Check' : cls === 'mute' ? 'Waiting' : 'OK'));
        tl.appendChild(t);
      });
      c.appendChild(tl);
      if (S.probs.length) {
        var ul = el('ul', 'probs'), extra = null;
        S.probs.forEach(function (x, i) {
          var li = el('li', x.sev === 'warn' ? 'warn' : null);
          li.appendChild(el('span', 'pw', x.what));
          if (x.fix) { var f = el('span', 'fix'); f.appendChild(el('b', null, 'What to do: ')); f.appendChild(document.createTextNode(x.fix)); li.appendChild(f); }
          if (x.zone) {
            var b = el('button', 'zbtn', 'Fixed it'); b.type = 'button'; b.style.marginTop = '6px';
            b.addEventListener('click', function () { b.disabled = true; b.textContent = 'Sent…'; send('zones-ok', 'Zones fixed: ' + x.zone.branch, { brand: br, k: x.zone.k }); setTimeout(refresh, 20000); });
            li.appendChild(b);
          }
          if (i < 3) ul.appendChild(li);
          else { if (!extra) { extra = el('details', 'more'); extra.appendChild(el('summary', null, 'Show ' + (S.probs.length - 3) + ' more')); extra.appendChild(el('ul', 'probs')); } extra.lastChild.appendChild(li); }
        });
        c.appendChild(ul);
        if (extra) c.appendChild(extra);
      }
      if (S.a) {
        var md = el('details', 'more mdet'); md.appendChild(el('summary', null, 'More details'));
        md.appendChild(el('div', 'who', 'Main PC: ' + S.a.pc.code + ' · version ' + (S.a.pc.v || '?') + ' · last report ' + ago(S.a.h.at)));
        if (S.chips.length) { var ch = el('div', 'chips'); S.chips.forEach(function (x) { ch.appendChild(el('span', 'chip ' + x.c, x.t)); }); md.appendChild(ch); }
        if (S.h && Date.now() - S.h.at < 5 * 60000) md.appendChild(weeviBox(S.h, br));
        md.appendChild(nightBox(S.h, br));
        c.appendChild(md);
      }
      box.appendChild(c);
    });
    $('hsum').className = 'pill ' + (totalProbs ? 'bad' : 'on');
    $('hsum').textContent = totalProbs ? '⚠ ' + totalProbs + ' to check' : '✓ Everything OK';
    // PCs: only the ones that need something, the rest counted
    var pb = $('hpcs'); pb.textContent = '';
    var good = 0, flagged = [];
    st.pcs.forEach(function (p) {
      var quiet = p.me ? 0 : (p.missing || !p.updated ? Infinity : Date.now() - p.updated), known = p.v && p.v !== 'old';
      var off = quiet > 24 * 3600000, gone = quiet > 15 * 60000, old = !off && (!known || vnum(p.v) < vnum(newest));
      if (off) return;
      if (old || gone) flagged.push({ p: p, t: p.code + (p.me ? ' (this PC)' : '') + (old ? ' · old v' + (known ? p.v : '?') + ' → update' : '') + (gone ? ' · not seen ' + ago(p.updated) : ''), c: old ? 'err' : 'warn' });
      else good++;
    });
    pb.appendChild(el('b', null, 'PCs: '));
    pb.appendChild(el('span', 'chip', good + ' OK · v' + newest));
    flagged.forEach(function (f) { pb.appendChild(el('span', 'chip ' + f.c, f.t)); });
    // request feedback
    if (pending) {
      var doneBy = null;
      st.pcs.forEach(function (p) { Object.keys(p.health || {}).forEach(function (pk) { (p.health[pk].reqs || []).forEach(function (q) { if (q.id === pending.id) doneBy = { pc: p.code, at: q.done, brand: p.health[pk].brand }; }); }); });
      if (doneBy) { $('hreq').textContent = '✓ ' + pending.label + ': taken by ' + doneBy.pc + ' at ' + clock(doneBy.at) + '. The result shows within a minute or two.'; if (pending.brand !== 'all') pending = null; }
      else if (Date.now() - pending.at > 3 * 60000) $('hreq').textContent = '⚠ ' + pending.label + ': no auto PC took it yet. Check that the auto PC is on and its sync tab is connected.';
    }
  }
  /* ---------- Full check: every problem found, with what to do ---------- */
  var full = null;                                     // { id, at } while a full check runs
  function advice(text) {
    var t = String(text || '');
    if (/no-branch|not found in Weevi/i.test(t)) return 'This branch is not in Weevi\'s sold-out list (or its Weevi ID is wrong). Check the branch with your Weevi admin, then its Weevi ID in the editor.';
    if (/not in this item's add-ons/i.test(t)) return 'The ingredient link points to an add-on group this item does not have. Fix that link in the links editor.';
    if (/could not see it change/i.test(t)) return 'Toters answered slowly. Open that item in Toters and check it by hand once.';
    if (/SAVE did not finish|no answer|did not open/i.test(t)) return 'Weevi or Toters was slow. The self-check tries again by itself; if it keeps coming back, reload that tab.';
    if (/not signed in|sign in|login/i.test(t)) return 'Sign in again on that site on the auto PC.';
    if (/reload \(F5\)/i.test(t)) return 'Press F5 on that Toters / Weevi tab on the auto PC (from 4.39.9 it reloads by itself).';
    if (/Could not choose|by hand/i.test(t)) return 'Do this one item by hand once. If it repeats for the same item, send me the report.';
    return 'If it repeats, send me this report.';
  }
  function issues(st) {
    var out = [], now = Date.now();
    function add(sev, what, fix) { out.push({ sev: sev, what: what, fix: fix || '' }); }
    var newest = st.pcs.reduce(function (m, p) { return vnum(p.v) > vnum(m) ? p.v : m; }, myV);
    var offPcs = [];
    st.pcs.forEach(function (p) {
      var quiet = p.me ? 0 : (p.missing || !p.updated ? Infinity : now - p.updated), nm = p.code + (p.name ? ' (' + p.name + ')' : '');
      if (quiet > 24 * 3600000) { offPcs.push(nm); return; }             // off for more than a day: just listed below
      if (p.v && p.v !== 'old' && vnum(p.v) < vnum(newest)) add('red', nm + ' runs v' + p.v + ' (newest is v' + newest + ').', 'Update this PC to the newest version and press Reload on the extension.');
      else if (!p.v || p.v === 'old') add('red', nm + ' runs an old version (before 4.30).', 'Update this PC to the newest version.');
      if (quiet > 15 * 60000) add('amber', nm + ' has not sent anything since ' + ago(p.updated) + '.', 'Is the PC on, Chrome open, and its sync tab connected ("Sync on" green)?');
    });
    if (offPcs.length) add('info', 'Not used in the last 24 h: ' + offPcs.join(', ') + '.', 'Only a problem if one of them is an auto PC.');
    ['rd', 'dd', 'bt'].forEach(function (br) {
      var B = br.toUpperCase(), autos = [];
      st.pcs.forEach(function (p) { Object.keys(p.health || {}).forEach(function (pk) { var h = p.health[pk]; if (h && h.brand === br && h.auto && pk !== 'btb') autos.push({ pc: p, h: h, pk: pk }); }); });
      autos.sort(function (a, b) { return b.h.at - a.h.at; });
      if (!autos.length) { add('red', B + ': no auto PC is reporting.', 'On the ' + B + ' auto PC: open the ' + B + ' briefing page, check the extension is the newest version, and that the sync tab is connected.'); return; }
      var a = autos[0], h = a.h;
      if (now - h.at > 5 * 60000) add('red', B + ' auto PC (' + a.pc.code + ') last report ' + ago(h.at) + '.', 'Its briefing page may be closed or Chrome frozen. Check that PC.');
      if (h.read === 'stale') add('red', B + ' briefing is NOT refreshing on ' + a.pc.code + '.', 'Press F5 on the ' + B + ' briefing page on that PC.');
      if (h.read === 'error') add('red', B + ' briefing cannot be read on ' + a.pc.code + '.', 'Press "Original" to see the page; press F5. If CaterInsight changed its page, send me the report.');
      if (h.read === 'empty') add('info', B + ' briefing is empty (nothing posted yet).', 'Normal after the night reset. Linked times still apply.');
      var v = h.verify || {};
      if (!v.at || now - v.at > 25 * 60000) add('red', B + ' delivery times not checked for ' + ago(v.at) + '.', 'The Weevi tab on ' + a.pc.code + ' may be closed or signed out. Open Weevi there and sign in.');
      if (v.failed) add('red', B + ' delivery times: ' + v.failed + ' branch(es) could not be set in the last check.', 'See the details under ' + B + '. Set them by hand in Weevi if it repeats.');
      if (v.fixed) add('amber', B + ' delivery times: the last check found and fixed ' + v.fixed + ' branch(es).', 'Nothing to do. If it happens every check, someone may be changing Weevi by hand.');
      if (h.reset && h.reset.length) add('info', B + ': returned to normal by the button: ' + h.reset.join(', ') + '.', 'Press "Back to briefing times" to use the briefing times again.');
      var it = h.items;
      if (!it) add('amber', B + ': no Toters / Weevi item check yet on ' + a.pc.code + '.', 'Press "Run full check" again in a minute.');
      else {
        var sideFix = function (site, why) { return /reload/i.test(why) ? 'Press F5 on the ' + site + ' tab on ' + a.pc.code + '.' : /not open/i.test(why) ? 'Open ' + site + ' on ' + a.pc.code + ' (keep the tab open).' : 'Open ' + site + ' on ' + a.pc.code + ' and check you are signed in.'; };
        if (it.toters && it.toters.ok === false && it.toters.why !== 'not used') add('red', B + ': Toters could not be checked (' + it.toters.why + ').', sideFix('Toters Merchant', it.toters.why));
        if (it.weevi && it.weevi.ok === false && it.weevi.why !== 'not used') add('red', B + ': Weevi items could not be checked (' + it.weevi.why + ').', sideFix('Weevi', it.weevi.why));
        [['Toters', it.toters], ['Weevi', it.weevi]].forEach(function (sd) {
          if (sd[1] && sd[1].ok && sd[1].partial && sd[1].partial.length) add('amber', B + ': the ' + sd[0] + ' check was PARTIAL, not everything was read: ' + sd[1].partial.join(', ') + '.', 'Send me this report: the list is bigger than the check reads.');
        });
        if (it.stillOn || it.stillOff) add('amber', B + ': ' + (it.stillOn ? it.stillOn + ' item(s) still ON that are 86' : '') + (it.stillOn && it.stillOff ? ', ' : '') + (it.stillOff ? it.stillOff + ' back in stock still OFF' : '') + ' (checked ' + ago(it.at) + ').' + (it.ex && it.ex.length ? ' e.g. ' + it.ex.slice(0, 3).join('; ') : ''),
          'The auto-fix tries them by itself. If they are still listed in 10 minutes, do them by hand.');
      }
      (Array.isArray(h.timing) ? h.timing : []).forEach(function (t) {
        if (t.status === 'fail') add('red', B + ': ' + t.name + ' delivery time not set yet (' + t.why + ').', 'It is tried again by itself. If it stays, set it by hand in Weevi.');
        if (t.held && t.held.length) add('amber', B + ': ' + t.name + ' - Weevi refused zone(s) ' + t.held.join(', ') + '.', 'Type them in Weevi by hand (normal time' + (t.extra ? ' + ' + t.extra + ' min' : '') + '). The extension leaves them alone for 6 h.');
      });
      (h.config || []).forEach(function (c) { add('amber', B + ' setup: ' + c, 'Fix it in the links editor, then Save.'); });
      (Array.isArray(h.zones) ? h.zones : []).forEach(function (z) {
        add('red', B + ': ' + z.branch + ' Weevi zones ' + (z.off > 0 ? '+' : '') + z.off + ' min off (zones ' + (z.zones >= 0 ? '+' : '') + z.zones + ', Busy ' + (z.busy || 'off') + ').',
          'In Weevi → Branches → ' + z.branch + ' → Location Settings: type ' + (z.off > 0 ? '-' : '+') + Math.abs(z.off) + ' in "Add/Remove time for all related zones", keep Busy as it is, Save. Then press "Fixed it" in the ' + B + ' card.');
      });
      var n = h.night;
      var nfl = n ? (Array.isArray(n.failed) ? n.failed.length : Number(n.failed) || 0) : 0;   // 4.42.5: an empty list is not a failure
      if (n && n.e === 'nightly-done' && nfl) add('amber', B + ' night run: ' + nfl + ' item(s) could not be turned back on.', 'Check them in Weevi.');
      if (!n || now - n.at > 26 * 3600000) add(new Date().getHours() < 12 && !n ? 'amber' : 'info', B + ': no night run recorded in the last 24 h.', 'The night run is recorded from 4.39 on. If this still shows tomorrow morning, check the auto PC was on at 00:10.');
      var dr = h.drift;   // 4.41.0 menu drift: links that no longer match the live menus
      if (dr) {
        if (dr.toters && dr.toters.nMissing) add('red', B + ' Toters: ' + dr.toters.nMissing + ' linked item(s) not found on the menu: ' + dr.toters.missing.join(', '), 'An 86 cannot turn these off. "A → B" means Toters renamed it: change it to B in the links editor (Ingredients).');
        if (dr.weevi && dr.weevi.nMissing) add('red', B + ' Weevi: ' + dr.weevi.nMissing + ' product name(s) spelled differently in Weevi: ' + dr.weevi.missing.join(', '), 'In the links editor (Weevi tab) give the item its Weevi name.');
        if (dr.weevi && dr.weevi.nNotSold) add('info', B + ' Weevi: ' + dr.weevi.nNotSold + ' linked item(s) are not sold on Weevi (Toters only).', 'Normal: nothing to do.');
        if (dr.weevi && dr.weevi.nMissingOpts) add('red', B + ' Weevi: ' + dr.weevi.nMissingOpts + ' linked option(s) not found: ' + dr.weevi.missingOpts.join(', '), 'Fix the option names in the links editor.');
        var un = (dr.toters ? dr.toters.nUnlinked : 0) + (dr.weevi ? dr.weevi.nUnlinked : 0);
        if (un) add('info', B + ': ' + un + ' menu item(s) are not linked to any ingredient' + (dr.toters && dr.toters.unlinked.length ? ' (e.g. ' + dr.toters.unlinked.slice(0, 5).join(', ') + ')' : '') + '.', 'Only a problem if they should go off with an 86. Link them in the links editor if so.');
      }
      var seen = {};
      (h.fails || []).forEach(function (f) {
        var k = f.text.replace(/\d+/g, '#');
        if (seen[k]) return; seen[k] = 1;
        var fd = new Date(f.at), today = fd.toDateString() === new Date().toDateString();
        add(today ? 'amber' : 'info', B + ' ' + (today ? '' : 'yesterday ') + fd.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + ': ' + f.text, advice(f.text));
      });
    });
    var rank = { red: 0, amber: 1, info: 2 };
    return out.sort(function (x, y) { return rank[x.sev] - rank[y.sev]; });
  }
  function showReport(st, waiting) {
    var list = issues(st), ol = $('hissues');
    $('hreport').hidden = false; ol.textContent = '';
    if (waiting) { var w = el('li', null, '⏳ Checking now on every auto PC (about 1–2 minutes)… the list fills in as they answer.'); ol.appendChild(w); }
    if (!list.filter(function (x) { return x.sev !== 'info'; }).length && !waiting) ol.appendChild(el('li', 'ok', '✓ No problems found. Everything is working.'));
    list.forEach(function (x) {
      var li = el('li', x.sev === 'red' ? 'err' : x.sev === 'amber' ? 'warn' : null, (x.sev === 'red' ? '🔴 ' : x.sev === 'amber' ? '🟠 ' : 'ℹ ') + x.what);
      if (x.fix) li.appendChild(el('span', 'fix', '→ ' + x.fix));
      ol.appendChild(li);
    });
    $('hreport').dataset.text = 'Briefing View full check · ' + new Date().toLocaleString() + ' · from ' + myCode + ' v' + myV + '\n' +
      (list.length ? list.map(function (x, i) { return (i + 1) + '. [' + x.sev + '] ' + x.what + (x.fix ? '\n   → ' + x.fix : ''); }).join('\n') : 'No problems found.');
  }
  function refresh() { gather().then(function (st) { render(st); if (full) showReport(st, Date.now() - full.at < 120000); }).catch(function () {}); }

  function send(type, label, more) {
    var brand = more && more.brand || 'all', id = 'Q' + Date.now() + Math.random().toString(36).slice(2, 6);
    chrome.storage.local.get(['bxv-req'], function (r) {
      var all = (r && r['bxv-req']) || {}, now = Date.now();
      Object.keys(all).forEach(function (k) { if (!(all[k] && now - all[k].at < 30 * 60000)) delete all[k]; });
      all[id] = { id: id, type: type, brand: brand, at: now, by: myCode };
      if (more && more.k) all[id].k = String(more.k);
      chrome.storage.local.set({ 'bxv-req': all }, function () {
        pending = { id: id, at: now, brand: brand, label: label + ' (' + (brand === 'all' ? 'all brands' : brand.toUpperCase()) + ')' };
        $('hreq').textContent = '… ' + pending.label + ': sent at ' + clock(now) + ', waiting for the auto PC (up to about 30 s).';
      });
    });
  }
  $('hfull').addEventListener('click', function () {
    send('full', 'Full check');
    full = { at: Date.now() };
    gather().then(function (st) { showReport(st, true); });
    [20, 45, 75, 110, 130].forEach(function (s) { setTimeout(refresh, s * 1000); });
  });
  // Everything for a bug report in one file: the report, every PC's health (with each auto PC's recent key
  // events), and this PC's full step logs and delivery-time state. Nothing is sent anywhere: it is downloaded.
  $('hexport').addEventListener('click', function () {
    var b = $('hexport'); b.disabled = true; b.textContent = 'Preparing…';
    Promise.all([gather(), new Promise(function (res) { chrome.storage.local.get(null, function (a) { res(a || {}); }); })]).then(function (r) {
      var st = r[0], all = r[1], local = {}, logs = {};
      Object.keys(all).forEach(function (k) {
        if (k.indexOf('bxv-log-') === 0) logs[k.slice(8)] = all[k];
        else if (/^(bxv-span-|bxv-req|bxv-health\||bxv-check\||bxv-times\||bxv-sync-status|bxv-me$|bxv-pc$)/.test(k)) local[k] = all[k];
      });
      var data = { format: 'bxv-fullcheck', exported: new Date().toString(), from: myCode, version: myV,
        report: issues(st), pcs: st.pcs, thisPc: { state: local, logs: logs } };
      var blob = new Blob([JSON.stringify(data, null, 1)], { type: 'application/json' });
      var d = new Date(), pad = function (n) { return (n < 10 ? '0' : '') + n; };
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'BriefingView_fullcheck_' + d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + '_' + pad(d.getHours()) + pad(d.getMinutes()) + '_' + (myCode || 'PC') + '.json';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
      b.textContent = 'Downloaded ✓'; setTimeout(function () { b.disabled = false; b.textContent = 'Download full details'; }, 2500);
    }).catch(function () { b.disabled = false; b.textContent = 'Download full details'; });
  });
  $('hcopy').addEventListener('click', function () {
    var t = $('hreport').dataset.text || '';
    (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(function () { $('hcopy').textContent = 'Copied ✓'; setTimeout(function () { $('hcopy').textContent = 'Copy report'; }, 2000); },
      function () { window.prompt('Copy this report:', t); });
  });
  $('hweek').addEventListener('click', function () { try { window.open(chrome.runtime.getURL('report.html'), '_blank'); } catch (e) {} });
  refresh();
  setInterval(refresh, 15000);
})();


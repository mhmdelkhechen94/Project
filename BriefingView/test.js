/* Briefing View — TEST briefing page (test.html inside the extension).
   Works without the company network: it plays the CaterInsight briefing page
   (same #UpdatePanel1 / #lblTime, refreshed every second) and runs the real
   briefing.js on it. Toters / Weevi buttons send real jobs, exactly like work.
   With "Safe test mode" on, the helpers stop before Confirm / Apply. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  if (!(window.chrome && chrome.runtime && chrome.runtime.id)) {        // opened from a folder (file://), not from the extension
    document.getElementById('tp').hidden = false;
    var st = document.getElementById('tp-status'); st.className = 'bad';
    st.textContent = 'Wrong way to open this page. Open it from Chrome: right-click the Briefing View icon > Options ' +
      '(or chrome://extensions > Briefing View > Details > Extension options). The address must start with chrome-extension://';
    return;
  }
  var params = new URLSearchParams(location.search);
  var BRAND = /^(rd|dd|bt)$/.test(params.get('brand') || '') ? params.get('brand') : 'rd';
  window.__BXV_TEST_BRAND = BRAND;                       // briefing.js uses it instead of the page port
  document.title = 'TEST briefing · ' + BRAND.toUpperCase();

  var HTML_KEY = 'bxv-test-html-' + BRAND;
  var html = '', links = null, frozen = false;
  var src = $('lblTime');

  function status(t, bad) { var s = $('tp-status'); s.textContent = t || ''; s.className = bad ? 'bad' : ''; }
  function norm(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function key(s) { return norm(s).toLowerCase(); }
  function save() { var o = {}; o[HTML_KEY] = html; chrome.storage.local.set(o); }
  function clock(d) {
    var h = d.getHours(), m = d.getMinutes(), ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12; return h + ':' + (m < 10 ? '0' : '') + m + ' ' + ap;
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

  /* ---------- real names from the links file ---------- */
  function brandLinks() {
    if (!links) return null;
    return BRAND === 'rd' ? links : (links.brands && links.brands[BRAND]) || null;
  }
  function branchNames() {
    var out = [], seen = {};
    var add = function (n) { n = norm(n); if (n && !seen[key(n)]) { seen[key(n)] = 1; out.push(n); } };
    var L = brandLinks();
    if (L && L.branches) Object.keys(L.branches).forEach(function (k) { add(L.branches[k].branch); });
    var w = BRAND === 'rd' ? links && links.weevi : L && L.weevi;
    if (w && w.branches) Object.keys(w.branches).forEach(function (k) { add(w.branches[k].branch); });
    if (!out.length) out = [BRAND.toUpperCase() + ' Test Branch'];
    return out;
  }
  function itemNames() {
    var out = [], seen = {};
    var add = function (n) { n = norm(n); if (n && !seen[key(n)]) { seen[key(n)] = 1; out.push(n); } };
    var L = brandLinks();
    if (L && L.ingredients) Object.keys(L.ingredients).forEach(function (k) { add(L.ingredients[k].ingredient || k); });
    var ti = BRAND === 'rd' ? links && links.totersItems : L && L.totersItems;
    if (Array.isArray(ti)) ti.forEach(function (x) { if (x && x.name) add(x.name); });
    return out.sort();
  }

  /* ---------- the briefing text ---------- */
  function cleanBriefing() {
    var t = clock(new Date()), till = clock(new Date(Date.now() + 90 * 60000));
    return branchNames().map(function (b) { return esc(b) + '<br>Time Given: from ' + t + ' till ' + till + ' 30 min ' + t; }).join('<hr>');
  }
  // Add one line at the top of a branch (the briefing lists entries newest first)
  function addLine(branch, line) {
    var doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');
    var root = doc.body.firstChild, chunks = [[]];
    Array.prototype.forEach.call(root.childNodes, function (n) { if (n.nodeName === 'HR') chunks.push([]); else chunks[chunks.length - 1].push(n); });
    var target = null;
    chunks.forEach(function (nodes) {
      if (target || !nodes.length) return;
      var first = [];
      for (var i = 0; i < nodes.length && nodes[i].nodeName !== 'BR'; i++) first.push(nodes[i].textContent);
      if (key(first.join(' ')) === key(branch)) target = nodes;
    });
    if (target) {
      var br = null;
      for (var j = 0; j < target.length; j++) if (target[j].nodeName === 'BR') { br = target[j]; break; }
      var text = doc.createTextNode(line), br2 = doc.createElement('br');
      if (br) { root.insertBefore(text, br.nextSibling); root.insertBefore(br2, text.nextSibling); }
      else { var last = target[target.length - 1]; root.insertBefore(br2, last.nextSibling); root.insertBefore(text, br2.nextSibling); }
    } else {
      if (root.childNodes.length) root.appendChild(doc.createElement('hr'));
      root.appendChild(doc.createTextNode(branch)); root.appendChild(doc.createElement('br')); root.appendChild(doc.createTextNode(line));
    }
    html = root.innerHTML; save(); push();
  }
  function push() { if (!frozen) src.innerHTML = html; }   // same as the real page's refresh

  /* ---------- controls ---------- */
  function fill() {
    var sel = $('tp-branch'); sel.textContent = '';
    branchNames().forEach(function (b) { var o = document.createElement('option'); o.value = b; o.textContent = b; sel.appendChild(o); });
    var dl = $('tp-items'); dl.textContent = '';
    itemNames().forEach(function (n) { var o = document.createElement('option'); o.value = n; dl.appendChild(o); });
    $('tp-brand').value = BRAND;
  }
  function items() { return norm($('tp-item').value); }
  function need(v, what) { if (!v) { status('Type ' + what + ' first.', true); return false; } return true; }

  $('tp-toggle').addEventListener('click', function () { $('tp').hidden = !$('tp').hidden; });
  $('tp-close').addEventListener('click', function () { $('tp').hidden = true; });
  $('tp-brand').addEventListener('change', function () { location.search = '?brand=' + $('tp-brand').value; });

  $('tp-86').addEventListener('click', function () {
    var v = items(); if (!need(v, 'an item')) return;
    addLine($('tp-branch').value, '86 Items: ' + v + ' ' + clock(new Date()));
    status('86: ' + v + ' in ' + $('tp-branch').value);
  });
  $('tp-68').addEventListener('click', function () {
    var v = items(); if (!need(v, 'an item')) return;
    addLine($('tp-branch').value, '68 Items: ' + v + ' ' + clock(new Date()));
    status('Back in stock: ' + v + ' in ' + $('tp-branch').value);
  });
  $('tp-time').addEventListener('click', function () {
    var m = Math.max(5, Math.min(180, parseInt($('tp-min').value, 10) || 30)), now = new Date();
    addLine($('tp-branch').value, 'Time Given: from ' + clock(now) + ' till ' + clock(new Date(+now + 90 * 60000)) + ' ' + m + ' min ' + clock(now));
    status('Delivery time ' + m + ' min in ' + $('tp-branch').value);
  });
  $('tp-addnote').addEventListener('click', function () {
    var v = norm($('tp-note').value); if (!need(v, 'a note')) return;
    addLine($('tp-branch').value, 'Notes: ' + v + ' ' + clock(new Date()));
    status('Note added.');
  });
  $('tp-heavy').addEventListener('click', function () {
    var n = Math.max(1, Math.min(40, parseInt($('tp-heavyn').value, 10) || 8)), names = itemNames();
    if (!names.length) { status('No item names in the links file.', true); return; }
    if (!window.confirm('Add ' + n + ' real items as 86 in EVERY ' + BRAND.toUpperCase() + ' branch?' +
      ($('tp-dry').checked ? '' : '\n\nSafe test mode is OFF: Toters / Weevi buttons (and auto-run on an auto PC) will change REAL items.'))) return;
    branchNames().forEach(function (b) {
      for (var i = 0; i < n; i++) {
        var group = [], g = 1 + Math.floor(Math.random() * 3);
        for (var k = 0; k < g; k++) group.push(names[Math.floor(Math.random() * names.length)]);
        addLine(b, '86 Items: ' + group.join(', ') + ' ' + clock(new Date(Date.now() - Math.floor(Math.random() * 40) * 60000)));
      }
    });
    status('Heavy load added: ' + n + ' entries per branch.');
  });
  $('tp-clean').addEventListener('click', function () {
    if (!window.confirm('Replace the test briefing with a clean one (no 86 items)?')) return;
    html = cleanBriefing(); save(); push(); status('Clean briefing loaded.');
  });
  $('tp-snapfile').addEventListener('change', function (e) {
    var f = e.target.files && e.target.files[0]; if (!f) return;
    var r = new FileReader();
    r.onload = function () {
      try {
        var d = JSON.parse(r.result);
        if (!d || d.format !== 'bxv-snapshot' || typeof d.html !== 'string') throw new Error('not a Briefing View snapshot');
        var b = /^(rd|dd|bt)$/.test(d.brand) ? d.brand : BRAND;
        var o = {}; o['bxv-test-html-' + b] = d.html;
        chrome.storage.local.set(o, function () {
          if (b !== BRAND) location.search = '?brand=' + b;
          else { html = d.html; push(); status('Snapshot loaded (' + (d.saved || '') + ').'); }
        });
      } catch (err) { status('Could not load: ' + err.message, true); }
    };
    r.readAsText(f);
    e.target.value = '';
  });
  $('tp-freeze').addEventListener('change', function () {
    frozen = $('tp-freeze').checked;
    status(frozen ? 'Page refresh stopped. The briefing should warn after about 45 s.' : 'Page refresh running again.');
    push();
  });
  $('tp-dry').addEventListener('change', function () {
    chrome.storage.local.set({ 'bxv-test-dryrun': $('tp-dry').checked });
    status($('tp-dry').checked ? 'Safe test mode ON: nothing will be confirmed or applied.' : '⚠ Safe test mode OFF: Toters / Weevi changes are REAL now.', !$('tp-dry').checked);
  });
  $('tp-nightly').addEventListener('click', function () {
    var w = BRAND === 'rd' ? links && links.weevi : brandLinks() && brandLinks().weevi;
    if (!w || !w.api || !w.branches) { status('No Weevi settings for this brand in the links file.', true); return; }
    var seen = {}, list = [];
    Object.keys(w.branches).forEach(function (k) { var x = w.branches[k]; if (x && x.branchId && !seen[x.branchId]) { seen[x.branchId] = 1; list.push({ branchId: x.branchId, branchName: x.branchName || x.branch || k }); } });
    if (!window.confirm('Run the nightly Weevi job for ' + BRAND.toUpperCase() + ' (' + list.length + ' branches) now?' +
      ($('tp-dry').checked ? '\nSafe test mode is ON: it stops before Apply.' : '\n\n⚠ Safe test mode is OFF: every sold-out item and unavailable option will really be turned ON.'))) return;
    chrome.runtime.sendMessage({ type: 'weeviNightly', task: { quiet: false, groups: [{ api: w.api, brand: w.brand || BRAND.toUpperCase(), branches: list }] } },
      function () { void chrome.runtime.lastError; });
    status('Nightly job sent. Watch the Weevi tab.');
  });
  $('tp-span').addEventListener('click', function () {
    if (!window.confirm('Copy every ' + BRAND.toUpperCase() + ' branch\'s current delivery time from this test briefing to Weevi (Branches → Delivery Span)?' +
      ($('tp-dry').checked ? '\nSafe test mode is ON: it opens each branch and fills the time, then closes without saving.' : '\n\n⚠ Safe test mode is OFF: Weevi delivery times will REALLY change.'))) return;
    chrome.storage.local.set({ 'bxv-span-force': Date.now() });
    status('Delivery times sent. Watch the Weevi tab (Branches page).');
  });
  $('tp-cleardone').addEventListener('click', function () {
    chrome.storage.local.get(null, function (all) {
      var ks = Object.keys(all || {}).filter(function (k) { return /^h\|/.test(k); });
      chrome.storage.local.remove(ks, function () { status('Cleared ' + ks.length + ' done ticks. Reload the page to see it.'); });
    });
  });
  $('tp-exportlog').addEventListener('click', function () {
    chrome.storage.local.get(null, function (all) {
      var lines = [];
      Object.keys(all || {}).forEach(function (k) { if (/^bxv-log-/.test(k) && Array.isArray(all[k])) lines = lines.concat(all[k]); });
      lines.sort(function (a, b) { return a.t - b.t; });
      lines.forEach(function (x) { x.time = new Date(x.t).toLocaleTimeString(); });
      var d = new Date(), p = function (n) { return (n < 10 ? '0' : '') + n; };
      var a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([JSON.stringify({ version: chrome.runtime.getManifest().version, test: true, brand: BRAND, exported: d.toString(), lines: lines }, null, 1)], { type: 'application/json' }));
      a.download = 'BriefingView_log_TEST_' + d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + '_' + p(d.getHours()) + p(d.getMinutes()) + '.json';
      document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
      status('Log exported (' + lines.length + ' lines).');
    });
  });
  $('tp-clearlog').addEventListener('click', function () {
    chrome.storage.local.get(null, function (all) {
      var ks = Object.keys(all || {}).filter(function (k) { return /^bxv-log-/.test(k); });
      chrome.storage.local.remove(ks, function () { status('Log cleared.'); });
    });
  });

  /* ---------- start ---------- */
  function loadScript(file, cb) { var s = document.createElement('script'); s.src = file; s.onload = cb || null; document.body.appendChild(s); }
  function start() {
    chrome.storage.local.get([HTML_KEY, 'bxv-test-dryrun'], function (r) {
      // Safe test mode is ON the first time the test page opens
      if (!r || typeof r['bxv-test-dryrun'] !== 'boolean') { chrome.storage.local.set({ 'bxv-test-dryrun': true }); $('tp-dry').checked = true; }
      else $('tp-dry').checked = r['bxv-test-dryrun'];
      html = (r && r[HTML_KEY]) || cleanBriefing();
      fill(); push(); save();
      var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = 'briefing.css'; document.head.appendChild(css);
      loadScript('log.js', function () { loadScript('briefing.js'); });
      setInterval(push, 1000);                                   // the real page refreshes every second
      status($('tp-dry').checked ? 'Safe test mode is ON.' : '⚠ Safe test mode is OFF: changes are real.', !$('tp-dry').checked);
    });
  }
  chrome.runtime.sendMessage({ type: 'getLinks', force: false }, function (d) {
    void chrome.runtime.lastError;
    links = d || null;
    if (links) return start();
    fetch(chrome.runtime.getURL('toters-links.json')).then(function (r) { return r.json(); })
      .then(function (d2) { links = d2; }, function () {}).then(start);
  });
})();

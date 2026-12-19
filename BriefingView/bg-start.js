/* Briefing View — loads the background helper (bg-raf.js) into the Toters / Weevi
   page before the page's own scripts. First inline (instant); if the site blocks
   inline scripts, from the file. The inline copy below is generated from bg-raf.js. */
(function () {
  var CODE = "(function () {\n  if (window.__bxvBgRaf) return;\n  window.__bxvBgRaf = true;\n  try { document.documentElement.setAttribute('data-bxv-raf', '1'); } catch (e) {}\n  var nativeRaf = window.requestAnimationFrame, nativeCaf = window.cancelAnimationFrame;\n  if (!nativeRaf) return;\n  var ch = new MessageChannel(), queue = {}, order = [], nextId = 1e9, posted = false, winStart = 0, winCount = 0, waitingNative = {};\n  ch.port1.onmessage = function () {\n    posted = false;\n    var ids = order; order = [];\n    var now = performance.now();\n    ids.forEach(function (id) {\n      var cb = queue[id]; delete queue[id];\n      if (cb) { try { cb(now); } catch (e) { setTimeout(function () { throw e; }); } }\n    });\n  };\n  window.requestAnimationFrame = function (cb) {\n    if (!document.hidden) {                       // normal frame, remembered until it runs\n      var nid = nativeRaf.call(window, function (ts) { delete waitingNative[nid]; cb(ts); });\n      waitingNative[nid] = cb;\n      return nid;\n    }\n    var id = nextId++;\n    queue[id] = cb; order.push(id);\n    kick();\n    return id;\n  };\n  function kick() {\n    if (!posted) {\n      posted = true;\n      // at most ~30 quick frames a second; after that Chrome's (slower) timer, so a\n      // spinning loader cannot keep the PC busy while the tab is hidden\n      var now = Date.now();\n      if (now - winStart > 1000) { winStart = now; winCount = 0; }\n      if (++winCount <= 30) ch.port2.postMessage(0);\n      else setTimeout(function () { ch.port1.onmessage(); }, 34);\n    }\n  }\n  window.cancelAnimationFrame = function (id) {\n    if (queue[id]) { delete queue[id]; return; }\n    delete waitingNative[id];\n    return nativeCaf.call(window, id);\n  };\n  if (window.webkitRequestAnimationFrame) {\n    window.webkitRequestAnimationFrame = window.requestAnimationFrame;\n    window.webkitCancelAnimationFrame = window.cancelAnimationFrame;\n  }\n  document.addEventListener('visibilitychange', function () {\n    var h = document.documentElement;\n    if (h) h.classList.toggle('bxv-tab-hidden', document.hidden);\n    if (!document.hidden) return;\n    // frames asked for just before the tab was hidden would wait until it is back: run them now\n    Object.keys(waitingNative).forEach(function (k) {\n      var id = +k, cb = waitingNative[k]; delete waitingNative[k];\n      nativeCaf.call(window, id);\n      queue[id] = cb; order.push(id);\n    });\n    if (order.length) kick();\n  });\n  var st = document.createElement('style');\n  st.textContent = 'html.bxv-tab-hidden *, html.bxv-tab-hidden *::before, html.bxv-tab-hidden *::after {' +\n    'transition-duration: 0s !important; transition-delay: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }';\n  (document.head || document.documentElement).appendChild(st);\n  if (document.hidden && document.documentElement) document.documentElement.classList.add('bxv-tab-hidden');\n})();\n";
  try {
    var s = document.createElement('script');
    s.textContent = CODE;
    (document.head || document.documentElement).appendChild(s);
    s.remove();
  } catch (e) {}
  if (document.documentElement && document.documentElement.getAttribute('data-bxv-raf') === '1') return;
  try {
    var f = document.createElement('script');
    f.src = chrome.runtime.getURL('bg-raf.js');
    f.onload = function () { f.remove(); };
    (document.head || document.documentElement).appendChild(f);
  } catch (e) {}
})();

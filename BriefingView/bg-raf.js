/* Briefing View — keeps Toters / Weevi working while their tab is in the background.
   Chrome stops requestAnimationFrame in hidden tabs, and AngularJS (Toters) and
   kendo (Weevi) wait for it before a window finishes opening. Loaded before the
   page's own scripts: while the tab is hidden, animation frames run straight away
   (through a MessageChannel, which Chrome does not throttle). While the tab is
   visible nothing changes. Also turns CSS animations off while hidden. */
(function () {
  if (window.chrome && chrome.runtime && typeof chrome.runtime.getManifest === 'function') return;   // old Chrome: this copy is in the extension's world, the page copy is injected separately
  if (window.__bxvBgRaf) return;
  window.__bxvBgRaf = true;
  try { document.documentElement.setAttribute('data-bxv-raf', '1'); } catch (e) {}
  var nativeRaf = window.requestAnimationFrame, nativeCaf = window.cancelAnimationFrame;
  if (!nativeRaf) return;
  var ch = new MessageChannel(), queue = {}, order = [], nextId = 1e9, posted = false, winStart = 0, winCount = 0, waitingNative = {};
  ch.port1.onmessage = function () {
    posted = false;
    var ids = order; order = [];
    var now = performance.now();
    ids.forEach(function (id) {
      var cb = queue[id]; delete queue[id];
      if (cb) { try { cb(now); } catch (e) { setTimeout(function () { throw e; }); } }
    });
  };
  window.requestAnimationFrame = function (cb) {
    if (!document.hidden) {                       // normal frame, remembered until it runs
      var nid = nativeRaf.call(window, function (ts) { delete waitingNative[nid]; cb(ts); });
      waitingNative[nid] = cb;
      return nid;
    }
    var id = nextId++;
    queue[id] = cb; order.push(id);
    kick();
    return id;
  };
  function kick() {
    if (!posted) {
      posted = true;
      // at most ~30 quick frames a second; after that Chrome's (slower) timer, so a
      // spinning loader cannot keep the PC busy while the tab is hidden
      var now = Date.now();
      if (now - winStart > 1000) { winStart = now; winCount = 0; }
      if (++winCount <= 30) ch.port2.postMessage(0);
      else setTimeout(function () { ch.port1.onmessage(); }, 34);
    }
  }
  window.cancelAnimationFrame = function (id) {
    if (queue[id]) { delete queue[id]; return; }
    delete waitingNative[id];
    return nativeCaf.call(window, id);
  };
  if (window.webkitRequestAnimationFrame) {
    window.webkitRequestAnimationFrame = window.requestAnimationFrame;
    window.webkitCancelAnimationFrame = window.cancelAnimationFrame;
  }
  document.addEventListener('visibilitychange', function () {
    var h = document.documentElement;
    if (h) h.classList.toggle('bxv-tab-hidden', document.hidden);
    if (!document.hidden) return;
    // frames asked for just before the tab was hidden would wait until it is back: run them now
    Object.keys(waitingNative).forEach(function (k) {
      var id = +k, cb = waitingNative[k]; delete waitingNative[k];
      nativeCaf.call(window, id);
      queue[id] = cb; order.push(id);
    });
    if (order.length) kick();
  });
  var st = document.createElement('style');
  st.textContent = 'html.bxv-tab-hidden *, html.bxv-tab-hidden *::before, html.bxv-tab-hidden *::after {' +
    'transition-duration: 0s !important; transition-delay: 0s !important; animation-duration: 0s !important; animation-delay: 0s !important; }';
  (document.head || document.documentElement).appendChild(st);
  if (document.hidden && document.documentElement) document.documentElement.classList.add('bxv-tab-hidden');
})();

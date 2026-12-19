/* Briefing View — runs inside the Toters page. It only clicks an element that
   the Briefing View helper marked with data-bxt-click, exactly like the agent's
   own click. It never clicks "Confirm changes". */
(function () {
  if (window.chrome && chrome.runtime && typeof chrome.runtime.getManifest === 'function') return;   // old Chrome: this copy is in the extension's world, the page copy is injected separately
  if (window.__bxtPageHelper) return;
  window.__bxtPageHelper = true;
  document.addEventListener('bxt-click', function () {
    var el = document.querySelector('[data-bxt-click]');
    if (!el) return;
    el.removeAttribute('data-bxt-click');
    if (/confirm changes/i.test(el.textContent || '')) return;
    el.click();
    document.documentElement.setAttribute('data-bxt-clicked', '1');
  });
})();

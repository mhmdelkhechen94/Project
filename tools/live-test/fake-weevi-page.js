/* Fake dash.weevi.com page: just enough of Weevi's Branches screen (Kendo grid + Angular form) for weevi-page.js. */
(function () {
  localStorage.setItem('ss-bk.theBaseUrl', JSON.stringify('https://api.weevi.com'));
  localStorage.setItem('ss-bk.userinfo', JSON.stringify({ access_token: 'test-token', token_type: 'bearer' }));
  localStorage.setItem('ss-bk.countryId', JSON.stringify(1));
  if (!location.hash) location.hash = '#/branches?type=locations';
  var API = 'https://api.weevi.com', H = { Authorization: 'bearer test-token' };
  function getAll() { return fetch(API + '/api/branches/GetAll?countryId=1&_=' + Date.now(), { headers: H, cache: 'no-store' }).then(function (r) { return r.json(); }); }

  /* ---- Kendo-like grid ---- */
  var rows = [], handlers = {};
  var table = document.createElement('table'); table.className = 'tableGrid';
  var tbody = document.createElement('tbody'); table.appendChild(tbody); document.body.appendChild(table);
  function draw() {
    tbody.textContent = '';
    rows.forEach(function (b) {
      var tr = document.createElement('tr'); tr.__item = b;
      var td = document.createElement('td'); td.textContent = b.title + ' · ' + b.deliverySpan + ' min · Busy ' + (b.isRush ? b.rushDeliverySpan : 'off');
      var ls = document.createElement('div'); ls.textContent = 'Location Settings'; ls.style.cursor = 'pointer';
      ls.addEventListener('click', function () { openForm(b.id); });
      td.appendChild(ls); tr.appendChild(td); tbody.appendChild(tr);
    });
  }
  function load() {
    return getAll().then(function (a) { rows = a.filter(function (x) { return x.elementType !== 'polygon'; }); draw();
      setTimeout(function () { var h = handlers.dataBound || []; handlers.dataBound = []; h.forEach(function (f) { f(); }); }, 50); });
  }
  var ds = { data: function () { return rows; }, view: function () { return rows; }, total: function () { return rows.length; }, pageSize: function () { return 500; },
    filter: function () { return null; }, sort: function () { return []; }, query: function () { load(); }, read: function () { load(); } };
  var grid = { dataSource: ds, tbody: [tbody], one: function (e, f) { (handlers[e] = handlers[e] || []).push(f); }, dataItem: function (tr) { return tr.__item; } };
  function wrap(x) { return { first: function () { return this; }, data: function (k) { return k === 'kendoGrid' && x === '.tableGrid' ? grid : null; }, trigger: function () { return this; }, val: function () { return this; } }; }
  window.jQuery = wrap;

  /* ---- Angular-like: injector ($http) and the Location Settings form scope ---- */
  var inj = { get: function (n) { if (n === '$http') return { get: function (url) { return fetch(url, { headers: H, cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (d) { return { data: d }; }); } }; } };
  window.angular = { element: function (el) { return { injector: function () { return inj; }, scope: function () { return el && el.__scope; } }; } };

  var form = null;
  function field(model, tag, type) { var e = document.createElement(tag); if (type) e.type = type; e.setAttribute('ng-model', model); return e; }
  function openForm(id) {
    if (form) return;
    fetch(API + '/api/branches/getbyid?id=' + id + '&countryId=1', { headers: H, cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (j) {
      var b = j.model; b.deliverySpanDay = Math.floor(b.deliverySpan / 1440); b.deliverySpanHour = Math.floor((b.deliverySpan % 1440) / 60); b.deliverySpanMinute = b.deliverySpan % 60;
      var r = b.rushDeliverySpan || 0; b.rushDeliverySpanDay = Math.floor(r / 1440); b.rushDeliverySpanHour = Math.floor((r % 1440) / 60); b.rushDeliverySpanMinute = r % 60;
      b.deliverySpanChanges = '';
      var box = document.createElement('div'); box.className = 'editSlider-container'; box.style.cssText = 'position:fixed;left:200px;top:50px;width:400px;height:300px;background:#eee';
      var sc = { branch: b, $apply: function (fn) { fn(); sync(); }, $parent: null };
      var d = field('branch.deliverySpanDay', 'input'), h = field('branch.deliverySpanHour', 'input'), m = field('branch.deliverySpanMinute', 'input');
      var rush = field('branch.isRush', 'input', 'checkbox'), ch = field('branch.deliverySpanChanges', 'input');
      [d, h, m, rush, ch].forEach(function (e) { e.__scope = sc; box.appendChild(e); });
      function sync() { d.value = String(b.deliverySpanDay); h.value = String(b.deliverySpanHour); m.value = String(b.deliverySpanMinute); rush.checked = !!b.isRush; ch.value = b.deliverySpanChanges == null ? '' : String(b.deliverySpanChanges); }
      rush.addEventListener('click', function () { b.isRush = rush.checked; });
      ch.addEventListener('input', function () { b.deliverySpanChanges = ch.value; });
      var bar = document.createElement('div');
      var save = document.createElement('button'); save.textContent = 'SAVE'; save.setAttribute('ng-click', 'SubmitBranchForm(submissionOptions.saveAndGoBack)');
      var cancel = document.createElement('button'); cancel.textContent = 'CANCEL'; cancel.className = 'btn-cancel';
      save.addEventListener('click', function () {
        var body = JSON.parse(JSON.stringify(b));
        body.deliverySpan = b.deliverySpanDay * 1440 + b.deliverySpanHour * 60 + Number(b.deliverySpanMinute);
        body.rushDeliverySpan = b.rushDeliverySpanDay * 1440 + b.rushDeliverySpanHour * 60 + Number(b.rushDeliverySpanMinute);
        ['deliverySpanDay', 'deliverySpanHour', 'deliverySpanMinute', 'rushDeliverySpanDay', 'rushDeliverySpanHour', 'rushDeliverySpanMinute'].forEach(function (k) { delete body[k]; });
        fetch(API + '/api/branches/UpdateBranch?submissionType=saveAndGoBack', { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json' }, H), body: JSON.stringify(body) })
          .then(function () { close(); load(); });
      });
      cancel.addEventListener('click', close);
      bar.appendChild(save); bar.appendChild(cancel); box.appendChild(bar);
      function close() { box.remove(); form = null; }
      sync(); document.body.appendChild(box); form = box;
    });
  }
  load();
})();

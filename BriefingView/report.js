/* Briefing View 4.41.0 · Operations report (weekly by default).
   Built from the night reports each brand's auto PC writes at 00:10 (bxv-days|<page> on that PC, last 8 also
   sent to every PC through the sync folder inside its Health). Nothing here changes anything: read only. */
(function () {
  'use strict';
  var NAMES = { rd: 'Roadster (RD)', dd: 'Deek Duke (DD)', bt: 'Bartartine (BT)' };
  var state = { brand: 'all', range: 7, days: {} };   // days[brand] = [summary, ...] oldest first, unique by day

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  function ask(type) {
    return new Promise(function (res) { try { chrome.runtime.sendMessage({ type: type }, function (r) { void chrome.runtime.lastError; res(r || null); }); } catch (e) { res(null); } });
  }
  function num(x) { return Number(x) || 0; }
  function r1(x) { return Math.round(x * 10) / 10; }
  function hrs(min) { return r1(num(min) / 60); }
  function median(a) { a = a.filter(function (x) { return x != null && isFinite(x); }).sort(function (x, y) { return x - y; }); if (!a.length) return null; var m = a.length >> 1; return a.length % 2 ? a[m] : r1((a[m - 1] + a[m]) / 2); }

  function addDays(br, list) {
    if (!Array.isArray(list)) return;
    var m = state.days[br] || (state.days[br] = {});
    list.forEach(function (d) { if (d && d.day && (!m[d.day] || num(d.at) >= num(m[d.day].at))) m[d.day] = d; });
  }
  function load() {
    return Promise.all([ask('syncPull'), new Promise(function (res) { try { chrome.storage.local.get(null, function (a) { res(a || {}); }); } catch (e) { res({}); } })]).then(function (r) {
      var pull = r[0] || {}, all = r[1] || {};
      function brandOf(h, pk) { return h && h.brand || (/^rd/.test(pk) ? 'rd' : /^dd/.test(pk) ? 'dd' : /^bt/.test(pk) ? 'bt' : null); }
      Object.keys(all).forEach(function (k) {
        var m = /^bxv-days\|(.+)$/.exec(k);
        if (m && m[1] !== 'btb') addDays(brandOf(null, m[1]), all[k]);
        m = /^bxv-health\|(.+)$/.exec(k);
        if (m && all[k] && m[1] !== 'btb') addDays(brandOf(all[k], m[1]), all[k].days);
      });
      Object.keys(pull.pcs || {}).forEach(function (c) {
        var hs = (pull.pcs[c] || {}).health || {};
        Object.keys(hs).forEach(function (pk) { if (pk !== 'btb') addDays(brandOf(hs[pk], pk), hs[pk] && hs[pk].days); });
      });
      Object.keys(state.days).forEach(function (br) {
        if (!NAMES[br]) { delete state.days[br]; return; }
        var m = state.days[br];
        state.days[br] = Object.keys(m).sort().map(function (d) { return m[d]; });
      });
    });
  }

  function pick() {
    var brands = state.brand === 'all' ? Object.keys(NAMES) : [state.brand], out = [];
    var allDays = {};
    brands.forEach(function (br) { (state.days[br] || []).forEach(function (d) { allDays[d.day] = 1; }); });
    var keep = Object.keys(allDays).sort().slice(-state.range), set = {};
    keep.forEach(function (d) { set[d] = 1; });
    brands.forEach(function (br) { (state.days[br] || []).forEach(function (d) { if (set[d.day]) out.push({ br: br, d: d }); }); });
    return { rows: out, days: keep, brands: brands };
  }

  function sum(rows) {
    var t = { n86: 0, offH: 0, raises: 0, raisedMin: 0, fix: 0, fail: 0, meds: [], maxBusy: 0, tMiss: 0, wMiss: 0 }, br = {}, items = {}, perDay = {};
    rows.forEach(function (x) {
      var d = x.d, tt = d.tot || {}, pd = perDay[d.day] || (perDay[d.day] = { n86: 0, offH: 0, raises: 0, raisedMin: 0, fix: 0, fail: 0, meds: [] });
      [t, pd].forEach(function (o) { o.n86 += num(tt.n86); o.offH += num(tt.offH); o.raises += num(tt.raises); o.raisedMin += num(tt.raisedMin); o.fix += num(tt.fix); o.fail += num(tt.fail); if (tt.med != null) o.meds.push(tt.med); });
      if (d.drift) { t.tMiss = Math.max(t.tMiss, num(d.drift.tMissing)); t.wMiss = Math.max(t.wMiss, num(d.drift.wMissing)); }
      Object.keys(d.br || {}).forEach(function (n) {
        var o = d.br[n], b = br[n] || (br[n] = { brand: x.br, n86: 0, offH: 0, raises: 0, raisedMin: 0, maxBusy: 0, fix: 0, fail: 0, meds: [], nights: 0 });
        b.nights++; b.n86 += num(o.n86); b.offH += num(o.offH); b.raises += num(o.raises); b.raisedMin += num(o.raisedMin);
        b.maxBusy = Math.max(b.maxBusy, num(o.maxBusy)); b.fix += num(o.fix); b.fail += num(o.fail); if (o.med != null) b.meds.push(o.med);
        t.maxBusy = Math.max(t.maxBusy, num(o.maxBusy));
      });
      (d.items || []).forEach(function (it) {
        var k = it.b + '|' + String(it.i).toLowerCase(), o = items[k] || (items[k] = { b: it.b, i: it.i, h: 0, nights: 0, ms: [] });
        o.h += num(it.h); o.nights++; if (it.m != null) o.ms.push(it.m);
      });
    });
    return { t: t, br: br, items: items, perDay: perDay };
  }

  function table(cols, rows, opts) {
    opts = opts || {};
    var wrap = el('div', 'tw'), tb = el('table'), thead = el('thead'), hr = el('tr');
    var sortI = opts.sort != null ? opts.sort : -1, dir = opts.dir || -1;
    function draw() {
      tbody.textContent = '';
      var rs = rows.slice();
      if (sortI >= 0) rs.sort(function (a, b) { var x = a[sortI].v, y = b[sortI].v; return (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y))) * dir; });
      rs.forEach(function (r) { var tr = el('tr'); r.forEach(function (c, i) { var td = el('td', cols[i].n ? 'n' : null); if (c.node) td.appendChild(c.node); else td.textContent = c.t != null ? c.t : c.v; tr.appendChild(td); }); tbody.appendChild(tr); });
      if (opts.total) { var tr = el('tr', 'tot'); opts.total.forEach(function (c, i) { tr.appendChild(el('td', cols[i].n ? 'n' : null, c)); }); tbody.appendChild(tr); }
      Array.prototype.forEach.call(hr.children, function (th, i) { if (i === sortI) th.setAttribute('aria-sort', dir > 0 ? 'ascending' : 'descending'); else th.removeAttribute('aria-sort'); });
    }
    cols.forEach(function (c, i) {
      var th = el('th', c.n ? 'n' : null, c.h); th.tabIndex = 0; th.title = 'Sort';
      function go() { if (sortI === i) dir = -dir; else { sortI = i; dir = c.n ? -1 : 1; } draw(); }
      th.addEventListener('click', go); th.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      hr.appendChild(th);
    });
    var tbody = el('tbody');
    thead.appendChild(hr); tb.appendChild(thead); tb.appendChild(tbody); wrap.appendChild(tb);
    draw();
    return wrap;
  }
  function bar(v, max, red, label) { var s = el('span'); s.appendChild(document.createTextNode(String(label == null ? v : label))); var b = el('span', 'bar' + (red ? ' r' : '')); b.style.width = (max ? Math.max(2, Math.round(60 * num(v) / max)) : 0) + 'px'; s.appendChild(b); return s; }
  function kpi(l, v, d) { var k = el('div', 'kpi'); k.appendChild(el('div', 'l', l)); k.appendChild(el('div', 'v', v)); if (d) k.appendChild(el('div', 'd', d)); return k; }
  function card(title, note) { var c = el('section', 'card'); c.appendChild(el('h2', null, title)); if (note) c.appendChild(el('p', 'note', note)); return c; }

  var last = null;
  function render() {
    var out = $('out'); out.textContent = '';
    var P = pick(), S = sum(P.rows); last = { P: P, S: S };
    var have = Object.keys(state.days).filter(function (b) { return state.days[b].length; });
    $('sub').textContent = P.days.length ? (P.days[0] === P.days[P.days.length - 1] ? 'Night of ' + P.days[0] : P.days[0] + ' → ' + P.days[P.days.length - 1]) + ' · ' + P.days.length + ' night(s) · ' + (state.brand === 'all' ? 'all brands' : NAMES[state.brand]) + ' · each day runs 00:10 → 00:10'
      : 'No night reports yet';
    if (!P.rows.length) {
      out.appendChild(el('div', 'empty card', have.length ? 'No nights for this brand in this period.' : 'No night reports yet. The auto PC of each brand writes one every night at 00:10 (from version 4.41.0). Keep the sync tab open so other PCs receive them.'));
      return;
    }
    var t = S.t, med = median(t.meds);
    var k = el('div', 'kpis');
    k.appendChild(kpi('Items 86', String(t.n86), r1(t.n86 / P.days.length) + ' per night'));
    k.appendChild(kpi('Hours off', String(r1(t.offH)), 'item-hours unavailable'));
    k.appendChild(kpi('Handled in', med != null ? med + ' min' : '–', 'median, 86 → sent to Toters/Weevi'));
    k.appendChild(kpi('Delivery time raises', String(t.raises), hrs(t.raisedMin) + ' h raised · max +' + t.maxBusy + ' min'));
    k.appendChild(kpi('Fixed by itself', String(t.fix), t.fail ? t.fail + ' failed' : 'no failures'));
    if (t.tMiss || t.wMiss) k.appendChild(kpi('Broken menu links', String(t.tMiss + t.wMiss), 'fix in the links editor'));
    out.appendChild(k);

    // per night
    var c1 = card('Night by night');
    var maxN = 0; P.days.forEach(function (d) { maxN = Math.max(maxN, (S.perDay[d] || {}).n86 || 0); });
    c1.appendChild(table([{ h: 'Night' }, { h: '86', n: 1 }, { h: 'Hours off', n: 1 }, { h: 'Handled (median)', n: 1 }, { h: 'Raises', n: 1 }, { h: 'Raised', n: 1 }, { h: 'Fixed', n: 1 }, { h: 'Failed', n: 1 }],
      P.days.map(function (d) { var o = S.perDay[d] || { n86: 0, offH: 0, raises: 0, raisedMin: 0, fix: 0, fail: 0, meds: [] }, m = median(o.meds);
        return [{ v: d }, { v: o.n86, node: bar(o.n86, maxN) }, { v: r1(o.offH) }, { v: m == null ? -1 : m, t: m == null ? '–' : m + ' min' }, { v: o.raises }, { v: o.raisedMin, t: o.raisedMin ? hrs(o.raisedMin) + ' h' : '–' }, { v: o.fix }, { v: o.fail, t: o.fail || '–' }]; }),
      { sort: 0, dir: 1, total: ['Total', t.n86, r1(t.offH), med == null ? '–' : med + ' min', t.raises, hrs(t.raisedMin) + ' h', t.fix, t.fail || '–'] }));
    out.appendChild(c1);

    var g = el('div', 'grid2');
    // per branch
    var names = Object.keys(S.br), maxB = 0, maxR = 0;
    names.forEach(function (n) { maxB = Math.max(maxB, S.br[n].offH); maxR = Math.max(maxR, S.br[n].raisedMin); });
    var c2 = card('Branches', 'Who had the most items off and the most delivery-time raises. Click a column to sort.');
    c2.appendChild(table([{ h: 'Branch' }, { h: '86', n: 1 }, { h: 'Hours off', n: 1 }, { h: 'Handled', n: 1 }, { h: 'Raises', n: 1 }, { h: 'Raised', n: 1 }, { h: 'Max', n: 1 }, { h: 'Fixed', n: 1 }, { h: 'Failed', n: 1 }],
      names.map(function (n) { var b = S.br[n], m = median(b.meds);
        return [{ v: n }, { v: b.n86 }, { v: r1(b.offH), node: bar(r1(b.offH), maxB) }, { v: m == null ? -1 : m, t: m == null ? '–' : m + ' min' }, { v: b.raises }, { v: b.raisedMin, node: bar(b.raisedMin, maxR, false, b.raisedMin ? hrs(b.raisedMin) + ' h' : '–') }, { v: b.maxBusy, t: b.maxBusy ? '+' + b.maxBusy : '–' }, { v: b.fix, t: b.fix || '–' }, { v: b.fail, node: b.fail ? el('span', 'pill red', String(b.fail)) : document.createTextNode('–') }]; }),
      { sort: 2 }));
    void maxR;
    g.appendChild(c2);
    // items
    var its = Object.keys(S.items).map(function (k) { return S.items[k]; }).sort(function (a, b) { return b.h - a.h; }).slice(0, 25);
    var c3 = card('Items off the longest', 'Same item at the same branch added up across nights. Repeated 86s point to stock or ordering problems.');
    c3.appendChild(table([{ h: 'Branch' }, { h: 'Item' }, { h: 'Nights', n: 1 }, { h: 'Hours off', n: 1 }, { h: 'Handled', n: 1 }],
      its.map(function (o) { var m = median(o.ms); return [{ v: o.b }, { v: o.i }, { v: o.nights, node: o.nights >= 3 ? el('span', 'pill amber', String(o.nights)) : document.createTextNode(String(o.nights)) }, { v: r1(o.h) }, { v: m == null ? -1 : m, t: m == null ? '–' : m + ' min' }]; }),
      { sort: 3 }));
    g.appendChild(c3);
    out.appendChild(g);

    var miss = state.brand === 'all' ? Object.keys(NAMES).filter(function (b) { return !(state.days[b] || []).length; }) : [];
    if (miss.length) out.appendChild(el('p', 'note noprint', 'No night reports received yet from: ' + miss.map(function (b) { return NAMES[b]; }).join(', ') + '. Their auto PC must run 4.41.0 and keep the sync tab connected.'));
  }

  function csv() {
    if (!last) return;
    var L = [['night', 'brand', 'branch', 'items_86', 'hours_off', 'handled_median_min', 'raises', 'raised_min', 'max_busy', 'fixed', 'failed']];
    last.P.rows.forEach(function (x) { Object.keys(x.d.br || {}).forEach(function (n) { var o = x.d.br[n]; L.push([x.d.day, x.br.toUpperCase(), n, o.n86, o.offH, o.med == null ? '' : o.med, o.raises, o.raisedMin, o.maxBusy, o.fix, o.fail]); }); });
    L.push([]); L.push(['night', 'brand', 'branch', 'item', 'hours_off', 'handled_min']);
    last.P.rows.forEach(function (x) { (x.d.items || []).forEach(function (it) { L.push([x.d.day, x.br.toUpperCase(), it.b, it.i, it.h, it.m == null ? '' : it.m]); }); });
    var txt = '﻿' + L.map(function (r) { return r.map(function (c) { c = c == null ? '' : String(c); if (/^[=+\-@]/.test(c)) c = "'" + c; return /[",\n]/.test(c) ? '"' + c.replace(/"/g, '""') + '"' : c; }).join(','); }).join('\r\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([txt], { type: 'text/csv' }));
    a.download = 'BriefingView_report_' + (last.P.days[0] || '') + '_' + (last.P.days[last.P.days.length - 1] || '') + '.csv';
    document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  function seg() {
    var s = $('brands'); s.textContent = '';
    [['all', 'All']].concat(Object.keys(NAMES).map(function (b) { return [b, b.toUpperCase()]; })).forEach(function (o) {
      var b = el('button', null, o[1]); b.type = 'button'; b.setAttribute('aria-pressed', String(state.brand === o[0]));
      b.addEventListener('click', function () { state.brand = o[0]; seg(); render(); });
      s.appendChild(b);
    });
  }
  try { var q = new URLSearchParams(location.search); if (NAMES[q.get('brand')]) state.brand = q.get('brand'); if (q.get('range')) { state.range = Number(q.get('range')) || 7; $('range').value = String(state.range); } } catch (e) {}
  $('range').addEventListener('change', function () { state.range = Number(this.value) || 7; render(); });
  $('csv').addEventListener('click', csv);
  $('print').addEventListener('click', function () { window.print(); });
  seg();
  load().then(render, function () { render(); });
})();

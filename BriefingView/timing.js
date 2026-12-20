/* Briefing View — delivery times in Weevi (4.60.0, written from scratch).

   ONE rule: every value is SET, nothing is ever added. Sending the same thing twice gives the same result, so a
   slow, late or lost Weevi save can only make a change late, never wrong.

   For each branch the briefing asks for a time (job from briefing.js, "bxv-span-jobs"). Each look:
     1. read Weevi's server (every branch + every city zone, fresh),
     2. extra   = briefing time - the branch's default time (links editor), never below 0, never over 3 h,
     3. each city zone should be: its normal time + extra; Busy = extra (off at 0); the branch delivery time = default,
     4. set only what differs (zones one by one, Busy through Weevi's own Location Settings form),
     5. read Weevi again: all right = done; not yet = look again in 2 min (sent again after 3 min: safe).

   A zone's NORMAL time = what that zone shows in Weevi when the branch's default city is at its default time
   (links editor) and Busy is off: taken from Weevi at such a quiet moment, never in the middle of our own change.
   When none was ever taken, it is worked out once from the default city (all zones always moved together).

   A zone Weevi refuses, or whose save changes anything else, is put back and left alone for 6 h (alert with the
   time to type by hand); every other zone is still set.

   Old storage of the previous engines (bxv-span-state, -added, -pend, -tpend, -zones, bxv-zone-normals,
   bxv-exact-*) is not read. */
(function () {
  'use strict';
  if (window.__bxTiming) return;

  var NORMALS = 'bxv-t-normals', LAST = 'bxv-t-last', BADZ = 'bxv-t-badzones', SPAN_JOBS = 'bxv-span-jobs', STATE = 'bxv-t-state';
  var LOOK_MS = 2 * 60000, RESEND_MS = 3 * 60000, SLOW_TELL_MS = 10 * 60000, QUIET_MS = 10 * 60000, BAD_MS = 6 * 3600000, PAR = 4;
  var next = {}, told = {}, started = {};

  function W() { return window.__bxwBridge; }
  function log(e, d) { try { W().LOG(e, d); } catch (x) {} }
  function tell(job, what, text, sticky) {             // a Chrome alert, at most once an hour per branch and reason
    var id = String(job.api) + '|' + job.branchId + '|' + what, t = told[id];
    if (t && Date.now() - t < 3600000) return; told[id] = Date.now();
    try { chrome.runtime.sendMessage({ type: 'notify', kind: 'time', sticky: !!sticky, title: W().wTitle(job, what, job.branchName), message: text }, function () { void chrome.runtime.lastError; }); } catch (x) {}
  }
  function later(k, job, ms) { next[k] = { at: job.at, t: Date.now() + ms }; }
  function due(k, job) { var n = next[k]; return !n || n.at !== job.at || Date.now() >= n.t; }
  /* 4.62.0: what Weevi has now, per branch, for the Health panel (briefing.js healthTick sends it to every PC) */
  async function setState(k, job, o) {
    try {
      var all = await store(STATE), now = Date.now(), cur = all[k] || {};
      Object.keys(all).forEach(function (x) { if (!all[x] || now - Number(all[x].at) > 2 * 86400000) delete all[x]; });
      Object.keys(o).forEach(function (f) { cur[f] = o[f]; });
      cur.name = job.branchName; cur.brand = String(job.brand || ''); cur.at = now;
      all[k] = cur; await put(STATE, all);
    } catch (e) {}
  }
  async function finish(k, job, kind, text) {
    await setState(k, job, { status: 'ok', why: String(text || '').slice(0, 140), off: kind === 'fail' ? null : 0 });
    var b = W(), r = await b.sget([SPAN_JOBS]), jobs = r[SPAN_JOBS] || {};
    if (jobs[k] && jobs[k].at === job.at) { delete jobs[k]; var o = {}; o[SPAN_JOBS] = jobs; await b.sset(o); }
    delete next[k];
    log('span-done', { branch: job.branchName, want: job.want, result: text, verify: !!job.verify, engine: 'timing' });
    if (!b.dry()) await b.spanReport(job, kind, text);
  }
  async function notYet(k, job, why, ms, alert) {      // the job stays: looked at again later (nothing is lost)
    later(k, job, ms || LOOK_MS);
    var sig = k + '|' + why, now = Date.now();
    if (!notYet.said[sig] || now - notYet.said[sig] > 10 * 60000) {
      notYet.said[sig] = now;
      // "saved, Weevi not showing it yet" is only a wait (Weevi slow), not a failure
      var wait = /^saved, /.test(why);
      log(wait ? 'time-wait' : 'span-fail', { branch: job.branchName, brand: String(job.brand || ''), want: job.want, why: why, next: Math.round((ms || LOOK_MS) / 60000) + ' min' });
      if (!wait) await W().spanReport(job, 'fail', why);
    }
    await setState(k, job, { status: /^saved, /.test(why) ? 'slow' : 'fail', why: String(why).slice(0, 160) });
    if (alert) tell(job, alert, 'Delivery time ' + why + '. It is tried again by itself; if it is urgent, check Weevi.', true);
  }
  notYet.said = {};
  async function store(key) { return (await W().sget([key]))[key] || {}; }
  async function put(key, val) { var o = {}; o[key] = val; await W().sset(o); }

  /* ---------- Weevi server ---------- */
  async function readBranch(job) {
    var r = await W().page('zonesList', {}, 30000);
    if (!r || !r.ok) return { ok: false, why: 'Weevi did not answer (' + ((r && r.why) || 'no answer') + ')' };
    var id = Number(job.branchId);
    var br = r.rows.filter(function (x) { return x.kind === 'branch' && Number(x.id) === id; })[0];
    if (!br) return { ok: false, why: 'branch ' + job.branchName + ' not found in Weevi' };
    var zones = r.rows.filter(function (x) { return x.kind === 'zone' && Number(x.branchId) === id && isFinite(x.span); });
    return { ok: true, busy: br.busy ? Number(br.busySpan) || 0 : 0, span: Number(br.span), zones: zones };
  }
  function empty(v) { return v == null || v === '' || v === 0 || v === '[]' || (Array.isArray(v) && !v.length); }
  function pics(v) {
    if (typeof v === 'string') { try { v = JSON.parse(v); } catch (e) { return [v]; } }
    return (Array.isArray(v) ? v : v == null ? [] : [v]).map(function (x) { return x && typeof x === 'object' ? String(x.name || '') : String(x); }).sort();
  }
  function pins(v) { return (Array.isArray(v) ? v : []).map(function (x) { return x ? Number(x.lat).toFixed(6) + ',' + Number(x.lng).toFixed(6) : ''; }).sort(); }
  function same(k, a, b) {
    if (empty(a) && empty(b)) return true;
    if (k === 'BranchPositions') return JSON.stringify(pins(a)) === JSON.stringify(pins(b));   // the pin gets a new id on every save
    if (k === 'imgSrc') return JSON.stringify(pics(a)) === JSON.stringify(pics(b));
    return JSON.stringify(a) === JSON.stringify(b);
  }
  // what Weevi's own form sends with a record (the picture as TEXT, not as a list; none = null)
  function asForm(rec) {
    var b = JSON.parse(JSON.stringify(rec));
    b.positions = b.BranchPositions; b.enableUploader = true; b.digitalMenuURL = ''; b.deliverySpanChanges = '';
    b.imgSrc = empty(rec.imgSrc) || !pics(rec.imgSrc).join('') ? null : (typeof rec.imgSrc === 'string' ? rec.imgSrc : JSON.stringify(rec.imgSrc));
    return b;
  }
  /* 4.62.6: Weevi refuses some records' picture as we write it ("Invalid file name in imgSrc", then 400 with no text,
     Dec 20: MAR ROUKOUZ DEKWANEH, Ain Saadeh, Madine El Riadieh). Try the other ways the picture can be written, one by
     one; whatever is accepted is still read back and compared (a lost picture = put back). */
  function imgWays(rec) {
    var v = rec.imgSrc, names = pics(v).filter(Boolean), out = [];
    function add(x) { var k = JSON.stringify(x); if (!out.some(function (y) { return JSON.stringify(y) === k; })) out.push(x); }
    add(asForm(rec).imgSrc); add(v);
    if (names.length) { add(JSON.stringify(names)); add(names[0]); add(names); }
    return out;
  }
  function imgShape(v) { return (Array.isArray(v) ? 'array' : typeof v) + ':' + String(typeof v === 'string' ? v : JSON.stringify(v)).replace(/https?:\/\/[^"\s]*/g, 'URL').slice(0, 60); }
  async function post(job, rec, body) {
    var b = W(), url = '/api/branches/UpdateBranch?submissionType=saveAndGoBack', ways = imgWays(rec), r = null;
    for (var i = 0; i < ways.length; i++) {
      body.imgSrc = ways[i];
      r = await b.weeviApi(url, { method: 'POST', body: JSON.stringify(body) });
      if (!(r.status === 400 && (i > 0 || /imgSrc/i.test(String(r.text || ''))))) break;
      if (rec.imgSrc == null || i === ways.length - 1) break;
    }
    if (i > 0) log('time-zone-img-retry', { branch: job.branchName, zone: rec.title || rec.id, way: i, of: ways.length, status: r.status, shape: imgShape(rec.imgSrc) });
    return r;
  }
  // one city zone SET to its exact time, read back, every other field compared (anything else changed = put back)
  async function zoneSet(job, zid, want) {
    var b = W(), country = b.lsGet('ss-bk.countryId'), q = '&countryId=' + encodeURIComponent(country);
    var g0 = await b.weeviApi('/api/branches/getbyid?id=' + zid + q), Z0 = g0.json && g0.json.model;
    if (g0.status !== 200 || !Z0 || Number(Z0.id) !== Number(zid)) return { ok: false, why: 'could not read zone ' + zid + ' (' + g0.status + ')' };
    if (Z0.branchId != null && Number(Z0.branchId) !== Number(job.branchId)) return { ok: false, bad: true, why: 'zone ' + (Z0.title || zid) + ' belongs to another branch' };
    if (Number(Z0.deliverySpan) === want) return { ok: true, same: true };
    var body = asForm(Z0); body.deliverySpan = want;
    var r = await post(job, Z0, body);
    if (r.status !== 200) return { ok: false, bad: r.status >= 400 && r.status < 500, why: 'Weevi answered ' + r.status + ' (zone ' + (Z0.title || zid) + ')' + (r.text ? ': ' + r.text : '') };
    var g1 = await b.weeviApi('/api/branches/getbyid?id=' + zid + q), Z1 = g1.json && g1.json.model;
    if (!Z1) return { ok: true, unchecked: true };
    var changed = Object.keys(Object.assign({}, Z0, Z1)).filter(function (f) {
      if (f === 'deliverySpan' || f === 'deliverySpanChanges' || /^date|modified|timingdisplay|^publicname/i.test(f)) return false;   // Weevi rewrites the public names from the title itself
      return !same(f, Z0[f], Z1[f]);
    });
    if (changed.length) {
      var rb = await post(job, Z0, asForm(Z0));
      log('time-zone-putback', { branch: job.branchName, zone: Z0.title || zid, changed: changed.slice(0, 6), restored: rb.status });
      return { ok: false, bad: true, why: 'saving zone ' + (Z0.title || zid) + ' also changed ' + changed.slice(0, 3).join(', ') + ' (put back)' };
    }
    return { ok: true };
  }
  // Busy (on / off + minutes) and the branch delivery time, through Weevi's own Location Settings form.
  // "Add/Remove time for all related zones" is always left EMPTY (weevi-page.js refuses anything else).
  async function busySet(job, extra, span) {
    var b = W(), id = String(job.branchId);
    if (!/^#\/branches/.test(location.hash)) location.hash = '#/branches?type=locations';
    if (!(await b.spanWaitList(false))) return { ok: false, why: 'the Branches page did not load' };
    var op = await b.page('spanOpen', { id: id }, 15000);
    if (!op || !op.ok) { await b.page('spanClose', {}, 5000); return { ok: false, why: 'Location Settings did not open (' + ((op && op.why) || 'no answer') + ')' }; }
    var undo = async function () {
      await b.page('busySet', { id: id, busy: op.busy, bd: op.bd, bh: op.bh, bm: op.bm, changes: '' }, 8000);
      await b.page('spanSet', { id: id, d: op.d, h: op.h, m: op.m }, 5000);
      await b.page('spanClose', {}, 5000);
    };
    var v = b.hm(span), st = await b.page('spanSet', { id: id, d: v.d, h: v.h, m: v.m }, 5000);
    if (!st || !st.ok) { await undo(); return { ok: false, why: 'the delivery time did not stick' }; }
    var bv = b.hm(extra), bs = await b.page('busySet', { id: id, busy: extra > 0, bd: bv.d, bh: bv.h, bm: extra > 0 ? bv.m : null, changes: '' }, 8000);
    if (!bs || !bs.ok) { await undo(); return { ok: false, why: 'Busy did not stick (' + ((bs && bs.why) || 'no answer') + ')' }; }
    var sv = await b.page('spanSave', { id: id }, 60000);
    if (sv && sv.clicked === false) { await undo(); return { ok: false, why: 'SAVE button not found' }; }
    if (!sv || !sv.ok) { await b.page('spanClose', {}, 5000); return { ok: false, why: 'Weevi SAVE did not finish' + (sv && /: /.test(sv.why || '') ? ' (' + String(sv.why).slice(17, 140) + ')' : ' (slow)') }; }
    return { ok: true };
  }

  /* 4.62.6: Weevi's Location Settings SAVE hung for an hour on every PC (Dec 20, 3:15–4:17 PM and 6:00 PM) while saves
     through Weevi's server kept working. Then Busy is SET through the server the same way as a zone: exact values
     (Busy on/off, Busy minutes, delivery time), "Add/Remove time" always empty, read back, any other field changed = put back. */
  async function busyApi(job, extra, span) {
    var b = W(), id = Number(job.branchId), country = b.lsGet('ss-bk.countryId'), q = '&countryId=' + encodeURIComponent(country);
    var g0 = await b.weeviApi('/api/branches/getbyid?id=' + id + q), B0 = g0.json && g0.json.model;
    if (g0.status !== 200 || !B0 || Number(B0.id) !== id) return { ok: false, why: 'could not read the branch (' + g0.status + ')' };
    var body = asForm(B0);
    body.isRush = extra > 0; if (extra > 0) body.rushDeliverySpan = extra; body.deliverySpan = span; body.deliverySpanChanges = '';
    var r = await post(job, B0, body);
    if (r.status !== 200) return { ok: false, why: 'Weevi answered ' + r.status + (r.text ? ': ' + String(r.text).slice(0, 80) : '') };
    var g1 = await b.weeviApi('/api/branches/getbyid?id=' + id + q), B1 = g1.json && g1.json.model;
    if (!B1) return { ok: true, unchecked: true };
    var changed = Object.keys(Object.assign({}, B0, B1)).filter(function (f) {
      if (/^(isRush|rushDeliverySpan|deliverySpan|deliverySpanChanges)$/.test(f) || /^date|modified|timingdisplay|^publicname/i.test(f)) return false;
      return !same(f, B0[f], B1[f]);
    });
    if (changed.length) {
      var rb = await post(job, B0, asForm(B0));
      log('time-busy-putback', { branch: job.branchName, changed: changed.slice(0, 6), restored: rb.status });
      return { ok: false, why: 'the save also changed ' + changed.slice(0, 3).join(', ') + ' (put back)' };
    }
    return { ok: true };
  }

  /* ---------- zone normal times ---------- */
  async function normalsFor(k, job, sv, city, cityVals) {
    var all = await store(NORMALS), nm = all[k], last = (await store(LAST))[k], now = Date.now();
    var quietSince = !last || (last.done && now - last.at > QUIET_MS) || now - last.at > 3 * 3600000;
    var calm = !sv.busy && cityVals.length === 1 && cityVals[0] === city[1] && quietSince;
    var live = sv.zones.filter(function (z) { return z.span > 0; });
    if (calm && live.length) {
      // a zone left alone after Weevi refused it may still hold an old raised time: its normal is kept as it was
      var held = await badZones(), spans = {};
      live.forEach(function (z) { spans[z.id] = held[String(z.id)] && nm && nm.spans[z.id] > 0 ? nm.spans[z.id] : z.span; });
      if (!nm || nm.derived || JSON.stringify(nm.spans) !== JSON.stringify(spans)) {
        var diff = nm ? live.filter(function (z) { return nm.spans[z.id] !== spans[z.id]; }).slice(0, 6).map(function (z) { return z.title + ' ' + (nm.spans[z.id] == null ? 'new' : nm.spans[z.id]) + '→' + z.span; }) : [];
        all[k] = nm = { at: now, spans: spans }; await put(NORMALS, all);
        log('time-normals', { branch: job.branchName, zones: live.length, changed: diff });
      }
    }
    if (!nm && cityVals.length === 1 && !last) {          // never taken and never changed by this engine: worked out once
      var shift = cityVals[0] - city[1], ds = {}, odd = [];
      // the default city BELOW its default = the old engine pushed every zone down: zones at 0 / below are part of it
      if (Math.abs(shift) <= 120) (shift < 0 ? sv.zones : live).forEach(function (z) { var n = z.span - shift; if (n >= 5 && n <= 200) ds[z.id] = n; else odd.push(z.title + ' ' + z.span); });
      if (Object.keys(ds).length) {
        all[k] = nm = { at: now, spans: ds, derived: true }; await put(NORMALS, all);
        log('time-normals-derived', { branch: job.branchName, zones: Object.keys(ds).length, shift: shift, city: city[0] + ' ' + cityVals[0] + ' (default ' + city[1] + ')', odd: odd.slice(0, 6) });
      }
    }
    if (nm) return { ok: true, spans: nm.spans };
    return { ok: false, why: cityVals.length > 1 ? 'the default city ' + city[0] + ' has different times (' + cityVals.join('/') + ')' : 'zone normal times not known yet (taken when ' + city[0] + ' is at ' + city[1] + ' min and Busy is off)' };
  }
  async function badZones() {
    var all = await store(BADZ), now = Date.now(), out = {}, gone = false;
    Object.keys(all).forEach(function (z) { if (now - (Number(all[z]) || 0) < BAD_MS) out[z] = all[z]; else gone = true; });
    if (gone) await put(BADZ, out);
    return out;
  }

  /* ---------- one look at one branch ---------- */
  async function run(k, job) {
    var b = W(); if (!b) return;
    if (started[k] !== job.at) { started[k] = job.at; log('span-start', { branch: job.branchName, want: job.want, verify: !!job.verify, test: b.dry() }); }
    var city = b.zoneMain(job), normal = Number(job.normal);
    if (!city) { await notYet(k, job, 'NOT changed: no default city for ' + job.branchName + ' in the links editor', 30 * 60000, 'No default city'); return; }
    if (!(normal > 0)) { await notYet(k, job, 'NOT changed: no default time for ' + job.branchName + ' in the links editor', 30 * 60000, 'No default time'); return; }
    var own = job.own != null ? Number(job.own) : (typeof job.want === 'number' ? job.want : null), plus = Number(job.plus) || 0;
    // 4.62.4: the branch's own time and the lead's raise are ADDED (own +15 and RD BDC1 +15 = +30), like the Operations hub
    var target = (own == null ? normal : Math.max(own, normal)) + Math.max(0, plus);
    if (!(target > 0)) { await finish(k, job, 'fail', 'bad time ' + target); return; }
    if (target > 180) { await finish(k, job, 'fail', target + ' min looks wrong (a typo?), over 3 hours: not changed'); tell(job, 'Check the briefing time', target + ' min looks like a typo (over 3 hours). Weevi was not changed.', true); return; }
    if (target < normal) target = normal;                  // never below the default (briefing 30 → Weevi 35)
    var extra = target - normal;

    var sv = await readBranch(job);
    if (!sv.ok) { await notYet(k, job, 'not checked: ' + sv.why); return; }
    var cityZones = sv.zones.filter(function (z) { return z.title.trim().toLowerCase() === city[0].toLowerCase(); });
    if (!cityZones.length) { await notYet(k, job, 'NOT changed: the default city "' + city[0] + '" is not a zone of ' + job.branchName + ' in Weevi', 30 * 60000, 'Default city not found'); return; }
    var cityVals = cityZones.map(function (z) { return z.span; }).filter(function (v, i, a) { return a.indexOf(v) === i; });
    var nm = await normalsFor(k, job, sv, city, cityVals);
    if (!nm.ok) { await notYet(k, job, 'NOT changed: ' + nm.why, 5 * 60000, 'Check zone times'); return; }

    var bad = await badZones(), plan = [], unknown = [];
    sv.zones.forEach(function (z) {
      if (bad[String(z.id)]) return;                       // refused earlier: left alone 6 h
      var n = Number(nm.spans[z.id]);
      if (!(n > 0)) { if (z.span > 0) unknown.push(z.title); return; }   // a zone added in Weevi since: learned at the next quiet moment
      plan.push({ id: z.id, title: z.title, now: z.span, want: n + extra });
    });
    var silly = plan.filter(function (p) { return !(p.want >= 5 && p.want <= 240); });
    if (silly.length) { await notYet(k, job, 'NOT changed: zone times look wrong (' + silly.slice(0, 3).map(function (p) { return p.title + ' ' + p.want; }).join(', ') + ')', 10 * 60000, 'Check zone times'); return; }
    var todo = plan.filter(function (p) { return p.now !== p.want; });
    var busyOk = extra > 0 ? sv.busy === extra : !sv.busy, spanOk = sv.span === normal;
    var say = (extra ? 'Busy ' + extra + ' min' : 'normal') + ', ' + plan.length + ' zones';

    var held = sv.zones.filter(function (z) { return bad[String(z.id)]; }).map(function (z) { return z.title; });
    await setState(k, job, { target: target, normal: normal, extra: extra, busyNow: sv.busy, city: city[0], zones: plan.length, off: todo.length, held: held.slice(0, 8), unknown: unknown.slice(0, 5),
      norm: sv.zones.slice(0, 40).map(function (z) { var n = Number(nm.spans[z.id]); return [z.title, n > 0 ? n : null, z.span]; }) });
    var lastAll = await store(LAST), last = lastAll[k];
    if (!todo.length && busyOk && spanOk) {
      if (last && !last.done) { last.done = true; last.at = Date.now(); lastAll[k] = last; await put(LAST, lastAll); }
      await finish(k, job, last && last.sig && !job.verify ? 'fixed' : 'ok', say + ' exact (' + city[0] + ' ' + (city[1] + extra) + 'm)' + (unknown.length ? ' · new zones left as they are: ' + unknown.slice(0, 3).join(', ') : ''));
      return;
    }
    var sig = extra + '|' + plan.map(function (p) { return p.id + ':' + p.want; }).join(',');
    log('time-plan', { branch: job.branchName, busy: sv.busy + '→' + extra, span: sv.span + '→' + normal, zones: todo.length + ' of ' + plan.length, first: todo.slice(0, 6).map(function (p) { return p.title + ' ' + p.now + '→' + p.want; }) });
    if (b.dry()) { await finish(k, job, 'ok', 'TEST · would set ' + say + ' (nothing saved)'); return; }
    if (last && last.sig === sig && !last.done) {
      if (Date.now() - last.first > SLOW_TELL_MS) tell(job, 'Weevi is slow', job.branchName + ': set ' + Math.round((Date.now() - last.first) / 60000) + ' min ago, Weevi does not show all of it yet. It is sent again every 3 min (safe: exact values).');
      if (Date.now() - last.at < RESEND_MS) { later(k, job, Math.max(30000, RESEND_MS - (Date.now() - last.at))); return; }
    }

    // ---- set ----
    lastAll[k] = { at: Date.now(), sig: sig, done: false, first: last && last.sig === sig ? last.first : Date.now() }; await put(LAST, lastAll);
    b.showSpan('Weevi · ' + job.branchName + ': ' + (extra ? 'Busy ' + extra + ' min' : 'back to normal') + ', ' + todo.length + ' zone' + (todo.length !== 1 ? 's' : '') + ' set exactly…');
    var t0 = Date.now(), sent = 0, refused = [], errs = [];
    for (var i = 0; i < todo.length; i += PAR) {
      if (b.itemWaiting()) { errs.push('an items job came first'); break; }
      b.heartbeat();
      var group = todo.slice(i, i + PAR);
      var res = await Promise.all(group.map(function (p) { return zoneSet(job, p.id, p.want).catch(function (e) { return { ok: false, why: String(e && e.message || e) }; }); }));
      res.forEach(function (r, gi) {
        if (r.ok) { if (!r.same) sent++; return; }
        if (r.bad) refused.push({ p: group[gi], why: r.why }); else errs.push(r.why);
      });
    }
    // a refused zone is tried once more alone, then left alone 6 h; the others are not held up by it
    var still = [];
    for (var j = 0; j < refused.length; j++) {
      if (/put back/.test(refused[j].why)) { still.push(refused[j]); continue; }
      await b.sleep(1500);
      var again = await zoneSet(job, refused[j].p.id, refused[j].p.want).catch(function (e) { return { ok: false, why: String(e && e.message || e) }; });
      if (again.ok) { sent++; continue; }
      still.push({ p: refused[j].p, why: again.why || refused[j].why });
    }
    if (still.length) {
      var bz = await badZones(); still.forEach(function (x) { bz[String(x.p.id)] = Date.now(); }); await put(BADZ, bz);
      log('time-zone-refused', { branch: job.branchName, zones: still.map(function (x) { return x.p.title + ' ' + x.p.now + '→' + x.p.want; }), why: still[0].why });
      tell(job, 'Type ' + still.length + ' zone' + (still.length > 1 ? 's' : '') + ' by hand', 'Weevi did not take: ' + still.slice(0, 5).map(function (x) { return x.p.title + ' (should be ' + x.p.want + ' min)'; }).join(', ') + (still.length > 5 ? ' …' : '') + '. Every other zone was set. Please type ' + (still.length > 1 ? 'these' : 'it') + ' in Weevi by hand; the extension leaves ' + (still.length > 1 ? 'them' : 'it') + ' alone for 6 h. (' + still[0].why + ')', true);
    }
    var busyHow = 'same';
    if (!busyOk || !spanOk) {
      b.heartbeat();
      var bs = await busySet(job, extra, normal);
      busyHow = bs.ok ? 'form' : 'failed';
      if (!bs.ok && !b.dry()) {                        // the form did not save: the same exact values through Weevi's server
        var ba = await busyApi(job, extra, normal).catch(function (e) { return { ok: false, why: String(e && e.message || e) }; });
        log('time-busy-server', { branch: job.branchName, busy: extra, formWhy: bs.why, ok: ba.ok, why: ba.why || '' });
        if (ba.ok) { bs = ba; busyHow = 'server'; }
        else bs.why += '; server: ' + ba.why;
      }
      if (!bs.ok) errs.push('Busy: ' + bs.why);
      else log('span-saved', { branch: job.branchName, brand: String(job.brand || ''), busy: extra, span: normal, engine: 'timing' });
    }
    log('time-set', { branch: job.branchName, busy: extra, busyBy: busyHow, zones: todo.length, sent: sent, refused: still.length, errors: errs.slice(0, 3), secs: Math.round((Date.now() - t0) / 100) / 10 });

    // ---- proof: Weevi's server shows it ----
    for (var t = 0; t < 3; t++) {
      await b.sleep(t ? 5000 : 2500);
      var s2 = await readBranch(job); if (!s2.ok) continue;
      var bz2 = await badZones();
      var off = plan.filter(function (p) { if (bz2[String(p.id)]) return false; var z = s2.zones.filter(function (x) { return x.id === p.id; })[0]; return !z || z.span !== p.want; });
      var bOk = (extra > 0 ? s2.busy === extra : !s2.busy) && s2.span === normal;
      await setState(k, job, { off: off.length, busyNow: s2.busy, held: Object.keys(bz2).length ? s2.zones.filter(function (z) { return bz2[String(z.id)]; }).map(function (z) { return z.title; }).slice(0, 8) : [] });
      if (!off.length && bOk) {
        lastAll = await store(LAST); lastAll[k] = { at: Date.now(), sig: sig, done: true, first: lastAll[k] ? lastAll[k].first : t0 }; await put(LAST, lastAll);
        b.showSpan('✓ Weevi · ' + job.branchName + ': ' + say + ' exact.');
        await finish(k, job, 'fixed', say + ' set exactly (' + sent + ' zones changed' + (still.length ? ', ' + still.length + ' left for hand' : '') + ')');
        return;
      }
    }
    await notYet(k, job, errs.length ? 'not all set yet: ' + errs[0] : 'saved, Weevi does not show all of it yet (Weevi slow)');
  }

  // once: the old engines' memory is removed, so nothing old (a "zones off" warning in Health, a switch-off flag) shows or acts again
  try {
    chrome.storage.local.get(['bxv-t-cleaned'], function (r) {
      if (r && r['bxv-t-cleaned']) return;
      chrome.storage.local.remove(['bxv-span-zones', 'bxv-span-state', 'bxv-span-added', 'bxv-span-pend', 'bxv-span-tpend', 'bxv-span-conv', 'bxv-span-mine',
        'bxv-zone-obs', 'bxv-zone-normals', 'bxv-exact-off', 'bxv-exact-last', 'bxv-exact-badzones', 'bxv-fast-span-off', 'bxv-span-recheck'], function () {
        chrome.storage.local.set({ 'bxv-t-cleaned': Date.now() });
      });
    });
  } catch (e) {}

  window.__bxTiming = { run: run, due: due };
})();

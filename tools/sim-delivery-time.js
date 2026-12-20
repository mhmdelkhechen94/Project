/* Delivery-time simulator (developer tool, not part of the extension; Chrome never loads it).
   Runs the REAL weevi.js + timing.js against a fake Weevi with a virtual clock, so hours of slow-Weevi behaviour take seconds:
     - every save Weevi accepts is applied LATE (a delay chosen per scenario), or lost,
     - "Add/Remove time for all related zones" ADDS to every zone of the branch when it lands (like Weevi),
     - an exact zone save SETS that zone when it lands.
   A small stand-in for briefing.js turns a timeline ("raise to 55 at minute 5, back to normal at minute 60") into
   delivery-time jobs, the 3-min rechecks and the 10-min self-check, like the real briefing page.
   It prints every zone time Weevi showed and FAILS when a zone ever leaves [normal, normal + highest raise] or
   does not end exactly where it should.
   Usage:  node tools/sim-delivery-time.js            (every scenario)
           node tools/sim-delivery-time.js 3 -v       (scenario 3, with the extension's step log) */
'use strict';
const fs = require('fs'), path = require('path'), vm = require('vm');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'BriefingView', 'weevi.js'), 'utf8');
const SRC_T = fs.readFileSync(path.join(__dirname, '..', 'BriefingView', 'timing.js'), 'utf8');

function runScenario(sc, verbose) {
  return new Promise(function (finish) {
    /* ---------- virtual clock ---------- */
    let now = Date.UTC(2026, 11, 19, 10, 0, 0), seq = 0;
    const T0 = now, timers = new Map();
    const at = (ms) => (ms - T0) / 60000;
    function addTimer(fn, ms, rep, args) { const id = ++seq; timers.set(id, { fn, when: now + Math.max(0, ms || 0), rep: rep ? Math.max(1, ms || 0) : 0, args }); return id; }
    const RealDate = Date;
    class FakeDate extends RealDate { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }

    /* ---------- fake Weevi server ---------- */
    const B = sc.branch, zones = {}; let deltaSaves = 0;
    let branch = { id: B.id, title: B.title, isRush: !!sc.start.busy, rushDeliverySpan: sc.start.busy || 0, deliverySpan: B.normal, isBusy: false, imgSrc: '[]', BranchPositions: [{ id: 1, lat: 33.1, lng: 35.1 }], phone: '01', countryId: 1 };
    B.zones.forEach(function (z, i) { zones[z.id] = { id: z.id, branchId: B.id, title: z.title, deliverySpan: z.normal + (sc.start.shift || 0) + (z.handOff || 0), imgSrc: (sc.imgZone === z.id ? [{ name: 'zone-pic.png' }] : null), BranchPositions: [{ id: 100 + i, lat: 33 + i, lng: 35 + i }], countryId: 1 }; });
    const queue = [], seen = [];   // queue: writes Weevi accepted but has not applied yet
    (sc.preQueue || []).forEach(function (q) { queue.push({ when: T0 + q.atMin * 60000, apply: function () { Object.keys(zones).forEach((k) => { zones[k].deliverySpan += q.delta; }); } }); });
    let writes = 0;
    function lag() { return typeof sc.lag === 'function' ? sc.lag(writes, at(now)) : sc.lag; }
    function accept(apply) { writes++; const d = lag(); if (d === 'lost') return; queue.push({ when: now + d * 60000, apply }); }
    function land() {
      queue.sort((a, b) => a.when - b.when);
      while (queue.length && queue[0].when <= now) queue.shift().apply();
      const main = B.zones.filter((z) => z.main).map((z) => zones[z.id].deliverySpan);
      const all = Object.keys(zones).map((k) => zones[k].deliverySpan).join(',');
      if (!seen.length || seen[seen.length - 1].all !== all || seen[seen.length - 1].busy !== (branch.isRush ? branch.rushDeliverySpan : 0))
        seen.push({ t: at(now), all, main: main[0], busy: branch.isRush ? branch.rushDeliverySpan : 0, z: Object.keys(zones).map((k) => ({ id: k, s: zones[k].deliverySpan })) });
    }
    function getAll() { land(); return [Object.assign({ elementType: 'marker' }, branch)].concat(Object.keys(zones).map((k) => Object.assign({ elementType: 'polygon' }, zones[k]))); }
    function saveRecord(body) {
      land();
      const id = Number(body.id);
      if (zones[id] && (sc.refuseZones || (sc.refuseZoneIds || []).indexOf(id) >= 0)) return { status: 400, body: '{"message":"refused (simulated)"}' };
      if (id === B.id) {
        if (Number(body.deliverySpanChanges)) deltaSaves++;
        const snap = { isRush: !!body.isRush, rush: Number(body.rushDeliverySpan) || 0, span: Number(body.deliverySpan), ch: Number(body.deliverySpanChanges) || 0 };
        accept(function () {
          branch.isRush = snap.isRush; branch.rushDeliverySpan = snap.rush; branch.deliverySpan = snap.span;
          if (snap.ch) Object.keys(zones).forEach((k) => { zones[k].deliverySpan += snap.ch; });   // Weevi: added to EVERY zone
        });
      } else if (zones[id]) {
        // like Weevi on Dec 20: the picture as a list of objects = "Invalid file name"; as-is = 400 with no text; only the names as text are taken
        if (sc.imgZone === id && body.imgSrc !== '["zone-pic.png"]') return { status: 400, body: typeof body.imgSrc === 'string' && /\{/.test(body.imgSrc) ? '{"message":"Invalid file name in imgSrc"}' : '' };
        const v = Number(body.deliverySpan);
        if (body.phone === undefined) delete zones[id].phone; else zones[id].phone = body.phone;   // the record as sent (a put-back restores it)
        if (sc.zoneSideEffect && sc.zoneSideEffect.indexOf(id) >= 0 && v !== zones[id].deliverySpan) zones[id].phone = 'changed by Weevi';   // the put-back save (old time) does not do it
        accept(function () { zones[id].deliverySpan = v; zones[id].BranchPositions = [{ id: Math.random(), lat: zones[id].BranchPositions[0].lat, lng: zones[id].BranchPositions[0].lng }]; });
      } else return { status: 404, body: 'no record' };
      return { status: 200, body: '{}' };
    }
    function getById(id) { land(); id = Number(id); const r = id === B.id ? branch : zones[id]; return r ? { status: 200, body: JSON.stringify({ model: JSON.parse(JSON.stringify(r)) }) } : { status: 404, body: '' }; }
    async function fetchMock(url, opt) {
      const u = new URL(url); let r;
      if (/getbyid/i.test(u.pathname)) r = getById(u.searchParams.get('id'));
      else if (/UpdateBranch/i.test(u.pathname)) r = saveRecord(JSON.parse(opt.body));
      else r = { status: 404, body: '' };
      return { status: r.status, text: async () => r.body };
    }
    /* ---------- Weevi page helper (weevi-page.js) stand-in: Branches list, Zones data, Location Settings form ---------- */
    let form = null;
    function pageCmd(cmd, p) {
      if (cmd === 'info') return { ok: true, api: 'https://api.weevi.com', grid: true, open: false };
      if (cmd === 'zonesList') { const a = getAll(); return { ok: true, at: now, rows: a.map((x) => ({ kind: x.elementType === 'polygon' ? 'zone' : 'branch', id: x.id, branchId: x.branchId, title: x.title, span: Number(x.deliverySpan), busy: !!x.isRush, busySpan: Number(x.rushDeliverySpan) || 0 })) }; }
      if (cmd === 'spanList') { land(); return { ok: true, fresh: true, server: true, rows: [{ id: String(B.id), title: B.title, span: branch.deliverySpan, busy: branch.isRush, paused: false, busySpan: branch.rushDeliverySpan }] }; }
      if (cmd === 'spanOpen') { land(); form = { busy: branch.isRush, rush: branch.rushDeliverySpan, span: branch.deliverySpan, changes: '' }; return { ok: true, id: String(B.id), d: 0, h: 0, m: branch.deliverySpan, busy: branch.isRush, bd: 0, bh: 0, bm: branch.rushDeliverySpan, changes: '' }; }
      if (cmd === 'busySet') { if (!form) return { ok: false, why: 'no-form' }; form.busy = !!p.busy; if (p.busy && p.bm != null) form.rush = (p.bd || 0) * 1440 + (p.bh || 0) * 60 + p.bm; form.changes = p.changes == null ? '' : String(p.changes); return { ok: true }; }
      if (cmd === 'spanSet') { if (!form) return { ok: false, why: 'no-form' }; form.span = p.d * 1440 + p.h * 60 + p.m; return { ok: true }; }
      if (cmd === 'spanSave') { if (!form) return { ok: false, why: 'no-form' }; if (sc.formSaveFails && at(now) < sc.formSaveFails) return { ok: false, why: 'form-still-open', clicked: true }; saveRecord({ id: B.id, isRush: form.busy, rushDeliverySpan: form.rush, deliverySpan: form.span, deliverySpanChanges: form.changes }); form = null; return { ok: true, clicked: true }; }
      if (cmd === 'spanClose') { form = null; return { ok: true }; }
      return { ok: false, why: 'unknown' };
    }

    /* ---------- chrome.storage, document, window ---------- */
    const store = {}, listeners = [], logs = [];
    const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
    function fire(changes) { if (Object.keys(changes).length) listeners.forEach((f) => addTimer(() => f(changes, 'local'), 0)); }
    const chrome = {
      storage: { local: {
        get(keys, cb) { const r = {}; [].concat(keys).forEach((k) => { if (store[k] !== undefined) r[k] = clone(store[k]); }); addTimer(() => cb && cb(r), 0); },
        set(o, cb) { const ch = {}; Object.keys(o).forEach((k) => { ch[k] = { oldValue: store[k], newValue: clone(o[k]) }; store[k] = clone(o[k]); }); fire(ch); addTimer(() => cb && cb(), 0); },
        remove(k, cb) { const ch = {}; [].concat(k).forEach((x) => { if (x in store) { ch[x] = { oldValue: store[x] }; delete store[x]; } }); fire(ch); addTimer(() => cb && cb(), 0); }
      }, onChanged: { addListener(f) { listeners.push(f); } } },
      runtime: { lastError: undefined, getURL: (p) => p, sendMessage(m, cb) { if (m && m.type === 'notify') logs.push({ t: at(now), e: 'NOTIFY', d: m.title + ': ' + m.message }); if (cb) addTimer(() => cb(null), 0); }, onMessage: { addListener() {} } }
    };
    const docL = {};
    function elem() { return { className: '', classList: { toggle() {}, contains() { return false; } }, setAttribute() {}, appendChild() {}, remove() {}, textContent: '', style: {} }; }
    const document = {
      addEventListener(t, f) { (docL[t] = docL[t] || []).push(f); },
      dispatchEvent(ev) {
        if (ev.type === 'bxw-cmd') { const q = JSON.parse(ev.detail); addTimer(() => { const d = pageCmd(q.cmd, q.args || {}); (docL['bxw-res'] || []).forEach((f) => f({ detail: JSON.stringify({ id: q.id, data: d }) })); }, 200); }
        return true;
      },
      createElement: elem, querySelector: (s) => (/tableGrid/.test(s) ? elem() : null), querySelectorAll: () => [], body: elem(), head: elem(), documentElement: elem()
    };
    const mem = (init) => { const m = Object.assign({}, init); return { getItem: (k) => (k in m ? m[k] : null), setItem: (k, v) => { m[k] = String(v); }, removeItem: (k) => { delete m[k]; } }; };
    const ctx = {
      console, JSON, Math, Promise, Object, Array, String, Number, Boolean, RegExp, Error, URL, isFinite, isNaN, parseInt, parseFloat, encodeURIComponent,
      Date: FakeDate, chrome, document, fetch: fetchMock, AbortController,
      location: { hash: '#/branches?type=locations', host: 'dash.weevi.com' },
      localStorage: mem({ 'ss-bk.theBaseUrl': '"https://api.weevi.com"', 'ss-bk.userinfo': '{"access_token":"x","token_type":"bearer"}', 'ss-bk.countryId': '1' }),
      sessionStorage: mem({}), CustomEvent: function (type, o) { this.type = type; this.detail = o && o.detail; },
      MutationObserver: function () { this.observe = function () {}; this.disconnect = function () {}; }, innerWidth: 1200,
      setTimeout: (f, ms, ...a) => addTimer(f, ms, false, a), setInterval: (f, ms, ...a) => addTimer(f, ms, true, a),
      clearTimeout: (id) => timers.delete(id), clearInterval: (id) => timers.delete(id)
    };
    ctx.window = ctx; ctx.self = ctx;
    ctx.BXLOG = function (e, d) { logs.push({ t: at(now), e, d }); };
    Object.keys(sc.storage || {}).forEach((k) => { store[k] = clone(sc.storage[k]); });
    vm.createContext(ctx);
    vm.runInContext(SRC, ctx, { filename: 'weevi.js' });
    vm.runInContext(SRC_T, ctx, { filename: 'timing.js' });

    /* ---------- briefing.js stand-in: jobs, rechecks, the 10-min self-check ---------- */
    const API = 'https://api.weevi.com', K = API + '|' + B.id;
    let lastSig = null, lastVerify = now;
    function wantAt(m) { let w = 'normal'; sc.timeline.forEach((s) => { if (m >= s.at) w = s.want; }); return w; }
    function plusAt(m) { let p = 0; sc.timeline.forEach((s) => { if (m >= s.at) p = s.plus || 0; }); return p; }
    function briefingTick() {
      const w = wantAt(at(now)), pl = plusAt(at(now)), sig = (w === 'normal' ? 'n' : w) + '+' + pl + '@' + B.normal + '#busy3';
      const jobs = clone(store['bxv-span-jobs']) || {}, rc = clone(store['bxv-span-recheck']) || {};
      let add = false;
      if (sig !== lastSig) { lastSig = sig; add = true; }
      if (rc[K] && rc[K] <= now) { delete rc[K]; chrome.storage.local.set({ 'bxv-span-recheck': rc }); if (!jobs[K]) add = true; }
      if (now - lastVerify >= 10 * 60000) { lastVerify = now; if (!jobs[K]) add = true; }
      if (add) {
        jobs[K] = { api: API, brand: B.brand, branchId: B.id, branchName: B.title, normal: B.normal, zone: null, own: w === 'normal' ? null : w, plus: pl, why: pl ? 'RD BDC1' : '', want: w === 'normal' && !pl ? 'normal' : sig, fast: false, exact: sc.exact, at: now };
        chrome.storage.local.set({ 'bxv-span-jobs': jobs });
      }
    }
    addTimer(briefingTick, 10000, true);
    (sc.handEdits || []).forEach((h) => addTimer(() => { land(); zones[h.zone].deliverySpan = h.span; }, h.at * 60000));   // a manager types a zone time in Weevi

    /* ---------- run ---------- */
    const END = T0 + sc.minutes * 60000;
    (async function loop() {
      while (now < END) {
        let next = null;
        timers.forEach((t, id) => { if (!next || t.when < next.t.when) next = { id, t }; });
        if (!next) break;
        now = Math.max(now, next.t.when);
        if (next.t.rep) next.t.when = now + next.t.rep; else timers.delete(next.id);
        try { next.t.fn.apply(null, next.t.args || []); } catch (e) { logs.push({ t: at(now), e: 'THROW', d: String(e && e.stack || e) }); }
        for (let i = 0; i < 4; i++) await new Promise((r) => setImmediate(r));   // let the extension's promises run
      }
      now = END + 3 * 3600000; land();                           // late saves still in Weevi's queue land in the end
      finish({ seen, logs, zones, branch, at, store, deltaSaves });
    })();
  });
}

/* ---------- scenarios ---------- */
const DD = { id: 591, brand: 'DD', title: 'DD Achrafieh', normal: 40,
  zones: [{ id: 5001, title: 'Achrafieh', normal: 40, main: true }, { id: 5002, title: 'Gemmayze', normal: 45 }, { id: 5003, title: 'Sassine', normal: 40 }, { id: 5004, title: 'Mar Mikhael', normal: 50 }] };
const UPDOWN = [{ at: 5, want: 55 }, { at: 70, want: 'normal' }, { at: 130, want: 70 }, { at: 140, want: 45 }, { at: 200, want: 'normal' }];
const SCEN = [
  { name: 'Exact ON, Weevi fast (saves land in 10 s)', exact: true, branch: DD, start: {}, lag: 1 / 6, timeline: UPDOWN, minutes: 260 },
  { name: 'Exact ON, Weevi slow (every save lands 12 min late)', exact: true, branch: DD, start: {}, lag: 12, timeline: UPDOWN, minutes: 260 },
  { name: 'Exact ON, Weevi very slow (35 min late, past the 30-min wait)', exact: true, branch: DD, start: {}, lag: 35, timeline: UPDOWN, minutes: 320 },
  { name: 'Exact ON, half of the saves lost, the rest 8-25 min late', exact: true, branch: DD, start: {}, lag: (n) => n % 2 ? 'lost' : 8 + (n * 7) % 18, timeline: UPDOWN, minutes: 320 },
  { name: 'Exact ON, first run on a branch left +15 by the old way (normals never learned)', exact: true, branch: DD, start: { busy: 15, shift: 15 }, lag: 3, timeline: [{ at: 0, want: 'normal' }, { at: 40, want: 60 }, { at: 100, want: 'normal' }], minutes: 160 },
  { name: 'Exact ON, Weevi refuses every zone save (must change nothing, alert)', exact: true, branch: DD, start: {}, lag: 1, refuseZones: true, timeline: [{ at: 5, want: 55 }], minutes: 60, expectNoZoneChange: true },
  { name: 'Exact ON, an old add/remove save (+15) from before the update lands 20 min late', exact: true, branch: DD, start: {}, lag: 1,
    preQueue: [{ atMin: 20, delta: 15 }], storage: { 'bxv-span-tpend': { 'https://api.weevi.com|591': { from: 40, expect: 55, at: Date.UTC(2026, 11, 19, 9, 55), busy: 15 } } },
    timeline: [{ at: 0, want: 'normal' }], minutes: 80, allowExtra: 15, maxBadMin: 5 },
  { name: 'Exact ON, saving ONE zone (Sassine) changes another setting: that zone put back + left alone, the others still change, never the old way', exact: true, branch: DD, start: {}, lag: 0.5, zoneSideEffect: [5003],
    timeline: [{ at: 5, want: 55 }, { at: 60, want: 'normal' }, { at: 80, want: 60 }], minutes: 120, endFrozen: [5003] },
  { name: 'Exact ON, Weevi always refuses ONE zone (Gemmayze): the other zones still change, that one is left alone + alert', exact: true, branch: DD, start: {}, lag: 1, refuseZoneIds: [5002],
    timeline: [{ at: 5, want: 55 }, { at: 60, want: 'normal' }, { at: 90, want: 70 }], minutes: 130, frozen: [5002] },
  { name: 'Tonight (Dec 19): PC still has the old "exact switched off" flag, zones pushed to 0 by the old way: set back exactly, never add/remove', exact: true, branch: DD, start: { shift: -40 }, lag: 2,
    storage: { 'bxv-exact-off': { at: Date.UTC(2026, 11, 19, 16, 25), branch: 'DD Achrafieh' },
      'bxv-zone-normals': { 'https://api.weevi.com|591': { at: Date.UTC(2026, 11, 19, 16, 19), spans: { 5001: 40, 5002: 45, 5003: 40, 5004: 50 } } } },
    timeline: [{ at: 0, want: 'normal' }, { at: 30, want: 55 }, { at: 70, want: 'normal' }], minutes: 110, allowLowUntil: 6 },
  { name: 'A manager changes Mar Mikhael 50 → 60 in Weevi at normal time: kept, and the next raise starts from 60', exact: true, branch: DD, start: {}, lag: 1,
    handEdits: [{ at: 20, zone: 5004, span: 60, normal: 60 }], timeline: [{ at: 0, want: 'normal' }, { at: 50, want: 55 }, { at: 90, want: 'normal' }], minutes: 130 },
  { name: 'Own + linked ADDED: DD Achrafieh 55 (+15) and RD BDC1 +15 -> Busy +30, zones +30; BDC1 back -> +15; all back -> normal', exact: true, branch: DD, start: {}, lag: 1,
    timeline: [{ at: 5, want: 55 }, { at: 30, want: 55, plus: 15 }, { at: 80, want: 55, plus: 0 }, { at: 120, want: 'normal', plus: 15 }], minutes: 170 },
  { name: 'Linked only (BDC1 +20, nothing posted) then all back to normal', exact: true, branch: DD, start: {}, lag: 1,
    timeline: [{ at: 5, want: 'normal', plus: 20 }, { at: 60, want: 'normal', plus: 0 }], minutes: 110 },
  { name: 'Dec 20: zone with a picture Weevi refuses as we write it ("Invalid file name in imgSrc"): sent again as Weevi gave it, set', exact: true, branch: DD, start: {}, lag: 1, imgZone: 5003,
    timeline: [{ at: 5, want: 55 }, { at: 60, want: 'normal' }], minutes: 110 },
  { name: 'Dec 20 3:15 PM: Weevi\'s Location Settings SAVE hangs for 60 min: Busy set through Weevi\'s server instead (exact), zones as usual', exact: true, branch: DD, start: {}, lag: 1, formSaveFails: 60,
    timeline: [{ at: 5, want: 55 }, { at: 30, want: 70 }, { at: 90, want: 'normal' }], minutes: 140 },
  { name: 'Editor switch "exact zone times" OFF (old setting): still exact, Weevi very slow (35 min late)', exact: false, branch: DD, start: {}, lag: 35, timeline: UPDOWN, minutes: 320 }
];

(async function main() {
  const pick = process.argv[2] && /^\d+$/.test(process.argv[2]) ? [Number(process.argv[2]) - 1] : SCEN.map((_, i) => i);
  const verbose = process.argv.indexOf('-v') > 0;
  let failed = 0;
  for (const i of pick) {
    const sc = SCEN[i], B = sc.branch;
    const r = await runScenario(sc, verbose);
    const raise = (s) => (s.want === 'normal' ? 0 : Math.max(s.want, B.normal) - B.normal) + (s.plus || 0);   // own + linked: ADDED (4.62.4)
    const maxRaise = Math.max(0, ...sc.timeline.map(raise));
    const finalWant = raise(sc.timeline[sc.timeline.length - 1]);
    const bad = [];
    r.seen.forEach((s) => s.z.forEach((z) => {
      let n = B.zones.filter((x) => String(x.id) === z.id)[0].normal;
      (sc.handEdits || []).forEach((h) => { if (String(h.zone) === z.id && s.t >= h.at) n = h.normal; });
      if ((sc.frozen || []).indexOf(Number(z.id)) >= 0) { if (z.s !== n) bad.push('min ' + s.t.toFixed(1) + ': refused zone ' + z.id + ' changed to ' + z.s); return; }
      if ((sc.endFrozen || []).indexOf(Number(z.id)) >= 0) return;   // put back: checked at the end
      if (sc.allowLowUntil && s.t < sc.allowLowUntil) return;   // the starting damage, being repaired
      if (z.s < n || z.s > n + maxRaise + (sc.allowExtra || 0)) bad.push('min ' + s.t.toFixed(1) + ': zone ' + z.id + ' = ' + z.s + ' (allowed ' + n + '..' + (n + maxRaise) + ')');
    }));
    const endN = (z) => { let n = z.normal; (sc.handEdits || []).forEach((h) => { if (h.zone === z.id) n = h.normal; }); return n; };
    const endOk = B.zones.every((z) => r.zones[z.id].deliverySpan === endN(z) + (sc.expectNoZoneChange || (sc.frozen || []).concat(sc.endFrozen || []).indexOf(z.id) >= 0 ? 0 : finalWant) && r.zones[z.id].phone !== "changed by Weevi") && (sc.expectNoZoneChange || (finalWant ? r.branch.isRush && r.branch.rushDeliverySpan === finalWant : !r.branch.isRush));
    // an excursion caused by an old save landing late must be corrected within maxBadMin minutes
    let longest = 0;
    if (sc.maxBadMin) { let from = null; r.seen.forEach((s) => { const off = s.z.some((z) => z.s !== B.zones.filter((x) => String(x.id) === z.id)[0].normal); if (off && from == null) from = s.t; if (!off && from != null) { longest = Math.max(longest, s.t - from); from = null; } }); if (from != null) longest = Infinity; if (longest > sc.maxBadMin) bad.push('wrong for ' + longest.toFixed(1) + ' min (max ' + sc.maxBadMin + ')'); }
    const lastX = (r.store['bxv-exact-last'] || {})['https://api.weevi.com|' + B.id];
    if (sc.exact && !sc.refuseZones && !sc.zoneSideEffect && lastX && !lastX.ok) bad.push('last exact save never marked proven (learning would stay blocked)');
    if (r.deltaSaves) bad.push(r.deltaSaves + ' "add/remove minutes" saves (must be 0)');
    const ok = !bad.length && endOk;
    if (!ok && !sc.informative) failed++;
    console.log('\n' + (ok ? 'PASS' : sc.informative ? 'RUNS AWAY (expected, old way)' : 'FAIL') + '  #' + (i + 1) + ' ' + sc.name);
    console.log('  zones seen in Weevi (minute: main zone / all zones, Busy):');
    r.seen.slice(0, 40).forEach((s) => console.log('   ' + s.t.toFixed(1).padStart(6) + ': ' + String(s.main).padStart(3) + '  [' + s.all + ']  busy ' + s.busy));
    if (r.seen.length > 40) console.log('   … ' + (r.seen.length - 40) + ' more');
    console.log('  end: zones [' + B.zones.map((z) => r.zones[z.id].deliverySpan).join(',') + '], busy ' + (r.branch.isRush ? r.branch.rushDeliverySpan : 'off') + '  (want normal + ' + finalWant + ')');
    bad.slice(0, 5).forEach((b) => console.log('  OUT OF RANGE ' + b));
    const throws = r.logs.filter((l) => l.e === 'THROW' || l.e === 'error');
    throws.slice(0, 3).forEach((l) => { console.log('  ERROR ' + JSON.stringify(l.d)); if (!sc.informative) failed++; });
    const notes = r.logs.filter((l) => l.e === 'NOTIFY');
    if (notes.length) console.log('  alerts: ' + notes.length + ' (first: ' + notes[0].d.slice(0, 140) + ')');
    if (verbose) r.logs.filter((l) => !/^span-wait$/.test(l.e)).forEach((l) => console.log('    ' + l.t.toFixed(1).padStart(6) + ' ' + l.e + ' ' + JSON.stringify(l.d).slice(0, 220)));
  }
  console.log('\n' + (failed ? failed + ' FAILED' : 'all passed'));
  process.exit(failed ? 1 : 0);
})();

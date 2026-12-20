/* Usage: node tools/live-test/run-live.js   (needs Node + Playwright with Chromium; never touches the real Weevi:
   dash.weevi.com and api.weevi.com are answered by the fake below, inside the test browser).
   Live browser test: the real Briefing View 4.51.0 extension in Chromium, the real TEST briefing page (DD),
   and a fake Weevi (dash.weevi.com page + api.weevi.com server) that can be slowed down or made to refuse saves. */
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const HERE = __dirname, SRC = path.join(__dirname, '..', '..', 'BriefingView'), OUT = path.join(require('os').tmpdir(), 'bxv-live-test'), EXT = path.join(OUT, 'ext'), PROF = path.join(OUT, 'prof');
fs.mkdirSync(OUT, { recursive: true });
fs.rmSync(EXT, { recursive: true, force: true }); fs.rmSync(PROF, { recursive: true, force: true });
fs.cpSync(SRC, EXT, { recursive: true });
fs.writeFileSync(path.join(EXT, 'toters-links.json'), JSON.stringify({
  updated: 'test', enabled: true, branches: {}, ingredients: {},
  weevi: { enabled: false },
  brands: { dd: { enabled: true, branches: {}, ingredients: {}, auto: {},
    weevi: { enabled: true, api: 'https://api.weevi.com', brand: 'DD', branches: {
      achrafieh: { branch: 'DD Achrafieh', branchId: 591, branchName: 'DD Achrafieh' },
      hamra: { branch: 'DD Hamra', branchId: 669, branchName: 'DD Hamra' } } } } },
  spanFollow: []
}, null, 1));

/* ---------- fake Weevi server ---------- */
const T0 = Date.now(), mins = () => ((Date.now() - T0) / 60000).toFixed(1);
const S = { lag: 2000, refuseApiBranchSave: false, refuseZoneIds: [], saves: [], refused: 0 };
const branches = { 591: { id: 591, title: 'DD Achrafieh', deliverySpan: 40, isRush: false, rushDeliverySpan: 0, isBusy: false, deliveryBranch: true, imgSrc: '[]', phone: '01 111', BranchPositions: [{ id: 1, lat: 33.88, lng: 35.52 }] },
                   669: { id: 669, title: 'DD Hamra', deliverySpan: 40, isRush: false, rushDeliverySpan: 0, isBusy: false, deliveryBranch: true, imgSrc: '[]', phone: '01 222', BranchPositions: [{ id: 2, lat: 33.89, lng: 35.48 }] } };
const ZN = { 7001: [591, 'Achrafieh', 40], 7002: [591, 'Gemmayze', 45], 7003: [591, 'Sassine', 40], 7004: [591, 'Mar Mikhael', 50],
             7101: [669, 'Hamra', 40], 7102: [669, 'Ras Beirut', 45], 7103: [669, 'Verdun', 50] };
const zones = {}; Object.keys(ZN).forEach((id) => { zones[id] = { id: Number(id), branchId: ZN[id][0], title: ZN[id][1], deliverySpan: ZN[id][2], imgSrc: null, BranchPositions: [{ id: 900 + Number(id), lat: 33.8, lng: 35.5 }] }; });
const normalOf = (id) => ZN[id][2];
const history = [];
function snap(why) {
  const s = Object.keys(zones).map((id) => zones[id].title + ' ' + zones[id].deliverySpan).join(', ');
  const b = Object.keys(branches).map((id) => branches[id].title.replace('DD ', '') + ' Busy ' + (branches[id].isRush ? branches[id].rushDeliverySpan : 'off')).join(', ');
  const line = b + ' | ' + s;
  if (!history.length || history[history.length - 1].line !== line) { history.push({ t: mins(), line, z: JSON.parse(JSON.stringify(zones)), b: JSON.parse(JSON.stringify(branches)) }); console.log('  [weevi ' + mins() + 'm] ' + line + (why ? '   <- ' + why : '')); }
}
function apply(body, how) {
  const id = Number(body.id);
  setTimeout(() => {
    if (branches[id]) {
      const b = branches[id]; b.isRush = !!body.isRush; b.rushDeliverySpan = Number(body.rushDeliverySpan) || 0; b.deliverySpan = Number(body.deliverySpan);
      const ch = Number(body.deliverySpanChanges) || 0;
      if (ch) Object.keys(zones).forEach((z) => { if (zones[z].branchId === id) zones[z].deliverySpan += ch; });
      snap('branch save landed (' + how + (ch ? ', zones ' + (ch > 0 ? '+' : '') + ch : '') + ')');
    } else if (zones[id]) { zones[id].deliverySpan = Number(body.deliverySpan); snap('zone save landed'); }
  }, S.lag);
}
const CORS = { 'Access-Control-Allow-Origin': 'https://dash.weevi.com', 'Access-Control-Allow-Headers': 'authorization, content-type, x-form', 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS' };
async function api(route) {
  const req = route.request(), u = new URL(req.url());
  const json = (st, o) => route.fulfill({ status: st, headers: Object.assign({ 'Content-Type': 'application/json' }, CORS), body: JSON.stringify(o) });
  if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS });
  if (/\/api\/branches\/GetAll/i.test(u.pathname)) return json(200, Object.keys(branches).map((id) => Object.assign({ elementType: 'marker' }, branches[id])).concat(Object.keys(zones).map((id) => Object.assign({ elementType: 'polygon' }, zones[id]))));
  if (/getbyid/i.test(u.pathname)) { const id = Number(u.searchParams.get('id')), r = branches[id] || zones[id]; return r ? json(200, { model: r }) : json(404, {}); }
  if (/UpdateBranch/i.test(u.pathname)) {
    const body = JSON.parse(req.postData() || '{}'), id = Number(body.id), fromForm = !!req.headers()['x-form'];
    if (branches[id] && !fromForm && S.refuseApiBranchSave) { S.refused++; return json(400, { message: 'refused (test)' }); }
    if (zones[id] && S.refuseZoneIds.indexOf(id) >= 0) { S.refused++; return route.fulfill({ status: 400, headers: CORS, body: '""' }); }   // like live Weevi Dec 19 (Salim El Hos)
    if (branches[id] && !fromForm) branches[id].imgSrc = '[{"name":"changed.png"}]';   // like live Weevi Dec 19: the direct save changed the picture
    S.saves.push({ t: mins(), id, kind: branches[id] ? (fromForm ? 'form' : 'api-branch') : 'zone', changes: body.deliverySpanChanges || '' });
    apply(body, fromForm ? 'Location Settings form' : 'direct');
    return json(200, {});
  }
  return json(200, []);                                     // anything else the helpers read (items lists): empty
}

(async () => {
  const ctx = await chromium.launchPersistentContext(PROF, { channel: 'chromium', headless: true, viewport: { width: 1300, height: 900 },
    args: ['--disable-extensions-except=' + EXT, '--load-extension=' + EXT] });
  const pageJs = fs.readFileSync(path.join(HERE, 'fake-weevi-page.js'), 'utf8').replace("headers: Object.assign({ 'Content-Type': 'application/json' }, H)", "headers: Object.assign({ 'Content-Type': 'application/json', 'X-Form': '1' }, H)");
  await ctx.route('https://dash.weevi.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><html><head><title>Weevi (fake)</title></head><body><script>' + pageJs + '</script></body></html>' }));
  await ctx.route('https://api.weevi.com/**', api);
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker');
  const id = new URL(sw.url()).host;
  await sw.evaluate(() => new Promise((r) => chrome.storage.local.set({ 'bxv-test-dryrun': false, 'bxv-test-auto': true }, r)));
  const weevi = await ctx.newPage(); await weevi.goto('https://dash.weevi.com/#/branches?type=locations');
  const bp = await ctx.newPage(); bp.on('dialog', (d) => d.accept());
  const errs = []; [weevi, bp].forEach((p) => p.on('pageerror', (e) => errs.push(String(e))));
  await bp.goto('chrome-extension://' + id + '/test.html?brand=dd');
  await bp.waitForTimeout(4000);
  console.log('Extension ' + id + ' · version ' + (await sw.evaluate(() => chrome.runtime.getManifest().version)));
  snap('start');

  async function post(branch, m) {
    await bp.evaluate(([b, m]) => { document.getElementById('tp-branch').value = b; document.getElementById('tp-min').value = String(m); document.getElementById('tp-time').click(); }, [branch, m]);
    console.log('\n[briefing ' + mins() + 'm] ' + branch + ': Time Given ' + m + ' min');
  }
  async function clean() { await bp.evaluate(() => document.getElementById('tp-clean').click()); console.log('\n[briefing ' + mins() + 'm] Clean briefing (every branch 30 min = normal)'); }
  function state() { const o = {}; Object.keys(zones).forEach((z) => { o[z] = zones[z].deliverySpan; }); return o; }
  function expectOk(want, fixed) {   // want: { 591: extra, 669: extra }; fixed: { zoneId: value } for a zone Weevi refuses
    return Object.keys(zones).every((z) => zones[z].deliverySpan === (fixed && fixed[z] != null ? fixed[z] : normalOf(z) + want[zones[z].branchId])) &&
      Object.keys(branches).every((b) => want[b] ? branches[b].isRush && branches[b].rushDeliverySpan === want[b] : !branches[b].isRush);
  }
  const results = [];
  async function phase(name, want, maxMs, maxRaise, fixed) {
    const t = Date.now(); let ok = false, bad = '';
    while (Date.now() - t < maxMs) {
      await new Promise((r) => setTimeout(r, 2000)); snap();
      Object.keys(zones).forEach((z) => { const v = zones[z].deliverySpan, n = normalOf(z), mx = maxRaise[zones[z].branchId]; if ((v < n || v > n + mx) && !bad) bad = zones[z].title + ' = ' + v + ' (allowed ' + n + '..' + (n + mx) + ')'; });
      if (expectOk(want, fixed || S.fixed)) { ok = true; break; }
    }
    const secs = Math.round((Date.now() - t) / 1000);
    results.push({ name, ok: ok && !bad, secs, bad });
    console.log((ok && !bad ? '  ✔ PASS' : '  ✘ FAIL') + ' ' + name + ' (' + secs + ' s)' + (bad ? ' · OUT OF RANGE: ' + bad : '') + (ok ? '' : ' · not reached'));
  }

  console.log('\n=== 1. Weevi normal speed: DD Achrafieh 55 min (Busy 15, every Achrafieh zone +15, Hamra untouched)');
  S.lag = 2000; await post('DD Achrafieh', 55);
  await phase('Achrafieh raised to 55 (DD: Weevi 60, Busy 20)', { 591: 20, 669: 0 }, 180000, { 591: 20, 669: 0 });

  console.log('\n=== 2. Weevi SLOW (every save lands 100 s late): DD Achrafieh 70 min (Busy 30)');
  S.lag = 100000; await post('DD Achrafieh', 70);
  await phase('Achrafieh 70 with slow Weevi: no double add (Weevi 75)', { 591: 35, 669: 0 }, 9 * 60000, { 591: 35, 669: 0 });

  console.log('\n=== 3. Weevi refuses the direct branch save (400): DD Hamra 60 min, Busy must go through the Location Settings form');
  S.lag = 2000; S.refuseApiBranchSave = true; await post('DD Hamra', 60);
  await phase('Hamra 60 via the form fallback (Weevi 65)', { 591: 35, 669: 25 }, 4 * 60000, { 591: 35, 669: 25 });
  S.refuseApiBranchSave = false;

  console.log('\n=== 4. Weevi tab reloaded in the middle of a change: DD Achrafieh 50 min (Busy 10), slow Weevi 40 s');
  S.lag = 40000; await post('DD Achrafieh', 50);
  setTimeout(() => { weevi.reload().then(() => console.log('  [test ' + mins() + 'm] Weevi tab reloaded')).catch(() => {}); }, 45000);
  await phase('Achrafieh 50 after a tab reload mid-change (Weevi 55)', { 591: 15, 669: 25 }, 8 * 60000, { 591: 35, 669: 25 });

  console.log('\n=== 4b. Weevi always refuses ONE zone (Ras Beirut): DD Hamra 45 min (Busy 5), the other zones must still change');
  S.lag = 2000; S.refuseZoneIds = [7102]; await post('DD Hamra', 45);
  await phase('Hamra 45 with Ras Beirut refused: Hamra + Verdun set, Ras Beirut left at 70', { 591: 15, 669: 10 }, 4 * 60000, { 591: 35, 669: 25 }, { 7102: 70 });

  console.log('\n=== 5. Everything back to normal (clean briefing), Weevi slow 30 s');
  S.lag = 30000; await clean();
  S.fixed = { 7102: 70 };   // Ras Beirut is still refused: left alone (6 h), everything else back to normal
  await phase('all branches back to normal (refused zone left alone)', { 591: 0, 669: 0 }, 8 * 60000, { 591: 15, 669: 25 });
  const direct = S.saves.filter((x) => x.kind === 'api-branch').length;
  results.push({ name: 'Busy never sent with the direct save while "fast delivery time" is OFF (' + direct + ' direct saves)', ok: direct === 0 });

  const log = await sw.evaluate(() => new Promise((r) => chrome.storage.local.get(null, (a) => { let L = []; Object.keys(a).forEach((k) => { if (/^bxv-log-/.test(k) && Array.isArray(a[k])) L = L.concat(a[k]); }); r(L.sort((x, y) => x.t - y.t)); })));
  const keep = log.filter((l) => /^(exact|span-job|span-done|span-fail|fast-span|span-target|error|span-form|span-saved|span-unsure)/.test(l.e));
  fs.writeFileSync(path.join(OUT, 'steplog.json'), JSON.stringify(log, null, 1));
  console.log('\n--- extension step log (delivery-time lines) ---');
  keep.forEach((l) => console.log('  ' + new Date(l.t).toISOString().slice(11, 19) + ' ' + l.e + ' ' + JSON.stringify(l.d || l).slice(0, 230)));
  console.log('\n--- saves Weevi received ---'); console.log('  ' + S.saves.map((s) => s.t + 'm ' + s.kind + (s.changes ? '(' + s.changes + ')' : '')).join(', '));
  console.log('  refused direct saves: ' + S.refused + ' · "add/remove minutes" saves: ' + S.saves.filter((s) => s.changes).length);
  console.log('  page errors: ' + (errs.length ? errs.join(' | ') : 'none'));
  await bp.screenshot({ path: path.join(OUT, 'briefing.png') });
  console.log('\n=== RESULT ===');
  results.forEach((r) => console.log((r.ok ? 'PASS ' : 'FAIL ') + r.name));
  await ctx.close();
  process.exit(results.every((r) => r.ok) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(2); });

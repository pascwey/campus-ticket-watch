// End-to-end test in real Chrome against the Firebase emulators, with simulated GPS.
//
//   1. npm run dev:emulators      (in one terminal)
//   2. npm run test:e2e           (in another)
//
// Env: CHROME_PATH (default: Chrome on Windows), E2E_URL, E2E_OUT (screenshot folder).
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const URL = process.env.E2E_URL || 'http://localhost:5173/';
const ORIGIN = new globalThis.URL(URL).origin;
const OUT = process.env.E2E_OUT || join(tmpdir(), 'ticket-watch-e2e');
mkdirSync(OUT, { recursive: true });
const CHROME = process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = (page, name) => page.screenshot({ path: join(OUT, name) });

// Positions (all inside the ~3 km campus area)
const SPOT = { latitude: 42.6690, longitude: 21.1945, accuracy: 15 };  // ~200 m SE of campus
const NEAR = { latitude: 42.6693, longitude: 21.1951, accuracy: 15 };  // ~55 m from SPOT

const logs = [];
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`); };
const RUN = Date.now().toString(36);
const U = (n) => n + RUN; // fresh users each run (no rate-limit leftovers)

async function waitForServer() {
  for (let i = 0; i < 90; i++) {
    try { if ((await fetch(URL)).ok) return; } catch {}
    await sleep(1000);
  }
  throw new Error(`dev server not reachable at ${URL} — run "npm run dev:emulators" first`);
}
function watch(page, who) {
  page.on('console', (m) => { if (['error', 'warn', 'warning'].includes(m.type())) logs.push(`[${who}] console.${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[${who}] PAGE ERROR: ${e.message}`));
  page.on('response', (r) => { if (r.status() >= 400) logs.push(`[${who}] HTTP ${r.status()}: ${r.url().slice(0, 120)}`); });
}
const clearToast = (page) => page.evaluate(() => { document.querySelector('#toast').hidden = true; });
const toastHas = (page, text, timeout = 8000) =>
  page.waitForFunction((t) => { const el = document.querySelector('#toast'); return !el.hidden && el.textContent.includes(t); }, { timeout }, text)
    .then(() => true, () => false);
const text = (page, sel) => page.$eval(sel, (e) => e.textContent.replace(/\s+/g, ' ').trim()).catch(() => '');
const visible = (page, sel) => page.$eval(sel, (e) => !e.closest('[hidden]') && getComputedStyle(e).display !== 'none').catch(() => false);
const pinCount = (p) => p.$$eval('.pin:not(.draft)', (m) => m.length);
const waitPins = (p, n, timeout = 8000) => p.waitForFunction((n) => document.querySelectorAll('.pin:not(.draft)').length === n, { timeout }, n).then(() => true, () => false);
const signInAs = async (p, who) => {
  await p.evaluate(async () => { if (window.__ctwDevSignOut) await window.__ctwDevSignOut(); });
  await sleep(400);
  await p.evaluate((u) => window.__ctwDevSignIn(u), who);
  await p.waitForFunction(() => document.querySelector('#signin').hidden, { timeout: 10000 });
  await sleep(1200);
};
const pickTile = (p, type) => p.click(`.tile:has(input[value="${type}"])`);
const confirmDelete = async (p) => {
  await p.click('#detail-delete');
  await p.waitForSelector('#decide-sheet[open]', { timeout: 5000 });
  await clearToast(p);
  await p.click('#decide-primary');
};
async function dragHandle(p, sel, dy) {
  const box = await p.$eval(sel, (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  await p.mouse.move(box.x, box.y);
  await p.mouse.down();
  for (let i = 1; i <= 8; i++) await p.mouse.move(box.x, box.y + (dy * i) / 8);
  await p.mouse.up();
  await sleep(300);
}

await waitForServer();
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-first-run', '--lang=en-US', '--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});

let cleanupPage = null; // any signed-in-capable page, used to delete the test's reports at the end

try {
  // ---------- Alice: phone, light mode, standing at SPOT ----------
  const ctxA = await browser.createBrowserContext();
  await ctxA.overridePermissions(ORIGIN, ['geolocation']);
  const a = await ctxA.newPage();
  watch(a, 'alice');
  await a.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await a.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true });
  await a.setGeolocation(SPOT);
  await a.goto(URL, { waitUntil: 'networkidle2' });
  check('sign-in screen shown when signed out', await visible(a, '#signin'));
  await shot(a, 'light-1-signin.png');
  await signInAs(a, U('alice'));
  cleanupPage = a;
  await a.waitForFunction(() => document.querySelector('.vector-base canvas') || document.querySelectorAll('.leaflet-tile-loaded').length > 3, { timeout: 30000 }).catch(() => {});
  check('base map loads', await a.evaluate(() => Boolean(document.querySelector('.vector-base canvas'))), 'vector');
  check('OSM attribution shown', (await text(a, '.leaflet-control-attribution')).includes('OpenStreetMap contributors'));
  check('rounded font loaded', await a.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px "Nunito Variable"'); }));
  check('campus chip names RIT Kosovo', /RIT Kosovo/.test(await text(a, '#campus-chip')), await text(a, '#campus-chip'));
  const centred = await a.evaluate(() => {
    const m = document.querySelector('.campus-mark .cm-badge')?.getBoundingClientRect();
    const top = document.querySelector('.top').getBoundingClientRect().bottom;
    const panel = document.querySelector('#status').getBoundingClientRect().top;
    if (!m) return null;
    const mid = (top + panel) / 2;
    return { dx: Math.round(m.x + m.width / 2 - innerWidth / 2), dy: Math.round(m.y + m.height / 2 - mid) };
  });
  check('opens centred on RIT Kosovo (visible map area)', centred && Math.abs(centred.dx) < 40 && Math.abs(centred.dy) < 40, JSON.stringify(centred));
  check('Report button visible', await visible(a, '#report-btn'));
  await a.waitForSelector('.me-dot', { timeout: 6000 }).then(() => check('blue location dot shown (permission already granted)', true), () => check('blue location dot shown (permission already granted)', false));
  await sleep(1500);
  await shot(a, 'light-2-home.png');
  const before = await pinCount(a);

  // Report button -> at my location
  await a.click('#report-btn');
  await a.waitForSelector('#report-sheet[open]', { timeout: 15000 });
  check('Report button opens form at my location', (await text(a, '#report-where')).includes('At your location'), await text(a, '#report-where'));
  check('form opens with nothing pre-selected (focus on the title)', await a.evaluate(() =>
    document.activeElement?.id === 'report-title' && !document.querySelector('#report-form input[name="type"]:checked')));
  check('form has 3 big type tiles with icons', (await a.$$eval('.tile .tile-icon svg', (e) => e.length)) === 3);
  check('form shows officer-privacy reminder', (await text(a, '#report-sheet .reminder')).includes('never names or photos of officers'));
  check('post disabled until a type is picked', await a.$eval('#report-submit', (e) => e.disabled));
  await a.type('#note', 'x'.repeat(100));
  check('note limited to 80 chars', (await a.$eval('#note', (e) => e.value.length)) === 80);
  await a.$eval('#note', (e) => { e.value = ''; e.dispatchEvent(new Event('input')); });
  await a.type('#note', 'White car by the main gate');
  await pickTile(a, 'enforcement');
  await shot(a, 'light-3-form.png');
  await clearToast(a);
  await a.click('#report-submit');
  check('report posts', await toastHas(a, 'Posted'));
  check('pin appears on map', await waitPins(a, before + 1));
  check('pin has type icon + age badge', await a.evaluate(() => [...document.querySelectorAll('.pin:not(.draft)')].some((p) => p.querySelector('.pin-head svg') && p.querySelector('.pin-age')?.textContent === 'now')));
  check('panel shows report cards', (await a.$$('.rcard')).length >= 1, await text(a, '.rcard'));
  check('campus chip warns about nearby enforcement', /Enforcement/.test(await text(a, '#chip-status')), await text(a, '#chip-status'));
  await sleep(2500);
  await shot(a, 'light-4-reported.png');

  // Owner fixes a mistake (no new report, no rate limit)
  await a.click('#status-main');
  await a.waitForFunction(() => !document.querySelector('#detail').hidden, { timeout: 5000 });
  check('owner sees Edit (10-minute window)', await visible(a, '#detail-edit'), await text(a, '#detail-edit'));
  await a.click('#detail-edit');
  await a.waitForSelector('#report-sheet[open]', { timeout: 5000 });
  check('edit form is prefilled', (await text(a, '#report-title')) === 'Fix your report' && (await a.$eval('#note', (e) => e.value)) === 'White car by the main gate', await text(a, '#report-where'));
  await a.$eval('#note', (e) => { e.value = ''; e.dispatchEvent(new Event('input')); });
  await a.type('#note', 'White car, gate 2');
  await clearToast(a);
  await a.click('#report-submit');
  check('owner can fix their report', await toastHas(a, 'Report updated'));
  await a.click('#status-main');
  await a.waitForFunction(() => !document.querySelector('#detail').hidden, { timeout: 5000 });
  check('fixed note shows', /gate 2/.test(await text(a, '#detail-note')), await text(a, '#detail-note'));
  await a.click('#detail-close');
  await sleep(300);

  // "Choose on map instead"
  const box = await a.$eval('#report-btn', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, disabled: e.disabled }; });
  const hit = await a.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e?.closest('button')?.id || e?.className?.baseVal || e?.className || e?.tagName; }, box);
  await a.click('#report-btn');
  const okSheet = await a.waitForSelector('#report-sheet[open]', { timeout: 15000 }).then(() => true, () => false);
  if (!okSheet) {
    await shot(a, 'debug-report-btn.png');
    console.log('DEBUG report-btn:', JSON.stringify(box), 'element at centre:', hit, '| hint:', await text(a, '#hint'), '| toast:', await text(a, '#toast'));
    throw new Error('Report button did not open the form');
  }
  await a.click('#report-pick');
  await sleep(300);
  check('"Choose on map instead" closes form and shows hint', !(await a.$('#report-sheet[open]')) && (await visible(a, '#hint')), await text(a, '#hint'));

  // Rate limit via map tap
  const vw = await a.evaluate(() => ({ x: innerWidth / 2, y: innerHeight / 2 }));
  await a.mouse.click(vw.x - 80, vw.y - 150);
  const opened = await a.waitForSelector('#report-sheet[open]', { timeout: 5000 }).then(() => true, () => false);
  if (!opened) {
    await shot(a, 'debug-map-tap.png');
    console.log('DEBUG at tap:', await a.evaluate((x, y) => { const e = document.elementFromPoint(x, y); return e && (e.id || e.className?.baseVal || e.className); }, vw.x - 80, vw.y - 150),
      '| detail hidden:', await a.$eval('#detail', (e) => e.hidden), '| hint:', await text(a, '#hint'));
    throw new Error('map tap did not open the report form');
  }
  check('map tap opens form with distance from campus', /from campus|On campus/.test(await text(a, '#report-where')), await text(a, '#report-where'));
  await pickTile(a, 'tickets');
  const cooldown = await a.$eval('#cooldown', (e) => (e.hidden ? '' : e.textContent));
  check('30-second gap shown in form', cooldown.includes('post again') && (await a.$eval('#report-submit', (e) => e.disabled)), cooldown);
  await a.$eval('#report-submit', (e) => (e.disabled = false)); // bypass the UI: rules must still reject
  await a.click('#report-submit');
  await a.waitForFunction(() => !document.querySelector('#report-error').hidden, { timeout: 8000 }).catch(() => {});
  check('server rules block a 2nd report within 30 s', (await text(a, '#report-error')).includes('too fast'));
  await a.click('#report-cancel');

  // ---------- Bob: desktop, dark mode, walks near the report ----------
  const ctxB = await browser.createBrowserContext();
  await ctxB.overridePermissions(ORIGIN, ['geolocation']);
  const b = await ctxB.newPage();
  watch(b, 'bob');
  await b.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  await b.setViewport({ width: 1280, height: 800 });
  await b.setGeolocation(NEAR);
  await b.goto(URL, { waitUntil: 'networkidle2' });
  await signInAs(b, U('bob'));
  await b.waitForSelector('.pin:not(.draft)', { timeout: 10000 });
  check('other users see the report live', true);
  const warnedOk = await b.waitForFunction(() => !document.querySelector('#nearby').hidden, { timeout: 10000 }).then(() => true, () => false);
  check('nearby warning appears within 150 m', warnedOk, await text(b, '#nearby'));
  await sleep(1500);
  await shot(b, 'dark-5-nearby.png');
  await b.click('#nearby-open');
  await b.waitForFunction(() => !document.querySelector('#detail').hidden, { timeout: 5000 });
  const detail = await text(b, '#detail');
  check('tapping warning opens details (type, note, distance)', /Enforcement here now/.test(detail) && /gate 2/.test(detail) && /from you/.test(detail), detail);
  check('details show time-left bar', await b.$eval('#detail-ttl', (e) => parseFloat(e.style.width) > 90));
  check('non-owner sees Still here + Gone, no Delete', (await visible(b, '#detail-here')) && (await visible(b, '#detail-gone')) && !(await visible(b, '#detail-delete')));
  await b.click('#detail-close');
  await sleep(300);

  // Bob tries to report the same thing 55 m away: offered to confirm instead of a duplicate pin
  const pinsBeforeDup = await pinCount(b);
  await b.click('#report-btn');
  await b.waitForSelector('#report-sheet[open]', { timeout: 15000 });
  await pickTile(b, 'enforcement');
  await b.click('#report-submit');
  const dupAsked = await b.waitForSelector('#decide-sheet[open]', { timeout: 5000 }).then(() => true, () => false);
  check('duplicate: "Already reported" prompt', dupAsked && /Already reported/.test(await text(b, '#decide-title')), await text(b, '#decide-body'));
  await shot(b, 'dark-6b-duplicate.png');
  await clearToast(b);
  await b.click('#decide-primary');
  check('duplicate: confirming counts as "Still here"', await toastHas(b, 'Thanks for confirming'));
  check('duplicate: no second pin', (await pinCount(b)) === pinsBeforeDup);
  await b.waitForFunction(() => !document.querySelector('#detail').hidden, { timeout: 5000 });
  await b.waitForFunction(() => /1 still here/.test(document.querySelector('#detail-meta').textContent), { timeout: 5000 })
    .then(() => check('vote count updates live', true), () => check('vote count updates live', false));
  check('after voting: one vote only', (await b.$eval('#detail-here', (e) => e.disabled)) && !(await visible(b, '#detail-gone')), await text(b, '#detail-here'));
  await shot(b, 'dark-6-detail.png');

  await b.mouse.click(700, 300);
  await sleep(300);
  check('map tap closes details (no accidental report)', (await visible(b, '#status')) && !(await b.$('#report-sheet[open]')));

  await b.click('#alerts-btn');
  await b.waitForSelector('#alerts-sheet[open]');
  await sleep(300);
  check('alerts: default 500 m around campus', await b.$eval('[data-radius="500"]', (e) => e.getAttribute('aria-checked') === 'true'));
  await b.click('#alerts-close');

  // Grab handles actually work
  await b.click('#alerts-btn');
  await b.waitForSelector('#alerts-sheet[open]');
  await sleep(300);
  await dragHandle(b, '#alerts-sheet .grabber', 160);
  check('dragging a dialog handle down closes it', !(await b.$('#alerts-sheet[open]')));
  await dragHandle(b, '#status .grabber', 0); // a tap
  check('tapping the panel handle folds the report cards', await b.$eval('#status', (e) => e.classList.contains('collapsed')));
  await dragHandle(b, '#status .grabber', 0);
  check('tapping again unfolds them', await b.$eval('#status', (e) => !e.classList.contains('collapsed')));

  // ---------- Alice deletes (two taps) ----------
  await a.click('#status-main');
  await a.waitForFunction(() => !document.querySelector('#detail').hidden, { timeout: 5000 });
  check('owner sees "Your report" + Delete only', /Your report/.test(await text(a, '#detail-meta')) && (await visible(a, '#detail-delete')) && !(await visible(a, '#detail-here')));
  await shot(a, 'light-7-own-detail.png');
  await confirmDelete(a);
  check('owner can delete (with confirmation)', await toastHas(a, 'Report deleted'));
  check('deletion syncs to other users', await waitPins(b, before));

  // ---------- "Gone": Dave reports, Carol + Erin say it's gone ----------
  await b.setGeolocation(SPOT);
  await signInAs(b, U('dave'));
  await b.click('#report-btn');
  await b.waitForSelector('#report-sheet[open]', { timeout: 15000 });
  await pickTile(b, 'tickets');
  await b.click('#report-submit');
  check('second report (tickets) posts', await toastHas(b, 'Posted'));
  check('second pin appears', await waitPins(b, before + 1));
  // Carol uses the Gone button…
  await signInAs(b, U('carol'));
  await b.click('#status-main');
  await b.waitForFunction(() => !document.querySelector('#detail').hidden, { timeout: 5000 });
  await sleep(500);
  await clearToast(b);
  await b.click('#detail-gone');
  check('carol votes "Gone"', await toastHas(b, 'marked as gone'));
  // …Erin reports "Looks clear" right there and is offered to mark it gone.
  await signInAs(b, U('erin'));
  await b.click('#report-btn');
  await b.waitForSelector('#report-sheet[open]', { timeout: 15000 });
  await pickTile(b, 'clear');
  await b.click('#report-submit');
  const clearAsked = await b.waitForSelector('#decide-sheet[open]', { timeout: 5000 }).then(() => true, () => false);
  check('"Looks clear" next to tickets: offered "Mark it gone"', clearAsked && /Mark it gone/.test(await text(b, '#decide-primary')), await text(b, '#decide-title'));
  await clearToast(b);
  await b.click('#decide-primary');
  check('erin marks it gone', await toastHas(b, 'arked as gone'));
  check('2 "Gone" votes clear the report', await waitPins(b, before));

  // ---------- No connection: the post waits, then goes through ----------
  await signInAs(b, U('frank'));
  const pinsBeforeOffline = await pinCount(b);
  let blockFirestore = true;
  await b.setRequestInterception(true);
  b.on('request', (req) => (blockFirestore && req.url().includes(':8085/') ? req.abort('internetdisconnected') : req.continue()));
  await sleep(1500);
  await b.click('#report-btn');
  await b.waitForSelector('#report-sheet[open]', { timeout: 15000 });
  await pickTile(b, 'enforcement');
  await clearToast(b);
  await b.click('#report-submit');
  check('offline: app says it will post later (no endless "Posting…")', await toastHas(b, 'will post automatically', 15000));
  check('offline: form closed', !(await b.$('#report-sheet[open]')));
  blockFirestore = false;
  const posted = await toastHas(b, 'Your report is posted', 75000);
  check('back online: report actually posts', posted, posted ? '' : 'last toast: ' + (await text(b, '#toast')) + ' | navigator.onLine=' + (await b.evaluate(() => navigator.onLine)));
  check('back online: pin appears', await waitPins(b, pinsBeforeOffline + 1, 15000));

  // ---------- Dead login: account removed on the server ----------
  await signInAs(b, U('gina'));
  const deleted = await b.evaluate(async () => {
    const idToken = await window.__ctwDevIdToken();
    const r = await fetch('http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:delete?key=demo-api-key', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idToken }),
    });
    return r.ok;
  });
  check('test setup: account deleted on the server', deleted);
  await b.click('#report-btn');
  const backToSignIn = await b.waitForFunction(() => !document.querySelector('#signin').hidden, { timeout: 10000 }).then(() => true, () => false);
  check('dead login: Report signs you out instead of hanging', backToSignIn);
  check('dead login: clear message shown', /session expired/i.test(await text(b, '#signin-error')), await text(b, '#signin-error'));

  // ---------- Location blocked: clear help instead of a bare "denied" ----------
  const ctxC = await browser.createBrowserContext();
  await ctxC.overridePermissions(ORIGIN, []); // location NOT allowed
  const c = await ctxC.newPage();
  watch(c, 'nogps');
  await c.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true });
  await c.goto(URL, { waitUntil: 'networkidle2' });
  await signInAs(c, U('nogps'));
  await c.click('#report-btn');
  const helped = await c.waitForSelector('#decide-sheet[open]', { timeout: 15000 }).then(() => true, () => false);
  check('location blocked: help dialog appears', helped && /Location is turned off/.test(await text(c, '#decide-title')), (await text(c, '#decide-body')).slice(0, 90));
  await shot(c, 'light-9-location-help.png');
  await c.click('#decide-primary');
  await sleep(300);
  check('location blocked: offers tapping the map instead', await visible(c, '#hint'), await text(c, '#hint'));
  await ctxC.close();

  // ---------- Alice deletes a SECOND report in the same session ----------
  await a.bringToFront();
  await a.click('#report-btn');
  await a.waitForSelector('#report-sheet[open]', { timeout: 15000 });
  await pickTile(a, 'tickets');
  await clearToast(a);
  await a.click('#report-submit');
  await toastHas(a, 'Posted', 15000);
  await a.click('#status-main');
  await a.waitForFunction(() => !document.querySelector('#detail').hidden, { timeout: 5000 });
  check('second own report: Delete button usable', await a.$eval('#detail-delete', (e) => !e.disabled && !e.hidden));
  await confirmDelete(a);
  check('second delete in the same session works', await toastHas(a, 'Report deleted'));

  const sw = await a.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.scriptURL || null);
  check('service worker registered', Boolean(sw));
} finally {
  // Leave the local database as we found it: each test student deletes their own reports.
  if (cleanupPage) {
    let removed = 0;
    for (const who of ['alice', 'dave', 'frank']) {
      try {
        await signInAs(cleanupPage, U(who));
        removed += await cleanupPage.evaluate(() => window.__ctwDevDeleteMyReports());
      } catch (err) {
        console.log(`cleanup for ${who} failed: ${err.message}`);
      }
    }
    console.log(`cleanup: removed ${removed} test report(s)`);
  }
  await browser.close();
}

console.log('\n---- Console errors / warnings / failed requests ----');
// Expected noise: the rate-limit bypass test, and the dead-login test (token refresh 400 + "Session expired").
const noise = /channel\?VER=8|createReport failed: FirebaseError: PERMISSION_DENIED|securetoken\.googleapis\.com\/v1\/token|status of 400|Session expired: auth\/invalid-refresh-token/;
const real = logs.filter((l) => !noise.test(l));
console.log(real.length ? real.join('\n') : '(none besides the expected rate-limit denial)');
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed. Screenshots: ${OUT}`);
process.exit(failed ? 1 : 0);

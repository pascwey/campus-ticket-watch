// Smoke test of the deployed site (no sign-in needed): page loads, Firebase is configured,
// map draws, service worker registers, test-only hooks are absent, no console errors.
// Run: npm run test:live [screenshot.png]      (LIVE_URL overrides the address)
import puppeteer from 'puppeteer-core';

const URL = process.env.LIVE_URL || 'https://campus-ticket-watch.web.app';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
const logs = [];
page.on('console', (m) => ['error', 'warn', 'warning'].includes(m.type()) && !/GL Driver Message/.test(m.text()) && logs.push(`${m.type()}: ${m.text().slice(0, 160)}`));
page.on('pageerror', (e) => logs.push('PAGE ERROR: ' + e.message));
page.on('response', (r) => r.status() >= 400 && logs.push(`HTTP ${r.status()} ${r.url().slice(0, 100)}`));

await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true });
await page.goto(URL, { waitUntil: 'networkidle2' });
await page.waitForSelector('.vector-base canvas', { timeout: 30000 }).catch(() => {});
await new Promise((r) => setTimeout(r, 3000));

const r = await page.evaluate(async () => ({
  signinShown: !document.querySelector('#signin').hidden,
  configured: document.querySelector('#setup').hidden,
  map: document.querySelector('.vector-base canvas') ? 'vector' : document.querySelector('.raster-base') ? 'raster' : 'none',
  serviceWorker: (await navigator.serviceWorker.getRegistration())?.active?.scriptURL?.split('?')[0] || null,
  manifest: (await (await fetch('/manifest.webmanifest')).json()).name,
  testHooksAbsent: typeof window.__ctwDevSignIn === 'undefined',
}));
if (process.argv[2]) await page.screenshot({ path: process.argv[2] });
await browser.close();

console.log(`Live check of ${URL}`);
for (const [k, v] of Object.entries(r)) console.log(`  ${k}: ${v}`);
console.log(logs.length ? logs.join('\n') : '  console: no errors');
const ok = r.signinShown && r.configured && r.map !== 'none' && r.serviceWorker && r.testHooksAbsent && logs.length === 0;
console.log(ok ? 'LIVE OK' : 'LIVE CHECK FAILED');
process.exit(ok ? 0 : 1);

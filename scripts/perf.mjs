// Frame-time measurement while panning the map on a simulated slower phone.
// Needs `npm run dev:emulators` running. Run: node scripts/perf.mjs [label]
import puppeteer from 'puppeteer-core';

const URL = process.env.E2E_URL || 'http://localhost:5173/';
const label = process.argv[2] || 'run';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
});
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 3, isMobile: true, hasTouch: false });
await page.goto(URL, { waitUntil: 'networkidle2' });
await page.evaluate((u) => window.__ctwDevSignIn(u), 'perf' + Date.now().toString(36));
await page.waitForFunction(() => document.querySelector('#signin').hidden, { timeout: 10000 });
await page.waitForSelector('.vector-base canvas', { timeout: 30000 });
await new Promise((r) => setTimeout(r, 4000)); // tiles + fonts settle

const cdp = await page.createCDPSession();
await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });

// Record frame-to-frame times while dragging the map back and forth.
await page.evaluate(() => {
  window.__frames = [];
  let last = performance.now();
  const tick = (t) => { window.__frames.push(t - last); last = t; if (window.__recording) requestAnimationFrame(tick); };
  window.__recording = true;
  requestAnimationFrame(tick);
});
const cx = 195, cy = 420;
for (let round = 0; round < 4; round++) {
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let i = 1; i <= 30; i++) await page.mouse.move(cx + (round % 2 ? -1 : 1) * i * 5, cy + i * 3);
  await page.mouse.up();
}
const frames = await page.evaluate(() => { window.__recording = false; return window.__frames.slice(2); });
await browser.close();

frames.sort((a, b) => a - b);
const avg = frames.reduce((s, f) => s + f, 0) / frames.length;
const p95 = frames[Math.floor(frames.length * 0.95)];
const janky = frames.filter((f) => f > 33).length;
console.log(`[${label}] frames=${frames.length} avg=${avg.toFixed(1)}ms (~${(1000 / avg).toFixed(0)} fps) p95=${p95.toFixed(1)}ms janky(>33ms)=${janky} (${((janky / frames.length) * 100).toFixed(0)}%)`);

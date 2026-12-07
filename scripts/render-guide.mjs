// Exports docs/student-guide.html to a one-page A4 PDF: docs/Ticket-Watch-Student-Guide.pdf
// Run: npm run guide           (optional: a path for a PNG preview as the first argument)
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const html = fileURLToPath(new URL('../docs/student-guide.html', import.meta.url));
const pdf = fileURLToPath(new URL('../docs/Ticket-Watch-Student-Guide.pdf', import.meta.url));

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || 'C:/Program Files/Google/Chrome/Application/chrome.exe',
  headless: true,
});
const page = await browser.newPage();
await page.goto(pathToFileURL(html).href, { waitUntil: 'networkidle0' });
const fit = await page.evaluate(async () => {
  await document.fonts.ready;
  const strip = document.querySelector('.data').getBoundingClientRect().top;
  const pg = document.querySelector('.page');
  return {
    spaceAboveStripPx: [...document.querySelectorAll('.col')].map((c) => Math.round(strip - c.lastElementChild.getBoundingClientRect().bottom)),
    pageOverflowPx: pg.scrollHeight - pg.clientHeight,
    fontLoaded: document.fonts.check('900 9pt Nunito'),
  };
});
await page.pdf({ path: pdf, format: 'A4', printBackground: true, preferCSSPageSize: true });
if (process.argv[2]) {
  await page.setViewport({ width: 794, height: 1123, deviceScaleFactor: 1.5 });
  await page.screenshot({ path: process.argv[2] });
}
await browser.close();

const pages = (readFileSync(pdf, 'latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
console.log({ ...fit, pdfPages: pages });
const ok = pages === 1 && fit.pageOverflowPx === 0 && fit.spaceAboveStripPx.every((g) => g >= 8) && fit.fontLoaded;
console.log(ok ? 'GUIDE OK: one page, nothing overlapping' : 'GUIDE CHECK FAILED');
process.exit(ok ? 0 : 1);

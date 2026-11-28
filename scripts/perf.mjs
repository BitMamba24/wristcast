// Frame-time measurement in a visible (headed) Chromium window: idle, and the heaviest case
// (freeze a house, then a fireball into it). Optional: no stored quality, to see what the
// first-run auto pick settles on.
//
// Usage: node scripts/perf.mjs <url> [--quality high|medium|low|auto] [--dpr 2] [--runs 3]

import { chromium } from 'playwright-core';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/wristcast/';
const quality = opt('--quality', 'high');
const dpr = Number(opt('--dpr', '2'));
const runs = Number(opt('--runs', '1'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (ft) => {
  const s = [...ft].sort((a, b) => a - b);
  const q = (x) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * x))] * 10) / 10;
  return { p50: q(0.5), p95: q(0.95), max: q(1), fps: Math.round(1000 / q(0.5)) };
};

for (let run = 1; run <= runs; run++) {
  const browser = await chromium.launch({ headless: false, args: ['--ignore-gpu-blocklist', '--use-angle=metal', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
  if (quality !== 'auto') await page.addInitScript((q) => localStorage.setItem('wristcast.quality', q), quality);
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => window.__wristcast.ready());
  await page.click('#btn-mouse');
  const frames = (n) =>
    page.evaluate((n) => new Promise((res) => {
      const ft = [];
      let last = performance.now();
      const tick = (t) => {
        ft.push(t - last);
        last = t;
        if (ft.length < n) requestAnimationFrame(tick);
        else res(ft.slice(3));
      };
      requestAnimationFrame(tick);
    }), n);
  if (quality === 'auto') {
    await sleep(9000);
    const s = await page.evaluate(() => window.__wristcast.state());
    console.log(JSON.stringify({ run, mode: 'auto', dpr, picked: s.quality, stillMeasuring: s.autoQuality }));
    await browser.close();
    continue;
  }
  await sleep(3000);
  const idle = stats(await frames(300));
  // Heaviest case: freeze the long house, then throw a fireball into it.
  await page.keyboard.press('3');
  let b = await page.evaluate(() => window.__wristcast.building('Long house'));
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await sleep(900);
  await page.mouse.up();
  await sleep(1500);
  await page.keyboard.press('2');
  b = await page.evaluate(() => window.__wristcast.building('Long house'));
  const heavyP = frames(360);
  await page.mouse.click(b.x, b.y);
  const heavy = stats(await heavyP);
  const s = await page.evaluate(() => window.__wristcast.state());
  console.log(JSON.stringify({ run, quality: s.quality, dpr, idleMs: idle, explosionMs: heavy, shatters: s.shatters, pieces: s.pieces }));
  await browser.close();
}

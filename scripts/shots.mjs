// Screenshot + fps tool: the fixed meadow view, spell effects and the hand in a few
// poses (driven by synthetic landmarks through the test hook).
//
// Usage: node scripts/shots.mjs <url> --out <dir> [--prefix name] [--headed]
//          [--only meadow,hand,vfx,fps] [--quality high|medium|low]

import { chromium } from 'playwright-core';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/wristcast/';
const outDir = opt('--out', 'e2e-out/shots');
const prefix = opt('--prefix', '');
const only = (opt('--only', 'meadow,hand,vfx') ?? '').split(',');
const quality = opt('--quality', '');
const headed = args.includes('--headed');
const dpr = Number(opt('--dpr', '1'));
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await chromium.launch({
  headless: !headed,
  args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
if (quality) await page.addInitScript((q) => localStorage.setItem('wristcast.quality', q), quality);
await page.goto(url, { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await page.click('#btn-mouse');
await sleep(2500);
const shot = (name) => page.screenshot({ path: join(outDir, `${prefix}${name}.jpg`), type: 'jpeg', quality: 88, scale: 'css' });
const inject = (pose, cx = 0.5, cy = 0.55, size = 0.18, seed = 1, left = false) =>
  page.evaluate(([p, x, y, sz, sd, l]) => window.__wristcast.inject(p, x, y, sz, sd, l), [pose, cx, cy, size, seed, left]);
const hold = async (pose, ms, cx, cy, size, left = false) => {
  const t0 = Date.now();
  let seed = 1;
  while (Date.now() - t0 < ms) {
    await inject(pose, cx, cy, size, seed++, left);
    await sleep(33);
  }
};

if (only.includes('meadow')) {
  await sleep(1500);
  await shot('meadow');
}

if (only.includes('hand')) {
  for (const [pose, x, y] of [['open', 0.62, 0.62], ['point', 0.6, 0.6], ['fist', 0.62, 0.62], ['pinch', 0.6, 0.6]]) {
    await hold(pose, 900, x, y, 0.2);
    await shot(`hand-${pose}`);
  }
  // Left hand: mirrored landmarks, label still 'Right'; geometry must pick the left model.
  await hold('open', 1200, 0.4, 0.62, 0.2, true);
  await shot('hand-left-open');
  await page.evaluate(() => window.__wristcast.clearHand());
  await sleep(600);
}

if (only.includes('fracture')) {
  const drag = async (x0, y0, x1, y1, steps = 14) => {
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
      await sleep(16);
    }
    await page.mouse.up();
  };
  for (const name of ['Cottage', 'Tower']) {
    const b = await page.evaluate((n) => window.__wristcast.building(n), name);
    await drag(b.x - 170, b.top + (b.bottom - b.top) * 0.25, b.x + 170, b.top + (b.bottom - b.top) * 0.65);
    await sleep(300);
    await shot(`fracture-${name.toLowerCase()}-0.3s`);
    await sleep(1200);
    await shot(`fracture-${name.toLowerCase()}-1.5s`);
  }
}

if (only.includes('vfx')) {
  const drag = async (x0, y0, x1, y1, steps = 14, release = true) => {
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
      await sleep(16);
    }
    if (release) await page.mouse.up();
  };
  let b = await page.evaluate(() => window.__wristcast.building('Tower'));
  const ty = b.top + (b.bottom - b.top) * 0.45;
  await drag(b.x - 160, ty - 90, b.x + 160, ty + 90, 14, false);
  await shot('vfx-cleave-draw');
  await page.mouse.up();
  await sleep(120);
  await shot('vfx-cleave-hit');
  await sleep(1200);
  await page.keyboard.press('3');
  b = await page.evaluate(() => window.__wristcast.building('Long house'));
  await page.mouse.move(b.x, b.y);
  await page.mouse.down();
  await sleep(900);
  await page.mouse.up();
  await sleep(500);
  await shot('vfx-frost-wave');
  await sleep(1200);
  await shot('vfx-frozen');
  await page.keyboard.press('2');
  b = await page.evaluate(() => window.__wristcast.building('Long house'));
  await page.mouse.click(b.x, b.y);
  await sleep(900);
  for (let i = 0; i < 12; i++) {
    const s = await page.evaluate(() => window.__wristcast.state());
    if (s.explosions > 0) break;
    await sleep(50);
  }
  await sleep(60);
  await shot('vfx-fireball');
  await sleep(1500);
  b = await page.evaluate(() => window.__wristcast.building('Cottage'));
  await page.mouse.click(b.x, b.y);
  await sleep(1100);
  await shot('vfx-fireball-2');
}

if (only.includes('fps')) {
  await page.keyboard.press('r');
  await sleep(4000);
  const samples = [];
  for (let i = 0; i < 10; i++) {
    await sleep(500);
    samples.push((await page.evaluate(() => window.__wristcast.state())).fps);
  }
  // Frame times through a fireball explosion (the heaviest moment).
  await page.keyboard.press('2');
  const bb = await page.evaluate(() => window.__wristcast.building('Cottage'));
  await page.evaluate(() => {
    window.__ft = [];
    let last = performance.now();
    const tick = (t) => { window.__ft.push(t - last); last = t; if (window.__ft.length < 400) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  });
  await page.mouse.click(bb.x, bb.y);
  await sleep(2500);
  const ft = await page.evaluate(() => window.__ft.slice(5));
  const sorted = [...ft].sort((a, b) => a - b);
  const p = (q) => Math.round(sorted[Math.floor(sorted.length * q)] * 10) / 10;
  const s = await page.evaluate(() => window.__wristcast.state());
  console.log(JSON.stringify({ quality: s.quality ?? 'n/a', dpr, explosionFrameMs: { p50: p(0.5), p95: p(0.95), max: Math.round(sorted[sorted.length - 1] * 10) / 10 }, fpsAvg: Math.round(samples.reduce((a, b) => a + b) / samples.length), fpsMin: Math.min(...samples), samples, renderer: s.renderer, cpuMs: s.cpuMs }));
}

console.log(errors.length ? `console errors:\n  ${errors.join('\n  ')}` : 'no console errors');
await browser.close();

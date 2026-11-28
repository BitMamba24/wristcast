// End-to-end smoke run in Chromium: mouse fallback (cleave, freeze, fireball, reset),
// the gesture pipeline driven by synthetic landmarks, and the webcam pipeline with
// Chrome's fake camera. Fails (exit 1) on console errors or missing effects.
//
// Usage: node scripts/e2e.mjs [url] [--out dir] [--headed]
//   url defaults to a local `vite preview` it starts itself.

import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const outIdx = args.indexOf('--out');
const outDir = outIdx >= 0 ? args[outIdx + 1] : 'e2e-out';
const headed = args.includes('--headed');
let url = args.find((a) => a.startsWith('http'));
mkdirSync(outDir, { recursive: true });

let server;
if (!url) {
  server = spawn('npx', ['vite', 'preview', '--port', '4317', '--strictPort'], { stdio: 'pipe' });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('preview did not start')), 20000);
    server.stdout.on('data', (d) => {
      if (String(d).includes('4317')) {
        clearTimeout(t);
        res();
      }
    });
  });
  url = 'http://localhost:4317/wristcast/';
}

const failures = [];
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures.push(msg);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const gpuArgs = ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--enable-unsafe-swiftshader'];
const browser = await chromium.launch({ headless: !headed, args: gpuArgs });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
const warnings = [];
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
  if (m.type() === 'warning') warnings.push(m.text());
});
page.on('pageerror', (e) => errors.push(String(e)));
page.on('response', (r) => {
  if (r.status() >= 400) errors.push(`HTTP ${r.status()} ${r.url()}`);
});

const state = () => page.evaluate(() => window.__wristcast.state());
const shot = (name) => page.screenshot({ path: join(outDir, name), type: 'jpeg', quality: 82 });

await page.goto(url, { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await sleep(1200);
await shot('01-start.jpg');

await page.click('#btn-mouse');
await sleep(1500);
let s = await state();
const initialPieces = s.pieces;
console.log('renderer:', s.renderer);
check(initialPieces > 100, `village built (${initialPieces} pieces)`);
await shot('02-meadow.jpg');

// Idle fps over 3 s
const fpsSamples = [];
for (let i = 0; i < 6; i++) {
  await sleep(500);
  fpsSamples.push((await state()).fps);
}
const idleFps = Math.round(fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length);
console.log('idle fps samples:', fpsSamples.join(', '), 'cpu ms/frame:', (await state()).cpuMs);

// --- Cleave the tower with a mouse drag
const drag = async (x0, y0, x1, y1, steps = 14) => {
  await page.mouse.move(x0, y0);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps);
    await sleep(16);
  }
  await page.mouse.up();
};
let b = await page.evaluate(() => window.__wristcast.building('Tower'));
const ty = b.top + (b.bottom - b.top) * 0.45;
await drag(b.x - 140, ty - 90, b.x + 140, ty + 90);
await sleep(700);
await shot('03-cleave.jpg');
s = await state();
check(s.slices > 0, `cleave sliced the tower (${s.slices} pieces cut)`);
const cf = await page.evaluate(() => window.__wristcast.cutFaces());
check(cf.cut > 0 && cf.bad === 0, `cut pieces get the broken-stone face and keep their texture (${cf.cut} cut, ${cf.bad} wrong)`);
await sleep(1500);
s = await state();
check(s.destruction > 0, `destruction rises after the cut (${s.destruction}%)`);

// Cleave a cottage diagonally
b = await page.evaluate(() => window.__wristcast.building('Cottage'));
await drag(b.x - 120, b.top - 20, b.x + 100, b.bottom + 10);
await sleep(800);
const slicesAfter = (await state()).slices;
check(slicesAfter > s.slices, `second cleave cut the cottage (${slicesAfter} total)`);

// --- Freeze the long house (key 3, hold and release)
await page.keyboard.press('3');
b = await page.evaluate(() => window.__wristcast.building('Long house'));
await page.mouse.move(b.x, b.y);
await page.mouse.down();
await sleep(900);
await page.mouse.up();
await sleep(1500);
s = await state();
check(s.spell === 'freeze', 'key 3 selects Frost');
check(s.frozen > 0, `frost wave froze pieces (${s.frozen} frozen)`);
await shot('04-frozen.jpg');

// --- Fireball into the frozen house (key 2, click)
await page.keyboard.press('2');
b = await page.evaluate(() => window.__wristcast.building('Long house'));
await page.mouse.click(b.x, b.y);
await sleep(1150);
await shot('05-fireball.jpg');
await sleep(800);
s = await state();
check(s.spell === 'fireball', 'key 2 selects Fireball');
check(s.explosions > 0, `fireball exploded (${s.explosions})`);
check(s.shatters > 0, `explosion shattered frozen pieces (${s.shatters})`);

// --- Gesture pipeline with synthetic landmarks
const inject = (pose, cx = 0.5, cy = 0.55, size = 0.18, seed = 1) =>
  page.evaluate(([p, x, y, sz, sd]) => window.__wristcast.inject(p, x, y, sz, sd), [pose, cx, cy, size, seed]);
const hold = async (pose, ms, cx, cy, size) => {
  const t0 = Date.now();
  let seed = 1;
  while (Date.now() - t0 < ms) {
    await inject(pose, cx, cy, size, seed++);
    await sleep(33);
  }
};
await hold('open', 500);
s = await state();
check(s.gesture === 'open', `injected open palm is recognized (${s.gesture})`);
await hold('three', 800);
s = await state();
check(s.spell === 'freeze', `holding three fingers selects Frost (${s.spell})`);
const freezesBefore = s.freezes;
await hold('fist', 1200, 0.45, 0.6);
await hold('open', 700, 0.45, 0.6);
s = await state();
check(s.freezes > freezesBefore, `fist then open releases a frost wave (${s.freezes})`);
await hold('two', 800);
s = await state();
check(s.spell === 'fireball', `holding two fingers selects Fireball (${s.spell})`);
const explBefore = s.explosions;
await hold('open', 400, 0.5, 0.55, 0.13);
for (let i = 0; i < 8; i++) {
  await inject('open', 0.5, 0.55, 0.13 + i * 0.016, 50 + i);
  await sleep(30);
}
await hold('open', 1600, 0.5, 0.55, 0.25);
s = await state();
check(s.explosions > explBefore, `palm push launches a fireball that explodes (${s.explosions})`);
await hold('point', 800);
s = await state();
check(s.spell === 'cleave', `pointing selects Cleave (${s.spell})`);
await hold('point', 300, 0.25, 0.6);
await shot('06-hand-blade.jpg');
const cutsBefore = s.cuts;
await hold('pinch', 200, 0.25, 0.6);
for (let i = 0; i <= 12; i++) {
  await inject('pinch', 0.25 + i * 0.04, 0.6 - i * 0.012, 0.18, 70 + i);
  await sleep(33);
}
await hold('point', 400, 0.75, 0.45);
s = await state();
check(s.cuts > cutsBefore, `pinch, drag and release performs a cut (${s.cuts} cuts)`);
await page.evaluate(() => window.__wristcast.clearHand());
await sleep(500);
s = await state();
check(s.gesture === 'none', `hand lost is reported after the grace period (${s.gesture})`);

// --- Reset
await page.keyboard.press('r');
await sleep(800);
s = await state();
check(s.pieces === initialPieces, `R rebuilds the village (${s.pieces} pieces)`);
// A woken building that nobody hit must stay standing: overlapping parts (windows, beams)
// would be pushed out by the physics and fly off.
for (const name of ['Cottage', 'Tower', 'Blue cottage']) {
  const st = await page.evaluate((n) => window.__wristcast.settle(n), name);
  // Windows hang on walls and must stay put; tall stacks may settle a little (the tower's
  // battlements wobble, as they did before this check existed: 5.3 m then, under 2 m now).
  check(st && st.glass < 0.3 && st.max < 2, `${name} stands when woken: windows stay on (${st?.glass} m), max drift ${st?.max} m`);
}
await page.keyboard.press('r');
await sleep(600);
check(s.destruction === 0, `destruction resets (${s.destruction}%)`);
check(s.errors.length === 0, `no errors inside the game loop (${s.errors.length})`);

// --- Assets and quality levels
for (let i = 0; i < 20 && !(s.handRigged && s.textures); i++) {
  await sleep(250);
  s = await state();
}
check(s.handRigged, `rigged hand model loaded (${s.handLoadError ?? 'ok'})`);
check(s.textures, 'building textures loaded');
await page.evaluate(() => window.__wristcast.setQuality('high'));
await sleep(400);
const hi = await state();
check(hi.quality === 'high' && hi.ao && hi.shadowMap === 4096, `High: AO on, 4096 shadow map (ao ${hi.ao}, shadow ${hi.shadowMap}, grass ${hi.grass})`);
await page.click('#quality');
await sleep(400);
const med = await state();
check(med.quality === 'medium' && !med.ao && med.shadowMap === 2048 && med.grass < hi.grass, `quality button switches to Medium (grass ${med.grass}, shadow ${med.shadowMap})`);
await page.click('#quality');
await sleep(400);
const lo = await state();
check(lo.quality === 'low' && !lo.ao && lo.shadowMap === 1024 && lo.grass < med.grass, `Low: no AO, 1024 shadow map, fewer blades (grass ${lo.grass})`);
check((await page.textContent('#quality')).includes('Low'), 'quality button label shows Low');
// Spells still work after the switch.
const explLow = lo.explosions;
await page.keyboard.press('2');
b = await page.evaluate(() => window.__wristcast.building('Tower'));
await page.mouse.click(b.x, b.y);
await sleep(1500);
s = await state();
check(s.explosions > explLow, `fireball explodes on Low quality (${s.explosions})`);
check(s.fps > 0 && s.errors.length === 0, `game loop healthy on Low (${s.fps} fps)`);
await page.reload({ waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
s = await state();
check(s.quality === 'low' && !s.autoQuality, `quality choice persists across reloads (${s.quality})`);
await page.evaluate(() => window.__wristcast.setQuality('high'));

// --- Phone width look
await page.setViewportSize({ width: 375, height: 812 });
await page.reload({ waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await sleep(800);
await page.screenshot({ path: join(outDir, '07-phone-start.jpg'), type: 'jpeg', quality: 80 });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
check(!overflow, 'no horizontal scroll at 375 px');

check(errors.length === 0, `console errors: ${errors.length}${errors.length ? '\n  ' + errors.join('\n  ') : ''}`);
const glWarnings = warnings.filter((w) => /GL_INVALID|WebGL: INVALID|CONTEXT_LOST/i.test(w));
check(glWarnings.length === 0, `WebGL warnings: ${glWarnings.length}${glWarnings.length ? '\n  ' + glWarnings.slice(0, 5).join('\n  ') : ''}`);
console.log(`idle fps (headless): ${idleFps}`);
if (warnings.length) console.log(`console warnings (${warnings.length}):\n  ` + [...new Set(warnings)].slice(0, 8).join('\n  '));
await browser.close();

// --- Fake webcam: proves camera + MediaPipe pipeline start (no real hand in the picture)
const cam = await chromium.launch({
  headless: !headed,
  args: [...gpuArgs, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
});
const ctx = await cam.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['camera'] });
const p2 = await ctx.newPage();
const camErrors = [];
p2.on('console', (m) => m.type() === 'error' && camErrors.push(m.text()));
p2.on('pageerror', (e) => camErrors.push(String(e)));
const assets = {};
p2.on('response', (r) => {
  const u = r.url();
  if (u.endsWith('.wasm') || u.endsWith('.task') || u.includes('vision_wasm')) assets[u.split('/').pop()] = r.status();
  if (r.status() >= 400) camErrors.push(`HTTP ${r.status()} ${u}`);
});
await p2.goto(url, { waitUntil: 'load' });
await p2.evaluate(() => window.__wristcast.ready());
await p2.click('#btn-camera');
let cs = null;
for (let i = 0; i < 60; i++) {
  await sleep(500);
  cs = await p2.evaluate(() => window.__wristcast.state());
  if (cs.tracker && cs.tracker.frames > 20) break;
}
const startStatus = await p2.textContent('#start-status');
check(!!cs?.tracker && cs.tracker.frames > 20, `fake webcam: tracker ran ${cs?.tracker?.frames ?? 0} detections (delegate ${cs?.tracker?.delegate}, ${cs?.tracker?.detectMs?.toFixed(1)} ms) ${startStatus ? 'status: ' + startStatus : ''}`);
await p2.screenshot({ path: join(outDir, '08-fake-webcam.jpg'), type: 'jpeg', quality: 80 });
console.log('tracker assets:', JSON.stringify(assets));
check(assets['hand_landmarker.task'] === 200 && Object.entries(assets).some(([k, v]) => k.endsWith('.wasm') && v === 200), 'MediaPipe wasm and hand model load with HTTP 200');
const realCamErrors = camErrors.filter((e) => !/INFO:|Created TensorFlow Lite/.test(e));
check(realCamErrors.length === 0, `fake webcam console errors: ${realCamErrors.length}${realCamErrors.length ? '\n  ' + realCamErrors.join('\n  ') : ''}`);
await cam.close();

server?.kill();
console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);

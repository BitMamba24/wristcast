// Frame-time measurement in a visible (headed) Chromium window: standing in the meadow, then
// a heavy fight (12 monsters hunting the player while frost, a fire tornado, a meteor, a
// singularity and fireballs go off next to the village). Optional: no stored quality, to see
// what the first-run auto pick settles on.
//
// With --camera the webcam path runs too (Chrome's fake camera feeds MediaPipe every frame;
// casts are then triggered through the game object, since there is no hand in that picture).
//
// Usage: node scripts/perf.mjs <url> [--quality high|medium|low|auto] [--dpr 2] [--runs 1] [--camera] [--fake-video hands.y4m] [--uncapped] [--new]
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
const camera = args.includes('--camera');
// --uncapped: no vsync, so a frame costs what it costs (the display rate hides small changes).
const uncapped = args.includes('--uncapped');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stats = (ft) => {
  const s = [...ft].sort((a, b) => a - b);
  const q = (x) => Math.round(s[Math.min(s.length - 1, Math.floor(s.length * x))] * 10) / 10;
  const mean = ft.reduce((a, b) => a + b, 0) / ft.length;
  return { p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), fps: Math.round(1000 / q(0.5)), meanFps: Math.round(1000 / mean), over16ms: `${Math.round((ft.filter((x) => x > 17.5).length / ft.length) * 1000) / 10}%` };
};

for (let run = 1; run <= runs; run++) {
  const browser = await chromium.launch({ headless: false, args: ['--ignore-gpu-blocklist', '--use-angle=metal', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--autoplay-policy=no-user-gesture-required', ...(uncapped ? ['--disable-frame-rate-limit', '--disable-gpu-vsync'] : []), ...(camera ? ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', ...(opt('--fake-video', '') ? [`--use-file-for-fake-video-capture=${opt('--fake-video', '')}`] : [])] : [])] });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr, permissions: camera ? ['camera'] : [] });
  const page = await context.newPage();
  if (quality !== 'auto') await page.addInitScript((q) => localStorage.setItem('wristcast.quality', q), quality);
  await page.goto(url, { waitUntil: 'load' });
  await page.evaluate(() => window.__wristcast.ready());
  await page.click(camera ? '#btn-camera' : '#btn-mouse');
  if (camera) await page.waitForFunction(() => window.__wristcast.state().tracker?.frames > 20, null, { timeout: 60000 });
  const press = () => (camera ? page.evaluate(() => window.__wristcast.game.pointerDown()) : page.mouse.down());
  const release = () => (camera ? page.evaluate(() => window.__wristcast.game.pointerUp()) : page.mouse.up());
  const w = (fn, ...a) => page.evaluate(([f, a]) => window.__wristcast[f](...a), [fn, a]);
  /** Records every frame time until stopped. */
  const record = () => page.evaluate(() => {
    window.__ft = [];
    window.__rec = true;
    let last = performance.now();
    const tick = (t) => {
      window.__ft.push(t - last);
      last = t;
      if (window.__rec) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const stop = () => page.evaluate(() => {
    window.__rec = false;
    return window.__ft.slice(3);
  });
  if (quality === 'auto') {
    await sleep(9000);
    const s = await page.evaluate(() => window.__wristcast.state());
    console.log(JSON.stringify({ run, mode: 'auto', dpr, picked: s.quality, stillMeasuring: s.autoQuality }));
    await browser.close();
    continue;
  }
  if (!camera) await page.mouse.click(720, 450);
  // For experiments: run some script in the page before measuring (--eval "...").
  if (opt('--eval', '')) await page.evaluate(opt('--eval', ''));
  await sleep(3000);
  await record();
  await sleep(3000);
  const idle = stats(await stop());

  // The heavy fight.
  await w('clearMonsters');
  await w('god', true);
  await w('teleport', 0, 24, 0);
  for (const [k, d, s] of [['golem', 16, -5], ['golem', 20, 6], ['shaman', 24, 0], ['shaman', 22, -10], ['wisp', 10, 3], ['wisp', 11, -2], ['wisp', 13, 6], ['wisp', 9, -6], ['wisp', 14, 0], ['wisp', 12, 9], ['wisp', 15, -9], ['wisp', 16, 3]]) await w('spawn', k, d, s, true);
  await sleep(500);
  await record();
  const cast = async (key, building, holdMs) => {
    await page.keyboard.press(key);
    await w('lookAtBuilding', building, 0.4);
    await press();
    if (holdMs) await sleep(holdMs);
    await release();
  };
  await cast('Digit3', 'Cottage', 900);
  await sleep(500);
  await cast('Digit6', 'Cottage');
  await sleep(400);
  await cast('Digit4', 'Tower', 1100);
  await sleep(300);
  await cast('Digit5', 'Blue cottage', 900);
  await page.keyboard.press('Digit2');
  for (const b of ['Cottage', 'Green cottage', 'Tower', 'Long house', 'Cottage', 'Blue cottage']) {
    await w('lookAtBuilding', b, 0.4);
    await press();
    await release();
    await sleep(420);
  }
  await cast('Digit1', 'Tower');
  // --new: the four bare-hand spells on top (Vortex Orb, Storm Edge, Sunlance, Gathering Star).
  if (args.includes('--new')) {
    await cast('Minus', 'Tower', 2600);
    await cast('Digit8', 'Cottage', 900);
    await cast('Digit0', 'Green cottage', 1500);
    await sleep(900);
    await cast('Digit9', 'Cottage');
    await cast('Digit8', 'Long house', 700);
  }
  await sleep(3500);
  const fight = stats(await stop());
  const s = await page.evaluate(() => window.__wristcast.state());
  console.log(JSON.stringify({ run, mode: s.mode, trackMs: s.tracker ? Math.round(s.tracker.detectMs * 10) / 10 : null, handsSeen: s.tracker ? s.tracker.hands ?? (s.tracker.hand ? 1 : 0) : null, quality: s.quality, dpr, renderer: s.renderer, idleMs: idle, fightMs: fight, pieces: s.pieces, monstersLeft: s.monsters.total, kills: s.kills, explosions: s.explosions, debris: s.debris, cpuMs: s.cpuMs }));
  await browser.close();
}

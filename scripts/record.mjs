// Short screen recordings for review: each bare-hand spell and one staff spell with the
// mouse, and the live-hand path with a synthetic hand fed through the real tracking
// pipeline (moving across the screen, nearer and further, rolling, then casting).
//
// Usage: node scripts/record.mjs <url> --out <dir> [--only a,b] [--quality high]
import { chromium } from 'playwright-core';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/';
const outDir = opt('--out', 'e2e-out/rec');
const only = opt('--only', '').split(',').filter(Boolean);
const quality = opt('--quality', 'medium');
const prefix = opt('--prefix', '');
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const W = 1280, H = 720;
const browser = await chromium.launch({ headless: !args.includes('--headed'), args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });

async function clip(name, mode, play) {
  if (only.length && !only.includes(name)) return;
  const dir = mkdtempSync(join(tmpdir(), 'wristcast-rec-'));
  const context = await browser.newContext({ viewport: { width: W, height: H }, recordVideo: { dir, size: { width: W, height: H } } });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.addInitScript((q) => { localStorage.setItem('wristcast.quality', q); localStorage.setItem('wristcast.help', '1'); }, quality);
  await page.goto(url + (url.includes('?') ? '&' : '?') + 'nolock', { waitUntil: 'load' });
  await page.evaluate(() => window.__wristcast.ready());
  const w = (fn, ...a) => page.evaluate(([f, a]) => window.__wristcast[f](...a), [fn, a]);
  if (mode === 'mouse') {
    await page.click('#btn-mouse');
    await sleep(500);
    await page.mouse.click(W / 2, H / 2);
  } else await w('enter', 'camera');
  await page.addStyleTag({ content: '#center-hint, #look-hint { display: none !important; }' });
  await w('clearMonsters');
  await w('god', true);
  await w('teleport', 0, 24, 0);
  await sleep(300);
  await w('lookAt', 0, 4, -11);
  const t0 = Date.now();
  await sleep(600);
  await play(page, w);
  const seconds = (Date.now() - t0) / 1000;
  const video = page.video();
  await context.close();
  const src = await video.path();
  const out = join(outDir, `${prefix}${name}.mp4`);
  // Drop the loading second, keep the play; small enough to send (well under 10 MB).
  const total = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', src]).toString().trim() || '0');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-ss', String(Math.max(0, total - seconds)), '-i', src, '-c:v', 'libx264', '-preset', 'medium', '-crf', '25', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an', out]);
  rmSync(dir, { recursive: true, force: true });
  console.log(out, `${(statSync(out).size / 1e6).toFixed(1)} MB`, `${seconds.toFixed(1)} s`, errors.length ? `ERRORS ${[...new Set(errors)].slice(0, 3).join(' | ')}` : '');
}

/** Hold the button for `ms`, let go, watch for `after`. */
const charge = async (page, key, ms, after) => {
  await page.keyboard.press(key);
  await sleep(1100);
  await page.mouse.down();
  await sleep(ms);
  await page.mouse.up();
  await sleep(after);
};

await clip('mouse-vortex-orb', 'mouse', async (page) => {
  await charge(page, 'Digit5', 1400, 2600);
  await page.mouse.down(); await sleep(900); await page.mouse.up(); await sleep(2200);
});
await clip('mouse-storm-edge', 'mouse', async (page, w) => {
  await page.keyboard.press('Digit6'); await sleep(1400);
  await w('spawn', 'golem', 26, 0); await sleep(600);
  await page.mouse.down(); await page.mouse.up(); await sleep(2600);
  await w('clearMonsters'); await w('teleport', 0, 24, 0); await w('lookAt', 0, 4, -11); await sleep(400);
  await page.mouse.down(); await page.mouse.up(); await sleep(2000);
});
await clip('mouse-sunlance', 'mouse', async (page) => {
  await charge(page, 'Digit7', 1700, 600);
  await page.mouse.move(W / 2 + 160, H / 2, { steps: 30 }); await sleep(2600);
});
await clip('mouse-gathering-star', 'mouse', async (page) => { await charge(page, 'Digit8', 4300, 5200); });
await clip('mouse-staff-meteor', 'mouse', async (page) => {
  // Walk first: the staff sways and the view bobs with each step; then charge and cast.
  await page.keyboard.down('KeyW'); await sleep(1500); await page.keyboard.up('KeyW');
  await page.keyboard.down('KeyS'); await sleep(1500); await page.keyboard.up('KeyS');
  await charge(page, 'Digit2', 1300, 4200);
  await page.keyboard.press('Digit1'); await sleep(700);
  for (let i = 0; i < 3; i++) { await page.mouse.down(); await page.mouse.up(); await sleep(650); }
  await sleep(1200);
});

/** Feeds a moving synthetic hand at about 30 Hz: `path(t)` gives the pose for second t. */
const drive = async (page, seconds, pathSrc) => {
  await page.evaluate(([seconds, src]) => new Promise((done) => {
    const path = new Function('t', src);
    const t0 = performance.now();
    const id = setInterval(() => {
      const t = (performance.now() - t0) / 1000;
      if (t >= seconds) { clearInterval(id); done(); return; }
      const p = path(t);
      window.__wristcast.injectSpec(p.spec, p.cx, p.cy, p.size, p.second ?? null);
    }, 33);
  }), [seconds, pathSrc]);
};
const OPEN = `{ thumb: 'out', fingers: ['ext', 'ext', 'ext', 'ext'] }`;
await clip('live-hand-vortex-orb', 'camera', async (page, w) => {
  await page.keyboard.press('Digit5');
  // Across the whole screen, nearer and further, rolling the palm, pointing, pinching...
  await drive(page, 9, `
    const s = Math.sin, c = Math.cos;
    const cx = 0.5 - 0.2 * s(t * 1.5), cy = 0.5 - 0.1 * c(t * 1.1);
    const size = 0.17 + 0.07 * s(t * 0.9);
    const k = Math.floor(t / 1.5) % 6;
    // A quick roll of the wrist, there and back (held sideways it would pick another spell).
    const roll = t > 4.5 && t < 6 ? Math.sin((t - 4.5) / 1.5 * Math.PI * 2) * 0.8 : 0;
    const spec = k === 1 ? { thumb: 'in', fingers: ['ext', 'curl', 'curl', 'curl'] } : k === 5 ? { thumb: 'pinch', fingers: ['half', 'ext', 'ext', 'ext'] } : { thumb: 'out', fingers: ['ext', 'ext', 'ext', 'ext'], roll };
    return { spec, cx, cy, size };`);
  // ...then a fist winds the orb up over the palm, and opening the hand throws it.
  await drive(page, 1.6, `return { spec: { thumb: 'in', fingers: ['curl', 'curl', 'curl', 'curl'] }, cx: 0.42 + 0.02 * Math.sin(t * 3), cy: 0.5, size: 0.2 };`);
  await drive(page, 2.6, `return { spec: ${OPEN}, cx: 0.42 - 0.05 * Math.min(1, t * 3), cy: 0.47, size: 0.2 + 0.05 * Math.min(1, t * 4) };`);
  await w('clearHand');
});
await clip('live-hands-sunlance', 'camera', async (page, w) => {
  await page.keyboard.press('Digit7');
  // Two hands apart, moving; then wrists together, one above the other, to gather; then parted to fire.
  await drive(page, 3.5, `return { spec: ${OPEN}, cx: 0.36 + 0.04 * Math.sin(t * 2), cy: 0.5 + 0.06 * Math.cos(t * 1.6), size: 0.18, second: { spec: ${OPEN}, cx: 0.66 - 0.04 * Math.sin(t * 2.3), cy: 0.5 - 0.06 * Math.cos(t * 1.4), size: 0.18 } };`);
  await drive(page, 2.4, `return { spec: ${OPEN}, cx: 0.5, cy: 0.55, size: 0.17, second: { spec: { thumb: 'out', fingers: ['ext', 'ext', 'ext', 'ext'], roll: Math.PI }, cx: 0.5, cy: 0.57, size: 0.17 } };`);
  await drive(page, 3.2, `const o = Math.min(1, t * 3) * 0.16; return { spec: ${OPEN}, cx: 0.5 - o, cy: 0.5, size: 0.19, second: { spec: ${OPEN}, cx: 0.5 + o, cy: 0.5, size: 0.19 } };`);
  await w('clearHand');
});
await browser.close();

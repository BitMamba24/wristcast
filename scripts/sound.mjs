// Records what each spell sounds like, as the player hears it (after the limiter),
// to one WAV per spell, and prints its loudness and peak. For tuning levels and for
// comparing two builds by ear or by number. Nobody listens in a headless run: the numbers
// say that sound comes out, how loud, and for how long, not whether it is good.
//
// Usage: node scripts/sound.mjs <url> --out <dir> [--only fireball,storm,star]
import { chromium } from 'playwright-core';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/';
const outDir = opt('--out', 'e2e-out/sound');
const only = opt('--only', '').split(',').filter(Boolean);
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Spell, hold (ms; 0 = click), recording (seconds), target distance (m), expected mix accent.
const SPELLS = [
  ['fireball', 0, 6, 30, 'fireball'],
  ['meteor', 1250, 14, 40, 'meteor'],
  ['singularity', 1050, 14, 34, 'singularity'],
  ['tornado', 0, 14, 34, 'tornado'],
  ['vortex', 900, 8, 30, 'rasengan'],
  ['storm', 0, 5, 15, 'chidori'],
  ['sunlance', 1050, 6, 25, 'kamehameha'],
  ['star', 4100, 9, 30, 'spirit_bomb'],
  ['skyrend', 0, 6, 34, 'skyrend_call', 'skyrend_cut'],
  ['eclipse', 2600, 9, 34, 'eclipse_charge', 'eclipse_open', 'eclipse_fall'],
  ['sunfall', 0, 9, 34, 'sunfall_grab', 'sunfall_hold', 'sunfall_throw', 'sunfall_impact'],
].filter(([id]) => !only.length || only.includes(id));
if (!SPELLS.length) throw new Error('No matching spells');

const browser = await chromium.launch({ headless: true, args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
await page.addInitScript(() => { localStorage.setItem('wristcast.quality', 'low'); localStorage.setItem('wristcast.help', '1'); localStorage.setItem('wristcast.volume', '0.8'); });
await page.goto(url + (url.includes('?') ? '&' : '?') + 'nolock', { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await page.click('#btn-mouse');
await sleep(600);
await page.mouse.click(640, 360);
for (let i = 0; i < 60; i++) {
  const a = await page.evaluate(() => window.__wristcast.state().audio);
  if (a.total > 0 && a.loaded === a.total) break;
  await sleep(300);
}
const audio = await page.evaluate(() => window.__wristcast.state().audio);
console.log(`samples decoded: ${audio.loaded}/${audio.total}`);

// Count successful starts for each new accent. Ambient audio alone can also pass a loudness check.
await page.evaluate(() => {
  const sfx = window.__wristcast.game.sfx;
  const start = sfx.start.bind(sfx);
  window.__accentStarts = {};
  const loop = sfx.loop.bind(sfx);
  sfx.loop = (name, options) => {
    const handle = loop(name, options);
    if (handle.alive && name.startsWith('accent_')) {
      window.__accentStarts[name] = (window.__accentStarts[name] ?? 0) + 1;
    }
    return handle;
  };
  sfx.start = (name, options) => {
    const before = sfx.played;
    const ok = start(name, options);
    if (name.startsWith('accent_') && sfx.played > before) {
      window.__accentStarts[name] = (window.__accentStarts[name] ?? 0) + 1;
    }
    return ok;
  };
});

const accentCounts = (names) => page.evaluate((keys) =>
  keys.map((name) => window.__accentStarts[`accent_${name}`] ?? 0), names);
let failed = false;
for (const [id, holdMs, seconds, dist, ...accents] of SPELLS) {
  await page.keyboard.press('KeyR');
  await sleep(1500);
  await page.evaluate(([s, d]) => {
    const w = window.__wristcast, g = w.game;
    g.setSpell(s);
    const p = g.player.pos, yaw = g.player.view.yaw;
    const x = p.x - Math.sin(yaw) * d, z = p.z - Math.cos(yaw) * d;
    w.lookAt(x, g.groundHeight(x, z), z);
  }, [id, dist]);
  await sleep(500);
  const before = await accentCounts(accents);
  const played0 = (await page.evaluate(() => window.__wristcast.state().audio)).played;
  // Tap the output after the limiter and record it in the page.
  await page.evaluate(() => {
    const sfx = window.__wristcast.game.sfx;
    const dest = sfx.ctx.createMediaStreamDestination();
    sfx.post.connect(dest);
    const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 256000 });
    const chunks = [];
    rec.ondataavailable = (e) => chunks.push(e.data);
    window.__rec = { rec, chunks, dest, sfx };
    rec.start();
  });
  await sleep(300);
  if (id === 'sunfall') {
    await page.evaluate(() => {
      const w = window.__wristcast, g = w.game;
      const direction = g.env.sun.position.clone().sub(g.env.sun.target.position).normalize();
      const p = g.camera.position.clone().addScaledVector(direction, 100);
      w.lookAt(p.x, p.y, p.z);
    });
    await sleep(180);
    await page.mouse.click(640, 360);
    await page.waitForFunction(() => window.__wristcast.game.current.phase === 'held', null, { timeout: 8000 });
    await sleep(1250);
    await page.evaluate((distance) => {
      const w = window.__wristcast, g = w.game, p = g.player.pos, yaw = g.player.view.yaw;
      const x = p.x - Math.sin(yaw) * distance, z = p.z - Math.cos(yaw) * distance;
      w.lookAt(x, g.groundHeight(x, z), z);
    }, dist);
    await sleep(180);
    await page.mouse.click(640, 360);
  } else if (holdMs) {
    await page.mouse.down();
    await sleep(holdMs);
    await page.mouse.up();
  } else await page.mouse.click(640, 360);
  await sleep(seconds * 1000);
  const b64 = await page.evaluate(async () => {
    const { rec, chunks, dest, sfx } = window.__rec;
    await new Promise((r) => { rec.onstop = r; rec.stop(); });
    sfx.post.disconnect(dest);
    const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
    let s = '';
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const played = (await page.evaluate(() => window.__wristcast.state().audio)).played - played0;
  const webm = join(outDir, `${id}.webm`), wav = join(outDir, `${id}.wav`);
  writeFileSync(webm, Buffer.from(b64, 'base64'));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', webm, '-ar', '44100', wav]);
  const err = spawnSync('ffmpeg', ['-hide_banner', '-nostats', '-i', wav, '-af', 'ebur128=peak=true', '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
  const lufs = Number([...err.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].pop()?.[1]);
  const lra = Number([...err.matchAll(/LRA:\s+(-?[\d.]+) LU/g)].pop()?.[1]);
  const peak = Number([...err.matchAll(/Peak:\s+(-?[\d.]+) dBFS/g)].pop()?.[1]);
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-lavfi', 'showspectrumpic=s=1200x360:legend=0:scale=log', join(outDir, `${id}.png`)]);
  const after = await accentCounts(accents);
  const starts = after.map((count, i) => count - before[i]);
  const ok = starts.every((n) => n > 0) && played > 0 && lufs > -45 && peak <= 0;
  if (!ok) failed = true;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id.padEnd(12)} ${String(played).padStart(3)} samples started  ${accents.map((name, i) => name + '=' + starts[i]).join(' ')}  ${lufs.toFixed(1)} LUFS  range ${lra.toFixed(1)} LU  peak ${peak.toFixed(1)} dBFS  -> ${wav}`);
}
console.log(errors.length ? `console errors:\n  ${errors.join('\n  ')}` : 'no console errors');
await browser.close();
process.exit(failed || errors.length ? 1 : 0);

// Records what each spell and each small sound is like, as the player hears it (after the
// limiter), to one WAV each, and prints its loudness, its peak and where its energy sits.
// For tuning levels and for comparing two builds by ear or by number. Nobody listens in a
// headless run: the numbers say that sound comes out, how loud, for how long and in which
// part of the spectrum, not whether it is good.
//
// Usage: node scripts/sound.mjs <url> --out <dir> [--only fireball,push,steps] [--no-sonniss] [--giant] [--names]
//   --only        spell ids and direct-event names (see SPELLS and DIRECT below)
//   --giant       leaves the giant in the valley. Without it there is none, so its
//                 footfalls and the rumble of its coming are not in the numbers
//   --names       also prints which recordings each take started (loops marked with ~), to
//                 find out what a sound is made of or what leaked into it
//   --no-sonniss  the game is served without the Sonniss recordings (sonniss.json answers
//                 404), to hear and measure the plainer mix a fresh checkout plays
//
// Columns: I = integrated loudness of the whole take (long tails pull it down, so it does
// not compare spells of different lengths); M = the loudest 0.4 s; S = the loudest 3 s;
// peak = sample peak of the take; meter = the largest sample the game's own meter saw
// after the limiter (1 = full scale); low / mid / high / air = level under 120 Hz, to
// 2 kHz, to 8 kHz and above (dB, mean).
import { chromium } from 'playwright-core';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/';
const outDir = opt('--out', 'e2e-out/sound');
const only = opt('--only', '').split(',').filter(Boolean);
const noSonniss = args.includes('--no-sonniss');
const giant = args.includes('--giant');
const showNames = args.includes('--names');
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const wanted = ([id]) => !only.length || only.includes(id);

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
].filter(wanted);

/**
 * The calls of one Almighty Push whose gather is held for `ms`, as the game and the spell
 * make them: the game's plain charge hum, the gather, the release with the game's cast
 * sound, and the wave 0.3 s later (the spell's stillness) from the ground 38 m under the
 * risen caster. The caster is up there from 2.4 s into the gather until 4.5 s after the
 * release and then floats down in 3.2 s, and the game feeds that height to the wind.
 */
const pushCalls = (ms) => `
  const amb = sfx.setAmbience.bind(sfx), t0 = performance.now();
  const ease = (k) => { k = Math.min(1, Math.max(0, k)); return k * k * (3 - 2 * k); };
  let letGo = Infinity;
  sfx.setAmbience = (w, s, h, b) => {
    const now = (performance.now() - t0) / 1000, down = now - letGo - 4.5;
    amb(w, s, h + 38 * Math.min(ease(now / 2.4), 1 - ease(down / 3.2)), b);
    if (down > 3.2) delete sfx.setAmbience;
  };
  const hum = sfx.chargeLoop(), stop = sfx.pushGather();
  for (let t = 0; t < ${ms}; t += 50) { hum.setRate(0.75 + 0.9 * Math.min(1, t / 3200), 0.05); await wait(50); }
  hum.stop(); stop(0.12); mark('release'); letGo = (performance.now() - t0) / 1000;
  sfx.pushRelease(at); sfx.cast(at);
  await wait(300); sfx.pushWave({ x: at.x, y: at.y - 38, z: at.z });`;

// Sounds the game does not reach by one cast (or not yet): the engine is driven directly.
// Name, recording (seconds), the calls (run in the page with `sfx`, `at` = where the player
// stands, `wait(ms)` and `mark(name)` = a time stamp in the take), expected accents.
const DIRECT = [
  // Almighty Push at full charge (see pushCalls).
  ['push', 14, `${pushCalls(3200)}`, 'push_gather', 'push_release', 'push_wave', 'push_tail'],
  // The same, cut short: let go after one second.
  ['push-early', 12, `${pushCalls(1000)}`, 'push_release', 'push_wave'],
  ['dash', 2, `sfx.dash(); await wait(900); sfx.dash();`, 'move_dash'],
  ['airjump', 2, `sfx.jump(); await wait(350); sfx.airJump(); await wait(700); sfx.airJump();`, 'move_hop'],
  ['steps', 9, `for (const s of ['grass', 'path', 'wood', 'stone', 'water']) for (let i = 0; i < 4; i++) { sfx.step(s === 'water', s); await wait(400); }`],
  ['sprint', 3, `for (let i = 0; i < 10; i++) { sfx.step(false, 'grass', true); await wait(220); }`],
  ['land', 4, `for (const v of [5, 9, 14, 20]) { sfx.land(v); await wait(800); }`],
  ['ui', 7, `sfx.select(); await wait(700); sfx.uiHover(); await wait(500); sfx.uiClick(); await wait(700); sfx.hitConfirm(false); await wait(800); sfx.hitConfirm(true); await wait(1500); sfx.cooldownReady(); await wait(900); sfx.cast(at);`],
  ['charge', 6, `const c = sfx.chargeLoop(); for (let i = 0; i <= 60; i++) { c.setRate(0.75 + 0.9 * Math.min(1, i / 45), 0.05); await wait(50); } c.stop(0.15);`],
].filter(wanted);
/** Small sounds, recorded with the ambience bed off: their numbers are their own. */
const ALONE = new Set(['dash', 'airjump', 'steps', 'sprint', 'land', 'ui', 'charge']);
if (!SPELLS.length && !DIRECT.length) throw new Error('No matching spells or events');

const browser = await chromium.launch({ headless: true, args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--autoplay-policy=no-user-gesture-required', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
// The 404 this asks for is logged by the browser as an error: it is the point, not a fault.
const expected = (text) => noSonniss && /404|Failed to load resource/.test(text);
if (noSonniss) await page.route('**/audio/sonniss.json', (route) => route.fulfill({ status: 404, contentType: 'text/plain', body: 'not here' }));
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
console.log(`samples decoded: ${audio.loaded}/${audio.total}${noSonniss ? ' (without the Sonniss recordings)' : ''}`);

// Count successful starts for each new accent. Ambient audio alone can also pass a loudness check.
await page.evaluate(() => {
  const sfx = window.__wristcast.game.sfx;
  const start = sfx.start.bind(sfx);
  window.__accentStarts = {};
  // Every recording a take starts, by name (for --names); loops are marked with ~.
  const count = (name) => {
    const rec = window.__rec;
    if (rec) rec.names[name] = (rec.names[name] ?? 0) + 1;
    if (name.startsWith('accent_')) window.__accentStarts[name] = (window.__accentStarts[name] ?? 0) + 1;
  };
  const loop = sfx.loop.bind(sfx);
  sfx.loop = (name, options) => {
    const handle = loop(name, options);
    if (handle.alive) count(name.startsWith('accent_') ? name : '~' + name);
    return handle;
  };
  sfx.start = (name, options) => {
    const before = sfx.played;
    const ok = start(name, options);
    if (sfx.played > before) count(name);
    return ok;
  };
});

const accentCounts = (names) => page.evaluate((keys) =>
  keys.map((name) => window.__accentStarts[`accent_${name}`] ?? 0), names);

// Tap the output after the limiter and record it in the page.
const startRecording = () => page.evaluate(() => {
  const sfx = window.__wristcast.game.sfx;
  const dest = sfx.ctx.createMediaStreamDestination();
  // The last node of the chain (after the soft clip); builds before it had one end at the limiter.
  const tap = sfx.out ?? sfx.post;
  tap.connect(dest);
  const rec = new MediaRecorder(dest.stream, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 256000 });
  const chunks = [];
  rec.ondataavailable = (e) => chunks.push(e.data);
  window.__rec = { rec, chunks, dest, tap, sfx, t0: sfx.ctx.currentTime, marks: {}, names: {} };
  rec.start();
  window.__wristcast.audioPeak();
});

const stopRecording = () => page.evaluate(async () => {
  const { rec, chunks, dest, tap, marks, names } = window.__rec;
  await new Promise((r) => { rec.onstop = r; rec.stop(); });
  tap.disconnect(dest);
  window.__rec = null;
  const buf = new Uint8Array(await new Blob(chunks).arrayBuffer());
  let s = '';
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return { b64: btoa(s), marks, names, meter: window.__wristcast.audioPeak() };
});

const ffmpeg = (...a) => spawnSync('ffmpeg', ['-hide_banner', '-nostats', ...a], { encoding: 'utf8' }).stderr;
const last = (text, re) => Number([...text.matchAll(re)].pop()?.[1]);
/** Mean level (dB) of what a filter leaves of the take. */
const band = (wav, filter) => last(ffmpeg('-i', wav, '-af', `${filter},volumedetect`, '-f', 'null', '-'), /mean_volume: (-?[\d.]+) dB/g);

function measure(id, b64) {
  const webm = join(outDir, `${id}.webm`), wav = join(outDir, `${id}.wav`);
  writeFileSync(webm, Buffer.from(b64, 'base64'));
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', webm, '-ar', '44100', wav]);
  const err = ffmpeg('-i', wav, '-af', 'ebur128=peak=true', '-f', 'null', '-');
  const frames = [...err.matchAll(/M:\s*(-?[\d.]+)\s+S:\s*(-?[\d.]+)/g)];
  const m = {
    wav,
    lufs: last(err, /I:\s+(-?[\d.]+) LUFS/g),
    lra: last(err, /LRA:\s+(-?[\d.]+) LU/g),
    peak: last(err, /Peak:\s+(-?[\d.]+) dBFS/g),
    momentary: Math.max(-99, ...frames.map((f) => Number(f[1]))),
    short: Math.max(-99, ...frames.map((f) => Number(f[2])).filter((v) => v > -100)),
    low: band(wav, 'lowpass=f=120,lowpass=f=120'),
    mid: band(wav, 'highpass=f=120,highpass=f=120,lowpass=f=2000,lowpass=f=2000'),
    high: band(wav, 'highpass=f=2000,highpass=f=2000,lowpass=f=8000,lowpass=f=8000'),
    air: band(wav, 'highpass=f=8000,highpass=f=8000'),
  };
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', wav, '-lavfi', 'showspectrumpic=s=1200x360:legend=0:scale=log', join(outDir, `${id}.png`)]);
  return m;
}

const n = (v, w = 5) => (Number.isFinite(v) ? v.toFixed(1) : '-').padStart(w);
/** The recordings a take started, most used first. */
const listed = (id, started) => showNames && console.log(`     ${id}: ${Object.entries(started).sort((a, b) => b[1] - a[1]).map(([name, k]) => (k > 1 ? `${name} x${k}` : name)).join(', ')}`);

function report(ok, id, played, accents, starts, m, meter) {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${id.padEnd(12)} ${String(played).padStart(3)} started  I ${n(m.lufs)}  M ${n(m.momentary)}  S ${n(m.short)} LUFS  range ${n(m.lra, 4)}  peak ${n(m.peak)} dBFS  meter ${meter.toFixed(2)}  low ${n(m.low)} mid ${n(m.mid)} high ${n(m.high)} air ${n(m.air)}  ${accents.map((name, i) => name + '=' + starts[i]).join(' ')}`);
}

// Where the player stands at the start. R puts the valley back but leaves the player where
// the last spell left them (a dash, a whirlwind), and a cast from another place is another sound.
const home = await page.evaluate(() => {
  const p = window.__wristcast.game.player;
  return { x: p.pos.x, z: p.pos.z, yaw: p.view.yaw };
});

/** R puts the valley back and the player goes home; the giant is sent away again unless it was asked for. */
async function freshValley() {
  await page.keyboard.press('KeyR');
  await page.evaluate((h) => window.__wristcast.teleport(h.x, h.z, h.yaw), home);
  if (!giant) await page.evaluate(() => window.__wristcast.clearMonsters());
  await sleep(1500);
}

let failed = false;
for (const [id, holdMs, seconds, dist, ...accents] of SPELLS) {
  await freshValley();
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
  await startRecording();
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
  const { b64, meter, names: started } = await stopRecording();
  const played = (await page.evaluate(() => window.__wristcast.state().audio)).played - played0;
  const m = measure(id, b64);
  const after = await accentCounts(accents);
  const starts = after.map((count, i) => count - before[i]);
  const ok = starts.every((c) => c > 0) && played > 0 && m.lufs > -45 && m.peak <= 0 && meter <= 1;
  if (!ok) failed = true;
  report(ok, id, played, accents, starts, m, meter);
  listed(id, started);
}

/** Wind, birds and water off (or back on): a footstep is measured by itself, not with the meadow over it. */
const bed = (on) => page.evaluate((level) => {
  const sfx = window.__wristcast.game.sfx;
  sfx.amb?.gain.setValueAtTime(level, sfx.ctx.currentTime);
}, on ? 1 : 0);

for (const [id, seconds, code, ...accents] of DIRECT) {
  // A spell with a sound of its own while it is only selected (Storm Edge crackles) must not sit under these takes.
  await page.evaluate(() => window.__wristcast.game.setSpell('fireball'));
  await freshValley();
  if (ALONE.has(id)) await bed(false);
  const before = await accentCounts(accents);
  const played0 = (await page.evaluate(() => window.__wristcast.state().audio)).played;
  await startRecording();
  await sleep(300);
  // Not awaited: the take runs for its full length whatever the calls do.
  const run = page.evaluate(async (body) => {
    const sfx = window.__wristcast.game.sfx;
    const p = window.__wristcast.game.player.pos;
    const at = { x: p.x, y: p.y + 1.6, z: p.z };
    const wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const mark = (name) => { window.__rec.marks[name] = sfx.ctx.currentTime - window.__rec.t0; };
    await new Function('sfx', 'at', 'wait', 'mark', `return (async () => { ${body} })()`)(sfx, at, wait, mark);
  }, code);
  await sleep(seconds * 1000);
  await run;
  const { b64, marks, meter, names: started } = await stopRecording();
  if (ALONE.has(id)) await bed(true);
  const played = (await page.evaluate(() => window.__wristcast.state().audio)).played - played0;
  const m = measure(id, b64);
  const after = await accentCounts(accents);
  const starts = after.map((count, i) => count - before[i]);
  const ok = starts.every((c) => c > 0) && played > 0 && m.lufs > -60 && m.peak <= 0 && meter <= 1;
  if (!ok) failed = true;
  report(ok, id, played, accents, starts, m, meter);
  listed(id, started);
  if (marks.release !== undefined) {
    // The silence before the blow is made by the engine, not by a file: look for it in the take.
    const from = Math.max(0, marks.release - 1);
    const quiet = ffmpeg('-ss', from.toFixed(3), '-t', '3', '-i', m.wav, '-af', 'silencedetect=noise=-60dB:d=0.08', '-f', 'null', '-');
    const gaps = [...quiet.matchAll(/silence_end: ([\d.]+) \| silence_duration: ([\d.]+)/g)].map((g) => `${(from + Number(g[1]) - Number(g[2]) - marks.release).toFixed(2)} s for ${Number(g[2]).toFixed(2)} s`);
    console.log(`     ${id}: release at ${marks.release.toFixed(2)} s; silence below -60 dB from the release: ${gaps.length ? gaps.join(', ') : 'none found'}`);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', from.toFixed(3), '-t', '3', '-i', m.wav, '-lavfi', 'showspectrumpic=s=1200x420:legend=1:scale=log:fscale=log', join(outDir, `${id}-release.png`)]);
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', from.toFixed(3), '-t', '3', '-i', m.wav, '-filter_complex', 'color=c=0x101418:s=1200x240[bg];[0:a]showwavespic=s=1200x240:colors=white[wave];[bg][wave]overlay=shortest=1', '-frames:v', '1', join(outDir, `${id}-release-wave.png`)]);
  }
}
const real = errors.filter((e) => !expected(e));
console.log(real.length ? `console errors:\n  ${real.join('\n  ')}` : 'no console errors');
await browser.close();
process.exit(failed || real.length ? 1 : 0);

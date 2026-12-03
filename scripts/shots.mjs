// Review screenshots of the open world: the staff with each spell, every spell's signature
// effect, grass states, each monster, a fight and the view from a hill. Scenes are set up
// through the test hook (teleport, spawn), then played with real keys and mouse.
//
// Usage: node scripts/shots.mjs <url> --out <dir> [--headed] [--dpr 1] [--quality high]
//          [--only staff,meteor,hole,tornado,hill,hand,vfx]
// `vfx` is the spell-effects review set: every spell at a fixed camera and range, at wind-up,
// impact and aftermath, timed from the game's own counters so two builds can be compared.
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/';
const outDir = opt('--out', 'e2e-out/shots');
const only = opt('--only', 'staff,meteor,hole,tornado,hill,hand').split(',');
const quality = opt('--quality', 'high');
const headed = args.includes('--headed');
const dpr = Number(opt('--dpr', '1'));
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MAX_BYTES = 500 * 1024;

const browser = await chromium.launch({
  headless: !headed,
  args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'],
});
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: dpr });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
await page.addInitScript((q) => localStorage.setItem('wristcast.quality', q), quality);
await page.goto(url, { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await page.click('#btn-mouse');
await sleep(1200);
await page.mouse.click(720, 450); // take the mouse
await sleep(600);
// Screenshots show the world, not the tutorial text.
await page.addStyleTag({ content: '#center-hint, #look-hint { display: none !important; }' });
const w = (fn, ...a) => page.evaluate(([f, a]) => window.__wristcast[f](...a), [fn, a]);
const ev = (code) => page.evaluate(code);
/** Selects a spell by its id (the keys change when the spell list does). */
const pick = (id) => page.evaluate((s) => window.__wristcast.game.setSpell(s), id);
const made = [];
const shot = async (name, clip) => {
  const path = join(outDir, `${name}.jpg`);
  // Every review shot stays under 0.5 MB: step the JPEG quality down until it fits.
  for (const q of [86, 78, 70, 60, 50]) {
    await page.screenshot({ path, type: 'jpeg', quality: q, scale: 'css', ...(clip ? { clip } : {}) });
    if (statSync(path).size <= MAX_BYTES) break;
  }
  made.push(path);
  return path;
};
/** Fresh, quiet world at a spot with a clear view. */
const scene = async (x, z, yaw, pitch = 0) => {
  await page.keyboard.press('KeyR');
  await w('clearMonsters');
  await w('god', true);
  await w('teleport', x, z, yaw);
  if (pitch) await ev(`window.__wristcast.game.player.view.pitch = ${pitch}`);
  await sleep(700);
};
const hold = async (ms) => {
  await page.mouse.down();
  await sleep(ms);
  await page.mouse.up();
};
// An open meadow south of the river, looking north-west across the valley.
const MEADOW = [-34, 46, 0.5];

if (only.includes('staff')) {
  // One crop of the staff per spell, charging, laid out as a contact sheet.
  await scene(...MEADOW);
  const names = await ev('window.__wristcast.game.spells.map((s) => s.name)');
  const tiles = [];
  for (let i = 0; i < names.length; i++) {
    await page.keyboard.press(i === 10 ? 'KeyF' : `Digit${(i + 1) % 10}`);
    await sleep(900);
    const style = await ev('window.__wristcast.game.current.style');
    if (style === 'charge') await page.mouse.down();
    await sleep(style === 'charge' ? 650 : 250);
    const buf = await page.screenshot({ type: 'jpeg', quality: 90, scale: 'css', clip: { x: 800, y: 330, width: 460, height: 470 } });
    if (style === 'charge') {
      // Let go at the sky so nothing lands in the next tile.
      await ev('window.__wristcast.game.player.view.pitch = 1.2');
      await page.mouse.up();
      await sleep(200);
      await ev('window.__wristcast.game.player.view.pitch = 0');
    }
    tiles.push({ name: names[i], data: buf.toString('base64') });
    await sleep(300);
  }
  const sheet = await browser.newPage({ viewport: { width: 4 * 460 + 5 * 12, height: Math.ceil(names.length / 4) * (470 + 40 + 12) + 12 }, deviceScaleFactor: 1 });
  await sheet.setContent(`<body style="margin:0;background:#17112b;font:600 22px Inter,system-ui;color:#f2cf7a"><div style="display:grid;grid-template-columns:repeat(4,460px);gap:12px;padding:12px">${tiles
    .map((t) => `<figure style="margin:0"><img src="data:image/jpeg;base64,${t.data}" style="display:block;border-radius:10px"><figcaption style="height:40px;line-height:40px;text-align:center">${t.name}</figcaption></figure>`)
    .join('')}</div></body>`);
  await sleep(300);
  const path = join(outDir, '01-staff-per-spell.jpg');
  await sheet.screenshot({ path, type: 'jpeg', quality: 86 });
  made.push(path);
  await sheet.close();
}

if (only.includes('meteor')) {
  await scene(-6, 62, 0.12, 0.2);
  await pick('meteor');
  // Aim at the green cottage's roof from across the river.
  await w('lookAtBuilding', 'Green cottage', 0.3);
  await hold(1250);
  await ev('window.__wristcast.game.player.view.pitch = 0.42');
  await sleep(1500);
  await shot('02-meteor-rune-circles');
  await sleep(560);
  await ev('window.__wristcast.game.player.view.pitch = 0.16');
  await sleep(140);
  await shot('03-meteor-impact');
}

if (only.includes('hole')) {
  await scene(30, 26, -0.1, 0.08);
  await pick('singularity');
  await w('lookAtBuilding', 'Blue cottage', 0.5);
  // Monsters around the target, far enough that they are still on their way when it opens.
  await hold(1050);
  await sleep(2300);
  await shot('04-singularity');
}

if (only.includes('tornado')) {
  await scene(-40, 36, 0.35, 0.1);
  await pick('tornado');
  await w('lookAtBuilding', 'Green cottage', 0.2);
  await page.mouse.click(720, 450);
  await sleep(4200);
  await ev('window.__wristcast.game.player.view.pitch = 0.26');
  await sleep(250);
  await shot('05-fire-tornado');
}




if (only.includes('hill')) {
  await scene(0, 24, 0);
  // The highest ground within reach of the valley, looking back over it.
  // A high spot with a clear line of sight down to the starting village.
  const top = await ev(`(() => { const g = window.__wristcast.game; let best = [0, 0, -1]; for (let x = -220; x <= 220; x += 6) for (let z = -220; z <= 220; z += 6) { const h = g.groundHeight(x, z); const d = Math.hypot(x, z + 10); if (d < 70 || d > 190 || h < 8) continue; const W = g.env.world; let wood = 0; for (const [ox, oz] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8]]) wood = Math.max(wood, W.sample(W.forest, x + ox - x * 0.1, z + oz - (z + 10) * 0.1)); if (wood > 0.05) continue; let clear = true; for (let t = 0.05; t < 0.95; t += 0.05) { if (g.groundHeight(x * (1 - t), z + (-10 - z) * t) > (h + 1.6) * (1 - t) + 3 * t - 0.5) { clear = false; break; } } if (clear && h > best[2]) best = [x, z, h]; } return best; })()`);
  await w('teleport', top[0], top[1], 0);
  await w('lookAt', 0, -9, -10);
  await sleep(2500);
  await shot('11-world-from-a-hill');
  console.log('hill top:', JSON.stringify(top));
}

if (only.includes('hand')) {
  // The webcam look: a tracked hand with the staff floating at its aim point.
  await scene(...MEADOW);
  await page.keyboard.press('Escape');
  await ev('window.__wristcast.enter("camera")');
  const t0 = Date.now();
  let seed = 1;
  while (Date.now() - t0 < 1300) {
    await page.evaluate(([sd]) => window.__wristcast.inject('open', 0.42, 0.66, 0.17, sd), [seed++]);
    await sleep(33);
  }
  await shot('12-webcam-hand-and-staff');
  await ev('window.__wristcast.clearHand()');
}

if (only.includes('vfx')) {
  // Each spell at medium range over the open meadow, same camera for every build.
  const aimGround = async (dist, side = 0) => {
    const p = await ev(`(() => { const g = window.__wristcast.game; const yaw = ${MEADOW[2]}; const fx = -Math.sin(yaw), fz = -Math.cos(yaw); const x = ${MEADOW[0]} + fx * ${dist} - fz * ${side}, z = ${MEADOW[1]} + fz * ${dist} + fx * ${side}; return [x, g.groundHeight(x, z), z]; })()`);
    // Twice: the first look can be taken while the player is still settling after a teleport.
    await w('lookAt', ...p);
    await sleep(250);
    await w('lookAt', ...p);
    await sleep(120);
    return p;
  };
  const stat = (k) => ev(`window.__wristcast.state().${k}`);
  const untilMore = async (k, from, ms = 8000) => {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if ((await stat(k)) > from) return true;
      await sleep(16);
    }
    return false;
  };
  let n = 0;
  const pitch = (v) => ev(`window.__wristcast.game.player.view.pitch = ${v}`);
  // --vfx fireball,meteor,hole,tornado,vortex,storm,sunlance,star,giant,webcam,dev limits the set while tuning one spell.
  const vfxOnly = opt('--vfx', 'fireball,meteor,hole,tornado,vortex,storm,sunlance,star,giant,webcam,dev').split(',');

  if (vfxOnly.includes('fireball')) {
    // Fireball: in flight, impact, aftermath.
    await scene(...MEADOW);
    await pick('fireball');
    await aimGround(42);
    n = await stat('explosions');
    await page.mouse.click(720, 450);
    await sleep(330);
    await shot('v01-fireball-flight');
    await untilMore('explosions', n);
    await sleep(140);
    await shot('v02-fireball-impact');
    await sleep(2600);
    await shot('v03-fireball-aftermath');
  }


  if (vfxOnly.includes('meteor')) {
    // Meteor: wind-up, impact, aftermath.
    await scene(...MEADOW);
    await pick('meteor');
    await aimGround(46);
    n = await stat('explosions');
    await hold(1250);
    await sleep(1250);
    await pitch(0.34);
    await sleep(120);
    await shot('v06-meteor-windup');
    await pitch(0.1);
    await untilMore('explosions', n);
    await sleep(260);
    await shot('v07-meteor-impact');
    await sleep(900);
    await shot('v08-meteor-fireball');
    await sleep(4200);
    await shot('v09-meteor-aftermath');
  }

  if (vfxOnly.includes('hole')) {
    // Singularity over the meadow with rubble and monsters to eat, then the collapse.
    await scene(...MEADOW);
    await pick('singularity');
    await aimGround(38);
    n = await stat('explosions');
    await hold(1050);
    const opened = Date.now();
    await pitch(0.1);
    await sleep(2300);
    await shot('v10-singularity');
    // A full charge lives 6 s and takes 0.4 s to close: this lands in the closing, as the light goes out.
    await sleep(Math.max(0, 6230 - (Date.now() - opened)));
    await shot('v10b-singularity-closing');
    await untilMore('explosions', n, 9000);
    await sleep(160);
    await shot('v11-singularity-collapse');
  }

  if (vfxOnly.includes('tornado')) {
    // Fire Tornado on the meadow, looking up at it, then what it leaves.
    await scene(...MEADOW);
    await pick('tornado');
    await aimGround(40);
    await pitch(0.26);
    await sleep(150);
    await page.mouse.click(720, 450);
    // The circles being written, then the stroke of lightning 0.6 s after the cast, then the grey funnel.
    await sleep(380);
    await shot('v12a-tornado-circles');
    // The stroke is over in a third of a second: shoot the moment it is seen.
    await page.evaluate(() => new Promise((done) => { const g = window.__wristcast.game; const tick = () => (g.bolts.alive > 0 ? done() : requestAnimationFrame(tick)); tick(); }));
    await shot('v12b-tornado-strike');
    await sleep(1500);
    await shot('v12c-tornado-grey');
    await sleep(1400);
    await pitch(0.3);
    await sleep(200);
    await shot('v12-fire-tornado');
    await pitch(0.08);
    await sleep(2600);
    await shot('v13-fire-tornado-wide');

    // Fire Tornado in the village: carried rubble.
    await scene(-40, 36, 0.35, 0.1);
    await pick('tornado');
    await w('lookAtBuilding', 'Green cottage', 0.2);
    await page.mouse.click(720, 450);
    await sleep(4200);
    await pitch(0.3);
    await sleep(250);
    await shot('v14-fire-tornado-village');
  }


  if (vfxOnly.includes('vortex')) {
    await scene(...MEADOW);
    await pick('vortex');
    await aimGround(60);
    await pitch(0.02);
    await w('spawn', 'golem', 28, 0);
    await sleep(300);
    await page.mouse.down();
    await sleep(1000);
    await shot('v17-vortex-orb-charge');
    await page.mouse.up();
    await sleep(170);
    await shot('v18-vortex-orb-flight');
    await sleep(500);
    await shot('v19-vortex-orb-through');
    await scene(...MEADOW);
    await pick('vortex');
    await aimGround(24);
    await hold(1100);
    await sleep(820);
    await shot('v20-vortex-orb-burst');
  }

  if (vfxOnly.includes('storm')) {
    await scene(...MEADOW);
    await pick('storm');
    await pitch(0);
    await sleep(900);
    await shot('v21-storm-edge-held');
    await w('spawn', 'golem', 19, 0);
    await sleep(350);
    await page.mouse.click(720, 450);
    await sleep(90);
    await shot('v22-storm-edge-dash');
    await sleep(150);
    await shot('v23-storm-edge-strike');
  }

  if (vfxOnly.includes('sunlance')) {
    await scene(...MEADOW);
    await pick('sunlance');
    await aimGround(38);
    await w('spawn', 'golem', 44, 0);
    await page.mouse.down();
    await sleep(1900);
    await shot('v24-sunlance-charge');
    await sleep(350);
    await page.mouse.up();
    await sleep(600);
    await shot('v25-sunlance-beam');
    // Sweep it across the meadow while it burns.
    for (let i = 0; i < 10; i++) {
      await ev('window.__wristcast.game.player.view.yaw -= 0.03');
      await sleep(60);
    }
    await shot('v26-sunlance-sweep');
    await sleep(1600);
    await shot('v27-sunlance-scorch');
  }

  if (vfxOnly.includes('star')) {
    await scene(...MEADOW);
    await pick('star');
    await aimGround(60);
    n = await stat('explosions');
    await page.mouse.down();
    await sleep(2000);
    await pitch(0.22);
    await sleep(1700);
    await shot('v28-gathering-star-gather');
    await sleep(450);
    // Back on the meadow 60 m out: aimed above the horizon it would land on the far hill.
    await aimGround(60);
    await page.mouse.up();
    await sleep(650);
    await shot('v29-gathering-star-thrown');
    await untilMore('explosions', n);
    await sleep(260);
    await shot('v30-gathering-star-impact');
    await sleep(1000);
    await shot('v31-gathering-star-fireball');
    await sleep(4500);
    await shot('v32-gathering-star-aftermath');
  }

  if (vfxOnly.includes('giant')) {
    // The one monster: seen coming from far off, close up, flinching under a meteor, and falling apart.
    await page.keyboard.press('KeyR');
    await w('god', true);
    await w('teleport', ...MEADOW);
    await pick('meteor');
    const id = await w('spawn', 'golem', 95, 0);
    await sleep(900);
    await w('aimAtMonster', id);
    await sleep(200);
    await shot('v40-giant-far');
    await w('spawn', 'golem', 30, 0);
    await ev(`(() => { const mm = window.__wristcast.game.monsterMgr; mm.list[0].gone = true; })()`);
    await sleep(1400);
    const near = await ev('window.__wristcast.state().giant.id');
    await w('aimAtMonster', near);
    await pitch(0.32);
    await sleep(200);
    await shot('v41-giant-near');
    await w('aimAtMonster', near);
    n = await stat('explosions');
    await hold(1250);
    await untilMore('explosions', n, 6000);
    await sleep(500);
    await shot('v42-giant-hit');
    await sleep(3200);
    await ev('window.__wristcast.game.monsterMgr.giant.damage(1e6, "arcane", window.__wristcast.game.player.pos)');
    await sleep(450);
    await shot('v43-giant-falls');
    await sleep(1400);
    await shot('v44-giant-rubble');
  }

  if (vfxOnly.includes('webcam')) {
    // With the webcam: a staff spell shows the staff alone, a bare-hand spell the hands alone.
    await scene(...MEADOW);
    await page.keyboard.press('Escape');
    await ev('window.__wristcast.enter("camera")');
    const feed = async (ms, pose, second) => {
      const t0 = Date.now();
      let seed = 1;
      while (Date.now() - t0 < ms) {
        await page.evaluate(([p, sd, sec]) => window.__wristcast.inject(p, 0.46, 0.6, 0.17, sd, false, sec), [pose, seed++, second ?? null]);
        await sleep(33);
      }
    };
    await pick('fireball');
    await feed(1300, 'open');
    await shot('v45-webcam-staff-spell-staff-only');
    await pick('vortex');
    await feed(900, 'open');
    await feed(1100, 'fist');
    await shot('v46-webcam-vortex-orb-hand-only');
    await feed(300, 'open');
    await pick('sunlance');
    await feed(1500, 'open', [0.46, 0.62, 'down']);
    await shot('v47-webcam-sunlance-two-hands');
    await feed(400, 'open');
    await ev('window.__wristcast.clearHand()');
    await ev('window.__wristcast.enter("mouse")');
  }

  if (vfxOnly.includes('dev')) {
    // The hidden developer panel, with one spell renamed so the bar shows it.
    await scene(...MEADOW);
    await page.keyboard.press('Backquote');
    await page.waitForSelector('#dev.open');
    await page.fill('#dev input[data-name="fireball"]', 'Ember Shot');
    await page.press('#dev input[data-name="fireball"]', 'Tab');
    await sleep(500);
    await shot('v33-developer-mode');
    await page.click('#dev-reset-all');
    await page.keyboard.press('Escape');
  }
}

for (const p of made) {
  const kb = Math.round(statSync(p).size / 1024);
  console.log(`${kb > 500 ? 'TOO BIG ' : ''}${kb} KB  ${p}`);
  void readFileSync;
}
console.log(errors.length ? `console errors:\n  ${[...new Set(errors)].join('\n  ')}` : 'no console errors');
await browser.close();

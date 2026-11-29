// Review screenshots of the open world: the staff with each spell, every spell's signature
// effect, grass states, each monster, a fight and the view from a hill. Scenes are set up
// through the test hook (teleport, spawn), then played with real keys and mouse.
//
// Usage: node scripts/shots.mjs <url> --out <dir> [--headed] [--dpr 1] [--quality high]
//          [--only staff,meteor,hole,tornado,grass,monsters,fight,hill,hand,vfx]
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
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/wristcast/';
const outDir = opt('--out', 'e2e-out/shots');
const only = opt('--only', 'staff,meteor,hole,tornado,grass,monsters,fight,hill,hand').split(',');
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
    await page.keyboard.press(`Digit${i + 1}`);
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
  const sheet = await browser.newPage({ viewport: { width: 4 * 460 + 5 * 12, height: 2 * (470 + 40) + 3 * 12 }, deviceScaleFactor: 1 });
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
  await page.keyboard.press('Digit4');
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
  await page.keyboard.press('Digit5');
  await w('lookAtBuilding', 'Blue cottage', 0.5);
  // Monsters around the target, far enough that they are still on their way when it opens.
  for (const [k, d, s] of [['golem', 34, -7], ['shaman', 38, 6], ['wisp', 36, 0], ['wisp', 40, 4], ['wisp', 38, -4]]) await w('spawn', k, d, s);
  await hold(1050);
  await sleep(2300);
  await shot('04-singularity');
}

if (only.includes('tornado')) {
  await scene(-40, 36, 0.35, 0.1);
  await page.keyboard.press('Digit6');
  await w('lookAtBuilding', 'Green cottage', 0.2);
  for (const [k, d, s] of [['shaman', 38, 3], ['golem', 44, -4]]) await w('spawn', k, d, s);
  await page.mouse.click(720, 450);
  await sleep(4200);
  await ev('window.__wristcast.game.player.view.pitch = 0.26');
  await sleep(250);
  await shot('05-fire-tornado');
}

if (only.includes('grass')) {
  // Three patches side by side: burnt (fireball), frozen (frost), regrown (growth over a burn).
  await scene(...MEADOW);
  const aimAt = async (dist, side) => {
    const p = await ev(`(() => { const g = window.__wristcast.game; const yaw = ${MEADOW[2]}; const fx = -Math.sin(yaw), fz = -Math.cos(yaw); const x = ${MEADOW[0]} + fx * ${dist} - fz * ${side}, z = ${MEADOW[1]} + fz * ${dist} + fx * ${side}; return [x, g.groundHeight(x, z), z]; })()`);
    await w('lookAt', ...p);
    await sleep(120);
  };
  // Frost first (its cone is wide), aimed off to the left.
  await page.keyboard.press('Digit3');
  await aimAt(16, -22);
  await hold(500);
  await sleep(1500);
  // Two burns; the right one is then regrown.
  await page.keyboard.press('Digit2');
  for (const side of [-2, 9]) {
    await aimAt(15, side);
    await page.mouse.click(720, 450);
    await sleep(900);
  }
  await page.keyboard.press('Digit7');
  await aimAt(15, 10);
  await hold(250);
  await sleep(2400);
  // A fresh burn in the middle, so the embers still glow in the picture.
  await page.keyboard.press('Digit2');
  await aimAt(13, -1);
  await page.mouse.click(720, 450);
  await sleep(3400);
  await w('lookAt', ...(await ev(`(() => { const g = window.__wristcast.game; const yaw = ${MEADOW[2]}; const x = ${MEADOW[0]} - Math.sin(yaw) * 13, z = ${MEADOW[1]} - Math.cos(yaw) * 13; return [x, g.groundHeight(x, z), z]; })()`)));
  await sleep(900);
  await shot('06-grass-frozen-burnt-regrown');
  console.log('grass areas (m2):', JSON.stringify((await w('state')).grassArea));
}

if (only.includes('monsters')) {
  for (const [kind, dist, file] of [['golem', 8.5, '07-moss-golem'], ['wisp', 5.5, '08-gloom-wisps'], ['shaman', 6.5, '09-bog-shaman']]) {
    await scene(-34, 48, -1.05);
    await page.keyboard.press('Digit1');
    const ids = [];
    if (kind === 'wisp') for (const s of [-1.6, 0.2, 1.7, -0.5]) ids.push(await w('spawn', kind, dist + Math.abs(s) * 0.8, s));
    else ids.push(await w('spawn', kind, dist, 0));
    await sleep(kind === 'golem' ? 900 : kind === 'wisp' ? 260 : 500);
    await w('aimAtMonster', ids[1] ?? ids[0]);
    await sleep(80);
    await shot(file);
  }
}

if (only.includes('fight')) {
  await scene(-34, 46, 0.5, 0.04);
  for (const [k, d, s] of [['golem', 17, -4], ['golem', 22, 6], ['shaman', 26, 0], ['shaman', 24, -11], ['wisp', 12, 3], ['wisp', 13, -2], ['wisp', 15, 6], ['wisp', 11, -6], ['wisp', 16, 0]]) await w('spawn', k, d, s, true);
  await page.keyboard.press('Digit3');
  await hold(900);
  await sleep(350);
  await page.keyboard.press('Digit6');
  await page.mouse.click(720, 450);
  await sleep(500);
  await page.keyboard.press('Digit2');
  for (let i = 0; i < 3; i++) {
    await page.mouse.click(720, 450);
    await sleep(330);
  }
  await sleep(500);
  await shot('10-fight');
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
  // --vfx fireball,frost,meteor,hole,tornado,other,vortex,storm,sunlance,star limits the set while tuning one spell.
  const vfxOnly = opt('--vfx', 'fireball,frost,meteor,hole,tornado,other,vortex,storm,sunlance,star,dev').split(',');

  if (vfxOnly.includes('fireball')) {
    // Fireball: in flight, impact, aftermath.
    await scene(...MEADOW);
    await page.keyboard.press('Digit2');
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

  if (vfxOnly.includes('frost')) {
    // Frost: the cone leaving the staff, then what it leaves behind.
    await scene(...MEADOW);
    await page.keyboard.press('Digit3');
    await aimGround(34);
    for (const [k, d, s] of [['golem', 22, -3], ['wisp', 18, 3], ['shaman', 26, 5]]) await w('spawn', k, d, s);
    await hold(950);
    await sleep(430);
    await shot('v04-frost-wave');
    await sleep(1500);
    await shot('v05-frost-aftermath');
  }

  if (vfxOnly.includes('meteor')) {
    // Meteor: wind-up, impact, aftermath.
    await scene(...MEADOW);
    await page.keyboard.press('Digit4');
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
    await page.keyboard.press('Digit5');
    await aimGround(38);
    for (const [k, d, s] of [['golem', 34, -7], ['wisp', 36, 0], ['wisp', 40, 4], ['wisp', 38, -4]]) await w('spawn', k, d, s);
    n = await stat('explosions');
    await hold(1050);
    await pitch(0.1);
    await sleep(2300);
    await shot('v10-singularity');
    await untilMore('explosions', n, 9000);
    await sleep(160);
    await shot('v11-singularity-collapse');
  }

  if (vfxOnly.includes('tornado')) {
    // Fire Tornado on the meadow, looking up at it, then what it leaves.
    await scene(...MEADOW);
    await page.keyboard.press('Digit6');
    await aimGround(40);
    await page.mouse.click(720, 450);
    await sleep(3600);
    await pitch(0.3);
    await sleep(200);
    await shot('v12-fire-tornado');
    await pitch(0.08);
    await sleep(2600);
    await shot('v13-fire-tornado-wide');

    // Fire Tornado in the village: carried rubble.
    await scene(-40, 36, 0.35, 0.1);
    await page.keyboard.press('Digit6');
    await w('lookAtBuilding', 'Green cottage', 0.2);
    await page.mouse.click(720, 450);
    await sleep(4200);
    await pitch(0.3);
    await sleep(250);
    await shot('v14-fire-tornado-village');
  }

  if (vfxOnly.includes('other')) {
    // Growth and Cleave (not fire, shown for completeness).
    await scene(...MEADOW);
    await page.keyboard.press('Digit7');
    await aimGround(20);
    await hold(900);
    await sleep(700);
    await shot('v15-growth');
    await scene(-6, 62, 0.12, 0.2);
    await page.keyboard.press('Digit1');
    const c = await w('lookAtBuilding', 'Green cottage', 0.4);
    void c;
    await page.mouse.move(520, 380);
    await page.mouse.down();
    await page.mouse.move(920, 520, { steps: 12 });
    await sleep(60);
    await shot('v16-cleave');
    await page.mouse.up();
  }

  if (vfxOnly.includes('vortex')) {
    await scene(...MEADOW);
    await page.keyboard.press('Digit8');
    await aimGround(60);
    await pitch(0.02);
    for (const [k, d, sd] of [['golem', 14, 0], ['wisp', 20, 0.4], ['shaman', 27, -0.3]]) await w('spawn', k, d, sd);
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
    await page.keyboard.press('Digit8');
    await aimGround(24);
    await hold(1100);
    await sleep(820);
    await shot('v20-vortex-orb-burst');
  }

  if (vfxOnly.includes('storm')) {
    await scene(...MEADOW);
    await page.keyboard.press('Digit9');
    await pitch(0);
    await sleep(900);
    await shot('v21-storm-edge-held');
    for (const [k, d, sd] of [['golem', 13, 0], ['wisp', 15, 3], ['wisp', 16, -3], ['shaman', 17, 1.5]]) await w('spawn', k, d, sd);
    await sleep(350);
    await page.mouse.click(720, 450);
    await sleep(90);
    await shot('v22-storm-edge-dash');
    await sleep(150);
    await shot('v23-storm-edge-strike');
  }

  if (vfxOnly.includes('sunlance')) {
    await scene(...MEADOW);
    await page.keyboard.press('Digit0');
    await aimGround(38);
    for (const [k, d, sd] of [['golem', 26, 0], ['wisp', 30, 1]]) await w('spawn', k, d, sd);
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
    await page.keyboard.press('Minus');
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

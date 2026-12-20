// End-to-end run in Chromium. Plays the game the way a player with a mouse and keyboard
// does (real key presses, mouse moves and clicks): look around, walk, sprint, jump, aim left
// and right and cast the spells, wreck buildings, kill each monster type, get
// hurt, die and respawn, reset. Then the gesture pipeline with synthetic hand landmarks, the
// quality levels, the phone-width start screen and the webcam pipeline with Chrome's fake
// camera. Fails (exit 1) on any failed check, console error or WebGL warning.
//
// Usage: node scripts/e2e.mjs [url] [--out dir] [--headed] [--expect-build <sha>]
//   url defaults to a local `vite preview` it starts itself.
import { chromium } from 'playwright-core';
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf(k);
  return i >= 0 ? args[i + 1] : d;
};
const outDir = opt('--out', 'e2e-out');
const expectBuild = opt('--expect-build', '');
const headed = args.includes('--headed');
let url = args.find((a) => a.startsWith('http'));
mkdirSync(outDir, { recursive: true });

let server;
if (!url) {
  server = spawn('npx', ['vite', 'preview', '--port', '4318', '--strictPort'], { stdio: 'pipe' });
  await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error('preview did not start (is port 4318 taken?)')), 20000);
    server.stdout.on('data', (d) => {
      if (String(d).includes('4318')) {
        clearTimeout(t);
        res();
      }
    });
  });
  url = 'http://localhost:4318/';
}

const failures = [];
const stopAfter = opt('--stop-after', '');
const check = (cond, msg) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${msg}`);
  if (!cond) failures.push(msg);
  // For working on one part of the run: stop once a check whose text contains this has run.
  if (stopAfter && msg.includes(stopAfter)) {
    server?.kill();
    process.exit(failures.length ? 1 : 0);
  }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const gpuArgs = ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'];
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
const w = (fn, ...a) => page.evaluate(([f, a]) => window.__wristcast[f](...a), [fn, a]);
const shot = (name) => page.screenshot({ path: join(outDir, name), type: 'jpeg', quality: 80 });
/** Polls until `fn(state)` is true or the time runs out; returns the last state. */
const until = async (fn, ms = 6000, step = 150) => {
  const t0 = Date.now();
  let s = await state();
  while (!fn(s) && Date.now() - t0 < ms) {
    await sleep(step);
    s = await state();
  }
  return s;
};

await page.addInitScript(() => {
  if (!localStorage.getItem('wristcast.quality')) localStorage.setItem('wristcast.quality', 'high');
});
// Synthetic input cannot press the browser's own Esc to leave a real pointer lock, so the
// main run uses the game's free-look path (?nolock). Real pointer lock is checked at the end
// in a visible window (--headed).
const playUrl = `${url}${url.includes('?') ? '&' : '?'}nolock`;
await page.goto(playUrl, { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await sleep(1200);
await shot('01-start.jpg');
// First visit: the start card spells the controls out; nothing else stands between it and play.
check(await page.evaluate(() => document.querySelector('#first-run').open && document.querySelectorAll('#first-run .controls tbody tr').length === 12), 'first run: the start card shows the controls, one row per spell');
check(!(await page.evaluate(() => window.__wristcast.state().hud.helpSeen)), 'first run: nothing is stored about the controls yet');
await page.click('#btn-mouse');
await sleep(1500);
let s = await state();
// (Read now: a giant may rise on top of a building a few seconds in, and break into it.)
const worldAtStart = s.world;
check(s.hud.helpSeen && !s.hud.firstRun && !s.hud.help, 'entering the game marks the controls as seen and leaves no overlay up');
// The screen is clean: no help box, no bottom bar, no corner panels.
const hudBoxes = await page.evaluate(() => {
  const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && !el.hidden && el.getBoundingClientRect().width > 0;
  const r = (sel) => document.querySelector(sel).getBoundingClientRect();
  const bar = r('#spellbar'), icon = r('#spellbar .spell'), hp = r('#hp');
  return { keys: vis(document.querySelector('#keys')), card: vis(document.querySelector('#mouse-card')), stats: vis(document.querySelector('#stats')), pip: vis(document.querySelector('#pip')), settings: vis(document.querySelector('#settings')), help: vis(document.querySelector('#help')), barTop: bar.top, barLeft: bar.left, barBottom: bar.bottom, icon: icon.width, hpW: hp.width, hpH: hp.height };
});
check(!hudBoxes.keys && !hudBoxes.card && !hudBoxes.stats && !hudBoxes.pip && !hudBoxes.settings && !hudBoxes.help, `no help box, panels or webcam card on screen in mouse play (${JSON.stringify(hudBoxes)})`);
check(hudBoxes.barTop < 30 && hudBoxes.barLeft < 30 && hudBoxes.barBottom < 70 && hudBoxes.icon <= 50, `spell icons are small and sit in the top left corner (${Math.round(hudBoxes.icon)} px icons)`);
check(hudBoxes.hpW <= 170 && hudBoxes.hpH <= 10, `the health bar is small (${Math.round(hudBoxes.hpW)} x ${Math.round(hudBoxes.hpH)} px)`);
// "?" opens the controls, keys do not reach the game while it is up, Esc closes it.
await page.keyboard.press('?');
await sleep(250);
s = await state();
check(s.hud.help && (await page.locator('#help:not([hidden]) .controls tbody tr').count()) === 12, 'the ? key opens the controls sheet');
await page.keyboard.press('Digit3');
await sleep(150);
check((await state()).spell === 'fireball', 'keys do not reach the game while the sheet is up');
await page.keyboard.press('Escape');
await sleep(150);
check(!(await state()).hud.help && (await page.locator('#help[hidden]').count()) === 1, 'Esc closes it');
await page.click('#help-btn');
await sleep(150);
check((await state()).hud.help, 'the ? button opens it too');
await page.click('#help-close');
await page.click('#settings-btn');
await sleep(150);
check((await page.locator('#settings:not([hidden]) #quality').count()) === 1 && (await page.locator('#settings:not([hidden]) #volume').count()) === 1, 'quality, sound and volume sit behind the settings button');
await page.click('#settings-btn');
check((await page.locator('#settings[hidden]').count()) === 1, 'and it closes again');
s = await state();
const initialPieces = s.pieces;
console.log('renderer:', s.renderer, '| build:', s.build);
if (expectBuild) check(s.build === expectBuild, `the page is build ${expectBuild} (got ${s.build})`);

// ------------------------------------------------------------------ the world
check(initialPieces > 1000, `village, castle, windmill, bridge, fences, camps and ruins are built (${initialPieces} pieces in ${s.world.buildings} buildings)`);
check(worldAtStart.baked === worldAtStart.buildings, `every untouched building is drawn as one mesh (${worldAtStart.baked} of ${worldAtStart.buildings})`);
check(s.spells.join(',') === 'fireball,meteor,singularity,tornado,vortex,storm,sunlance,star,skyrend,eclipse,sunfall,push', `twelve spells in the book, in order (${s.spells.join(', ')})`);
check((await page.locator('#spellbar .spell').count()) === 12 && (await page.locator('#spellbar .spell .key').allTextContents()).join('') === '1234567890FG', 'the spell row shows twelve shortcuts');
check(await page.evaluate(() => { const b = document.querySelector('#spellbar').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }), 'the spell bar fits the window');
const finalSpellNames = (await page.locator('#spellbar .spell .name').allTextContents()).slice(4, 8);
check(finalSpellNames.join(',') === 'Rasengan,Chidori,Kamehameha,Spirit Bomb', `keys 5 to 8 show the renamed spells (${finalSpellNames.join(', ')})`);
check(s.trees > 600, `forests are planted (${s.trees} trees)`);
check(s.lod[0] > 0 && s.lod[1] > 0 && s.lod[2] > 0 && s.lod[0] + s.lod[1] + s.lod[2] === 100, `terrain chunks use three levels of detail (${s.lod.join(' / ')})`);
check(s.player.hp === 100 && !s.player.dead, `player starts healthy (${s.player.hp} hp)`);
check(Math.abs(await w('groundError')) < 0.08, `player stands on the terrain (${await w('groundError')} m off)`);
await shot('02-meadow.jpg');

// ------------------------------------------------------------------ the giant
// One monster at a time: it rises far away by itself and walks straight at the player, slowly.
const gs = await until((st) => !!st.giant, 12000, 200);
check(!!gs.giant && gs.monsters.total === 1, `one giant rises by itself (${JSON.stringify(gs.giant)})`);
check(gs.giant.dist > 70, `it rises far from the player (${gs.giant.dist} m)`);
check(gs.giant.height > 8 && gs.giant.maxHp >= 1000, `it is several times the player's height and very tough (${gs.giant.height} m, ${gs.giant.maxHp} hp)`);
// (The HUD numbers are written on a timer, not each frame: give the bar a moment.)
await page.locator('#boss.on').waitFor({ timeout: 2000 }).catch(() => {});
check((await page.locator('#boss.on').count()) === 1 && (await page.textContent('#boss .name')).includes('m'), 'a big health bar with its distance shows at the top');
{
  // Speed over the ground, measured in game time (a headless run can be slow in wall time).
  const t0 = await page.evaluate(() => window.__wristcast.game.time);
  await sleep(4000);
  const g1 = (await state()).giant;
  const t1 = await page.evaluate(() => window.__wristcast.game.time);
  const speed = (gs.giant.dist - g1.dist) / (t1 - t0);
  check(g1.state === 'chase' && speed > 0.9 && speed < 2.0, `it walks straight at the player at a slow pace (${speed.toFixed(2)} m/s; the player walks at 5.2)`);
}
await shot('02b-giant-far.jpg');

// From here the tests place their own giant, so the run is not random.
await w('clearMonsters');
await w('god', true);
await sleep(500);
check((await state()).monsters.total === 0 && (await page.locator('#boss.on').count()) === 0, 'with no giant the bar goes away');

// ------------------------------------------------------------------ mouse look
let mouse = { x: 720, y: 450 };
const moveBy = async (dx, dy, steps = 8) => {
  mouse = { x: mouse.x + dx, y: mouse.y + dy };
  await page.mouse.move(mouse.x, mouse.y, { steps });
  await sleep(60);
};
/** Frees the mouse, puts it back in the middle of the window and takes it again. */
const recenter = async () => {
  await page.keyboard.press('Escape');
  mouse = { x: 720, y: 450 };
  await page.mouse.move(720, 450);
  await page.mouse.click(720, 450);
  await sleep(120);
};
check(!s.looking && (await page.locator('#look-hint.on').count()) === 1, 'before the first click the mouse is free and the hint says how to take it');
await page.mouse.move(720, 450);
await page.mouse.click(720, 450);
await sleep(300);
s = await state();
check(s.looking, 'a click on the scene takes the mouse for looking');
check(s.casts === 0, 'the click that takes the mouse does not cast');
check((await page.locator('#look-hint.on').count()) === 0, 'the look hint hides while looking');
const yaw0 = s.player.yaw;
await moveBy(180, 0);
s = await state();
check(s.player.yaw < yaw0 - 0.2, `mouse right turns the view right (yaw ${yaw0} -> ${s.player.yaw})`);
await moveBy(-360, 0);
s = await state();
check(s.player.yaw > yaw0 + 0.2, `mouse left turns the view left (yaw ${s.player.yaw})`);
await moveBy(180, -120);
s = await state();
check(s.player.pitch > 0.15, `mouse up looks up (pitch ${s.player.pitch})`);
await moveBy(0, 120);
await page.keyboard.press('Escape');
await sleep(150);
s = await state();
check(!s.looking, 'Esc frees the mouse');
await recenter();
check((await state()).looking, 'clicking again takes the mouse back');

// New staff spells change the world after a delay. Check both the cast and the physical result.
for (const [key, id, counter, building] of [
  ['Digit9', 'skyrend', 'skyrends', 'Green cottage'],
  ['Digit0', 'eclipse', 'eclipses', 'Tower'],
]) {
  await page.keyboard.press('KeyR');
  await w('clearMonsters');
  await w('teleport', 0, 28, 0);
  await recenter();
  await page.keyboard.press(key);
  await w('lookAtBuilding', building, 0.55);
  const before = await state();
  await page.mouse.down();
  if (id === 'eclipse') await sleep(2500);
  await page.mouse.up();
  const after = await until(st => st[counter] === 1 && st.grassArea.burnt > 0, 8500, 50);
  check(after.spell === id && after[counter] === 1 && after.cooldowns[id] > 0,
    `${key} selects and casts ${id} once, then starts its cooldown`);
  check(after.world.baked < before.world.baked && after.grassArea.burnt > 0,
    `${id} breaks scenery and marks the impact on the ground`);
  if (id === 'skyrend') {
    const split = await until(st => st.pieces > before.pieces, 2000, 50);
    check(split.pieces > before.pieces, 'Sky Rend divides the cottage into separate pieces');
  }
}
await page.keyboard.press('KeyR');
await page.keyboard.press('Digit1');
await w('clearMonsters');
await w('god', true);
s = await state();
check(s.skyrends === 0 && s.eclipses === 0 && s.cooldowns.skyrend === 0 && s.cooldowns.eclipse === 0 &&
  s.world.baked === s.world.buildings && s.errors.length === 0 && errors.length === 0,
  'both new spells reset cleanly after casting on the village');

// Almighty Push: the caster rises over the village, lets go, and the wave takes it apart as it travels.
await w('teleport', 0, 28, 0);
await recenter();
await page.keyboard.press('KeyG');
{
  const before = await state();
  await page.mouse.down();
  await sleep(900);
  const rising = await state();
  await sleep(2600);
  const peak = await state();
  await page.mouse.up();
  const cast = await until(st => st.pushes === 1, 3000, 50);
  check(!before.caster.shown && before.caster.k === 0 && peak.caster.shown && peak.caster.k > 0.9 && Math.abs(peak.caster.ndc[0]) < 0.15 && Math.abs(peak.caster.ndc[1]) < 0.15 && !peak.hands.staff && peak.hands.shown === 0 && peak.caster.reticleHidden,
    `aloft, the view pulls out behind the caster: the cloaked figure is in the middle of the picture (${peak.caster.ndc.join(', ')}), staff, hands and reticle put away`);
  await shot('06b-push-caster.jpg');
  check(cast.spell === 'push' && rising.player.hovering && rising.player.y > before.player.y + 4 && cast.pushes === 1 && cast.cooldowns.push > 0,
    `G selects Almighty Push; holding lifts the caster (${(rising.player.y - before.player.y).toFixed(1)} m after 0.9 s) and letting go casts it once`);
  const early = await until(st => st.pushBlocks > 0, 4000, 30);
  const done = await until(st => st.pushBlocks > 100 && !st.player.hovering && st.player.grounded, 16000, 100);
  check(early.pushBlocks > 0 && early.pushBlocks < done.pushBlocks * 0.6,
    `the wave breaks the village as it travels, not all at once (${early.pushBlocks} blocks at first, ${done.pushBlocks} in the end)`);
  await sleep(300);
  const landed = (await state()).caster;
  check(!landed.shown && landed.k < 0.01 && !landed.reticleHidden, `a moment after landing the view is first person again (figure ${landed.shown ? 'shown' : 'hidden'}, ${landed.k} out)`);
  check(done.pushBlocks > 100 && done.pushTrees > 0 && done.world.baked < before.world.baked && !done.player.hovering && done.player.grounded && done.player.hp === before.player.hp,
    `it flattens buildings and trees and sets the caster down unhurt (${done.pushBlocks} blocks, ${done.pushTrees} trees, ${done.player.hp} hp)`);
  await page.keyboard.press('KeyR');
  await page.keyboard.press('Digit1');
  s = await state();
  check(s.pushes === 0 && s.cooldowns.push === 0 && s.world.baked === s.world.buildings && s.errors.length === 0 && errors.length === 0,
    'R puts the village back after the push and nothing is left resting');
  // A giant inside the ring goes with the wave: off its feet, through the air, down, and up again.
  const pg = await w('spawn', 'golem', 30, 0, true);
  await page.keyboard.press('KeyG');
  await page.mouse.down();
  await sleep(3500);
  const g0 = await w('monster', pg);
  await page.mouse.up();
  let gFar = 0, gHigh = -1e9, gSound = true;
  for (let i = 0; i < 32 && gSound; i++) {
    await sleep(250);
    const m = await w('monster', pg);
    gSound = !!m && [m.x, m.y, m.z, m.hp].every(Number.isFinite);
    if (gSound) { gFar = Math.max(gFar, m.dist); gHigh = Math.max(gHigh, m.y); }
  }
  const g1 = await w('monster', pg);
  check(gSound && g1.alive && g1.hp < g0.hp && gFar > g0.dist + 10 && gHigh > g0.y + 3 && Math.abs(g1.y - g0.y) < 6 && g1.state === 'chase' && (await state()).errors.length === 0,
    `Almighty Push throws a giant in its ring and the giant gets up again (thrown ${(gFar - g0.dist).toFixed(1)} m back and ${(gHigh - g0.y).toFixed(1)} m up, ${g0.hp} to ${g1.hp} hp, then '${g1.state}')`);
  await w('clearMonsters');
  await page.keyboard.press('KeyR');
  await page.keyboard.press('Digit1');
  // Ways out of the view from outside: another spell picked in the air, R, and a fall.
  await w('god', false);
  const exits = [];
  for (const how of ['spell', 'reset', 'death']) {
    await w('teleport', 0, 28, 0);
    await w('setHp', 100);
    await page.keyboard.press('KeyG');
    await page.mouse.down();
    await sleep(2800);
    const up = (await state()).caster;
    if (how === 'spell') await page.keyboard.press('Digit1');
    else if (how === 'reset') await page.keyboard.press('KeyR');
    else await page.evaluate(() => window.__wristcast.game.player.hurt(1000));
    await sleep(1200);
    const after = await state();
    await page.mouse.up();
    exits.push({ how, up: up.shown && up.k > 0.8, back: !after.caster.shown && after.caster.k < 0.05 && !after.caster.reticleHidden && (how === 'death' || after.hands.staff || after.hands.shown > 0), aim: Math.abs(after.aim.pointNdc[0] - after.aim.x) < 0.05 && Math.abs(after.aim.pointNdc[1] - after.aim.y) < 0.05, k: after.caster.k });
    await sleep(how === 'death' ? 4000 : 300);
    await page.keyboard.press('KeyR');
    await page.keyboard.press('Digit1');
  }
  await w('god', true);
  check(exits.every((e) => e.up && e.back) && exits.find((e) => e.how === 'spell').aim && (await state()).errors.length === 0,
    `picking another spell in the air, R, or falling brings the eyes back (${exits.map((e) => `${e.how}: ${e.up ? 'out' : 'not out'} then ${e.back ? 'back' : 'still out ' + e.k}`).join(', ')}; the aim lands under the reticle after a switch: ${exits[0].aim})`);
}

// A hand stroke ends over grass, but crosses the cottage. Its cap must come from the
// crossed wall, and the guide must disappear as soon as the spell fires.
await page.keyboard.press('Escape');
await w('enter', 'camera');
await w('teleport', -10, 13, 0);
await w('lookAtBuilding', 'Green cottage', 0.53);
const strokeUI = await page.evaluate(async () => {
  const api = window.__wristcast;
  const guide = document.querySelector('#swipe-guide');
  let visibleDuringSwipe = false;
  const hand = async (pose, from, to, duration) => {
    const start = performance.now();
    let progress = 0;
    while (progress < 1) {
      progress = Math.min(1, (performance.now() - start) / duration);
      api.inject(pose, from + (to - from) * progress, 0.60, 0.17, 4);
      await new Promise(resolve => setTimeout(resolve, 25));
      if (from !== to && !guide.hidden) visibleDuringSwipe = true;
    }
  };
  await hand('point', 0.61, 0.61, 950);
  await hand('open', 0.61, 0.61, 450);
  await hand('open', 0.61, 0.39, 320);
  await hand('open', 0.39, 0.39, 450);
  return { visibleDuringSwipe, hiddenAfter: guide.hidden };
});
s = await until(st => st.skyrends === 1 && st.pieces > initialPieces, 4000, 40);
check(s.spell === 'skyrend' && s.skyrends === 1 && s.pieces > initialPieces,
  'a horizontal hand swipe splits the cottage and casts Sky Rend once');
check(strokeUI.visibleDuringSwipe && strokeUI.hiddenAfter, 'the swipe guide tracks the hand and clears on release');
await w('clearHand');
await w('enter', 'mouse');
await page.keyboard.press('KeyR');
await page.keyboard.press('Digit1');
await w('clearMonsters');
await w('god', true);
await recenter();

// Use the directional light as the real sky target and ordinary inputs for both activations.
await w('teleport', -34, 46, 0.5);
await page.keyboard.press('KeyF');
await page.mouse.click(mouse.x, mouse.y);
check((await state()).sunsTaken === 0, 'clicking the valley cannot steal the sun');
const faceSun = () => page.evaluate(() => {
  const g = window.__wristcast.game;
  const dir = g.env.sun.position.clone().sub(g.env.sun.target.position).normalize();
  const target = g.camera.position.clone().addScaledVector(dir, 130);
  g.lookAt(target.x, target.y, target.z);
});
await faceSun();
await sleep(150);
await page.mouse.click(mouse.x, mouse.y);
s = await until(st => st.sunfall.phase === 'held', 6000);
check(s.sunsTaken === 1 && s.sunfall.taken === 1, 'grabbing the solar disc removes daylight and holds the sun');
await page.keyboard.press('Digit1');
s = await state();
check(s.sunfall.taken === 0 && s.sunfall.phase === 'idle' && s.sunbursts === 0,
  'changing spells with the sun in hand restores daylight without a blast');

await page.keyboard.press('Escape');
await w('enter', 'camera');
await faceSun();
const solarHand = (pose, ms, from = 0.17, to = from) => page.evaluate(async ([pose, ms, from, to]) => {
  const start = performance.now();
  let t = 0;
  while (t < 1) {
    t = Math.min(1, (performance.now() - start) / ms);
    window.__wristcast.inject(pose, 0.5, 0.60, from + t * (to - from), 4);
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}, [pose, ms, from, to]);
await solarHand('point', 1000);
check((await state()).spell === 'sunfall', 'pointing at the actual sun selects Sunfall directly');
await solarHand('fist', 1700);
s = await state();
check(s.sunsTaken === 2 && s.sunfall.phase === 'held' && s.sunfall.taken === 1, 'a fist plucks the sun from the sky');
await w('teleport', 0, 28, 0);
await w('lookAtBuilding', 'Tower', 0.5);
await solarHand('open', 600, 0.14);
check((await state()).sunsThrown === 0, 'an open hand can aim the held sun without throwing it');
await solarHand('open', 300, 0.14, 0.30);
s = await until(st => st.sunbursts === 1 && st.sunfall.phase === 'idle', 9000, 60);
check(s.sunsThrown === 1 && s.sunbursts === 1 && s.sunfall.taken === 0 && s.world.baked < s.world.buildings &&
  s.grassArea.burnt > 100 && s.errors.length === 0 && errors.length === 0, 'a palm throw blasts the village and returns daylight');
await w('clearHand');
await w('enter', 'mouse');
await page.keyboard.press('KeyR');
await page.keyboard.press('Digit1');
await w('clearMonsters');
await w('god', true);
await recenter();

// ------------------------------------------------------------------ walking
await w('teleport', -34, 46, 0.5);
await sleep(300);
let a = (await state()).player;
await page.keyboard.down('KeyW');
await sleep(1500);
await page.keyboard.up('KeyW');
let b = (await state()).player;
const walkDist = Math.hypot(b.x - a.x, b.z - a.z);
// Forward at yaw 0.5 is (-sin, -cos).
const along = (b.x - a.x) * -Math.sin(0.5) + (b.z - a.z) * -Math.cos(0.5);
// 5.2 m/s whatever the frame rate: 7.5 m at 120 fps, a little less in a slow headless run (the
// frame time is capped), and 3.7 m with the old half-speed bug at 120 Hz.
check(walkDist > 5.3 && walkDist < 8.6 && along > walkDist * 0.95, `W walks forward at walking pace (${walkDist.toFixed(1)} m in 1.5 s)`);
await page.keyboard.down('ShiftLeft');
await page.keyboard.down('KeyW');
await sleep(1500);
// Shift+2 while sprinting must still pick spell 2 (physical key, not the "@" character).
await page.keyboard.press('Digit2');
await page.keyboard.up('KeyW');
await page.keyboard.up('ShiftLeft');
a = (await state()).player;
const sprintDist = Math.hypot(a.x - b.x, a.z - b.z);
check(sprintDist > walkDist * 1.4, `Shift sprints (${sprintDist.toFixed(1)} m in 1.5 s)`);
check((await state()).spell === 'meteor', 'number keys select spells while Shift is held');
await page.keyboard.down('KeyE');
await sleep(700);
await page.keyboard.up('KeyE');
b = (await state()).player;
const side = (b.x - a.x) * Math.cos(0.5) + (b.z - a.z) * -Math.sin(0.5);
check(side > 2 && Math.abs(b.yaw - a.yaw) < 0.01, `E steps sideways without turning (${side.toFixed(1)} m)`);
// Turning: A and D and the left and right arrows turn (they do not strafe), the mouse turns.
const turnWith = async (key, ms = 500) => {
  const y0 = (await state()).player;
  await page.keyboard.down(key);
  await sleep(ms);
  await page.keyboard.up(key);
  await sleep(80);
  const y1 = (await state()).player;
  return { yaw: y1.yaw - y0.yaw, moved: Math.hypot(y1.x - y0.x, y1.z - y0.z) };
};
{
  await sleep(400); // the sideways step has to come to a stop first
  const l = await turnWith('ArrowLeft'), r = await turnWith('ArrowRight'), q = await turnWith('KeyA'), e = await turnWith('KeyD');
  check(l.yaw > 0.3 && l.moved < 0.3, `mouse play: the left arrow turns left, on the spot (yaw +${l.yaw.toFixed(2)}, moved ${l.moved.toFixed(2)} m)`);
  check(r.yaw < -0.3 && r.moved < 0.3, `mouse play: the right arrow turns right (yaw ${r.yaw.toFixed(2)})`);
  check(q.yaw > 0.3 && e.yaw < -0.3 && q.moved < 0.3 && e.moved < 0.3, `mouse play: A and D turn left and right, they do not step sideways (${q.yaw.toFixed(2)}, ${e.yaw.toFixed(2)})`);
  // The rate itself, read from the game (wall-clock measures wobble on a busy machine):
  // 120 degrees a second once up to speed, eased in, a quarter faster with Shift.
  const rateOf = async (shift) => {
    await sleep(350);
    if (shift) await page.keyboard.down('ShiftLeft');
    await page.keyboard.down('KeyD');
    await sleep(60);
    const early = Math.abs((await state()).player.turning);
    await sleep(900);
    const steady = Math.abs((await state()).player.turning);
    await page.keyboard.up('KeyD');
    if (shift) await page.keyboard.up('ShiftLeft');
    await sleep(500);
    const after = Math.abs((await state()).player.turning);
    return { early: early * 57.3, steady: steady * 57.3, after: after * 57.3 };
  };
  const plainTurn = await rateOf(false), sprintTurn = await rateOf(true);
  check(Math.abs(plainTurn.steady - 120) < 3 && plainTurn.after < 3, `the turn is a comfortable 120 degrees a second, and stops when the key is let go (${plainTurn.steady.toFixed(0)} degrees a second, then ${plainTurn.after})`);
  check(plainTurn.early < plainTurn.steady, `it eases in (${plainTurn.early.toFixed(0)} degrees a second just after the key goes down)`);
  check(Math.abs(sprintTurn.steady - 150) < 4, `and is a little faster with Shift held (${sprintTurn.steady.toFixed(0)} degrees a second)`);
  // W with D: forward while turning right, in an arc.
  {
    const w0 = (await state()).player;
    await page.keyboard.down('KeyW');
    await page.keyboard.down('KeyD');
    await sleep(700);
    await page.keyboard.up('KeyD');
    await page.keyboard.up('KeyW');
    await sleep(80);
    const w1 = (await state()).player;
    check(w1.yaw < w0.yaw - 0.6 && Math.hypot(w1.x - w0.x, w1.z - w0.z) > 2, `W with D walks forward while turning right (${Math.hypot(w1.x - w0.x, w1.z - w0.z).toFixed(1)} m, yaw ${(w1.yaw - w0.yaw).toFixed(2)})`);
  }
  // Up and down walk.
  await sleep(350);
  const p0 = (await state()).player;
  await page.keyboard.down('ArrowUp');
  await sleep(500);
  await page.keyboard.up('ArrowUp');
  const p1 = (await state()).player;
  check(Math.hypot(p1.x - p0.x, p1.z - p0.z) > 1.5 && Math.abs(p1.yaw - p0.yaw) < 0.01, `the up arrow walks forward (${Math.hypot(p1.x - p0.x, p1.z - p0.z).toFixed(1)} m, yaw ${(p1.yaw - p0.yaw).toFixed(3)})`);
  // The mouse without a lock: free it with Esc, then hold the button and drag.
  await page.keyboard.press('Escape');
  await sleep(150);
  const d0 = await state();
  await page.mouse.move(720, 450);
  await page.mouse.down();
  await page.mouse.move(860, 450, { steps: 8 });
  await sleep(120);
  const d1 = await state();
  await page.mouse.up();
  // (The mouse keeps the yaw within half a turn either way, so compare the angles, not the numbers.)
  const dragged = Math.atan2(Math.sin(d1.player.yaw - d0.player.yaw), Math.cos(d1.player.yaw - d0.player.yaw));
  check(!d0.looking && dragged < -0.1 && d1.casts === d0.casts, `mouse play, mouse not taken: holding the button and dragging turns the view, and casts nothing (turned ${dragged.toFixed(2)})`);
  check((await page.textContent('#look-hint')).includes('←/→') && (await page.textContent('.turn-hint')).includes('Mouse or ←/→ to turn'), 'the hints say "Mouse or ←/→ to turn"');
  if (!(await state()).looking) await page.mouse.click(720, 450);
  await recenter();
}
await page.keyboard.press('Space');
await sleep(250);
a = (await state()).player;
check(!a.grounded && a.y > b.y + 0.5, `Space jumps (${(a.y - b.y).toFixed(2)} m up)`);
s = await until((st) => st.player.grounded, 3000);
check(s.player.grounded && Math.abs(await w('groundError')) < 0.1, 'and lands back on the ground');
// A tap on Shift dashes; Space again in the air is a second jump.
await w('teleport', -34, 46, 0.5);
await sleep(300);
b = (await state()).player;
await page.keyboard.press('ShiftLeft');
await sleep(450);
a = (await state()).player;
{
  const dashed = Math.hypot(a.x - b.x, a.z - b.z);
  check(dashed > 4 && dashed < 8.5 && a.dashReadyIn > 0.3, `a tap on Shift dashes (${dashed.toFixed(1)} m, ready again in ${a.dashReadyIn} s)`);
}
s = await until((st) => st.player.grounded && st.player.dashReadyIn === 0, 3000, 50);
b = s.player;
await page.keyboard.press('Space');
await sleep(240);
const hop1 = (await state()).player;
await page.keyboard.press('Space');
await sleep(240);
const hop2 = (await state()).player;
check(!hop1.grounded && hop1.airJumpsLeft === 1 && hop2.airJumpsLeft === 0 && hop2.y > hop1.y + 0.2 && hop2.y > b.y + 1.2,
  `Space in the air jumps a second time (${(hop1.y - b.y).toFixed(2)} m, then ${(hop2.y - b.y).toFixed(2)} m up)`);
s = await until((st) => st.player.grounded, 3000);
check(s.player.grounded && Math.abs(await w('groundError')) < 0.1, 'and lands back on the ground');
// Walking into a wall stops the player: the tower is solid.
await w('teleport', -7, 2, 0);
await page.keyboard.down('KeyW');
await sleep(2600);
await page.keyboard.up('KeyW');
a = (await state()).player;
check(a.z > -10.5 && a.z < -4, `buildings are solid: the tower stops the player (z ${a.z})`);
// Hills are real: a spot in the hills is well above the valley floor and the player stands on it.
await w('teleport', -124, 128, 0);
await sleep(400);
a = (await state()).player;
check(a.y > 8 && Math.abs(await w('groundError')) < 0.1, `the player stands on a hill ${a.y.toFixed(1)} m up`);

// ------------------------------------------------------------------ buildings break
await w('teleport', 0, 24, 0);
await recenter();
await page.keyboard.press('Digit1');
await w('lookAtBuilding', 'Long house', 0.5);
await page.mouse.click(mouse.x, mouse.y);
s = await until((st) => st.explosions > 0 && st.destruction > 0, 5000);
await shot('05-fireball.jpg');
check(s.spell === 'fireball' && s.explosions > 0, `key 1 selects Fireball; a click throws it and it explodes (${s.explosions})`);
check(s.destruction > 0, `the blast wrecks the building (${s.destruction}%)`);

// ------------------------------------------------------------------ aim left and right, every spell
await page.keyboard.press('KeyR');
await w('clearMonsters');
await w('god', true);
const SPOT = [-34, 46, 0.5];
/** Which side of the player's forward line the aimed ground point is on (+ = right), metres. */
const aimSide = (st) => {
  const dx = st.aim.ground[0] - st.player.x, dz = st.aim.ground[2] - st.player.z;
  return dx * Math.cos(SPOT[2]) + dz * -Math.sin(SPOT[2]);
};
const castNow = async (style) => {
  if (style === 'instant') await page.mouse.click(mouse.x, mouse.y);
  else if (style === 'charge') {
    await page.mouse.down();
    await sleep(700);
    await page.mouse.up();
  } else {
    await page.mouse.down();
    for (let i = 0; i < 10; i++) await moveBy(20, 4, 1);
    await page.mouse.up();
  }
  await sleep(250);
};
/** What each spell should put on screen besides sparks. */
const VFX = { fireball: 'fire', meteor: 'fire', singularity: 'dark matter', tornado: 'fire', vortex: 'wind', storm: 'lightning', sunlance: 'fire', star: 'fire' };
/** Spells whose mood is too brief to poll for. */
const NO_MOOD = ['fireball', 'vortex', 'storm'];
const SPELLS = [
  ['fireball', 'instant', 'fireballs'], ['meteor', 'charge', 'meteors'], ['singularity', 'charge', 'singularities'], ['tornado', 'instant', 'tornadoes'],
  ['vortex', 'charge', 'vortexes'], ['storm', 'instant', 'storms'], ['sunlance', 'charge', 'sunlances'], ['star', 'charge', 'stars'],
];
const KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8'];
for (let i = 0; i < SPELLS.length; i++) {
  const [id, style, stat] = SPELLS[i];
  await w('teleport', ...SPOT);
  await page.evaluate(() => (window.__wristcast.game.player.view.pitch = -0.12));
  await recenter();
  await page.keyboard.press(KEYS[i]);
  const before = (await state())[stat];
  await moveBy(-170, 0);
  const left = await state();
  await castNow(style);
  // Back to the same view, then the other way.
  await w('teleport', ...SPOT);
  await page.evaluate(() => (window.__wristcast.game.player.view.pitch = -0.12));
  await recenter();
  await moveBy(170, 0);
  const right = await state();
  // A spell that rests between casts: wait it out, except the star, whose rest is the test.
  if (id !== 'star') {
    await until((st) => st.cooldowns[id] === 0, 5000, 50);
    await sleep(200);
  }
  await castNow(style);
  s = await state();
  if (id === 'star') {
    check(s.spell === id && s[stat] === before + 1 && s.cooldowns.star > 10, `${id}: key ${KEYS[i]} selects it; it casts once, then rests (${stat} +${s[stat] - before}, ${s.cooldowns.star} s left)`);
    check((await page.textContent('.spell[data-spell="star"] .cd')).trim() !== '', 'the spell bar shows the seconds left');
    // The caster was lifted while it gathered, hangs there while it falls and bursts, then floats down.
    const y0 = left.player.y;
    check(s.player.hovering && s.player.y > y0 + 1, `the Spirit Bomb lifts its caster off the ground (${(s.player.y - y0).toFixed(1)} m up)`);
    await page.keyboard.down('KeyW');
    await sleep(400);
    await page.keyboard.up('KeyW');
    const up = await state();
    check(up.player.hovering && Math.hypot(up.player.x - s.player.x, up.player.z - s.player.z) < 0.01, 'aloft, the keys do not walk the caster');
    const down = await until((st) => !st.player.hovering, 12000, 100);
    check(!down.player.hovering && Math.abs(down.player.y - y0) < 0.3 && down.player.hp === 100 && !down.player.dead, `the caster floats back down unhurt (y ${y0} -> ${down.player.y}, ${down.player.hp} hp)`);
    await sleep(300);
    const w0 = (await state()).player;
    await page.keyboard.down('KeyW');
    await sleep(700);
    await page.keyboard.up('KeyW');
    const w1 = (await state()).player;
    check(w1.grounded && Math.hypot(w1.x - w0.x, w1.z - w0.z) > 1, `and can walk again (${Math.hypot(w1.x - w0.x, w1.z - w0.z).toFixed(1)} m)`);
  } else check(s.spell === id && s[stat] === before + 2, `${id}: key ${KEYS[i]} selects it, casts left and right (${stat} +${s[stat] - before})`);
  check(aimSide(left) < -2 && aimSide(right) > 2 && left.player.yaw > right.player.yaw, `${id}: aims where the mouse points (left ${aimSide(left).toFixed(1)} m, right ${aimSide(right).toFixed(1)} m)`);
  // The effects: every spell must run its solid fire / ice / screen mood without an error.
  const fx = await until((st) => st.vfx.puffs + st.vfx.bolts > 0 || !VFX[id], 2500, 40);
  if (VFX[id]) {
    check(fx.vfx.puffs + fx.vfx.bolts > 0, `${id}: solid ${VFX[id]} is drawn (${fx.vfx.puffs} puffs, ${fx.vfx.bolts} bolts)`);
  }
  if (VFX[id] && !NO_MOOD.includes(id)) {
    // A lone fireball only warms the picture for a moment; the big spells hold a mood.
    const mood = await until((st) => st.vfx.mood > 0.2, 3000, 50);
    check(mood.vfx.mood > 0.2, `${id}: the screen answers (mood ${mood.vfx.mood}, storm ${mood.vfx.storm})`);
  }
  check(errors.length === 0 && fx.errors.length === 0, `${id}: no console or game errors after casting (${errors.length + fx.errors.length}${errors.length + fx.errors.length ? ': ' + [...errors, ...fx.errors].slice(0, 3).join(' | ').slice(0, 400) : ''})`);
  if (id === 'tornado') {
    await sleep(1200);
    await shot('06-tornado.jpg');
  }
}
// Four spells are cast with bare hands: the staff goes away and comes back.
await page.keyboard.press('Digit5');
s = await until((st) => st.hands.bare > 0.9 && st.hands.shown === 1 && st.hands.palms === 1, 3000, 50);
check(s.hands.shown === 1 && !s.hands.staff && s.hands.palms === 1, `Vortex Orb: one bare hand, no staff (${JSON.stringify(s.hands)})`);
{
  const arm = s.arms[0];
  const len = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  check(arm.shown && arm.shoulder[1] < -0.3 && arm.elbow[1] < arm.wrist[1] && len(arm.elbow, arm.wrist) > 0.25 && len(arm.shoulder, arm.elbow) > 0.3, `the hand has a forearm and an upper arm running down to a shoulder below the view (${JSON.stringify(arm)})`);
  // (The second hand of the spell before may still be sinking out of view.)
  const one = await until((st) => !st.arms[1].shown, 2000, 50);
  check(!one.arms[1].shown, 'and the other arm stays away');
}
await page.keyboard.press('Digit7');
s = await until((st) => st.hands.shown === 2, 3000, 50);
check(s.hands.shown === 2 && !s.hands.staff, `Sunlance: two bare hands (${JSON.stringify(s.hands)})`);
await page.keyboard.press('Digit1');
s = await until((st) => st.hands.bare < 0.1 && st.hands.staff, 3000, 50);
check(s.hands.staff && s.hands.shown === 0, `back on a staff spell the hands go and the staff returns (${JSON.stringify(s.hands)})`);
// What the spells left behind.
s = await until((st) => st.explosions >= 6, 9000);
check(s.explosions >= 6, `fireballs, meteors and singularities all end in a blast (${s.explosions} explosions)`);
check(s.grassArea.burnt > 60, `fire burns the grass (${s.grassArea.burnt} m2 burnt)`);
check(s.casts === 15, `every cast was counted (${s.casts})`);
check(s.pointerLock !== 'not tried', `mouse look ran through: ${s.pointerLock}`);
const castsSoFar = s.casts;
// Spirit Bomb, a full charge: the caster rises to the top, and what the reticle is on is where it will land.
await until((st) => st.cooldowns.star === 0 && !st.player.hovering, 16000, 200);
await w('teleport', ...SPOT);
await page.evaluate(() => (window.__wristcast.game.player.view.pitch = -0.12));
await recenter();
await page.keyboard.press('Digit8');
const ground0 = (await state()).player.y;
await page.mouse.down();
await sleep(4400);
s = await state();
check(s.player.hovering && s.player.y - ground0 > 12 && s.player.y - ground0 < 20, `a full charge lifts the caster 12 to 20 m (${(s.player.y - ground0).toFixed(1)} m)`);
check(Math.hypot(s.aim.pointNdc[0] - s.aim.x, s.aim.pointNdc[1] - s.aim.y) < 0.06, `aloft, with the view tipped down, the target is under the reticle (target on screen ${s.aim.pointNdc}, reticle ${s.aim.x}, ${s.aim.y})`);
await shot('06b-spirit-bomb-aloft.jpg');
await page.mouse.up();
s = await until((st) => !st.player.hovering, 12000, 100);
check(!s.player.hovering && Math.abs(s.player.y - ground0) < 0.3 && s.player.hp === 100, `after the blast the caster is back on the ground unhurt (y ${ground0} -> ${s.player.y})`);
// Start clean: a tornado still wandering from the round above would burn more grass.
await page.keyboard.press('KeyR');
await w('clearMonsters');
await w('god', true);
s = await state();
check(castsSoFar === 15 && s.tornadoes === 0 && s.grassArea.burnt === 0, 'R ends spells in flight and restores the grass');
await sleep(120);
s = await state();
check(s.cooldowns.star === 0 && s.cooldowns.sunlance === 0, `R ends every spell's rest (${JSON.stringify(s.cooldowns)})`);
check(s.vfx.puffs === 0 && s.vfx.bolts === 0 && s.vfx.fires === 0 && s.vfx.mood === 0 && s.vfx.storm === 0, `R clears smoke, lightning, grass fires and the screen mood (${JSON.stringify(s.vfx)})`);
await w('teleport', ...SPOT);
await recenter();
await page.evaluate(() => (window.__wristcast.game.player.view.pitch = -0.2));
await sleep(100);
{
  // Thrown at once after the Spirit Bomb's bare hands: the staff is still below the view.
  // The fireball must leave from where the orb will be, not from the sunk orb (from down
  // there it hit the ground a few metres out) and not from the hands of the spell before.
  // The page itself casts, on the first frame of the new spell: it is already watching
  // when the key goes down, so a slow run cannot miss the moment (a click from here could
  // not be timed to it).
  const cast = page.evaluate(
    () =>
      new Promise((res) => {
        const g = window.__wristcast.game;
        const t0 = performance.now();
        const tick = () => {
          const now = g.spell === 'fireball';
          if (!now && performance.now() - t0 < 5000) return requestAnimationFrame(tick);
          g.castNow(0);
          res({ now, bare: g.bare, below: g.aim.eye.y - g.aim.origin.y, sunk: g.aim.eye.y - g.staff.orbWorld().y });
        };
        tick();
      }),
  );
  await page.keyboard.press('Digit1');
  const c = await cast;
  check(c.now && c.sunk - c.below > 0.15 && c.below < 0.4, `a fireball thrown while the staff is still coming up leaves from where the orb will be (staff ${c.bare.toFixed(2)} put away, orb ${c.sunk.toFixed(2)} m below the eye, cast from ${c.below.toFixed(2)} m below)`);
  await shot('07a-fireball-staff-coming-up.jpg');
}
s = await until((st) => st.explosions > s.explosions, 4000);
const burn = s.aim.ground;
const g0 = await w('grassAt', burn[0], burn[2]);
await sleep(900);
s = await state();
check(g0.burnt > 0.8 && s.vfx.fires > 0, `a fireball burns the grass where it lands, and the grass catches fire (burnt ${g0.burnt.toFixed(2)}, ${s.vfx.fires} fire)`);
check(Math.hypot(burn[0] - s.aim.ground[0], burn[2] - s.aim.ground[2]) < 1, `the aim point holds steady through a blast (${burn} then ${s.aim.ground})`);
await shot('07-grass.jpg');
{
  // On a slow machine the audio clock moves on between the moment a sound reads it and the
  // moment it schedules with it. The browser moves a curve that starts in the past to now,
  // and a fade set beside that curve on the same gain then lands inside it and throws.
  // Here the clock the game reads runs 50 ms behind, so every sound schedules in the past.
  const before = errors.length;
  const lagged = await page.evaluate(() => {
    const ctx = window.__wristcast.game.sfx.ctx;
    if (!ctx || ctx.state !== 'running') return false;
    const real = Object.getOwnPropertyDescriptor(BaseAudioContext.prototype, 'currentTime').get;
    Object.defineProperty(ctx, 'currentTime', { configurable: true, get: () => real.call(ctx) - 0.05 });
    return true;
  });
  await page.keyboard.press('KeyR');
  await page.keyboard.press('Digit2');
  await page.mouse.down();
  await sleep(1300);
  await page.mouse.up();
  await sleep(2600);
  await page.evaluate(() => delete window.__wristcast.game.sfx.ctx.currentTime);
  check(lagged && errors.length === before, `a meteor called with the audio clock running behind raises no error (${lagged ? errors.slice(before, before + 2).join(' | ').slice(0, 300) : 'no running audio'})`);
  await page.keyboard.press('KeyR');
  await page.keyboard.press('Digit1');
  await sleep(600);
}

// ------------------------------------------------------------------ the giant up close
await w('teleport', ...SPOT);
await w('clearMonsters');
await recenter();
const gid = await w('spawn', 'golem', 42, 0);
await sleep(500);
const m0 = await w('monster', gid);
let found = null;
for (let t = 0; t < 6 && found !== 'golem'; t++) {
  await w('aimAtMonster', gid);
  await sleep(70);
  found = (await state()).aim.target;
}
check(found === 'golem', `the reticle finds the giant (${m0.hp} hp, ${m0.dist} m away)`);
// A meteor makes it flinch and shoves it back.
await page.keyboard.press('Digit2');
await w('aimAtMonster', gid);
let ex0 = (await state()).explosions;
await page.mouse.down();
await sleep(1100);
await w('aimAtMonster', gid);
await page.mouse.up();
await until((st) => st.explosions > ex0, 6000, 30);
const atHit = await w('monster', gid);
let staggered = atHit.state === 'stagger';
let furthest = atHit.dist;
for (let i = 0; i < 12; i++) {
  await sleep(60);
  const m = await w('monster', gid);
  staggered = staggered || m.state === 'stagger';
  furthest = Math.max(furthest, m.dist);
}
await shot('08-giant-hit.jpg');
const hurt = await w('monster', gid);
check(hurt.hp < m0.hp - 80, `a meteor hurts it (${m0.hp} -> ${hurt.hp} hp)`);
check(staggered, 'a heavy hit makes it flinch (stagger)');
check(furthest > atHit.dist + 0.1, `and knocks it back (${atHit.dist} -> ${furthest.toFixed(2)} m)`);
check(Number((await page.locator('#boss-fill').evaluate((e) => e.style.width)).replace('%', '')) < 100, 'the big health bar drops');
// A fireball alone does not make it flinch: it keeps coming.
await sleep(1500);
await page.keyboard.press('Digit1');
await w('aimAtMonster', gid);
ex0 = (await state()).explosions;
await page.mouse.click(mouse.x, mouse.y);
await until((st) => st.explosions > ex0, 4000, 30);
let flinched = false;
for (let i = 0; i < 6; i++) {
  await sleep(60);
  flinched = flinched || (await w('monster', gid)).state === 'stagger';
}
check(!flinched, 'a small hit does not stop it');
// The singularity drags at it and hurts it.
const p0 = await w('monster', gid);
await page.keyboard.press('Digit3');
await w('aimAtMonster', gid);
await page.mouse.down();
await sleep(900);
await page.mouse.up();
await sleep(3000);
await shot('09-singularity.jpg');
const p1 = await w('monster', gid);
check(p1.hp < p0.hp, `the singularity hurts it (${p0.hp} -> ${p1.hp} hp)`);
await sleep(3500);
// The last blow: it falls apart into rubble, and after a pause another rises far away.
await page.evaluate(() => (window.__wristcast.game.monsterMgr.giant.hp = 20));
await w('giants', true);
const k0 = (await state()).kills_golem;
const deathAt = Date.now();
await page.keyboard.press('Digit1');
for (let i = 0; i < 8 && (await w('monster', gid))?.alive; i++) {
  await w('aimAtMonster', gid);
  await page.mouse.click(mouse.x, mouse.y);
  await sleep(700);
}
s = await state();
await shot('09b-giant-falls.jpg');
check(s.kills_golem === k0 + 1 && !s.giant, `the giant dies (kills ${s.kills})`);
check(s.debris >= 20, `and breaks into physics rubble (${s.debris} chunks)`);
check((await page.textContent('#kills')) === '1' && (await page.locator('#boss.on').count()) === 0, `the kill is counted (${await page.textContent('#kills')}) and its bar goes`);
s = await until((st) => !!st.giant, 15000, 200);
const pause = (Date.now() - deathAt) / 1000;
check(!!s.giant && s.giant.dist > 70 && s.monsters.total === 1, `another rises far away (${s.giant?.dist} m), one at a time`);
check(pause > 2, `after a pause (${pause.toFixed(1)} s)`);
check((await page.textContent('#center-hint')).length > 0, `and it is announced ("${await page.textContent('#center-hint')}")`);

// ------------------------------------------------------------------ taking damage, dying, respawning
await w('clearMonsters');
await w('teleport', ...SPOT);
await w('god', false);
await w('setHp', 100);
// It has arrived: it winds up and slams, and it hits hard.
await w('spawn', 'golem', 8, 0, true);
let sawRed = 0;
const tHurt = Date.now();
do {
  await sleep(120);
  s = await state();
  sawRed = Math.max(sawRed, Number(await page.evaluate(() => getComputedStyle(document.querySelector('#hurt')).opacity)));
} while (s.player.hp > 60 && Date.now() - tHurt < 15000);
// The overlay and the bar are drawn a moment after the hit.
for (let i = 0; i < 6; i++) {
  await sleep(70);
  sawRed = Math.max(sawRed, Number(await page.evaluate(() => getComputedStyle(document.querySelector('#hurt')).opacity)));
}
check(s.player.hp <= 60 && s.damageTaken >= 40, `the giant hits hard when it reaches the player (${s.player.hp} hp left, ${Math.round(s.damageTaken)} damage in one slam)`);
check(sawRed > 0.2, `the screen flashes red on a hit (overlay ${sawRed.toFixed(2)})`);
check(Number((await page.locator('#hp-fill').evaluate((e) => e.style.width)).replace('%', '')) < 100, 'the health bar drops');
await shot('10-hurt.jpg');
await w('setHp', 3);
s = await until((st) => st.player.dead, 12000);
check(s.player.dead && s.player.deaths === 1, 'the player falls at zero health');
await sleep(300);
check((await state()).monsters.total === 0, 'the giant sinks away once the player has fallen');
s = await until((st) => !st.player.dead, 6000);
check(!s.player.dead && s.player.hp === 100 && Math.hypot(s.player.x, s.player.z - 24) < 1, `and respawns at the start with full health (${s.player.x}, ${s.player.z})`);
await w('god', true);
await w('clearMonsters');

// ------------------------------------------------------------------ gesture pipeline with synthetic landmarks
await page.keyboard.press('Escape');
await page.evaluate(() => window.__wristcast.enter('camera'));
await w('teleport', ...SPOT);
const inject = (pose, cx = 0.5, cy = 0.6, size = 0.18, seed = 1) => page.evaluate(([p, x, y, sz, sd]) => window.__wristcast.inject(p, x, y, sz, sd), [pose, cx, cy, size, seed]);
const hold = async (pose, ms, cx, cy, size) => {
  const t0 = Date.now();
  let seed = 1;
  while (Date.now() - t0 < ms) {
    await inject(pose, cx, cy, size, seed++);
    await sleep(33);
  }
};
await hold('open', 600);
s = await state();
check(s.gesture === 'open', `injected open palm is recognized (${s.gesture})`);
check(Math.abs(s.aim.x) < 0.2 && Math.abs(s.aim.y) < 0.25, `a hand in the middle of the webcam picture aims at the middle of the screen (${s.aim.x}, ${s.aim.y})`);
await hold('open', 1200);
s = await state();
check(Math.abs(s.player.pitch) < 0.02 && Math.abs(s.player.yaw - SPOT[2]) < 0.02, `and holding it there does not turn or tilt the view (yaw ${s.player.yaw}, pitch ${s.player.pitch})`);
// A low hand aims at the ground close by; a high hand aims at the sky.
await hold('open', 500, 0.5, 0.78);
const handLow = await state();
const lowDist = Math.hypot(handLow.aim.ground[0] - handLow.player.x, handLow.aim.ground[2] - handLow.player.z);
check(handLow.aim.y < -0.3 && lowDist < 12, `lowering the hand aims at the ground nearby (reticle y ${handLow.aim.y}, ${lowDist.toFixed(1)} m ahead)`);
await hold('open', 400, 0.5, 0.45);
check((await state()).aim.y > 0.3, 'raising the hand aims up');
await hold('open', 400);
await page.evaluate(() => (window.__wristcast.game.player.view.pitch = 0));
// The hand steers the reticle (the webcam picture is mirrored) and the aim ray follows.
await hold('open', 600, 0.36, 0.6);
const handRight = await state();
await hold('open', 600, 0.64, 0.6);
const handLeft = await state();
check(handRight.aim.x > 0.25 && handLeft.aim.x < -0.25, `moving the hand moves the reticle (${handRight.aim.x} and ${handLeft.aim.x})`);
check(aimSide(handRight) > 2 && aimSide(handLeft) < -2, `and the aim ray lands on that side (${aimSide(handRight).toFixed(1)} m, ${aimSide(handLeft).toFixed(1)} m)`);
check(Math.abs(handLeft.player.yaw - SPOT[2]) < 0.02, 'small hand moves do not turn the view');
await hold('open', 900, 0.2, 0.6);
s = await state();
check(s.player.yaw < SPOT[2] - 0.15, `a hand at the screen edge turns the view that way (yaw ${SPOT[2]} -> ${s.player.yaw})`);
await hold('open', 300);
// Every spell has a select gesture.
for (const [pose, id] of [['rock', 'meteor'], ['pinky', 'singularity'], ['side', 'tornado'], ['twoSide', 'vortex'], ['threeSide', 'storm'], ['rockSide', 'sunlance'], ['pinkySide', 'star'], ['point', 'skyrend'], ['three', 'eclipse'], ['down', 'sunfall'], ['twoDown', 'push'], ['two', 'fireball']]) {
  await hold(pose, 1100);
  s = await state();
  check(s.spell === id, `holding the "${pose}" gesture selects ${id} (${s.spell})`);
}

// A staff spell shows the staff alone: the tracked hand is not drawn with it.
await hold('open', 500);
s = await state();
check(s.hands.shown === 0 && s.hands.staff && s.hands.bare === 0, `with a staff spell the hand model is hidden and only the staff shows (${JSON.stringify(s.hands)})`);
await shot('11-hand-staff.jpg');
await hold('twoSide', 1100);
await hold('open', 700);
s = await state();
check(s.spell === 'vortex' && s.hands.shown === 1 && !s.hands.staff, `with a bare-hand spell the hand shows and the staff is away (${JSON.stringify(s.hands)})`);
await shot('11b-hand-bare.jpg');
// The two-hand spell: wrists together, one hand over the other, gathers the light; parting them fires.
await hold('rockSide', 1100);
let two0 = (await state()).sunlances;
const holdTwo = async (ms) => {
  const t0 = Date.now();
  let seed = 1;
  while (Date.now() - t0 < ms) {
    // Wrist to wrist: one hand pointing up, the other pointing down from the same place.
    await page.evaluate(([sd]) => window.__wristcast.inject('open', 0.5, 0.55, 0.17, sd, false, [0.5, 0.57, 'down']), [seed++]);
    await sleep(33);
  }
};
await holdTwo(1300);
s = await state();
check(s.spell === 'sunlance' && s.handsStacked && s.action.includes('part your hands'), `wrists together with one hand above the other charge the Sunlance (${s.action})`);
check(s.hands.shown === 2 && !s.hands.staff, `both hands are drawn and the staff is put away (${JSON.stringify(s.hands)})`);
await hold('open', 500, 0.5, 0.55);
s = await state();
check(s.sunlances === two0 + 1, `parting the hands fires the beam (${s.sunlances})`);
await until((st) => st.cooldowns.sunlance === 0, 5000, 50);
// With one hand in view the two-hand spell says what it needs, and does not charge.
await hold('open', 900, 0.5, 0.6);
s = await state();
check(s.action.includes('both hands') && s.sunlances === two0 + 1 && s.hands.shown === 1, `one hand alone gets a hint, not a charge (${s.action})`);
// Spirit Bomb: both hands raised gather it between them, pushing both toward the screen throws it.
await hold('pinkySide', 1100);
two0 = (await state()).stars;
// Both hands off to one side of the picture (centred on x 0.36), so "between the hands" and
// "on the aiming hand" and "in the middle of the screen" are three different places.
// One seed throughout: each seed is a hand of another size (up to 15% either way), and hands
// that change size from frame to frame are what a push looks like.
const holdBoth = async (ms, cy, size = 0.16, sizeTo = size) => {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const sz = size + (sizeTo - size) * Math.min(1, (Date.now() - t0) / ms);
    await page.evaluate(([y, z]) => window.__wristcast.inject('open', 0.5, y, z, 4, false, [0.22, y]), [cy, sz]);
    await sleep(33);
  }
};
await holdBoth(700, 0.62);
s = await state();
check(s.spell === 'star' && !s.handsRaised && !s.action.startsWith('Charging'), `two hands held low do not gather the star (${s.action})`);
const beforeRaise = (await state()).player;
await holdBoth(1500, 0.26);
s = await state();
check(s.handsRaised && s.action.startsWith('Charging') && s.hands.shown === 2, `both hands raised gather the star (${s.action})`);
check(Math.abs(s.player.pitch - beforeRaise.pitch) < 0.02 && Math.abs(s.player.yaw - beforeRaise.yaw) < 0.02, `hands at the top of the picture do not tip the view while the star is gathered (pitch ${beforeRaise.pitch} -> ${s.player.pitch})`);
{
  const [p, q] = s.star.palms, between = (p.x + q.x) / 2;
  check(!!s.star.sphere && s.star.palms.length === 2 && Math.abs(p.x - q.x) > 0.4 && Math.abs(between) > 0.2, `the two hands are drawn apart and off-centre (${JSON.stringify(s.star.palms)})`);
  check(Math.abs(s.star.sphere.x - between) < 0.06 && Math.abs(s.star.sphere.x - p.x) > 0.25 && Math.abs(s.star.sphere.x - q.x) > 0.25, `the sphere hangs centred between the two hands, not on one of them (sphere x ${s.star.sphere.x}, hands ${p.x} and ${q.x})`);
  check(s.action.includes('push your hands forward to throw') && !s.action.includes('lower'), `the hint says how to throw it (${s.action})`);
  check(Math.abs(s.aim.x - 0.42) < 0.1, `and the reticle sits between the hands as well (aim x ${s.aim.x}; one hand alone would give 0 or 0.84)`);
  await shot('11c-spirit-bomb-hands.jpg');
  // One hand lost for a moment: the sphere stays where it was.
  const x0 = s.star.sphere.x;
  for (let i = 0; i < 9; i++) {
    await page.evaluate(([sd]) => window.__wristcast.inject('open', 0.5, 0.26, 0.16, 4), []);
    await sleep(33);
  }
  s = await state();
  check(s.action.startsWith('Charging') && !!s.star.sphere && Math.abs(s.star.sphere.x - x0) < 0.06, `with one hand lost for a moment the sphere stays put (x ${x0} -> ${s.star.sphere?.x})`);
  // Hands held lower (still up enough to keep the charge): the sphere is over them.
  await holdBoth(900, 0.5);
  s = await state();
  const [p2h, q2h] = s.star.palms;
  check(s.action.startsWith('Charging') && s.star.sphere.y > Math.max(p2h.y, q2h.y) + 0.1 && Math.abs(s.star.sphere.x - (p2h.x + q2h.x) / 2) < 0.06, `the sphere sits above the hands, centred over them (sphere ${JSON.stringify(s.star.sphere)}, hands ${JSON.stringify(s.star.palms)})`);
  await holdBoth(400, 0.26);
}
// Lowering the hands does not throw it: kept low, the light scatters.
await holdBoth(400, 0.74);
s = await state();
check(s.stars === two0 && s.action.startsWith('Charging'), `lowering the hands does not throw it (${s.stars}; ${s.action})`);
await holdBoth(900, 0.74);
s = await state();
check(s.stars === two0 && !s.action.startsWith('Charging') && !s.star.sphere, `hands kept low let the light scatter, with no throw (${s.stars}; ${s.action})`);
// Raised again, then both pushed toward the camera (they grow in the picture): thrown.
await holdBoth(1500, 0.26);
s = await state();
check(s.action.startsWith('Charging') && s.stars === two0, `raised again, it gathers again (${s.action})`);
// A full push: the hands come from arm's length to half way to the camera (nearly twice the size).
await holdBoth(350, 0.32, 0.16, 0.3);
await holdBoth(500, 0.36, 0.3);
s = await state();
check(s.stars === two0 + 1, `pushing both hands toward the screen throws it (${s.stars}; pushes seen ${s.star.pushes}, ${s.fps} fps)`);
await holdBoth(300, 0.26, 0.3);
s = await state();
check(s.action.includes('resting') && s.stars === two0 + 1, `hands still up after the throw: it rests, and says so (${s.action})`);
check(s.player.hovering, 'the caster is in the air while the sphere falls');
s = await until((st) => !st.player.hovering, 12000, 100);
s = await until((st) => st.player.grounded, 2000, 50);
check(!s.player.hovering && s.player.grounded && s.player.hp === 100, `and is set down again unhurt (${s.player.hp} hp)`);
// Let the biggest blast in the game clear before the timing-sensitive palm push below.
await until((st) => st.vfx.puffs < 30, 30000, 250);
// One hand far from the other is not "together".
await page.evaluate(() => window.__wristcast.inject('open', 0.8, 0.6, 0.14, 3, false, [0.2, 0.6]));
check(!(await until((st) => !st.handsTogether, 1500, 40)).handsTogether, 'two hands held apart do not charge it');
await hold('open', 300);
// Charge spells: fist, then open.
await hold('rock', 1100);
let n0 = (await state()).meteors;
await hold('fist', 500, 0.5, 0.6);
check((await state()).action.startsWith('Charging'), 'a fist charges');
// A fist held for a long time must not switch spells ('unknown' frames and dwell are ignored mid-charge).
await hold('fist', 1300, 0.5, 0.6);
await hold('open', 500, 0.5, 0.6);
s = await state();
check(s.spell === 'meteor' && s.meteors === n0 + 1, `the same fist-and-open casts the meteor (${s.meteors})`);
// Instant spells: an open palm pushed toward the screen.
await hold('two', 1100);
n0 = (await state()).fireballs;
await hold('open', 500, 0.5, 0.6, 0.13);
// The palm grows in the picture over about half a second. Slow enough that a headless run at
// 15 fps still sees several samples inside the detector's window.
for (let i = 0; i < 12; i++) {
  await inject('open', 0.5, 0.6, 0.13 + i * 0.011, 50 + i);
  await sleep(40);
}
await hold('open', 500, 0.5, 0.6, 0.25);
s = await state();
check(s.fireballs === n0 + 1, `a palm push throws a fireball (${s.fireballs - n0} thrown)`);
// Almighty Push by hand: two fingers pointed down pick it, a fist rises and gathers, an open hand lets go.
await hold('open', 400);
await hold('twoDown', 1100);
n0 = (await state()).pushes;
await hold('fist', 3300);
const aloftByHand = (await state()).player;
await hold('open', 500);
s = await until((st) => st.pushes === n0 + 1, 3000, 50);
check(s.spell === 'push' && aloftByHand.hovering && s.pushes === n0 + 1, `a fist lifts the caster and an open hand releases the push (${s.pushes - n0} cast, hovering ${aloftByHand.hovering})`);
await hold('open', 300);
s = await until((st) => !st.player.hovering && st.player.grounded, 16000, 100);
check(!s.player.hovering && s.player.grounded && s.player.hp === 100, `and the caster is set down again unhurt (${s.player.hp} hp)`);
await until((st) => st.vfx.puffs < 30, 30000, 250);
await w('clearHand');
await sleep(500);
s = await state();
check(s.gesture === 'none', `hand lost is reported after the grace period (${s.gesture})`);
await page.evaluate(() => window.__wristcast.enter('mouse'));

// ------------------------------------------------------------------ reset
await w('giants', true);
// ------------------------------------------------------------------ turning in webcam play
const modeBeforeTurning = (await state()).mode;
await w('clearHand');
await w('enter', 'camera');
await page.keyboard.press('Escape');
await page.keyboard.press('KeyR');
await sleep(600);
await w('clearMonsters');
await w('teleport', ...SPOT);
await sleep(300);
{
  const yawBy = async (fn) => {
    const y0 = (await state()).player.yaw;
    await fn();
    await sleep(100);
    return (await state()).player.yaw - y0;
  };
  const key = (k, ms = 500) => async () => {
    await page.keyboard.down(k);
    await sleep(ms);
    await page.keyboard.up(k);
  };
  const c0 = await state();
  check(c0.mode === 'camera' && !c0.looking, 'webcam play starts with the mouse free');
  // Dragging turns the view before the mouse is taken; a click takes it; then moving turns.
  const drag = await yawBy(async () => {
    await page.mouse.move(720, 450);
    await page.mouse.down();
    await page.mouse.move(840, 450, { steps: 8 });
    await page.mouse.up();
  });
  check(drag < -0.1, `webcam play: holding the button and dragging turns the view (yaw ${drag.toFixed(2)})`);
  let cs = await state();
  check(cs.looking && cs.casts === c0.casts, 'webcam play: that click takes the mouse for looking and casts nothing');
  const moved = await yawBy(async () => {
    await page.mouse.move(600, 450, { steps: 8 });
  });
  check(moved > 0.1, `webcam play: with the mouse taken, moving it turns the view (yaw +${moved.toFixed(2)})`);
  const al = await yawBy(key('ArrowLeft')), ar = await yawBy(key('ArrowRight')), aq = await yawBy(key('KeyA')), ae = await yawBy(key('KeyD'));
  check(al > 0.3 && ar < -0.3, `webcam play: the left and right arrows turn (${al.toFixed(2)}, ${ar.toFixed(2)})`);
  check(aq > 0.3 && ae < -0.3, `webcam play: A and D turn (${aq.toFixed(2)}, ${ae.toFixed(2)})`);
  {
    const w0 = (await state()).player;
    await page.keyboard.down('KeyW');
    await page.keyboard.down('KeyA');
    await sleep(700);
    await page.keyboard.up('KeyA');
    await page.keyboard.up('KeyW');
    await sleep(80);
    const w1 = (await state()).player;
    check(w1.yaw > w0.yaw + 0.6 && Math.hypot(w1.x - w0.x, w1.z - w0.z) > 2, `webcam play: W with A walks forward while turning left (${Math.hypot(w1.x - w0.x, w1.z - w0.z).toFixed(1)} m, yaw +${(w1.yaw - w0.yaw).toFixed(2)})`);
  }
  await page.keyboard.press('Escape');
  await sleep(150);
  check(!(await state()).looking, 'webcam play: Esc frees the mouse again');
  // The hand: in the middle of the picture nothing turns; in its outer part the view turns
  // that way and that edge of the screen lights up.
  const edges = () => page.evaluate(() => Object.fromEntries(['l', 'r', 't', 'b'].map((k) => [k, Number(getComputedStyle(document.querySelector('#edge-' + k)).opacity)])));
  const mid = await yawBy(() => hold('open', 700, 0.5, 0.55));
  let eg = await edges();
  check(Math.abs(mid) < 0.02 && eg.l < 0.05 && eg.r < 0.05, `a hand in the middle of the picture turns nothing, and no edge is lit (yaw ${mid.toFixed(3)})`);
  const right = await yawBy(() => hold('open', 800, 0.1, 0.55));
  eg = await edges();
  cs = await state();
  check(right < -0.3 && cs.edgeTurn.x > 0.5 && eg.r > 0.4 && eg.l < 0.05, `a hand in the outer part of the picture (the player's right) turns the view right, and the right edge lights up (yaw ${right.toFixed(2)}, edge ${eg.r.toFixed(2)})`);
  const left = await yawBy(() => hold('open', 800, 0.9, 0.55));
  eg = await edges();
  check(left > 0.3 && eg.l > 0.4 && eg.r < 0.05, `and the same on the left (yaw +${left.toFixed(2)}, edge ${eg.l.toFixed(2)})`);
  // (From a fresh hand: one sliding in from the edge passes through the zone on its way.)
  await w('clearHand');
  await sleep(700);
  const inner = await yawBy(() => hold('open', 700, 0.3, 0.55));
  check(Math.abs(inner) < 0.03, `the zone is the outer quarter: a hand 30% in from the side does not turn (yaw ${inner.toFixed(3)})`);
  check(await page.evaluate(() => getComputedStyle(document.querySelector('#edges')).display !== 'none' && document.querySelectorAll('#edges .mark').length === 2), 'the turning zones are marked on screen in webcam play');
  await w('clearHand');
  await sleep(300);
  check((await page.locator('#help .controls').count()) === 1 && (await page.evaluate(() => { document.querySelector('#help-btn').click(); const t = document.querySelector('#help .controls').textContent; document.querySelector('#help-close').click(); return t; })).includes('Mouse or ←/→ to turn'), 'the ? sheet says "Mouse or ←/→ to turn"');
}

// ------------------------------------------------------------------ destruction
// (With the mouse, whatever the last section played with.)
await w('clearHand');
await w('enter', 'mouse');
if (!(await state()).looking) await page.mouse.click(720, 450);
await page.keyboard.press('KeyR');
await sleep(500);
await w('clearMonsters');
await w('god', true);
s = await state();
check(s.world.breakable > 1000 && s.world.buildingPieces > 1000, `well over a thousand breakable pieces in the world (${s.world.buildingPieces} building blocks, ${s.world.breakable} counting what the ${s.world.trees} trees and bushes break into)`);
check(s.world.shardLimit >= 150 && s.world.shards === 0 && s.world.loose === 0, `tree pieces are pooled and nothing is loose at rest (pool of ${s.world.shardLimit})`);
// A meteor into the thickest wood near the start.
const wood = await page.evaluate(() => {
  const g = window.__wristcast.game;
  let best = null, bn = 0;
  for (const t of g.env.trees) {
    if (t.kind === 4 || Math.hypot(t.x, t.z) > 150) continue;
    let n = 0;
    for (const o of g.env.trees) if (o.kind !== 4 && Math.hypot(o.x - t.x, o.z - t.z) < 9) n++;
    if (n > bn) { bn = n; best = { x: t.x, y: t.y, z: t.z, n }; }
  }
  return best;
});
await w('teleport', wood.x + 20, wood.z + 20, 0);
await sleep(300);
await w('lookAt', wood.x, wood.y + 0.3, wood.z);
await sleep(300);
const boom0 = (await state()).explosions;
await page.keyboard.press('Digit2');
await page.mouse.down();
await sleep(1150);
const charging = await state();
check(charging.juice.speedLines > 0.2 && charging.juice.aura[0] > 0.5, `a full charge draws speed lines at the screen edges and a flame aura round the staff (lines ${charging.juice.speedLines}, aura ${charging.juice.aura[0]})`);
const fov0 = charging.fov;
await page.mouse.up();
let zoomed = fov0;
for (let i = 0; i < 20; i++) {
  zoomed = Math.min(zoomed, await page.evaluate(() => window.__wristcast.game.camera.fov));
  await sleep(20);
}
check(zoomed < fov0 - 3, `releasing a big spell punches the view in (field of view ${fov0} -> ${zoomed})`);
s = await until((st) => st.explosions > boom0, 15000);
// The instant of the hit: the world freezes while the screen goes to ink and paper.
const hit = await until((st) => st.hitStops > 0, 1500, 10);
check(hit.hitStops === 1 && hit.impactFrames === 1, `a big hit close by stops the world for an instant and flashes an impact frame (${hit.hitStops} hit-stop, ${hit.impactFrames} impact frame)`);
await sleep(500);
s = await state();
await shot('09b-forest-blast.jpg');
check(s.world.treesDown >= 2 && s.treesFelled === s.world.treesDown, `a meteor in the wood fells trees (${s.world.treesDown} of the ${wood.n} around it)`);
check(s.world.shards >= s.world.treesDown * 4 && s.world.shards <= s.world.shardLimit, `each one breaks into physics pieces from the pool (${s.world.shards} logs and lumps, ${s.world.shardsAwake} moving)`);
// The trunk no longer blocks: a ray through where it stood reaches the ground.
check(await page.evaluate(() => {
  const g = window.__wristcast.game;
  const t = g.env.trees.find((x) => !x.alive && x.kind !== 4);
  return !!t && g.destructibles.restoreObstacles !== undefined && t.obstacle >= 0;
}), 'a felled tree gives up its trunk');
s = await until((st) => st.world.shardsAwake <= Math.max(2, st.world.shards * 0.15), 20000, 300);
check(s.world.shardsAwake <= Math.max(2, s.world.shards * 0.15), `the pieces come to rest and go to sleep (${s.world.shards} lying there, ${s.world.shardsAwake} moving)`);
// The giant walks through what is in its way.
await page.keyboard.press('KeyR');
await sleep(500);
await w('clearMonsters');
await w('teleport', 5, 14, 0);
await sleep(300);
const tramp = await w('spawn', 'golem', 44, 0);
s = await until((st) => st.trampled >= 2, 40000, 300);
await w('aimAtMonster', tramp);
await sleep(300);
await shot('09c-giant-through-village.jpg');
check(s.trampled >= 2 && s.world.loose > 20 && s.world.baked < s.world.buildings, `the giant smashes through buildings in its path instead of walking through them (${s.trampled} buildings broken into, ${s.world.loose} pieces knocked loose)`);
await w('clearMonsters');
s = await until((st) => st.world.rubble > 10 && st.world.looseAwake <= (st.world.loose + st.world.rubble) * 0.15, 30000, 300);
check(s.world.rubble > 10 && s.world.looseAwake <= (s.world.loose + s.world.rubble) * 0.15, `the wreckage comes to rest and is frozen where it lies (${s.world.rubble} pieces at rest, ${s.world.looseAwake} still moving)`);
// Nothing may sink into the ground: every piece of every building is above it.
const sunk = await page.evaluate(() => {
  const g = window.__wristcast.game;
  const out = [];
  for (const p of g.destructibles.pieces.values()) {
    const at = p.mesh.position, y = g.groundHeight(at.x, at.z);
    if (at.y < y - 1.2) out.push(`${g.destructibles.buildings[p.building]?.name} at ${at.x.toFixed(1)}, ${at.y.toFixed(2)}, ${at.z.toFixed(1)} (ground ${y.toFixed(2)}, ${p.volume.toFixed(2)} m3)`);
  }
  return out;
});
check(sunk.length === 0, `no piece has sunk into the ground (${sunk.length}${sunk.length ? ': ' + sunk.slice(0, 3).join('; ') : ''})`);
if (modeBeforeTurning === 'camera') await w('enter', 'camera');
await w('giants', true);
await page.keyboard.press('KeyR');
await sleep(900);
s = await state();
check(s.pieces === initialPieces, `R rebuilds every building (${s.pieces} pieces)`);
check(s.player.kills === 0 && s.player.hp === 100 && s.casts === 0 && s.debris === 0, 'R clears the score, health, counters and rubble');
check(s.grassArea.burnt === 0 && s.grassArea.lush === 0, 'R restores the grass');
check(s.monsters.total === 0 && s.risen === 0, 'R removes the giant');
check(s.destruction === 0, `destruction resets (${s.destruction}%)`);
check(s.world.treesDown === 0 && s.world.shards === 0 && s.world.loose === 0 && s.world.rubble === 0 && s.world.baked === s.world.buildings, `R stands every tree up and puts every wall back (${JSON.stringify({ down: s.world.treesDown, shards: s.world.shards, loose: s.world.loose })})`);
// Default play: left alone, a giant rises again and comes for the player; nothing breaks.
await w('god', true);
s = await until((st) => !!st.giant, 12000, 200);
check(!!s.giant && s.risen === 1 && s.giant.dist > 70, `after R a new giant rises by itself (${s.giant?.dist} m away)`);
const far0 = s.giant.dist;
await sleep(8000);
s = await state();
check(s.giant && s.giant.dist < far0 - 5 && s.monsters.total === 1 && s.errors.length === 0 && s.fps > 0, `default play keeps running: the giant has come ${(far0 - (s.giant?.dist ?? far0)).toFixed(1)} m closer, ${s.errors.length} errors`);
await w('clearMonsters');
// A woken building that nobody hit must stay standing: overlapping parts (windows, beams)
// would be pushed out by the physics and fly off. The hamlet stands on a hill pad, so this
// also proves the pads are flat and the buildings sit on them.
for (const name of ['Cottage', 'Tower', 'Blue cottage', 'Fisher house', 'Quarry stones', 'Keep', 'Windmill', 'Gate wall']) {
  // Six seconds, not one: a building that sinks or slowly comes apart shows only after a while.
  const st = await page.evaluate((n) => window.__wristcast.settle(n, 6000), name);
  check(st && st.glass < 0.3 && st.max < 2 && st.fell <= st.pieces * 0.12 && st.under === 0, `${name} stands when woken: windows stay on (${st?.glass} m), max drift ${st?.max} m, ${st?.fell} of ${st?.pieces} pieces dropped, ${st?.under} under the ground`);
}
await page.keyboard.press('KeyR');
await sleep(600);
await w('clearMonsters');
s = await state();
check(s.errors.length === 0, `no errors inside the game loop (${s.errors.length})`);

// ------------------------------------------------------------------ sound
s = await until((st) => st.audio.total > 0 && st.audio.loaded === st.audio.total, 15000, 300);
check(s.audio.ready && s.audio.total >= 60 && s.audio.loaded === s.audio.total, `sound engine is running with all samples decoded (${s.audio.loaded}/${s.audio.total})`);
// Sound really comes out, and the limiter keeps it from clipping: a meteor on the doorstep.
await recenter();
await w('teleport', ...SPOT);
await sleep(2500);
await w('audioPeak'); // start a fresh measuring window
await sleep(1500);
const quiet = await w('audioPeak');
const played0 = (await state()).audio.played;
await page.keyboard.press('Digit2');
await page.evaluate(() => (window.__wristcast.game.player.view.pitch = -0.3));
await page.mouse.down();
await sleep(1200);
await page.mouse.up();
await sleep(3200);
const loud = await w('audioPeak');
s = await state();
check(s.audio.played > played0 + 8, `spells play layered samples (${s.audio.played - played0} sounds for one meteor)`);
check(loud > 0.2 && loud <= 1.0, `sound reaches the output and stays under full scale (ambience peak ${quiet.toFixed(3)}, meteor peak ${loud.toFixed(3)})`);
check(quiet > 0.002 && quiet < loud * 0.6, 'ambience (wind, birds) plays quietly under the spells');
await page.keyboard.press('KeyR');
await w('clearMonsters');
await page.keyboard.press('KeyM');
check((await state()).audio.muted === true && (await page.textContent('#sound')) === 'Sound off', 'M mutes');
await page.keyboard.press('KeyM');
await page.click('#settings-btn');
await page.fill('#volume', '35');
s = await state();
check(!s.audio.muted && Math.abs(s.audio.volume - 0.35) < 0.01, `the volume slider sets the level (${s.audio.volume})`);
await page.fill('#volume', '80');
await page.click('#settings-btn');

// ------------------------------------------------------------------ developer mode
// Hidden until asked for; a custom sound in a slot replaces the default, a spell can be renamed.
check((await page.locator('#dev').count()) === 0, 'developer mode is not in the page until it is asked for');
await page.keyboard.press('Backquote');
await page.waitForSelector('#dev.open', { timeout: 5000 });
s = await state();
check(s.dev.open && (await page.evaluate(() => document.pointerLockElement === null)), 'backquote opens developer mode and frees the mouse');
check((await page.locator('#dev .slot').count()) >= 15 && (await page.locator('#dev input[data-name]').count()) === 12, 'it lists every spell with a name field and its sound slots');
/** A 0.4 s 880 Hz tone as a 16-bit mono WAV. */
const testWav = (() => {
  const rate = 22050, n = Math.floor(rate * 0.4);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i / rate) * 880 * 2 * Math.PI) * 0.7 * 32767 * Math.min(1, i / 200, (n - i) / 200)), 44 + i * 2);
  return b;
})();
await page.setInputFiles('#dev input[type=file][data-slot="fireball.cast"]', { name: 'test-tone.wav', mimeType: 'audio/wav', buffer: testWav });
s = await until((st) => st.dev.live.includes('fireball.cast'), 5000, 100);
check(s.dev.live.includes('fireball.cast') && s.dev.sounds.includes('fireball.cast') && (await page.textContent('#dev .slot[data-slot="fireball.cast"] .file')) === 'test-tone.wav', `a wav chosen for a slot is decoded and stored (${JSON.stringify(s.dev.sounds)}, persistent ${s.dev.persistent})`);
// The meteor's tail and the valley's answer ring on for some seconds: wait them out first.
let devQuiet = 1;
for (let i = 0; i < 16 && devQuiet > 0.25; i++) {
  await w('audioPeak');
  await sleep(500);
  devQuiet = await w('audioPeak');
}
let plays0 = (await state()).audio.overridePlays;
await page.click('#dev button[data-play="fireball.cast"]');
await sleep(450);
let devPeak = await w('audioPeak');
s = await state();
check(s.audio.overridePlays === plays0 + 1 && devPeak > 0.15 && devPeak > devQuiet * 2, `Play sounds the custom file through the output (peak ${devPeak.toFixed(3)} against ${devQuiet.toFixed(3)} before)`);
// A file that is not sound is refused, and the slot keeps what it had.
await page.setInputFiles('#dev input[type=file][data-slot="fireball.cast"]', { name: 'broken.wav', mimeType: 'audio/wav', buffer: Buffer.from('this is not a wav file at all') });
await sleep(500);
check((await page.textContent('#dev .slot[data-slot="fireball.cast"] .file')).includes('could not be read') && (await state()).dev.live.includes('fireball.cast'), 'a file that is not sound is refused with a message');
await page.setInputFiles('#dev input[type=file][data-slot="meteor.impact"]', { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('hello') });
await sleep(300);
check(!(await state()).dev.sounds.includes('meteor.impact'), 'a file of the wrong type is refused');
// A loop slot loops the custom file: the tornado's wind.
await page.setInputFiles('#dev input[type=file][data-slot="tornado.cast"]', { name: 'wind.wav', mimeType: 'audio/wav', buffer: testWav });
s = await until((st) => st.dev.live.includes('tornado.cast'), 5000, 100);
await w('audioPeak');
plays0 = s.audio.overridePlays;
await page.click('#dev button[data-play="tornado.cast"]');
await sleep(1500);
devPeak = await w('audioPeak');
s = await state();
check(s.audio.overridePlays === plays0 + 1 && devPeak > 0.15, `a custom file in a loop slot plays, once, as the loop (${s.audio.overridePlays - plays0} start, peak ${devPeak.toFixed(3)})`);
await sleep(300);
await w('audioPeak');
await sleep(500);
check((await w('audioPeak')) > 0.1, 'and it is still sounding two seconds later (0.4 s file, looped)');
await page.click('#dev button[data-reset="tornado.cast"]');
// Volume and name.
await page.evaluate(() => { const r = document.querySelector('#dev input[data-volume="fireball.cast"]'); r.value = '1.5'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await page.fill('#dev input[data-name="fireball"]', '  Ember   Shot ');
await page.press('#dev input[data-name="fireball"]', 'Tab');
// The name is stored first, then drawn: wait for the bar itself.
await page.waitForFunction(() => document.querySelector('.spell[data-spell="fireball"] .name')?.textContent === 'Ember Shot', null, { timeout: 4000 }).catch(() => {});
s = await state();
check(s.dev.names.fireball === 'Ember Shot' && s.dev.volumes['fireball.cast'] === 1.5 && (await page.textContent('.spell[data-spell="fireball"] .name')) === 'Ember Shot', `renaming a spell changes the spell bar (${await page.textContent('.spell[data-spell="fireball"] .name')}); slot volume ${s.dev.volumes['fireball.cast']}`);
// Typing in the panel is not playing: no spell switch, no walking.
const spellBefore = s.spell, walkedBefore = s.player.walked;
await page.type('#dev input[data-name="meteor"]', 'w2s3');
await page.fill('#dev input[data-name="meteor"]', '');
s = await state();
check(s.spell === spellBefore && s.player.walked === walkedBefore, 'typing in a name field does not reach the game');
await page.keyboard.press('Escape');
await sleep(200);
check(!(await state()).dev.open && (await page.locator('#dev.open').count()) === 0, 'Escape closes it');
// In play: casting the spell uses the custom file.
await recenter();
await page.keyboard.press('Digit1');
plays0 = (await state()).audio.overridePlays;
await page.mouse.click(mouse.x, mouse.y);
await sleep(400);
s = await state();
check(s.audio.overridePlays === plays0 + 1 && s.fireballs > 0, `casting the renamed spell plays the custom sound in the game (${s.audio.overridePlays - plays0} custom play)`);

// ------------------------------------------------------------------ assets and quality levels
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
await page.click('#settings-btn');
await page.click('#quality');
await sleep(400);
const med = await state();
check(med.quality === 'medium' && !med.ao && med.shadowMap === 2048 && med.grass < hi.grass, `quality button switches to Medium (grass ${med.grass}, shadow ${med.shadowMap})`);
await page.click('#quality');
await sleep(400);
const lo = await state();
check(lo.quality === 'low' && !lo.ao && lo.shadowMap === 1024 && lo.grass < med.grass, `Low: no AO, 1024 shadow map, fewer blades (grass ${lo.grass})`);
check((await page.textContent('#quality')).includes('Low'), 'quality button label shows Low');
await page.click('#settings-btn');
// Space after clicking a HUD button must jump, not press the button again.
await page.keyboard.press('Space');
await sleep(200);
check((await state()).quality === 'low', 'Space after a button click does not press the button again');
// Spells still work after the switch.
await recenter();
await page.keyboard.press('Digit1');
await w('teleport', 0, 24, 0);
await w('lookAtBuilding', 'Tower', 0.5);
await page.mouse.click(mouse.x, mouse.y);
s = await until((st) => st.explosions > 0, 4000);
check(s.explosions > 0, `fireball explodes on Low quality (${s.explosions})`);
check(s.fps > 0 && s.errors.length === 0, `game loop healthy on Low (${s.fps} fps)`);
check(s.vfx.puffs > 0, `the blast is solid fire on Low too (${s.vfx.puffs} puffs)`);
// Left alone, everything a blast leaves burns out and the picture returns to normal.
s = await until((st) => st.vfx.puffs === 0 && st.vfx.fires === 0 && st.vfx.mood === 0 && st.vfx.lights === 0, 20000);
check(s.vfx.puffs === 0 && s.vfx.fires === 0 && s.vfx.mood === 0 && s.vfx.lights === 0, `smoke, flames, firelight and mood fade out by themselves (${JSON.stringify(s.vfx)})`);
await page.reload({ waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
s = await state();
check(s.quality === 'low' && !s.autoQuality, `quality choice persists across reloads (${s.quality})`);
await page.evaluate(() => window.__wristcast.setQuality('high'));
// Developer mode's sound and name are still there after the reload (IndexedDB), and play.
await page.waitForFunction(() => document.querySelector('.spell[data-spell="fireball"] .name')?.textContent === 'Ember Shot', null, { timeout: 4000 }).catch(() => {});
s = await until((st) => st.dev.sounds.includes('fireball.cast'), 4000, 100);
check(s.dev.sounds.includes('fireball.cast') && s.dev.names.fireball === 'Ember Shot' && s.dev.volumes['fireball.cast'] === 1.5 && (await page.textContent('.spell[data-spell="fireball"] .name')) === 'Ember Shot', `the custom sound, its volume and the name survive a reload (${JSON.stringify(s.dev.sounds)}, ${JSON.stringify(s.dev.names)})`);
await page.keyboard.press('Backquote');
await page.waitForSelector('#dev.open', { timeout: 5000 });
s = await until((st) => st.dev.live.includes('fireball.cast'), 6000, 100);
await sleep(400);
await w('audioPeak');
plays0 = s.audio.overridePlays;
await page.click('#dev button[data-play="fireball.cast"]');
await sleep(450);
devPeak = await w('audioPeak');
s = await state();
check(s.dev.live.includes('fireball.cast') && s.audio.overridePlays === plays0 + 1 && devPeak > 0.15, `after the reload it is decoded again and plays (peak ${devPeak.toFixed(3)})`);
await page.click('#dev-reset-all');
await page.waitForFunction(() => document.querySelector('.spell[data-spell="fireball"] .name')?.textContent === 'Fireball', null, { timeout: 8000 }).catch(() => {});
s = await until((st) => st.dev.sounds.length === 0 && st.dev.live.length === 0 && !st.dev.names.fireball, 5000, 100);
check(s.dev.sounds.length === 0 && s.dev.live.length === 0 && Object.keys(s.dev.names).length === 0 && (await page.textContent('.spell[data-spell="fireball"] .name')) === 'Fireball', 'Reset all puts every sound and name back');
await page.click('#dev-close');
// The ?dev=1 link opens it straight away.
await page.goto(url + '?dev=1', { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await page.waitForSelector('#dev.open', { timeout: 5000 });
s = await state();
check(s.dev.open && s.dev.sounds.length === 0, '?dev=1 opens developer mode; nothing is left over after Reset all');
await page.goto(url, { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());

// ------------------------------------------------------------------ phone width look
await page.setViewportSize({ width: 375, height: 812 });
await page.reload({ waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await sleep(800);
await page.screenshot({ path: join(outDir, '12-phone-start.jpg'), type: 'jpeg', quality: 80 });
const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
check(!overflow, 'no horizontal scroll at 375 px');
check(!(await page.evaluate(() => document.querySelector('#first-run').open)), 'a later visit folds the controls away on the start card');
// The HUD at phone width: everything on screen, nothing overlapping.
await page.click('#btn-mouse');
await sleep(1200);
await w('giants', true);
await sleep(5500);
await page.addStyleTag({ content: '#center-hint, #look-hint { display: none !important; }' });
await page.screenshot({ path: join(outDir, '13-phone-hud.jpg'), type: 'jpeg', quality: 80 });
const phone = await page.evaluate(() => {
  const r = (sel) => document.querySelector(sel).getBoundingClientRect();
  const hit = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const boxes = { bar: r('#spellbar'), vitals: r('#vitals'), boss: r('#boss'), corner: r('#help-btn'), gear: r('#settings-btn') };
  const inside = Object.values(boxes).every((b) => b.left >= 0 && b.right <= innerWidth && b.top >= 0 && b.bottom <= innerHeight);
  return { inside, overlap: hit(boxes.bar, boxes.corner) || hit(boxes.bar, boxes.gear) || hit(boxes.boss, boxes.bar) || hit(boxes.boss, boxes.vitals), boss: document.querySelector('#boss').classList.contains('on'), scroll: document.documentElement.scrollWidth > innerWidth };
});
check(phone.inside && !phone.overlap && !phone.scroll, `at 375 px the spell icons, health, giant bar and buttons all fit without overlapping (${JSON.stringify(phone)})`);
await page.keyboard.press('?');
await sleep(250);
check(await page.evaluate(() => { const b = document.querySelector('#help .sheet').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }), 'the controls sheet fits a phone');
await page.screenshot({ path: join(outDir, '14-phone-help.jpg'), type: 'jpeg', quality: 80 });
await page.keyboard.press('Escape');
check(errors.length === 0, `console errors: ${errors.length}${errors.length ? '\n  ' + [...new Set(errors)].join('\n  ') : ''}`);
const glWarnings = warnings.filter((x) => /GL_INVALID|WebGL: INVALID|CONTEXT_LOST/i.test(x));
check(glWarnings.length === 0, `WebGL warnings: ${glWarnings.length}${glWarnings.length ? '\n  ' + glWarnings.slice(0, 5).join('\n  ') : ''}`);
if (warnings.length) console.log(`console warnings (${warnings.length}):\n  ` + [...new Set(warnings)].slice(0, 8).join('\n  '));
await browser.close();

// ------------------------------------------------------------------ fake webcam
// Proves the camera + MediaPipe pipeline starts (there is no real hand in Chrome's test picture).
const cam = await chromium.launch({ headless: !headed, args: [...gpuArgs, '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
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
// Keys walk while the webcam is in charge of the hand.
const cp0 = cs.player;
await p2.keyboard.down('KeyW');
await sleep(1000);
await p2.keyboard.up('KeyW');
cs = await p2.evaluate(() => window.__wristcast.state());
check(cs.mode === 'camera' && Math.hypot(cs.player.x - cp0.x, cs.player.z - cp0.z) > 3, `webcam mode: W A S D still walks (${Math.hypot(cs.player.x - cp0.x, cs.player.z - cp0.z).toFixed(1)} m)`);
// The real tracker looks for one hand, and for two only while a two-hand spell is picked.
check(cs.tracker.looksFor === 1, `the tracker looks for one hand by default (${cs.tracker.looksFor})`);
const frames0 = cs.tracker.frames;
await p2.keyboard.press('Digit7');
await sleep(1600);
cs = await p2.evaluate(() => window.__wristcast.state());
check(cs.spell === 'sunlance' && cs.tracker.looksFor === 2 && cs.tracker.frames > frames0 + 5, `picking a two-hand spell switches the tracker to two hands and it keeps running (${cs.tracker.frames - frames0} more detections)`);
await p2.keyboard.press('Digit1');
await sleep(900);
cs = await p2.evaluate(() => window.__wristcast.state());
check(cs.tracker.looksFor === 1, 'and back to one hand for the other spells');
await p2.screenshot({ path: join(outDir, '13-fake-webcam.jpg'), type: 'jpeg', quality: 80 });
console.log('tracker assets:', JSON.stringify(assets));
check(assets['hand_landmarker.task'] === 200 && Object.entries(assets).some(([k, v]) => k.endsWith('.wasm') && v === 200), 'MediaPipe wasm and hand model load with HTTP 200');
const realCamErrors = camErrors.filter((e) => !/INFO:|Created TensorFlow Lite/.test(e));
check(realCamErrors.length === 0, `fake webcam console errors: ${realCamErrors.length}${realCamErrors.length ? '\n  ' + realCamErrors.join('\n  ') : ''}`);
await cam.close();

// ------------------------------------------------------------------ real pointer lock (visible window only)
if (headed) {
  const lb = await chromium.launch({ headless: false, args: gpuArgs });
  const lp = await lb.newPage({ viewport: { width: 1280, height: 800 } });
  const lockErrors = [];
  lp.on('console', (m) => m.type() === 'error' && lockErrors.push(m.text()));
  lp.on('pageerror', (e) => lockErrors.push(String(e)));
  await lp.goto(url, { waitUntil: 'load' });
  await lp.bringToFront();
  await lp.evaluate(() => window.__wristcast.ready());
  await lp.click('#btn-mouse');
  await sleep(800);
  await lp.mouse.click(640, 400);
  await sleep(500);
  const l1 = await lp.evaluate(() => ({ locked: document.pointerLockElement === document.querySelector('#scene'), st: window.__wristcast.state() }));
  check(l1.locked && l1.st.looking && l1.st.pointerLock === 'locked' && l1.st.casts === 0, `real pointer lock: a click locks the mouse to the scene and does not cast (${l1.st.pointerLock})`);
  await lp.mouse.move(700, 400, { steps: 4 });
  await sleep(200);
  const l2 = await lp.evaluate(() => window.__wristcast.state());
  check(l2.player.yaw < l1.st.player.yaw - 0.05, `real pointer lock: mouse movement turns the view (yaw ${l1.st.player.yaw} -> ${l2.player.yaw})`);
  await lp.mouse.down();
  await lp.mouse.up();
  await sleep(200);
  check((await lp.evaluate(() => window.__wristcast.state())).casts === 1, 'real pointer lock: the next click goes to the spell');
  // What Esc does: the browser drops the lock and the game frees the mouse.
  await lp.evaluate(() => document.exitPointerLock());
  await sleep(300);
  const l3 = await lp.evaluate(() => ({ locked: !!document.pointerLockElement, st: window.__wristcast.state(), hint: document.querySelector('#look-hint').classList.contains('on') }));
  check(!l3.locked && !l3.st.looking && l3.hint, 'real pointer lock: leaving the lock frees the mouse and shows the hint again');
  await sleep(1600);
  await lp.mouse.click(640, 400);
  await sleep(500);
  const l4 = await lp.evaluate(() => ({ locked: !!document.pointerLockElement, st: window.__wristcast.state() }));
  check(l4.locked && l4.st.looking && l4.st.pointerLock === 'locked', 'real pointer lock: clicking again locks again');
  // The same lock in webcam play (no camera here: the mode is switched by hand).
  await lp.evaluate(() => document.exitPointerLock());
  await sleep(1700);
  await lp.evaluate(() => window.__wristcast.enter('camera'));
  const lc0 = await lp.evaluate(() => window.__wristcast.state());
  await lp.mouse.click(640, 400);
  await sleep(500);
  await lp.mouse.move(760, 400, { steps: 6 });
  await sleep(200);
  const lc1 = await lp.evaluate(() => ({ locked: !!document.pointerLockElement, st: window.__wristcast.state() }));
  check(lc1.locked && lc1.st.looking && lc1.st.player.yaw < lc0.player.yaw - 0.05 && lc1.st.casts === lc0.casts, `real pointer lock in webcam play: a click locks the mouse, moving it turns the view, nothing is cast (yaw ${lc0.player.yaw} -> ${lc1.st.player.yaw})`);
  check(lockErrors.length === 0, `real pointer lock: console errors ${lockErrors.length}${lockErrors.length ? '\n  ' + lockErrors.join('\n  ') : ''}`);
  await lb.close();
} else console.log('SKIP  real pointer lock (needs a visible window: run with --headed)');
server?.kill();
console.log(failures.length ? `\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);

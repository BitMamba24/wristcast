// End-to-end run in Chromium. Plays the game the way a player with a mouse and keyboard
// does (real key presses, mouse moves and clicks): look around, walk, sprint, jump, aim left
// and right and cast each of the eleven spells, wreck buildings, kill each monster type, get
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
await page.click('#btn-mouse');
await sleep(1500);
let s = await state();
const initialPieces = s.pieces;
console.log('renderer:', s.renderer, '| build:', s.build);
if (expectBuild) check(s.build === expectBuild, `the page is build ${expectBuild} (got ${s.build})`);

// ------------------------------------------------------------------ the world
check(initialPieces > 400, `villages, camps and ruins are built (${initialPieces} pieces)`);
check(s.spells.length === 11, `eleven spells in the book (${s.spells.join(', ')})`);
check((await page.locator('#spellbar .spell').count()) === 11, 'spell bar shows eleven icons');
check(await page.evaluate(() => { const b = document.querySelector('#spellbar').getBoundingClientRect(); return b.left >= 0 && b.right <= innerWidth; }), 'the spell bar fits the window');
check(s.trees > 600, `forests are planted (${s.trees} trees)`);
check(s.lod[0] > 0 && s.lod[1] > 0 && s.lod[2] > 0 && s.lod[0] + s.lod[1] + s.lod[2] === 100, `terrain chunks use three levels of detail (${s.lod.join(' / ')})`);
check(s.monsters.golem > 0 && s.monsters.wisp > 0 && s.monsters.shaman > 0, `camps hold all three monster types (${JSON.stringify(s.monsters)})`);
check(s.player.hp === 100 && !s.player.dead, `player starts healthy (${s.player.hp} hp)`);
check(Math.abs(await w('groundError')) < 0.08, `player stands on the terrain (${await w('groundError')} m off)`);
await shot('02-meadow.jpg');

// Tests place their own monsters; camps and waves would make the run random.
await w('clearMonsters');
await w('god', true);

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
check((await state()).spell === 'fireball', 'number keys select spells while Shift is held');
await page.keyboard.down('ArrowRight');
await sleep(700);
await page.keyboard.up('ArrowRight');
b = (await state()).player;
const side = (b.x - a.x) * Math.cos(0.5) + (b.z - a.z) * -Math.sin(0.5);
check(side > 2, `the right arrow strafes right (${side.toFixed(1)} m)`);
await page.keyboard.press('Space');
await sleep(250);
a = (await state()).player;
check(!a.grounded && a.y > b.y + 0.5, `Space jumps (${(a.y - b.y).toFixed(2)} m up)`);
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

// ------------------------------------------------------------------ buildings: cleave, frost, fire
await w('teleport', 0, 24, 0);
await page.keyboard.press('Digit1');
await w('lookAtBuilding', 'Tower', 0.45);
await sleep(200);
const yawBefore = (await state()).player.yaw;
await page.mouse.down();
for (let i = 0; i < 12; i++) await moveBy(24, 7, 1);
const during = await state();
await page.mouse.up();
await sleep(700);
await shot('03-cleave.jpg');
s = await state();
check(Math.abs(during.player.yaw - yawBefore) < 1e-6 && during.aim.x > 0.2, `holding the button with Cleave draws a cut instead of turning (reticle at ${during.aim.x})`);
check(s.cuts === 1 && s.slices > 0, `cleave sliced the tower (${s.slices} pieces cut)`);
const cf = await w('cutFaces');
check(cf.cut > 0 && cf.bad === 0, `cut pieces get the broken-stone face and keep their texture (${cf.cut} cut, ${cf.bad} wrong)`);
s = await until((st) => st.destruction > 0, 3000);
check(s.destruction > 0, `destruction rises after the cut (${s.destruction}%)`);
await recenter();
await page.keyboard.press('Digit3');
await w('lookAtBuilding', 'Long house', 0.5);
await page.mouse.down();
await sleep(900);
await page.mouse.up();
s = await until((st) => st.frozen > 0, 3000);
check(s.spell === 'freeze' && s.freezes === 1, 'key 3 selects Frost; hold and release casts it');
check(s.frozen > 0, `frost wave froze building pieces (${s.frozen} frozen)`);
check(s.grassArea.frozen > 20, `frost whitens the grass (${s.grassArea.frozen} m2 frozen)`);
await shot('04-frozen.jpg');
await page.keyboard.press('Digit2');
await w('lookAtBuilding', 'Long house', 0.5);
await page.mouse.click(mouse.x, mouse.y);
s = await until((st) => st.shatters > 0, 4000);
await shot('05-fireball.jpg');
check(s.explosions > 0, `fireball exploded (${s.explosions})`);
check(s.shatters > 0, `explosion shattered frozen pieces (${s.shatters})`);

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
const VFX = { fireball: 'fire', freeze: 'ice', meteor: 'fire', singularity: 'dark matter', tornado: 'fire', vortex: 'wind', storm: 'lightning', sunlance: 'fire', star: 'fire' };
/** Spells whose mood is too brief to poll for. */
const NO_MOOD = ['fireball', 'vortex', 'storm'];
const SPELLS = [
  ['cleave', 'stroke', 'cuts'], ['fireball', 'instant', 'fireballs'], ['freeze', 'charge', 'freezes'], ['meteor', 'charge', 'meteors'],
  ['singularity', 'charge', 'singularities'], ['tornado', 'instant', 'tornadoes'], ['growth', 'charge', 'growths'],
  ['vortex', 'charge', 'vortexes'], ['storm', 'instant', 'storms'], ['sunlance', 'charge', 'sunlances'], ['star', 'charge', 'stars'],
];
const KEYS = ['Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9', 'Digit0', 'Minus'];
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
  } else check(s.spell === id && s[stat] === before + 2, `${id}: key ${KEYS[i]} selects it, casts left and right (${stat} +${s[stat] - before})`);
  check(aimSide(left) < -2 && aimSide(right) > 2 && left.player.yaw > right.player.yaw, `${id}: aims where the mouse points (left ${aimSide(left).toFixed(1)} m, right ${aimSide(right).toFixed(1)} m)`);
  // The effects: every spell must run its solid fire / ice / screen mood without an error.
  const fx = await until((st) => st.vfx.puffs + st.vfx.shards + st.vfx.bolts > 0 || !VFX[id], 2500, 40);
  if (VFX[id]) {
    check(fx.vfx.puffs + fx.vfx.shards + fx.vfx.bolts > 0, `${id}: solid ${VFX[id]} is drawn (${fx.vfx.puffs} puffs, ${fx.vfx.shards} crystals, ${fx.vfx.bolts} bolts)`);
  }
  if (VFX[id] && !NO_MOOD.includes(id)) {
    // A lone fireball only warms the picture for a moment; the big spells hold a mood.
    const mood = await until((st) => st.vfx.mood > 0.2, 3000, 50);
    check(mood.vfx.mood > 0.2, `${id}: the screen answers (mood ${mood.vfx.mood}, storm ${mood.vfx.storm})`);
  }
  check(errors.length === 0 && fx.errors.length === 0, `${id}: no console or game errors after casting (${errors.length + fx.errors.length})`);
  if (id === 'tornado') {
    await sleep(1200);
    await shot('06-tornado.jpg');
  }
}
// The four newest spells are cast with bare hands: the staff goes away and comes back.
await page.keyboard.press('Digit8');
s = await until((st) => st.hands.bare > 0.9 && st.hands.shown === 1 && st.hands.palms === 1, 3000, 50);
check(s.hands.shown === 1 && !s.hands.staff && s.hands.palms === 1, `Vortex Orb: one bare hand, no staff (${JSON.stringify(s.hands)})`);
await page.keyboard.press('Digit0');
s = await until((st) => st.hands.shown === 2, 3000, 50);
check(s.hands.shown === 2 && !s.hands.staff, `Sunlance: two bare hands (${JSON.stringify(s.hands)})`);
await page.keyboard.press('Digit2');
s = await until((st) => st.hands.bare < 0.1 && st.hands.staff, 3000, 50);
check(s.hands.staff && s.hands.shown === 0, `back on a staff spell the hands go and the staff returns (${JSON.stringify(s.hands)})`);
// What the spells left behind.
s = await until((st) => st.explosions >= 6 && st.grassArea.lush > 50, 9000);
check(s.explosions >= 6, `fireballs, meteors and singularities all end in a blast (${s.explosions} explosions)`);
check(s.grassArea.burnt > 60, `fire burns the grass (${s.grassArea.burnt} m2 burnt)`);
check(s.grassArea.lush > 50, `growth leaves lush grass (${s.grassArea.lush} m2)`);
check(s.casts === 21, `every cast was counted (${s.casts})`);
check(s.pointerLock !== 'not tried', `mouse look ran through: ${s.pointerLock}`);
// Growth regrows a burn and heals. Start clean: a tornado still wandering from the round
// above would burn the same grass again.
const castsSoFar = s.casts;
await page.keyboard.press('KeyR');
await w('clearMonsters');
await w('god', true);
s = await state();
check(castsSoFar === 21 && s.tornadoes === 0 && s.grassArea.burnt === 0, 'R ends spells in flight and restores the grass');
await sleep(120);
s = await state();
check(s.cooldowns.star === 0 && s.cooldowns.sunlance === 0, `R ends every spell's rest (${JSON.stringify(s.cooldowns)})`);
check(s.vfx.puffs === 0 && s.vfx.shards === 0 && s.vfx.bolts === 0 && s.vfx.fires === 0 && s.vfx.mood === 0 && s.vfx.storm === 0, `R clears smoke, crystals, grass fires and the screen mood (${JSON.stringify(s.vfx)})`);
await w('teleport', ...SPOT);
await recenter();
await page.keyboard.press('Digit2');
await page.evaluate(() => (window.__wristcast.game.player.view.pitch = -0.2));
await page.mouse.click(mouse.x, mouse.y);
s = await until((st) => st.explosions > s.explosions, 4000);
const burn = s.aim.ground;
const g0 = await w('grassAt', burn[0], burn[2]);
await w('setHp', 40);
await page.keyboard.press('Digit7');
await page.mouse.down();
await sleep(600);
await page.mouse.up();
await sleep(2200);
const g1 = await w('grassAt', burn[0], burn[2]);
s = await state();
check(g0.burnt > 0.8 && g1.burnt < 0.1 && g1.lush > 0.5, `growth regrows burnt grass (burnt ${g0.burnt.toFixed(2)} -> ${g1.burnt.toFixed(2)}, lush ${g1.lush.toFixed(2)}; ${s.fireballs} fireballs, ${s.explosions} explosions, ${s.growths} growths, looking ${s.looking})`);
check(Math.hypot(burn[0] - s.aim.ground[0], burn[2] - s.aim.ground[2]) < 1, `the aim point holds steady through a blast (${burn} then ${s.aim.ground})`);
check(s.player.hp > 60, `growth heals the player (40 -> ${s.player.hp} hp)`);
await shot('07-grass.jpg');
// Growth and buildings: it melts ice, and sets whole fallen blocks back in the wall.
await w('teleport', 0, 24, 0);
await recenter();
await page.keyboard.press('Digit3');
await w('lookAtBuilding', 'Cottage', 0.4);
await page.mouse.down();
await sleep(500);
await page.mouse.up();
await until((st) => st.frozen > 0, 3000);
await sleep(1800); // let the wave pass
const iced = (await state()).frozen;
await page.keyboard.press('Digit7');
await w('lookAtBuilding', 'Cottage', 0.1);
await page.mouse.down();
await sleep(900);
await page.mouse.up();
await sleep(400);
s = await state();
check(iced > 0 && s.thawed > 0 && s.frozen < iced, `growth thaws frozen building pieces (${iced} frozen -> ${s.frozen}, ${s.thawed} thawed)`);
await page.keyboard.press('Digit2');
const blue = await w('lookAtBuilding', 'Blue cottage', 0.4);
await page.mouse.click(mouse.x, mouse.y);
await sleep(3200);
const wrecked = (await state()).destruction;
await page.keyboard.press('Digit7');
// Aim at the ground where the cottage stands (its pieces are scattered now, so a ray at
// wall height may pass straight through the gap).
await w('lookAt', blue.x, blue.y - blue.height * 0.5 + 0.05, blue.z);
await page.mouse.down();
await sleep(900);
await page.mouse.up();
await sleep(500);
s = await state();
check(s.mended > 0 && s.destruction <= wrecked, `growth sets fallen blocks back in place (${s.mended} mended, wrecked ${wrecked}% -> ${s.destruction}%; growths ${s.growths}, explosions ${s.explosions}, aimed at ${s.aim.ground}, cottage at ${blue.x},${blue.z})`);

// ------------------------------------------------------------------ monsters
/** Casts at a monster until it dies. Aims with the hook (the monster moves), casts with the mouse. */
const hunt = async (id, key, style, ms = 30000) => {
  await page.keyboard.press(key);
  const t0 = Date.now();
  let m = await w('monster', id);
  while (m && m.alive && Date.now() - t0 < ms) {
    await w('aimAtMonster', id);
    if (style === 'charge') {
      await page.mouse.down();
      await sleep(450);
      await w('aimAtMonster', id);
      await page.mouse.up();
    } else await page.mouse.click(mouse.x, mouse.y);
    await sleep(420);
    m = await w('monster', id);
  }
  return !m || !m.alive;
};
for (const [kind, dist] of [['wisp', 12], ['shaman', 16], ['golem', 16]]) {
  await w('teleport', ...SPOT);
  await w('clearMonsters');
  const id = await w('spawn', kind, dist, 0);
  await sleep(400);
  const m0 = await w('monster', id);
  const k0 = (await state())[`kills_${kind}`];
  // The monster is moving: aim and look a few times.
  let found = null;
  for (let t = 0; t < 6 && found !== kind; t++) {
    await w('aimAtMonster', id);
    await sleep(70);
    found = (await state()).aim.target;
  }
  check(found === kind, `${kind}: the reticle finds it (${m0.hp} hp, ${m0.dist} m away)`);
  if (kind === 'golem') {
    // Frost stops it in its tracks, and a frozen monster takes more damage.
    await page.keyboard.press('Digit3');
    await page.mouse.down();
    await sleep(700);
    await w('aimAtMonster', id);
    await page.mouse.up();
    await sleep(900);
    const fz = await w('monster', id);
    check(fz.frozen && fz.state === 'frozen' && fz.hp < m0.hp, `golem: frost freezes it (state ${fz.state}, ${fz.hp} hp)`);
    await shot('08-frozen-golem.jpg');
  }
  if (kind === 'shaman') {
    await sleep(1500);
    const sh = await w('monster', id);
    check(sh.dist > 9, `shaman: keeps its distance (${sh.dist} m)`);
  }
  const dead = await hunt(id, 'Digit2', 'instant');
  s = await state();
  check(dead && s[`kills_${kind}`] === k0 + 1, `${kind}: killed with fireballs (kills ${s.kills})`);
  if (kind === 'golem') check(s.debris > 0, `golem: breaks into ${s.debris} physics chunks`);
}
s = await state();
check(s.player.kills === 3 && (await page.textContent('#kills')) === '3', `kill counter shows ${await page.textContent('#kills')}`);
// The singularity drags monsters in; the cleave cuts them.
await w('teleport', ...SPOT);
await w('clearMonsters');
const pulled = await w('spawn', 'golem', 24, 7);
await w('spawn', 'shaman', 20, 0);
await sleep(300);
const p0 = await w('monster', pulled);
await page.keyboard.press('Digit5');
// Open it between the two, a few metres from the golem.
await w('lookAt', (p0.x * 2 + SPOT[0]) / 3 + 3, p0.y, (p0.z * 2 + SPOT[1]) / 3);
await page.mouse.down();
await sleep(900);
await page.mouse.up();
await sleep(2600);
await shot('09-singularity.jpg');
const p1 = await w('monster', pulled);
check(!p1 || !p1.alive || Math.hypot(p1.x - p0.x, p1.z - p0.z) > 2.5 || p1.hp < p0.hp, `singularity pulls and hurts monsters (${p1 ? `moved ${Math.hypot(p1.x - p0.x, p1.z - p0.z).toFixed(1)} m, ${p1.hp} hp` : 'consumed'})`);
await sleep(3500);
await w('clearMonsters');
const cutId = await w('spawn', 'golem', 11, 0);
await sleep(300);
await page.keyboard.press('Digit1');
await w('aimAtMonster', cutId);
const c0 = await w('monster', cutId);
await moveBy(-110, 0);
await page.mouse.down();
for (let i = 0; i < 10; i++) await moveBy(22, 0, 1);
await page.mouse.up();
await sleep(300);
const c1 = await w('monster', cutId);
check(!c1 || c1.hp < c0.hp, `cleave cuts monsters (${c0.hp} -> ${c1 ? c1.hp : 0} hp)`);

// ------------------------------------------------------------------ taking damage, dying, respawning
await w('clearMonsters');
await w('teleport', ...SPOT);
await w('god', false);
await w('setHp', 100);
await w('spawn', 'golem', 4, 0, true);
for (const sd of [-2, 2, 0]) await w('spawn', 'wisp', 5, sd, true);
let sawRed = 0;
const tHurt = Date.now();
do {
  await sleep(120);
  s = await state();
  sawRed = Math.max(sawRed, Number(await page.evaluate(() => getComputedStyle(document.querySelector('#hurt')).opacity)));
} while (s.player.hp > 60 && Date.now() - tHurt < 15000);
check(s.player.hp < 100 && s.damageTaken > 0, `monsters hurt the player (${s.player.hp} hp left, ${Math.round(s.damageTaken)} damage)`);
check(sawRed > 0.2, `the screen flashes red on a hit (overlay ${sawRed.toFixed(2)})`);
check(Number((await page.locator('#hp-fill').evaluate((e) => e.style.width)).replace('%', '')) < 100, 'the health bar drops');
await shot('10-hurt.jpg');
await w('setHp', 3);
s = await until((st) => st.player.dead, 12000);
check(s.player.dead && s.player.deaths === 1, 'the player falls at zero health');
await sleep(300);
check((await state()).monsters.chasing === 0, 'monsters give up the hunt after a kill');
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
for (const [pose, id] of [['two', 'fireball'], ['three', 'freeze'], ['rock', 'meteor'], ['pinky', 'singularity'], ['side', 'tornado'], ['down', 'growth'], ['twoSide', 'vortex'], ['threeSide', 'storm'], ['rockSide', 'sunlance'], ['pinkySide', 'star'], ['point', 'cleave']]) {
  await hold(pose, 1100);
  s = await state();
  check(s.spell === id, `holding the "${pose}" gesture selects ${id} (${s.spell})`);
}
await shot('11-hand-staff.jpg');
// The two-hand spell: both hands together gather the light, parting them fires the beam.
await hold('rockSide', 1100);
let two0 = (await state()).sunlances;
const holdTwo = async (ms) => {
  const t0 = Date.now();
  let seed = 1;
  while (Date.now() - t0 < ms) {
    await page.evaluate(([sd]) => window.__wristcast.inject('open', 0.56, 0.6, 0.18, sd, false, [0.4, 0.6]), [seed++]);
    await sleep(33);
  }
};
await holdTwo(1300);
s = await state();
check(s.spell === 'sunlance' && s.handsTogether && s.action.includes('part your hands'), `two hands held together charge the Sunlance (${s.action})`);
check(s.hands.shown === 2 && !s.hands.staff, `both hands are drawn and the staff is put away (${JSON.stringify(s.hands)})`);
await hold('open', 500, 0.56, 0.6);
s = await state();
check(s.sunlances === two0 + 1, `parting the hands fires the beam (${s.sunlances})`);
await until((st) => st.cooldowns.sunlance === 0, 5000, 50);
// With one hand in view the two-hand spell says what it needs, and does not charge.
await hold('open', 900, 0.5, 0.6);
s = await state();
check(s.action.includes('both hands') && s.sunlances === two0 + 1 && s.hands.shown === 1, `one hand alone gets a hint, not a charge (${s.action})`);
// Gathering Star: both hands raised gather it, lowering them throws it.
await hold('pinkySide', 1100);
two0 = (await state()).stars;
const holdBoth = async (ms, cy) => {
  const t0 = Date.now();
  let seed = 1;
  while (Date.now() - t0 < ms) {
    await page.evaluate(([sd, y]) => window.__wristcast.inject('open', 0.62, y, 0.16, sd, false, [0.36, y]), [seed++, cy]);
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
await holdBoth(500, 0.62);
s = await state();
check(s.stars === two0 + 1, `lowering the hands throws it (${s.stars})`);
// Let the biggest blast in the game clear before the timing-sensitive palm push below.
await until((st) => st.vfx.puffs < 30, 30000, 250);
// One hand far from the other is not "together".
await page.evaluate(() => window.__wristcast.inject('open', 0.8, 0.6, 0.14, 3, false, [0.2, 0.6]));
await sleep(120);
check(!(await state()).handsTogether, 'two hands held apart do not charge it');
await hold('open', 300);
// Charge spells: fist, then open.
await hold('three', 1100);
let n0 = (await state()).freezes;
await hold('fist', 1100, 0.45, 0.6);
s = await state();
check(s.spell === 'freeze' && s.action.startsWith('Charging'), `a fist charges (${s.action})`);
await hold('open', 600, 0.45, 0.6);
s = await state();
check(s.freezes === n0 + 1, `fist then open releases a frost wave (${s.freezes})`);
await hold('rock', 1100);
n0 = (await state()).meteors;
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
check(s.fireballs === n0 + 1, `a palm push throws a fireball (${s.fireballs})`);
// Cleave: point, pinch and drag, let go.
await hold('point', 1100);
await hold('point', 300, 0.3, 0.6);
n0 = (await state()).cuts;
await hold('pinch', 200, 0.3, 0.6);
for (let i = 0; i <= 12; i++) {
  await inject('pinch', 0.3 + i * 0.03, 0.6 - i * 0.012, 0.18, 70 + i);
  await sleep(33);
}
await hold('point', 400, 0.66, 0.45);
s = await state();
check(s.cuts === n0 + 1, `pinch, drag and release performs a cut (${s.cuts} cuts)`);
await w('clearHand');
await sleep(500);
s = await state();
check(s.gesture === 'none', `hand lost is reported after the grace period (${s.gesture})`);
await page.evaluate(() => window.__wristcast.enter('mouse'));

// ------------------------------------------------------------------ reset
await w('waves', true);
await page.keyboard.press('KeyR');
await sleep(900);
s = await state();
check(s.pieces === initialPieces, `R rebuilds every building (${s.pieces} pieces)`);
check(s.player.kills === 0 && s.player.hp === 100 && s.casts === 0 && s.debris === 0, 'R clears the score, health, counters and rubble');
check(s.grassArea.burnt === 0 && s.grassArea.frozen === 0 && s.grassArea.lush === 0, 'R restores the grass');
check(s.monsters.total > 25, `R refills the camps (${s.monsters.total} monsters)`);
check(s.destruction === 0, `destruction resets (${s.destruction}%)`);
// Default play, with camps and waves on: a wave arrives and hunts the player, a cleared camp
// refills while the player is away, and the population stays under the cap.
await w('god', true);
const campTotal = s.monsters.total;
await w('hurry', 2);
s = await until((st) => st.wave >= 1 && st.monsters.chasing > 0, 8000);
check(s.wave === 1 && s.monsters.total > campTotal && s.monsters.chasing > 0, `a wave arrives and hunts the player (wave ${s.wave}, ${s.monsters.chasing} hunting, ${s.monsters.total} monsters)`);
check((await page.textContent('#center-hint')).includes('Wave 1'), 'the wave is announced');
const cleared = await w('clearCamp', 3);
await w('teleport', -230, 200, 0);
await sleep(600);
const afterClear = (await state()).monsters.total;
await w('hurry', 999);
s = await until((st) => st.monsters.total >= afterClear + cleared, 6000);
check(cleared > 0 && s.monsters.total >= afterClear + cleared, `a cleared camp refills while the player is away (${cleared} killed, ${afterClear} -> ${s.monsters.total})`);
// Let the world run by itself for a while: the pack reaches the player and fights.
await w('teleport', 0, 24, 0);
await w('hurry', 1);
await sleep(14000);
s = await state();
check(s.wave >= 2 && s.monsters.total <= 52 && s.errors.length === 0 && s.fps > 0, `default play keeps running: wave ${s.wave}, ${s.monsters.total} monsters (cap 52), ${s.errors.length} errors`);
await w('clearMonsters');
// A woken building that nobody hit must stay standing: overlapping parts (windows, beams)
// would be pushed out by the physics and fly off. The hamlet stands on a hill pad, so this
// also proves the pads are flat and the buildings sit on them.
for (const name of ['Cottage', 'Tower', 'Blue cottage', 'Fisher house', 'Quarry stones']) {
  const st = await page.evaluate((n) => window.__wristcast.settle(n), name);
  check(st && st.glass < 0.3 && st.max < 2, `${name} stands when woken: windows stay on (${st?.glass} m), max drift ${st?.max} m`);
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
await page.keyboard.press('Digit4');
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
await page.fill('#volume', '35');
s = await state();
check(!s.audio.muted && Math.abs(s.audio.volume - 0.35) < 0.01, `the volume slider sets the level (${s.audio.volume})`);
await page.fill('#volume', '80');

// ------------------------------------------------------------------ developer mode
// Hidden until asked for; a custom sound in a slot replaces the default, a spell can be renamed.
check((await page.locator('#dev').count()) === 0, 'developer mode is not in the page until it is asked for');
await page.keyboard.press('Backquote');
await page.waitForSelector('#dev.open', { timeout: 5000 });
s = await state();
check(s.dev.open && (await page.evaluate(() => document.pointerLockElement === null)), 'backquote opens developer mode and frees the mouse');
check((await page.locator('#dev .slot').count()) >= 20 && (await page.locator('#dev input[data-name]').count()) === 11, 'it lists every spell with a name field and its sound slots');
/** A 0.4 s 880 Hz tone as a 16-bit mono WAV. */
const testWav = (() => {
  const rate = 22050, n = Math.floor(rate * 0.4);
  const b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(Math.sin((i / rate) * 880 * 2 * Math.PI) * 0.7 * 32767 * Math.min(1, i / 200, (n - i) / 200)), 44 + i * 2);
  return b;
})();
await page.setInputFiles('#dev input[type=file][data-slot="growth.cast"]', { name: 'test-tone.wav', mimeType: 'audio/wav', buffer: testWav });
s = await until((st) => st.dev.live.includes('growth.cast'), 5000, 100);
check(s.dev.live.includes('growth.cast') && s.dev.sounds.includes('growth.cast') && (await page.textContent('#dev .slot[data-slot="growth.cast"] .file')) === 'test-tone.wav', `a wav chosen for a slot is decoded and stored (${JSON.stringify(s.dev.sounds)}, persistent ${s.dev.persistent})`);
await sleep(600);
await w('audioPeak');
await sleep(500);
const devQuiet = await w('audioPeak');
let plays0 = (await state()).audio.overridePlays;
await page.click('#dev button[data-play="growth.cast"]');
await sleep(450);
let devPeak = await w('audioPeak');
s = await state();
check(s.audio.overridePlays === plays0 + 1 && devPeak > 0.15 && devPeak > devQuiet * 2, `Play sounds the custom file through the output (peak ${devPeak.toFixed(3)} against ${devQuiet.toFixed(3)} before)`);
// A file that is not sound is refused, and the slot keeps what it had.
await page.setInputFiles('#dev input[type=file][data-slot="growth.cast"]', { name: 'broken.wav', mimeType: 'audio/wav', buffer: Buffer.from('this is not a wav file at all') });
await sleep(500);
check((await page.textContent('#dev .slot[data-slot="growth.cast"] .file')).includes('could not be read') && (await state()).dev.live.includes('growth.cast'), 'a file that is not sound is refused with a message');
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
await page.evaluate(() => { const r = document.querySelector('#dev input[data-volume="growth.cast"]'); r.value = '1.5'; r.dispatchEvent(new Event('input', { bubbles: true })); });
await page.fill('#dev input[data-name="growth"]', '  Green   Thumb ');
await page.press('#dev input[data-name="growth"]', 'Tab');
// The name is stored first, then drawn: wait for the bar itself.
await page.waitForFunction(() => document.querySelector('.spell[data-spell="growth"] .name')?.textContent === 'Green Thumb', null, { timeout: 4000 }).catch(() => {});
s = await state();
check(s.dev.names.growth === 'Green Thumb' && s.dev.volumes['growth.cast'] === 1.5 && (await page.textContent('.spell[data-spell="growth"] .name')) === 'Green Thumb', `renaming a spell changes the spell bar (${await page.textContent('.spell[data-spell="growth"] .name')}); slot volume ${s.dev.volumes['growth.cast']}`);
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
await page.keyboard.press('Digit7');
plays0 = (await state()).audio.overridePlays;
await page.mouse.down();
await sleep(700);
await page.mouse.up();
await sleep(300);
s = await state();
check(s.audio.overridePlays === plays0 + 1 && s.growths > 0, `casting the renamed spell plays the custom sound in the game (${s.audio.overridePlays - plays0} custom play)`);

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
await page.click('#quality');
await sleep(400);
const med = await state();
check(med.quality === 'medium' && !med.ao && med.shadowMap === 2048 && med.grass < hi.grass, `quality button switches to Medium (grass ${med.grass}, shadow ${med.shadowMap})`);
await page.click('#quality');
await sleep(400);
const lo = await state();
check(lo.quality === 'low' && !lo.ao && lo.shadowMap === 1024 && lo.grass < med.grass, `Low: no AO, 1024 shadow map, fewer blades (grass ${lo.grass})`);
check((await page.textContent('#quality')).includes('Low'), 'quality button label shows Low');
// Space after clicking a HUD button must jump, not press the button again.
await page.keyboard.press('Space');
await sleep(200);
check((await state()).quality === 'low', 'Space after a button click does not press the button again');
// Spells still work after the switch.
await recenter();
await page.keyboard.press('Digit2');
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
await page.waitForFunction(() => document.querySelector('.spell[data-spell="growth"] .name')?.textContent === 'Green Thumb', null, { timeout: 4000 }).catch(() => {});
s = await until((st) => st.dev.sounds.includes('growth.cast'), 4000, 100);
check(s.dev.sounds.includes('growth.cast') && s.dev.names.growth === 'Green Thumb' && s.dev.volumes['growth.cast'] === 1.5 && (await page.textContent('.spell[data-spell="growth"] .name')) === 'Green Thumb', `the custom sound, its volume and the name survive a reload (${JSON.stringify(s.dev.sounds)}, ${JSON.stringify(s.dev.names)})`);
await page.keyboard.press('Backquote');
await page.waitForSelector('#dev.open', { timeout: 5000 });
s = await until((st) => st.dev.live.includes('growth.cast'), 6000, 100);
await sleep(400);
await w('audioPeak');
plays0 = s.audio.overridePlays;
await page.click('#dev button[data-play="growth.cast"]');
await sleep(450);
devPeak = await w('audioPeak');
s = await state();
check(s.dev.live.includes('growth.cast') && s.audio.overridePlays === plays0 + 1 && devPeak > 0.15, `after the reload it is decoded again and plays (peak ${devPeak.toFixed(3)})`);
await page.click('#dev-reset-all');
await page.waitForFunction(() => document.querySelector('.spell[data-spell="growth"] .name')?.textContent === 'Growth', null, { timeout: 8000 }).catch(() => {});
s = await until((st) => st.dev.sounds.length === 0 && st.dev.live.length === 0 && !st.dev.names.growth, 5000, 100);
check(s.dev.sounds.length === 0 && s.dev.live.length === 0 && Object.keys(s.dev.names).length === 0 && (await page.textContent('.spell[data-spell="growth"] .name')) === 'Growth', 'Reset all puts every sound and name back');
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
await p2.keyboard.press('Digit0');
await sleep(1600);
cs = await p2.evaluate(() => window.__wristcast.state());
check(cs.spell === 'sunlance' && cs.tracker.looksFor === 2 && cs.tracker.frames > frames0 + 5, `picking a two-hand spell switches the tracker to two hands and it keeps running (${cs.tracker.frames - frames0} more detections)`);
await p2.keyboard.press('Digit2');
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
  check((await lp.evaluate(() => window.__wristcast.state())).casts === 0 + (l2.spell === 'cleave' ? 0 : 1), 'real pointer lock: the next click goes to the spell');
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
  check(lockErrors.length === 0, `real pointer lock: console errors ${lockErrors.length}${lockErrors.length ? '\n  ' + lockErrors.join('\n  ') : ''}`);
  await lb.close();
} else console.log('SKIP  real pointer lock (needs a visible window: run with --headed)');
server?.kill();
console.log(failures.length ? `\n${failures.length} check(s) failed:\n  ${failures.join('\n  ')}` : '\nAll checks passed');
process.exit(failures.length ? 1 : 0);

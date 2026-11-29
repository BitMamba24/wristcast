// Review shots of single assets and looks: fixed viewpoints, set up through the test hook.
// Usage: node scripts/review.mjs <url> --out <dir> [--only a,b] [--quality high] [--prefix NN-]
import { chromium } from 'playwright-core';
import { mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const args = process.argv.slice(2);
const opt = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const url = args.find((a) => a.startsWith('http')) ?? 'http://localhost:4317/';
const outDir = opt('--out', 'e2e-out/review');
const only = opt('--only', '').split(',').filter(Boolean);
const quality = opt('--quality', 'high');
const hud = args.includes('--hud');
mkdirSync(outDir, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await chromium.launch({ headless: !args.includes('--headed'), args: ['--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--use-angle=metal', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });
const page = await browser.newPage({ viewport: { width: Number(opt('--width', '1440')), height: Number(opt('--height', '900')) }, deviceScaleFactor: 1 });
const errors = [];
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('pageerror', (e) => errors.push(String(e)));
await page.addInitScript((q) => { localStorage.setItem('wristcast.quality', q); localStorage.setItem('wristcast.help', '1'); }, quality);
await page.goto(url + (url.includes('?') ? '&' : '?') + 'nolock', { waitUntil: 'load' });
await page.evaluate(() => window.__wristcast.ready());
await page.click('#btn-mouse');
await sleep(800);
await page.mouse.click(720, 450);
await sleep(400);
if (!hud) await page.addStyleTag({ content: '#hud > * { display: none !important; }' });
else await page.addStyleTag({ content: '#center-hint, #look-hint { display: none !important; }' });
const w = (fn, ...a) => page.evaluate(([f, a]) => window.__wristcast[f](...a), [fn, a]);
const ev = (code) => page.evaluate(code);
const shot = async (name) => {
  const path = join(outDir, `${name}.jpg`);
  for (const q of [88, 80, 72, 62, 50]) {
    await page.screenshot({ path, type: 'jpeg', quality: q, scale: 'css' });
    if (statSync(path).size <= 500 * 1024) break;
  }
  console.log(path);
};
/** Camera at (x, z), eye raised by `up`, looking at a point. */
const view = async (x, z, lx, ly, lz, up = 0) => {
  await w('teleport', x, z, 0);
  await sleep(250);
  if (up) await ev(`window.__wristcast.game.eyeLift = ${up}`);
  else await ev(`window.__wristcast.game.eyeLift = 0`);
  await sleep(50);
  await w('lookAt', lx, ly, lz);
  await sleep(700);
};
const scenes = {
  spawn: async () => { await w('clearMonsters'); await view(0, 24, 0, 3, -11); await shot('world-spawn'); },
  meadow: async () => { await w('clearMonsters'); await view(-40, 60, -80, 4, 110); await shot('world-meadow'); },
  sky: async () => { await w('clearMonsters'); await view(0, 24, -60, 30, -30); await shot('world-sky'); },
  sun: async () => { await w('clearMonsters'); await view(30, 40, 30 - 62, 40 + 55, 40 - 30); await shot('world-sunrays'); },
  hill: async () => { await w('clearMonsters'); await view(60, 80, 0, 0, 0); await shot('world-hilltop'); },
  trees: async () => { await w('clearMonsters'); const t = await ev(`(() => { const g = window.__wristcast.game; const k = {}; for (const s of g.env.trees) { if (!k[s.kind] || Math.hypot(s.x, s.z) < Math.hypot(k[s.kind].x, k[s.kind].z)) k[s.kind] = { x: s.x, y: s.y, z: s.z }; } return k; })()`);
    for (const [k, name] of [[0, 'oak'], [1, 'pine'], [2, 'blossom'], [3, 'birch']]) { const s = t[k]; if (!s) continue; await view(s.x + 9, s.z + 9, s.x, s.y + 4, s.z); await shot(`tree-${name}`); } },
  forest: async () => { await w('clearMonsters'); await view(-60, 70, -120, 6, 40); await shot('world-forest'); },
  river: async () => { await w('clearMonsters'); await view(40, 22, 110, 0, 8); await shot('world-river'); },
  castle: async () => { await w('clearMonsters'); await view(46, -44, 46, 9, -80, 1); await shot('castle-front'); await view(86, -40, 46, 6, -80, 6); await shot('castle-side'); },
  houses: async () => { await w('clearMonsters'); await view(12, 8, 6, 2.5, -8); await shot('houses-close'); await view(-2, -34, 6, 2, -14, 3); await shot('houses-back'); },
  mill: async () => { await w('clearMonsters'); await view(-36, -12, -54, 6, -30); await shot('windmill'); },
  bridge: async () => { await w('clearMonsters'); await view(9, 22, 0, 0.5, 10); await shot('bridge'); await view(22, 30, 30, 0.5, 20); await shot('fence'); },
  ruins: async () => { await w('clearMonsters'); await view(-30, 40, -46, 2, 54); await shot('stone-circle'); await view(30, 8, 20, 2, -2); await shot('ruins'); },
  hud: async () => {
    await w('giants', true); await view(0, 24, 0, 3, -11); await sleep(5200); await shot('hud-play');
    await page.keyboard.press('Digit8'); await page.mouse.down(); await sleep(1500); await shot('hud-charging'); await page.mouse.up(); await sleep(2500); await shot('hud-cooldown');
    await page.click('#settings-btn'); await sleep(300); await shot('hud-settings'); await page.click('#settings-btn');
    await page.keyboard.press('?'); await sleep(400); await shot('hud-help'); await page.keyboard.press('Escape');
  },
  smash: async () => {
    await w('clearMonsters'); await w('god', true);
    console.log('world', JSON.stringify(await ev('window.__wristcast.state().world')));
    // A meteor into the thickest wood near the start.
    const t = await ev(`(() => { const g = window.__wristcast.game; let best = null, bn = 0; for (const s of g.env.trees) { if (s.kind === 4 || Math.hypot(s.x, s.z) > 150) continue; let n = 0; for (const o of g.env.trees) if (o.kind !== 4 && Math.hypot(o.x - s.x, o.z - s.z) < 14) n++; if (n > bn) { bn = n; best = { x: s.x, y: s.y, z: s.z, n }; } } return best; })()`);
    await view(t.x + 24, t.z + 24, t.x, t.y + 2, t.z);
    await shot('smash-forest-before');
    await page.keyboard.press('Digit2'); await page.mouse.down(); await sleep(1200); await page.mouse.up();
    await page.waitForFunction(() => window.__wristcast.state().explosions > 0, null, { timeout: 15000 });
    await sleep(350); await shot('smash-forest-blast'); await sleep(2600); await shot('smash-forest-after');
    console.log('after meteor', JSON.stringify(await ev('window.__wristcast.state().world')));
    await page.keyboard.press('KeyR'); await sleep(500); await w('clearMonsters');
    // The giant walks through the village to reach the player.
    await w('teleport', 0, 24, 0); await sleep(300);
    const id = await w('spawn', 'golem', 62, 4);
    for (let i = 0; i < 3; i++) { await sleep(9000); await w('aimAtMonster', id); await sleep(200); await shot('smash-giant-' + (i + 1)); }
    console.log('after giant', JSON.stringify(await ev('window.__wristcast.state().world')), JSON.stringify(await ev('({t: window.__wristcast.state().trampled, f: window.__wristcast.state().treesFelled, fps: window.__wristcast.state().fps})')));
    await page.keyboard.press('KeyR'); await sleep(600);
    console.log('after R', JSON.stringify(await ev('window.__wristcast.state().world')));
  },
  juice: async () => {
    await w('clearMonsters'); await w('god', true); await view(0, 24, 0, 0.5, -4);
    // Charging the staff: aura, tremble, dust and stones lifting, speed lines.
    await page.keyboard.press('Digit2'); await sleep(500); await page.mouse.down(); await sleep(1050); await shot('fx-charge-staff');
    await ev('window.__wristcast.game.impactFrame.hold = true');
    await page.mouse.up();
    await page.waitForFunction(() => window.__wristcast.state().juice.impactFrames > 0, null, { timeout: 15000 });
    await sleep(60); await shot('fx-impact-frame');
    await ev('window.__wristcast.game.impactFrame.hold = false'); await sleep(120); await shot('fx-meteor-blast'); await sleep(500); await shot('fx-meteor-rings'); await sleep(3500);
    await page.keyboard.press('KeyR'); await sleep(400); await w('clearMonsters');
    // Charging bare hands.
    await page.keyboard.press('Digit8'); await sleep(900); await page.mouse.down(); await sleep(3900); await shot('fx-charge-hands'); await page.mouse.up(); await sleep(350); await shot('fx-star-thrown');
    await page.waitForFunction(() => window.__wristcast.state().explosions > 0, null, { timeout: 15000 }); await sleep(180); await shot('fx-star-blast'); await sleep(900); await shot('fx-star-after'); await sleep(3000);
    await page.keyboard.press('KeyR'); await sleep(400); await w('clearMonsters');
    // Storm Edge dash: speed lines.
    await page.keyboard.press('Digit6'); await sleep(900); await page.mouse.down(); await page.mouse.up(); await sleep(140); await shot('fx-dash-speed-lines'); await sleep(1500);
    await page.keyboard.press('Digit1'); await sleep(600); await page.mouse.down(); await page.mouse.up();
    await page.waitForFunction(() => window.__wristcast.state().explosions > 0, null, { timeout: 15000 }); await sleep(70); await shot('fx-fireball-burst');
  },
  hand: async () => {
    await w('clearMonsters'); await view(0, 24, 0, 3, -11);
    await page.keyboard.press('Digit5'); await sleep(900); await page.mouse.down(); await sleep(900); await shot('hand-vortex'); await page.mouse.up(); await sleep(1200);
    await page.keyboard.press('Digit7'); await sleep(900); await page.mouse.down(); await sleep(1000); await shot('hands-sunlance'); await page.mouse.up(); await sleep(2600);
    await page.keyboard.press('Digit1'); await sleep(900);
  },
  golem: async () => {
    await w('clearMonsters'); await w('god', true); await w('teleport', -30, 60, 0); await sleep(300);
    const id = await w('spawn', 'golem', 16, 0); await ev(`(() => { const g = window.__wristcast.game; const m = g.monsterMgr.list[0]; m.freeze = true; m.yaw = Math.atan2(g.player.pos.x - m.feet.x, g.player.pos.z - m.feet.z); })()`);
    await sleep(400); await w('aimAtMonster', id); await sleep(600); await shot('golem-close');
    await w('teleport', -30, 80, 0); await sleep(200); await w('aimAtMonster', id); await sleep(600); await shot('golem-mid');
    await ev(`(() => { const g = window.__wristcast.game; const m = g.monsterMgr.list[0]; m.freeze = false; })()`);
    await w('teleport', -30, 105, 0); await sleep(1500); await w('aimAtMonster', id); await sleep(300); await shot('golem-world');
  },
};
for (const [name, fn] of Object.entries(scenes)) {
  if (only.length && !only.includes(name)) continue;
  await fn();
}
if (errors.length) console.log('ERRORS', [...new Set(errors)].slice(0, 8));
await browser.close();

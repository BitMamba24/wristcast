import './style.css';
import * as THREE from 'three';
import { Game } from './game/game';
import { SPELL_KEYS, spellForKey, type Spell } from './game/spells';
import { DevMode } from './dev/panel';
import { bareHands } from './game/handPoses';
import type { HandTracker } from './tracking/tracker';
import { GESTURE_NAMES } from './tracking/gestures';
import { synthHand, toImageSpace, POSES, type PoseName } from './tracking/synth';
import { sharedUniforms } from './game/materials';
import type { MonsterKind } from './game/monsterAI';
import { hudBlocksGame, hudReduce, initialHud, loadHelpSeen, saveHelpSeen, type HudAction } from './hudState';
import { SpellBar, replay } from './ui/spellbar';
import { CombatFeedback } from './ui/combat';
import { Vitals } from './ui/vitals';
import { CAST_VIEW } from './game/castView';

declare const __BUILD__: string;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

const canvas = $<HTMLCanvasElement>('#scene');
const hud = $<HTMLDivElement>('#hud');
const start = $<HTMLDivElement>('#start');
const status = $<HTMLParagraphElement>('#start-status');
const pip = $<HTMLDivElement>('#pip');
const pipHint = $<HTMLDivElement>('#pip-hint');
const pipGesture = $<HTMLDivElement>('#pip-gesture');
const gestureName = $<HTMLSpanElement>('#gesture-name');
const centerHint = $<HTMLDivElement>('#center-hint');
const lookHint = $<HTMLDivElement>('#look-hint');
const chargeEl = $<HTMLDivElement>('#charge');
const chargeFill = chargeEl.querySelector('.fill') as HTMLDivElement;
const chargeLabel = $<HTMLSpanElement>('#charge-label');
const reticle = $<HTMLDivElement>('#reticle');
const swipeGuide = $<HTMLDivElement>('#swipe-guide');
const hurtEl = $<HTMLDivElement>('#hurt');
const video = $<HTMLVideoElement>('#video');
const skeleton = $<HTMLCanvasElement>('#skeleton');
const sk = skeleton.getContext('2d')!;
const soundBtn = $<HTMLButtonElement>('#sound');
const volume = $<HTMLInputElement>('#volume');
const qualityBtn = $<HTMLButtonElement>('#quality');
const spellbar = $<HTMLDivElement>('#spellbar');
const spellName = $<HTMLDivElement>('#spell-name');
const sunHint = $<HTMLDivElement>('#sun-hint');
const helpEl = $<HTMLDivElement>('#help');
const settingsEl = $<HTMLDivElement>('#settings');
const settingsBtn = $<HTMLButtonElement>('#settings-btn');
const previewBtn = $<HTMLButtonElement>('#preview-btn');
const firstRun = $<HTMLDetailsElement>('#first-run');
const edgeEls = { l: $<HTMLDivElement>('#edge-l'), r: $<HTMLDivElement>('#edge-r'), t: $<HTMLDivElement>('#edge-t'), b: $<HTMLDivElement>('#edge-b') };
const QUALITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' } as const;

let calibrated = false;
let calibrateSince = 0;
let hintTimer = 0;

const game = new Game(canvas, {
  onSpell(s) {
    const sp = game.current;
    bar.setActive(s);
    // One colour for everything that belongs to the picked spell: reticle, charge, name.
    hud.style.setProperty('--c', sp.color);
    if (spellName.textContent !== sp.name) {
      spellName.textContent = sp.name;
      replay(spellName, 'changed');
    }
    if (game.mode === 'mouse') showHint(`${sp.name}: ${sp.hint.mouse}`, 2000);
    else if (game.mode === 'camera') showHint(sp.name, 1100);
  },
  onGesture(state, action) {
    const label = state.label;
    gestureName.textContent = label === 'open' ? 'Open palm: ready' : GESTURE_NAMES[label];
    pipGesture.classList.toggle('live', label !== 'none' && !state.lost);
    pipGesture.classList.toggle('lost', state.lost);
    if (game.mode !== 'camera') return;
    // A successful solar grab already demonstrates tracking before the first open palm.
    if (game.spell === 'sunfall' && game.sunfall.phase === 'pulling') calibrated = true;
    if (!calibrated) {
      if (label === 'open') {
        if (!calibrateSince) calibrateSince = performance.now();
        if (performance.now() - calibrateSince > 500) {
          calibrated = true;
          showHint('Ready. Move your hand to aim; W A S D to walk.', 3000);
        }
      } else calibrateSince = 0;
      pipHint.textContent = label === 'none' ? 'Hold your hand up, palm toward the screen' : 'Open your hand fully';
      return;
    }
    pipHint.textContent = label === 'none' ? 'Hand lost: hold it up in view' : state.lost ? 'Looking for your hand...' : action || game.current.hint.ready;
  },
  onDwell(spell, progress) {
    bar.setDwell(spell, progress);
  },
  onCharge(level) {
    // Called every frame of a charge: write only what changed.
    const pct = Math.round(level * 100);
    if (pct === chargeShown) return;
    chargeShown = pct;
    const full = level >= 0.995;
    chargeEl.classList.toggle('on', level > 0);
    chargeEl.classList.toggle('full', full);
    chargeFill.style.width = `${pct}%`;
    if (level > 0) chargeLabel.textContent = full ? `${game.current.name} at full strength` : `Charging ${game.current.name}`;
    reticle.style.setProperty('--p', (pct / 100).toFixed(2));
    reticle.classList.toggle('full', full);
  },
  onMessage(text, ms) {
    showHint(text, ms);
  },
  onHit(amount, lethal, at) {
    // `at` is the giant's own position vector: it is turned into a screen point here and now.
    combat.hit(amount, lethal, game.screenOf(at), performance.now() / 1000);
    game.sfx.hitConfirm(lethal);
  },
  onDash(readyIn) {
    combat.dash(readyIn, performance.now() / 1000);
  },
});
let chargeShown = 0;

// The spell bar is built from the spell list, so a new spell module shows up by itself.
const spellTitle = (sp: Spell, key: string) => `${sp.name} (key ${key}, or hold the "${GESTURE_NAMES[sp.gesture]}" gesture)`;
const bar = new SpellBar(spellbar, game.spells, SPELL_KEYS, spellTitle, (id, b) => {
  game.sfx.unlock();
  game.setSpell(id);
  b.blur(); // or Space (jump) would press the focused button again
  syncSound();
}, () => game.sfx.cooldownReady());

// Buttons tick under the pointer and click when pressed (the spell medallions have their own sound).
let hovered: Element | null = null;
document.addEventListener('pointerover', (e) => {
  const b = (e.target as Element).closest?.('button') ?? null;
  if (b && b !== hovered) game.sfx.uiHover();
  hovered = b;
});
document.addEventListener('click', (e) => {
  if ((e.target as Element).closest?.('button:not(.spell)')) game.sfx.uiClick();
});
const combat = new CombatFeedback(reticle, $<HTMLDivElement>('#dmg'), $<HTMLDivElement>('#felled'), $<HTMLElement>('#dash-pip'));
const vitals = new Vitals({
  vitals: $('#vitals'), hp: $('#hp'), hpFill: $('#hp-fill'), hpTrail: $('#hp-trail'), hpText: $('#hp-text'), slain: $('#slain'), kills: $('#kills'),
  boss: $('#boss'), bossBar: $('#boss-bar'), bossFill: $('#boss-fill'), bossTrail: $('#boss-trail'), bossDist: $('#boss-dist'),
});

/** Spell names can be changed in developer mode: redraw them on the bar. */
function renderSpellNames() {
  bar.renderNames();
  spellName.textContent = game.current.name;
}
// Hidden developer mode: backquote, or ?dev=1.
const dev = new DevMode(game, renderSpellNames, () => {
  // Where the mouse looks without a lock (?nolock), stop looking: the panel needs it.
  if (freeLook && game.looking) {
    game.looking = false;
    syncLook();
  }
});
if (new URLSearchParams(location.search).get('dev') === '1') void dev.toggle(true);
// Stored custom sounds need the sound engine, which starts on the first key or click.
const devSounds = window.setInterval(() => {
  if (!game.sfx.ready) return;
  window.clearInterval(devSounds);
  void dev.decodeStored();
}, 300);

// ---------------------------------------------------------------- thin HUD: help, settings, preview

let hudState = initialHud(loadHelpSeen());

/** The spells word their hints with and without a capital: on the page each starts with one. */
const sentence = (t: string) => (t ? t[0].toUpperCase() + t.slice(1) : t);
/** The controls, written from the spell list so they never go stale. */
function controlsHtml() {
  const rows = game.spells
    .map((sp, i) => `<tr><td>${SPELL_KEYS[i] ?? ''}</td><td>${sp.name}</td><td>${sentence(sp.hint.mouse)}</td><td class="cam-only">Hold “${GESTURE_NAMES[sp.gesture].toLowerCase()}” to pick it. ${sentence(sp.hint.hand)}</td></tr>`)
    .join('');
  return `<dl>
    <dt>Turn</dt><dd><b>Mouse or ←/→ to turn</b>. A and D turn too. Click the scene to take the mouse, or hold the button and drag. Esc frees it.</dd>
    <dt>Walk</dt><dd>W and S, or ↑ and ↓, walk forward and back, so W with D walks while turning right. Q and E step sideways. Hold Shift to sprint, tap it to dash. Space jumps, and again in the air for a second jump.</dd>
    <dt>Spells</dt><dd>${SPELL_KEYS.slice(0, -1).join(' ')} and ${SPELL_KEYS[SPELL_KEYS.length - 1]} pick a spell, or click its medallion.</dd>
    <dt>Other keys</dt><dd>R puts the valley back as it was. M turns the sound off and on. H hides the webcam picture. ? opens this page.</dd>
    <dt>Webcam</dt><dd>Hold your hand up, palm to the screen, and move it to aim. A hand near the edge of the picture turns the view that way, and that edge lights up. Hold a gesture for half a second to pick its spell.</dd>
  </dl>
  <table><thead><tr><th></th><th>Spell</th><th>With the mouse</th><th class="cam-only">With your hand</th></tr></thead><tbody>${rows}</tbody></table>`;
}
function renderControls() {
  document.querySelectorAll<HTMLDivElement>('.controls').forEach((el) => {
    el.innerHTML = controlsHtml();
    el.classList.toggle('cam', game.mode !== 'mouse');
  });
}
function hudAct(a: HudAction) {
  const before = hudState;
  hudState = hudReduce(hudState, a);
  helpEl.hidden = !hudState.help;
  settingsEl.hidden = !hudState.settings;
  settingsBtn.setAttribute('aria-expanded', String(hudState.settings));
  pip.classList.toggle('hidden-preview', !hudState.preview);
  previewBtn.textContent = hudState.preview ? 'Hide webcam preview' : 'Show webcam preview';
  if (hudState.help && !before.help) {
    // The sheet needs the mouse: let go of the scene and of anything half cast.
    renderControls();
    releaseKeys();
    if (game.mode !== 'none') game.pointerUp();
    if (document.pointerLockElement) document.exitPointerLock();
    if (freeLook && game.looking) {
      game.looking = false;
      syncLook();
    }
  }
}
$('#help-btn').addEventListener('click', (e) => {
  hudAct('toggleHelp');
  (e.currentTarget as HTMLElement).blur();
});
$('#help-close').addEventListener('click', () => hudAct('close'));
helpEl.addEventListener('click', (e) => e.target === helpEl && hudAct('close'));
settingsBtn.addEventListener('click', () => {
  hudAct('toggleSettings');
  settingsBtn.blur();
});
// Head bob, lean and speed lines off: follows the browser's setting until the player chooses.
const motionBox = $<HTMLInputElement>('#reduced-motion');
motionBox.checked = game.reducedMotion;
motionBox.addEventListener('change', () => game.setReducedMotion(motionBox.checked));

previewBtn.addEventListener('click', () => {
  hudAct('togglePreview');
  previewBtn.blur();
});
firstRun.open = hudState.firstRun;
renderControls();

function showHint(text: string, ms: number) {
  centerHint.textContent = text;
  centerHint.classList.add('on');
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => centerHint.classList.remove('on'), ms);
}

// ---------------------------------------------------------------- mouse look and casting

/** True once the browser refused pointer lock: the mouse still looks, without the lock. */
let freeLook = new URLSearchParams(location.search).has('nolock');

function syncLook() {
  canvas.classList.toggle('looking', game.looking);
  lookHint.classList.toggle('on', game.mode === 'mouse' && !game.looking);
  reticle.classList.toggle('off', game.mode === 'mouse' && !game.looking);
}
/** A lock has worked at least once in this page: a later refusal is temporary. */
let everLocked = false;
function fallbackLook() {
  // Chrome refuses to lock again for a moment after Esc. That is not "no pointer lock":
  // the player just clicks again. Only a browser that never locks gets free look.
  if (everLocked) return;
  freeLook = true;
  if (game.mode !== 'none') game.looking = true;
  syncLook();
}
function engageLook() {
  if (game.mode === 'none' || game.looking) return;
  if (freeLook) {
    game.looking = true;
    syncLook();
    return;
  }
  try {
    // Chrome returns a promise and rejects it when it will not lock (for example right
    // after Esc); older browsers return nothing and fire pointerlockerror.
    const r = canvas.requestPointerLock() as unknown as Promise<void> | undefined;
    r?.catch?.(() => fallbackLook());
  } catch {
    fallbackLook();
  }
}
document.addEventListener('pointerlockchange', () => {
  if (freeLook) return;
  game.looking = document.pointerLockElement === canvas;
  if (game.looking) everLocked = true;
  if (!game.looking) {
    game.pointerUp();
    releaseKeys();
  }
  syncLook();
});
document.addEventListener('pointerlockerror', () => fallbackLook());
/** The left button is down on the scene: until the mouse is taken, dragging turns the view. */
let dragging = false;
canvas.addEventListener('mousedown', (e) => {
  if (game.mode === 'none' || e.button !== 0) return;
  game.sfx.unlock();
  syncSound();
  dragging = true;
  // The click that takes the mouse never casts. With the webcam the hand casts, so there a
  // click only ever takes the mouse for looking.
  if (!game.looking) engageLook();
  else if (game.mode === 'mouse') game.pointerDown();
});
window.addEventListener('mouseup', (e) => {
  if (e.button !== 0) return;
  dragging = false;
  if (game.mode === 'mouse') game.pointerUp();
});
document.addEventListener('mousemove', (e) => {
  // The mouse turns the view in every mode: once it is taken (locked, or free look where
  // the browser will not lock), and before that while the button is held (drag).
  if (game.mode !== 'none' && (game.looking || dragging)) game.look(e.movementX, e.movementY);
});
canvas.addEventListener('contextmenu', (e) => e.preventDefault());

// ---------------------------------------------------------------- keys

const down = new Set<string>();
const MOVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight', 'Space', 'KeyQ', 'KeyE'];
function syncMove() {
  const k = (c: string) => (down.has(c) ? 1 : 0);
  game.input.forward = Math.max(k('KeyW'), k('ArrowUp')) - Math.max(k('KeyS'), k('ArrowDown'));
  // A and D (and the left and right arrows) turn, so W with D walks forward while turning
  // right. Q and E step sideways.
  game.input.right = k('KeyE') - k('KeyQ');
  game.input.sprint = down.has('ShiftLeft') || down.has('ShiftRight');
  game.input.turn = Math.max(k('KeyA'), k('ArrowLeft')) - Math.max(k('KeyD'), k('ArrowRight'));
}
function releaseKeys() {
  down.clear();
  syncMove();
}
window.addEventListener('keydown', (e) => {
  if (e.code === 'Backquote' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    releaseKeys();
    if (game.mode !== 'none') game.pointerUp();
    void dev.toggle();
    return;
  }
  if (game.mode === 'none' || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === '?' && !e.repeat) {
    e.preventDefault();
    hudAct('toggleHelp');
    return;
  }
  if (e.code === 'Escape' && (hudState.help || hudState.settings)) {
    hudAct('close');
    return;
  }
  // While the help sheet is up, keys do not reach the game.
  if (hudBlocksGame(hudState)) return;
  game.sfx.unlock();
  // Physical keys (e.code): Shift+1 must still be "1" while sprinting.
  if (MOVE_KEYS.includes(e.code)) {
    e.preventDefault();
    if (e.code === 'Space' && !e.repeat) game.input.jump = true;
    down.add(e.code);
    syncMove();
    return;
  }
  if (e.repeat) return;
  const picked = spellForKey(e.code);
  if (picked) game.setSpell(picked);
  else if (e.code === 'KeyR') {
    game.reset();
    showHint('The valley is as it was', 1400);
  } else if (e.code === 'KeyM') game.sfx.setMuted(!game.sfx.muted);
  else if (e.code === 'KeyH') hudAct('togglePreview');
  else if (e.code === 'Escape' && freeLook && game.looking) {
    game.looking = false;
    game.pointerUp();
    syncLook();
  }
  syncSound();
});
window.addEventListener('keyup', (e) => {
  down.delete(e.code);
  syncMove();
});
window.addEventListener('blur', releaseKeys);
document.addEventListener('visibilitychange', () => document.hidden && releaseKeys());

soundBtn.addEventListener('click', () => {
  if (!game.sfx.ready) game.sfx.unlock();
  else game.sfx.setMuted(!game.sfx.muted);
  soundBtn.blur();
  syncSound();
});
volume.addEventListener('input', () => {
  game.sfx.unlock();
  game.sfx.setVolume(Number(volume.value) / 100);
  if (game.sfx.muted && Number(volume.value) > 0) game.sfx.setMuted(false);
  syncSound();
});
volume.addEventListener('change', () => volume.blur());
qualityBtn.addEventListener('click', () => {
  const order = ['high', 'medium', 'low'] as const;
  const next = order[(order.indexOf(game.quality) + 1) % order.length];
  game.setQuality(next);
  qualityBtn.blur();
  syncQuality();
  showHint(`Quality: ${QUALITY_LABEL[next]}`, 1000);
});
function syncQuality() {
  qualityBtn.textContent = `Quality: ${QUALITY_LABEL[game.quality]}${game.autoQuality ? ' (auto)' : ''}`;
}
function syncSound() {
  soundBtn.textContent = game.sfx.ready && !game.sfx.muted ? 'Sound on' : 'Sound off';
  volume.value = String(Math.round(game.sfx.volume * 100));
}

// ---------------------------------------------------------------- skeleton preview

const LINKS = [
  [0, 1], [1, 2], [2, 3], [3, 4], [0, 5], [5, 6], [6, 7], [7, 8], [5, 9], [9, 10], [10, 11], [11, 12],
  [9, 13], [13, 14], [14, 15], [15, 16], [13, 17], [17, 18], [18, 19], [19, 20], [0, 17],
];
function drawSkeleton(lm: { x: number; y: number }[] | null) {
  const w = skeleton.width, h = skeleton.height;
  sk.clearRect(0, 0, w, h);
  if (!lm) return;
  const color = game.current.color;
  sk.lineWidth = 3;
  sk.strokeStyle = color;
  sk.shadowColor = color;
  sk.shadowBlur = 6;
  sk.beginPath();
  for (const [a, b] of LINKS) {
    sk.moveTo((1 - lm[a].x) * w, lm[a].y * h);
    sk.lineTo((1 - lm[b].x) * w, lm[b].y * h);
  }
  sk.stroke();
  sk.shadowBlur = 0;
  sk.fillStyle = '#ffffff';
  for (const p of lm) {
    sk.beginPath();
    sk.arc((1 - p.x) * w, p.y * h, 3.2, 0, Math.PI * 2);
    sk.fill();
  }
}

// ---------------------------------------------------------------- start

async function boot() {
  try {
    await game.init();
    game.start();
  } catch (e) {
    status.textContent = `This browser could not start the 3D scene: ${String(e)}`;
    throw e;
  }
}
const booted = boot();

function enterGame(m: 'camera' | 'mouse') {
  game.mode = m;
  start.hidden = true;
  hud.hidden = false;
  pip.classList.toggle('mouse-mode', m === 'mouse');
  hud.classList.toggle('mouse-play', m === 'mouse');
  hud.classList.toggle('cam-play', m === 'camera');
  saveHelpSeen();
  hudAct('enter');
  renderControls();
  game.announceSpell();
  game.sfx.unlock();
  syncSound();
  game.beginAutoQuality();
  syncQuality();
  syncLook();
  if (m === 'mouse') showHint('Mouse or ←/→ to turn. W to walk.', 3600);
  else {
    pipHint.textContent = 'Hold your hand up, palm toward the screen';
    showHint('Hold your hand up. Mouse or ←/→ to turn.', 3600);
  }
}

$('#btn-mouse').addEventListener('click', async () => {
  await booted;
  enterGame('mouse');
});

let tracker: HandTracker | null = null;
$('#btn-camera').addEventListener('click', async () => {
  const btn = $<HTMLButtonElement>('#btn-camera');
  btn.disabled = true;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    status.textContent = 'The camera needs a secure (https) page and a browser that supports it. You can still play with the mouse.';
    btn.disabled = false;
    return;
  }
  try {
    await booted;
    const { HandTracker } = await import('./tracking/tracker');
    tracker = new HandTracker(video);
    await tracker.start((s) => (status.textContent = s));
    game.videoAspect = (video.videoWidth || 640) / (video.videoHeight || 480);
    game.setWebcam(true);
    const t = tracker;
    let lastDrawn = -1;
    game.handSource = () => {
      t.poll(performance.now());
      if (t.frames !== lastDrawn) {
        lastDrawn = t.frames;
        drawSkeleton(t.latest?.image ?? null);
      }
      return t.latest;
    };
    enterGame('camera');
  } catch (e) {
    const err = e as DOMException;
    console.warn('Camera start failed', e);
    status.textContent =
      err?.name === 'NotAllowedError'
        ? 'Camera access was blocked. Allow the camera in the address bar and try again, or play with the mouse.'
        : err?.name === 'NotFoundError'
          ? 'No camera was found. You can play with the mouse.'
          : `The hand tracker could not start (${err?.message ?? e}). You can play with the mouse.`;
    tracker?.stop();
    tracker = null;
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------- HUD refresh

let hudAt = 0;
let castsSeen = 0;
function hudFrame() {
  requestAnimationFrame(hudFrame);
  if (game.mode === 'none' || !game.player) return;
  const now = performance.now() / 1000;
  const dt = Math.min(0.1, now - hudAt);
  hudAt = now;
  const pl = game.player;
  // The reticle sits where the aim ray leaves the screen.
  const w = canvas.clientWidth, h = canvas.clientHeight;
  reticle.style.transform = `translate(${((game.aimNdc.x * w) / 2).toFixed(1)}px, ${((-game.aimNdc.y * h) / 2).toFixed(1)}px)`;
  reticle.classList.toggle('target', !!game.aimTarget);
  // Seen from outside during Almighty Push, the figure is in the middle of the picture: no reticle on it.
  reticle.classList.toggle('outside', game.castK >= CAST_VIEW.hideHeld);
  const stroke = game.skyRendSwipe;
  swipeGuide.hidden = !stroke;
  if (stroke) {
    const x = (1 + stroke.start.x) * w / 2;
    const y = (1 - stroke.start.y) * h / 2;
    const dx = (stroke.end.x - stroke.start.x) * w / 2;
    const dy = (stroke.start.y - stroke.end.y) * h / 2;
    swipeGuide.style.width = `${Math.hypot(dx, dy)}px`;
    swipeGuide.style.transform = `translate(${x}px, ${y - 1}px) rotate(${Math.atan2(dy, dx)}rad)`;
  }
  // Webcam play: the screen edges show where a hand turns the view, and light up as it does.
  const et = game.edgeTurn;
  edgeEls.r.style.opacity = String(Math.max(0, et.x));
  edgeEls.l.style.opacity = String(Math.max(0, -et.x));
  edgeEls.t.style.opacity = String(Math.max(0, et.y));
  edgeEls.b.style.opacity = String(Math.max(0, -et.y));
  const low = pl.hp < 30 && !pl.dead ? 0.25 + 0.15 * Math.sin(performance.now() / 180) : 0;
  hurtEl.style.opacity = String(pl.dead ? 1 : Math.max(pl.hurtFlash * 0.9, low));
  hurtEl.classList.toggle('dead', pl.dead);
  // Health, the giant's bar, resting spells and what the fight writes on the screen.
  const giant = game.monsterMgr.giant;
  vitals.frame(dt, now, pl, giant, giant ? Math.hypot(giant.pos.x - pl.pos.x, giant.pos.z - pl.pos.z) : 0);
  bar.frame();
  // Every cast is counted by the game: the reticle kicks when the count moves.
  if (game.stats.casts !== castsSeen) {
    castsSeen = game.stats.casts;
    combat.cast();
  }
  combat.frame(now);
}
requestAnimationFrame(hudFrame);

setInterval(() => {
  if (game.mode === 'none' || !game.player) return;
  const pl = game.player;
  sunHint.hidden = game.spell !== 'sunfall' || pl.dead || (game.mode === 'camera' && hudState.preview && calibrated);
  if (!sunHint.hidden) sunHint.textContent = game.sunHint();
  // Two hands are looked for only while a two-hand spell is picked (it costs twice as much).
  void tracker?.setHands(bareHands(game.spell) === 2 ? 2 : 1);
  // Bare-hand spells show the live hand: track every camera frame while one is picked.
  tracker?.setFast(bareHands(game.spell) > 0);
  const det = tracker ? ` · track ${tracker.detectMs.toFixed(1)} ms` : '';
  syncQuality();
  ($('#fps') as HTMLElement).textContent = `${Math.round(game.fps)} fps${det}`;
}, 250);

// ---------------------------------------------------------------- test hook

declare global {
  interface Window {
    __wristcast: unknown;
  }
}
const round = (v: number, p = 100) => Math.round(v * p) / p;
window.__wristcast = {
  game,
  ready: () => booted.then(() => true),
  state: () => ({
    build: __BUILD__,
    mode: game.mode,
    looking: game.looking,
    fps: Math.round(game.fps),
    cpuMs: round(game.cpuMs, 10),
    physMs: round(game.physMs, 10),
    renderMs: round(game.renderMs, 10),
    pieces: game.destructibles.pieces.size,
    destruction: Math.round(game.destructibles.destruction() * 1000) / 10,
    spell: game.spell,
    spells: game.spells.map((s) => s.id),
    gesture: game.gesture?.label ?? 'none',
    action: game.action,
    ...game.stats,
    player: {
      x: round(game.player.pos.x), y: round(game.player.pos.y), z: round(game.player.pos.z), hovering: game.player.hovering,
      dashReadyIn: round(game.player.dashReadyIn, 100), airJumpsLeft: game.player.airJumpsLeft, dashing: game.player.dashingOwn,
      yaw: round(game.player.view.yaw, 1000), pitch: round(game.player.view.pitch, 1000),
      hp: round(game.player.hp, 10), dead: game.player.dead, kills: game.player.kills, deaths: game.player.deaths,
      walked: round(game.player.walked), grounded: game.player.grounded, turning: round(game.player.turning, 1000),
    },
    aim: { x: round(game.aimNdc.x, 1000), y: round(game.aimNdc.y, 1000), pointNdc: (() => { const p = game.aim.point.clone().project(game.camera); return [round(p.x, 1000), round(p.y, 1000)]; })(), ground: [round(game.aim.ground.x), round(game.aim.ground.y), round(game.aim.ground.z)], target: game.aimTarget?.kind ?? null },
    monsters: game.monsterMgr.counts(),
    giant: (() => { const m = game.monsterMgr.giant; return m ? { id: m.id, hp: round(m.hp, 10), maxHp: m.maxHp, state: m.state, dist: round(Math.hypot(m.pos.x - game.player.pos.x, m.pos.z - game.player.pos.z)), x: round(m.pos.x), z: round(m.pos.z), height: round(m.pos.y - m.feet.y) * 2 } : null; })(),
    risen: game.monsterMgr.risen,
    grassArea: game.env.grassState.areas(),
    debris: game.debris.active,
    cooldowns: Object.fromEntries(game.spells.map((sp) => [sp.id, round(sp.cooldownLeft?.() ?? 0)])),
    handsTogether: game.handsTogether,
    handsRaised: game.handsRaised,
    star: game.starDebug(),
    sunfall: { phase: game.sunfall.phase, taken: game.sunTaken },
    handsStacked: game.handsStacked,
    arms: [game.hand, game.hand2].map((h) => ({ shown: h.arm.group.visible && h.group.visible, elbow: [round(h.arm.elbow.x, 1000), round(h.arm.elbow.y, 1000), round(h.arm.elbow.z, 1000)], shoulder: [round(h.arm.shoulder.x, 1000), round(h.arm.shoulder.y, 1000), round(h.arm.shoulder.z, 1000)], wrist: [round(h.joints[0].x, 1000), round(h.joints[0].y, 1000), round(h.joints[0].z, 1000)] })),
    hands: { bare: round(game.bare), shown: [game.hand, game.hand2].filter((h) => h.visibleTarget && !h.suppressed).length, staff: game.staff.visible, palms: game.palms.length },
    fov: round(game.camera.fov),
    caster: (() => { const c = game.caster.chest(new THREE.Vector3()).project(game.camera); return { shown: game.caster.visible, k: round(game.castK), ndc: [round(c.x), round(c.y)], reticleHidden: reticle.classList.contains('outside') }; })(),
    juice: { frozen: game.hitStop.frozen, hitStops: game.hitStop.count, impactFrames: game.impactFrame.count, speedLines: round(game.post.speedAmount, 1000), aura: [round(game.staff.aura.uAura.value, 1000), round(game.hand.aura.uAura.value, 1000)] },
    vfx: { puffs: game.vol.alive, bolts: game.bolts.alive, fires: game.fires.count, mood: round(game.moods.total(), 1000), storm: round(game.storm, 1000), lights: game.fireLights.lights.filter((l) => l.intensity > 0.05).length },
    lod: game.env.lodCounts(),
    trees: game.env.treeCount,
    errors: game.errors.slice(),
    renderer: game.rendererInfo(),
    quality: game.quality,
    autoQuality: game.autoQuality,
    ao: game.aoEnabled,
    grass: game.grassCount(),
    shadowMap: game.shadowMapSize(),
    handRigged: game.hand.rigged,
    handLoadError: game.hand.loadError,
    textures: sharedUniforms.uTexOn.value === 1,
    pointerLock: everLocked ? 'locked' : freeLook ? 'free look' : 'not tried',
    dev: dev.state(),
    hud: { ...hudState, helpSeen: loadHelpSeen() },
    edgeTurn: { x: round(game.edgeTurn.x, 1000), y: round(game.edgeTurn.y, 1000) },
    world: game.worldStats(),
    audio: { overridePlays: game.sfx.overridePlays, ready: game.sfx.ready, loaded: game.sfx.loaded, total: game.sfx.total, muted: game.sfx.muted, volume: game.sfx.volume, played: game.sfx.played },
    tracker: tracker ? { frames: tracker.frames, delegate: tracker.delegate, detectMs: tracker.detectMs, hand: !!tracker.latest, hands: tracker.latest ? (tracker.latest.second ? 2 : 1) : 0, looksFor: tracker.hands, fast: tracker.fast, lagMs: round(tracker.lagMs, 10), cameraFps: round(tracker.cameraFps, 10) } : null,
  }),
  /** Feed a synthetic hand pose into the real gesture pipeline (cx, cy: image coords 0..1). */
  inject: (pose: PoseName, cx = 0.5, cy = 0.55, size = 0.18, seed = 1, left = false, second: [number, number] | [number, number, PoseName] | null = null) => {
    if (!(pose in POSES)) throw new Error(`unknown pose ${pose}`);
    const right = synthHand(pose, { seed, maxRotation: 0.15, noise: 0.005 });
    // A left hand is the mirror image of a right one. The label is left at 'Right' on purpose:
    // the hand's own geometry has to win.
    const world = left ? right.map((p) => ({ x: -p.x, y: p.y, z: p.z })) : right;
    // `second`: where an open second hand is in the picture (for the two-hand spell).
    const otherWorld = second ? synthHand(second[2] ?? 'open', { seed: seed + 7, maxRotation: 0.1, noise: 0.004 }).map((p) => ({ x: -p.x, y: p.y, z: p.z })) : undefined;
    const other = second && otherWorld ? toImageSpace(otherWorld, second[0], second[1], size) : undefined;
    game.injectHand(toImageSpace(world, cx, cy, size), world, 'Right', other, otherWorld);
    drawSkeleton(toImageSpace(world, cx, cy, size));
  },
  /**
   * Like `inject`, but with any hand shape and roll (see PoseSpec) and no random turn: for
   * moving a synthetic hand smoothly through the real pipeline. `second` adds an open hand.
   */
  injectSpec: (spec: Parameters<typeof synthHand>[0], cx = 0.5, cy = 0.55, size = 0.18, second: { spec: Parameters<typeof synthHand>[0]; cx: number; cy: number; size?: number } | null = null) => {
    const world = synthHand(spec, { seed: 3, maxRotation: 0, noise: 0.003, scale: 1 });
    const otherWorld = second ? synthHand(second.spec, { seed: 9, maxRotation: 0, noise: 0.003, scale: 1 }).map((p) => ({ x: -p.x, y: p.y, z: p.z })) : undefined;
    const other = second && otherWorld ? toImageSpace(otherWorld, second.cx, second.cy, second.size ?? size) : undefined;
    game.injectHand(toImageSpace(world, cx, cy, size), world, 'Right', other, otherWorld);
    drawSkeleton(toImageSpace(world, cx, cy, size));
  },
  clearHand: () => {
    game.injectHand(null, null);
    drawSkeleton(null);
  },
  teleport: (x: number, z: number, yaw = 0) => game.teleport(x, z, yaw),
  lookAt: (x: number, y: number, z: number) => game.lookAt(x, y, z),
  /** Turns the view to a building; returns its centre on screen and its world box. */
  lookAtBuilding: (name: string, heightShare = 0.5) => {
    const box = game.buildingBox(name);
    if (!box) return null;
    const c = box.getCenter(new THREE.Vector3());
    game.lookAt(c.x, box.min.y + (box.max.y - box.min.y) * heightShare, c.z);
    return { x: round(c.x), y: round(c.y), z: round(c.z), height: round(box.max.y - box.min.y) };
  },
  spawn: (kind: MonsterKind, dist = 14, side = 0, alerted = false) => game.spawnMonster(kind, dist, side, alerted).id,
  monster: (id: number) => {
    const m = game.monsterMgr.list.find((x) => x.id === id);
    return m ? { alive: m.alive, hp: round(m.hp, 10), state: m.state, x: round(m.pos.x), y: round(m.pos.y), z: round(m.pos.z), dist: round(Math.hypot(m.pos.x - game.player.pos.x, m.pos.z - game.player.pos.z)) } : null;
  },
  /** Turns the view to a monster. Returns false when it is gone. */
  aimAtMonster: (id: number) => {
    const m = game.monsterMgr.list.find((x) => x.id === id && x.alive);
    if (!m) return false;
    game.lookAt(m.pos.x, m.pos.y, m.pos.z);
    return true;
  },
  /** Removes the giant and stops new ones rising (tests place their own). */
  clearMonsters: () => {
    game.monsterMgr.enabled = false;
    game.monsterMgr.reset();
  },
  /** Lets giants rise by themselves again, the first one in `inSeconds`. */
  giants: (on: boolean) => {
    game.monsterMgr.enabled = on;
  },
  setHp: (hp: number) => {
    game.player.hp = hp;
  },
  god: (on: boolean) => {
    game.player.invulnerable = on;
  },
  /** Loudest output sample since the last call (after the limiter). */
  audioPeak: () => game.sfx.takePeak(),
  grassAt: (x: number, z: number) => game.env.grassState.at(x, z),
  groundError: () => {
    // Physics ground vs the heightmap at the player's feet (should be ~0 when standing).
    const p = game.player.pos;
    return round(p.y - game.groundHeight(p.x, p.z), 1000);
  },
  /** Cut pieces: cut faces must use the broken layer (4), outer faces keep the parent's. */
  cutFaces: () => {
    let cut = 0;
    let bad = 0;
    for (const p of game.destructibles.pieces.values()) {
      if (!p.cuts.length) continue;
      cut++;
      const layers = new Set(Array.from((p.mesh.geometry.getAttribute('aLayer') as THREE.BufferAttribute).array as Float32Array));
      if (!layers.has(4) || (p.layer !== 4 && p.layer !== 6 && !layers.has(p.layer))) bad++;
    }
    return { cut, bad };
  },
  /** Wakes a building without hitting it, waits, reports how far its pieces drifted. */
  settle: async (name: string, ms = 1500) => {
    const d = game.destructibles;
    const def = d.buildings.find((b) => b.name === name);
    if (!def) return null;
    const start = new Map([...d.pieces.values()].filter((p) => p.building === def.id).map((p) => [p.id, p.mesh.position.clone()]));
    d.activateBuilding(def.id);
    await new Promise((r) => setTimeout(r, ms));
    let max = 0;
    let glass = 0;
    let fell = 0;
    let under = 0;
    for (const p of d.pieces.values()) {
      const s = start.get(p.id);
      if (!s) continue;
      const m = p.mesh.position.distanceTo(s);
      // Small trims and beams may drop off; the measure is what the structure itself does.
      if (p.volume > 0.5) max = Math.max(max, m);
      if (p.layer === 6) glass = Math.max(glass, m);
      if (s.y - p.mesh.position.y > 0.5) fell++;
      if (p.mesh.position.y < game.groundHeight(p.mesh.position.x, p.mesh.position.z) - 1.2) under++;
    }
    // Pieces that are gone altogether fell out of the world.
    under += start.size - [...start.keys()].filter((id) => d.pieces.has(id)).length;
    return { max: Math.round(max * 100) / 100, glass: Math.round(glass * 100) / 100, fell, under, pieces: start.size };
  },
  enter: (m: 'camera' | 'mouse') => enterGame(m),
  setQuality: (q: 'low' | 'medium' | 'high') => {
    game.setQuality(q);
    syncQuality();
  },
};

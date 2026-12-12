import './style.css';
import * as THREE from 'three';
import { Game } from './game/game';
import { SPELL_KEYS, spellForKey, type SpellId } from './game/spells';
import { DevMode } from './dev/panel';
import { bareHands } from './game/handPoses';
import type { HandTracker } from './tracking/tracker';
import { GESTURE_NAMES } from './tracking/gestures';
import { synthHand, toImageSpace, POSES, type PoseName } from './tracking/synth';
import { sharedUniforms } from './game/materials';
import type { MonsterKind } from './game/monsterAI';
import { CooldownRings, hudBlocksGame, hudReduce, initialHud, loadHelpSeen, saveHelpSeen, type HudAction } from './hudState';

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
const hpFill = $<HTMLDivElement>('#hp-fill');
const hpText = $<HTMLSpanElement>('#hp-text');
const hpEl = $<HTMLDivElement>('#hp');
const video = $<HTMLVideoElement>('#video');
const skeleton = $<HTMLCanvasElement>('#skeleton');
const sk = skeleton.getContext('2d')!;
const soundBtn = $<HTMLButtonElement>('#sound');
const volume = $<HTMLInputElement>('#volume');
const qualityBtn = $<HTMLButtonElement>('#quality');
const spellbar = $<HTMLDivElement>('#spellbar');
const boss = $<HTMLDivElement>('#boss');
const bossFill = $<HTMLDivElement>('#boss-fill');
const bossDist = $<HTMLSpanElement>('#boss-dist');
const spellName = $<HTMLDivElement>('#spell-name');
const sunHint = $<HTMLDivElement>('#sun-hint');
const helpEl = $<HTMLDivElement>('#help');
const settingsEl = $<HTMLDivElement>('#settings');
const settingsBtn = $<HTMLButtonElement>('#settings-btn');
const previewBtn = $<HTMLButtonElement>('#preview-btn');
const firstRun = $<HTMLDetailsElement>('#first-run');
const edgeEls = { l: $<HTMLDivElement>('#edge-l'), r: $<HTMLDivElement>('#edge-r'), t: $<HTMLDivElement>('#edge-t'), b: $<HTMLDivElement>('#edge-b') };
const QUALITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' } as const;

/** Spell bar icons, drawn for this game (48 x 48, currentColor). */
const ICONS: Record<SpellId, string> = {
  fireball: '<circle cx="28" cy="20" r="9" fill="currentColor"/><path d="M21 26 Q12 32 6 42 Q16 38 24 30" fill="currentColor" opacity="0.65"/><path d="M24 16 Q14 18 10 28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.5"/>',
  meteor: '<ellipse cx="24" cy="10" rx="17" ry="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.7"/><ellipse cx="24" cy="10" rx="9" ry="2.6" fill="none" stroke="currentColor" stroke-width="1.4" opacity="0.5"/><path d="M27 14 L22 30" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" opacity="0.6"/><path d="M32 16 L26 31" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity="0.4"/><circle cx="21" cy="36" r="7" fill="currentColor"/>',
  singularity: '<ellipse cx="24" cy="25" rx="20" ry="7" fill="none" stroke="currentColor" stroke-width="2.6" transform="rotate(-18 24 25)"/><circle cx="24" cy="25" r="9.5" fill="#120a24" stroke="currentColor" stroke-width="2"/><path d="M5.5 31 Q24 40 43 19" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  tornado: '<g fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M8 9 Q24 4 40 9"/><path d="M11 17 Q25 12 37 17"/><path d="M15 25 Q25 21 33 26"/><path d="M19 33 Q25 30 29 34"/><path d="M22 41 Q24 39 26 41"/></g>',
  vortex: '<circle cx="24" cy="24" r="6.5" fill="currentColor"/><g fill="none" stroke="currentColor" stroke-linecap="round"><path d="M24 11 A13 13 0 0 1 37 24" stroke-width="3"/><path d="M24 37 A13 13 0 0 1 11 24" stroke-width="3"/><path d="M40 12 A20 20 0 0 1 43 30" stroke-width="2" opacity="0.6"/><path d="M8 36 A20 20 0 0 1 5 18" stroke-width="2" opacity="0.6"/><path d="M14 7 A20 20 0 0 1 31 5" stroke-width="2" opacity="0.45"/><path d="M34 41 A20 20 0 0 1 17 43" stroke-width="2" opacity="0.45"/></g>',
  storm: '<path d="M30 4 L15 25 H24 L18 44 L35 21 H26 Z" fill="currentColor"/><g stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity="0.55"><path d="M4 14 H13"/><path d="M3 24 H10"/><path d="M5 34 H14"/></g>',
  sunlance: '<circle cx="11" cy="24" r="7" fill="currentColor"/><path d="M18 19 H45 V29 H18 Z" fill="currentColor" opacity="0.8"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.55"><path d="M22 13 H44"/><path d="M22 35 H44"/><path d="M11 10 V13"/><path d="M11 35 V38"/></g>',
  sunfall: '<circle cx="24" cy="24" r="10" fill="currentColor"/><path d="M24 2v7m0 30v7M2 24h7m30 0h7M8 8l5 5m22 22 5 5M8 40l5-5m22-22 5-5" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/>',
  skyrend: '<path d="M3 36 22 17l-2 8L45 8 26 31l2-10Z" fill="currentColor"/><path d="m8 39 12-9m12-16 8-7" fill="none" stroke="currentColor" stroke-width="1.7"/>',
  eclipse: '<circle cx="24" cy="24" r="13" fill="none" stroke="currentColor" stroke-width="2"/><path d="M31 11a13 13 0 0 1-3 25c7-8 9-16 3-25Z" fill="currentColor"/><path d="M24 3v5m0 32v5M3 24h5m32 0h5M9 9l4 4m22 22 4 4M9 39l4-4m22-22 4-4" stroke="currentColor" stroke-width="2"/>',
  push: '<circle cx="24" cy="24" r="5" fill="currentColor"/><circle cx="24" cy="24" r="11" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="24" cy="24" r="18" fill="none" stroke="currentColor" stroke-width="1.6" opacity="0.55" stroke-dasharray="7 5"/><path d="M24 1v6M24 41v6M1 24h6M41 24h6M7.5 7.5l4.3 4.3M36.2 36.2l4.3 4.3M7.5 40.5l4.3-4.3M36.2 11.8l4.3-4.3" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  star: '<path d="M24 5 L28 20 L43 24 L28 28 L24 43 L20 28 L5 24 L20 20 Z" fill="currentColor"/><g fill="currentColor" opacity="0.65"><circle cx="9" cy="9" r="2"/><circle cx="40" cy="10" r="1.6"/><circle cx="39" cy="39" r="2"/><circle cx="8" cy="38" r="1.6"/></g>',
};

let calibrated = false;
let calibrateSince = 0;
let hintTimer = 0;

const game = new Game(canvas, {
  onSpell(s) {
    const sp = game.current;
    document.querySelectorAll<HTMLButtonElement>('.spell').forEach((b) => b.classList.toggle('active', b.dataset.spell === s));
    reticle.style.setProperty('--c', sp.color);
    spellName.textContent = sp.name;
    chargeEl.style.setProperty('--c', sp.color);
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
    document.querySelectorAll<HTMLButtonElement>('.spell').forEach((b) => b.style.setProperty('--p', b.dataset.spell === spell ? String(progress) : '0'));
  },
  onCharge(level) {
    chargeEl.classList.toggle('on', level > 0);
    chargeFill.style.width = `${Math.round(level * 100)}%`;
    chargeLabel.textContent = `Charging ${game.current.name}`;
    reticle.style.setProperty('--p', String(level));
  },
  onMessage(text, ms) {
    showHint(text, ms);
  },
  onHit() {},
  onDash() {},
});

// The spell bar is built from the spell list, so a new spell module shows up by itself.
game.spells.forEach((sp, i) => {
  const b = document.createElement('button');
  b.className = 'spell';
  b.dataset.spell = sp.id;
  b.style.setProperty('--c', sp.color);
  const key = SPELL_KEYS[i] ?? '';
  b.title = `${sp.name} (key ${key}, or hold the "${GESTURE_NAMES[sp.gesture]}" gesture)`;
  b.innerHTML = `<span class="ring"></span><span class="cdring"></span><svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[sp.id]}</svg><span class="key">${key}</span><span class="name">${sp.name}</span><span class="cd"></span>`;
  b.addEventListener('click', () => {
    game.sfx.unlock();
    game.setSpell(sp.id);
    b.blur(); // or Space (jump) would press the focused button again
    syncSound();
  });
  spellbar.appendChild(b);
});

/** Spell names can be changed in developer mode: redraw them on the bar. */
function renderSpellNames() {
  game.spells.forEach((sp, i) => {
    const b = spellbar.querySelector<HTMLButtonElement>(`.spell[data-spell="${sp.id}"]`);
    if (!b) return;
    (b.querySelector('.name') as HTMLElement).textContent = sp.name;
    if (sp.id === game.spell) spellName.textContent = sp.name;
    b.title = `${sp.name} (key ${SPELL_KEYS[i] ?? ''}, or hold the "${GESTURE_NAMES[sp.gesture]}" gesture)`;
  });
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
const rings = new CooldownRings();

/** The controls, written from the spell list so they never go stale. */
function controlsHtml() {
  const rows = game.spells
    .map((sp, i) => `<tr><td>${SPELL_KEYS[i] ?? ''}</td><td>${sp.name}</td><td>${sp.hint.mouse}</td><td class="cam-only">hold "${GESTURE_NAMES[sp.gesture]}" to pick; ${sp.hint.hand}</td></tr>`)
    .join('');
  return `<dl>
    <dt>Turn</dt><dd><b>Mouse or ←/→ to turn</b> (A and D turn too). Click the scene to take the mouse, or hold the button and drag; Esc frees it</dd>
    <dt>Walk</dt><dd>W S or ↑/↓ forward and back, so W with D walks while turning right · Q E step sideways · Shift sprint · Space jump</dd>
    <dt>1–9, 0, F</dt><dd>pick a spell · R puts the valley back · M sound · H webcam preview · ? this page</dd>
    <dt>Webcam</dt><dd>hold your hand up, palm to the screen, and move it to aim; a hand held near the edge of the picture turns the view that way (the edge lights up); hold a gesture half a second to pick a spell</dd>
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

function hudFrame() {
  requestAnimationFrame(hudFrame);
  if (game.mode === 'none' || !game.player) return;
  const pl = game.player;
  // The reticle sits where the aim ray leaves the screen.
  const w = canvas.clientWidth, h = canvas.clientHeight;
  reticle.style.transform = `translate(${((game.aimNdc.x * w) / 2).toFixed(1)}px, ${((-game.aimNdc.y * h) / 2).toFixed(1)}px)`;
  reticle.classList.toggle('target', !!game.aimTarget);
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
}
requestAnimationFrame(hudFrame);

setInterval(() => {
  if (game.mode === 'none' || !game.player) return;
  const pl = game.player;
  sunHint.hidden = game.spell !== 'sunfall' || pl.dead || (game.mode === 'camera' && hudState.preview && calibrated);
  if (!sunHint.hidden) sunHint.textContent = game.sunHint();
  hpFill.style.width = `${Math.max(0, (pl.hp / pl.maxHp) * 100)}%`;
  hpText.textContent = String(Math.ceil(pl.hp));
  hpEl.setAttribute('aria-valuenow', String(Math.ceil(pl.hp)));
  ($('#kills') as HTMLElement).textContent = String(pl.kills);
  const giant = game.monsterMgr.giant;
  const far = giant ? Math.round(Math.hypot(giant.pos.x - pl.pos.x, giant.pos.z - pl.pos.z)) : 0;
  // The giant's health, big, at the top of the screen while one walks the valley.
  boss.classList.toggle('on', !!giant);
  if (giant) {
    bossFill.style.width = `${Math.max(0, (giant.hp / giant.maxHp) * 100)}%`;
    bossDist.textContent = `${far} m`;
  }
  // Recharging spells show the seconds left on their button.
  document.querySelectorAll<HTMLButtonElement>('.spell').forEach((b) => {
    const left = game.spells.find((sp) => sp.id === b.dataset.spell)?.cooldownLeft?.() ?? 0;
    b.classList.toggle('cooling', left > 0.9);
    b.style.setProperty('--cd', rings.update(b.dataset.spell ?? '', left).toFixed(3));
    const cd = b.querySelector('.cd');
    if (cd) cd.textContent = left > 0.9 ? String(Math.ceil(left)) : '';
  });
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

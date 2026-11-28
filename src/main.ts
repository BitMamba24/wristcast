import './style.css';
import * as THREE from 'three';
import { Game, SPELLS, SPELL_COLORS, type Spell } from './game/game';
import type { HandTracker } from './tracking/tracker';
import { GESTURE_NAMES, type GestureLabel } from './tracking/gestures';
import { synthHand, toImageSpace, POSES, type PoseName } from './tracking/synth';
import { sharedUniforms } from './game/materials';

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
const chargeEl = $<HTMLDivElement>('#charge');
const chargeFill = chargeEl.querySelector('.fill') as HTMLDivElement;
const video = $<HTMLVideoElement>('#video');
const skeleton = $<HTMLCanvasElement>('#skeleton');
const sk = skeleton.getContext('2d')!;
const soundBtn = $<HTMLButtonElement>('#sound');
const qualityBtn = $<HTMLButtonElement>('#quality');
const QUALITY_LABEL = { high: 'High', medium: 'Medium', low: 'Low' } as const;

let mode: 'none' | 'camera' | 'mouse' = 'none';
let calibrated = false;
let calibrateSince = 0;
let hintTimer = 0;

const game = new Game(canvas, {
  onSpell(s) {
    document.querySelectorAll<HTMLButtonElement>('.spell').forEach((b) => b.classList.toggle('active', b.dataset.spell === s));
    if (mode === 'mouse') showHint(mouseHint(s), 1800);
  },
  onGesture(state, action) {
    const label = state.label;
    gestureName.textContent = label === 'open' ? 'Open palm: ready' : GESTURE_NAMES[label];
    pipGesture.classList.toggle('live', label !== 'none' && !state.lost);
    pipGesture.classList.toggle('lost', state.lost);
    if (mode !== 'camera') return;
    if (!calibrated) {
      if (label === 'open') {
        if (!calibrateSince) calibrateSince = performance.now();
        if (performance.now() - calibrateSince > 500) {
          calibrated = true;
          showHint('Ready. Point to draw your blade.', 2600);
        }
      } else calibrateSince = 0;
      pipHint.textContent = label === 'none' ? 'Hold your hand up, palm toward the screen' : 'Open your hand fully';
      return;
    }
    pipHint.textContent = label === 'none' ? 'Hand lost: hold it up in view' : state.lost ? 'Looking for your hand...' : action || hintFor(game.spell, label);
  },
  onDwell(spell, progress) {
    document.querySelectorAll<HTMLButtonElement>('.spell').forEach((b) => b.style.setProperty('--p', b.dataset.spell === spell ? String(progress) : '0'));
  },
  onCharge(level) {
    chargeEl.classList.toggle('on', level > 0);
    chargeFill.style.width = `${Math.round(level * 100)}%`;
  },
});

function hintFor(spell: Spell, label: GestureLabel) {
  if (spell === 'cleave') return label === 'point' ? 'Pinch and drag to mark a cut' : 'Point to draw the blade';
  if (spell === 'fireball') return label === 'open' ? 'Push your palm toward the screen' : 'Open your hand';
  return label === 'fist' ? 'Open your hand to release' : 'Make a fist to charge frost';
}
function mouseHint(s: Spell) {
  return s === 'cleave' ? 'Drag across a building to cut it' : s === 'fireball' ? 'Click to throw a fireball' : 'Hold the mouse, then let go';
}

function showHint(text: string, ms: number) {
  centerHint.textContent = text;
  centerHint.classList.add('on');
  clearTimeout(hintTimer);
  hintTimer = window.setTimeout(() => centerHint.classList.remove('on'), ms);
}

// ---------------------------------------------------------------- input

function toNdc(e: PointerEvent) {
  const r = canvas.getBoundingClientRect();
  return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
}
let dragging = false;
canvas.addEventListener('pointerdown', (e) => {
  if (mode === 'none' || e.button !== 0) return;
  dragging = true;
  canvas.setPointerCapture(e.pointerId);
  game.pointerDown(toNdc(e));
  syncSound();
});
canvas.addEventListener('pointermove', (e) => {
  if (dragging) game.pointerMove(toNdc(e));
});
const endDrag = (e: PointerEvent) => {
  if (!dragging) return;
  dragging = false;
  game.pointerUp(toNdc(e));
};
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

window.addEventListener('keydown', (e) => {
  if (mode === 'none') return;
  game.sfx.unlock();
  const k = e.key.toLowerCase();
  if (k >= '1' && k <= '3') game.setSpell(SPELLS[Number(k) - 1]);
  else if (k === 'r') {
    game.reset();
    showHint('The village is rebuilt', 1200);
  } else if (k === 'm') game.sfx.setMuted(!game.sfx.muted);
  else if (k === 'h') pip.classList.toggle('hidden-preview');
  else if (k === 'a' || k === 'arrowleft') game.turn(1);
  else if (k === 'd' || k === 'arrowright') game.turn(-1);
  syncSound();
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (['a', 'd', 'arrowleft', 'arrowright'].includes(k)) game.turn(0);
});
document.querySelectorAll<HTMLButtonElement>('.spell').forEach((b) =>
  b.addEventListener('click', () => {
    game.sfx.unlock();
    game.setSpell(b.dataset.spell as Spell);
    syncSound();
  }),
);
soundBtn.addEventListener('click', () => {
  if (!game.sfx.ready) game.sfx.unlock();
  else game.sfx.setMuted(!game.sfx.muted);
  syncSound();
});
qualityBtn.addEventListener('click', () => {
  const order = ['high', 'medium', 'low'] as const;
  const next = order[(order.indexOf(game.quality) + 1) % order.length];
  game.setQuality(next);
  syncQuality();
  showHint(`Quality: ${QUALITY_LABEL[next]}`, 1000);
});
function syncQuality() {
  qualityBtn.textContent = `Quality: ${QUALITY_LABEL[game.quality]}${game.autoQuality ? ' (auto)' : ''}`;
}
function syncSound() {
  soundBtn.textContent = game.sfx.ready && !game.sfx.muted ? 'Sound on' : 'Sound off';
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
  const color = SPELL_COLORS[game.spell];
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
  mode = m;
  start.hidden = true;
  hud.hidden = false;
  pip.classList.toggle('mouse-mode', m === 'mouse');
  game.announceSpell();
  game.sfx.unlock();
  syncSound();
  game.beginAutoQuality();
  syncQuality();
  if (m === 'mouse') showHint(mouseHint(game.spell), 2600);
  else {
    pipHint.textContent = 'Hold your hand up, palm toward the screen';
    showHint('Hold your hand up', 2600);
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

// ---------------------------------------------------------------- HUD refresh + test hook

setInterval(() => {
  if (mode === 'none') return;
  const d = game.destructibles;
  ($('#destruction') as HTMLElement).textContent = String(Math.round(d.destruction() * 100));
  ($('#counts') as HTMLElement).textContent = `${d.pieces.size} pieces · ${d.frozenCount} frozen`;
  const det = tracker ? ` · track ${tracker.detectMs.toFixed(1)} ms` : '';
  syncQuality();
  ($('#fps') as HTMLElement).textContent = `${Math.round(game.fps)} fps${det}`;
}, 250);

declare global {
  interface Window {
    __wristcast: unknown;
  }
}
window.__wristcast = {
  game,
  ready: () => booted.then(() => true),
  state: () => ({
    mode,
    fps: Math.round(game.fps),
    cpuMs: Math.round(game.cpuMs * 10) / 10,
    pieces: game.destructibles.pieces.size,
    frozen: game.destructibles.frozenCount,
    destruction: Math.round(game.destructibles.destruction() * 1000) / 10,
    spell: game.spell,
    gesture: game.gesture?.label ?? 'none',
    action: game.action,
    slices: game.slices,
    cuts: game.cuts,
    explosions: game.explosions,
    freezes: game.freezes,
    shatters: game.shatters,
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
    tracker: tracker ? { frames: tracker.frames, delegate: tracker.delegate, detectMs: tracker.detectMs, hand: !!tracker.latest } : null,
  }),
  /** Feed a synthetic hand pose into the real gesture pipeline (cx, cy: image coords 0..1). */
  inject: (pose: PoseName, cx = 0.5, cy = 0.55, size = 0.18, seed = 1, left = false) => {
    if (!(pose in POSES)) throw new Error(`unknown pose ${pose}`);
    const right = synthHand(pose, { seed, maxRotation: 0.15, noise: 0.005 });
    // A left hand is the mirror image of a right one. The label is left at 'Right' on purpose:
    // the hand's own geometry has to win.
    const world = left ? right.map((p) => ({ x: -p.x, y: p.y, z: p.z })) : right;
    game.injectHand(toImageSpace(world, cx, cy, size), world, 'Right');
    drawSkeleton(toImageSpace(world, cx, cy, size));
  },
  clearHand: () => {
    game.injectHand(null, null);
    drawSkeleton(null);
  },
  building: (name: string) => game.buildingScreen(name),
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
    for (const p of d.pieces.values()) {
      const s = start.get(p.id);
      if (!s) continue;
      const m = p.mesh.position.distanceTo(s);
      max = Math.max(max, m);
      if (p.layer === 6) glass = Math.max(glass, m);
    }
    return { max: Math.round(max * 100) / 100, glass: Math.round(glass * 100) / 100 };
  },
  enter: (m: 'camera' | 'mouse') => enterGame(m),
  setQuality: (q: 'low' | 'medium' | 'high') => {
    game.setQuality(q);
    syncQuality();
  },
};

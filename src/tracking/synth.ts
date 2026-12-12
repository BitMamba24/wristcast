// Synthesizes plausible 21-point hand landmark sets for each gesture.
// Used by the unit tests (as fixtures) and by the in-page debug hook that lets a
// headless browser drive the gesture pipeline without a webcam.

import type { Vec3 } from './gestures';

export type FingerState = 'ext' | 'curl' | 'half';
export type ThumbState = 'out' | 'in' | 'pinch';
export interface PoseSpec {
  thumb: ThumbState;
  /** index, middle, ring, pinky */
  fingers: [FingerState, FingerState, FingerState, FingerState];
  /** Turns the whole hand in the picture plane (radians): PI/2 = sideways, PI = down. */
  roll?: number;
}

export const POSES = {
  open: { thumb: 'out', fingers: ['ext', 'ext', 'ext', 'ext'] },
  fist: { thumb: 'in', fingers: ['curl', 'curl', 'curl', 'curl'] },
  point: { thumb: 'in', fingers: ['ext', 'curl', 'curl', 'curl'] },
  two: { thumb: 'in', fingers: ['ext', 'ext', 'curl', 'curl'] },
  three: { thumb: 'in', fingers: ['ext', 'ext', 'ext', 'curl'] },
  pinch: { thumb: 'pinch', fingers: ['half', 'ext', 'ext', 'ext'] },
  rock: { thumb: 'in', fingers: ['ext', 'curl', 'curl', 'ext'] },
  pinky: { thumb: 'in', fingers: ['curl', 'curl', 'curl', 'ext'] },
  side: { thumb: 'out', fingers: ['ext', 'ext', 'ext', 'ext'], roll: Math.PI / 2 },
  down: { thumb: 'out', fingers: ['ext', 'ext', 'ext', 'ext'], roll: Math.PI },
  twoSide: { thumb: 'in', fingers: ['ext', 'ext', 'curl', 'curl'], roll: Math.PI / 2 },
  threeSide: { thumb: 'in', fingers: ['ext', 'ext', 'ext', 'curl'], roll: Math.PI / 2 },
  rockSide: { thumb: 'in', fingers: ['ext', 'curl', 'curl', 'ext'], roll: Math.PI / 2 },
  pinkySide: { thumb: 'in', fingers: ['curl', 'curl', 'curl', 'ext'], roll: Math.PI / 2 },
  twoDown: { thumb: 'in', fingers: ['ext', 'ext', 'curl', 'curl'], roll: Math.PI },
} satisfies Record<string, PoseSpec>;
export type PoseName = keyof typeof POSES;

const BASES: Vec3[] = [
  { x: 0.026, y: 0.084, z: 0 },
  { x: 0.002, y: 0.09, z: 0 },
  { x: -0.02, y: 0.085, z: 0 },
  { x: -0.039, y: 0.074, z: 0 },
];
const SEGMENTS = [
  [0.04, 0.025, 0.022],
  [0.045, 0.028, 0.024],
  [0.042, 0.026, 0.023],
  [0.032, 0.02, 0.02],
];
const CURL: Record<FingerState, number[]> = {
  ext: [0.06, 0.05, 0.04],
  half: [0.55, 0.65, 0.35],
  curl: [1.5, 1.65, 1.15],
};

export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function chain(base: Vec3, segs: number[], angles: number[], spread = 0): Vec3[] {
  const pts = [base];
  let a = 0;
  let p = base;
  for (let i = 0; i < segs.length; i++) {
    a += angles[i];
    // Fingers curl toward +z (the palm side, which faces the camera).
    const d = { x: Math.sin(spread) * Math.cos(a), y: Math.cos(spread) * Math.cos(a), z: Math.sin(a) };
    p = { x: p.x + d.x * segs[i], y: p.y + d.y * segs[i], z: p.z + d.z * segs[i] };
    pts.push(p);
  }
  return pts;
}

/** Hand-local landmarks in metres: wrist at origin, fingers along +y, palm facing +z. */
export function localHand(spec: PoseSpec): Vec3[] {
  const fingers = spec.fingers.map((f, i) => chain(BASES[i], SEGMENTS[i], CURL[f], (1.5 - i) * 0.08));
  const out: Vec3[] = new Array(21);
  out[0] = { x: 0, y: 0, z: 0 };

  const cmc = { x: 0.024, y: 0.022, z: 0.006 };
  let thumb: Vec3[];
  if (spec.thumb === 'out') {
    const dirs = [
      { x: 0.72, y: 0.66, z: 0.2 },
      { x: 0.6, y: 0.78, z: 0.15 },
      { x: 0.5, y: 0.86, z: 0.1 },
    ];
    thumb = [cmc];
    const segs = [0.035, 0.031, 0.027];
    for (let i = 0; i < 3; i++) {
      const p = thumb[thumb.length - 1];
      thumb.push({ x: p.x + dirs[i].x * segs[i], y: p.y + dirs[i].y * segs[i], z: p.z + dirs[i].z * segs[i] });
    }
  } else if (spec.thumb === 'in') {
    // Folded across the curled fingers.
    thumb = [cmc, { x: 0.042, y: 0.045, z: 0.02 }, { x: 0.03, y: 0.065, z: 0.04 }, { x: 0.008, y: 0.072, z: 0.048 }];
  } else {
    const tip = fingers[0][3];
    const t = { x: tip.x + 0.006, y: tip.y - 0.004, z: tip.z + 0.004 };
    const mcp = { x: 0.046, y: 0.046, z: 0.018 };
    const ip = { x: (mcp.x + t.x) / 2 + 0.012, y: (mcp.y + t.y) / 2, z: (mcp.z + t.z) / 2 + 0.006 };
    thumb = [cmc, mcp, ip, t];
  }
  for (let i = 0; i < 4; i++) out[1 + i] = thumb[i];
  for (let f = 0; f < 4; f++) for (let j = 0; j < 4; j++) out[5 + f * 4 + j] = fingers[f][j];
  return out;
}

export interface SynthOptions {
  seed?: number;
  /** max rotation per axis in radians */
  maxRotation?: number;
  /** gaussian noise sigma, as a fraction of palm size */
  noise?: number;
  scale?: number;
}

function rotate(p: Vec3, rx: number, ry: number, rz: number): Vec3 {
  let { x, y, z } = p;
  let c = Math.cos(rx), s = Math.sin(rx);
  [y, z] = [y * c - z * s, y * s + z * c];
  c = Math.cos(ry); s = Math.sin(ry);
  [x, z] = [x * c + z * s, -x * s + z * c];
  c = Math.cos(rz); s = Math.sin(rz);
  [x, y] = [x * c - y * s, x * s + y * c];
  return { x, y, z };
}

/**
 * A randomly rotated, scaled and noisy version of a pose, as MediaPipe-style "world"
 * landmarks: x right, y DOWN, z away from the camera. The hand points up with the palm
 * toward the camera, like a player holding a hand up to the webcam.
 */
export function synthHand(pose: PoseName | PoseSpec, opts: SynthOptions = {}): Vec3[] {
  const spec = typeof pose === 'string' ? POSES[pose] : pose;
  const rnd = mulberry32(opts.seed ?? 1);
  const maxR = opts.maxRotation ?? 0.5;
  const rx = (rnd() * 2 - 1) * maxR;
  const ry = (rnd() * 2 - 1) * maxR;
  const rz = (rnd() * 2 - 1) * maxR;
  const scale = opts.scale ?? 0.85 + rnd() * 0.3;
  const sigma = (opts.noise ?? 0.015) * 0.09 * scale;
  const gauss = () => {
    const u = Math.max(rnd(), 1e-9);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
  };
  const roll = (spec as PoseSpec).roll ?? 0;
  return localHand(spec).map((p0) => {
    const p = roll ? rotate(p0, 0, 0, roll) : p0;
    const r = rotate({ x: p.x * scale, y: p.y * scale, z: p.z * scale }, rx, ry, rz);
    // local frame (y up, palm toward +z = camera) -> MediaPipe frame (y down, z away)
    return { x: r.x + gauss() * sigma, y: -r.y + gauss() * sigma, z: -r.z + gauss() * sigma };
  });
}

/**
 * Converts world landmarks to MediaPipe-style normalized image landmarks
 * (x right, y down, 0..1), centred on (cx, cy). `size` is the image-space palm length.
 */
export function toImageSpace(world: Vec3[], cx: number, cy: number, size = 0.18): Vec3[] {
  const k = size / 0.09;
  return world.map((p) => ({ x: cx + p.x * k, y: cy + p.y * k, z: p.z * k }));
}

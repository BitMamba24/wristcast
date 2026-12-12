// The decisions behind the sound, as pure math: what a foot lands on, how hard a landing
// is, how the ambience answers the place, the mood and the giant, how a charge sounds as it
// fills. No Web Audio here, so all of it can be tested; audio.ts turns the numbers into sound.

import { FOOTPRINTS, pathDistance } from './world/heightmap';

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));
const smooth = (a: number, b: number, x: number) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------------ footsteps

/** What is under a foot. `wood` is never guessed: a caller that knows it stands on planks says so. */
export type Surface = 'grass' | 'path' | 'wood' | 'stone' | 'water';
export const SURFACES: Surface[] = ['grass', 'path', 'wood', 'stone', 'water'];

/** The ears are this far above the feet (the player's eye height). */
export const EARS_UP = 1.62;

/**
 * The surface at a place. `above` is how far the feet are over the terrain: a step taken
 * well clear of the ground is on something built (the bridge, a stair, a fallen wall), and
 * everything built to walk on in this valley is stone.
 */
export function surfaceAt(x: number, z: number, above: number, inWater: boolean): Surface {
  if (inWater) return 'water';
  if (above > 0.45) return 'stone';
  if (pathDistance(x, z) < 1.7) return 'path';
  // Round the buildings the earth is bare and trodden.
  for (const [fx, fz, r] of FOOTPRINTS) if (Math.hypot(x - fx, z - fz) < r) return 'path';
  return 'grass';
}

/**
 * A walking stride lands every 0.39 s and a sprinting one every 0.22 to 0.29 s (the longer
 * stride of a run): under this gap it is a sprint, with a frame of slack on both sides.
 */
export const SPRINT_GAP = 0.34;

/** True when two steps `gap` seconds apart belong to a sprint (in water every stride is slower). */
export function sprinting(gap: number, inWater: boolean) {
  return gap > 0.05 && gap < (inWater ? SPRINT_GAP / 0.55 : SPRINT_GAP);
}

export interface StepMix {
  /** Level of the footfall. */
  gain: number;
  /** Playback speed: a heavier foot is lower. */
  rate: number;
  /** A soft thud under the step (sprint only), 0..1. */
  thud: number;
  /** Which side the foot is on: -1 left, 1 right. */
  side: number;
}

/** One footfall: `n` counts the steps (left, right, left), a sprint lands a little heavier and lower. */
export function stepMix(n: number, sprint: boolean): StepMix {
  return { gain: sprint ? 1.3 : 1, rate: sprint ? 0.93 : 1, thud: sprint ? 1 : 0, side: n % 2 ? 1 : -1 };
}

export interface LandMix {
  /** How hard, 0 (a hop) to 1 (a long fall). */
  hard: number;
  /** Level and speed of the thud. */
  gain: number;
  rate: number;
  /** Level of the low push under it: only a real drop has one. */
  sub: number;
  /** Level of the robe settling after. */
  cloth: number;
}

/**
 * A landing at `speed` m/s downward. The game reports landings from 4 m/s; a full jump
 * lands at 8 to 10 (a light landing), a drop from a roof at 19 and more (a hard one).
 */
export function landMix(speed: number): LandMix {
  const hard = clamp01((speed - 6) / 13);
  return { hard, gain: 0.26 + 0.6 * hard, rate: 1.12 - 0.3 * hard, sub: hard > 0.45 ? (hard - 0.45) / 0.55 : 0, cloth: 0.18 + 0.3 * hard };
}

// ------------------------------------------------------------------ charge

/** The game drives the charge hum with `setRate(0.75 + 0.9 * charge)`: this reads the charge back out. */
export function chargeFromRate(rate: number) {
  return clamp01((rate - 0.75) / 0.9);
}

/** The shimmer over a charge: quiet and low at first, brighter and higher as it fills. */
export function shimmerMix(charge: number): { gain: number; cents: number } {
  const c = clamp01(charge);
  return { gain: 0.15 + 0.85 * Math.pow(c, 1.6), cents: 1200 * c };
}

/** A charge counts as full from here: the confirmation sounds once when it is crossed. */
export const CHARGE_FULL = 0.995;

// ------------------------------------------------------------------ ambience

export interface AmbienceInput {
  /** 0..1: how close the river or the lake is. */
  water: number;
  /** Ground speed, m/s. */
  speed: number;
  /** Height of the player, metres above the valley floor. */
  height: number;
  /** 0..1: how hot the grass underfoot is. */
  burning: number;
  /** 0..1: how much has just been blown up nearby (see `fearAfter`). */
  fear: number;
  /** 0..1: a dark spell is over the valley (singularity, eclipse, a taken sun, a storm). */
  dark: number;
  /** 0..1: how near the giant is (see `giantNearness`). */
  giant: number;
}

export interface AmbienceMix {
  wind: number;
  /** Playback speed of the wind: it rises a little with height and speed. */
  windRate: number;
  /** A howl on top of the wind, on hilltops and at a sprint. */
  howl: number;
  birds: number;
  water: number;
  crackle: number;
  /** A low rumble in the ground as the giant nears. */
  rumble: number;
  /** Level of the whole bed: the meadow steps back while a dark spell is over the valley. */
  bed: number;
}

/** Levels of the ambient beds for where the player is and what is happening. */
export function ambienceMix(i: AmbienceInput): AmbienceMix {
  const high = clamp01(i.height / 30);
  const fast = smooth(5.5, 9.5, i.speed);
  const dark = clamp01(i.dark), fear = clamp01(i.fear);
  return {
    wind: 0.24 + 0.3 * high + 0.05 * clamp01(i.speed / 5.2) + 0.12 * fast + 0.1 * dark,
    windRate: 1 + 0.12 * high + 0.1 * fast,
    howl: 0.5 * Math.pow(high, 1.5) + 0.16 * fast,
    // Birds go quiet when things explode, stay away while the sky is wrong, and thin as the giant nears.
    birds: 0.16 * (1 - 0.92 * fear) * (1 - 0.85 * dark) * (1 - 0.5 * clamp01(i.burning)) * (1 - 0.6 * clamp01(i.giant)),
    water: 0.5 * i.water * i.water,
    crackle: 0.55 * clamp01(i.burning),
    rumble: 0.6 * Math.pow(clamp01(i.giant), 1.4),
    bed: 1 - 0.65 * dark,
  };
}

/** How near the giant is, 0..1: felt from 80 m, full within 14 m. */
export function giantNearness(distance: number) {
  return 1 - smooth(14, 80, distance);
}

/** A footfall heard this long ago still counts as the giant walking; after that the ground settles. */
export function giantFresh(sinceStep: number) {
  return 1 - smooth(2.5, 6, sinceStep);
}

/** Fear left `dt` seconds later: birds are back to half voice about ten seconds after a blast. */
export function fearDecay(fear: number, dt: number) {
  return clamp01(fear) * Math.pow(0.5, Math.max(0, dt) / 10);
}

/** Fear after a blast of `size` (1 = a fireball, 2+ = a meteor) at `nearness` 0..1. */
export function fearAfter(fear: number, size: number, nearness: number) {
  return clamp01(Math.max(fear, clamp01(fear) + clamp01(size / 2) * (0.25 + 0.75 * clamp01(nearness))));
}

/** How far the ambience steps back for an impact (0 = not at all, 1 = silent), by size and nearness. */
export function dipDepth(size: number, nearness: number) {
  return Math.min(0.85, 0.35 * clamp01(size / 2) + 0.5 * clamp01(size / 2) * clamp01(nearness));
}

// ------------------------------------------------------------------ interface

/**
 * Each spell in the bar has its own note when picked: a major scale going up the bar, from
 * a fifth under the recorded tick to an octave over it (twelve places, no two alike).
 */
export function selectRate(index: number | undefined) {
  if (index === undefined || index < 0) return 1;
  const steps = [0, 2, 4, 5, 7, 9, 11];
  const i = Math.floor(index);
  return Math.pow(2, (steps[i % 7] + 12 * Math.floor(i / 7) - 7) / 12);
}

// ------------------------------------------------------------------ master

/**
 * The curve of the last stage: straight up to `knee`, then bent so that no input, however
 * loud, comes out over full scale. `n` points from -1 to 1 (inputs beyond are held).
 */
export function softClipCurve(n = 1025, knee = 0.8): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    const a = Math.abs(x);
    const y = a <= knee ? a : knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee));
    curve[i] = Math.sign(x) * y;
  }
  return curve;
}

// The giant's motion as plain curves, with no rendering in it, so the timing can be
// unit-tested: the walk (where each foot is in its step), the slam (wind-up, hold,
// downswing), the rise out of the ground, the throw and the death. monsters.ts turns
// these numbers into joint angles.

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
/** 0 below `a`, 1 above `b`, a soft S between. */
export const ramp = (a: number, b: number, v: number) => {
  const t = clamp01((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};

// ------------------------------------------------------------------ the walk

/** Metres between two footfalls. */
export const STEP_LENGTH = 2;
/** Share of its cycle a foot stands on the ground: over half, so both feet are down as the weight changes over. */
export const STANCE = 0.62;

export interface FootPath {
  /** Ankle ahead of the hip (+) or behind it (-), in the same unit as `stride`. */
  fwd: number;
  /** Ankle above the ground, in the same unit as `lift`. */
  up: number;
  /** True while the foot stands on the ground. */
  planted: boolean;
  /** 0..1 through the swing (0 while planted). */
  swing: number;
}

/**
 * Where one foot is in its step. `phase` counts cycles (two footfalls) and the foot lands
 * at every whole number. On the ground the foot goes back at exactly the pace the body goes
 * forward, so it does not slide; in the air it is carried forward, lifted early and set
 * down late, as a heavy foot is.
 */
export function footPath(phase: number, stride: number, lift: number, out: FootPath = { fwd: 0, up: 0, planted: true, swing: 0 }): FootPath {
  const p = phase - Math.floor(phase);
  if (p < STANCE) {
    out.fwd = stride * (0.5 - p / STANCE);
    out.up = 0;
    out.planted = true;
    out.swing = 0;
    return out;
  }
  const s = (p - STANCE) / (1 - STANCE);
  out.fwd = stride * (ramp(0, 1, s) - 0.5);
  // Up fast, held, then down the last stretch: the foot hangs before it drops.
  out.up = lift * ramp(0, 0.3, s) * (1 - ramp(0.72, 1, s));
  out.planted = false;
  out.swing = s;
  return out;
}

export interface LegAngles {
  /** Thigh forward of straight down (radians). */
  thigh: number;
  /** Knee bend (0 = straight leg). */
  knee: number;
}

/**
 * Two-bone leg: the angles that put the ankle `fwd` ahead of the hip and `down` below it,
 * knee forward. A target out of reach gives a straight leg toward it.
 */
export function legAngles(fwd: number, down: number, thigh: number, shin: number, out: LegAngles = { thigh: 0, knee: 0 }): LegAngles {
  const reach = thigh + shin;
  const d = Math.min(reach * 0.999, Math.max(Math.abs(thigh - shin) + 1e-3, Math.hypot(fwd, down)));
  const inner = Math.acos(Math.min(1, Math.max(-1, (thigh * thigh + shin * shin - d * d) / (2 * thigh * shin))));
  const atHip = Math.acos(Math.min(1, Math.max(-1, (thigh * thigh + d * d - shin * shin) / (2 * thigh * d))));
  out.knee = Math.PI - inner;
  out.thigh = Math.atan2(fwd, down) + atHip;
  return out;
}

// ------------------------------------------------------------------ the slam

/** Share of the wind-up at which the arms start down: the swing takes the rest. */
export const SWING_AT = 0.84;

export interface SlamPose {
  /** 0..1: the dip before the arms go up (the first thing the player sees). */
  coil: number;
  /** 0..1: arms overhead. */
  raise: number;
  /** 0..1: the downswing; 1 is the fists on the ground. */
  swing: number;
  /** 0..1: the shake of the arms held at the top. */
  tremble: number;
  /** 0..1: head back, jaw open. */
  roar: number;
}

/**
 * The wind-up as shares of its length, so the fists always land on the frame the hit is
 * resolved: a dip, a long rise that the player can read, a held beat at the top, and a
 * short accelerating swing.
 */
export function slamPose(t: number, windup: number, out: SlamPose = { coil: 0, raise: 0, swing: 0, tremble: 0, roar: 0 }): SlamPose {
  const u = clamp01(t / windup);
  out.coil = ramp(0, 0.12, u) * (1 - ramp(0.14, 0.4, u));
  out.raise = ramp(0.08, 0.6, u);
  const s = clamp01((u - SWING_AT) / (1 - SWING_AT));
  out.swing = s * s;
  out.tremble = ramp(0.55, 0.7, u) * (1 - s);
  out.roar = ramp(0.04, 0.22, u) * (1 - ramp(0.78, 0.95, u));
  return out;
}

/** After the hit: 1 while the fists stay in the ground, easing to 0 as it straightens (well inside `recover`). */
export function slamRecover(t: number, recover: number) {
  const hold = 0.32;
  if (t <= hold) return 1;
  return 1 - ramp(hold, Math.max(hold + 0.6, recover * 0.72), t);
}

// ------------------------------------------------------------------ hits

/** How hard a hit rocks the body, 0..1. Burns ticking every frame (under 4) do not. */
export function flinchStrength(amount: number, knockback = 0) {
  if (amount < 4) return 0;
  return clamp01(0.1 + amount / 170 + knockback / 60);
}

/** Health thresholds at which a piece of the body breaks off: 0 whole, 3 nearly gone. */
export function damageStage(hpFraction: number) {
  return hpFraction > 0.75 ? 0 : hpFraction > 0.5 ? 1 : hpFraction > 0.25 ? 2 : 3;
}

/** 0 at full health, 1 when nearly dead: how bright and how hot the eyes and cracks burn. */
export function rageOf(hpFraction: number) {
  const r = clamp01((1 - hpFraction) / 0.88);
  return r * r * (3 - 2 * r);
}

// ------------------------------------------------------------------ the rise

/** Seconds from the earth breaking to the giant standing clear of it. */
export const RISE_TIME = 3.6;

/**
 * How much of its height is still under the ground, 1..0. Two heaves with a hang between,
 * as something heavy drags itself out: the head and shoulders first, then the rest.
 */
export function riseSink(t: number) {
  const u = clamp01(t / RISE_TIME);
  const first = ramp(0, 0.42, u);
  const second = ramp(0.5, 1, u);
  return 1 - (0.48 * first + 0.52 * second);
}

// ------------------------------------------------------------------ the throw

export interface ThrowPlan {
  /** Seconds on its back before it moves. */
  lie: number;
  /** Seconds to get back on its feet. */
  getUp: number;
  /** Extra height of the arc the body is drawn on (m), on top of the real hop. */
  arc: number;
}

/** A blast that takes it off its feet: the harder the throw, the higher the arc and the longer it lies. */
export function throwPlan(speed: number, thrownAt: number): ThrowPlan {
  const k = clamp01((speed - thrownAt) / (thrownAt * 3));
  return { lie: 0.45 + 0.5 * k, getUp: 1.5, arc: 1.2 + 2.2 * k };
}

/** How far over the body has gone, 0 upright .. 1 flat, `u` 0..1 through the fall. Fast at first, as a shove is. */
export function tumble(u: number) {
  const t = clamp01(u);
  return 1 - (1 - t) * (1 - t);
}

/** Getting up, `u` 0..1: 1 flat .. 0 upright. It sits up first, gathers, then stands. */
export function getUp(u: number) {
  const t = clamp01(u);
  return 1 - (0.42 * ramp(0, 0.4, t) + 0.58 * ramp(0.5, 1, t));
}

// ------------------------------------------------------------------ the death

/** Seconds the dead body stands locked, cracking with light, before it falls apart. */
export const DEATH_LOCK = 1.15;

/** 0..1 through the lock: slow at first, then running away. */
export function deathGlow(t: number) {
  const u = clamp01(t / DEATH_LOCK);
  return u * u * (0.6 + 0.4 * u);
}

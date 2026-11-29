// Animation curves, as pure math: the shape of a cast (a short pull back, a snap forward
// past the mark, a settle, a slow return), eased charge build-ups with a tremble that grows
// near full charge, springs for the things that lag behind (sleeves, elbows, the staff), and
// the two-bone reach that hangs an arm between a shoulder and a wrist.

export interface CastTiming {
  /** Seconds of pull back before the release. */
  antic: number;
  /** Seconds of the snap forward. */
  snap: number;
  /** Seconds held at the end of the thrust (the settle happens inside this). */
  hold: number;
  /** Seconds to come back to rest. */
  recover: number;
}

export const CAST: CastTiming = { antic: 0.06, snap: 0.085, hold: 0.42, recover: 0.5 };
/** How far the pull back goes the other way, and how far the snap overshoots. */
const PULL = 0.2;
const OVER = 0.16;

export function castDuration(c: CastTiming = CAST) {
  return c.antic + c.snap + c.hold + c.recover;
}

/**
 * How far into its thrust a casting hand is, `t` seconds after the release:
 * 0 at rest, below 0 in the pull back, above 1 in the overshoot, 1 while held, back to 0.
 */
export function castCurve(t: number, c: CastTiming = CAST): number {
  if (!(t >= 0)) return 0;
  if (t < c.antic) {
    // Anticipation: ease out into the pull back.
    const u = t / c.antic;
    return -PULL * (1 - (1 - u) * (1 - u));
  }
  t -= c.antic;
  if (t < c.snap) {
    // The release: slow for an instant, then fast (ease in), arriving past the mark.
    const u = t / c.snap;
    return -PULL + (1 + OVER + PULL) * u * u * (3 - 2 * u) * (0.55 + 0.45 * u);
  }
  t -= c.snap;
  // Overshoot and settle: a damped ring round 1.
  const settle = 1 + OVER * Math.exp(-11 * t) * Math.cos(24 * t);
  if (t < c.hold) return settle;
  t -= c.hold;
  if (t >= c.recover) return 0;
  // Recovery: an unhurried ease in and out.
  const u = t / c.recover;
  const end = 1 + OVER * Math.exp(-11 * c.hold) * Math.cos(24 * c.hold);
  return end * (1 - u * u * u * (u * (6 * u - 15) + 10));
}

/** The seconds at which the snap lands (the follow-through starts here). */
export function castImpactTime(c: CastTiming = CAST) {
  return c.antic + c.snap;
}

/** A charge level 0..1 eased so it starts quickly and leans into the last stretch. */
export function chargeEase(level: number) {
  const c = Math.min(1, Math.max(0, level));
  return 1 - Math.pow(1 - c, 1.8);
}

/**
 * The tremble of something held at charge `level`: nothing at first, then growing fast near
 * full charge. Returns two values in about -1..1 (for two axes), already scaled by the level.
 */
export function tremble(level: number, time: number): [number, number] {
  const c = Math.min(1, Math.max(0, level));
  const amp = c * c * c;
  if (amp < 1e-4) return [0, 0];
  return [amp * (Math.sin(time * 47) * 0.6 + Math.sin(time * 71 + 1.3) * 0.4), amp * (Math.sin(time * 53 + 0.7) * 0.6 + Math.sin(time * 83 + 2.1) * 0.4)];
}

/** Ease that runs a little past the end and comes back (for things swapped in and out). */
export function backOut(t: number, s = 1.5) {
  const u = Math.min(1, Math.max(0, t)) - 1;
  return 1 + (s + 1) * u * u * u + s * u * u;
}

/**
 * A spring toward a moving target: `freq` in Hz, `damping` 1 = no overshoot, less = bouncier.
 * Stepped in small slices, so a slow frame cannot blow it up.
 */
export class Spring {
  x = 0;
  v = 0;
  constructor(public freq = 5, public damping = 0.6, x = 0) {
    this.x = x;
  }
  step(target: number, dt: number) {
    if (!(dt > 0)) return this.x;
    const w = 2 * Math.PI * this.freq;
    const n = Math.max(1, Math.ceil(dt / 0.004));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.v += (-w * w * (this.x - target) - 2 * this.damping * w * this.v) * h;
      this.x += this.v * h;
    }
    return this.x;
  }
  snap(x: number) {
    this.x = x;
    this.v = 0;
  }
}

export interface P3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Two-bone reach: where the elbow is for a shoulder, a wrist and two bone lengths, bent
 * toward `pole`. When the wrist is out of reach the arm is as straight as `maxStretch` lets
 * it be (never locked dead straight) and `shoulder` is returned moved toward the wrist, as a
 * person leans into a long reach.
 */
export function solveArm(shoulder: P3, wrist: P3, upper: number, fore: number, pole: P3, maxStretch = 0.97): { elbow: P3; shoulder: P3 } {
  let dx = wrist.x - shoulder.x, dy = wrist.y - shoulder.y, dz = wrist.z - shoulder.z;
  let d = Math.hypot(dx, dy, dz) || 1e-6;
  const reach = (upper + fore) * maxStretch;
  const sh = { x: shoulder.x, y: shoulder.y, z: shoulder.z };
  if (d > reach) {
    const k = (d - reach) / d;
    sh.x += dx * k;
    sh.y += dy * k;
    sh.z += dz * k;
    dx = wrist.x - sh.x;
    dy = wrist.y - sh.y;
    dz = wrist.z - sh.z;
    d = reach;
  }
  d = Math.max(d, Math.abs(upper - fore) + 1e-4);
  const ux = dx / d, uy = dy / d, uz = dz / d;
  // Distance along the shoulder-wrist line to the point under the elbow, and its height.
  const a = (upper * upper - fore * fore + d * d) / (2 * d);
  const h = Math.sqrt(Math.max(0, upper * upper - a * a));
  // The pole, with its part along the arm removed.
  const pd = pole.x * ux + pole.y * uy + pole.z * uz;
  let px = pole.x - ux * pd, py = pole.y - uy * pd, pz = pole.z - uz * pd;
  let pl = Math.hypot(px, py, pz);
  if (pl < 1e-5) {
    // Pole along the arm: any side will do; pick one square to it.
    px = -uy;
    py = ux;
    pz = 0;
    pl = Math.hypot(px, py, pz) || 1;
    if (pl < 1e-5) {
      px = 1;
      pl = 1;
    }
  }
  return { elbow: { x: sh.x + ux * a + (px / pl) * h, y: sh.y + uy * a + (py / pl) * h, z: sh.z + uz * a + (pz / pl) * h }, shoulder: sh };
}

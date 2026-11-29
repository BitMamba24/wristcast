// One Euro filter (Casiez, Roussel, Vogel 2012): low lag when moving fast,
// strong smoothing when nearly still. Removes landmark jitter without making
// the hand feel sluggish.

function alpha(cutoff: number, dt: number) {
  const tau = 1 / (2 * Math.PI * cutoff);
  return 1 / (1 + tau / dt);
}

export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  constructor(
    public minCutoff = 1.2,
    public beta = 0.02,
    public dCutoff = 1.0,
  ) {}

  reset() {
    this.x = null;
    this.dx = 0;
  }

  filter(value: number, dt: number): number {
    if (this.x === null || !(dt > 0)) {
      this.x = value;
      return value;
    }
    const d = (value - this.x) / dt;
    this.dx += alpha(this.dCutoff, dt) * (d - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x += alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}

/**
 * Tuning for the hand, as [minCutoff (Hz), beta]. The cut-off rises with speed by `beta` Hz
 * for each unit per second, so the two sets differ by the units they filter:
 *  image: picture coordinates (0..1). A hand crossing the picture in a second gets about
 *         10 Hz (some 16 ms behind); a hand held still gets 1.3 Hz and does not shiver.
 *  world: metres round the palm. Fingers curl at a few tenths of a metre a second, so beta
 *         is large: 0.3 m/s gets about 18 Hz (9 ms behind) where the old setting gave under 2.
 * steady: the old, slow setting. Gesture recognition, the palm push and the aim keep it: they
 *         need a hand that does not flicker, not one that is quick.
 */
export const HAND_FILTER = { image: [1.3, 9], world: [1.6, 55], steady: [1.4, 0.9] } as const;

export interface P3 {
  x: number;
  y: number;
  z: number;
}

/** Filters a fixed-size array of 3D points. */
export class OneEuroPoints {
  private f: OneEuro[];
  constructor(count: number, minCutoff: number, beta: number) {
    this.f = Array.from({ length: count * 3 }, () => new OneEuro(minCutoff, beta));
  }
  reset() {
    this.f.forEach((f) => f.reset());
  }
  filter(points: readonly P3[], dt: number): P3[] {
    return points.map((p, i) => ({
      x: this.f[i * 3].filter(p.x, dt),
      y: this.f[i * 3 + 1].filter(p.y, dt),
      z: this.f[i * 3 + 2].filter(p.z, dt),
    }));
  }
}

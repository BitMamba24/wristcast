// The two-hand part of the Spirit Bomb with the webcam: where the sphere hangs (between
// the two palms), when it is thrown (both hands pushed toward the screen) and when the
// gathered light is let go (hands lowered or lost for too long). Pure, so the tests can
// drive it with made-up landmarks and a made-up clock.

import { OneEuro } from './oneEuro';
import type { Vec3 } from './gestures';

export interface P2 {
  x: number;
  y: number;
}

/** A real palm is about this much longer (wrist to middle knuckle) than wide (index to pinky knuckle). */
const PALM_LENGTH_TO_WIDTH = 1.35;

/**
 * How big the palm looks in the picture (aspect-corrected). The larger of its length and
 * its width, so tipping the hand forward or turning it sideways (which shortens one of the
 * two) does not read as the hand moving away or toward the camera.
 */
export function palmScale(lm: readonly Vec3[], aspect = 4 / 3) {
  const length = Math.hypot((lm[9].x - lm[0].x) * aspect, lm[9].y - lm[0].y);
  const width = Math.hypot((lm[17].x - lm[5].x) * aspect, lm[17].y - lm[5].y);
  return Math.max(length, width * PALM_LENGTH_TO_WIDTH);
}

/**
 * The point half way between two palms, smoothed. With only one hand tracked (or none) it
 * stays where it last was for `holdMs`, so a hand the tracker drops for a moment does not
 * pull the point onto the other hand; after that it gives null.
 */
export class HandsMidpoint {
  private fx: OneEuro;
  private fy: OneEuro;
  private last: P2 | null = null;
  private bothAt = -Infinity;
  /** True while the point is being held because a hand is missing. */
  held = false;

  constructor(
    public holdMs = 900,
    minCutoff = 1.2,
    beta = 0.8,
  ) {
    this.fx = new OneEuro(minCutoff, beta);
    this.fy = new OneEuro(minCutoff, beta);
  }

  reset() {
    this.fx.reset();
    this.fy.reset();
    this.last = null;
    this.bothAt = -Infinity;
    this.held = false;
  }

  /** `a`, `b`: the two palms (any units, such as screen NDC); `dt` in seconds, `now` in ms. */
  update(a: P2 | null | undefined, b: P2 | null | undefined, now: number, dt: number): P2 | null {
    if (a && b) {
      if (now - this.bothAt > this.holdMs) {
        this.fx.reset();
        this.fy.reset();
      }
      this.bothAt = now;
      this.held = false;
      this.last = { x: this.fx.filter((a.x + b.x) / 2, dt), y: this.fy.filter((a.y + b.y) / 2, dt) };
      return this.last;
    }
    if (this.last && now - this.bothAt <= this.holdMs) {
      this.held = true;
      return this.last;
    }
    this.reset();
    return null;
  }
}

interface Sample {
  t: number;
  s: number;
}

/**
 * Detects both hands pushed toward the screen. The webcam faces the player, so a push makes
 * both hands grow in the picture quickly. (Landmark z is too noisy for this; apparent palm
 * size is steady.) It fires when, inside `windowMs`, each hand has grown by `each` and the
 * two together (geometric mean) by `growth`, and the last two samples of each hand both
 * show it, so one bad frame cannot fire it.
 *
 * The hands are told apart by where they are in the picture (left and right), not by the
 * order they arrive in: the tracker may swap which one it calls the first after a dropout.
 * Frames with a hand missing are skipped (a fast push often costs the tracker a hand for a
 * frame or two); after `gapMs` without both hands it starts again from nothing.
 */
export class TwoHandPush {
  private tracks: [Sample[], Sample[]] = [[], []];
  private lastAt = -Infinity;
  private lastFire = -Infinity;

  constructor(
    public windowMs = 300,
    public growth = 1.22,
    public each = 1.1,
    public minSpanMs = 30,
    public gapMs = 250,
    public cooldownMs = 600,
  ) {}

  reset() {
    this.tracks = [[], []];
  }

  /** `hands`: palm x in the picture and apparent palm size, for each hand in view. */
  update(hands: readonly { x: number; size: number }[], now: number): boolean {
    if (now - this.lastAt > this.gapMs) this.reset();
    if (hands.length !== 2 || !(hands[0].size > 0) || !(hands[1].size > 0)) return false;
    this.lastAt = now;
    const [l, r] = hands[0].x <= hands[1].x ? [hands[0], hands[1]] : [hands[1], hands[0]];
    let product = 1;
    let ok = now - this.lastFire >= this.cooldownMs;
    [l, r].forEach((h, i) => {
      const tr = this.tracks[i];
      tr.push({ t: now, s: h.size });
      while (tr.length && now - tr[0].t > this.windowMs) tr.shift();
      // The two newest samples are "now"; everything before them is what it grew from.
      // (Three samples are enough, so a slow tracker, 10 to 15 detections a second, still gets a push.)
      if (tr.length < 3 || tr[tr.length - 2].t - tr[0].t < this.minSpanMs) {
        ok = false;
        return;
      }
      const cur = Math.min(tr[tr.length - 1].s, tr[tr.length - 2].s);
      let base = Infinity;
      for (let k = 0; k < tr.length - 2; k++) base = Math.min(base, tr[k].s);
      const g = cur / base;
      if (g < this.each) ok = false;
      product *= g;
    });
    if (!ok || Math.sqrt(product) < this.growth) return false;
    this.lastFire = now;
    this.reset();
    return true;
  }
}

export type StarStep = 'idle' | 'start' | 'hold' | 'throw' | 'cancel';

export interface StarInput {
  /** A hand charge of the Spirit Bomb is running. */
  charging: boolean;
  /** How far the charge has got, 0..1. */
  charge: number;
  /** Both hands are in view. */
  both: boolean;
  /** Both hands are up: above the start line before a charge, above the (lower) hold line during one. */
  raised: boolean;
  /** The push detector fired on this frame. */
  pushed: boolean;
  /** Milliseconds. */
  now: number;
}

/** The hands start a charge above this line of the picture (image y, 0 = top) ... */
export const STAR_RAISE_LINE = 0.42;
/** ... and keep it while they stay above this one. */
export const STAR_HOLD_LINE = 0.58;

/**
 * What the Spirit Bomb does with two tracked hands: raising both starts the gathering, a
 * push of both toward the screen throws it (once it has gathered for long enough), and
 * hands kept low, or lost from view, past a grace period scatter the light. Lowering the
 * hands never throws it. The grace for low hands is longer than a push takes, because a
 * push from overhead also brings the hands down in the picture.
 */
export class StarRelease {
  private okAt = -Infinity;

  constructor(
    public minCharge = 0.2,
    public lowGraceMs = 900,
    public lostGraceMs = 600,
  ) {}

  update(i: StarInput): StarStep {
    if (!i.charging) {
      if (!(i.both && i.raised)) return 'idle';
      this.okAt = i.now;
      return 'start';
    }
    // A push before the light has gathered is ignored: it neither throws nor scatters.
    if (i.pushed && i.both && i.charge >= this.minCharge) return 'throw';
    if (i.both && i.raised) {
      this.okAt = i.now;
      return 'hold';
    }
    return i.now - this.okAt > (i.both ? this.lowGraceMs : this.lostGraceMs) ? 'cancel' : 'hold';
  }
}

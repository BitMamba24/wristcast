// The punctuation of a big hit, as pure timing: a hit-stop (the world freezes for a few
// hundredths of a second), an impact frame (the picture goes ink-and-paper for a frame or
// two), and a zoom punch (the view snaps in and springs back). No rendering here.

const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/**
 * Freezes the simulation for a moment, then lets it go: after the freeze the world's clock
 * climbs from stopped to full speed over a few hundredths of a second instead of jumping,
 * so the hit has weight and the restart does not read as a dropped frame. Only the world's
 * clock is touched: input, hand tracking and sound keep real time. Hits do not stack, and a
 * new freeze cannot start until `cooldown` seconds after the last one, so a beam or a
 * tornado ticking every frame can never hold the game still.
 */
export class HitStop {
  private left = 0;
  private wait = 0;
  /** Length of the climb back to full speed for the hit in hand (s), and how far into it we are. */
  private ramp = 0;
  private into = 0;
  /** Freezes started (for tests). */
  count = 0;

  constructor(readonly minMs = 60, readonly maxMs = 120, readonly cooldown = 0.55, readonly easeMinMs = 30, readonly easeMaxMs = 70) {}

  /** `strength` 0..1 picks the length between the shortest and the longest. False when refused. */
  trigger(strength = 1): boolean {
    if (this.wait > 0 || this.left > 0) return false;
    const k = clamp(strength, 0, 1);
    this.left = (this.minMs + (this.maxMs - this.minMs) * k) / 1000;
    this.ramp = (this.easeMinMs + (this.easeMaxMs - this.easeMinMs) * k) / 1000;
    this.into = 0;
    this.wait = this.left + this.cooldown;
    this.count++;
    return true;
  }

  get frozen() {
    return this.left > 0;
  }

  /** World time lost to one hit of this strength (s): the freeze, and half of the climb back. */
  cost(strength = 1) {
    const k = clamp(strength, 0, 1);
    return (this.minMs + (this.maxMs - this.minMs) * k + (this.easeMinMs + (this.easeMaxMs - this.easeMinMs) * k) / 2) / 1000;
  }

  /** Takes the real frame time, returns the time the world should advance by. */
  step(dt: number): number {
    if (!(dt > 0)) return 0;
    this.wait = Math.max(0, this.wait - dt);
    let rest = dt;
    if (this.left > 0) {
      const held = Math.min(this.left, rest);
      this.left -= held;
      if (this.left < 1e-6) this.left = 0;
      rest -= held;
      if (this.left > 0) return 0;
    }
    if (this.into >= this.ramp) return rest;
    // The climb back: speed rises in a straight line from 0 to 1 over `ramp`. Worked out
    // exactly (the area under the line), so it is the same at any frame rate.
    const a = this.into;
    const b = Math.min(this.ramp, a + rest);
    this.into = b;
    const slow = (b * b - a * a) / (2 * this.ramp);
    // Whatever is left of the frame after the climb plays on at full speed.
    return slow + (rest - (b - a));
  }

  reset() {
    this.left = 0;
    this.wait = 0;
    this.ramp = 0;
    this.into = 0;
  }
}

export interface ImpactLook {
  /** 0..1: how much of the picture is replaced by ink and paper. */
  amount: number;
  /** White on black (true) or black on white. */
  inverted: boolean;
}

/**
 * The impact frame: `invertedMs` of white-on-black, then `plainMs` of black-on-white, then
 * gone. Long enough to be read as a drawn poster and not as a flicker: a tenth of a second,
 * three or four frames of each at 60 frames a second, while the hit-stop holds the picture
 * still under it. The biggest hits stretch it, up to `longest` times.
 */
export class ImpactFrame {
  private age = Infinity;
  private wait = 0;
  private stretch = 1;
  count = 0;
  /** For screenshots: holds the flash on its first phase instead of letting it run out. */
  hold = false;

  constructor(readonly invertedMs = 60, readonly plainMs = 50, readonly cooldown = 0.5, readonly longest = 1.8) {}

  /** `strength` 0..1 stretches the frame for the biggest hits. False when refused. */
  trigger(strength = 0): boolean {
    if (this.wait > 0) return false;
    this.age = 0;
    this.stretch = 1 + (this.longest - 1) * clamp(strength, 0, 1);
    this.wait = this.cooldown;
    this.count++;
    return true;
  }

  step(dt: number): ImpactLook {
    this.wait = Math.max(0, this.wait - Math.max(0, dt));
    if (this.age === Infinity) return { amount: 0, inverted: false };
    if (this.hold) return { amount: 1, inverted: true };
    const ms = (this.age * 1000) / this.stretch;
    this.age += Math.max(0, dt);
    if (ms < this.invertedMs) return { amount: 1, inverted: true };
    if (ms < this.invertedMs + this.plainMs) return { amount: 1, inverted: false };
    this.age = Infinity;
    return { amount: 0, inverted: false };
  }

  reset() {
    this.age = Infinity;
    this.wait = 0;
    this.stretch = 1;
    this.hold = false;
  }
}

/**
 * Zoom punch: the field of view snaps narrower by `kick` degrees on a release and springs
 * back, swinging a little wide before it settles.
 */
export class ZoomPunch {
  private x = 0;
  private v = 0;

  private held = 0;

  // A stiffer, slightly looser spring than a soft camera would have: the view snaps back
  // fast and swings wide once, which is what makes the release read as a blow.
  constructor(readonly freq = 2.7, readonly damping = 0.38, readonly holdMs = 80) {}

  /** `amount` 0..1. */
  kick(amount: number, degrees = 9) {
    this.x = Math.min(this.x, -degrees * clamp(amount, 0, 1));
    this.v = 0;
    // Held in for a moment before it springs back, so the punch reads even on a slow frame.
    this.held = this.holdMs / 1000;
  }

  /** Degrees to add to the field of view this frame (negative = zoomed in). */
  step(dt: number): number {
    if (this.x === 0 && this.v === 0) return 0;
    if (this.held > 0) {
      this.held -= Math.max(0, dt);
      return this.x;
    }
    const w = 2 * Math.PI * this.freq;
    const n = Math.max(1, Math.ceil(Math.max(0, dt) / 0.004));
    const h = Math.max(0, dt) / n;
    for (let i = 0; i < n; i++) {
      this.v += (-w * w * this.x - 2 * this.damping * w * this.v) * h;
      this.x += this.v * h;
    }
    if (Math.abs(this.x) < 0.01 && Math.abs(this.v) < 0.05) {
      this.x = 0;
      this.v = 0;
    }
    return this.x;
  }

  reset() {
    this.x = 0;
    this.v = 0;
    this.held = 0;
  }
}

// The caster of the Spirit Bomb is lifted off the ground while the light gathers, hangs
// there while the sphere falls and bursts, and floats back down. This is only the height
// over time; the player (player.ts) is the one that is moved. Pure, so it can be tested.

export type LevitationState = 'ground' | 'rising' | 'aloft' | 'descending';

const ease = (k: number) => k * k * (3 - 2 * k);

export class Levitation {
  /** 0 on the ground, 1 at the top: how far through the rise. */
  private p = 0;
  private time = 0;
  state: LevitationState = 'ground';

  constructor(
    /** Metres above where the caster stood. */
    public top = 16,
    /** Seconds from the ground to the top. */
    public riseTime = 3.6,
    /** Seconds from the top back to the ground. */
    public descendTime = 1.5,
    /** Metres the caster bobs up and down by at the top. */
    public bob = 0.22,
  ) {}

  /** True from the moment the feet leave the ground until they are back on it: no walking, no gravity. */
  get active() {
    return this.p > 0;
  }

  /** 0..1: how much of the full height has been reached (eased). */
  get share() {
    return ease(this.p);
  }

  /** Metres above the ground now. Never below 0, never above `top` plus the bob. */
  get height() {
    const k = ease(this.p);
    return this.top * k + Math.sin(this.time * 1.7) * this.bob * k;
  }

  /**
   * `hold`: the spell still wants the caster in the air (gathering, the sphere in flight, the
   * blast). Returns the height. A release part way up comes down from there; a new hold
   * part way down goes up again from there.
   */
  update(dt: number, hold: boolean) {
    this.time += dt;
    if (hold) {
      this.p = Math.min(1, this.p + dt / this.riseTime);
      this.state = this.p >= 1 ? 'aloft' : 'rising';
    } else if (this.p > 0) {
      this.p = Math.max(0, this.p - dt / this.descendTime);
      this.state = this.p > 0 ? 'descending' : 'ground';
    } else this.state = 'ground';
    return this.height;
  }

  /** Back on the ground at once (respawn, the R key). */
  reset() {
    this.p = 0;
    this.state = 'ground';
  }
}

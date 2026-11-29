// A fixed set of slots handed out and taken back: the bookkeeping behind every pooled thing
// that flies about (broken trees, rubble). Nothing is ever created while the game runs;
// when every slot is busy the oldest one is taken over. Pure: no rendering, no physics.

export class SlotPool {
  private born: Float64Array;
  private life: Float32Array;
  private on: Uint8Array;
  private clock = 0;
  private count = 0;
  /** Slots in use may be capped below the capacity (quality tiers). */
  limit: number;

  constructor(readonly capacity: number) {
    this.born = new Float64Array(capacity);
    this.life = new Float32Array(capacity);
    this.on = new Uint8Array(capacity);
    this.limit = capacity;
  }

  get active() {
    return this.count;
  }

  isActive(i: number) {
    return this.on[i] === 1;
  }

  /** Seconds this slot has left (0 when free). */
  left(i: number) {
    return this.on[i] ? this.life[i] : 0;
  }

  /**
   * A slot for something new that lives `life` seconds: a free one, else the oldest in use.
   * `recycled` says the slot was taken from something still alive. Null when the limit is 0.
   */
  acquire(life: number): { index: number; recycled: boolean } | null {
    const n = Math.min(this.limit, this.capacity);
    if (n <= 0) return null;
    let index = -1;
    let oldest = Infinity;
    for (let i = 0; i < n; i++) {
      if (!this.on[i]) {
        index = i;
        oldest = -1;
        break;
      }
      if (this.born[i] < oldest) {
        oldest = this.born[i];
        index = i;
      }
    }
    const recycled = this.on[index] === 1;
    if (!recycled) this.count++;
    this.on[index] = 1;
    this.born[index] = this.clock;
    this.life[index] = life;
    // Later acquisitions in the same tick still count as younger.
    this.clock += 1e-6;
    return { index, recycled };
  }

  release(i: number) {
    if (!this.on[i]) return;
    this.on[i] = 0;
    this.count--;
  }

  /** Ages every slot; returns the ones whose time ran out (already released). */
  step(dt: number): number[] {
    this.clock += dt;
    const done: number[] = [];
    for (let i = 0; i < this.capacity; i++) {
      if (!this.on[i]) continue;
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        this.release(i);
        done.push(i);
      }
    }
    return done;
  }

  /** Lowering the limit frees whatever sits above it; returns those slots. */
  setLimit(limit: number): number[] {
    this.limit = Math.max(0, Math.min(this.capacity, Math.floor(limit)));
    const freed: number[] = [];
    for (let i = this.limit; i < this.capacity; i++) {
      if (this.on[i]) {
        this.release(i);
        freed.push(i);
      }
    }
    return freed;
  }

  clear() {
    this.on.fill(0);
    this.count = 0;
  }
}

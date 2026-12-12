// What spells have done to the grass, as a small map over the whole world: each texel
// stores burnt, an unused channel, lush (regrown) and heat (fresh embers). The grass and ground
// shaders sample it as a texture; this module owns the bytes. No rendering here.

export const STATE_SIZE = 512;
const BURNT = 0, FROZEN = 1, LUSH = 2, HEAT = 3;

interface GrowFront {
  x: number;
  z: number;
  radius: number;
  age: number;
}

export class GrassState {
  readonly data = new Uint8Array(STATE_SIZE * STATE_SIZE * 4);
  /** Set when the bytes changed; the renderer uploads the texture and clears it. */
  dirty = false;
  private fronts: GrowFront[] = [];
  private tick = 0;
  // Texel bounds that hold anything (decay only walks this box).
  private minX = STATE_SIZE;
  private minZ = STATE_SIZE;
  private maxX = -1;
  private maxZ = -1;

  constructor(private worldSize: number) {}

  private stamp(x: number, z: number, radius: number, fn: (i: number, k: number) => void) {
    const s = STATE_SIZE / this.worldSize;
    const cx = (x + this.worldSize / 2) * s, cz = (z + this.worldSize / 2) * s;
    const r = radius * s;
    const x0 = Math.max(0, Math.floor(cx - r - 1)), x1 = Math.min(STATE_SIZE - 1, Math.ceil(cx + r + 1));
    const z0 = Math.max(0, Math.floor(cz - r - 1)), z1 = Math.min(STATE_SIZE - 1, Math.ceil(cz + r + 1));
    if (x1 < x0 || z1 < z0) return;
    for (let tz = z0; tz <= z1; tz++) {
      for (let tx = x0; tx <= x1; tx++) {
        const d = Math.hypot(tx + 0.5 - cx, tz + 0.5 - cz) / Math.max(r, 0.5);
        // Ragged edge: a cheap hash moves the border in and out.
        const h = Math.sin(tx * 12.9898 + tz * 78.233) * 43758.5453;
        const edge = 0.82 + 0.3 * (h - Math.floor(h));
        if (d > edge) continue;
        const k = Math.min(1, (edge - d) / 0.3);
        fn((tz * STATE_SIZE + tx) * 4, k);
      }
    }
    this.minX = Math.min(this.minX, x0);
    this.maxX = Math.max(this.maxX, x1);
    this.minZ = Math.min(this.minZ, z0);
    this.maxZ = Math.max(this.maxZ, z1);
    this.dirty = true;
  }

  burn(x: number, z: number, radius: number, amount = 1) {
    const d = this.data;
    this.stamp(x, z, radius, (i, k) => {
      const v = Math.round(255 * k * amount);
      if (v > d[i + BURNT]) d[i + BURNT] = v;
      if (v > d[i + HEAT]) d[i + HEAT] = v;
      d[i + FROZEN] = Math.round(d[i + FROZEN] * (1 - k));
      d[i + LUSH] = Math.round(d[i + LUSH] * (1 - k));
    });
  }

  /** Strips the grass to bare earth: fully gone, but cold, so nothing catches fire. */
  scour(x: number, z: number, radius: number) {
    const d = this.data;
    this.stamp(x, z, radius, (i, k) => {
      const v = Math.round(255 * k);
      if (v > d[i + BURNT]) d[i + BURNT] = v;
      d[i + FROZEN] = Math.round(d[i + FROZEN] * (1 - k));
      d[i + LUSH] = Math.round(d[i + LUSH] * (1 - k));
    });
  }

  /** Regrows the grass in a circle; the green spreads outward from the centre over ~1.5 s. */
  grow(x: number, z: number, radius: number) {
    this.fronts.push({ x, z, radius, age: 0 });
  }

  private growStamp(f: GrowFront, r: number) {
    const d = this.data;
    this.stamp(f.x, f.z, r, (i, k) => {
      d[i + BURNT] = Math.round(d[i + BURNT] * (1 - k));
      d[i + FROZEN] = Math.round(d[i + FROZEN] * (1 - k));
      d[i + HEAT] = 0;
      const v = Math.round(255 * k);
      if (v > d[i + LUSH]) d[i + LUSH] = v;
    });
  }

  update(dt: number) {
    for (let i = this.fronts.length - 1; i >= 0; i--) {
      const f = this.fronts[i];
      f.age += dt;
      const t = Math.min(1, f.age / 1.5);
      this.growStamp(f, Math.max(0.8, f.radius * (1 - (1 - t) * (1 - t))));
      if (t >= 1) this.fronts.splice(i, 1);
    }
    // Slow changes, a few times a second: embers cool, ice thaws, lush green settles,
    // and burnt ground very slowly recovers by itself.
    this.tick += dt;
    if (this.tick < 0.25 || this.maxX < 0) return;
    const step = this.tick;
    this.tick = 0;
    const d = this.data;
    const heat = Math.max(1, Math.round((255 * step) / 7));
    const settle = Math.random() < (255 * step) / 70 ? 1 : 0;
    // Burnt ground grows back by itself in about a minute and a half.
    const regrow = Math.max(1, Math.round((255 * step) / 90));
    let any = false;
    for (let tz = this.minZ; tz <= this.maxZ; tz++) {
      for (let tx = this.minX; tx <= this.maxX; tx++) {
        const i = (tz * STATE_SIZE + tx) * 4;
        if (!(d[i] | d[i + 1] | d[i + 2] | d[i + 3])) continue;
        any = true;
        if (d[i + HEAT]) d[i + HEAT] = Math.max(0, d[i + HEAT] - heat);
        if (settle && d[i + LUSH]) d[i + LUSH]--;
        if (d[i + BURNT] && !d[i + HEAT]) d[i + BURNT] = Math.max(0, d[i + BURNT] - regrow);
      }
    }
    if (any) this.dirty = true;
    else {
      this.minX = this.minZ = STATE_SIZE;
      this.maxX = this.maxZ = -1;
    }
  }

  /** State at a world position, each 0..1. */
  at(x: number, z: number) {
    const s = STATE_SIZE / this.worldSize;
    const tx = Math.max(0, Math.min(STATE_SIZE - 1, Math.floor((x + this.worldSize / 2) * s)));
    const tz = Math.max(0, Math.min(STATE_SIZE - 1, Math.floor((z + this.worldSize / 2) * s)));
    const i = (tz * STATE_SIZE + tx) * 4;
    const d = this.data;
    return { burnt: d[i] / 255, frozen: d[i + 1] / 255, lush: d[i + 2] / 255, heat: d[i + 3] / 255 };
  }

  /** Square metres that are mostly burnt / frozen / lush (for the tests and the HUD). */
  areas() {
    let burnt = 0, frozen = 0, lush = 0;
    const d = this.data;
    if (this.maxX >= 0) {
      for (let tz = this.minZ; tz <= this.maxZ; tz++) {
        for (let tx = this.minX; tx <= this.maxX; tx++) {
          const i = (tz * STATE_SIZE + tx) * 4;
          if (d[i] > 128) burnt++;
          if (d[i + 1] > 128) frozen++;
          if (d[i + 2] > 128) lush++;
        }
      }
    }
    const a = (this.worldSize / STATE_SIZE) ** 2;
    return { burnt: Math.round(burnt * a), frozen: Math.round(frozen * a), lush: Math.round(lush * a) };
  }

  clear() {
    this.data.fill(0);
    this.fronts = [];
    this.minX = this.minZ = STATE_SIZE;
    this.maxX = this.maxZ = -1;
    this.dirty = true;
  }
}

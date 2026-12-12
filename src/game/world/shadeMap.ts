// Shade that stays where it is, baked into one small map over the whole world: the long
// sun shadow of every tree (so a wood 200 m away still stands on its shadow, on every
// quality tier), the dark the ground gathers under trees, bushes and boulders, and how much
// sun each slope catches (so the grass dims with the hillside it grows on). The ground and
// grass shaders sample it as a texture; this module owns the bytes. No rendering here.

export const SHADE_SIZE = 1024;
/** Channels, each stored as darkness (0 = none): tree shadow, contact shade, slope shade. */
const SHADOW = 0, CONTACT = 1, SLOPE = 2;

export interface ShadeCaster {
  x: number;
  z: number;
  /** Radius of the crown, or of the stone. */
  r: number;
  /** Height of the middle of the crown above its foot; 0 casts no sun shadow. */
  h: number;
  /** Half the crown's height (a pine is taller than it is wide); the radius when left out. */
  tall?: number;
  /** Radius of the dark patch at the foot; 0 for none. */
  foot: number;
  standing: boolean;
}

interface Baked extends ShadeCaster {
  /** Where the middle of the shadow lands. */
  cx: number;
  cz: number;
  /** Half the shadow's length along the sun's bearing. */
  a: number;
  seed: number;
  /** The world-space box this caster can darken: x0, z0, x1, z1. */
  box: [number, number, number, number];
}

export interface Ground {
  height(x: number, z: number): number;
  normal(x: number, z: number): [number, number, number];
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
const hash = (a: number, b: number) => {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
};

export class ShadeMap {
  readonly data = new Uint8Array(SHADE_SIZE * SHADE_SIZE * 4);
  /** Set when the bytes changed; the renderer uploads the texture and clears it. */
  dirty = false;
  private casters: Baked[] = [];
  /** Sun bearing on the ground (unit, pointing away from the sun) and its height. */
  private ax: number;
  private az: number;
  /** Metres of shadow per metre of height. */
  private stretch: number;
  // World-space box waiting to be drawn again (a felled or restored tree); empty while x0 > x1.
  private px0 = Infinity;
  private pz0 = Infinity;
  private px1 = -Infinity;
  private pz1 = -Infinity;
  private wait = 0;

  /** `sun` is the unit vector toward the sun. `band` turns the cosine to the sun into light (the toon steps). */
  constructor(private worldSize: number, private sun: { x: number; y: number; z: number }, private ground: Ground, band: (cos: number) => number = (c) => Math.max(0, c)) {
    const l = Math.hypot(sun.x, sun.z) || 1;
    this.ax = -sun.x / l;
    this.az = -sun.z / l;
    this.stretch = l / Math.max(0.2, sun.y);
    // How much sun each slope catches, next to flat ground (which stays at full light).
    const flat = band(sun.y) || 1;
    const d = this.data;
    for (let tz = 0; tz < SHADE_SIZE; tz++) {
      for (let tx = 0; tx < SHADE_SIZE; tx++) {
        const [x, z] = this.world(tx, tz);
        const n = ground.normal(x, z);
        d[(tz * SHADE_SIZE + tx) * 4 + SLOPE] = Math.round(255 * Math.max(0, Math.min(1, 1 - band(n[0] * sun.x + n[1] * sun.y + n[2] * sun.z) / flat)));
      }
    }
    this.dirty = true;
  }

  private world(tx: number, tz: number): [number, number] {
    const s = this.worldSize / SHADE_SIZE;
    return [(tx + 0.5) * s - this.worldSize / 2, (tz + 0.5) * s - this.worldSize / 2];
  }

  /** Follows the sun ray down from a crown to where it meets the ground (hills bend shadows). */
  private landing(x: number, z: number, top: number): [number, number] {
    const g = this.ground;
    const step = 0.75;
    const dx = -this.sun.x * step, dz = -this.sun.z * step, dy = this.sun.y * step;
    let px = x, pz = z, y = g.height(x, z) + top;
    for (let i = 0; i < 160; i++) {
      const nx = px + dx, nz = pz + dz, ny = y - dy;
      const over = ny - g.height(nx, nz);
      if (over <= 0) {
        const before = y - g.height(px, pz);
        const t = before / Math.max(1e-6, before - over);
        return [px + dx * t, pz + dz * t];
      }
      px = nx;
      pz = nz;
      y = ny;
    }
    return [px, pz];
  }

  /** Sets every caster and draws the whole map. The index of a caster is its place in this list. */
  setCasters(list: ShadeCaster[]) {
    this.casters = list.map((c, i) => {
      const [cx, cz] = c.h > 0 ? this.landing(c.x, c.z, c.h) : [c.x, c.z];
      // A crown r wide and 2 * tall high throws an ellipse this long.
      const a = Math.hypot(c.r, (c.tall ?? c.r) * this.stretch);
      const pad = Math.max(a, c.r, c.foot) + 1.5;
      const box: [number, number, number, number] = [Math.min(c.x, cx) - pad, Math.min(c.z, cz) - pad, Math.max(c.x, cx) + pad, Math.max(c.z, cz) + pad];
      return { ...c, cx, cz, a, seed: hash(c.x, c.z) * 97 + i * 0.37, box };
    });
    this.redraw(-Infinity, -Infinity, Infinity, Infinity);
  }

  /** A tree fell, or stands again: its shadow goes or comes back at the next `update`. */
  setStanding(i: number, standing: boolean) {
    const c = this.casters[i];
    if (!c || c.standing === standing) return;
    c.standing = standing;
    const b = c.box;
    this.px0 = Math.min(this.px0, b[0]);
    this.pz0 = Math.min(this.pz0, b[1]);
    this.px1 = Math.max(this.px1, b[2]);
    this.pz1 = Math.max(this.pz1, b[3]);
  }

  /** Draws pending changes, a few times a second at most (a blast fells many trees at once). */
  update(dt: number) {
    this.wait -= dt;
    if (this.px0 > this.px1 || this.wait > 0) return;
    this.redraw(this.px0, this.pz0, this.px1, this.pz1);
    this.px0 = this.pz0 = Infinity;
    this.px1 = this.pz1 = -Infinity;
    this.wait = 0.35;
  }

  private redraw(x0: number, z0: number, x1: number, z1: number) {
    const s = SHADE_SIZE / this.worldSize, half = this.worldSize / 2;
    const tx0 = Math.max(0, Math.floor((x0 + half) * s)), tx1 = Math.min(SHADE_SIZE - 1, Math.ceil((x1 + half) * s));
    const tz0 = Math.max(0, Math.floor((z0 + half) * s)), tz1 = Math.min(SHADE_SIZE - 1, Math.ceil((z1 + half) * s));
    if (tx1 < tx0 || tz1 < tz0) return;
    const d = this.data;
    for (let tz = tz0; tz <= tz1; tz++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const i = (tz * SHADE_SIZE + tx) * 4;
        d[i + SHADOW] = 0;
        d[i + CONTACT] = 0;
      }
    }
    for (const c of this.casters) {
      if (!c.standing) continue;
      const r = c.box;
      if (r[2] < x0 || r[0] > x1 || r[3] < z0 || r[1] > z1) continue;
      this.stamp(c, tx0, tz0, tx1, tz1);
    }
    this.dirty = true;
  }

  private stamp(c: Baked, cx0: number, cz0: number, cx1: number, cz1: number) {
    const s = SHADE_SIZE / this.worldSize, half = this.worldSize / 2;
    const box = c.box;
    const tx0 = Math.max(cx0, Math.floor((box[0] + half) * s)), tx1 = Math.min(cx1, Math.ceil((box[2] + half) * s));
    const tz0 = Math.max(cz0, Math.floor((box[1] + half) * s)), tz1 = Math.min(cz1, Math.ceil((box[3] + half) * s));
    const d = this.data;
    const { ax, az } = this;
    // The trunk's shadow: a thin line from the foot to the crown's shadow.
    const tl = Math.hypot(c.cx - c.x, c.cz - c.z);
    const ux = tl > 1e-3 ? (c.cx - c.x) / tl : ax, uz = tl > 1e-3 ? (c.cz - c.z) / tl : az;
    const texel = 1 / s;
    for (let tz = tz0; tz <= tz1; tz++) {
      const z = (tz + 0.5) * texel - half;
      for (let tx = tx0; tx <= tx1; tx++) {
        const x = (tx + 0.5) * texel - half;
        const i = (tz * SHADE_SIZE + tx) * 4;
        // A soft, slightly ragged edge: a cheap hash moves the border in and out.
        const rag = (hash(tx + c.seed, tz) - 0.5) * 0.14;
        if (c.h > 0) {
          const px = x - c.cx, pz = z - c.cz;
          const along = px * ax + pz * az, across = px * -az + pz * ax;
          // The crown is lumps, not a ball: the outline swells and dips round its edge.
          const lobe = 1 + 0.14 * Math.sin(Math.atan2(across, along) * 3 + c.seed) + 0.07 * Math.sin(Math.atan2(across, along) * 5 + c.seed * 1.7);
          const e = Math.hypot(along / c.a, across / c.r) / lobe + rag;
          let v = 1 - smooth(0.62, 1.05, e);
          if (tl > 0.5) {
            const t = Math.max(0, Math.min(1, ((x - c.x) * ux + (z - c.z) * uz) / tl));
            const off = Math.hypot(x - (c.x + ux * tl * t), z - (c.z + uz * tl * t));
            v = Math.max(v, (1 - smooth(0.25, 0.85, off)) * 0.75);
          }
          const b = Math.round(255 * v);
          if (b > d[i + SHADOW]) d[i + SHADOW] = b;
        }
        if (c.foot > 0) {
          const e = Math.hypot(x - c.x, z - c.z) / c.foot + rag;
          const b = Math.round(255 * (1 - smooth(0.15, 1, e)));
          if (b > d[i + CONTACT]) d[i + CONTACT] = b;
        }
      }
    }
  }

  /** Shade at a world position, each 0 (none) to 1. */
  at(x: number, z: number) {
    const s = SHADE_SIZE / this.worldSize;
    const tx = Math.max(0, Math.min(SHADE_SIZE - 1, Math.floor((x + this.worldSize / 2) * s)));
    const tz = Math.max(0, Math.min(SHADE_SIZE - 1, Math.floor((z + this.worldSize / 2) * s)));
    const i = (tz * SHADE_SIZE + tx) * 4;
    const d = this.data;
    return { shadow: d[i + SHADOW] / 255, contact: d[i + CONTACT] / 255, slope: d[i + SLOPE] / 255 };
  }
}

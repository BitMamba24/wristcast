// Flames on burning grass. This remembers where burns were lit and stands licking flames
// and thin smoke there for a while, wherever the grass state map still says "burnt and not
// frozen". It only reads that map and never writes to it, so regrowing, freezing or
// resetting the grass puts the flames out by itself.

import * as THREE from 'three';
import type { VolumeFx } from './volume';

interface Spot {
  x: number;
  z: number;
  r: number;
  age: number;
  cold: number;
  /** Seconds this spot burns. */
  life: number;
}

const MAX_SPOTS = 28;

export interface FireDeps {
  /** How burnt (0..1) and how frozen the grass is at a point. */
  stateAt(x: number, z: number): { burnt: number; frozen: number };
  groundHeight(x: number, z: number): number;
  vol: VolumeFx;
  light(pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, distance: number): void;
}

export class GrassFires {
  private spots: Spot[] = [];
  private tmp = new THREE.Vector3();
  private carry = 0;

  get count() {
    return this.spots.length;
  }

  /** A burn was lit here. Nearby burns merge into one spot. */
  note(x: number, z: number, r: number) {
    for (const s of this.spots) {
      if (Math.hypot(s.x - x, s.z - z) < Math.max(s.r, r) * 0.6) {
        if (r > s.r) {
          s.x = x;
          s.z = z;
          s.r = r;
        }
        s.age = Math.min(s.age, 1);
        s.life = Math.max(s.life, 5 + Math.min(r, 14) * 0.45);
        s.cold = 0;
        return;
      }
    }
    if (this.spots.length >= MAX_SPOTS) this.spots.shift();
    this.spots.push({ x, z, r, age: 0, cold: 0, life: 5 + Math.min(r, 14) * 0.45 });
  }

  update(dt: number, d: FireDeps, eye: THREE.Vector3) {
    if (!this.spots.length) return;
    // A fixed number of flames per second over all spots, shared by area: a wide burn does
    // not cost more than a small one.
    let area = 0;
    for (const s of this.spots) area += s.r * s.r;
    this.carry += dt * Math.min(70, 8 + area * 0.6);
    let n = Math.floor(this.carry);
    this.carry -= n;
    const tmp = this.tmp;
    for (let i = this.spots.length - 1; i >= 0; i--) {
      const s = this.spots[i];
      s.age += dt;
      const st = d.stateAt(s.x, s.z);
      const lit = st.burnt > 0.4 && st.frozen < 0.3;
      // Out once the ground has stopped being burnt for a moment (regrown, frozen or reset).
      s.cold = lit || s.age < 0.5 ? 0 : s.cold + dt;
      if (s.cold > 0.6 || s.age > s.life) {
        this.spots.splice(i, 1);
        continue;
      }
      const k = strength(s);
      if (lit && s.r > 2) {
        tmp.set(s.x, d.groundHeight(s.x, s.z) + 1.6, s.z);
        d.light(tmp, '#ff8a3a', k * Math.min(26, 5 + s.r * 2.2), 10 + s.r * 2.2);
      }
    }
    for (; n > 0 && this.spots.length; n--) {
      // Pick a spot by area, then a point in it; a flame stands only where the ground is hot.
      let pick = Math.random() * area;
      let s = this.spots[0];
      for (const c of this.spots) {
        pick -= c.r * c.r;
        if (pick <= 0) {
          s = c;
          break;
        }
      }
      const a = Math.random() * Math.PI * 2, rr = Math.sqrt(Math.random()) * s.r * 0.95;
      const x = s.x + Math.cos(a) * rr, z = s.z + Math.sin(a) * rr;
      const st = d.stateAt(x, z);
      if (st.burnt < 0.4 || st.frozen > 0.3) continue;
      // Dies down toward the end, and the rim burns lower than the middle.
      const heat = strength(s) * (1 - 0.45 * (rr / Math.max(s.r, 0.1)));
      if (Math.random() > 0.25 + heat) continue;
      if (Math.hypot(x - eye.x, z - eye.z) > 150) continue;
      const big = Math.min(1, s.r / 9);
      tmp.set(x, d.groundHeight(x, z) + 0.15, z);
      d.vol.emit({ pos: tmp, size: (0.55 + Math.random() * 0.6 + big * 0.9) * (0.45 + heat * 0.75), life: 0.8, heat: 0.74 + heat * 0.3, cool: 0.6, flame: 1, grow: 0.25, vel: new THREE.Vector3(0, 0.9 + big, 0), drag: 0.6, fadeAt: 0.45, color: '#2a2320' });
      if (Math.random() < 0.16) {
        tmp.y += 1.2;
        d.vol.emit({ pos: tmp, size: 0.5 + big * 0.7, life: 3.6, heat: 0, grow: 1.6, vel: new THREE.Vector3(0.5, 1.8 + big * 1.4, 0.2), drag: 0.25, buoyancy: 0.5, fadeAt: 0.35, color: '#5e5650' });
      }
    }
  }

  clear() {
    this.spots.length = 0;
    this.carry = 0;
  }
}

/** How hard a spot burns now: full for the first half of its life, then dying down. */
function strength(s: Spot) {
  return Math.min(1, Math.max(0, (1 - s.age / s.life) * 2));
}

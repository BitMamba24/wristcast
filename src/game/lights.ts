// Fire that lights the ground. A fixed pool of point lights made once at start-up: three.js
// recompiles every lit material when the number of lights changes, so lights are never
// added, removed or hidden while playing. Spells ask for light each frame; the strongest
// requests (as seen from the camera) get the pool, and brightness eases so nothing pops.

import * as THREE from 'three';

interface Request {
  pos: THREE.Vector3;
  color: THREE.Color;
  intensity: number;
  distance: number;
  score: number;
}

export const FIRE_LIGHTS = 1;

export class FireLights {
  readonly lights: THREE.PointLight[] = [];
  private requests: Request[] = [];
  private pool: Request[] = [];
  private used = 0;

  constructor(count = FIRE_LIGHTS) {
    for (let i = 0; i < count; i++) {
      const l = new THREE.PointLight('#ff9a4a', 0, 40, 1.4);
      l.position.set(0, -500, 0);
      this.lights.push(l);
    }
  }

  /** Ask for a light this frame. */
  request(pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, distance: number) {
    if (intensity <= 0.01) return;
    let r = this.pool[this.used];
    if (!r) this.pool.push((r = { pos: new THREE.Vector3(), color: new THREE.Color(), intensity: 0, distance: 0, score: 0 }));
    this.used++;
    r.pos.copy(pos);
    r.color.set(color);
    r.intensity = intensity;
    r.distance = distance;
    this.requests.push(r);
  }

  update(dt: number, eye: THREE.Vector3) {
    for (const r of this.requests) r.score = (r.intensity * r.distance) / (30 + r.pos.distanceTo(eye));
    this.requests.sort((a, b) => b.score - a.score);
    const want = this.requests.slice(0, this.lights.length);
    const free = new Set(this.lights);
    const k = 1 - Math.exp(-dt * 9);
    // Each request keeps the light that is already nearest to it, so lights do not swap places.
    for (const r of want) {
      let best: THREE.PointLight | null = null;
      let bd = Infinity;
      for (const l of free) {
        const d = l.intensity > 0.05 ? l.position.distanceToSquared(r.pos) : 1e9;
        if (d < bd) {
          bd = d;
          best = l;
        }
      }
      if (!best) break;
      free.delete(best);
      if (best.intensity <= 0.05) best.position.copy(r.pos);
      else best.position.lerp(r.pos, Math.min(1, dt * 12));
      best.color.lerp(r.color, k);
      best.intensity += (r.intensity - best.intensity) * k;
      best.distance = r.distance;
    }
    for (const l of free) l.intensity = l.intensity < 0.02 ? 0 : l.intensity * (1 - k);
    this.requests.length = 0;
    this.used = 0;
  }

  off() {
    for (const l of this.lights) l.intensity = 0;
    this.requests.length = 0;
    this.used = 0;
  }
}

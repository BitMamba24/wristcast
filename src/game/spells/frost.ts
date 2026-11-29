// Frost: charge, then release a widening cone of cold. Building pieces freeze in place and
// shatter on the next hit; monsters freeze solid for a few seconds; grass turns white.

import * as THREE from 'three';
import { FrostWave } from '../effects';
import { PALETTE } from '../volume';
import type { Aim, Spell, SpellContext } from './types';

interface Wave {
  wave: FrostWave;
  done: Set<object>;
  last: number;
  power: number;
  /** Distance at which the next row of ground crystals goes down. */
  next: number;
}

export class Frost implements Spell {
  readonly id = 'freeze';
  readonly name = 'Frost';
  readonly color = '#8fdcff';
  readonly color2 = '#ffffff';
  readonly gesture = 'three';
  readonly style = 'charge';
  readonly chargeTime = 1.1;
  readonly hint = { hand: 'Make a fist to charge, open to release', mouse: 'Hold the mouse to charge, let go to release', ready: 'Make a fist to charge frost' };
  private waves: Wave[] = [];
  /** Seconds the cold keeps hold of the picture after the last wave. */
  private chill = 0;
  private chillAt = new THREE.Vector3();

  warmUp() {
    return [new FrostWave(new THREE.Vector3(0, 2, 10), new THREE.Vector3(0, 0, -1), 10, 0.3).mesh];
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    const angle = 0.16 + 0.2 * power;
    const range = 30 + 50 * power;
    const dir = aim.point.clone().sub(aim.origin);
    if (dir.lengthSq() < 9) dir.copy(aim.dir);
    const wave = new FrostWave(aim.origin.clone(), dir.normalize(), range, angle);
    ctx.scene.add(wave.mesh);
    this.waves.push({ wave, done: new Set(), last: 0, power, next: 5 });
    ctx.sfx.frost(aim.origin);
    ctx.stats.freezes++;
  }

  update(ctx: SpellContext, dt: number) {
    const { ice } = ctx.fx;
    const d0 = ctx.destructibles;
    const tmp = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    if (this.waves.length) this.chill = 1.6;
    if (this.chill > 0) {
      this.chill -= dt;
      ctx.mood('frost', Math.min(1, this.chill / 0.8), this.chillAt);
    }
    for (let i = this.waves.length - 1; i >= 0; i--) {
      const w = this.waves[i];
      const d = w.wave.update(dt);
      const { origin, dir, angle, range } = w.wave;
      const front = w.wave.mesh.position;
      const tan = Math.tan(angle);
      const r = tan * d;
      // Nothing right in front of the eye: puffs there would fill the screen.
      for (let k = 0; k < (d > 4 ? 4 : 0); k++) {
        const off = new THREE.Vector3((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2).multiplyScalar(r * 0.7);
        ice.emit({ count: 1, pos: front.clone().add(off), spread: 0.2, color: '#dff6ff', color2: '#7fd0ff', intensity: 1.6, size: 0.26 + d * 0.01, life: 0.8, speed: 0.4, gravity: 0.5 });
      }
      this.chillAt.copy(front);
      const gy = ctx.groundHeight(front.x, front.z);
      const low = front.y - gy < r + 1.5;
      // Crystals punch out of the ground in rows as the cone sweeps over it, and a bank of
      // freezing mist rolls along behind the front.
      while (d >= w.next && d > 4) {
        if (low) {
          const side = tmp.crossVectors(dir, up).normalize().clone();
          const rows = 2 + Math.round(r / 2.2);
          for (let k = 0; k < rows; k++) {
            const off = (Math.random() * 2 - 1) * r * 0.95;
            const x = origin.x + dir.x * w.next + side.x * off, z = origin.z + dir.z * w.next + side.z * off;
            const edge = 1 - Math.abs(off) / Math.max(r, 0.5);
            tmp.set(x, ctx.groundHeight(x, z), z);
            ctx.shards.cluster(tmp, 3, 0.9, (1.9 + w.next * 0.05) * (0.5 + 0.8 * edge), 6 + Math.random() * 2);
          }
          tmp.set(origin.x + dir.x * w.next, gy + 0.5, origin.z + dir.z * w.next);
          ctx.vol.emit({ count: 1 + r * 0.25, pos: tmp, spread: r * 1.8, spreadY: 0.4, vel: dir.clone().multiplyScalar(6), speed: 1.2, size: 0.55 + r * 0.1, grow: 1.0, life: 1.7, heat: 0.5, cool: 0.5, drag: 1.6, buoyancy: 0.25, fadeAt: 0.3, color: '#c4dcec', palette: PALETTE.frost });
        }
        w.next += 2.2;
      }
      tmp.copy(front).y = Math.max(front.y, gy + 1);
      ctx.light(tmp, '#8fd8ff', 16 * Math.max(0, 1 - d / range), 26);
      const inCone = (pos: THREE.Vector3, radius: number) => {
        const rel = pos.clone().sub(origin);
        const along = rel.dot(dir);
        if (along < w.last - radius || along > d + radius) return false;
        return rel.addScaledVector(dir, -along).length() <= tan * Math.max(along, 1) + radius;
      };
      for (const p of d0.pieces.values()) {
        if (p.frozen || w.done.has(p) || p.dieAt < Infinity || !inCone(p.mesh.position, p.radius)) continue;
        w.done.add(p);
        d0.freeze(p);
        ctx.sfx.freezeHit(p.mesh.position);
        ice.emit({ count: 5, pos: p.mesh.position, spread: p.radius, color: '#ffffff', color2: '#9fe0ff', intensity: 3, size: 0.22, life: 1.0, speed: 0.6 });
        if (Math.random() < 0.3) ctx.vol.emit({ pos: p.mesh.position, spread: p.radius, size: p.radius * 1.2, grow: 0.9, life: 2.4, heat: 0.4, cool: 0.4, buoyancy: 0.3, fadeAt: 0.3, color: '#c4dcec', palette: PALETTE.frost });
        if (Math.random() < 0.35) ctx.shards.spawn(p.mesh.position, tmp.set(Math.random() - 0.5, 0.6 + Math.random(), Math.random() - 0.5), p.radius * (0.9 + Math.random() * 0.8), 6);
      }
      for (const m of ctx.monsters) {
        if (!m.alive || w.done.has(m) || !inCone(m.pos, m.radius)) continue;
        w.done.add(m);
        m.damage(10 + 14 * w.power, 'frost', origin, 1);
        m.freeze(3 + 3.5 * w.power);
        // The monster is locked in a ring of crystals for as long as it stays frozen.
        tmp.set(m.pos.x, ctx.groundHeight(m.pos.x, m.pos.z), m.pos.z);
        ctx.shards.cluster(tmp, 9, m.radius * 1.5 + 0.4, m.radius * 1.9 + 0.8, 3 + 3.5 * w.power);
        ctx.vol.emit({ count: 3, pos: m.pos, spread: m.radius * 2, size: m.radius * 0.7 + 0.4, grow: 1, life: 1.6, heat: 0.7, cool: 0.6, speed: 2, drag: 2, buoyancy: 0.4, fadeAt: 0.3, color: '#c4dcec', palette: PALETTE.frost });
        ice.emit({ count: 14, pos: m.pos, spread: m.radius * 1.5, color: '#ffffff', color2: '#9fe0ff', intensity: 3, size: 0.25, life: 1.0, speed: 1.2 });
      }
      // Frost the grass where the cone sweeps over the ground.
      if (low && d > 3) ctx.grass.freeze(front.x, front.z, Math.sqrt(Math.max(1, (r + 1.5) ** 2 - (front.y - gy) ** 2)) + 0.5);
      w.last = d;
      if (d > range) {
        ctx.scene.remove(w.wave.mesh);
        w.wave.dispose();
        this.waves.splice(i, 1);
      }
    }
  }

  reset(ctx: SpellContext) {
    for (const w of this.waves) {
      ctx.scene.remove(w.wave.mesh);
      w.wave.dispose();
    }
    this.waves = [];
    this.chill = 0;
  }
}

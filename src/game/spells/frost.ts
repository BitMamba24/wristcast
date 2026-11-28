// Frost: charge, then release a widening cone of cold. Building pieces freeze in place and
// shatter on the next hit; monsters freeze solid for a few seconds; grass turns white.

import * as THREE from 'three';
import { FrostWave } from '../effects';
import type { Aim, Spell, SpellContext } from './types';

interface Wave {
  wave: FrostWave;
  done: Set<object>;
  last: number;
  power: number;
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
    this.waves.push({ wave, done: new Set(), last: 0, power });
    ctx.sfx.frost(aim.origin);
    ctx.stats.freezes++;
  }

  update(ctx: SpellContext, dt: number) {
    const { ice, mist } = ctx.fx;
    const d0 = ctx.destructibles;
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
      if (d > 12 && Math.random() < 0.6) mist.emit({ count: 2, pos: front, spread: r, color: '#d8f0ff', color2: '#a9d8f5', size: 1.0 + d * 0.03, life: 1.6, speed: 0.5, grow: 1.6, drag: 2 });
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
        if (Math.random() < 0.3) mist.emit({ count: 1, pos: p.mesh.position, spread: p.radius, color: '#e6f6ff', size: p.radius * 2, life: 2.2, speed: 0.2, grow: 1.2 });
      }
      for (const m of ctx.monsters) {
        if (!m.alive || w.done.has(m) || !inCone(m.pos, m.radius)) continue;
        w.done.add(m);
        m.damage(10 + 14 * w.power, 'frost', origin, 1);
        m.freeze(3 + 3.5 * w.power);
        ice.emit({ count: 14, pos: m.pos, spread: m.radius * 1.5, color: '#ffffff', color2: '#9fe0ff', intensity: 3, size: 0.25, life: 1.0, speed: 1.2 });
      }
      // Frost the grass where the cone sweeps over the ground.
      const gy = ctx.groundHeight(front.x, front.z);
      if (front.y - gy < r + 1.5 && d > 3) ctx.grass.freeze(front.x, front.z, Math.sqrt(Math.max(1, (r + 1.5) ** 2 - (front.y - gy) ** 2)) + 0.5);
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
  }
}

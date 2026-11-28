// Fireball: a fast ball of fire that flies where the player aims and explodes on the first
// thing it touches. Burns grass, breaks buildings, throws monsters.

import * as THREE from 'three';
import { makeFireballMesh } from '../effects';
import { blast, warmBlast } from './explosion';
import type { Aim, Spell, SpellContext } from './types';
import type { LoopHandle } from '../audio';

interface Ball {
  sound: LoopHandle | null;
  mesh: THREE.Group;
  vel: THREE.Vector3;
  age: number;
  traveled: number;
}

const SPEED = 42;
const POOL = 6;

export class Fireball implements Spell {
  readonly id = 'fireball';
  readonly name = 'Fireball';
  readonly color = '#ff9a4a';
  readonly color2 = '#ffe08a';
  readonly gesture = 'two';
  readonly style = 'instant';
  readonly hint = { hand: 'Push your palm toward the screen', mouse: 'Click to throw a fireball', ready: 'Open your hand' };
  private balls: Ball[] = [];
  private pool: THREE.Group[] = [];
  private raycaster = new THREE.Raycaster();

  warmUp() {
    while (this.pool.length < POOL) this.pool.push(makeFireballMesh());
    return [this.pool[0], ...warmBlast()];
  }

  cast(ctx: SpellContext, aim: Aim) {
    const mesh = this.pool.pop() ?? makeFireballMesh();
    mesh.position.copy(aim.origin);
    ctx.scene.add(mesh);
    // Fly from the staff toward the aimed point, not parallel to the eye ray.
    const dir = aim.point.clone().sub(aim.origin);
    if (dir.lengthSq() < 4) dir.copy(aim.dir);
    // Only the newest two roar: more overlapping loops is just noise.
    const sound = this.balls.filter((b) => b.sound).length < 2 ? ctx.sfx.fireLoop(aim.origin, 0.7) : null;
    this.balls.push({ sound, mesh, vel: dir.normalize().multiplyScalar(SPEED), age: 0, traveled: 0 });
    ctx.sfx.fireLaunch(aim.origin);
    ctx.stats.fireballs++;
  }

  update(ctx: SpellContext, dt: number) {
    const { flames, sparks, smoke } = ctx.fx;
    // One light for all fire. It rides the newest fireball, then flares at the explosion.
    const f0 = this.balls[this.balls.length - 1];
    if (f0 && ctx.flash.intensity < 8) {
      ctx.flash.color.set('#ffaa55');
      ctx.flash.position.copy(f0.mesh.position);
      ctx.flash.intensity = 8;
    }
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const f = this.balls[i];
      f.age += dt;
      const step = f.vel.clone().multiplyScalar(dt);
      const len = step.length();
      const dir = step.clone().normalize();
      this.raycaster.set(f.mesh.position, dir);
      this.raycaster.far = len + 0.3;
      const hits = this.raycaster.intersectObjects(ctx.destructibles.meshes(), false);
      let at: THREE.Vector3 | null = hits.length ? hits[0].point.clone() : null;
      if (!at) {
        for (const m of ctx.monsters) {
          if (!m.alive) continue;
          const rel = m.pos.clone().sub(f.mesh.position);
          const along = THREE.MathUtils.clamp(rel.dot(dir), 0, len);
          if (rel.addScaledVector(dir, -along).length() < m.radius + 0.3) {
            at = f.mesh.position.clone().addScaledVector(dir, along);
            break;
          }
        }
      }
      f.mesh.position.add(step);
      f.sound?.setPos(f.mesh.position);
      f.traveled += len;
      const gp = f.mesh.position;
      if (!at && gp.y < ctx.groundHeight(gp.x, gp.z) + 0.2) at = gp.clone();
      const back = f.vel.clone().multiplyScalar(-0.05);
      flames.emit({ count: 3, pos: gp, spread: 0.3, color: '#fff0b0', color2: '#ffb347', endColor: '#c2300a', intensity: 2, size: 0.7, life: 0.32, speed: 0.6, vel: back, grow: 0.8 });
      sparks.emit({ count: 2, pos: gp, spread: 0.3, color: '#ffcf6b', color2: '#ff6a1a', intensity: 3.5, size: 0.08, life: 0.7, speed: 1.2, gravity: 2, vel: back });
      if (Math.random() < 0.5) smoke.emit({ count: 1, pos: gp, spread: 0.2, color: '#5a5048', color2: '#7a7066', size: 0.6, life: 1.2, speed: 0.3, grow: 2.5, gravity: -0.5 });
      if (at || f.traveled > 220 || f.age > 7) {
        ctx.scene.remove(f.mesh);
        f.sound?.stop(0.15);
        this.pool.push(f.mesh);
        this.balls.splice(i, 1);
        if (at) blast(ctx, at, { radius: 6.5, damage: 48, burn: 5, ejecta: 3 });
      }
    }
  }

  reset(ctx: SpellContext) {
    for (const f of this.balls) {
      ctx.scene.remove(f.mesh);
      f.sound?.stop(0.1);
      this.pool.push(f.mesh);
    }
    this.balls = [];
  }
}

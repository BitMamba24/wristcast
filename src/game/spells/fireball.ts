// Fireball: a fast ball of fire that flies where the player aims and explodes on the first
// thing it touches. Burns grass, breaks buildings, throws monsters.

import * as THREE from 'three';
import { makeFireballMesh } from '../effects';
import { spellRibbons } from './ribbons';
import { blast, clearBlasts, warmBlast } from './explosion';
import { aftermath, FIRE } from './aftermath';
import type { Aim, Spell, SpellContext } from './types';
import type { LoopHandle } from '../audio';

interface Ball {
  sound: LoopHandle | null;
  body: ReturnType<typeof makeComet>;
  vel: THREE.Vector3;
  age: number;
  traveled: number;
  trail: number;
}

const SPEED = 42;
const POOL = 6;

const FORWARD = new THREE.Vector3(0, 0, 1);
const side = new THREE.Vector3();
const up = new THREE.Vector3();
const puff = new THREE.Vector3();
const streak = new THREE.Vector3();

function makeComet() {
  const mesh = makeFireballMesh();
  // Three flame tongues peel away from the core. Their unequal lengths keep the silhouette asymmetric.
  const wake = spellRibbons(3, 32, '#ff7828', (strand, t) => {
    const angle = strand * Math.PI * 2 / 3 + t * (4.1 + strand * 0.55);
    const radius = 0.32 + Math.sin(t * Math.PI) * 0.64 + t * 0.32;
    const spread = 0.48 * Math.pow(Math.sin(Math.PI * t), 0.65);
    const z = 0.24 - (4.1 + strand * 1.25) * t;
    return [
      [Math.cos(angle - spread) * radius, Math.sin(angle - spread) * radius, z],
      [Math.cos(angle + spread) * radius, Math.sin(angle + spread) * radius, z],
    ];
  });
  mesh.add(wake);
  return { mesh, wake };
}

export class Fireball implements Spell {
  readonly id = 'fireball';
  readonly name = 'Fireball';
  readonly color = '#ff9a4a';
  readonly color2 = '#ffe08a';
  readonly gesture = 'two';
  readonly style = 'instant';
  readonly hint = { hand: 'Push your palm toward the screen', mouse: 'Click to throw a fireball', ready: 'Open your hand' };
  private balls: Ball[] = [];
  private pool: ReturnType<typeof makeComet>[] = [];
  private raycaster = new THREE.Raycaster();

  warmUp(ctx: SpellContext) {
    while (this.pool.length < POOL) this.pool.push(makeComet());
    return [this.pool[0].mesh, ...warmBlast(ctx)];
  }

  cast(ctx: SpellContext, aim: Aim) {
    const body = this.pool.pop() ?? makeComet();
    const { mesh, wake } = body;
    mesh.position.copy(aim.origin);
    ctx.scene.add(mesh);
    // Fly from the staff toward the aimed point, not parallel to the eye ray.
    const dir = aim.point.clone().sub(aim.origin);
    if (dir.lengthSq() < 4) dir.copy(aim.dir);
    dir.normalize();
    mesh.quaternion.setFromUnitVectors(FORWARD, dir);
    wake.scale.z = 0;
    wake.rotation.z = 0;
    // Only the newest two roar: more overlapping loops is just noise.
    const sound = this.balls.filter((b) => b.sound).length < 2 ? ctx.sfx.fireLoop(aim.origin, 0.7) : null;
    this.balls.push({ sound, body, vel: dir.multiplyScalar(SPEED), age: 0, traveled: 0, trail: 0 });
    ctx.sfx.fireLaunch(aim.origin);
    ctx.stats.fireballs++;
  }

  update(ctx: SpellContext, dt: number) {
    const { sparks } = ctx.fx;
    // One light for all fire. It rides the newest fireball, then flares at the explosion.
    const f0 = this.balls[this.balls.length - 1];
    if (f0 && ctx.flash.intensity < 8) {
      ctx.flash.color.set('#ffaa55');
      ctx.flash.position.copy(f0.body.mesh.position);
      ctx.flash.intensity = 8;
    }
    for (let i = this.balls.length - 1; i >= 0; i--) {
      const f = this.balls[i];
      f.age += dt;
      const step = f.vel.clone().multiplyScalar(dt);
      const len = step.length();
      const dir = step.clone().normalize();
      this.raycaster.set(f.body.mesh.position, dir);
      this.raycaster.far = len + 0.3;
      const hits = this.raycaster.intersectObjects(ctx.destructibles.meshes(), false);
      let at: THREE.Vector3 | null = hits.length ? hits[0].point.clone() : null;
      if (!at) {
        for (const m of ctx.monsters) {
          if (!m.alive) continue;
          const rel = m.pos.clone().sub(f.body.mesh.position);
          const along = THREE.MathUtils.clamp(rel.dot(dir), 0, len);
          if (rel.addScaledVector(dir, -along).length() < m.radius + 0.3) {
            at = f.body.mesh.position.clone().addScaledVector(dir, along);
            break;
          }
        }
      }
      f.body.mesh.position.add(step);
      f.sound?.setPos(f.body.mesh.position);
      f.traveled += len;
      // Grow from the launch point so the wake never starts behind the staff.
      f.body.wake.scale.z = Math.min(1, f.traveled / 6.6);
      f.body.wake.rotation.z = f.age * 8;
      f.body.wake.material.uniforms.uTime.value = f.age;
      const gp = f.body.mesh.position;
      if (!at && gp.y < ctx.groundHeight(gp.x, gp.z) + 0.2) at = gp.clone();
      const back = f.vel.clone().multiplyScalar(-0.05);
      // A solid tail, one puff of fire per metre flown, cooling to a line of smoke. The puffs
      // wind round the line of flight instead of sitting on it: the caster looks straight up
      // the tail, and a tail on the line hides the white-hot core behind a blob of orange.
      f.trail += len;
      while (f.trail >= 1) {
        f.trail -= 1;
        const flown = f.traveled - f.trail;
        // Not in the caster's face: the first metres of flight leave streaks only. After
        // that the puffs are small and stay fire for most of their short life, so the tail
        // reads as flame and not as a row of smoke balls.
        if (flown < 4) continue;
        const turn = flown * 1.7;
        side.set(-dir.z, 0, dir.x).normalize();
        up.crossVectors(side, dir);
        puff.copy(gp).addScaledVector(dir, -f.trail - 0.5).addScaledVector(side, Math.cos(turn) * 0.42).addScaledVector(up, Math.sin(turn) * 0.42);
        ctx.vol.emit({ pos: puff, spread: 0.06, vel: back, speed: 0.3, size: 0.3, grow: 0.45, life: 0.7, heat: 1.05, cool: 1.3, drag: 1.2, buoyancy: 1.0, fadeAt: 0.3, color: '#7a6a5c' });
      }
      // Hot streaks torn off the ball and left behind it: the drawn part of the tail.
      aftermath.spray(ctx, gp, streak.copy(dir).multiplyScalar(-7), 1.6, 3, FIRE, 0.32, 0.075, 1.5);
      sparks.emit({ count: 2, pos: gp, spread: 0.3, color: '#ffcf6b', color2: '#ff6a1a', intensity: 3.5, size: 0.08, life: 0.7, speed: 1.2, gravity: 2, vel: back });
      ctx.light(gp, '#ff9a45', 14, 22);
      if (at || f.traveled > 220 || f.age > 7) {
        ctx.scene.remove(f.body.mesh);
        f.sound?.stop(0.15);
        this.pool.push(f.body);
        this.balls.splice(i, 1);
        if (at) {
          blast(ctx, at, { radius: 6.5, damage: 48, burn: 5.5, ejecta: 3, visual: 6, sound: false, star: false, ball: 4.2 });
          ctx.sfx.fireBurst(at);
        }
      }
    }
  }

  reset(ctx: SpellContext) {
    for (const f of this.balls) {
      ctx.scene.remove(f.body.mesh);
      f.sound?.stop(0.1);
      this.pool.push(f.body);
    }
    this.balls = [];
    // The blast pools were left on show for the warm-up to compile: put them away.
    clearBlasts(ctx);
  }
}

// Growth: a circle of green light on the ground. Burnt and frozen grass grows back, taller
// and greener than before; the caster is healed; monsters inside are tangled and slowed;
// frozen building pieces thaw, and fallen blocks that were not cut are drawn back into place.

import * as THREE from 'three';
import { Shockwave } from '../effects';
import { runeCircleMaterial } from '../runes';
import { groundNormal } from './meteor';
import type { Aim, Spell, SpellContext } from './types';

interface Bloom {
  active: boolean;
  t: number;
  at: THREE.Vector3;
  radius: number;
  circle: THREE.Mesh;
}

const LIFE = 2.6;

export class Growth implements Spell {
  readonly id = 'growth';
  readonly name = 'Growth';
  readonly color = '#7fe26a';
  readonly color2 = '#e8ffb0';
  readonly gesture = 'down';
  readonly style = 'charge';
  readonly chargeTime = 0.9;
  readonly hint = { hand: 'Make a fist to charge, open to let it grow', mouse: 'Hold to charge, let go to regrow and heal', ready: 'Make a fist to charge growth' };
  private blooms: Bloom[] = [];
  private rings: Shockwave[] = [];

  areaRadius(power: number) {
    return 9 + 7 * power;
  }

  private make(): Bloom {
    const circle = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), runeCircleMaterial(new THREE.Color(0.4, 1.7, 0.3), 23, 8));
    circle.renderOrder = 4;
    circle.visible = false;
    const m = circle.material as THREE.ShaderMaterial;
    m.polygonOffset = true;
    m.polygonOffsetFactor = -4;
    return { active: false, t: 0, at: new THREE.Vector3(), radius: 10, circle };
  }

  warmUp(ctx: SpellContext) {
    while (this.blooms.length < 3) {
      const b = this.make();
      ctx.scene.add(b.circle);
      this.blooms.push(b);
    }
    this.blooms[0].circle.visible = true;
    return [];
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (!this.blooms.length) this.warmUp(ctx);
    const b = this.blooms.find((x) => !x.active) ?? this.blooms[0];
    // Aimed at the sky or far away: it blooms around the caster instead.
    const at = aim.ground.clone();
    if (Math.hypot(at.x - ctx.player.pos.x, at.z - ctx.player.pos.z) > 60) at.set(ctx.player.pos.x, ctx.groundHeight(ctx.player.pos.x, ctx.player.pos.z), ctx.player.pos.z);
    b.active = true;
    b.t = 0;
    b.at.copy(at);
    b.radius = this.areaRadius(power);
    b.circle.position.copy(at).y += 0.3;
    b.circle.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), groundNormal(ctx, at.x, at.z));
    b.circle.scale.setScalar(b.radius);
    b.circle.visible = true;
    ctx.grass.grow(at.x, at.z, b.radius);
    // Healing: strongest when standing in the circle.
    const inside = Math.hypot(at.x - ctx.player.pos.x, at.z - ctx.player.pos.z) < b.radius + 1;
    ctx.player.heal((inside ? 34 : 14) + 22 * power * (inside ? 1 : 0.4));
    for (const m of ctx.monsters) {
      if (!m.alive || Math.hypot(m.pos.x - at.x, m.pos.z - at.z) > b.radius + m.radius) continue;
      m.slow(4 + 3 * power);
      m.damage(9, 'nature');
    }
    // Buildings: the ice melts, and whole blocks that fell nearby are set back in the wall.
    const d = ctx.destructibles;
    for (const p of [...d.pieces.values()]) {
      if (Math.hypot(p.spawnPos.x - at.x, p.spawnPos.z - at.z) > b.radius + p.radius) continue;
      if (p.frozen) {
        d.thaw(p);
        ctx.stats.thawed++;
      }
      if (p.dynamic && p.mesh.position.distanceTo(p.spawnPos) < 14) {
        const from = p.mesh.position.clone();
        if (d.mend(p)) {
          ctx.stats.mended++;
          ctx.fx.leaves.emit({ count: 5, pos: from, spread: p.radius, vel: p.spawnPos.clone().sub(from).multiplyScalar(1.2), color: '#8ee66a', color2: '#d9ff9a', intensity: 1.6, size: 0.12, life: 0.8, speed: 0.4 });
          ctx.fx.leaves.emit({ count: 4, pos: p.spawnPos, spread: p.radius * 1.4, color: '#8ee66a', color2: '#eaffc0', intensity: 1.8, size: 0.1, life: 1.1, speed: 0.5, gravity: -0.8 });
        }
      }
    }
    const ring = new Shockwave(at, b.radius * 1.05, new THREE.Color(0.5, 2.2, 0.4), 0.9);
    this.rings.push(ring);
    ctx.scene.add(ring.mesh);
    ctx.sfx.growth(at);
    ctx.post.flashColor(0.01, 0.05, 0.01);
    ctx.stats.growths++;
  }

  update(ctx: SpellContext, dt: number) {
    const { leaves, sparks } = ctx.fx;
    for (const b of this.blooms) {
      if (!b.active) continue;
      b.t += dt;
      const u = (b.circle.material as THREE.ShaderMaterial).uniforms;
      u.uReveal.value = Math.min(1, b.t / 0.6);
      u.uSpin.value = b.t * 0.5;
      u.uFade.value = Math.min(1, (LIFE - b.t) / 0.9);
      // Motes and leaves rise from the whole circle, following the green as it spreads.
      const front = b.radius * Math.min(1, b.t / 1.4);
      for (let i = 0; i < 5; i++) {
        const a = Math.random() * Math.PI * 2, r = front * Math.sqrt(Math.random());
        const x = b.at.x + Math.cos(a) * r, z = b.at.z + Math.sin(a) * r;
        const p = new THREE.Vector3(x, ctx.groundHeight(x, z) + 0.2, z);
        if (i < 3) leaves.emit({ count: 1, pos: p, spread: 0.3, color: '#8ee66a', color2: '#d9ff9a', intensity: 1.5, size: 0.1, life: 1.6, speed: 0.4, gravity: -1.5, drag: 0.8 });
        else sparks.emit({ count: 1, pos: p, spread: 0.3, color: '#eaffc0', color2: '#7fe26a', intensity: 3, size: 0.07, life: 1.2, speed: 0.3, gravity: -2.2 });
      }
      if (b.t >= LIFE) {
        b.active = false;
        b.circle.visible = false;
      }
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      if (!this.rings[i].update(dt)) {
        ctx.scene.remove(this.rings[i].mesh);
        this.rings[i].dispose();
        this.rings.splice(i, 1);
      }
    }
  }

  reset(ctx: SpellContext) {
    for (const b of this.blooms) {
      b.active = false;
      b.circle.visible = false;
    }
    for (const r of this.rings) {
      ctx.scene.remove(r.mesh);
      r.dispose();
    }
    this.rings = [];
  }
}

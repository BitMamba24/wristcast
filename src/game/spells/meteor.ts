// Meteor: mark a spot, and great rune circles open in the sky above it, stacked along the
// path the rock will take. A second and a half later the meteor falls through them and the
// ground erupts: buildings break, monsters are thrown, and the grass burns in a wide ring.

import * as THREE from 'three';
import { glowTexture } from '../effects';
import { runeCircleMaterial } from '../runes';
import { blast } from './explosion';
import type { Aim, Spell, SpellContext } from './types';

const CALL = 1.55;
const FALL = 0.5;
const SLOTS = 3;
/** Distance of each sky circle from the target along the fall path, and its radius. */
const RINGS: [number, number][] = [[44, 17], [33, 12.5], [23, 8.5], [14, 5]];

interface Strike {
  active: boolean;
  t: number;
  power: number;
  target: THREE.Vector3;
  from: THREE.Vector3;
  dir: THREE.Vector3;
  circles: THREE.Mesh[];
  ground: THREE.Mesh;
  rock: THREE.Group;
  passed: number;
  fell: boolean;
}

export class Meteor implements Spell {
  readonly id = 'meteor';
  readonly name = 'Meteor';
  readonly color = '#ff7a2a';
  readonly color2 = '#ffe6a0';
  readonly gesture = 'rock';
  readonly style = 'charge';
  readonly chargeTime = 1.2;
  readonly hint = { hand: 'Make a fist to charge, open to call it down', mouse: 'Hold to charge, let go to call the meteor', ready: 'Make a fist to charge a meteor' };
  private strikes: Strike[] = [];

  areaRadius(power: number) {
    return 8 + 4 * power;
  }

  private make(): Strike {
    const quad = new THREE.PlaneGeometry(2, 2);
    const circles = RINGS.map(([, r], i) => {
      const m = new THREE.Mesh(quad, runeCircleMaterial(new THREE.Color(1.9, 0.62, 0.12), 11 + i * 17, i % 2 ? 5 : 6));
      m.scale.setScalar(r);
      m.renderOrder = 9;
      m.frustumCulled = false;
      m.visible = false;
      return m;
    });
    const ground = new THREE.Mesh(quad, runeCircleMaterial(new THREE.Color(2.2, 0.6, 0.12), 5, 6));
    ground.renderOrder = 4;
    ground.visible = false;
    (ground.material as THREE.ShaderMaterial).polygonOffset = true;
    (ground.material as THREE.ShaderMaterial).polygonOffsetFactor = -4;
    // The rock: a dark lump inside a white-hot shell of light.
    const rock = new THREE.Group();
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(1.2, 1), new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 3.2, 1.0), fog: false }));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(4, 1.5, 0.4), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    glow.scale.setScalar(11);
    const glow2 = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(5, 3.4, 1.4), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    glow2.scale.setScalar(5);
    rock.add(core, glow, glow2);
    rock.visible = false;
    return { active: false, t: 0, power: 1, target: new THREE.Vector3(), from: new THREE.Vector3(), dir: new THREE.Vector3(), circles, ground, rock, passed: 0, fell: false };
  }

  warmUp(ctx: SpellContext) {
    while (this.strikes.length < SLOTS) {
      const s = this.make();
      ctx.scene.add(...s.circles, s.ground, s.rock);
      this.strikes.push(s);
    }
    const s = this.strikes[0];
    for (const o of [...s.circles, s.ground, s.rock]) o.visible = true;
    return [];
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (!this.strikes.length) this.warmUp(ctx);
    const s = this.strikes.find((x) => !x.active) ?? this.strikes[0];
    s.active = true;
    s.t = 0;
    s.power = power;
    s.passed = 0;
    s.fell = false;
    s.target.copy(aim.ground);
    // It comes in steeply from the side the sun is on, so its light reads against the sky.
    s.from.set(s.target.x - 26, s.target.y + 74, s.target.z + 16);
    s.dir.copy(s.target).sub(s.from).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.dir);
    s.circles.forEach((c, i) => {
      c.position.copy(s.target).addScaledVector(s.dir, -RINGS[i][0]);
      c.quaternion.copy(q);
      c.scale.setScalar(RINGS[i][1] * (0.85 + 0.15 * power));
      c.visible = true;
      const u = (c.material as THREE.ShaderMaterial).uniforms;
      u.uReveal.value = 0;
      u.uFade.value = 1;
    });
    const R = this.areaRadius(power);
    s.ground.position.copy(s.target).y += 0.3;
    const n = groundNormal(ctx, s.target.x, s.target.z);
    s.ground.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    s.ground.scale.setScalar(R);
    s.ground.visible = true;
    (s.ground.material as THREE.ShaderMaterial).uniforms.uReveal.value = 0;
    (s.ground.material as THREE.ShaderMaterial).uniforms.uFade.value = 1;
    s.rock.visible = false;
    ctx.sfx.meteorCall(s.target);
    ctx.stats.meteors++;
  }

  update(ctx: SpellContext, dt: number) {
    const { flames, sparks, smoke } = ctx.fx;
    for (const s of this.strikes) {
      if (!s.active) continue;
      s.t += dt;
      const call = Math.min(1, s.t / CALL);
      s.circles.forEach((c, i) => {
        const u = (c.material as THREE.ShaderMaterial).uniforms;
        // The circles open one after another, from the top down.
        u.uReveal.value = THREE.MathUtils.clamp((s.t - i * 0.22) / 0.75, 0, 1);
        u.uSpin.value = s.t * (i % 2 ? -0.5 : 0.4);
      });
      const gu = (s.ground.material as THREE.ShaderMaterial).uniforms;
      gu.uReveal.value = call;
      gu.uSpin.value = s.t * 0.6;
      // Sparks drift down from the lowest circle while it charges.
      if (!s.fell && Math.random() < 0.6) {
        const c = s.circles[RINGS.length - 1];
        const a = Math.random() * Math.PI * 2, r = RINGS[RINGS.length - 1][1] * Math.sqrt(Math.random());
        const p = new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0).applyQuaternion(c.quaternion).add(c.position);
        sparks.emit({ count: 1, pos: p, spread: 0.2, color: '#ffd27a', color2: '#ff5a1a', intensity: 3.5, size: 0.14, life: 1.2, speed: 0.4, gravity: 3 });
      }
      if (s.t >= CALL && !s.fell) {
        const f = Math.min(1, (s.t - CALL) / FALL);
        if (!s.rock.visible) {
          s.rock.visible = true;
          ctx.sfx.meteorFall(s.from);
        }
        const dist = s.from.distanceTo(s.target);
        s.rock.position.copy(s.from).addScaledVector(s.dir, dist * f * f);
        s.rock.rotation.x += dt * 9;
        const left = dist * (1 - f * f);
        // Each circle flares and bursts as the rock punches through it.
        s.circles.forEach((c, i) => {
          if (left < RINGS[i][0] && s.passed <= i) {
            s.passed = i + 1;
            sparks.emit({ count: 40, pos: c.position, spread: RINGS[i][1] * 0.8, color: '#fff0c0', color2: '#ff7a22', intensity: 4, size: 0.2, life: 0.8, speed: 9, drag: 2 });
          }
          if (s.passed > i) {
            const u = (c.material as THREE.ShaderMaterial).uniforms;
            u.uFade.value = Math.max(0, u.uFade.value - dt * 4.5);
            c.scale.multiplyScalar(1 + dt * 2.2);
          }
        });
        const back = s.dir.clone().multiplyScalar(-14);
        flames.emit({ count: 7, pos: s.rock.position, spread: 1.6, vel: back, color: '#ffd28a', color2: '#ff7a22', endColor: '#a01a04', intensity: 1.2, size: 2.4, life: 0.5, speed: 1.5, grow: 1.2 });
        sparks.emit({ count: 6, pos: s.rock.position, spread: 1.4, vel: back, color: '#ffcf6b', color2: '#ff3d00', intensity: 4, size: 0.2, life: 1.0, speed: 4, gravity: 3 });
        smoke.emit({ count: 2, pos: s.rock.position, spread: 1, color: '#2a221e', color2: '#5a4a40', size: 2.4, life: 2.2, speed: 0.6, grow: 2.4 });
        ctx.flash.color.set('#ffaa55');
        ctx.flash.position.copy(s.rock.position);
        ctx.flash.intensity = 60;
        ctx.flash.distance = 70;
        if (f >= 1) this.impact(ctx, s);
      }
      if (s.fell) {
        // After the impact: everything fades.
        let any = false;
        for (const c of [...s.circles, s.ground]) {
          const u = (c.material as THREE.ShaderMaterial).uniforms;
          u.uFade.value = Math.max(0, u.uFade.value - dt * 2.5);
          if (u.uFade.value > 0) any = true;
          else c.visible = false;
        }
        if (!any) s.active = false;
      }
    }
  }

  private impact(ctx: SpellContext, s: Strike) {
    s.fell = true;
    s.rock.visible = false;
    const R = this.areaRadius(s.power);
    const at = s.target.clone();
    at.y += 0.6;
    blast(ctx, at, { radius: R, damage: 130, force: 28, burn: R * 0.95, scale: 2.1, ejecta: 16, sound: false });
    ctx.sfx.meteorImpact(at);
    ctx.addShake(1);
    ctx.post.kick(0.8);
    ctx.post.flashColor(0.22, 0.12, 0.04);
    const { flames, sparks, smoke, dust } = ctx.fx;
    // A column of fire, a ring of dust racing outward, and embers that hang in the air.
    for (let i = 0; i < 6; i++) flames.emit({ count: 6, pos: at.clone().add(new THREE.Vector3(0, i * 1.6, 0)), spread: 2.4 - i * 0.2, color: '#ffc46a', color2: '#ff5a14', endColor: '#5a1204', intensity: 0.75, size: 3.0, life: 0.9 + i * 0.1, speed: 3, gravity: -6, grow: 1.2 });
    for (let i = 0; i < 20; i++) {
      const a = (i / 20) * Math.PI * 2;
      dust.emit({ count: 2, pos: at, spread: 1, vel: new THREE.Vector3(Math.cos(a) * 16, 1.5, Math.sin(a) * 16), color: '#8a7a68', color2: '#4a3f36', size: 2.6, life: 1.8, speed: 1, drag: 2.2, grow: 2.2 });
    }
    sparks.emit({ count: 120, pos: at, spread: 1.5, color: '#ffd27a', color2: '#ff3d00', intensity: 3.5, size: 0.14, life: 2.6, speed: 20, gravity: 8, drag: 0.7 });
    smoke.emit({ count: 30, pos: at.clone().add(new THREE.Vector3(0, 2, 0)), spread: 4, color: '#2a221e', color2: '#5a4a40', size: 4.5, life: 4.5, speed: 2.5, gravity: -1.4, drag: 1, grow: 2.4 });
  }

  reset() {
    for (const s of this.strikes) {
      s.active = false;
      for (const o of [...s.circles, s.ground, s.rock]) o.visible = false;
    }
  }
}

function groundNormal(ctx: SpellContext, x: number, z: number) {
  const e = 1.5;
  const n = new THREE.Vector3(ctx.groundHeight(x - e, z) - ctx.groundHeight(x + e, z), 2 * e, ctx.groundHeight(x, z - e) - ctx.groundHeight(x, z + e));
  return n.normalize();
}
export { groundNormal };

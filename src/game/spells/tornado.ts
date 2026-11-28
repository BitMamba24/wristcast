// Fire Tornado: a whirling column of flame that wanders across the field for a few seconds,
// hunting the nearest monster. It burns the grass under it, lifts rubble and loose building
// pieces into its spin, and throws light monsters into the air.

import * as THREE from 'three';
import type { Aim, Spell, SpellContext } from './types';
import type { LoopHandle } from '../audio';

const HEIGHT = 15;
const LIFE = 8.5;

const FUNNEL_VERT = /* glsl */ `
  uniform float uTime; varying vec2 vUv; varying float vY;
  void main() {
    vUv = uv; vY = position.y;
    vec3 p = position;
    // The column snakes: each height swings on its own phase.
    float k = p.y / ${HEIGHT.toFixed(1)};
    p.x += sin(p.y * 0.55 + uTime * 3.1) * 1.1 * k;
    p.z += cos(p.y * 0.47 + uTime * 2.6) * 1.1 * k;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
  }`;
const FUNNEL_FRAG = /* glsl */ `
  uniform float uTime, uFade, uInner; varying vec2 vUv; varying float vY;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    float a = vUv.x * 6.2831853;
    float y = vUv.y;
    // Flames climb in a spiral; sample on a circle so the seam does not show.
    float spin = a + uTime * (7.0 + uInner * 4.0) - y * 9.0;
    vec2 q = vec2(cos(spin), sin(spin));
    float f = n(q * 2.2 + vec2(0.0, y * 7.0 - uTime * 3.4)) * 0.6 + n(q * 5.0 + vec2(3.0, y * 16.0 - uTime * 6.0)) * 0.4;
    float streak = smoothstep(0.42, 0.8, f);
    float edge = smoothstep(0.0, 0.05, y) * smoothstep(1.0, 0.7, y);
    vec3 col = mix(vec3(1.5, 0.28, 0.04), vec3(3.0, 1.35, 0.3), streak * (1.0 - y * 0.6) + uInner * 0.3);
    float alpha = (streak * 0.95 + 0.04) * edge * uFade * (uInner > 0.5 ? 0.7 : 0.5);
    gl_FragColor = vec4(col * alpha, alpha);
  }`;

interface Twister {
  active: boolean;
  t: number;
  pos: THREE.Vector3;
  heading: THREE.Vector2;
  group: THREE.Group;
  mats: THREE.ShaderMaterial[];
  wind: LoopHandle | null;
  fire: LoopHandle | null;
}

function funnelGeometry(r0: number, r1: number) {
  const g = new THREE.CylinderGeometry(r1, r0, HEIGHT, 28, 22, true);
  g.translate(0, HEIGHT / 2, 0);
  // Belly out a little in the middle.
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const k = p.getY(i) / HEIGHT;
    const s = 1 + Math.sin(k * Math.PI) * 0.18;
    p.setXYZ(i, p.getX(i) * s, p.getY(i), p.getZ(i) * s);
  }
  return g;
}

export class Tornado implements Spell {
  readonly id = 'tornado';
  readonly name = 'Fire Tornado';
  readonly color = '#ff5a1a';
  readonly color2 = '#ffd27a';
  readonly gesture = 'side';
  readonly style = 'instant';
  readonly hint = { hand: 'Push your palm toward the screen', mouse: 'Click to loose a fire tornado', ready: 'Open your hand' };
  private twisters: Twister[] = [];

  areaRadius() {
    return 4.2;
  }

  private make(): Twister {
    const group = new THREE.Group();
    const mats: THREE.ShaderMaterial[] = [];
    for (const [r0, r1, inner] of [[0.45, 2.6, 1], [0.8, 4.1, 0]] as const) {
      const mat = new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
        uniforms: { uTime: { value: 0 }, uFade: { value: 1 }, uInner: { value: inner } },
        vertexShader: FUNNEL_VERT, fragmentShader: FUNNEL_FRAG,
      });
      const m = new THREE.Mesh(funnelGeometry(r0, r1), mat);
      m.frustumCulled = false;
      m.renderOrder = 8;
      group.add(m);
      mats.push(mat);
    }
    group.visible = false;
    return { active: false, t: 0, pos: new THREE.Vector3(), heading: new THREE.Vector2(), group, mats, wind: null, fire: null };
  }

  warmUp(ctx: SpellContext) {
    while (this.twisters.length < 2) {
      const t = this.make();
      ctx.scene.add(t.group);
      this.twisters.push(t);
    }
    this.twisters[0].group.visible = true;
    return [];
  }

  cast(ctx: SpellContext, aim: Aim) {
    if (!this.twisters.length) this.warmUp(ctx);
    const t = this.twisters.find((x) => !x.active) ?? this.twisters[0];
    if (t.active) this.end(t);
    t.active = true;
    t.t = 0;
    // Never right on top of the caster.
    const to = aim.ground.clone();
    const dx = to.x - ctx.player.pos.x, dz = to.z - ctx.player.pos.z;
    const dl = Math.hypot(dx, dz);
    if (dl < 7) to.set(ctx.player.pos.x + aim.dir.x * 7, 0, ctx.player.pos.z + aim.dir.z * 7);
    else if (dl > 70) to.set(ctx.player.pos.x + (dx / dl) * 70, 0, ctx.player.pos.z + (dz / dl) * 70);
    t.pos.set(to.x, ctx.groundHeight(to.x, to.z), to.z);
    t.heading.set(aim.dir.x, aim.dir.z).normalize();
    t.group.position.copy(t.pos);
    t.group.visible = true;
    t.wind = ctx.sfx.tornadoLoop(t.pos);
    t.fire = ctx.sfx.fireLoop(t.pos, 0.9);
    ctx.stats.tornadoes++;
  }

  update(ctx: SpellContext, dt: number) {
    const d = ctx.destructibles;
    const { flames, sparks, smoke, dust } = ctx.fx;
    const tmp = new THREE.Vector3();
    for (const t of this.twisters) {
      if (!t.active) continue;
      t.t += dt;
      const grow = Math.min(1, t.t / 0.7);
      const fade = Math.min(1, (LIFE - t.t) / 1.2);
      const k = grow * Math.max(0, fade);
      // Wander: steer toward the nearest monster, with a weave.
      let best: THREE.Vector3 | null = null;
      let bd = 34;
      for (const m of ctx.monsters) {
        if (!m.alive) continue;
        const dd = Math.hypot(m.pos.x - t.pos.x, m.pos.z - t.pos.z);
        if (dd < bd) {
          bd = dd;
          best = m.pos;
        }
      }
      const want = new THREE.Vector2();
      if (best) want.set(best.x - t.pos.x, best.z - t.pos.z).normalize();
      else want.copy(t.heading);
      t.heading.lerp(want, Math.min(1, dt * 1.6)).normalize();
      const weave = Math.sin(t.t * 1.7) * 0.8;
      const speed = best ? 4.4 : 3;
      t.pos.x += (t.heading.x - t.heading.y * weave) * speed * dt;
      t.pos.z += (t.heading.y + t.heading.x * weave) * speed * dt;
      t.pos.y = ctx.groundHeight(t.pos.x, t.pos.z);
      t.group.position.copy(t.pos);
      t.group.scale.set(k, 0.4 + 0.6 * k, k);
      for (const m of t.mats) {
        m.uniforms.uTime.value = t.t;
        m.uniforms.uFade.value = Math.max(0, fade) * grow;
      }
      t.wind?.setPos(t.pos);
      t.fire?.setPos(t.pos);
      ctx.flash.color.set('#ff8a3a');
      ctx.flash.position.set(t.pos.x, t.pos.y + 3, t.pos.z);
      ctx.flash.intensity = Math.max(ctx.flash.intensity, 11 * k);
      ctx.flash.distance = 40;
      ctx.grass.burn(t.pos.x, t.pos.z, 2.8 * k + 0.4);

      // Fire spiralling up the column, embers flung off, smoke at the top, dust at the foot.
      for (let i = 0; i < 3; i++) {
        // Not at the foot, where the column is narrow and the puffs would pile up into a white blob.
        const y = 1.6 + Math.random() * HEIGHT * 0.7;
        const r = (0.5 + (y / HEIGHT) * 2.6) * k;
        const a = t.t * 8 + i * 1.26 + y * 0.6;
        tmp.set(t.pos.x + Math.cos(a) * r + Math.sin(y * 0.55 + t.t * 3.1) * 1.1 * (y / HEIGHT), t.pos.y + y, t.pos.z + Math.sin(a) * r + Math.cos(y * 0.47 + t.t * 2.6) * 1.1 * (y / HEIGHT));
        flames.emit({ count: 1, pos: tmp, spread: 0.4, vel: new THREE.Vector3(-Math.sin(a) * 7, 6, Math.cos(a) * 7), color: '#ffc46a', color2: '#ff5a14', endColor: '#6a1404', intensity: 0.7, size: 1.0 + y * 0.06, life: 0.45, speed: 0.5, grow: 1, drag: 1.5 });
      }
      sparks.emit({ count: 3, pos: new THREE.Vector3(t.pos.x, t.pos.y + 1 + Math.random() * 8, t.pos.z), spread: 2.5, color: '#ffcf6b', color2: '#ff3d00', intensity: 3.5, size: 0.11, life: 1.4, speed: 7, gravity: 3, drag: 0.8 });
      if (Math.random() < 0.5) smoke.emit({ count: 1, pos: new THREE.Vector3(t.pos.x, t.pos.y + HEIGHT * 0.8, t.pos.z), spread: 3, color: '#2e2622', color2: '#5a4d44', size: 3.4, life: 2.6, speed: 1.4, gravity: -2, grow: 2 });
      if (Math.random() < 0.6) dust.emit({ count: 1, pos: t.pos, spread: 2.5, color: '#8a7a68', color2: '#3a332c', size: 1.6, life: 1.1, speed: 2.5, gravity: -2, grow: 1.6 });

      // Loose things are swept round and up; standing walls near the foot are torn free.
      const touched = new Set<number>();
      for (const p of d.pieces.values()) {
        if (p.dieAt < Infinity) continue;
        const dx = p.mesh.position.x - t.pos.x, dz = p.mesh.position.z - t.pos.z;
        const dist = Math.hypot(dx, dz);
        const h = p.mesh.position.y - t.pos.y;
        if (dist > 6.5 + p.radius || h > HEIGHT || h < -2) continue;
        if (p.frozen) {
          ctx.shatterPiece(p, t.pos);
          break;
        }
        if (!p.dynamic) {
          if (dist < 3.6 + p.radius) {
            touched.add(p.building);
            d.makeDynamic(p);
          } else continue;
        }
        const f = (1 - dist / (6.5 + p.radius)) * k * dt * p.body.mass();
        const ix = dist > 0.01 ? dx / dist : 0, iz = dist > 0.01 ? dz / dist : 0;
        // Tangential spin, a pull toward the axis, and lift that weakens with height.
        p.body.applyImpulse({ x: (-iz * 34 - ix * 16) * f, y: (30 - h * 1.6) * f, z: (ix * 34 - iz * 16) * f }, true);
      }
      for (const b of touched) d.activateBuilding(b);
      ctx.debris.forEach((pos, mass) => {
        const dx = pos.x - t.pos.x, dz = pos.z - t.pos.z;
        const dist = Math.hypot(dx, dz);
        const h = pos.y - t.pos.y;
        if (dist > 7 || h > HEIGHT) return null;
        const f = (1 - dist / 7) * k * dt * mass;
        const ix = dist > 0.01 ? dx / dist : 0, iz = dist > 0.01 ? dz / dist : 0;
        return new THREE.Vector3((-iz * 36 - ix * 18) * f, (38 - h * 2) * f, (ix * 36 - iz * 18) * f);
      });
      for (const m of ctx.monsters) {
        if (!m.alive) continue;
        const dx = m.pos.x - t.pos.x, dz = m.pos.z - t.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 5 + m.radius) continue;
        const f = (1 - dist / (5 + m.radius)) * k;
        m.damage(34 * f * dt + 6 * dt, 'fire');
        const ix = dist > 0.01 ? dx / dist : 0, iz = dist > 0.01 ? dz / dist : 0;
        m.push(new THREE.Vector3((-iz * 20 - ix * 14) * f * dt, 26 * f * dt, (ix * 20 - iz * 14) * f * dt));
      }
      const pd = Math.hypot(ctx.player.pos.x - t.pos.x, ctx.player.pos.z - t.pos.z);
      if (pd < 2.6) ctx.player.hurt(14 * dt, t.pos);
      if (pd < 18) ctx.addShake(dt * 0.35 * (1 - pd / 18));
      if (t.t >= LIFE) this.end(t);
    }
  }

  private end(t: Twister) {
    t.active = false;
    t.group.visible = false;
    t.wind?.stop(0.8);
    t.fire?.stop(0.8);
    t.wind = t.fire = null;
  }

  reset() {
    for (const t of this.twisters) this.end(t);
  }
}

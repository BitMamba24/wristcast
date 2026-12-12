// Kamehameha: gather light between the palms (two hands held together, or a fist, or the
// mouse held down), then let it go as a thick beam along the aim for about two seconds.
// The beam follows the reticle while it burns: it scorches a line across the ground,
// drives monsters back and knocks walls apart.

import * as THREE from 'three';
import { spellRibbons } from './ribbons';
import { aftermath, FIRE } from './aftermath';
import { starburst } from './explosion';
import { pressureWave } from '../shockpass';
import { glowTexture } from '../effects';
import type { Aim, Spell, SpellContext } from './types';
import type { LoopHandle } from '../audio';

const MAX_LEN = 150;

/** How long the beam burns (s) for a charge of 0..1. */
export function beamSeconds(power: number) {
  return 1.4 + 0.8 * Math.min(1, Math.max(0, power));
}

/** Half-width of the beam's glow (m). */
/** The beam's gold, brighter than white: the drawn star where it lands and the streaks it throws. */
const SUN = new THREE.Color(1.75, 1.18, 0.36);
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

export function beamRadius(power: number) {
  return 0.9 + 0.6 * Math.min(1, Math.max(0, power));
}

/** Shortest distance from point p to the segment a..a+dir*len (dir is unit). */
export function distanceToBeam(p: THREE.Vector3, a: THREE.Vector3, dir: THREE.Vector3, len: number) {
  const rx = p.x - a.x, ry = p.y - a.y, rz = p.z - a.z;
  const along = Math.min(len, Math.max(0, rx * dir.x + ry * dir.y + rz * dir.z));
  return Math.hypot(rx - dir.x * along, ry - dir.y * along, rz - dir.z * along);
}

const BEAM_VERT = /* glsl */ `uniform float uLen; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  void main() {
    vUv = vec2(uv.x, position.z);
    // Thin where it leaves the staff (it starts next to the eye), full width a few metres out.
    vec3 p = position;
    p.xy *= mix(0.05, 1.0, smoothstep(0.0, 9.0, position.z * uLen));
    vec4 mv = modelViewMatrix * vec4(p, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`;
const BEAM_FRAG = /* glsl */ `
  uniform float uTime, uFade, uCore, uLen; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    float face = abs(dot(normalize(vN), normalize(vV)));
    float along = vUv.y * uLen;
    // Light racing down the shaft, in streaks.
    float a = vUv.x * 6.2831853;
    float s = n(vec2(cos(a), sin(a)) * 2.0 + vec2(0.0, along * 0.35 - uTime * 22.0)) * 0.6 + n(vec2(cos(a * 2.0), sin(a * 2.0)) * 3.0 + vec2(5.0, along * 0.9 - uTime * 38.0)) * 0.4;
    float ends = smoothstep(0.0, 1.2, along) * smoothstep(uLen, uLen - 2.0, along);
    vec3 hot = vec3(2.3, 1.78, 0.9), gold = vec3(1.3, 0.72, 0.16);
    vec3 col = mix(gold, hot, uCore);
    float body = mix(pow(face, 1.6) * (0.14 + s * 0.42), 0.7 + 0.3 * s, uCore);
    float alpha = body * ends * uFade;
    gl_FragColor = vec4(col * alpha, alpha);
  }`;

export class Sunlance implements Spell {
  readonly id = 'sunlance';
  readonly name = 'Kamehameha';
  readonly color = '#ffdf8a';
  readonly color2 = '#ffffff';
  readonly gesture = 'rockSide';
  readonly style = 'charge';
  readonly chargeTime = 2.2;
  readonly hint = { hand: 'Press your wrists together, one hand above the other, to gather light; part them to fire', mouse: 'Hold to gather light, let go to fire the beam', ready: 'Press your wrists together, one hand above the other' };
  private group: THREE.Group | null = null;
  private fronts: ReturnType<typeof spellRibbons>[] = [];
  private sheath!: THREE.Mesh;
  private core!: THREE.Mesh;
  private orb!: THREE.Sprite;
  private splash!: THREE.Sprite;
  private mats: THREE.ShaderMaterial[] = [];
  private stopCharge: ((fade?: number) => void) | null = null;
  private left = 0;
  private total = 0;
  private power = 1;
  private fade = 0;
  private time = 0;
  private roar: LoopHandle | null = null;
  private tick = 0;
  private carry = 0;
  private chargeGlow = 0;
  // The drawn hit and what the beam leaves on the ground.
  private starTick = 0;
  private ringTick = 0;
  private rings = 0;
  private popped = false;
  private wasOn = false;
  private marked = false;
  private mark = new THREE.Vector3();
  private last = new THREE.Vector3();

  cooldownLeft() {
    return this.left;
  }

  warmUp(ctx: SpellContext) {
    if (this.group) return [];
    const group = (this.group = new THREE.Group());
    const geo = new THREE.CylinderGeometry(1, 1, 1, 24, 18, true);
    geo.translate(0, 0.5, 0);
    geo.rotateX(Math.PI / 2);
    const mat = (core: number) => {
      const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false, uniforms: { uTime: { value: 0 }, uFade: { value: 1 }, uCore: { value: core }, uLen: { value: 10 } }, vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG });
      this.mats.push(m);
      return m;
    };
    this.sheath = new THREE.Mesh(geo, mat(0));
    this.core = new THREE.Mesh(geo, mat(1));
    const sprite = (r: number, g: number, b: number) => new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(r, g, b), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true }));
    this.orb = sprite(0.9, 0.7, 0.32);
    this.splash = sprite(1.2, 0.75, 0.25);
    // Three hollow bow waves race from the palms down the beam. A gap in each
    // wave and a cooler trailing edge keep them legible against the golden core.
    const front = spellRibbons(2, 28, '#ffab3d', (strand, u) => {
      const a = strand * Math.PI + u * 2.75;
      const r = 1.03 + 0.3 * Math.sin(Math.PI * u);
      const width = 0.22 * Math.sin(Math.PI * u);
      const x = Math.cos(a), y = Math.sin(a);
      return [[x * (r - width), y * (r - width), 0.28], [x * r, y * r, -width]];
    });
    this.fronts = [front, front.clone(), front.clone()];
    group.add(this.sheath, this.core, ...this.fronts);
    ctx.scene.add(group, this.orb, this.splash);
    for (const o of [this.sheath, this.core, this.orb, this.splash]) {
      o.frustumCulled = false;
      o.renderOrder = 11;
    }
    this.orb.scale.setScalar(0.01);
    return [];
  }

  /** The orb of light building at the staff. */
  charging(ctx: SpellContext, aim: Aim, level: number, dt: number) {
    if (!this.group) this.warmUp(ctx);
    if (this.left > 0) return;
    if (!this.stopCharge) this.stopCharge = ctx.sfx.sunlanceCharge();
    this.chargeGlow = level;
    this.orb.visible = true;
    this.orb.position.copy(aim.origin).addScaledVector(aim.dir, 0.1);
    this.orb.scale.setScalar((0.04 + 0.12 * level * level) * (1 + 0.08 * Math.sin(this.time * 40)));
    ctx.light(aim.origin, '#ffdf8a', 3 + 16 * level * level, 14 + 20 * level);
    ctx.mood('sun', 0.15 + 0.5 * level * level, aim.origin);
    ctx.addShake(dt * 0.5 * level * level);
    // Full: one clear pop at the palms.
    if (level >= 0.995 && !this.popped) {
      this.popped = true;
      starburst(ctx, tmpA.copy(aim.origin).addScaledVector(aim.dir, 0.35), 0.36, SUN, 0.1, 8);
      ctx.fx.sparks.emit({ count: 16, pos: aim.origin, spread: 0.03, color: '#fff3c0', color2: '#ffd36a', intensity: 3.4, size: 0.016, life: 0.3, speed: 1.8, drag: 3 });
    } else if (level < 0.6) this.popped = false;
    // Motes of light fall into it.
    const n = 1 + Math.round(level * 3);
    for (let i = 0; i < n; i++) {
      const d = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(0.35 + Math.random() * 0.4);
      ctx.fx.sparks.emit({ count: 1, pos: aim.origin.clone().add(d), spread: 0.01, vel: d.multiplyScalar(-3.2), color: '#ffffff', color2: '#ffd36a', intensity: 3.5, size: 0.014, life: 0.3, speed: 0, drag: 0 });
    }
  }

  chargeCancel() {
    this.stopCharge?.(0.2);
    this.stopCharge = null;
    this.chargeGlow = 0;
    if (this.left <= 0 && this.group) this.orb.visible = false;
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (!this.group) this.warmUp(ctx);
    if (this.left > 0) return;
    this.stopCharge?.(0.25);
    this.stopCharge = null;
    this.power = power;
    this.total = this.left = beamSeconds(power);
    this.fade = 0;
    this.tick = 0;
    this.starTick = this.ringTick = this.rings = 0;
    this.marked = false;
    this.popped = false;
    this.roar = ctx.sfx.sunlanceBeam(aim.origin, this.total);
    ctx.post.flashColor(0.14, 0.12, 0.07);
    ctx.post.kick(0.6);
    ctx.fovKick(0.35);
    ctx.addShake(0.6);
    ctx.stats.sunlances++;
  }

  update(ctx: SpellContext, dt: number) {
    this.time += dt;
    if (!this.group) return;
    const on = this.left > 0;
    if (on) this.left -= dt;
    this.fade = THREE.MathUtils.clamp(this.fade + (on ? dt * 9 : -dt * 4), 0, 1);
    this.group.visible = this.fade > 0;
    this.splash.visible = this.fade > 0;
    if (!on && this.roar) {
      this.roar.stop(0.35);
      this.roar = null;
    }
    // The beam has just ended: where it last touched the ground stays burnt, and smoulders.
    if (!on && this.wasOn && this.marked) {
      aftermath.furrow(ctx, this.mark, this.last, beamRadius(this.power) * 1.5, 20, FIRE);
      aftermath.scorch(ctx, this.last, beamRadius(this.power) * 2.1, 20);
      aftermath.embers(ctx, this.last, beamRadius(this.power) * 2, 18, 3);
      this.marked = false;
    }
    this.wasOn = on;
    if (this.fade <= 0) {
      if (this.chargeGlow <= 0) this.orb.visible = false;
      return;
    }
    // The beam is live: it starts at the staff and ends at whatever the reticle is on now.
    const aim = ctx.aim;
    const from = aim.origin;
    const to = aim.point.clone();
    const dir = to.clone().sub(from);
    let len = dir.length();
    dir.divideScalar(len || 1);
    if (len > MAX_LEN) {
      len = MAX_LEN;
      to.copy(from).addScaledVector(dir, len);
    }
    const R = beamRadius(this.power);
    const pulse = 1 + 0.07 * Math.sin(this.time * 55) + 0.05 * Math.sin(this.time * 23);
    this.group.position.copy(from);
    this.group.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    this.sheath.scale.set(R * pulse * this.fade, R * pulse * this.fade, len);
    this.core.scale.set(R * 0.36 * pulse * this.fade, R * 0.36 * pulse * this.fade, len);
    for (const m of this.mats) {
      m.uniforms.uTime.value = this.time;
      m.uniforms.uFade.value = this.fade;
      m.uniforms.uLen.value = len;
    }
    const elapsed = this.total - this.left;
    for (let i = 0; i < this.fronts.length; i++) {
      const wave = this.fronts[i];
      const travel = Math.max(0, elapsed * 27 - i * 6);
      const distance = (travel % 18) + 1;
      const birth = THREE.MathUtils.smoothstep(travel, 0, 0.7);
      const envelope = Math.sin(Math.PI * (distance - 1) / 18);
      const radius = R * this.fade * birth * envelope * 1.3;
      wave.visible = birth > 0 && distance < len - 0.3;
      wave.position.z = distance;
      wave.scale.setScalar(radius);
      wave.rotation.z = i * 1.9 + elapsed * 1.4;
    }
    this.fronts[0].material.uniforms.uTime.value = elapsed;
    // Thin enough to see the beam through: they are its bow waves, not a wall in front of it.
    this.fronts[0].material.uniforms.uFade.value = this.fade * 0.5;
    this.orb.visible = true;
    this.orb.position.copy(from);
    this.orb.scale.setScalar(0.3 * this.fade * pulse);
    this.splash.position.copy(to).addScaledVector(dir, -0.4);
    this.splash.scale.setScalar(R * 3.2 * this.fade * pulse);
    this.roar?.setPos(to);

    // The screen: heat haze, a hot grade, a steady hard shake, light at both ends.
    ctx.mood('sun', this.fade, to);
    ctx.addShake(dt * 3.2 * this.fade);
    ctx.post.kick(dt * 1.6);
    ctx.light(to, '#ffd36a', 46 * this.fade, 40);
    ctx.light(from, '#fff0c0', 18 * this.fade, 20);
    if (!on) return;

    // Where it lands: fire, sparks, and a scorched line across the grass.
    const gy = ctx.groundHeight(to.x, to.z);
    const onGround = to.y - gy < 1.6 && len < MAX_LEN - 1;
    this.carry += dt * 34;
    for (; this.carry >= 1; this.carry--) {
      ctx.vol.emit({ pos: to, spread: R * 1.4, speed: 5, vel: new THREE.Vector3(-dir.x * 3, 5, -dir.z * 3), size: 0.9 + Math.random() * 0.7, grow: 0.9, life: 1.5, heat: 1.45, cool: 1.5, drag: 1.6, buoyancy: 2, fadeAt: 0.4, color: '#5e5650' });
    }
    ctx.fx.sparks.emit({ count: 6, pos: to, spread: R, vel: dir.clone().multiplyScalar(-8).add(new THREE.Vector3(0, 6, 0)), color: '#ffffff', color2: '#ffb347', intensity: 4, size: 0.12, life: 0.9, speed: 9, gravity: 9 });
    if (onGround) ctx.grass.burn(to.x, to.z, 2.2 + R * 0.6);

    // The hit, drawn: a star that flickers where the beam lands, streaks thrown back off it,
    // and light racing down the shaft from the palms.
    this.starTick -= dt;
    if (this.starTick <= 0) {
      this.starTick = 0.11;
      // Wider than the fire it lights, so its points stand out round the flames.
      starburst(ctx, tmpA.copy(to).addScaledVector(dir, -0.6), (4 + R * 3.4) * this.fade, SUN, 0.14, 11);
    }
    aftermath.spray(ctx, to, tmpA.copy(dir).multiplyScalar(-9).setY(8), 7, 2, SUN, 0.5, 0.08, 9);
    tmpA.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(R * 1.3).add(from).addScaledVector(dir, 2.5 + Math.random() * 3);
    aftermath.spray(ctx, tmpA, tmpB.copy(dir).multiplyScalar(70), 1, 2, SUN, 0.34, 0.05, 0);
    // On the ground it throws rings as long as it burns, the first with the air behind it;
    // and it leaves its path burnt in: a furrow laid down every few metres of sweep.
    if (onGround) {
      this.ringTick -= dt;
      if (this.ringTick <= 0) {
        this.ringTick = 0.45;
        aftermath.ring(ctx, to, R * 4.5, SUN, 0.4, 0.7);
        pressureWave(ctx.post, to, R * 6, this.rings++ ? 0.4 : 0.9, 0.4);
      }
      this.last.set(to.x, gy, to.z);
      if (!this.marked) {
        this.mark.copy(this.last);
        this.marked = true;
      } else if (Math.hypot(to.x - this.mark.x, to.z - this.mark.z) > 5) {
        aftermath.furrow(ctx, this.mark, this.last, R * 1.5, 20, FIRE);
        aftermath.embers(ctx, this.last, R * 1.5, 8, 2.5);
        this.mark.copy(this.last);
      }
    }

    // Monsters in the beam burn and are driven back along it.
    const dmg = (70 + 50 * this.power) * dt;
    for (const m of ctx.monsters) {
      if (!m.alive) continue;
      if (distanceToBeam(m.pos, from, dir, len) > R * 0.9 + m.radius) continue;
      m.damage(dmg, 'fire', from);
      m.push(new THREE.Vector3(dir.x * 46 * dt, 6 * dt, dir.z * 46 * dt));
    }
    // Walls at the end of it are knocked loose and cut apart, a few times a second.
    this.tick -= dt;
    if (this.tick <= 0) {
      this.tick = 0.1;
      ctx.smash(to, R + 1.4, 10);
      const d = ctx.destructibles;
      const touched = new Set<number>();
      for (const p of [...d.pieces.values()]) {
        if (p.dieAt < Infinity || !d.pieces.has(p.id)) continue;
        if (p.mesh.position.distanceTo(to) > R + 0.9 + p.radius) continue;
        touched.add(p.building);
        let parts = [p];
        if (p.radius > 0.6 && Math.random() < 0.4) {
          // Cut along the beam: a plane that holds its direction.
          const n = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).cross(dir).normalize();
          const split = d.slicePiece(p, new THREE.Plane().setFromNormalAndCoplanarPoint(n, to), { forceDynamic: true, separate: 0.6 });
          if (split.length) parts = split;
          else if (!d.pieces.has(p.id)) parts = [];
        }
        for (const q of parts) {
          d.makeDynamic(q);
          const k = 9 * q.body.mass();
          q.body.applyImpulse({ x: dir.x * k, y: (dir.y + 0.35) * k, z: dir.z * k }, true);
        }
      }
      for (const b of touched) d.activateBuilding(b);
      ctx.debris.forEach((pos, mass) => (distanceToBeam(pos, from, dir, len) < R + 0.5 ? dir.clone().multiplyScalar(6 * mass).add(new THREE.Vector3(0, 2 * mass, 0)) : null));
    }
  }

  reset() {
    this.left = 0;
    this.fade = 0;
    this.chargeGlow = 0;
    this.marked = this.wasOn = this.popped = false;
    this.stopCharge?.(0.1);
    this.stopCharge = null;
    this.roar?.stop(0.1);
    this.roar = null;
    if (this.group) {
      this.group.visible = false;
      this.orb.visible = false;
      this.splash.visible = false;
    }
  }
}

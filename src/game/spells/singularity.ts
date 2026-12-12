// Singularity: a black hole. A lightless sphere with a thin bright rim and a glowing
// accretion disc hangs over the target and drags in everything near it: monsters, rubble,
// whole walls torn off buildings. After a few seconds it collapses to a point and bursts.

import * as THREE from 'three';
import { bandGeometry, runeBandMaterial, runeCircleMaterial } from '../runes';
import { spellRibbons } from './ribbons';
import { PALETTE } from '../volume';
import { groundNormal } from './meteor';
import { blast } from './explosion';
import type { Aim, Spell, SpellContext } from './types';
import type { LoopHandle } from '../audio';
import { aftermath } from './aftermath';

const COLLAPSE_RING = new THREE.Color(1.36, 1.05, 1.86);

const REACH = 15;
const FORM = 0.55;
const COLLAPSE = 0.4;
/** Radius of the black sphere you see (m). Looks only: it swallows things at 1.7 m as before. */
const VIS = 3.5;
/** Height of the core above the ground: the disc is 14 m across and must clear it. */
const HOVER = 4.8;
/** The core hangs this much higher than it used to; reach checks grow by the same. */
const LIFT = HOVER - 3.4;

// The disc: rings of matter that shear past each other (the inner ones lap the outer), cut
// into arcs by noise so that it reads as streaks, not as a solid plate. Colour goes by ring:
// white next to the hole, then lilac, then violet, then indigo at the ragged outer edge.
const DISC_FRAG = /* glsl */ `
  uniform float uTime, uFade, uSolid; varying vec2 vUv;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    float r = vUv.y;                       // 0 inner edge, 1 outer edge
    float a = vUv.x * 6.2831853;
    const float RINGS = 9.0;
    float ring = floor(r * RINGS);
    float inRing = fract(r * RINGS);
    // Each ring turns at its own rate, faster toward the hole, and is broken into arcs.
    float w = a + uTime * (4.6 - ring * 0.42) + ring * 1.9;
    float arc = n(vec2(cos(w), sin(w)) * (2.0 + ring * 0.5) + ring * 7.3);
    float cut = 0.28 + 0.05 * ring;                      // more gaps further out
    if (arc < cut || inRing > 0.86) discard;             // a thin dark line between rings
    vec3 col = ring < 1.0 ? vec3(1.55, 1.5, 1.4)
      : ring < 3.0 ? vec3(1.15, 0.8, 1.5)
      : ring < 6.0 ? vec3(0.62, 0.24, 1.2)
      : vec3(0.2, 0.1, 0.62);
    // The brightest part of each arc is its leading end.
    col *= 0.75 + 0.35 * step(0.62, arc);
    float alpha = uFade * step(0.02, r);
    if (alpha < 0.02) discard;
    gl_FragColor = vec4(col * mix(alpha, 1.0, uSolid), alpha);
  }`;

interface Hole {
  active: boolean;
  t: number;
  life: number;
  center: THREE.Vector3;
  group: THREE.Group;
  sphere: THREE.Mesh;
  disc: THREE.Mesh;
  halo: THREE.Mesh;
  /** The disc and the band of runes round it, leaned toward whoever is looking. */
  tilt: THREE.Group;
  band: THREE.Mesh;
  jets: ReturnType<typeof spellRibbons>;
  jetPulse: number;
  rune: THREE.Mesh;
  carry: number;
  hum: LoopHandle | null;
  tick: number;
  /** Seconds to the next beat of its pulse. */
  beat: number;
  shut: boolean;
}

export class Singularity implements Spell {
  readonly id = 'singularity';
  readonly name = 'Singularity';
  readonly color = '#9a6bff';
  readonly color2 = '#ff9a4a';
  readonly gesture = 'pinky';
  readonly style = 'charge';
  readonly chargeTime = 1.0;
  readonly hint = { hand: 'Make a fist to charge, open to tear a hole', mouse: 'Hold to charge, let go to open the singularity', ready: 'Make a fist to charge the singularity' };
  private holes: Hole[] = [];

  areaRadius() {
    return REACH * 0.8;
  }

  private make(): Hole {
    const group = new THREE.Group();
    // The event horizon: black, with a razor-thin ring of light at the limb.
    const sphere = new THREE.Mesh(
      new THREE.SphereGeometry(1, 40, 24),
      new THREE.ShaderMaterial({
        fog: false,
        vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; void main() { vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
        fragmentShader: /* glsl */ `varying vec3 vN; varying vec3 vV; void main() { float rim = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 7.0); gl_FragColor = vec4(vec3(1.9, 1.6, 2.3) * rim, 1.0); }`,
      }),
    );
    const mat = (solid: boolean) =>
      new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: solid ? THREE.NormalBlending : THREE.AdditiveBlending, fog: false,
        uniforms: { uTime: { value: 0 }, uFade: { value: 1 }, uSolid: { value: solid ? 1 : 0 } },
        vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: DISC_FRAG,
      });
    const disc = new THREE.Mesh(bandGeometry(1.18, 3.5, 128), mat(true));
    // Runes turning the other way just outside the disc.
    const band = new THREE.Mesh(bandGeometry(3.62, 4.7, 128), runeBandMaterial(new THREE.Color(0.85, 0.5, 1.7), 34, 61));
    const tilt = new THREE.Group();
    // Paired jets run along the disc axis. They narrow at the pole, then fan out and break apart.
    const jets = spellRibbons(6, 32, '#9652ff', (strand, t) => {
      const pole = strand < 3 ? 1 : -1;
      const lane = strand % 3;
      const angle = lane * Math.PI * 2 / 3 + t * 5 + pole * 0.3;
      const radius = 0.045 + 0.38 * t + 0.12 * Math.sin(t * Math.PI * 3);
      const halfWidth = 0.65 * Math.sin(Math.PI * t);
      const height = pole * (0.85 + (2.9 + lane * 0.36) * t);
      const bend = 0.45 * t * t * pole;
      return [
        [bend + Math.cos(angle - halfWidth) * radius, height, Math.sin(angle - halfWidth) * radius],
        [bend + Math.cos(angle + halfWidth) * radius, height, Math.sin(angle + halfWidth) * radius],
      ];
    });
    tilt.add(disc, band, jets);
    // The far side of the disc, bent up over the sphere by gravity: a ring that always
    // faces the viewer.
    const halo = new THREE.Mesh(bandGeometry(1.02, 1.75, 72), mat(false));
    for (const m of [disc, halo, band]) {
      m.renderOrder = 9;
      m.frustumCulled = false;
    }
    group.add(sphere, tilt, halo);
    group.visible = false;
    // The circle on the ground under it: drawn as the hole opens, turning while it feeds.
    const rune = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), runeCircleMaterial(new THREE.Color(1.3, 0.55, 2.4), 61, 7));
    rune.renderOrder = 4;
    rune.visible = false;
    (rune.material as THREE.ShaderMaterial).polygonOffset = true;
    (rune.material as THREE.ShaderMaterial).polygonOffsetFactor = -4;
    return { active: false, t: 0, life: 5, center: new THREE.Vector3(), group, sphere, disc, halo, tilt, band, jets, jetPulse: 0, rune, carry: 0, hum: null, tick: 0, beat: 1, shut: false };
  }

  warmUp(ctx: SpellContext) {
    while (this.holes.length < 2) {
      const h = this.make();
      ctx.scene.add(h.group, h.rune);
      this.holes.push(h);
    }
    this.holes[0].group.visible = true;
    this.holes[0].rune.visible = true;
    return [];
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (!this.holes.length) this.warmUp(ctx);
    const h = this.holes.find((x) => !x.active) ?? this.holes[0];
    if (h.active) this.end(ctx, h, false);
    h.active = true;
    h.t = 0;
    h.tick = 0;
    h.beat = 1;
    h.jetPulse = 0;
    h.shut = false;
    h.life = 4.2 + 1.8 * power;
    // It hangs in the air over the aimed spot.
    h.center.copy(aim.point);
    h.center.y = Math.max(aim.point.y + 0.5, ctx.groundHeight(aim.point.x, aim.point.z) + HOVER);
    h.group.position.copy(h.center);
    h.group.scale.setScalar(0.01);
    h.group.visible = true;
    const gy0 = ctx.groundHeight(h.center.x, h.center.z);
    h.rune.position.set(h.center.x, gy0 + 0.3, h.center.z);
    h.rune.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), groundNormal(ctx, h.center.x, h.center.z));
    h.rune.scale.setScalar(REACH * 0.8);
    h.rune.visible = true;
    h.carry = 0;
    h.hum = ctx.sfx.singularityHum(h.center);
    ctx.stats.singularities++;
  }

  update(ctx: SpellContext, dt: number) {
    const d = ctx.destructibles;
    const { sparks, dark, dust } = ctx.fx;
    const tmp = new THREE.Vector3();
    for (const h of this.holes) {
      if (!h.active) continue;
      h.t += dt;
      const c = h.center;
      const forming = Math.min(1, h.t / FORM);
      const closing = THREE.MathUtils.clamp((h.t - h.life) / COLLAPSE, 0, 1);
      const size = (1 - Math.pow(1 - forming, 3)) * (1 + Math.sin(h.t * 2.2) * 0.04) * (1 - closing * closing * 0.97);
      h.group.scale.setScalar(Math.max(0.01, size * VIS));
      const ru = (h.rune.material as THREE.ShaderMaterial).uniforms;
      ru.uReveal.value = Math.min(1, h.t / 0.9);
      ru.uSpin.value = -h.t * (0.8 + closing * 6);
      ru.uFade.value = 1 - closing;
      // The world answers: the sky drains and darkens, and the picture bends toward the hole.
      // It stays dark right up to the collapse: daylight coming back with the blast, not
      // before it, is what gives the blast its weight.
      ctx.mood('singularity', forming, c);
      ctx.light(c, '#a878ff', 26 * size, 46);
      for (const m of [h.disc, h.halo]) {
        const u = (m.material as THREE.ShaderMaterial).uniforms;
        u.uTime.value = h.t;
        u.uFade.value = m === h.halo ? 0.3 : 1 - closing * closing * closing;
      }
      // The disc leans toward the eye, so it is seen as a wide ellipse and never edge-on.
      const ex = ctx.camera.position.x - c.x, ez = ctx.camera.position.z - c.z;
      const el = Math.hypot(ex, ez) || 1;
      const up = Math.atan2(c.y - ctx.camera.position.y, el);
      h.tilt.quaternion.setFromAxisAngle(tmp.set(ez / el, 0, -ex / el), THREE.MathUtils.clamp(0.26 + up, 0.12, 0.5));
      h.band.rotation.y -= dt * (0.5 + closing * 4);
      (h.band.material as THREE.ShaderMaterial).uniforms.uGlow.value = Math.min(1, h.t / 1.3) * (1 - closing);
      // As it closes the light goes out of the world.
      if (closing > 0) ctx.post.blackout(closing * closing * 0.85);
      h.halo.quaternion.copy(ctx.camera.quaternion).multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.PI / 2, 0, 0)));
      // The disc is a child of a scaled, unrotated group, so the camera quaternion works as is.
      // Its voice sags as it feeds, and drops and swells as it closes.
      h.hum?.setRate((1 - 0.2 * Math.min(1, h.t / 8)) * (1 - 0.45 * closing), 0.08);
      h.hum?.setGain(forming * (1 + closing), 0.08);
      h.jetPulse = Math.max(0, h.jetPulse - dt * 2.4);
      h.beat -= dt;
      if (h.beat <= 0 && closing < 1) {
        h.beat = Math.max(0.2, 1.1 - 0.75 * closing);
        h.jetPulse = 1;
        ctx.sfx.singularityPulse(c, 0.7 + 0.5 * closing);
      }
      h.jets.rotation.y = -h.t * 2.2;
      h.jets.scale.y = 0.72 + h.jetPulse * 0.48;
      h.jets.material.uniforms.uTime.value = h.t;
      h.jets.material.uniforms.uFade.value = forming * (0.32 + h.jetPulse * 0.68) * (1 - closing);
      if (closing > 0 && !h.shut) {
        h.shut = true;
        ctx.sfx.singularityShut(c, COLLAPSE);
      }
      ctx.post.kick(dt * 0.6);
      const pull = forming * (1 + closing * 2);

      // Matter spiralling in.
      for (let i = 0; i < 4; i++) {
        const a = Math.random() * Math.PI * 2, r = 5 + Math.random() * 8, y = (Math.random() - 0.35) * 5;
        const p = new THREE.Vector3(c.x + Math.cos(a) * r, c.y + y, c.z + Math.sin(a) * r);
        const v = new THREE.Vector3(-Math.cos(a) * 6 - Math.sin(a) * 7, -y * 1.2, -Math.sin(a) * 6 + Math.cos(a) * 7);
        if (i < 2) sparks.emit({ count: 1, pos: p, spread: 0.1, vel: v, color: '#ffd9a0', color2: '#b98cff', intensity: 3.5, size: 0.12, life: 0.85, speed: 0, drag: 0.2 });
        else dark.emit({ count: 1, pos: p, spread: 0.2, vel: v, color: '#160a2a', color2: '#000000', size: 0.5, life: 0.85, speed: 0, drag: 0.2 });
      }
      const gy = ctx.groundHeight(c.x, c.z);
      // Thick dark matter winding in along the disc, and stones torn up from the ground.
      h.carry += dt * 24 * forming * (1 - closing);
      for (; h.carry >= 1; h.carry--) {
        const a = Math.random() * Math.PI * 2, r = 9 + Math.random() * 7;
        tmp.set(c.x + Math.cos(a) * r, c.y + (Math.random() - 0.5) * 3 + Math.sin(a) * r * 0.3, c.z + Math.sin(a) * r);
        ctx.vol.emit({ pos: tmp, vel: new THREE.Vector3(-Math.cos(a) * 7, -(tmp.y - c.y) * 0.9, -Math.sin(a) * 7), size: 0.7 + Math.random() * 0.7, grow: -0.5, life: 1.5, heat: 0.3, cool: 0.05, drag: 0, fadeAt: 0.75, color: '#1c1430', palette: PALETTE.arcane, anchor: c, swirl: 2.6 });
        if (Math.random() < 0.12) {
          const b = Math.random() * Math.PI * 2, rr = 3 + Math.random() * 8;
          ctx.debris.spawn(new THREE.Vector3(c.x + Math.cos(b) * rr, gy + 0.4, c.z + Math.sin(b) * rr), new THREE.Vector3(-Math.sin(b) * 5, 7, Math.cos(b) * 5), 0.2 + Math.random() * 0.3, Math.random() < 0.5 ? '#5d5248' : '#3a322c', 4);
        }
      }
      if (Math.random() < 0.5) {
        const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 7;
        tmp.set(c.x + Math.cos(a) * r, gy + 0.2, c.z + Math.sin(a) * r);
        dust.emit({ count: 1, pos: tmp, spread: 0.5, vel: new THREE.Vector3(-Math.cos(a) * 4, 4, -Math.sin(a) * 4), color: '#8a7a68', color2: '#5a6a3a', size: 1.2, life: 1.0, speed: 0.4, grow: 1 });
      }

      // Buildings: near pieces are torn loose, everything loose falls in, the core eats it.
      h.tick -= dt;
      const rip = h.tick <= 0;
      if (rip) h.tick = 0.12;
      if (rip) ctx.smash(c, 10 + LIFT, -9);
      const touched = new Set<number>();
      for (const p of [...d.pieces.values()]) {
        if (p.dieAt < Infinity) continue;
        tmp.copy(c).sub(p.mesh.position);
        const dist = tmp.length();
        if (dist > REACH + p.radius) continue;
        if (!p.dynamic) {
          if (dist < 8.5 + LIFT + p.radius && rip) {
            touched.add(p.building);
            d.makeDynamic(p);
          } else continue;
        }
        if (dist < 1.7 * size + p.radius * 0.5) {
          // Swallowed.
          sparks.emit({ count: 6, pos: p.mesh.position, spread: 0.4, color: '#ffffff', color2: '#b98cff', intensity: 4, size: 0.12, life: 0.4, speed: 5 });
          d.removePiece(p);
          ctx.stats.consumed++;
          continue;
        }
        // Big pieces break up as they are stretched toward the core.
        if (rip && dist < 5 && p.radius > 0.9 && Math.random() < 0.3) {
          const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(), p.mesh.position);
          d.slicePiece(p, plane, { forceDynamic: true, separate: 0.4 });
          continue;
        }
        tmp.divideScalar(dist || 1);
        const fall = 1 - dist / (REACH + p.radius);
        const g = (38 * fall + 14) * pull * dt * p.body.mass();
        // Pull in, plus a sideways push so the rubble orbits instead of dropping straight in.
        p.body.applyImpulse({ x: (tmp.x - tmp.z * 0.55) * g, y: (tmp.y + 0.35) * g, z: (tmp.z + tmp.x * 0.55) * g }, true);
      }
      for (const b of touched) d.activateBuilding(b);
      ctx.debris.forEach((pos, mass) => {
        tmp.copy(c).sub(pos);
        const dist = tmp.length();
        if (dist > REACH) return null;
        tmp.divideScalar(dist || 1);
        const g = (40 * (1 - dist / REACH) + 14) * pull * dt * mass;
        return new THREE.Vector3((tmp.x - tmp.z * 0.5) * g, (tmp.y + 0.4) * g, (tmp.z + tmp.x * 0.5) * g);
      });
      // Monsters are dragged in and crushed near the core.
      for (const m of ctx.monsters) {
        if (!m.alive) continue;
        tmp.copy(c).sub(m.pos);
        const dist = tmp.length();
        if (dist > REACH) continue;
        tmp.divideScalar(dist || 1);
        const fall = 1 - dist / REACH;
        m.push(new THREE.Vector3(tmp.x * 34 * fall * pull * dt, Math.max(0, tmp.y) * 30 * fall * pull * dt, tmp.z * 34 * fall * pull * dt));
        if (dist < 5.5 + LIFT) m.damage((dist < 2.4 + LIFT ? 70 : 20) * dt, 'arcane');
      }
      // The caster feels it too.
      tmp.copy(c).sub(ctx.player.pos);
      const pd = tmp.length();
      if (pd < 10) {
        ctx.addShake(dt * 0.6);
        if (pd < 2.2) ctx.player.hurt(30 * dt, c);
      }
      if (h.t >= h.life + COLLAPSE) this.end(ctx, h, true);
    }
  }

  private end(ctx: SpellContext, h: Hole, burst: boolean) {
    h.active = false;
    h.group.visible = false;
    h.rune.visible = false;
    h.hum?.stop(0.2);
    h.hum = null;
    if (!burst) return;
    ctx.sfx.singularityCollapse(h.center);
    // One dark frame with a thin ring of light in it, then everything it held is thrown out.
    ctx.post.blackout(1);
    aftermath.ring(ctx, h.center, 46, COLLAPSE_RING, 0.85);
    blast(ctx, h.center, { kind: 'arcane', radius: 12, damage: 75, force: 24, scale: 1.5, burn: 0, sound: false, star: false, ball: 4.5, visual: 9 });
    ctx.grass.burn(h.center.x, h.center.z, 3.2, 0.9);
    ctx.fx.dark.emit({ count: 40, pos: h.center, spread: 1, color: '#22103f', color2: '#000000', size: 1.6, life: 1.2, speed: 9, drag: 2.5, grow: 1.5 });
  }

  reset(ctx: SpellContext) {
    for (const h of this.holes) this.end(ctx, h, false);
  }
}

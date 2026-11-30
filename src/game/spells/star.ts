// Spirit Bomb: hold, and motes of light stream in from all over the valley for four
// seconds into a growing sphere that hangs above and ahead of the caster. Let go and it is
// thrown at the reticle: the biggest blast in the game. It then needs a long rest.

import * as THREE from 'three';
import { Shockwave } from '../effects';
import { PALETTE } from '../volume';
import { blast, fireburst } from './explosion';
import type { Aim, Spell, SpellContext } from './types';

export const STAR_COOLDOWN = 14;
/** It leaves slowly: seconds from the hands to the ground. */
const FLIGHT = 2.4;
/** Where the sphere hangs while it gathers: this far ahead of the caster and this high (plus most of its radius). */
const HOLD_AHEAD = 30;
const HOLD_UP = 17;
/** Webcam: the sphere's centre is drawn this far (screen NDC) above the point between the palms, and no higher than HANDS_TOP. */
const OVER_HANDS = 0.3;
const HANDS_TOP = 0.7;
/** How far the view tips up at full gathering (radians). */
const VIEW_LIFT = 0.36;
const MOTES = ['#fff4c8', '#ffb0e0', '#9fe8ff', '#b8ff9a', '#ffd27a', '#d0b0ff'];

/** Radius of the gathered sphere (m) for a charge of 0..1: at full charge it fills much of the sky. */
export function starRadius(level: number) {
  const k = Math.min(1, Math.max(0, level));
  return 1 + 11 * k * k * (3 - 2 * k);
}

/** Radius of the ball of fire it ends in (m): always more than the meteor's 15 at full charge. */
export function starBlast(power: number) {
  return 13 + 9 * Math.min(1, Math.max(0, power));
}

export interface StarHold {
  /** The caster's feet. */
  player: THREE.Vector3;
  eye: THREE.Vector3;
  /** Unit direction of the aim (the reticle). */
  aimDir: THREE.Vector3;
  /** Screen point (NDC) half way between the two tracked palms; null with the mouse. */
  mid: { x: number; y: number } | null;
  /** Direction from the eye through a screen point (NDC), for the view as it is without the tip-up. */
  rayDir(ndc: THREE.Vector2): THREE.Vector3;
  radius: number;
  /** The charge, 0..1. */
  level: number;
}

/**
 * Where the sphere hangs for a charge. With the mouse (`mid` null): ahead along the aim.
 * With the webcam: ahead through the point between the two palms, so it sits centred over
 * both hands whichever of them the aim follows, a little above them.
 */
export function starHoldPoint(h: StarHold) {
  const high = HOLD_UP + h.radius * 0.75;
  if (!h.mid) {
    const flat = new THREE.Vector3(h.aimDir.x, 0, h.aimDir.z).normalize();
    return h.player.clone().addScaledVector(flat, HOLD_AHEAD).add(new THREE.Vector3(0, high, 0));
  }
  // The screen point a little above the middle of the two palms, kept inside the picture
  // (hands at the very top of it would put the sphere out of sight).
  const y = THREE.MathUtils.clamp(h.mid.y + OVER_HANDS, -0.2, HANDS_TOP);
  const dir = h.rayDir(new THREE.Vector2(h.mid.x, y));
  // The view is tipped up while the star gathers (viewLift) and the hands are drawn in that
  // tipped view: tip the ray the same way, so the sphere is over the hands as seen.
  const ahead = h.rayDir(new THREE.Vector2(0, 0));
  const right = new THREE.Vector3(-ahead.z, 0, ahead.x).normalize();
  dir.applyAxisAngle(right, VIEW_LIFT * Math.min(1, h.level * 3));
  const at = h.eye.clone().addScaledVector(dir, HOLD_AHEAD / Math.max(0.5, Math.hypot(dir.x, dir.z)));
  // Never into the ground, never higher than a little over where it hangs with the mouse.
  at.y = THREE.MathUtils.clamp(at.y, h.player.y + 3 + h.radius, h.player.y + high + 6);
  return at;
}

const STAR_FRAG = /* glsl */ `
  uniform float uTime, uFade; varying vec3 vN; varying vec3 vV; varying vec3 vP;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    float facing = max(dot(normalize(vN), normalize(vV)), 0.0);
    // A slow boil on the surface: bright cells with rose seams.
    float a = atan(vP.z, vP.x);
    vec2 q = vec2(cos(a), sin(a)) * 2.2 + vec2(vP.y * 3.0, uTime * 0.6);
    float cell = n(q + n(q * 2.0 - uTime * 0.9) * 1.4);
    // Drawn in flat bands like a cel: a small white heart, pale gold, rose, a deep rim.
    // Nothing here is brighter than paper, so the sphere keeps its shape however big it is.
    vec3 heart = vec3(1.0, 0.99, 0.93), gold = vec3(1.0, 0.86, 0.62), rose = vec3(1.0, 0.52, 0.78), deep = vec3(0.62, 0.2, 0.62);
    float f = facing + (cell - 0.5) * 0.16;
    vec3 col = mix(deep, rose, smoothstep(0.2, 0.23, f));
    col = mix(col, gold, smoothstep(0.46, 0.49, f));
    col = mix(col, heart, smoothstep(0.76, 0.79, f));
    float limb = 1.0 - facing;
    // A crackling edge: a thin bright rim that flickers along its length.
    float crack = n(vec2(a * 9.0 + uTime * 6.0, vP.y * 14.0 - uTime * 3.0));
    col += vec3(0.5, 0.3, 0.45) * smoothstep(0.86, 1.0, limb) * smoothstep(0.35, 0.8, crack);
    gl_FragColor = vec4(col * uFade, 1.0);
  }`;

let rayTex: THREE.Texture | null = null;
/** A wide soft glow with many fine rays, for the light round the sphere. */
function rayTexture() {
  if (rayTex) return rayTex;
  const c = document.createElement('canvas');
  c.width = c.height = 512;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(256, 256, 60, 256, 256, 256);
  grd.addColorStop(0, 'rgba(255,255,255,0.0)');
  grd.addColorStop(0.28, 'rgba(255,255,255,0.5)');
  grd.addColorStop(0.5, 'rgba(255,255,255,0.14)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 512, 512);
  g.globalCompositeOperation = 'lighter';
  let s = 11;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 220; i++) {
    const a = rnd() * Math.PI * 2, r0 = 130 + rnd() * 16, r1 = 170 + rnd() * 86;
    const lg = g.createLinearGradient(256 + Math.cos(a) * r0, 256 + Math.sin(a) * r0, 256 + Math.cos(a) * r1, 256 + Math.sin(a) * r1);
    lg.addColorStop(0, `rgba(255,255,255,${0.12 + rnd() * 0.3})`);
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    g.strokeStyle = lg;
    g.lineWidth = 0.7 + rnd() * 1.6;
    g.beginPath();
    g.moveTo(256 + Math.cos(a) * r0, 256 + Math.sin(a) * r0);
    g.lineTo(256 + Math.cos(a) * r1, 256 + Math.sin(a) * r1);
    g.stroke();
  }
  rayTex = new THREE.CanvasTexture(c);
  return rayTex;
}

interface Flight {
  from: THREE.Vector3;
  to: THREE.Vector3;
  t: number;
  power: number;
  radius: number;
  trail: number;
}

export class GatheringStar implements Spell {
  readonly id = 'star';
  readonly name = 'Spirit Bomb';
  readonly color = '#ffb0e0';
  readonly color2 = '#fff4c8';
  readonly gesture = 'pinkySide';
  readonly style = 'charge';
  readonly chargeTime = 4;
  readonly hint = { hand: 'Raise both hands and hold them up while the light gathers; push both hands toward the screen to throw', mouse: 'Hold for four seconds while the light gathers, let go to throw', ready: 'Raise both hands above your head' };
  private sphere: THREE.Mesh | null = null;
  private halo!: THREE.Sprite;
  private mat!: THREE.ShaderMaterial;
  private stopGather: ((fade?: number) => void) | null = null;
  private level = 0;
  private gathering = false;
  private pos = new THREE.Vector3();
  private flight: Flight | null = null;
  private cool = 0;
  private time = 0;
  private waves: Shockwave[] = [];
  private afterglow = 0;
  private afterAt = new THREE.Vector3();

  cooldownLeft() {
    return this.cool;
  }

  areaRadius(power: number) {
    return 15 + 7 * power;
  }

  warmUp(ctx: SpellContext) {
    if (this.sphere) return [];
    this.mat = new THREE.ShaderMaterial({
      fog: false,
      uniforms: { uTime: { value: 0 }, uFade: { value: 1 } },
      vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; varying vec3 vP; void main() { vP = position; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: STAR_FRAG,
    });
    this.sphere = new THREE.Mesh(new THREE.SphereGeometry(1, 36, 24), this.mat);
    this.sphere.userData.noAO = true;
    this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: rayTexture(), color: new THREE.Color(0.11, 0.08, 0.11), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true }));
    for (const o of [this.sphere, this.halo]) {
      o.frustumCulled = false;
      o.renderOrder = 10;
    }
    ctx.scene.add(this.sphere, this.halo);
    this.sphere.scale.setScalar(0.01);
    return [];
  }

  private place(r: number) {
    this.sphere!.visible = true;
    this.halo.visible = true;
    this.sphere!.position.copy(this.pos);
    this.sphere!.scale.setScalar(r * (1 + 0.03 * Math.sin(this.time * 9)));
    this.halo.position.copy(this.pos);
    this.halo.scale.setScalar(r * 3.0);
    this.halo.material.rotation = this.time * 0.08;
    this.mat.uniforms.uTime.value = this.time;
  }

  /** Where the sphere is, and whether it is on show (for the tests). */
  get place3() {
    return this.sphere?.visible ? this.pos : null;
  }

  private holdPoint(ctx: SpellContext, aim: Aim, r: number, level: number) {
    return starHoldPoint({ player: ctx.player.pos, eye: aim.eye, aimDir: aim.dir, mid: ctx.handsMid, rayDir: (ndc) => ctx.rayDir(ndc), radius: r, level });
  }

  /** The sphere growing above and ahead of the caster, and the valley's light streaming in. */
  charging(ctx: SpellContext, aim: Aim, level: number, dt: number) {
    if (!this.sphere) this.warmUp(ctx);
    if (this.flight || this.cool > 0) return;
    if (!this.gathering) {
      this.gathering = true;
      this.stopGather = ctx.sfx.starGather();
    }
    this.level = level;
    const r = starRadius(level);
    // High enough to clear the caster's head, far enough ahead to be seen without looking up.
    const want = this.holdPoint(ctx, aim, r, level);
    if (level < 0.02) this.pos.copy(want);
    else this.pos.lerp(want, Math.min(1, dt * 5));
    this.place(r);
    // Motes from far away, timed to arrive: more of them, from further, as it grows.
    const n = Math.round((2 + 5 * level) * Math.min(2, dt * 60));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, d = 40 + Math.random() * (60 + 110 * level);
      const x = this.pos.x + Math.cos(a) * d, z = this.pos.z + Math.sin(a) * d;
      const p = new THREE.Vector3(x, ctx.groundHeight(x, z) + Math.random() * 6, z);
      const life = 1.0 + Math.random() * 0.7;
      const c = MOTES[Math.floor(Math.random() * MOTES.length)];
      // Lifetimes are scattered by the particle system, so aim a little short of the centre.
      ctx.fx.sparks.emit({ count: 1, pos: p, spread: 0.5, vel: this.pos.clone().sub(p).divideScalar(life), color: c, color2: '#ffffff', intensity: 3.4, size: 0.4 + level * 0.4, life, speed: 0, drag: 0 });
    }
    // The world dims so the star is the light in it.
    ctx.mood('star', 0.25 + 0.75 * level, this.pos);
    // It lights the whole scene under it.
    ctx.light(this.pos, '#fff0f8', 20 + 70 * level, 120 + 120 * level);
    ctx.viewLift(VIEW_LIFT * Math.min(1, level * 3));
    ctx.addShake(dt * 0.55 * level);
  }

  chargeCancel(ctx: SpellContext) {
    if (!this.gathering) return;
    this.gathering = false;
    this.stopGather?.(0.3);
    this.stopGather = null;
    if (this.flight) return;
    // Let go too early: the light scatters back where it came from.
    ctx.fx.sparks.emit({ count: 60 + Math.round(this.level * 160), pos: this.pos, spread: starRadius(this.level), color: '#fff4c8', color2: '#ffb0e0', intensity: 3.4, size: 0.3, life: 1.2, speed: 16, drag: 1.2 });
    this.hide();
  }

  private hide() {
    if (!this.sphere) return;
    this.sphere.visible = false;
    this.halo.visible = false;
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (!this.sphere) this.warmUp(ctx);
    if (this.flight || this.cool > 0) return;
    this.gathering = false;
    this.stopGather = null; // the gather sound runs out by itself under the throw
    const r = starRadius(power);
    // A click with no hold still has a (small) star to throw: it forms where it would hang.
    if (this.level < 0.02) this.pos.copy(this.holdPoint(ctx, aim, r, 0));
    this.flight = { from: this.pos.clone(), to: aim.ground.clone(), t: 0, power, radius: r, trail: 0 };
    this.level = 0;
    this.cool = STAR_COOLDOWN;
    ctx.sfx.starThrow(this.pos);
    ctx.fovKick(0.4);
    ctx.stats.stars++;
  }

  update(ctx: SpellContext, dt: number) {
    this.time += dt;
    this.cool = Math.max(0, this.cool - dt);
    for (let i = this.waves.length - 1; i >= 0; i--) {
      if (!this.waves[i].update(dt)) {
        ctx.scene.remove(this.waves[i].mesh);
        this.waves[i].dispose();
        this.waves.splice(i, 1);
      }
    }
    if (this.afterglow > 0) {
      this.afterglow -= dt;
      ctx.mood('star', Math.min(1, this.afterglow / 1.2), this.afterAt);
    }
    const f = this.flight;
    if (!f || !this.sphere) return;
    f.t += dt;
    const k = Math.min(1, f.t / FLIGHT);
    // It hangs for a beat, then falls faster and faster.
    const e = k * k * (0.4 + 0.6 * k);
    const last = this.pos.clone();
    this.pos.lerpVectors(f.from, f.to, e);
    this.pos.y += Math.sin(k * Math.PI) * 3 * (1 - k);
    this.place(f.radius);
    ctx.mood('star', 1, this.pos);
    ctx.light(this.pos, '#fff0f8', 90, 240);
    ctx.viewLift(0.3 * (1 - k));
    ctx.addShake(dt * 0.9, this.pos, 120);
    // A tail of rose fire.
    f.trail += this.pos.distanceTo(last);
    while (f.trail >= 3) {
      f.trail -= 3;
      ctx.vol.emit({ count: 1, pos: last, spread: f.radius * 1.2, speed: 2, size: Math.min(4, f.radius * 0.3), grow: 0.8, life: 1.8, heat: 1.3, cool: 1.1, drag: 1.2, fadeAt: 0.4, color: '#7a6470', palette: PALETTE.star });
    }
    ctx.fx.sparks.emit({ count: 8, pos: this.pos, spread: f.radius * 2, color: '#fff4c8', color2: '#ffb0e0', intensity: 3.6, size: 0.24, life: 1.1, speed: 6, gravity: 2 });
    if (k >= 1) this.land(ctx, f);
  }

  private land(ctx: SpellContext, f: Flight) {
    this.flight = null;
    this.hide();
    const at = f.to.clone();
    at.y += 0.8;
    const R = this.areaRadius(f.power);
    const visual = starBlast(f.power);
    ctx.sfx.starImpact(at);
    blast(ctx, at, { radius: R, damage: 180 + 120 * f.power, force: 34, burn: R * 1.1, scale: 2.6, ejecta: 24, sound: false, visual, linger: 16 });
    // On top of the fire: a rose-white heart, a second wave, and a sky full of falling light.
    fireburst(ctx, new THREE.Vector3(at.x, at.y + visual * 0.25, at.z), visual * 0.5, { palette: PALETTE.star, smoke: '#7a6470' });
    for (const [r, c, life] of [[visual * 3.4, new THREE.Color(2.4, 1.0, 1.8), 0.9], [visual * 2.2, new THREE.Color(2.6, 2.2, 1.4), 0.55]] as const) {
      const sw = new Shockwave(at, r, c, life);
      this.waves.push(sw);
      ctx.scene.add(sw.mesh);
    }
    ctx.fx.sparks.emit({ count: 320, pos: at, spread: 3, color: '#fff4c8', color2: '#ffb0e0', intensity: 3.8, size: 0.22, life: 3.6, speed: 38, gravity: 6, drag: 0.7 });
    ctx.post.flashColor(0.16, 0.13, 0.15);
    ctx.impact(at, 1.7, [1, 0.8, 0.9]);
    ctx.addShake(1, at, 260);
    ctx.fovKick(0.55);
    this.afterglow = 2.4;
    this.afterAt.copy(at);
  }

  reset(ctx: SpellContext) {
    this.flight = null;
    this.gathering = false;
    this.level = 0;
    this.cool = 0;
    this.afterglow = 0;
    this.stopGather?.(0.1);
    this.stopGather = null;
    this.hide();
    for (const w of this.waves) {
      ctx.scene.remove(w.mesh);
      w.dispose();
    }
    this.waves = [];
  }
}

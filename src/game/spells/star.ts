// Spirit Bomb: hold, and motes of light stream in from all over the valley for four
// seconds into a growing sphere that hangs above and ahead of the caster, who is lifted
// off the ground as it grows; a great circle of runes draws itself on the ground where it
// will land. Let go and it is thrown into the circle: the biggest blast in the game. The
// caster floats back down, and the spell then needs a long rest.

import * as THREE from 'three';
import { spellRibbons } from './ribbons';
import { Levitation } from '../levitate';
import { runeCircleMaterial } from '../runes';
import { PALETTE } from '../volume';
import { blast, fireburst } from './explosion';
import type { Aim, Spell, SpellContext } from './types';
import { aftermath } from './aftermath';

const RING_ROSE = new THREE.Color(1.49, 0.62, 1.12);
const RING_GOLD = new THREE.Color(1.61, 1.36, 0.87);

export const STAR_COOLDOWN = 14;
/** It leaves slowly: seconds from the hands to the ground. */
const FLIGHT = 2.4;
/** Where the sphere hangs while it gathers: this far ahead of the caster and this high (plus most of its radius). */
const HOLD_AHEAD = 30;
const HOLD_UP = 17;
/** Webcam: the sphere's centre is drawn this far (screen NDC) above the point between the palms, and no higher than HANDS_TOP. */
const OVER_HANDS = 0.3;
const HANDS_TOP = 0.7;
/** How far the view tips up to show the sphere while the caster is still on the ground (radians) ... */
const VIEW_LIFT = 0.36;
/** ... and how far down, once aloft, to show the ground and the circle on it. */
const VIEW_DOWN = 0.3;
/** Seconds the caster stays up after the blast, to watch it, before floating down. */
const WATCH = 0.9;
/** The dome of the blast: seconds to full size, and its size in blast radii. */
const DOME_LIFE = 1.1;
const DOME_REACH = 1.5;
/** The scorched ground it leaves: seconds its rim and cracks glow, and seconds until it has faded away. */
const SCORCH_HOT = 10;
const SCORCH_LIFE = 34;
/** Squares along each side of the rune circle's mesh (it is laid over the terrain). */
const CIRCLE_GRID = 20;

/** How far the view is tipped (radians, up positive) for a charge of `level` with the caster `share` of the way up. */
export function starViewTip(level: number, share: number) {
  const k = Math.min(1, Math.max(0, share));
  return VIEW_LIFT * Math.min(1, Math.max(0, level) * 3) * (1 - k) - VIEW_DOWN * k;
}

/** Radius of the blast's damage, and of the circle on the ground that shows it (m). */
export function starArea(power: number) {
  return 16 + 8 * Math.min(1, Math.max(0, power));
}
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
  /** Where the caster stands, or stood before being lifted (feet). */
  player: THREE.Vector3;
  eye: THREE.Vector3;
  /** Unit direction of the aim (the reticle). */
  aimDir: THREE.Vector3;
  /** Screen point (NDC) half way between the two tracked palms; null with the mouse. */
  mid: { x: number; y: number } | null;
  /** Direction from the eye through a screen point (NDC), for the view as it is without the tip-up. */
  rayDir(ndc: THREE.Vector2): THREE.Vector3;
  radius: number;
  /** How far the view is tipped up while the star gathers (radians; see starViewTip). */
  tip: number;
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
  // The view is tipped while the star gathers (viewLift) and the hands are drawn in that
  // tipped view: tip the ray the same way, so the sphere is over the hands as seen.
  const ahead = h.rayDir(new THREE.Vector2(0, 0));
  const right = new THREE.Vector3(-ahead.z, 0, ahead.x).normalize();
  dir.applyAxisAngle(right, h.tip);
  const at = h.eye.clone().addScaledVector(dir, HOLD_AHEAD / Math.max(0.5, Math.hypot(dir.x, dir.z)));
  // Never into the ground, and never far overhead (measured from the eye: the caster may be aloft).
  at.y = THREE.MathUtils.clamp(at.y, h.player.y + 3 + h.radius, h.eye.y + high + 6);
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
    // Drawn in flat bands like a cel: a small cream heart, pale gold, rose, a deep rim.
    // Nothing here is brighter than paper, so the sphere keeps its shape however big it is.
    vec3 heart = vec3(1.0, 0.96, 0.8), gold = vec3(1.0, 0.86, 0.62), rose = vec3(1.0, 0.52, 0.78), deep = vec3(0.62, 0.2, 0.62);
    float f = facing + (cell - 0.5) * 0.16;
    vec3 col = mix(deep, rose, smoothstep(0.2, 0.23, f));
    col = mix(col, gold, smoothstep(0.46, 0.49, f));
    // The heart is small and cream: a wide white one made the whole star read as a white disc.
    col = mix(col, heart, smoothstep(0.9, 0.93, f));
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
  private corona!: ReturnType<typeof spellRibbons>;
  private mat!: THREE.ShaderMaterial;
  private stopGather: ((fade?: number) => void) | null = null;
  private level = 0;
  private gathering = false;
  private pos = new THREE.Vector3();
  private flight: Flight | null = null;
  private cool = 0;
  private time = 0;
  private afterglow = 0;
  private afterAt = new THREE.Vector3();
  /** The caster's rise and descent. */
  readonly lev = new Levitation();
  /** Metres the caster was last held at (to find where they stood). */
  private liftedBy = 0;
  private watch = 0;
  private circle!: THREE.Mesh;
  private circleMat!: THREE.ShaderMaterial;
  private circleAt = new THREE.Vector3(1e9, 0, 0);
  private circleR = 0;
  private circleFade = 0;
  private scorch!: THREE.Mesh;
  private scorchMat!: THREE.ShaderMaterial;
  private scorchT = -1;
  private dome!: THREE.Mesh;
  private domeMat!: THREE.ShaderMaterial;
  private domeT = -1;
  private domeR = 1;

  cooldownLeft() {
    return this.cool;
  }

  areaRadius(power: number) {
    return starArea(power);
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
    // Solar prominences rise out of the surface and dip back into it. Three unequal
    // arches give the silhouette a direction as the star rotates and falls.
    this.corona = spellRibbons(3, 48, '#ff739f', (strand, u) => {
      const a = strand * 2.15 + u * (1.45 + strand * 0.14);
      const arch = Math.sin(Math.PI * u);
      const r = 0.87 + arch * (0.42 + strand * 0.05);
      const latitude = 0.14 * Math.sin(a * 2.0) + (strand - 1) * 0.31 + arch * 0.24;
      const edge = (radius: number): [number, number, number] => [
        radius * Math.cos(latitude) * Math.cos(a), radius * Math.sin(latitude), radius * Math.cos(latitude) * Math.sin(a),
      ];
      return [edge(r - 0.065 * arch), edge(r)];
    });
    this.sphere.add(this.corona);
    this.halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: rayTexture(), color: new THREE.Color(0.11, 0.08, 0.11), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true }));
    for (const o of [this.sphere, this.halo]) {
      o.frustumCulled = false;
      o.renderOrder = 10;
    }
    // The circle of runes on the ground: a grid laid over the terrain, so it follows the hills.
    const cg = new THREE.PlaneGeometry(2, 2, CIRCLE_GRID, CIRCLE_GRID);
    cg.rotateX(-Math.PI / 2);
    this.circleMat = runeCircleMaterial(new THREE.Color(2.3, 1.55, 0.3), 23, 8);
    this.circleMat.polygonOffset = true;
    this.circleMat.polygonOffsetFactor = -4;
    this.circle = new THREE.Mesh(cg, this.circleMat);
    this.circle.renderOrder = 4;
    // The scorched ground left behind: charred earth with a burning rim and glowing cracks that cool.
    this.scorchMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      fog: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      uniforms: { uHeat: { value: 0 }, uFade: { value: 0 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uHeat, uFade, uTime; varying vec2 vUv;
        float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float a = atan(p.y, p.x);
          // A ragged edge, as fire leaves.
          float r = length(p) + (n(vec2(a * 3.0, 1.7)) - 0.5) * 0.16 + (n(p * 9.0) - 0.5) * 0.06;
          float char = smoothstep(0.95, 0.8, r);
          if (char <= 0.0) discard;
          float tone = n(p * 5.0) * 0.5 + n(p * 17.0) * 0.5;
          vec3 col = mix(vec3(0.05, 0.04, 0.035), vec3(0.16, 0.13, 0.11), tone * smoothstep(0.2, 0.9, r));
          // The rim burns; cracks glow in the middle; both flicker and cool.
          float rim = smoothstep(0.62, 0.84, r) * smoothstep(0.95, 0.84, r);
          float cracks = smoothstep(0.05, 0.0, abs(n(p * 6.0 + 3.0) - 0.5)) * smoothstep(0.75, 0.2, r);
          float flick = 0.75 + 0.25 * n(vec2(a * 14.0 + uTime * 3.0, uTime * 2.0));
          vec3 ember = mix(vec3(1.0, 0.28, 0.04), vec3(1.0, 0.72, 0.25), uHeat) * (rim * flick + cracks * 0.8) * uHeat;
          gl_FragColor = vec4(col + ember, char * 0.9 * uFade);
        }`,
    });
    const sg = new THREE.PlaneGeometry(2, 2, CIRCLE_GRID, CIRCLE_GRID);
    sg.rotateX(-Math.PI / 2);
    this.scorch = new THREE.Mesh(sg, this.scorchMat);
    this.scorch.renderOrder = 3;
    this.scorch.frustumCulled = false;
    ctx.scene.add(this.scorch);
    // The dome of the blast: a thin shell, brightest at its edge and near the ground.
    this.domeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
      uniforms: { uFade: { value: 0 }, uAge: { value: 0 } },
      vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; varying float vH; void main() { vH = position.y; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `
        uniform float uFade, uAge; varying vec3 vN; varying vec3 vV; varying float vH;
        void main() {
          float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
          float edge = smoothstep(0.35, 1.0, rim);
          float foot = smoothstep(0.3, 0.0, vH);
          vec3 col = mix(vec3(1.0, 0.72, 0.5), vec3(1.0, 0.95, 0.85), edge);
          // A rose compression front climbs the shell after the ground wave.
          float front = 1.0 - smoothstep(0.012, 0.07, abs(vH - uAge * 1.32));
          col = mix(col, vec3(1.7, 0.50, 0.85), front * 0.85);
          gl_FragColor = vec4(col, (0.06 + 0.47 * edge + 0.23 * foot + 0.67 * front) * uFade);
        }`,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 40, 14, 0, Math.PI * 2, 0, Math.PI / 2), this.domeMat);
    this.dome.renderOrder = 8;
    // The circle, the dome and the scorch stay on show (their fade is 0) until the reset that
    // follows the warm-up: the renderer only compiles what is visible, and hidden here they
    // were compiled in the middle of the first blast.
    for (const o of [this.circle, this.dome]) o.frustumCulled = false;
    ctx.scene.add(this.sphere, this.halo, this.circle, this.dome);
    this.sphere.scale.setScalar(0.01);
    return [];
  }

  /** Built outside the game's warm-up (no reset follows): hide what that reset would hide. */
  private build(ctx: SpellContext) {
    this.warmUp(ctx);
    this.circle.visible = this.dome.visible = this.scorch.visible = false;
  }

  private place(r: number) {
    this.sphere!.visible = true;
    this.halo.visible = true;
    this.sphere!.position.copy(this.pos);
    this.sphere!.scale.setScalar(r * (1 + 0.03 * Math.sin(this.time * 9)));
    this.halo.position.copy(this.pos);
    this.halo.scale.setScalar(r * 3.0);
    this.halo.material.rotation = this.time * 0.08;
    this.corona.rotation.set(0.35, this.time * 0.7, -0.43);
    this.corona.material.uniforms.uTime.value = this.time;
    this.mat.uniforms.uTime.value = this.time;
  }

  /** Where the sphere is, and whether it is on show (for the tests). */
  get place3() {
    return this.sphere?.visible ? this.pos : null;
  }

  private holdPoint(ctx: SpellContext, aim: Aim, r: number) {
    // Measured from where the caster stood: the sphere does not climb as they are lifted, so
    // from up there it is level with the eye and the ground shows below it.
    const stood = ctx.player.pos.clone();
    stood.y -= this.liftedBy;
    return starHoldPoint({ player: stood, eye: aim.eye, aimDir: aim.dir, mid: ctx.handsMid, rayDir: (ndc) => ctx.rayDir(ndc), radius: r, tip: ctx.viewTip });
  }

  /** Lays the circle of runes over the ground at `at`, `radius` metres wide. */
  private layCircle(ctx: SpellContext, at: THREE.Vector3, radius: number) {
    if (Math.hypot(at.x - this.circleAt.x, at.z - this.circleAt.z) < 0.25 && Math.abs(radius - this.circleR) < 0.1) return;
    this.circleAt.copy(at);
    this.circleR = radius;
    this.drape(ctx, this.circle, at, radius, 0.35);
  }

  /** Fits a grid mesh to the terrain round `at`: `radius` metres to each side, `up` metres above the ground. */
  private drape(ctx: SpellContext, mesh: THREE.Mesh, at: THREE.Vector3, radius: number, up: number) {
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const n = CIRCLE_GRID + 1;
    for (let i = 0; i < n * n; i++) {
      const x = at.x + ((i % n) / CIRCLE_GRID - 0.5) * 2 * radius, z = at.z + (Math.floor(i / n) / CIRCLE_GRID - 0.5) * 2 * radius;
      pos.setXYZ(i, x, ctx.groundHeight(x, z) + up, z);
    }
    pos.needsUpdate = true;
  }

  /** The sphere growing above and ahead of the caster, and the valley's light streaming in. */
  charging(ctx: SpellContext, aim: Aim, level: number, dt: number) {
    if (!this.sphere) this.build(ctx);
    // Another spell (Almighty Push) holds the caster in the air: two lifts would fight.
    if (!this.lev.active && ctx.player.hovering) return;
    if (this.flight || this.cool > 0) return;
    if (!this.gathering) {
      this.gathering = true;
      this.stopGather = ctx.sfx.starGather();
    }
    this.level = level;
    const r = starRadius(level);
    // High enough to clear the caster's head, far enough ahead to be seen without looking up.
    const want = this.holdPoint(ctx, aim, r);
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
    ctx.addShake(dt * 0.55 * level);
    // The circle draws itself where the sphere will land, and brightens as the light gathers.
    this.layCircle(ctx, aim.ground, starArea(level));
    this.circle.visible = true;
    this.circleFade = 0.3 + 0.7 * level;
    this.circleMat.uniforms.uReveal.value = Math.min(1, level * 2.4);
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
    if (!this.sphere) this.build(ctx);
    if (this.flight || this.cool > 0) return;
    this.gathering = false;
    this.stopGather = null; // the gather sound runs out by itself under the throw
    const r = starRadius(power);
    // A click with no hold still has a (small) star to throw: it forms where it would hang.
    if (this.level < 0.02) this.pos.copy(this.holdPoint(ctx, aim, r));
    this.flight = { from: this.pos.clone(), to: aim.ground.clone(), t: 0, power, radius: r, trail: 0 };
    // The circle stays where the sphere is going, complete and at full strength.
    this.layCircle(ctx, aim.ground, starArea(power));
    this.circle.visible = true;
    this.circleFade = 1;
    this.circleMat.uniforms.uReveal.value = 1;
    this.level = 0;
    this.cool = STAR_COOLDOWN;
    ctx.sfx.starThrow(this.pos);
    ctx.fovKick(0.4);
    ctx.stats.stars++;
  }

  update(ctx: SpellContext, dt: number) {
    this.time += dt;
    this.cool = Math.max(0, this.cool - dt);
    if (this.afterglow > 0) {
      this.afterglow -= dt;
      ctx.mood('star', Math.min(1, this.afterglow / 1.2), this.afterAt);
    }
    if (!this.sphere) return;
    // The caster: up while the light gathers, the sphere flies and the blast is watched, then down.
    this.watch = Math.max(0, this.watch - dt);
    if (ctx.player.dead) this.lev.reset();
    const wasUp = this.lev.active;
    this.liftedBy = this.lev.update(dt, !ctx.player.dead && (this.gathering || !!this.flight || this.watch > 0));
    if (this.lev.active) ctx.player.hover(this.liftedBy);
    else if (wasUp) {
      this.liftedBy = 0;
      ctx.player.hover(null);
    }
    if (this.gathering || this.lev.active) ctx.viewLift(starViewTip(this.gathering ? this.level : this.flight ? 1 : 0, this.lev.share));
    // The circle: turning while it is there, fading once the sphere has landed (or the light was let go).
    if (this.circle.visible) {
      if (!this.gathering && !this.flight) this.circleFade -= dt * 2.2;
      this.circleMat.uniforms.uFade.value = Math.max(0, this.circleFade);
      this.circleMat.uniforms.uSpin.value = this.time * 0.25;
      if (this.circleFade <= 0) this.circle.visible = false;
    }
    if (this.scorchT >= 0) {
      this.scorchT += dt;
      this.scorchMat.uniforms.uTime.value = this.time;
      this.scorchMat.uniforms.uHeat.value = Math.max(0, 1 - this.scorchT / SCORCH_HOT);
      this.scorchMat.uniforms.uFade.value = Math.min(1, this.scorchT * 2.5) * (1 - THREE.MathUtils.smoothstep(this.scorchT, SCORCH_LIFE - 8, SCORCH_LIFE));
      if (this.scorchT >= SCORCH_LIFE) {
        this.scorchT = -1;
        this.scorch.visible = false;
      }
    }
    if (this.domeT >= 0) {
      this.domeT += dt / DOME_LIFE;
      const k = Math.min(1, this.domeT);
      this.dome.scale.setScalar(this.domeR * DOME_REACH * (1 - Math.pow(1 - k, 3)));
      this.domeMat.uniforms.uAge.value = k;
      this.domeMat.uniforms.uFade.value = Math.pow(1 - k, 1.5);
      if (k >= 1) {
        this.domeT = -1;
        this.dome.visible = false;
      }
    }
    const f = this.flight;
    if (!f) return;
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
    blast(ctx, at, { radius: R, damage: 180 + 120 * f.power, force: 34, burn: R * 1.1, scale: 2.6, ejecta: 40, sound: false, visual, linger: 16 });
    // The dome of the blast races out over the whole circle.
    this.dome.position.set(at.x, ctx.groundHeight(at.x, at.z), at.z);
    this.dome.visible = true;
    this.domeT = 0;
    this.domeR = R;
    // The ground is left charred, its rim burning.
    this.drape(ctx, this.scorch, at, R * 0.95, 0.12);
    this.scorch.visible = true;
    this.scorchT = 0;
    // A ring of burning ground round the crater, and rock thrown out of it.
    const ring = 12;
    for (let i = 0; i < ring; i++) {
      const a = (i / ring) * Math.PI * 2 + 0.3;
      ctx.grass.burn(at.x + Math.cos(a) * R * 0.85, at.z + Math.sin(a) * R * 0.85, 4.5);
      const sp = 9 + Math.random() * 10, x = at.x + Math.cos(a) * R * 0.3, z = at.z + Math.sin(a) * R * 0.3;
      ctx.debris.spawn(new THREE.Vector3(x, ctx.groundHeight(x, z) + 0.5, z), new THREE.Vector3(Math.cos(a) * sp, 9 + Math.random() * 9, Math.sin(a) * sp), 0.3 + Math.random() * 0.35, i % 2 ? '#5d5248' : '#3a322c', 6 + Math.random() * 3);
    }
    this.watch = WATCH;
    // On top of the fire: a rose-white heart, a second wave, and a sky full of falling light.
    fireburst(ctx, new THREE.Vector3(at.x, at.y + visual * 0.25, at.z), visual * 0.5, { palette: PALETTE.star, smoke: '#7a6470' });
    aftermath.ring(ctx, at, visual * 3.4, RING_ROSE, 0.9);
    aftermath.ring(ctx, at, visual * 2.2, RING_GOLD, 0.55);
    ctx.fx.sparks.emit({ count: 320, pos: at, spread: 3, color: '#fff4c8', color2: '#ffb0e0', intensity: 3.8, size: 0.22, life: 3.6, speed: 38, gravity: 6, drag: 0.7 });
    ctx.post.flashColor(0.26, 0.2, 0.17);
    ctx.post.kick(0.8);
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
    this.lev.reset();
    this.liftedBy = 0;
    this.watch = 0;
    ctx.player.hover(null);
    this.domeT = -1;
    this.circleFade = 0;
    this.scorchT = -1;
    if (this.sphere) this.circle.visible = this.dome.visible = this.scorch.visible = false;
  }
}

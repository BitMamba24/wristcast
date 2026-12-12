// Almighty Push: hold, and the caster rises high over the valley while the colour and the
// sound drain out of it and a ring on the ground shows how far the push will reach. Let
// go: one held breath, a flash, and a wave of force leaves in every direction. Its front
// crosses the ground in about two seconds and takes everything with it as it passes:
// buildings come off the ground block by block and are thrown toward the edge, trees go
// down pointing away, the giant is knocked back. What is left is a circle of bare earth
// with the wreckage round its rim. The caster hangs to watch, then floats down.
//
// The numbers (reach, front, order of the release, who may lift the caster) are in
// pushWave.ts; this file is what the player sees and what breaks.

import * as THREE from 'three';
import type { Piece } from '../destructibles';
import { WATER_LEVEL } from '../world/heightmap';
import {
  frontRadius, frontSpeed, pushCastable, pushFalloff, PushHover, pushRadius, pushRingRadius, pushTravel, releasePhase, Sweep,
  PUSH_COOLDOWN, PUSH_MIN_CHARGE, PUSH_STILL, PUSH_WATCH, type PushPhase,
} from './pushWave';
import type { Aim, Spell, SpellContext, SpellTarget } from './types';

/** How far the view tips down once the caster is up (radians): the valley fills the picture, the horizon stays in it. */
const VIEW_DOWN = 0.46;
/** Segments round each ring (the ring on the ground, the front, the wall of dust). */
const SEG = 192;
/** Loose rubble and broken trees within this many metres behind the front are carried along by it. */
const CARRY_BAND = 16;
/** The bare earth it leaves: metres between its points (the far terrain's own spacing), points per side, seconds it stays, seconds it fades over. */
const EARTH_CELL = 4;
const EARTH_SIDE = 63;
const EARTH_LIFE = 55;
const EARTH_FADE = 14;
/** Seconds the dust hangs over the rim after the wave has stopped. */
const LINGER = 8;
/** Grass is scoured in rings of round stamps as the front passes: metres between rings, radius of a stamp. */
const STAMP_STEP = 8;
const STAMP_R = 7;
/** The giant: damage under the caster at the smallest and at the full push. */
const DAMAGE = [420, 760];

const COS = new Float32Array(SEG + 1);
const SIN = new Float32Array(SEG + 1);
for (let i = 0; i <= SEG; i++) {
  COS[i] = Math.cos((i / SEG) * Math.PI * 2);
  SIN[i] = Math.sin((i / SEG) * Math.PI * 2);
}

type Ground = (x: number, z: number) => number;
const smooth = (k: number) => {
  const c = Math.min(1, Math.max(0, k));
  return c * c * (3 - 2 * c);
};

const NOISE = /* glsl */ `
  float ph(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float pn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(ph(i), ph(i + vec2(1, 0)), f.x), mix(ph(i + vec2(0, 1)), ph(i + vec2(1, 1)), f.x), f.y); }`;
const STRIP_VERT = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

/** A closed strip of two rows round the caster, laid over the terrain afresh as its radius changes. */
class Strip {
  readonly mesh: THREE.Mesh;
  private pos: THREE.BufferAttribute;

  constructor(readonly mat: THREE.ShaderMaterial, order: number) {
    const geo = new THREE.BufferGeometry();
    this.pos = new THREE.BufferAttribute(new Float32Array((SEG + 1) * 6), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.pos);
    const uv = new Float32Array((SEG + 1) * 4);
    const idx: number[] = [];
    for (let i = 0; i <= SEG; i++) {
      uv.set([i / SEG, 0, i / SEG, 1], i * 4);
      if (i < SEG) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = order;
    this.mesh.userData.noAO = true;
  }

  /** A band lying on the ground from `r0` to `r1` metres out, `up` metres above it. */
  lay(ground: Ground, cx: number, cz: number, r0: number, r1: number, up: number) {
    const p = this.pos;
    for (let i = 0; i <= SEG; i++) {
      const x0 = cx + COS[i] * r0, z0 = cz + SIN[i] * r0, x1 = cx + COS[i] * r1, z1 = cz + SIN[i] * r1;
      p.setXYZ(i * 2, x0, ground(x0, z0) + up, z0);
      p.setXYZ(i * 2 + 1, x1, ground(x1, z1) + up, z1);
    }
    p.needsUpdate = true;
  }

  /** A wall standing on the ground `r` metres out, `height` tall, its top leaning `lean` metres back toward the centre. */
  stand(ground: Ground, cx: number, cz: number, r: number, height: number, lean: number) {
    const p = this.pos;
    const rt = Math.max(0, r - lean);
    for (let i = 0; i <= SEG; i++) {
      const x0 = cx + COS[i] * r, z0 = cz + SIN[i] * r;
      const y = ground(x0, z0);
      p.setXYZ(i * 2, x0, y - 1.5, z0);
      p.setXYZ(i * 2 + 1, cx + COS[i] * rt, y + height, cz + SIN[i] * rt);
    }
    p.needsUpdate = true;
  }
}

/** The ring on the ground under the caster while the charge builds: how far the push will reach. */
function ringMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6,
    uniforms: { uTime: { value: 0 }, uFade: { value: 0 }, uReady: { value: 0 }, uLevel: { value: 0 } },
    vertexShader: STRIP_VERT,
    fragmentShader: /* glsl */ `
      uniform float uTime, uFade, uReady, uLevel; varying vec2 vUv;
      void main() {
        float y = vUv.y;
        // Marks that turn slowly: far apart while the charge is too small, closing up into a line once it is enough.
        float dash = step(mix(0.5, 0.0, uReady), fract(vUv.x * 60.0 - uTime * 0.06));
        float line = smoothstep(0.78, 0.83, y) * smoothstep(1.0, 0.96, y) * dash;
        float inner = smoothstep(0.34, 0.38, y) * smoothstep(0.52, 0.48, y) * step(0.5, fract(vUv.x * 120.0 + uTime * 0.04)) * uReady;
        // Light lying on the ground just inside the line.
        float wash = y * y * (0.10 + 0.16 * uLevel);
        vec3 col = vec3(1.15, 1.2, 1.38) * (0.8 + 1.1 * uLevel);
        gl_FragColor = vec4(col, (line + inner * 0.6 + wash) * uFade);
      }`,
  });
}

/** The front on the ground: a hard white line with the pressure trailing behind it. */
function frontMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    polygonOffset: true, polygonOffsetFactor: -5, polygonOffsetUnits: -5,
    uniforms: { uTime: { value: 0 }, uFade: { value: 0 } },
    vertexShader: STRIP_VERT,
    fragmentShader: /* glsl */ `
      uniform float uTime, uFade; varying vec2 vUv;
      ${NOISE}
      void main() {
        float y = vUv.y;
        float edge = smoothstep(0.84, 0.88, y) * smoothstep(1.0, 0.95, y);
        // Streaks pointing back the way it came.
        float streak = pn(vec2(vUv.x * 300.0, uTime * 2.0)) * 0.7 + pn(vec2(vUv.x * 90.0, 4.0 - uTime)) * 0.3;
        float press = pow(y, 2.5) * smoothstep(0.25, 0.7, streak) * (1.0 - edge);
        vec3 col = mix(vec3(0.7, 0.78, 1.0), vec3(2.5, 2.5, 2.7), edge);
        gl_FragColor = vec4(col, (edge + press * 0.5) * uFade);
        if (gl_FragColor.a < 0.004) discard;
      }`,
  });
}

/**
 * The wall of dust the front drives ahead of itself: flat tones and a torn top, as the
 * smoke puffs are drawn, with the white of the force at its foot. A solid cut-out, so the
 * wreckage tumbling on the near side of it reads dark against it.
 */
function wallMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide, fog: false, alphaToCoverage: true,
    uniforms: { uTime: { value: 0 }, uRadius: { value: 1 }, uHeight: { value: 1 }, uFade: { value: 0 } },
    vertexShader: STRIP_VERT,
    fragmentShader: /* glsl */ `
      uniform float uTime, uRadius, uHeight, uFade; varying vec2 vUv;
      ${NOISE}
      void main() {
        float s = vUv.x * 6.2831853 * uRadius;
        float y = vUv.y;
        float h = y * uHeight;
        // Billows: big lumps with smaller ones on them, rolling upward.
        float big = pn(vec2(s / 13.0, h / 9.0 - uTime * 1.1));
        float small = pn(vec2(s / 4.6 + 7.0, h / 3.6 - uTime * 2.3));
        float body = big * 0.66 + small * 0.34;
        // The top is torn: heads of dust stand up out of it, and it thins as it dies.
        float top = 0.34 + 0.52 * pn(vec2(s / 10.0 + 3.0, uTime * 0.7)) + 0.16 * small;
        float cut = top - y - (1.0 - uFade) * (0.3 + body * 1.1);
        if (cut < 0.0) discard;
        float lit = body * 0.8 + y * 0.45;
        vec3 col = mix(vec3(0.30, 0.285, 0.29), vec3(0.55, 0.52, 0.5), smoothstep(0.40, 0.44, lit));
        col = mix(col, vec3(0.85, 0.83, 0.79), smoothstep(0.64, 0.68, lit));
        // A drawn line along the torn edge.
        col = mix(vec3(0.15, 0.13, 0.17), col, smoothstep(0.0, 0.03, cut));
        // The force itself: a band of white at the foot, where the wall meets the ground.
        col = mix(col, vec3(1.7, 1.72, 1.85), smoothstep(2.4, 0.6, h) * uFade);
        gl_FragColor = vec4(col, clamp(cut / max(fwidth(cut), 1e-4), 0.0, 1.0));
      }`,
  });
}

/** The dome of force over the first stretch, seen from above before the caster is inside it. */
function domeMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
    uniforms: { uFade: { value: 0 }, uAge: { value: 0 } },
    vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; varying float vH; void main() { vH = position.y; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uFade, uAge; varying vec3 vN; varying vec3 vV; varying float vH;
      void main() {
        float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        float edge = smoothstep(0.45, 1.0, rim);
        float foot = smoothstep(0.22, 0.0, vH);
        // Rings of pressure climbing the shell.
        float bands = smoothstep(0.75, 1.0, sin(vH * 34.0 - uAge * 22.0) * 0.5 + 0.5) * 0.18;
        vec3 col = mix(vec3(0.72, 0.8, 1.0), vec3(1.25, 1.3, 1.45), edge);
        gl_FragColor = vec4(col, (0.05 + 0.5 * edge + 0.4 * foot + bands) * uFade);
      }`,
  });
}

/**
 * The bare earth the wave leaves: a lit sheet laid over the terrain, cut to the circle in
 * the shader and uncovered as the front passes. It takes sunlight and shadow like the
 * ground it lies on. The terrain itself is never changed.
 */
function earthMaterial() {
  const uniforms = { uPushAt: { value: new THREE.Vector3(0, 0, 1) }, uPushFront: { value: 0 }, uPushFade: { value: 0 } };
  const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, metalness: 0, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, uniforms);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPushW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvPushW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vPushW; uniform vec3 uPushAt; uniform float uPushFront, uPushFade;\n${NOISE}`)
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        vec2 pq = vPushW.xz - uPushAt.xy;
        float pa = atan(pq.y, pq.x);
        // A ragged edge: lobes round the rim, and a finer tear on top of them.
        float pr = length(pq) / uPushAt.z + (pn(vec2(pa * 5.0, 2.0)) - 0.5) * 0.045 + (pn(vPushW.xz * 0.17) - 0.5) * 0.03;
        float shown = smoothstep(uPushFront, uPushFront - 0.02, pr) * smoothstep(1.0, 0.985, pr);
        if (shown < 0.01) discard;
        // Raw soil: two browns in patches, paler scrapes pointing outward, a darker heaped rim.
        float patch = pn(vPushW.xz * 0.11) * 0.6 + pn(vPushW.xz * 0.47) * 0.4;
        vec3 soil = mix(vec3(0.17, 0.105, 0.062), vec3(0.275, 0.185, 0.115), smoothstep(0.38, 0.62, patch));
        float scrape = pn(vec2(pa * 46.0, pr * 5.0)) * pn(vec2(pa * 13.0 + 5.0, pr * 2.0));
        soil = mix(soil, vec3(0.36, 0.27, 0.18), smoothstep(0.34, 0.5, scrape) * smoothstep(0.08, 0.4, pr) * 0.75);
        soil *= 0.86 + 0.28 * pn(vPushW.xz * 1.9);
        float rim = smoothstep(0.86, 0.95, pr);
        soil = mix(soil, vec3(0.105, 0.07, 0.048), rim * 0.7);
        diffuseColor.rgb = soil;
        diffuseColor.a = shown * uPushFade;`,
      );
  };
  mat.customProgramCacheKey = () => 'push-earth';
  return { mat, uniforms };
}

const _p = new THREE.Vector3();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _imp = new THREE.Vector3();

/** High 1, Medium 0.75, Low 0.45: the share of puffs the tier draws stands in for the tier. */
const tier = (ctx: SpellContext) => ctx.vol.budget;

export class AlmightyPush implements Spell {
  readonly id = 'push' as const;
  readonly name = 'Almighty Push';
  readonly color = '#e9ecff';
  readonly color2 = '#8a8fb5';
  readonly gesture = 'twoDown' as const;
  readonly style = 'charge' as const;
  readonly chargeTime = 3.2;
  readonly hint = {
    hand: 'make a fist to rise and gather, then open your hand',
    mouse: 'hold to rise and gather, let go to release',
    ready: 'Almighty Push: make a fist to rise',
  };

  /** The caster's rise and descent, and the rule about who may lift them. */
  readonly lift = new PushHover();
  private built = false;
  private ring!: Strip;
  private front!: Strip;
  private wall!: Strip;
  private dome!: THREE.Mesh;
  private domeMat!: THREE.ShaderMaterial;
  private earth!: THREE.Mesh;
  private earthU!: ReturnType<typeof earthMaterial>['uniforms'];

  private time = 0;
  private cool = 0;
  private gathering = false;
  private level = 0;
  private stopGather: ((fade?: number) => void) | null = null;
  private ringFade = 0;
  private ringR = 0;
  private motes = 0;

  /** Seconds since the hands opened; below zero when no push is running. */
  private age = -1;
  private power = 0;
  private radius = 60;
  private travel = 1.5;
  /** The ground under the caster when the push left. */
  private center = new THREE.Vector3();
  private frontR = 0;
  private sweep = new Sweep<Piece>();
  private touched = new Set<number>();
  private struck = new Set<SpellTarget>();
  private felledTo = 0;
  private stampedTo = 0;
  private puffs = 0;
  private rocks = 0;
  private slices = 0;
  private late = 0;
  private haze = 0;
  private rimDone = false;
  /** Seconds the bare earth has lain there; below zero when there is none. */
  private earthAge = -1;

  /** For the tests and the review shots: what the spell is doing, and where the front is (m). */
  get phase(): PushPhase {
    if (this.age >= 0) return releasePhase(this.age, this.power);
    return this.gathering ? 'gather' : 'idle';
  }
  get frontAt() {
    return this.age >= 0 ? this.frontR : 0;
  }
  get reach() {
    return this.radius;
  }

  cooldownLeft() {
    // While another spell has the caster in the air the game is told to wait (it says so on screen).
    return Math.max(this.cool, this.lift.blocked ? 1 : 0);
  }

  warmUp(ctx: SpellContext) {
    if (this.built) return [];
    this.built = true;
    this.ring = new Strip(ringMaterial(), 5);
    this.front = new Strip(frontMaterial(), 7);
    this.wall = new Strip(wallMaterial(), 3);
    this.domeMat = domeMaterial();
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 14, 0, Math.PI * 2, 0, Math.PI / 2), this.domeMat);
    this.dome.renderOrder = 8;
    this.dome.frustumCulled = false;
    const earth = earthMaterial();
    this.earthU = earth.uniforms;
    const geo = new THREE.PlaneGeometry(1, 1, EARTH_SIDE - 1, EARTH_SIDE - 1);
    geo.rotateX(-Math.PI / 2);
    this.earth = new THREE.Mesh(geo, earth.mat);
    this.earth.receiveShadow = true;
    this.earth.frustumCulled = false;
    this.earth.renderOrder = 2;
    this.earth.userData.noAO = true;
    // In the scene for good (shown once here so the shaders compile; reset hides them).
    ctx.scene.add(this.earth, this.ring.mesh, this.wall.mesh, this.front.mesh, this.dome);
    return [];
  }

  private hideAll() {
    if (!this.built) return;
    this.ring.mesh.visible = this.front.mesh.visible = this.wall.mesh.visible = this.dome.visible = this.earth.visible = false;
  }

  // ------------------------------------------------------------------ the gathering

  charging(ctx: SpellContext, _aim: Aim, level: number, _dt: number) {
    if (!this.built) this.warmUp(ctx);
    if (this.age >= 0 || this.cool > 0 || this.lift.blocked) return;
    if (!this.gathering) {
      this.gathering = true;
      this.stopGather = ctx.sfx.pushGather();
      this.motes = 0;
    }
    this.level = level;
  }

  /** What the building charge looks like: the ring, the drained light, dust and stones lifting toward the caster. */
  private gather(ctx: SpellContext, dt: number) {
    const level = this.level;
    const at = ctx.player.pos;
    const c = this.center.set(at.x, ctx.groundHeight(at.x, at.z), at.z);
    this.ringR = pushRingRadius(level);
    this.ringFade = Math.min(1, this.ringFade + dt * 3);
    // Dust and small stones leave the ground all over the circle and drift up toward the caster.
    const q = ctx.fx.dust.budget;
    this.motes += dt * (10 + 70 * level) * q;
    while (this.motes >= 1) {
      this.motes -= 1;
      const a = Math.random() * Math.PI * 2, r = (0.15 + 0.85 * Math.sqrt(Math.random())) * this.ringR;
      const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
      _p.set(x, ctx.groundHeight(x, z) + 0.3, z);
      const life = 1.5 + Math.random() * 0.9;
      // Lifetimes are scattered by the particle system: aim well short of the caster.
      _v.set(at.x - x, at.y + 2 - _p.y, at.z - z).multiplyScalar(0.42 / life);
      if (Math.random() < 0.55) ctx.fx.dark.emit({ count: 1, pos: _p, spread: 0.6, vel: _v, color: '#4d4740', color2: '#221f1c', size: 0.22 + Math.random() * 0.3, life, speed: 0.4, gravity: -0.4, drag: 0.1 });
      else ctx.fx.dust.emit({ count: 1, pos: _p, spread: 1.5, vel: _v.multiplyScalar(0.6), color: '#cfc8ba', color2: '#a39c90', size: 1.6 + level * 2.2, life: life * 1.2, speed: 0.5, drag: 0.4, grow: 1.6 });
    }
    // The valley loses its colour; the only light left is the one building at the caster.
    ctx.mood('push', 0.22 + 0.78 * level, this.ahead(ctx, 70));
    _p.set(at.x, at.y + 2.5, at.z);
    ctx.light(_p, '#eef2ff', 40 + 360 * level * level, 260);
    ctx.addShake(dt * 0.5 * level * level);
  }

  /** A point on the line of sight, `dist` metres out: where the screen effects are centred. */
  private aheadP = new THREE.Vector3();
  private ahead(ctx: SpellContext, dist: number) {
    ctx.camera.getWorldDirection(this.aheadP);
    return this.aheadP.multiplyScalar(dist).add(ctx.camera.position);
  }

  private endGather(fade: number) {
    this.gathering = false;
    this.stopGather?.(fade);
    this.stopGather = null;
  }

  chargeCancel(_ctx: SpellContext) {
    if (!this.gathering) return;
    this.endGather(0.3);
    this.level = 0;
  }

  // ------------------------------------------------------------------ the release

  cast(ctx: SpellContext, _aim: Aim, power: number) {
    if (!this.built) this.warmUp(ctx);
    if (this.age >= 0 || this.cool > 0) return false;
    const gathered = this.gathering;
    // Too little: the light goes out and the caster floats down. (The game does not call
    // chargeCancel after a cast, so the gathering is ended here.)
    if (!gathered || !pushCastable(power) || ctx.player.dead) {
      this.endGather(0.3);
      this.level = 0;
      return false;
    }
    this.endGather(0.12);
    this.level = power;
    this.power = power;
    this.radius = pushRadius(power);
    this.travel = pushTravel(power);
    const at = ctx.player.pos;
    this.center.set(at.x, ctx.groundHeight(at.x, at.z), at.z);
    this.age = 0;
    this.frontR = 0;
    this.felledTo = 0;
    this.stampedTo = 0;
    this.puffs = this.rocks = this.slices = this.late = this.haze = 0;
    this.rimDone = false;
    this.touched.clear();
    this.struck.clear();
    this.cool = PUSH_COOLDOWN;
    this.ringR = this.radius;
    // Everything the wave will reach, nearest first: found once, here, not every frame.
    const c = this.center;
    this.sweep.load(ctx.destructibles.pieces.values(), (p) => (p.dieAt === Infinity ? Math.hypot(p.mesh.position.x - c.x, p.mesh.position.z - c.z) - p.radius * 0.5 : Infinity), this.radius);
    this.layEarth(ctx);
    ctx.sfx.pushRelease(_p.set(at.x, at.y + 1.6, at.z));
    ctx.stats.pushes = (ctx.stats.pushes ?? 0) + 1;
    return true;
  }

  /** Lays the sheet of bare earth over the terrain round the centre (hidden until the front uncovers it). */
  private layEarth(ctx: SpellContext) {
    const c = this.center, R = this.radius;
    const pos = this.earth.geometry.getAttribute('position') as THREE.BufferAttribute;
    // On the terrain's own 4 m lattice, so the sheet bends where the far terrain bends.
    const x0 = Math.round(c.x / EARTH_CELL) * EARTH_CELL - ((EARTH_SIDE - 1) / 2) * EARTH_CELL;
    const z0 = Math.round(c.z / EARTH_CELL) * EARTH_CELL - ((EARTH_SIDE - 1) / 2) * EARTH_CELL;
    for (let j = 0; j < EARTH_SIDE; j++) {
      for (let i = 0; i < EARTH_SIDE; i++) {
        const x = x0 + i * EARTH_CELL, z = z0 + j * EARTH_CELL;
        const g = ctx.groundHeight(x, z);
        const d = Math.hypot(x - c.x, z - c.z) / R;
        // Lifted clear of the scorched stubble, heaped a little at the rim, down to nothing past it.
        // Under water it goes below the bed, so the river keeps its banks.
        const up = g < WATER_LEVEL + 0.2 ? -3 : (0.42 + 0.5 * smooth((d - 0.82) / 0.12)) * (1 - smooth((d - 0.97) / 0.06));
        pos.setXYZ(j * EARTH_SIDE + i, x, g + up, z);
      }
    }
    pos.needsUpdate = true;
    this.earth.geometry.computeVertexNormals();
    this.earthU.uPushAt.value.set(c.x, c.z, R);
    this.earthU.uPushFront.value = 0;
    this.earthU.uPushFade.value = 1;
    this.earth.visible = true;
    this.earthAge = 0;
  }

  /** The instant the wave leaves: the flash, the frozen frame, the kick. */
  private burst(ctx: SpellContext) {
    const c = this.center;
    ctx.sfx.pushWave(c);
    // White, for an instant, with the ink of the impact frame at its heart; it is gone in a few frames.
    ctx.post.flashColor(0.92, 0.94, 1.0);
    ctx.impact(this.ahead(ctx, 34), 2, [0.9, 0.93, 1]);
    ctx.addShake(1);
    ctx.fovKick(0.8);
    this.dome.position.copy(c);
    this.dome.visible = true;
  }

  // ------------------------------------------------------------------ the wave

  private run(ctx: SpellContext, dt: number) {
    const before = this.age;
    this.age += dt;
    const R = this.radius, T = this.travel;
    if (this.age < PUSH_STILL) {
      // The held breath: nothing moves, the ring stands complete.
      ctx.mood('push', 1, this.ahead(ctx, 70));
      _p.copy(ctx.player.pos).setY(ctx.player.pos.y + 2.5);
      ctx.light(_p, '#eef2ff', 420, 260);
      return;
    }
    if (before < PUSH_STILL) this.burst(ctx);
    const t = this.age - PUSH_STILL;
    const prev = this.frontR;
    const r = (this.frontR = frontRadius(t, R, T));
    const speed = frontSpeed(t, R, T);
    if (prev < R) this.wreck(ctx, r, speed);
    if (t < T + 0.6) this.carry(ctx, r, dt);
    this.draw(ctx, t, r, r - prev, speed, dt);
    const k = Math.min(1, t / T);
    if (t < T) {
      ctx.addShake(dt * (2.2 - 1.2 * k));
      ctx.mood('push', 1 - 0.4 * k, this.ahead(ctx, 70));
      _p.copy(ctx.player.pos).setY(ctx.player.pos.y + 2.5);
      ctx.light(_p, '#eef2ff', 380 * (1 - k), 260);
    } else {
      // The colour comes back while the caster watches.
      ctx.mood('push', 0.6 * (1 - smooth((t - T) / PUSH_WATCH)), this.ahead(ctx, 70));
      this.aftermath(ctx, t - T, dt);
      if (t - T > LINGER) this.age = -1;
    }
  }

  /** What the front does to the world as it passes: `r` is where it is now, `speed` how fast it moves. */
  private wreck(ctx: SpellContext, r: number, speed: number) {
    const c = this.center, R = this.radius;
    const q = tier(ctx);
    // Buildings, block by block. A slow frame is held to a number of blocks and catches up on the next.
    const n = this.sweep.take(r, (p) => this.tear(ctx, p, speed, q), Math.round(50 + 90 * q));
    if (n) ctx.stats.pushBlocks = (ctx.stats.pushBlocks ?? 0) + n;
    // Trees: felled as the front reaches them, thrown away from the centre.
    if (r - this.felledTo >= 2.5 || r >= R) {
      this.felledTo = r;
      const felled = ctx.smash(c, r, 16);
      if (felled) ctx.stats.pushTrees = (ctx.stats.pushTrees ?? 0) + felled;
    }
    // The giant: hit once, hard, and thrown back the way the wave is going.
    for (const m of ctx.monsters) {
      if (!m.alive || this.struck.has(m)) continue;
      const dx = m.pos.x - c.x, dz = m.pos.z - c.z, dist = Math.hypot(dx, dz);
      if (dist - m.radius > r || dist - m.radius > R) continue;
      this.struck.add(m);
      const fall = pushFalloff(Math.max(0, dist - m.radius), R);
      m.damage((DAMAGE[0] + (DAMAGE[1] - DAMAGE[0]) * this.share) * fall, 'arcane', c, 60);
      const l = dist || 1;
      m.push(_imp.set((dx / l) * 380 * fall, 80 * fall, (dz / l) * 380 * fall));
    }
    // The grass: scoured ring by ring behind the front.
    while (this.stampedTo + STAMP_STEP * 0.5 <= r) {
      const ringR = this.stampedTo + STAMP_STEP * 0.5;
      this.stampedTo += STAMP_STEP;
      const count = Math.max(3, Math.ceil((Math.PI * 2 * ringR) / (STAMP_R * 1.25)));
      const off = ringR * 0.37;
      for (let i = 0; i < count; i++) {
        const a = off + (i / count) * Math.PI * 2;
        // Half strength: flattened and darkened, no flames (a full burn would set the valley alight).
        ctx.grass.burn(c.x + Math.cos(a) * ringR, c.z + Math.sin(a) * ringR, STAMP_R, 0.5);
      }
    }
  }

  private get share() {
    return (this.radius - 60) / 60;
  }

  /** One building block meets the front: it comes loose and is thrown up and out, to land near the rim. */
  private tear(ctx: SpellContext, p: Piece, speed: number, q: number) {
    const d = ctx.destructibles;
    if (!d.pieces.has(p.id) || p.dieAt !== Infinity) return;
    if (!this.touched.has(p.building)) {
      this.touched.add(p.building);
      // The whole building lets go at once: what the front has not reached yet starts to fall.
      d.activateBuilding(p.building);
    }
    // The lower tiers turn the small bits to dust instead of giving each a body.
    if (q < 0.9 && p.volume < (q < 0.6 ? 0.5 : 0.16) && Math.random() < (q < 0.6 ? 0.75 : 0.5)) {
      d.removePiece(p);
      return;
    }
    // Some of the big blocks break as they are torn up (a capped number: each cut makes two new bodies).
    if (p.radius > 1.5 && this.slices < 70 * q && q > 0.6 && d.pieces.size < 2800) {
      this.slices++;
      _dir.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      const parts = d.slicePiece(p, new THREE.Plane().setFromNormalAndCoplanarPoint(_dir, p.mesh.position), { forceDynamic: true, separate: 2 });
      if (parts.length) {
        for (const part of parts) this.fling(ctx, part, speed);
        return;
      }
      if (!d.pieces.has(p.id)) return;
    }
    this.fling(ctx, p, speed);
  }

  private fling(ctx: SpellContext, p: Piece, speed: number) {
    const c = this.center, R = this.radius;
    const pos = p.mesh.position;
    let dx = pos.x - c.x, dz = pos.z - c.z;
    let dist = Math.hypot(dx, dz);
    if (dist < 0.5) {
      const a = Math.random() * Math.PI * 2;
      dx = Math.cos(a);
      dz = Math.sin(a);
      dist = 1;
    }
    dx /= dist;
    dz /= dist;
    ctx.destructibles.makeDynamic(p);
    // Up first, then out at the pace that lands it near the rim: the wreck rides behind the
    // front and comes down as a ring at the edge of the circle. (Gravity here is 12 m/s2.)
    const up = 8 + 9 * Math.random() + Math.min(5, Math.max(0, pos.y - c.y) * 0.3);
    const air = (2 * up) / 12 + 0.25;
    const land = Math.max(dist + 4, R * (0.8 + 0.28 * Math.random()));
    const out = Math.min(Math.max(speed, 20) * 0.95, (land - dist) / air);
    const side = (Math.random() - 0.5) * 7;
    p.body.setLinvel({ x: dx * out - dz * side, y: up, z: dz * out + dx * side }, true);
    p.body.setAngvel({ x: (Math.random() - 0.5) * 9, y: (Math.random() - 0.5) * 9, z: (Math.random() - 0.5) * 9 }, true);
  }

  /** Loose rubble and broken trees just behind the front are swept along with it. */
  private carry(ctx: SpellContext, r: number, dt: number) {
    const c = this.center;
    if (dt <= 0) return;
    ctx.debris.forEach((pos, mass) => {
      const dx = pos.x - c.x, dz = pos.z - c.z, dist = Math.hypot(dx, dz);
      if (dist > r + 1 || dist < r - CARRY_BAND || dist < 0.5) return null;
      const k = mass * dt;
      return _imp.set((dx / dist) * 85 * k, 26 * k, (dz / dist) * 85 * k);
    });
  }

  /** The front as it is drawn: the line on the ground, the wall of dust, the dome, and what they throw up. */
  private draw(ctx: SpellContext, t: number, r: number, moved: number, speed: number, dt: number) {
    const c = this.center, R = this.radius, T = this.travel;
    const ground: Ground = (x, z) => ctx.groundHeight(x, z);
    const k = Math.min(1, t / T);
    const after = Math.max(0, t - T);
    // The bare earth is uncovered just behind the front.
    this.earthU.uPushFront.value = k >= 1 ? 1.2 : Math.max(0, (r - 2) / R);
    // The line on the ground.
    const lineFade = 1 - smooth(after / 0.5);
    this.front.mesh.visible = lineFade > 0.01 && r > 1;
    if (this.front.mesh.visible) {
      this.front.lay(ground, c.x, c.z, Math.max(0, r - 6 - r * 0.1), r + 1.2, 0.6);
      this.front.mat.uniforms.uTime.value = this.time;
      this.front.mat.uniforms.uFade.value = lineFade * Math.min(1, t * 8);
    }
    // The wall of dust: it grows as it goes, stands at the rim when the front stops, and thins away.
    const wallFade = 1 - smooth(after / 2.6);
    this.wall.mesh.visible = wallFade > 0.01 && r > 5;
    if (this.wall.mesh.visible) {
      const height = (5 + 15 * smooth(k * 2.2) + R * 0.03) * (1 - 0.35 * smooth(after / 2.6));
      this.wall.stand(ground, c.x, c.z, r, height, 2 + height * 0.3);
      const u = this.wall.mat.uniforms;
      u.uTime.value = this.time;
      u.uRadius.value = r;
      u.uHeight.value = height;
      u.uFade.value = wallFade * Math.min(1, (r - 5) / 10);
    }
    // The dome: there for the first stretch, gone before the front is half way out.
    const domeK = Math.min(1, r / (R * 0.55));
    this.dome.visible = domeK < 1;
    if (this.dome.visible) {
      this.dome.scale.setScalar(Math.max(0.01, r));
      this.domeMat.uniforms.uAge.value = t;
      this.domeMat.uniforms.uFade.value = Math.pow(1 - domeK, 1.3);
    }
    if (moved <= 0 || dt <= 0) return;
    // Dust and rock thrown up along the front, on the side the caster is looking at.
    ctx.camera.getWorldDirection(_dir);
    const yaw = Math.atan2(_dir.z, _dir.x);
    this.puffs += moved;
    while (this.puffs >= 7) {
      this.puffs -= 7;
      const count = Math.max(3, Math.round((2.5 * r) / 11));
      for (let i = 0; i < count; i++) {
        const a = yaw - 1.25 + ((i + Math.random()) / count) * 2.5;
        const x = c.x + Math.cos(a) * (r - 2), z = c.z + Math.sin(a) * (r - 2);
        _p.set(x, ctx.groundHeight(x, z) + 1.5, z);
        _v.set(Math.cos(a) * speed * 0.55, 2.5 + Math.random() * 3, Math.sin(a) * speed * 0.55);
        ctx.vol.emit({ pos: _p, spread: 2, vel: _v, speed: 2, size: 2.4 + r * 0.03, grow: 1.4, life: 2.1, drag: 1.5, buoyancy: 1.3, fadeAt: 0.35, color: Math.random() < 0.5 ? '#b3aa9c' : '#8f887e' });
      }
    }
    this.rocks += moved * tier(ctx);
    while (this.rocks >= 3.2) {
      this.rocks -= 3.2;
      const a = yaw + (Math.random() - 0.5) * 2.2;
      const x = c.x + Math.cos(a) * r, z = c.z + Math.sin(a) * r;
      const sp = speed * (0.35 + Math.random() * 0.3);
      ctx.debris.spawn(_p.set(x, ctx.groundHeight(x, z) + 0.6, z), _v.set(Math.cos(a) * sp, 7 + Math.random() * 10, Math.sin(a) * sp), 0.28 + Math.random() * 0.5, Math.random() < 0.5 ? '#5a4a3a' : '#3d342c', 6 + Math.random() * 3);
    }
  }

  /** After the front has stopped: rubble settling at the rim, dust hanging over it, the last pieces coming down. */
  private aftermath(ctx: SpellContext, after: number, dt: number) {
    const c = this.center, R = this.radius;
    const q = tier(ctx);
    ctx.camera.getWorldDirection(_dir);
    const yaw = Math.atan2(_dir.z, _dir.x);
    if (!this.rimDone) {
      this.rimDone = true;
      // What is still standing at the edge lets go, and a ring of rubble settles there.
      for (const b of this.touched) ctx.destructibles.activateBuilding(b);
      const n = Math.round(34 * q);
      for (let i = 0; i < n; i++) {
        const a = yaw + ((i + Math.random()) / n - 0.5) * 2.6, rr = R * (0.9 + Math.random() * 0.1);
        const x = c.x + Math.cos(a) * rr, z = c.z + Math.sin(a) * rr;
        ctx.debris.spawn(_p.set(x, ctx.groundHeight(x, z) + 1.5 + Math.random() * 5, z), _v.set(Math.cos(a) * 3, 2 + Math.random() * 4, Math.sin(a) * 3), 0.35 + Math.random() * 0.6, i % 3 ? '#4a3d31' : '#6b5f52', 16 + Math.random() * 8);
      }
    }
    if (dt <= 0) return;
    // Dust hangs over the rim and drifts up off the bare ground, thinning out.
    const left = 1 - after / LINGER;
    this.haze += dt * 11 * left;
    while (this.haze >= 1) {
      this.haze -= 1;
      const a = yaw + (Math.random() - 0.5) * 2.8, rr = R * (Math.random() < 0.65 ? 0.86 + Math.random() * 0.16 : 0.2 + Math.random() * 0.6);
      const x = c.x + Math.cos(a) * rr, z = c.z + Math.sin(a) * rr;
      ctx.vol.emit({ pos: _p.set(x, ctx.groundHeight(x, z) + 1.5, z), spread: 3, vel: _v.set(Math.cos(a) * 1.5, 1.2 + Math.random(), Math.sin(a) * 1.5), speed: 0.8, size: 3 + Math.random() * 3 + R * 0.015, grow: 1.5, life: 4.2, drag: 0.4, buoyancy: 0.25, fadeAt: 0.3, color: '#a39a8c' });
    }
    // Pieces still falling: the last of what went up comes down inside the circle.
    if (after < 3.4) {
      this.late += dt * 4.5 * q;
      while (this.late >= 1) {
        this.late -= 1;
        const a = yaw + (Math.random() - 0.5) * 1.8, rr = R * (0.25 + Math.random() * 0.7);
        const x = c.x + Math.cos(a) * rr, z = c.z + Math.sin(a) * rr;
        ctx.debris.spawn(_p.set(x, ctx.groundHeight(x, z) + 22 + Math.random() * 18, z), _v.set(Math.cos(a) * 4, -4 * Math.random(), Math.sin(a) * 4), 0.25 + Math.random() * 0.45, Math.random() < 0.5 ? '#5a4a3a' : '#7a6d5e', 7);
      }
    }
  }

  // ------------------------------------------------------------------ every frame

  update(ctx: SpellContext, dt: number) {
    this.time += dt;
    this.cool = Math.max(0, this.cool - dt);
    if (ctx.player.dead && this.gathering) this.endGather(0.1);
    // The caster: up while the charge builds, through the stillness, the wave and the watching; then down.
    const up = this.gathering || (this.age >= 0 && this.phase !== 'settle');
    const aloft = !!(ctx.player as { hovering?: boolean }).hovering;
    this.lift.update(dt, up, aloft, ctx.player.dead, (h) => ctx.player.hover(h));
    if (!this.built) return;
    if (this.lift.mine) ctx.viewLift(-VIEW_DOWN * this.lift.lev.share);
    if (this.gathering) this.gather(ctx, dt);
    if (this.age >= 0) this.run(ctx, dt);
    // The ring: there while the charge builds and until the front has crossed it.
    const wantRing = this.gathering || (this.age >= 0 && this.frontR < this.radius - 1);
    if (!wantRing) this.ringFade = Math.max(0, this.ringFade - dt * (this.age >= 0 ? 4 : 2));
    this.ring.mesh.visible = this.ringFade > 0.01;
    if (this.ring.mesh.visible) {
      const c = this.center, r = this.ringR, w = 1.5 + r * 0.055;
      this.ring.lay((x, z) => ctx.groundHeight(x, z), c.x, c.z, Math.max(0, r - w), r, 0.5);
      const u = this.ring.mat.uniforms;
      u.uTime.value = this.time;
      u.uFade.value = this.ringFade;
      u.uReady.value = smooth((this.level - PUSH_MIN_CHARGE + 0.03) / 0.06);
      u.uLevel.value = this.level;
    }
    // The bare earth stays for a while, then the ground takes it back.
    if (this.earthAge >= 0) {
      this.earthAge += dt;
      this.earthU.uPushFade.value = 0.92 * (1 - smooth((this.earthAge - EARTH_LIFE) / EARTH_FADE));
      if (this.earthAge > EARTH_LIFE + EARTH_FADE) {
        this.earthAge = -1;
        this.earth.visible = false;
      }
    }
  }

  reset(ctx: SpellContext) {
    this.endGather(0.1);
    this.level = 0;
    this.cool = 0;
    this.age = -1;
    this.frontR = 0;
    this.ringFade = 0;
    this.earthAge = -1;
    this.sweep.clear();
    this.touched.clear();
    this.struck.clear();
    // Set the caster down, but only if Push is the one holding them.
    if (this.lift.mine) ctx.player.hover(null);
    this.lift.reset();
    this.hideAll();
    ctx.stats.pushes = ctx.stats.pushBlocks = ctx.stats.pushTrees = 0;
  }
}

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
import {
  frontRadius, frontSpeed, pushCastable, pushFalloff, pushHolds, PushHover, pushRadius, pushRingRadius, pushSpares, pushThrow, pushTravel, releasePhase, Sweep,
  PUSH_COOLDOWN, PUSH_MIN_CHARGE, PUSH_STILL, PUSH_WATCH, type PushPhase, type PushThrow,
} from './pushWave';
import { Scar } from './pushScar';
import { Wreck, WRECK_MAX } from './pushWreck';
import type { Aim, Spell, SpellContext, SpellTarget } from './types';

/**
 * How far the view tips down once the caster is up (radians). The view is then out behind
 * the caster (see castView.ts): steep enough that the figure hangs over the village with the
 * ground all round it, the far edge of the ring at the top of the picture.
 */
const VIEW_DOWN = 0.98;
/** Segments round each ring (the ring on the ground, the front, the wall of dust). */
const SEG = 192;
/** Loose rubble and broken trees within this many metres behind the front are carried along by it. */
const CARRY_BAND = 16;
/** Seconds the dust hangs over the rim after the wave has stopped. */
const LINGER = 8;
/** Dust comes up off the scoured ground this long after the front has passed (the front itself is clean force). */
const DUST_LAG = 0.5;
/** How much of the drained look is kept while the wave is out and the dust hangs (1 is the full drain of the held breath). */
const PALE = 0.5;
/** Grass is scoured in rings of round stamps as the front passes: metres between rings, radius of a stamp. */
const STAMP_STEP = 7;
const STAMP_R = 8;
/** The giant: damage under the caster at the smallest and at the full push. */
const DAMAGE = [420, 760];
/**
 * Torn-up blocks that stay real physics bodies at one time on High (the lower tiers get a
 * share). The rest are flown from the wreck pool: a body for every block stops the frame.
 */
const BODIES = 130;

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
        float y = clamp(vUv.y, 0.0, 1.0);
        float edge = smoothstep(0.84, 0.88, y) * smoothstep(1.0, 0.95, y);
        // Streaks pointing back the way it came.
        float streak = pn(vec2(vUv.x * 300.0, uTime * 2.0)) * 0.7 + pn(vec2(vUv.x * 90.0, 4.0 - uTime)) * 0.3;
        // (No pow here: pow of a value a hair below zero is not a number, and one such pixel blacks the whole picture through the bloom.)
        float press = y * y * y * smoothstep(0.25, 0.7, streak) * (1.0 - edge);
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
    side: THREE.DoubleSide, fog: false,
    uniforms: { uTime: { value: 0 }, uRadius: { value: 1 }, uHeight: { value: 1 }, uFade: { value: 0 } },
    vertexShader: STRIP_VERT,
    fragmentShader: /* glsl */ `
      uniform float uTime, uRadius, uHeight, uFade; varying vec2 vUv;
      ${NOISE}
      void main() {
        float s = vUv.x * 6.2831853 * uRadius;
        float y = clamp(vUv.y, 0.0, 1.0);
        float h = y * uHeight;
        // Billows: round heads with creases between them, smaller ones on top, all rolling upward.
        float big = abs(2.0 * pn(vec2(s / 15.0, h / 10.0 - uTime * 0.9)) - 1.0);
        float small = pn(vec2(s / 4.4 + 7.0, h / 3.4 - uTime * 2.2));
        float body = big * 0.62 + small * 0.38;
        // The top is torn into round heads of dust, and it thins from the top as it dies.
        float heads = abs(2.0 * pn(vec2(s / 13.0 + 3.0, uTime * 0.5)) - 1.0);
        float top = 0.4 + 0.42 * heads + 0.18 * abs(2.0 * pn(vec2(s / 4.1, uTime * 1.3 + 5.0)) - 1.0);
        float cut = top - y - (1.0 - uFade) * (0.25 + body * 1.2);
        if (cut < 0.0) discard;
        // Three flat tones of dust: creases and the foot in shade, the heads catching the light.
        float lit = body * 0.72 + y * 0.42 + cut * 0.25;
        vec3 col = mix(vec3(0.2, 0.175, 0.15), vec3(0.42, 0.37, 0.305), smoothstep(0.43, 0.46, lit));
        col = mix(col, vec3(0.68, 0.61, 0.5), smoothstep(0.66, 0.69, lit));
        // A drawn line along the torn edge.
        col = mix(vec3(0.12, 0.1, 0.11), col, smoothstep(0.012, 0.02, cut));
        // The force itself: a band of white at the foot, where the wall meets the ground.
        col = mix(col, vec3(1.6, 1.63, 1.78), smoothstep(2.6, 0.8, h) * uFade);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

/** The dome of force over the first stretch, seen from above before the caster is inside it. */
function domeMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
    uniforms: { uFade: { value: 0 }, uAge: { value: 0 } },
    vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; varying float vH; varying float vA; varying float vD; void main() { vH = position.y; vA = uv.x * 6.2831853; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); vD = length(mv.xyz); gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uFade, uAge; varying vec3 vN; varying vec3 vV; varying float vH; varying float vA; varying float vD;
      void main() {
        float rim = 1.0 - abs(dot(normalize(vN), normalize(vV)));
        float edge = smoothstep(0.45, 1.0, rim);
        float foot = smoothstep(0.22, 0.0, vH);
        // Rings of pressure climbing the shell, and three long arcs sweeping round it.
        float bands = smoothstep(0.75, 1.0, sin(vH * 34.0 - uAge * 22.0) * 0.5 + 0.5) * 0.14;
        float arcs = smoothstep(0.9, 1.0, sin(vH * 7.0 + vA * 3.0 - uAge * 8.0) * 0.5 + 0.5) * 0.34;
        vec3 col = mix(vec3(0.72, 0.8, 1.0), vec3(1.25, 1.3, 1.45), max(edge, arcs * 2.0));
        // The shell passes through the caster on its way out: it thins to nothing close to the eye instead of filling the picture.
        float near = smoothstep(4.0, 16.0, vD);
        gl_FragColor = vec4(col, (0.06 + 0.5 * edge + 0.4 * foot + bands + arcs) * uFade * near);
      }`,
  });
}

const _p = new THREE.Vector3();
const _v = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _imp = new THREE.Vector3();
const _box = new THREE.Vector3();
const _throw: PushThrow = { out: 0, up: 0, air: 0, lofted: false };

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
  /** The bare earth of the last two pushes (the cooldown is shorter than the earth's stay, so one sheet would have to jump). */
  private scars: Scar[] = [];
  private scar = 0;
  /** The blocks in the air and the rubble they leave (see pushWreck.ts). */
  private wreck!: Wreck;
  private landed!: (x: number, y: number, z: number, size: number) => void;
  /** The height of the ground and the hold on the caster, bound once (not a new closure every frame). */
  private ground!: Ground;
  private hold!: (height: number | null) => void;
  private landings = 0;
  /** Releases so far: the figure seen from outside throws its arms out when this goes up. */
  private bursts = 0;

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
  /** The caster died while this push was going out: it goes on without them, and does not lift them again when they come back. */
  private fallen = false;
  private sweep = new Sweep<Piece>();
  /** Per building: blocks the front has still to reach, and blocks kept as real bodies. */
  private left = new Map<number, number>();
  private kept = new Map<number, number>();
  /** Real bodies each building may keep, and the smallest block worth drawing at all (m3). */
  private quota = 0;
  private smallest = 0;
  private bodies = 0;
  private struck = new Set<SpellTarget>();
  private felledTo = 0;
  private stampedTo = 0;
  private puffs = 0;
  private rocks = 0;
  private haze = 0;
  private dustedTo = 0;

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
    this.scars = [new Scar(), new Scar()];
    this.wreck = new Wreck();
    this.wreck.prime();
    this.ground = (x, z) => ctx.groundHeight(x, z);
    this.hold = (h) => ctx.player.hover(h);
    // Each piece that comes down is its own small event: heard where it fell (the sound layer
    // spaces them out), and the big ones, and one small one in four, raise dust.
    this.landed = (x, y, z, size) => {
      _p.set(x, y + 0.3, z);
      ctx.sfx.rubble(_p, false, Math.min(1.5, 0.3 + size * 0.4));
      if (size < 1.2 && this.landings++ % 4) return;
      ctx.fx.dust.emit({ count: size < 1.2 ? 2 : 3, pos: _p, spread: size, color: '#b9b0a2', color2: '#8f887e', size: 1.3 + size, life: 1.5, speed: 1.4, drag: 1, grow: 1.5 });
    };
    // In the scene for good (shown once here so the shaders compile; reset hides them).
    ctx.scene.add(this.scars[0].mesh, this.scars[1].mesh, this.ring.mesh, this.wall.mesh, this.front.mesh, this.dome, this.wreck.mesh);
    return [];
  }

  private hideAll() {
    if (!this.built) return;
    this.ring.mesh.visible = this.front.mesh.visible = this.wall.mesh.visible = this.dome.visible = false;
    for (const sc of this.scars) sc.hide();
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
    this.glow(ctx, 0.1 + 0.9 * level * level);
    ctx.addShake(dt * 0.5 * level * level);
  }

  /**
   * The light that builds behind the caster: white, from above and behind, so roofs and
   * treetops below catch a hard edge while the valley round them goes dark. It hangs well
   * over the caster's head, where nothing thrown up can come close enough to burn out.
   */
  private glow(ctx: SpellContext, k: number) {
    const at = ctx.player.pos;
    ctx.camera.getWorldDirection(_dir);
    ctx.light(_p.set(at.x - _dir.x * 6, at.y + 16, at.z - _dir.z * 6), '#eef2ff', 620 * k, 320);
  }

  /**
   * A point on the line of sight, `dist` metres out: where the screen effects are centred.
   * With the view steeply down the line meets the ground first: the point stops there.
   */
  private aheadP = new THREE.Vector3();
  private ahead(ctx: SpellContext, dist: number) {
    const o = ctx.camera.position;
    const d = ctx.camera.getWorldDirection(this.aheadP);
    let t = dist;
    if (d.y < -0.05) {
      const g = ctx.groundHeight(o.x + d.x * dist, o.z + d.z * dist);
      t = Math.min(dist, Math.max(1, (o.y - g - 1) / -d.y));
    }
    return d.multiplyScalar(t).add(o);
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
    this.fallen = false;
    this.frontR = 0;
    this.felledTo = 0;
    this.stampedTo = 0;
    this.puffs = this.rocks = this.haze = 0;
    this.dustedTo = 0;
    this.struck.clear();
    this.cool = PUSH_COOLDOWN;
    this.ringR = this.radius;
    this.plan(ctx);
    // The older of the two sheets of bare earth is laid here, covered, for the front to uncover.
    this.scar = this.scars[0].age < 0 || (this.scars[1].age >= 0 && this.scars[0].age > this.scars[1].age) ? 0 : 1;
    this.scars[this.scar].lay(this.ground, this.center.x, this.center.z, this.radius);
    ctx.sfx.pushRelease(_p.set(at.x, at.y + 1.6, at.z));
    ctx.stats.pushes = (ctx.stats.pushes ?? 0) + 1;
    return true;
  }

  /**
   * Everything the wave will reach, found once, here, not every frame: which buildings it
   * takes, in what order the front meets their blocks, and how many of them the tier can
   * afford to show (as real bodies, or flown from the wreck pool).
   */
  private plan(ctx: SpellContext) {
    const c = this.center, R = this.radius;
    const d = ctx.destructibles;
    const q = tier(ctx);
    const dist = (p: Piece) => Math.hypot(p.mesh.position.x - c.x, p.mesh.position.z - c.z) - p.radius * 0.5;
    const total = new Map<number, number>();
    const left = this.left;
    left.clear();
    this.kept.clear();
    for (const p of d.pieces.values()) {
      if (p.dieAt !== Infinity) continue;
      total.set(p.building, (total.get(p.building) ?? 0) + 1);
      if (dist(p) <= R) left.set(p.building, (left.get(p.building) ?? 0) + 1);
    }
    // A building the edge of the wave only clips is left standing.
    for (const [b, n] of left) if (pushSpares(n, total.get(b) ?? 0)) left.delete(b);
    const sizes: number[] = [];
    this.sweep.load(d.pieces.values(), (p) => {
      if (p.dieAt !== Infinity || !left.has(p.building)) return Infinity;
      const at = dist(p);
      if (at <= R) sizes.push(p.volume);
      return at;
    }, R);
    this.bodies = Math.round(BODIES * q);
    this.quota = Math.max(4, Math.ceil(this.bodies / Math.max(1, left.size)));
    this.wreck.begin(WRECK_MAX * q);
    this.wreck.mesh.castShadow = q > 0.9;
    // More blocks than the tier shows: the smallest go to dust.
    const shown = this.bodies + this.wreck.limit;
    sizes.sort((a, b) => b - a);
    this.smallest = sizes.length > shown ? sizes[shown - 1] : 0;
  }

  /** The instant the wave leaves: the flash, the frozen frame, the kick. */
  private burst(ctx: SpellContext) {
    const c = this.center;
    this.bursts++;
    ctx.sfx.pushWave(c);
    // White, for an instant, with the ink of the impact frame at its heart (the caster); it is gone in a few frames.
    ctx.post.flashColor(0.92, 0.94, 1.0);
    const p = ctx.player.pos;
    ctx.impact(_p.set(p.x, p.y + 1.2, p.z), 2, [0.9, 0.93, 1]);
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
      this.glow(ctx, 1);
      return;
    }
    if (before < PUSH_STILL) this.burst(ctx);
    const t = this.age - PUSH_STILL;
    const prev = this.frontR;
    const r = (this.frontR = frontRadius(t, R, T));
    const speed = frontSpeed(t, R, T);
    if (prev < R) this.sweepWorld(ctx, r, t);
    if (t < T + 0.6) this.carry(ctx, r, dt);
    this.draw(ctx, t, r, r - prev, speed, dt);
    if (t < T + DUST_LAG + 0.2 && dt > 0) this.lateDust(ctx, frontRadius(t - DUST_LAG, R, T));
    const k = Math.min(1, t / T);
    if (t < T) {
      ctx.addShake(dt * (2.2 - 1.2 * k));
      // Daylight comes half way back right behind the flash; the picture stays pale while the wave is out.
      ctx.mood('push', 1 - (1 - PALE) * smooth(t / 0.35), this.ahead(ctx, 70));
      this.glow(ctx, (1 - k) * (1 - k));
    } else {
      // The rest of the colour comes back while the caster watches.
      ctx.mood('push', PALE * (1 - smooth((t - T) / PUSH_WATCH)), this.ahead(ctx, 70));
      this.aftermath(ctx, t - T, dt);
      if (t - T > LINGER) this.age = -1;
    }
  }

  /** What the front does to the world as it passes: `r` is where it is now, `t` seconds after it left. */
  private sweepWorld(ctx: SpellContext, r: number, t: number) {
    const c = this.center, R = this.radius;
    const q = tier(ctx);
    // Buildings, block by block. A slow frame is held to a number of blocks and catches up on the next.
    const n = this.sweep.take(r, (p, dist) => this.tear(ctx, p, dist, t), Math.round(50 + 90 * q));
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
      // Off its feet and back the way the wave is going (its own weight divides this).
      m.push(_imp.set((dx / l) * 1000 * fall, 220 * fall, (dz / l) * 1000 * fall));
    }
    // The grass: scoured ring by ring behind the front.
    while (this.stampedTo + STAMP_STEP * 0.5 <= r) {
      const ringR = this.stampedTo + STAMP_STEP * 0.5;
      this.stampedTo += STAMP_STEP;
      const count = Math.max(4, Math.ceil((Math.PI * 2 * ringR) / (STAMP_R * 0.95)));
      const off = ringR * 0.37;
      for (let i = 0; i < count; i++) {
        const a = off + (i / count) * Math.PI * 2;
        // Bare earth with no heat (a full burn would set the valley alight); half a burn where there is no scour.
        const gx = c.x + Math.cos(a) * ringR, gz = c.z + Math.sin(a) * ringR;
        if (ctx.grass.scour) ctx.grass.scour(gx, gz, STAMP_R);
        else ctx.grass.burn(gx, gz, STAMP_R, 0.5);
      }
    }
  }

  private get share() {
    return (this.radius - 60) / 60;
  }

  /**
   * One building block meets the front: it is torn off and thrown up and out, to land near
   * the rim. A few of each building stay real bodies (they knock into things and pile up);
   * the rest leave the physics and are flown from the wreck pool.
   */
  private tear(ctx: SpellContext, p: Piece, dist: number, t: number) {
    const d = ctx.destructibles;
    const b = p.building;
    const left = (this.left.get(b) ?? 1) - 1;
    this.left.set(b, left);
    if (d.pieces.has(p.id) && p.dieAt === Infinity) {
      const c = this.center;
      const pos = p.mesh.position;
      let dx = pos.x - c.x, dz = pos.z - c.z;
      const l = Math.hypot(dx, dz);
      if (l < 0.5) {
        const a = Math.random() * Math.PI * 2;
        dx = Math.cos(a);
        dz = Math.sin(a);
      } else {
        dx /= l;
        dz /= l;
      }
      const th = pushThrow(Math.max(0, dist), t, this.radius, this.travel, Math.random(), Math.random(), _throw);
      // Blocks from high up get a little more lift: the roof goes first and highest.
      const up = th.up + Math.min(5, Math.max(0, pos.y - c.y) * 0.3);
      const side = (Math.random() - 0.5) * 6;
      const vx = dx * th.out - dz * side, vz = dz * th.out + dx * side;
      const kept = this.kept.get(b) ?? 0;
      if (p.volume >= Math.max(this.smallest, 0.1) && kept < this.quota && d.looseCount < this.bodies) {
        this.kept.set(b, kept + 1);
        d.makeDynamic(p);
        p.body.setLinvel({ x: vx, y: up, z: vz }, true);
        p.body.setAngvel({ x: (Math.random() - 0.5) * 9, y: (Math.random() - 0.5) * 9, z: (Math.random() - 0.5) * 9 }, true);
      } else {
        if (p.volume >= this.smallest && this.wreck.room) {
          // Its own size and colour, as a box.
          let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
          for (const v of p.local) {
            if (v.x < x0) x0 = v.x;
            if (v.x > x1) x1 = v.x;
            if (v.y < y0) y0 = v.y;
            if (v.y > y1) y1 = v.y;
            if (v.z < z0) z0 = v.z;
            if (v.z > z1) z1 = v.z;
          }
          _box.set(Math.max(0.14, x1 - x0), Math.max(0.14, y1 - y0), Math.max(0.14, z1 - z0));
          _dir.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
          this.wreck.add(pos, p.mesh.quaternion, _box, p.base, vx, up, vz, _dir, 2 + Math.random() * 6);
        }
        d.removePiece(p);
      }
    }
    // The last of this building the wave reaches: whatever of it stands outside the circle
    // lets go, and its rubble may be merged into one mesh again once it lies still.
    if (left === 0) d.activateBuilding(b);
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
    const ground = this.ground;
    const k = Math.min(1, t / T);
    const after = Math.max(0, t - T);
    // The bare earth is uncovered just behind the front.
    this.scars[this.scar].uncover(k >= 1 ? 1.2 : Math.max(0, (r - 2) / R));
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
    while (this.puffs >= 9) {
      this.puffs -= 9;
      const count = Math.max(3, Math.round((2.5 * r) / 13));
      for (let i = 0; i < count; i++) {
        const a = yaw - 1.25 + ((i + Math.random()) / count) * 2.5;
        const x = c.x + Math.cos(a) * (r - 3), z = c.z + Math.sin(a) * (r - 3);
        _p.set(x, ctx.groundHeight(x, z) + 1.5, z);
        // They leave at the front's own pace and fall behind slowly: the foot of the wall, not a trail across the circle.
        _v.set(Math.cos(a) * speed * 0.8, 2.5 + Math.random() * 3, Math.sin(a) * speed * 0.8);
        ctx.vol.emit({ pos: _p, spread: 2, vel: _v, speed: 2, size: 2.2 + r * 0.03, grow: 1.4, life: 1.5, drag: 0.9, buoyancy: 1.3, fadeAt: 0.4, color: Math.random() < 0.5 ? '#d6ccba' : '#b9ae9b' });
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

  /** The scoured ground gives up its dust a moment after the front has gone over it: `r` is where the front was then. */
  private lateDust(ctx: SpellContext, r: number) {
    if (r - this.dustedTo < 6) return;
    const from = this.dustedTo;
    this.dustedTo = r;
    const c = this.center;
    ctx.camera.getWorldDirection(_dir);
    const yaw = Math.atan2(_dir.z, _dir.x);
    const count = Math.max(2, Math.round(((2.6 * r) / 11) * ctx.fx.dust.budget));
    for (let i = 0; i < count; i++) {
      const a = yaw - 1.3 + ((i + Math.random()) / count) * 2.6;
      const rr = from + Math.random() * (r - from);
      const x = c.x + Math.cos(a) * rr, z = c.z + Math.sin(a) * rr;
      _p.set(x, ctx.groundHeight(x, z) + 0.5, z);
      _v.set(Math.cos(a) * 3, 1.6 + Math.random() * 1.6, Math.sin(a) * 3);
      ctx.fx.dust.emit({ count: 1, pos: _p, spread: 2.5, vel: _v, color: '#d2c8b6', color2: '#a79d8b', size: 3 + rr * 0.025, life: 2.4, speed: 0.8, drag: 0.5, grow: 1.9 });
    }
  }

  /** After the front has stopped: dust hangs over the rim and the bare ground while the last pieces come down. */
  private aftermath(ctx: SpellContext, after: number, dt: number) {
    const c = this.center, R = this.radius;
    ctx.camera.getWorldDirection(_dir);
    const yaw = Math.atan2(_dir.z, _dir.x);
    if (dt <= 0) return;
    // Dust hangs over the rim and drifts up off the bare ground, thinning out.
    const left = 1 - after / LINGER;
    this.haze += dt * 11 * left;
    while (this.haze >= 1) {
      this.haze -= 1;
      const a = yaw + (Math.random() - 0.5) * 2.8, rr = R * (Math.random() < 0.65 ? 0.86 + Math.random() * 0.16 : 0.45 + Math.random() * 0.4);
      const x = c.x + Math.cos(a) * rr, z = c.z + Math.sin(a) * rr;
      ctx.vol.emit({ pos: _p.set(x, ctx.groundHeight(x, z) + 1.5, z), spread: 3, vel: _v.set(Math.cos(a) * 1.5, 1.2 + Math.random(), Math.sin(a) * 1.5), speed: 0.8, size: 3 + Math.random() * 3 + R * 0.015, grow: 1.5, life: 4.2, drag: 0.4, buoyancy: 0.25, fadeAt: 0.3, color: '#c9bfae' });
    }
  }

  // ------------------------------------------------------------------ every frame

  update(ctx: SpellContext, dt: number) {
    this.time += dt;
    this.cool = Math.max(0, this.cool - dt);
    if (ctx.player.dead) {
      if (this.gathering) this.endGather(0.1);
      if (this.age >= 0) this.fallen = true;
    }
    // The caster: up while the charge builds, through the stillness, the wave and the watching; then down.
    const up = pushHolds(this.phase, this.fallen);
    const aloft = !!(ctx.player as { hovering?: boolean }).hovering;
    // Nothing can have been gathered before warm-up built the pieces.
    if (!this.built) return;
    this.lift.update(dt, up, aloft, ctx.player.dead, this.hold);
    if (this.lift.mine) {
      const share = this.lift.lev.share;
      ctx.viewLift(-VIEW_DOWN * share);
      // Arms come up with the charge, are wide through the wave and the watching, and fall with the descent.
      const ph = this.phase;
      const raise = this.gathering ? 0.25 + 0.75 * this.level : this.age >= 0 && ph !== 'settle' ? 1 : 0.6 * share;
      ctx.castView?.(share, raise, this.bursts);
    }
    if (this.gathering) this.gather(ctx, dt);
    if (this.age >= 0) this.run(ctx, dt);
    this.wreck.update(dt, this.ground, this.landed);
    // The ring: there while the charge builds and until the front has crossed it.
    const wantRing = this.gathering || (this.age >= 0 && this.frontR < this.radius - 1);
    if (!wantRing) this.ringFade = Math.max(0, this.ringFade - dt * (this.age >= 0 ? 4 : 2));
    this.ring.mesh.visible = this.ringFade > 0.01;
    if (this.ring.mesh.visible) {
      const c = this.center, r = this.ringR, w = 1.5 + r * 0.055;
      this.ring.lay(this.ground, c.x, c.z, Math.max(0, r - w), r, 0.5);
      const u = this.ring.mat.uniforms;
      u.uTime.value = this.time;
      u.uFade.value = this.ringFade;
      u.uReady.value = smooth((this.level - PUSH_MIN_CHARGE + 0.03) / 0.06);
      u.uLevel.value = this.level;
    }
    // The bare earth stays for a while, then the ground takes it back.
    for (const sc of this.scars) sc.update(dt);
  }

  reset(ctx: SpellContext) {
    this.endGather(0.1);
    this.level = 0;
    this.cool = 0;
    this.age = -1;
    this.fallen = false;
    this.frontR = 0;
    this.ringFade = 0;
    this.sweep.clear();
    this.left.clear();
    this.kept.clear();
    this.struck.clear();
    if (this.built) this.wreck.clear();
    // Set the caster down, but only if Push is the one holding them.
    if (this.lift.mine) ctx.player.hover(null);
    this.lift.reset();
    this.hideAll();
    ctx.stats.pushes = ctx.stats.pushBlocks = ctx.stats.pushTrees = 0;
  }
}

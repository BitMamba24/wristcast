// What a hit leaves on the ground and in the air, shared by every spell: a shock ring that
// hugs the terrain and stands up at its front, streaks and embers thrown out of the blast,
// a skirt of dust, and a scorch that glows and cools. Everything here is built once and
// reused; nothing is created while the game runs.

import * as THREE from 'three';
import { SlotPool } from '../pool';
import type { SpellContext } from './types';

// ---------------------------------------------------------------- pure parts (unit-tested)

/** Radius of a shock ring `t` (0..1) of the way through its life: out fast, then it creeps. */
export function ringRadius(t: number, maxR: number) {
  const k = Math.min(1, Math.max(0, t));
  return maxR * (1 - Math.pow(1 - k, 2.2));
}

/** Height (m) of the standing front of a ring that reaches `maxR` metres. */
export function lipHeight(maxR: number) {
  return Math.min(3.4, Math.max(0.45, maxR * 0.075));
}

/**
 * Share of the secondary motion (streaks, embers, dust) a quality tier spawns, from the
 * particle budget the game gives it: all on High, most on Medium, a third on Low.
 */
export function tierShare(budget: number) {
  return budget >= 0.95 ? 1 : budget >= 0.7 ? 0.7 : 0.3;
}

/** How fast air eats a mote's speed (1/s). The vertex shader uses the same number. */
export const MOTE_DRAG = 1.6;

/**
 * Where a mote is `t` seconds after it left `p0` at velocity `v`: drag eats the speed and
 * `gravity` pulls it down (embers have a negative one and rise). Mirrors the vertex shader.
 */
export function motePosition(out: THREE.Vector3, p0: THREE.Vector3, v: THREE.Vector3, t: number, gravity: number) {
  const e = (1 - Math.exp(-MOTE_DRAG * t)) / MOTE_DRAG;
  return out.set(p0.x + v.x * e, p0.y + v.y * e - 0.5 * gravity * t * t, p0.z + v.z * e);
}

// ---------------------------------------------------------------- the shock ring

const SEG = 64;
const COS = new Float32Array(SEG + 1);
const SIN = new Float32Array(SEG + 1);
for (let i = 0; i <= SEG; i++) {
  COS[i] = Math.cos((i / SEG) * Math.PI * 2);
  SIN[i] = Math.sin((i / SEG) * Math.PI * 2);
}

/**
 * A ring of light racing out along the ground. Three rows of vertices: the tail and the
 * front lie on the terrain, the third stands up from the front and leans outward, so the
 * ring still reads from eye height through tall grass, where a flat one is edge-on.
 */
class GroundRing {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private attr: THREE.BufferAttribute;
  private mat: THREE.ShaderMaterial;
  private cx = 0;
  private cy = 0;
  private cz = 0;
  private maxR = 1;
  private life = 0.6;
  private age = 0;
  private hug = true;
  private lip = 1;

  constructor() {
    const n = (SEG + 1) * 3;
    this.pos = new Float32Array(n * 3);
    const uv = new Float32Array(n * 2);
    const index: number[] = [];
    for (let i = 0; i <= SEG; i++) {
      for (let r = 0; r < 3; r++) {
        uv[(i * 3 + r) * 2] = i / SEG;
        uv[(i * 3 + r) * 2 + 1] = r / 2;
      }
      if (i === SEG) break;
      for (let r = 0; r < 2; r++) {
        const a = i * 3 + r, b = a + 3;
        index.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uT: { value: 0 }, uColor: { value: new THREE.Color(1.5, 0.7, 0.22) }, uSeed: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uT, uSeed; uniform vec3 uColor; varying vec2 vUv;
        void main() {
          float a = vUv.x * 6.2832;
          // The edges wobble round the ring, as a brush would.
          float wob = sin(a * 7.0 + uSeed) * 0.5 + sin(a * 17.0 + uSeed * 2.3) * 0.3 + sin(a * 41.0 + uSeed * 0.7) * 0.2;
          vec3 col; float al;
          if (vUv.y <= 0.5) {
            // On the ground: a flat band with a ragged tail and a hot line at the front.
            float k = vUv.y * 2.0;
            float body = smoothstep(0.34 + wob * 0.16, 0.4 + wob * 0.16, k);
            float line = smoothstep(0.8, 0.86, k);
            col = uColor * (body * 0.7 + line * 0.9) + vec3(0.45, 0.4, 0.3) * line * (1.0 - uT);
            al = max(body * 0.75, line);
          } else {
            // Standing: a flat tone between a hot foot and a drawn, scalloped crest line.
            float k = (vUv.y - 0.5) * 2.0;
            float crest = 0.66 + wob * 0.28;
            float body = smoothstep(crest, crest - 0.04, k);
            float edge = body * smoothstep(crest - 0.16, crest - 0.1, k);
            float foot = smoothstep(0.24, 0.14, k);
            col = uColor * (body * 0.45 + edge * 0.9 + foot * 0.8);
            al = max(body * 0.5, max(edge, foot));
          }
          // Full strength while it races out, gone as it slows.
          gl_FragColor = vec4(col, al * smoothstep(1.0, 0.5, uT));
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 7;
    this.mesh.userData.fxPool = true;
    this.mesh.userData.noAO = true;
  }

  start(ctx: SpellContext, at: THREE.Vector3, maxR: number, color: THREE.Color, life: number, lip: number) {
    this.cx = at.x;
    this.cy = at.y;
    this.cz = at.z;
    this.maxR = maxR;
    this.life = life;
    this.age = 0;
    this.lip = lipHeight(maxR) * lip;
    // A blast in the air keeps its ring level, lifted only where the ground rises to meet it.
    this.hug = at.y - ctx.groundHeight(at.x, at.z) < 2.5;
    (this.mat.uniforms.uColor.value as THREE.Color).copy(color);
    this.mat.uniforms.uSeed.value = Math.random() * 20;
    this.mesh.visible = true;
    this.update(ctx, 0);
  }

  /** Returns false once finished. */
  update(ctx: SpellContext, dt: number) {
    this.age += dt;
    const t = Math.min(1, this.age / this.life);
    this.mat.uniforms.uT.value = t;
    const r = ringRadius(t, this.maxR);
    const band = Math.min(5, Math.max(0.8, this.maxR * 0.16)) * (0.5 + 0.5 * t);
    const tail = Math.max(0, r - band);
    const h = this.lip * (1 - 0.45 * t);
    const lean = r + h * 0.55;
    const p = this.pos;
    const level = this.cy - 0.5;
    for (let i = 0; i <= SEG; i++) {
      const c = COS[i], s = SIN[i];
      const x = this.cx + c * r, z = this.cz + s * r;
      let y = ctx.groundHeight(x, z);
      let yt = ctx.groundHeight(this.cx + c * tail, this.cz + s * tail);
      if (!this.hug) {
        y = Math.max(y, level);
        yt = Math.max(yt, level);
      }
      const o = i * 9;
      p[o] = this.cx + c * tail;
      p[o + 1] = yt + 0.14;
      p[o + 2] = this.cz + s * tail;
      p[o + 3] = x;
      p[o + 4] = y + 0.14;
      p[o + 5] = z;
      p[o + 6] = this.cx + c * lean;
      p[o + 7] = y + 0.14 + h;
      p[o + 8] = this.cz + s * lean;
    }
    this.attr.needsUpdate = true;
    return t < 1;
  }
}

// ---------------------------------------------------------------- streaks and embers

const MOTES = 1200;

/**
 * Small bright things in flight: streaks of debris thrown out of a blast and embers that
 * drift up after a fire. One instanced mesh; each mote's whole flight is worked out in the
 * vertex shader from where and when it started, so the game only writes a mote once.
 */
class Motes {
  readonly mesh: THREE.Mesh;
  private p0 = new Float32Array(MOTES * 3);
  private v = new Float32Array(MOTES * 3);
  private born = new Float32Array(MOTES * 2);
  private col = new Float32Array(MOTES * 3);
  private kind = new Float32Array(MOTES * 4);
  private attrs: THREE.InstancedBufferAttribute[];
  private mat: THREE.ShaderMaterial;
  private cursor = 0;
  private dirty = false;
  /** Clock time at which the last mote in flight dies. */
  private until = 0;

  constructor() {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-0.5, -0.5, 0, 0.5, -0.5, 0, -0.5, 0.5, 0, 0.5, 0.5, 0]), 3));
    geo.setIndex([0, 1, 2, 1, 3, 2]);
    const inst = (a: Float32Array, n: number) => new THREE.InstancedBufferAttribute(a, n).setUsage(THREE.DynamicDrawUsage);
    this.attrs = [inst(this.p0, 3), inst(this.v, 3), inst(this.born, 2), inst(this.col, 3), inst(this.kind, 4)];
    geo.setAttribute('aP0', this.attrs[0]);
    geo.setAttribute('aV', this.attrs[1]);
    geo.setAttribute('aBorn', this.attrs[2]);
    geo.setAttribute('aColor', this.attrs[3]);
    geo.setAttribute('aKind', this.attrs[4]);
    geo.instanceCount = MOTES;
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { uTime: { value: 0 } },
      vertexShader: /* glsl */ `
        uniform float uTime;
        attribute vec3 aP0, aV, aColor; attribute vec2 aBorn; attribute vec4 aKind;
        varying vec2 vUv; varying vec3 vColor; varying float vLife;
        void main() {
          float t = uTime - aBorn.x;
          float k = t / max(aBorn.y, 0.001);
          vUv = position.xy + 0.5; vColor = aColor; vLife = k;
          if (t < 0.0 || k >= 1.0) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
          float drag = ${MOTE_DRAG.toFixed(2)};
          float slow = exp(-drag * t);
          vec3 p = aP0 + aV * ((1.0 - slow) / drag);
          p.y -= 0.5 * aKind.z * t * t;
          vec3 vel = aV * slow;
          vel.y -= aKind.z * t;
          // Embers wander sideways as they climb.
          float ph = aBorn.x * 37.0 + aP0.x * 3.1;
          p.x += sin(t * 2.3 + ph) * aKind.w * k;
          p.z += cos(t * 1.9 + ph * 1.7) * aKind.w * k;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          vec2 sv = (modelViewMatrix * vec4(vel, 0.0)).xy;
          float sp = length(sv);
          vec2 dir = sp > 0.0001 ? sv / sp : vec2(0.0, 1.0);
          // Never thinner than a couple of pixels: a far blast still throws things you can see.
          float size = max(aKind.x * (1.0 - 0.55 * k), -mv.z * 0.0036);
          // Drawn along its motion, as a fast thing is.
          float len = size + aKind.y * min(sp * 0.06, 3.2);
          mv.xy += dir * position.y * len + vec2(-dir.y, dir.x) * position.x * size;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vUv; varying vec3 vColor; varying float vLife;
        void main() {
          vec2 q = abs(vUv - 0.5) * 2.0;
          float a = smoothstep(1.0, 0.45, q.x) * smoothstep(1.0, 0.6, q.y);
          // Hot at first, then a deeper tone of its own colour as it dies: fire goes red,
          // wind stays teal, arcane goes violet.
          vec3 col = mix(vColor * 1.2, vColor * vColor * 0.5, smoothstep(0.35, 0.95, vLife));
          gl_FragColor = vec4(col, a * smoothstep(1.0, 0.7, vLife));
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
    this.mesh.userData.fxPool = true;
  }

  /** One mote. `delay` holds it back; `stretch` draws it along its motion; `gravity` below zero rises. */
  spawn(now: number, x: number, y: number, z: number, vx: number, vy: number, vz: number, delay: number, life: number, size: number, c: THREE.Color, heat: number, stretch: number, gravity: number, wobble: number) {
    const i = this.cursor;
    this.cursor = (i + 1) % MOTES;
    this.p0[i * 3] = x;
    this.p0[i * 3 + 1] = y;
    this.p0[i * 3 + 2] = z;
    this.v[i * 3] = vx;
    this.v[i * 3 + 1] = vy;
    this.v[i * 3 + 2] = vz;
    this.born[i * 2] = now + delay;
    this.born[i * 2 + 1] = life;
    this.col[i * 3] = c.r * heat;
    this.col[i * 3 + 1] = c.g * heat;
    this.col[i * 3 + 2] = c.b * heat;
    this.kind[i * 4] = size;
    this.kind[i * 4 + 1] = stretch;
    this.kind[i * 4 + 2] = gravity;
    this.kind[i * 4 + 3] = wobble;
    this.until = Math.max(this.until, now + delay + life);
    this.dirty = true;
  }

  update(now: number) {
    this.mat.uniforms.uTime.value = now;
    this.mesh.visible = now < this.until;
    if (this.dirty) {
      for (const a of this.attrs) a.needsUpdate = true;
      this.dirty = false;
    }
  }

  clear() {
    this.born.fill(0);
    this.until = 0;
    this.dirty = true;
    this.mesh.visible = false;
  }
}

// ---------------------------------------------------------------- the scorch

const GRID = 10;

/** A burnt patch laid over the terrain: charcoal with cracks that glow, cool and fade. */
class Scorch {
  readonly mesh: THREE.Mesh;
  private pos: Float32Array;
  private attr: THREE.BufferAttribute;
  private mat: THREE.ShaderMaterial;
  private life = 1;
  private age = 0;

  constructor() {
    const n = GRID + 1;
    this.pos = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    const index: number[] = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        uv[(j * n + i) * 2] = i / GRID;
        uv[(j * n + i) * 2 + 1] = j / GRID;
        if (i < GRID && j < GRID) {
          const a = j * n + i;
          index.push(a, a + n, a + 1, a + 1, a + n, a + n + 1);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    this.attr = new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.attr);
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(index);
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      uniforms: { uT: { value: 0 }, uSeed: { value: 0 }, uGlow: { value: new THREE.Color(1.5, 0.55, 0.12) }, uShape: { value: 0 }, uLong: { value: 1 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uT, uSeed, uShape, uLong; uniform vec3 uGlow; varying vec2 vUv;
        float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float n2(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y); }
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float hot = pow(1.0 - min(1.0, uT / 0.42), 2.0);
          float gone = smoothstep(1.0, 0.72, uT);
          if (uShape > 1.5) {
            // A furrow: a long burn that thins to a point at both ends, a hot seam down its middle.
            float along = abs(p.x);
            float wide = (0.62 + (n2(vec2(p.x * uLong * 0.9, uSeed)) - 0.5) * 0.5) * smoothstep(1.0, 0.72, along);
            float burnt = smoothstep(wide, wide - 0.16, abs(p.y));
            float seam = smoothstep(0.2, 0.05, abs(p.y + (n2(vec2(p.x * uLong * 1.7, uSeed + 9.0)) - 0.5) * 0.3)) * smoothstep(1.0, 0.6, along);
            vec3 col = mix(vec3(0.1, 0.085, 0.075), uGlow, seam * hot);
            float al = max(burnt * 0.8, seam * hot) * gone;
            if (al < 0.01) discard;
            gl_FragColor = vec4(col, al);
            return;
          }
          float r = length(p);
          if (uShape > 0.5) {
            // A gouge wound into the ground: bare soil in spiral arms, bright while fresh.
            float a = atan(p.y, p.x);
            float arm = fract((a / 6.2832) * 3.0 + r * 2.4 + uSeed);
            float groove = smoothstep(0.5, 0.36, abs(arm - 0.5)) * smoothstep(0.92, 0.7, r) * smoothstep(0.05, 0.16, r);
            float pit = smoothstep(0.2, 0.1, r);
            float line = smoothstep(0.1, 0.03, abs(abs(arm - 0.5) - 0.42)) * smoothstep(0.92, 0.7, r);
            vec3 col = mix(vec3(0.3, 0.23, 0.15), vec3(0.19, 0.14, 0.1), max(pit, line));
            col = mix(col, uGlow, line * hot * 0.9);
            float al = max(max(groove, pit) * 0.78, line * hot) * gone;
            if (al < 0.01) discard;
            gl_FragColor = vec4(col, al);
            return;
          }
          vec2 d = p / max(r, 0.001);
          // A ragged rim: flat charcoal, darker at the heart.
          float edge = 0.6 + n2(d * 1.7 + uSeed) * 0.3 + n2(d * 5.0 + uSeed * 3.0) * 0.1;
          float burnt = smoothstep(edge, edge - 0.07, r);
          float heart = smoothstep(edge * 0.55, edge * 0.5, r);
          // Cracks run through it and glow while the ground is hot.
          float cell = abs(n2(p * 4.6 + uSeed) - 0.5);
          float crack = smoothstep(0.04, 0.014, cell) * smoothstep(edge, edge * 0.35, r);
          vec3 col = mix(vec3(0.1, 0.085, 0.075), vec3(0.045, 0.04, 0.04), heart);
          col = mix(col, uGlow, crack * hot);
          float al = max(burnt * 0.8, crack * hot) * gone;
          if (al < 0.01) discard;
          gl_FragColor = vec4(col, al);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.userData.fxPool = true;
    this.mesh.userData.noAO = true;
  }

  /**
   * `shape`: 0 a round burn, 1 a spiral gouge, 2 a furrow `half` metres each way along
   * (`dx`, `dz`) and `radius` metres to each side.
   */
  start(ctx: SpellContext, at: THREE.Vector3, radius: number, life: number, glow: THREE.Color, shape = 0, dx = 1, dz = 0, half = radius) {
    const n = GRID + 1;
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const u = (i / GRID - 0.5) * 2 * half, v = (j / GRID - 0.5) * 2 * radius;
        const x = at.x + dx * u - dz * v, z = at.z + dz * u + dx * v;
        const o = (j * n + i) * 3;
        this.pos[o] = x;
        this.pos[o + 1] = ctx.groundHeight(x, z) + 0.05;
        this.pos[o + 2] = z;
      }
    }
    this.attr.needsUpdate = true;
    this.life = life;
    this.age = 0;
    this.mat.uniforms.uT.value = 0;
    this.mat.uniforms.uSeed.value = Math.random() * 40;
    (this.mat.uniforms.uGlow.value as THREE.Color).copy(glow);
    this.mat.uniforms.uShape.value = shape;
    this.mat.uniforms.uLong.value = half / Math.max(0.1, radius);
    this.mesh.visible = true;
  }

  update(dt: number) {
    this.age += dt;
    this.mat.uniforms.uT.value = Math.min(1, this.age / this.life);
    return this.age < this.life;
  }
}

// ---------------------------------------------------------------- the kit

const RINGS = 8;
const SCORCHES = 8;
export const FIRE = new THREE.Color(1.5, 0.7, 0.22);
export const ARCANE = new THREE.Color(0.9, 0.52, 1.65);
const DUST = new THREE.Color('#b3a48a');
const tmp = new THREE.Vector3();
const tmpV = new THREE.Vector3();
const tmpC = new THREE.Color();

class Aftermath {
  private rings: GroundRing[] = [];
  private ringSlots = new SlotPool(RINGS);
  private scorches: Scorch[] = [];
  private scorchSlots = new SlotPool(SCORCHES);
  private motes: Motes | null = null;
  private time = 0;
  private share = 1;

  /** Builds the pools and puts them in the scene, shown, so the warm-up compiles their shaders. */
  init(ctx: SpellContext) {
    if (this.motes) return;
    this.motes = new Motes();
    ctx.scene.add(this.motes.mesh);
    for (let i = 0; i < RINGS; i++) {
      const r = new GroundRing();
      this.rings.push(r);
      ctx.scene.add(r.mesh);
    }
    for (let i = 0; i < SCORCHES; i++) {
      const s = new Scorch();
      this.scorches.push(s);
      ctx.scene.add(s.mesh);
    }
  }

  /** Low spawns far less and keeps fewer rings and scorches alive at once. */
  private tier(ctx: SpellContext) {
    this.share = tierShare(ctx.fx.sparks.budget);
    this.ringSlots.limit = this.share >= 1 ? RINGS : this.share > 0.5 ? 6 : 4;
    this.scorchSlots.limit = this.share >= 1 ? SCORCHES : this.share > 0.5 ? 6 : 3;
  }

  /** A shock ring out to `maxR` metres along the ground. `lip` scales its standing front. */
  ring(ctx: SpellContext, at: THREE.Vector3, maxR: number, color: THREE.Color = FIRE, life = 0.6, lip = 1) {
    this.init(ctx);
    this.tier(ctx);
    const slot = this.ringSlots.acquire(life);
    if (slot) this.rings[slot.index].start(ctx, at, maxR, color, life, lip);
  }

  /** Bright streaks thrown out and up from a hit of `size` metres. */
  streaks(ctx: SpellContext, at: THREE.Vector3, size: number, count: number, color: THREE.Color = FIRE, speed = 1) {
    this.init(ctx);
    this.tier(ctx);
    const n = Math.round(count * this.share);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      const up = 0.15 + Math.random() * 0.85;
      const flat = Math.sqrt(1 - up * up * 0.8);
      const sp = (9 + size * 2.1) * (0.55 + Math.random() * 0.9) * speed;
      this.motes!.spawn(this.time, at.x + Math.cos(a) * size * 0.12, at.y + 0.2 + Math.random() * size * 0.1, at.z + Math.sin(a) * size * 0.12,
        Math.cos(a) * flat * sp, up * sp, Math.sin(a) * flat * sp, Math.random() * 0.05, 0.4 + Math.random() * 0.5, 0.05 + size * 0.008, color, 0.9 + Math.random() * 0.4, 1, 11, 0);
    }
  }

  /** Embers that lift off the ground within `radius` metres over the next `seconds`. */
  embers(ctx: SpellContext, at: THREE.Vector3, radius: number, count: number, seconds: number, color: THREE.Color = FIRE) {
    this.init(ctx);
    this.tier(ctx);
    const n = Math.round(count * this.share);
    const gy = ctx.groundHeight(at.x, at.z);
    const grounded = at.y - gy < 2.5;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      // Out to well past the fire, so they show round the smoke and not only behind it.
      const r = Math.sqrt(Math.random()) * radius * 1.5;
      const x = at.x + Math.cos(a) * r, z = at.z + Math.sin(a) * r;
      const y = grounded ? ctx.groundHeight(x, z) + 0.15 + Math.random() * 0.5 : at.y + (Math.random() - 0.5) * radius * 0.5;
      const out = 0.4 + Math.random() * 1.4;
      this.motes!.spawn(this.time, x, y, z, Math.cos(a) * out, 1.8 + Math.random() * 3.4 + radius * 0.12, Math.sin(a) * out,
        Math.random() * seconds, 1.9 + Math.random() * 2.4, 0.08 + Math.random() * 0.09, color, 0.85 + Math.random() * 0.5, 0.3, -(0.4 + Math.random() * 1.0), 0.5 + Math.random() * 1.2);
    }
  }

  /** A skirt of dust rolling outward along the ground from a hit of `size` metres. */
  dust(ctx: SpellContext, at: THREE.Vector3, size: number, color: THREE.Color = DUST) {
    this.tier(ctx);
    const gy = ctx.groundHeight(at.x, at.z);
    if (at.y - gy > Math.max(2.5, size)) return;
    const n = Math.round(Math.min(26, 8 + size * 1.5) * this.share);
    const off = Math.random() * 6.28;
    for (let i = 0; i < n; i++) {
      const a = off + (i / n) * Math.PI * 2;
      const sp = size * (1.5 + Math.random() * 1.0);
      const x = at.x + Math.cos(a) * size * 0.3, z = at.z + Math.sin(a) * size * 0.3;
      tmpC.copy(color).multiplyScalar(0.85 + Math.random() * 0.3);
      ctx.fx.dust.emit({ count: 1, pos: tmp.set(x, ctx.groundHeight(x, z) + 0.3 + size * 0.04, z), spread: size * 0.1, vel: tmpV.set(Math.cos(a) * sp, 0.4 + size * 0.05, Math.sin(a) * sp), speed: 0.4, color: tmpC, size: Math.min(2.4, 0.9 + size * 0.2), life: 0.9 + size * 0.07, drag: 2.6, grow: 2.2 });
    }
  }

  /**
   * A scorch of `radius` metres that stays `seconds`; its cracks glow in `glow` at first.
   * `spiral` makes it a gouge wound into the soil instead (the Rasengan's mark).
   */
  scorch(ctx: SpellContext, at: THREE.Vector3, radius: number, seconds: number, glow: THREE.Color = FIRE, spiral = false) {
    this.init(ctx);
    this.tier(ctx);
    if (at.y - ctx.groundHeight(at.x, at.z) > 2.5) return;
    const slot = this.scorchSlots.acquire(seconds);
    if (slot) this.scorches[slot.index].start(ctx, at, radius, seconds, glow, spiral ? 1 : 0);
  }

  /** A burnt furrow along the ground from `a` to `b`, `width` metres across: a beam's or a blade's line. */
  furrow(ctx: SpellContext, a: THREE.Vector3, b: THREE.Vector3, width: number, seconds: number, glow: THREE.Color = FIRE) {
    this.init(ctx);
    this.tier(ctx);
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz);
    if (len < 0.5) return;
    const slot = this.scorchSlots.acquire(seconds);
    if (slot) this.scorches[slot.index].start(ctx, tmp.set((a.x + b.x) / 2, 0, (a.z + b.z) / 2), width / 2, seconds, glow, 2, dx / len, dz / len, len / 2);
  }

  /**
   * A handful of streaks thrown one way: sparks off a blade, air torn off a fast orb.
   * `vel` is the mean velocity, `scatter` (m/s) how far each strays from it.
   */
  spray(ctx: SpellContext, at: THREE.Vector3, vel: THREE.Vector3, scatter: number, count: number, color: THREE.Color = FIRE, life = 0.4, size = 0.06, gravity = 6) {
    this.init(ctx);
    this.tier(ctx);
    // Rounded by chance, so a single streak a frame still thins out on Low.
    const n = Math.floor(count * this.share + Math.random());
    for (let i = 0; i < n; i++) {
      this.motes!.spawn(this.time, at.x, at.y, at.z, vel.x + (Math.random() - 0.5) * 2 * scatter, vel.y + (Math.random() - 0.5) * 2 * scatter, vel.z + (Math.random() - 0.5) * 2 * scatter,
        Math.random() * 0.04, life * (0.6 + Math.random() * 0.8), size * (0.7 + Math.random() * 0.6), color, 0.9 + Math.random() * 0.4, 1, gravity, 0);
    }
  }

  update(ctx: SpellContext, dt: number) {
    if (!this.motes) return;
    this.time += dt;
    this.motes.update(this.time);
    for (let i = 0; i < RINGS; i++) {
      if (!this.ringSlots.isActive(i)) continue;
      if (!this.rings[i].update(ctx, dt)) {
        this.rings[i].mesh.visible = false;
        this.ringSlots.release(i);
      }
    }
    for (let i = 0; i < SCORCHES; i++) {
      if (!this.scorchSlots.isActive(i)) continue;
      if (!this.scorches[i].update(dt)) {
        this.scorches[i].mesh.visible = false;
        this.scorchSlots.release(i);
      }
    }
  }

  /** Everything gone at once (R, and after the warm-up). */
  clear() {
    this.motes?.clear();
    for (const r of this.rings) r.mesh.visible = false;
    for (const s of this.scorches) s.mesh.visible = false;
    this.ringSlots.clear();
    this.scorchSlots.clear();
  }
}

/** The one shared kit. Spells call it; `updateBlasts` and `clearBlasts` run it. */
export const aftermath = new Aftermath();

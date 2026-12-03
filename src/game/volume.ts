// Solid, billowing fire, smoke and mist. Each puff is one camera-facing quad shaded as a
// lumpy ball: a noise-bent outline, toon-banded light from the sun, a dark rim, and a
// temperature that runs a colour ramp (white-hot core, yellow, orange, dark red, then the
// puff's own smoke colour). Puffs are opaque cut-outs that write depth, so they overlap like
// painted clouds, need no sorting to look right, and never pile up as blended overdraw.
// They do not fade: they erode (noise eats them from the rim inward) and shrink.

import * as THREE from 'three';

export const PALETTE = { fire: 0, frost: 1, arcane: 2, star: 3 } as const;

export interface PuffOptions {
  pos: THREE.Vector3;
  count?: number;
  /** Random offset around `pos` (m); `spreadY` overrides the vertical part. */
  spread?: number;
  spreadY?: number;
  vel?: THREE.Vector3;
  /** Random outward speed (m/s). */
  speed?: number;
  /** Radius in metres. */
  size: number;
  /** How much it swells over its life (1 = doubles). */
  grow?: number;
  life: number;
  /** Starting temperature: 0 smoke, 0.5 dull red, 1 yellow, above 1.2 a white core. */
  heat?: number;
  /** Temperature lost per second. */
  cool?: number;
  /** Smoke colour once cold (linear). */
  color?: THREE.ColorRepresentation;
  palette?: number;
  /** 0 = a ball, 1 = a tall licking flame. */
  flame?: number;
  drag?: number;
  /** Upward acceleration (m/s2); negative sinks. */
  buoyancy?: number;
  /** Fraction of life after which it starts to erode (default 0.5). */
  fadeAt?: number;
  /** Rides along with this point, and turns round it at `swirl` rad/s. */
  anchor?: { x: number; z: number };
  swirl?: number;
}

const VERT = /* glsl */ `
  attribute vec4 iPosSize;
  attribute vec4 iA;      // heat, seed, erode, flame
  attribute vec4 iB;      // smoke rgb, palette
  uniform float uFogDensity;
  varying vec2 vP;
  varying vec4 vA;
  varying vec4 vB;
  varying float vFog;
  void main() {
    vec4 mv = viewMatrix * vec4(iPosSize.xyz, 1.0);
    // A puff over the eye would blank the screen: it shrinks away as it comes close.
    float near = smoothstep(1.0, 1.0 + max(3.5, iPosSize.w * 1.3), -mv.z);
    float s = iPosSize.w * near;
    float flame = iA.w;
    mv.xy += position.xy * s * vec2(1.0, 1.0 + flame * 0.9);
    mv.y += flame * s * 0.8;
    vP = position.xy;
    vA = iA;
    vB = iB;
    float fd = uFogDensity * length(mv.xyz);
    vFog = 1.0 - exp(-fd * fd);
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG = /* glsl */ `
  uniform float uTime;
  uniform vec3 uSunV;
  uniform vec3 uFogColor;
  uniform float uDim;
  varying vec2 vP;
  varying vec4 vA;
  varying vec4 vB;
  varying float vFog;
  float vh(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float vn(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(vh(i), vh(i + vec2(1.0, 0.0)), f.x), mix(vh(i + vec2(0.0, 1.0)), vh(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  vec3 ramp(float T, float pal, vec3 cold) {
    vec3 c1, c2, c3, c4;
    if (pal < 0.5) { c1 = vec3(0.50, 0.055, 0.02); c2 = vec3(1.25, 0.30, 0.035); c3 = vec3(1.75, 0.85, 0.13); c4 = vec3(2.3, 1.8, 0.85); }
    else if (pal < 1.5) { c1 = vec3(0.30, 0.55, 0.92); c2 = vec3(0.55, 0.9, 1.35); c3 = vec3(1.1, 1.55, 1.9); c4 = vec3(2.0, 2.2, 2.3); }
    else if (pal < 2.5) { c1 = vec3(0.16, 0.03, 0.36); c2 = vec3(0.62, 0.16, 1.3); c3 = vec3(1.35, 0.6, 1.9); c4 = vec3(2.2, 1.9, 2.4); }
    else { c1 = vec3(0.42, 0.07, 0.2); c2 = vec3(1.15, 0.32, 0.5); c3 = vec3(1.8, 1.05, 0.85); c4 = vec3(2.3, 2.1, 1.7); }
    vec3 c = cold;
    c = mix(c, c1, smoothstep(0.14, 0.34, T));
    c = mix(c, c2, smoothstep(0.32, 0.58, T));
    c = mix(c, c3, smoothstep(0.60, 0.83, T));
    c = mix(c, c4, smoothstep(0.92, 1.20, T));
    return c;
  }
  void main() {
    float heat = vA.x, seed = vA.y, erode = vA.z, flame = vA.w;
    vec2 sp = vP;
    float up = vP.y * 0.5 + 0.5;
    // A flame narrows to a wavering point.
    sp.x += flame * sin(vP.y * 3.5 + uTime * 9.0 + seed * 40.0) * 0.16 * up;
    sp.x *= 1.0 + flame * up * 1.9;
    float r = length(sp);
    if (r > 1.0) discard;
    vec2 dir = sp / max(r, 1e-4);
    float n1 = vn(dir * 1.7 + seed * 23.0 + uTime * 0.22);
    float rim = 0.58 + 0.42 * n1;
    #ifdef FINE
    // Smaller lumps on the outline, so a puff reads as a billow and not a boulder.
    rim = 0.5 + 0.34 * n1 + 0.16 * vn(dir * 4.6 + seed * 71.0 - uTime * 0.3);
    #endif
    float d = r / rim;
    vec2 np = vP * 1.7 + seed * 57.0;
    np.y -= uTime * (0.22 + flame * 2.2 + min(heat, 1.0) * 0.5);
    float n2 = vn(np);
    #ifdef FINE
    // Bend the finer folds around the rising lobe. Both scales move with the plume.
    vec2 fold = np * 2.8 + vec2(n2, -n2) * 2.6;
    n2 = n2 * 0.58 + vn(fold + 11.0) * 0.42;
    #endif
    float cut = 1.0 - d - erode * (0.5 + n2) * 2.0;
    if (cut < 0.0) discard;
    float z = sqrt(max(0.0, 1.0 - min(d, 1.0) * min(d, 1.0)));
    vec3 N = normalize(vec3(dir * d + (n2 - 0.5) * 1.5, z + 0.3));
    float ndl = dot(N, uSunV) * 0.5 + 0.5 + (n2 - 0.5) * 0.22;
    float band = smoothstep(0.34, 0.38, ndl) * 0.45 + smoothstep(0.6, 0.64, ndl) * 0.55;
    vec3 smoke = vB.rgb * mix(0.5, 1.12, band) * uDim;
    smoke *= mix(1.0, 0.72, smoothstep(0.72, 0.95, d));
    // Creases between the billows.
    smoke *= mix(0.8, 1.0, smoothstep(0.3, 0.42, n2));
    // Fire lights the smoke around it from inside.
    smoke += ramp(0.45, vB.a, vec3(0.0)) * 0.22 * min(heat, 1.0) * (1.0 - d * 0.6);
    smoke = mix(smoke, uFogColor, vFog);
    // Hot seams travel across the shell, while the smoke deepens in the folds.
    float seam = 1.0 - smoothstep(0.025, 0.14, abs(n2 - 0.53));
    float T = heat * (1.18 - 0.6 * d) + ((n2 - 0.5) * 0.92 + 0.18 * seam) * min(heat, 1.0);
    vec3 col = ramp(T, vB.a, smoke);
    gl_FragColor = vec4(col, clamp(cut / max(fwidth(cut), 1e-4), 0.0, 1.0));
  }`;

const STRIDE = 8;

export class VolumeFx {
  readonly mesh: THREE.Mesh;
  /** Share of requested puffs actually spawned (quality setting). */
  budget = 1;
  alive = 0;
  private geo: THREE.InstancedBufferGeometry;
  private mat: THREE.ShaderMaterial;
  private cap: number;
  // Simulation state, one slot per puff.
  private p: Float32Array;
  private v: Float32Array;
  private f: Float32Array; // size0, grow, age, life, heat, cool, seed, flame
  private g: Float32Array; // drag, buoyancy, fadeAt, swirl, r, g, b, palette
  private anchors: ({ x: number; z: number } | null)[];
  private anchorAt: Float32Array;
  private cursor = 0;
  private aPos: THREE.InstancedBufferAttribute;
  private aA: THREE.InstancedBufferAttribute;
  private aB: THREE.InstancedBufferAttribute;
  private order: Uint16Array;
  private depth: Float32Array;
  private tmpColor = new THREE.Color();

  constructor(capacity = 1400) {
    this.cap = capacity;
    this.p = new Float32Array(capacity * 3);
    this.v = new Float32Array(capacity * 3);
    this.f = new Float32Array(capacity * STRIDE);
    this.g = new Float32Array(capacity * STRIDE);
    this.anchors = new Array(capacity).fill(null);
    this.anchorAt = new Float32Array(capacity * 2);
    this.order = new Uint16Array(capacity);
    this.depth = new Float32Array(capacity);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aA = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aB = new THREE.InstancedBufferAttribute(new Float32Array(capacity * 4), 4).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iPosSize', this.aPos);
    geo.setAttribute('iA', this.aA);
    geo.setAttribute('iB', this.aB);
    geo.instanceCount = 0;
    this.geo = geo;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uSunV: { value: new THREE.Vector3(0.4, 0.8, 0.4) }, uFogColor: { value: new THREE.Color('#e6dccb') }, uFogDensity: { value: 0.0033 }, uDim: { value: 1 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: { FINE: 1 },
      alphaToCoverage: true,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
    // The AO pass redraws the scene with one flat material: these quads would show as squares.
    this.mesh.userData.noAO = true;
  }

  /** Two noise octaves inside each puff on the better tiers, one on Low. */
  setFine(on: boolean) {
    const want = on ? { FINE: 1 } : {};
    if ('FINE' in this.mat.defines === on) return;
    this.mat.defines = want;
    this.mat.needsUpdate = true;
  }

  emit(o: PuffOptions) {
    const want = (o.count ?? 1) * this.budget;
    const count = Math.floor(want) + (Math.random() < want - Math.floor(want) ? 1 : 0);
    const col = this.tmpColor.set(o.color ?? '#3a342f');
    const sp = o.spread ?? 0, spy = o.spreadY ?? sp;
    for (let n = 0; n < count; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.cap;
      const i3 = i * 3, i8 = i * STRIDE;
      this.p[i3] = o.pos.x + (Math.random() - 0.5) * sp;
      this.p[i3 + 1] = o.pos.y + (Math.random() - 0.5) * spy;
      this.p[i3 + 2] = o.pos.z + (Math.random() - 0.5) * sp;
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, rr = Math.sqrt(1 - u * u);
      const speed = (o.speed ?? 0) * (0.45 + Math.random() * 0.75);
      this.v[i3] = rr * Math.cos(th) * speed + (o.vel?.x ?? 0);
      this.v[i3 + 1] = u * speed + (o.vel?.y ?? 0);
      this.v[i3 + 2] = rr * Math.sin(th) * speed + (o.vel?.z ?? 0);
      this.f[i8] = o.size * (0.7 + Math.random() * 0.6);
      this.f[i8 + 1] = o.grow ?? 0.6;
      this.f[i8 + 2] = 0;
      this.f[i8 + 3] = o.life * (0.75 + Math.random() * 0.5);
      this.f[i8 + 4] = (o.heat ?? 0) * (0.85 + Math.random() * 0.3);
      this.f[i8 + 5] = o.cool ?? 1;
      this.f[i8 + 6] = Math.random();
      this.f[i8 + 7] = o.flame ?? 0;
      this.g[i8] = o.drag ?? 1.2;
      this.g[i8 + 1] = o.buoyancy ?? 0;
      this.g[i8 + 2] = o.fadeAt ?? 0.5;
      this.g[i8 + 3] = o.swirl ?? 0;
      const shade = 0.85 + Math.random() * 0.3;
      this.g[i8 + 4] = col.r * shade;
      this.g[i8 + 5] = col.g * shade;
      this.g[i8 + 6] = col.b * shade;
      this.g[i8 + 7] = o.palette ?? 0;
      this.anchors[i] = o.anchor ?? null;
      if (o.anchor) {
        this.anchorAt[i * 2] = o.anchor.x;
        this.anchorAt[i * 2 + 1] = o.anchor.z;
      }
    }
  }

  update(dt: number, time: number, camera: THREE.Camera, sunDir: THREE.Vector3, fog: THREE.FogExp2 | null, dim = 1) {
    const { p, v, f, g } = this;
    const e = camera.matrixWorldInverse.elements;
    let n = 0;
    for (let i = 0; i < this.cap; i++) {
      const i8 = i * STRIDE;
      const life = f[i8 + 3];
      if (life <= 0) continue;
      const age = (f[i8 + 2] += dt);
      if (age >= life) {
        f[i8 + 3] = 0;
        this.anchors[i] = null;
        continue;
      }
      const i3 = i * 3;
      const k = Math.max(0, 1 - g[i8] * dt);
      v[i3] *= k;
      v[i3 + 1] = v[i3 + 1] * k + g[i8 + 1] * dt;
      v[i3 + 2] *= k;
      p[i3] += v[i3] * dt;
      p[i3 + 1] += v[i3 + 1] * dt;
      p[i3 + 2] += v[i3 + 2] * dt;
      const a = this.anchors[i];
      if (a) {
        // Carried by a moving thing (the tornado), and turned round it.
        p[i3] += a.x - this.anchorAt[i * 2];
        p[i3 + 2] += a.z - this.anchorAt[i * 2 + 1];
        this.anchorAt[i * 2] = a.x;
        this.anchorAt[i * 2 + 1] = a.z;
        const w = g[i8 + 3] * dt;
        if (w) {
          const c = Math.cos(w), s = Math.sin(w), dx = p[i3] - a.x, dz = p[i3 + 2] - a.z;
          p[i3] = a.x + dx * c - dz * s;
          p[i3 + 2] = a.z + dx * s + dz * c;
        }
      }
      this.depth[i] = -(e[2] * p[i3] + e[6] * p[i3 + 1] + e[10] * p[i3 + 2] + e[14]);
      this.order[n++] = i;
    }
    this.alive = n;
    // Nearest first, so the puffs behind fail the depth test before they are shaded.
    const depth = this.depth;
    const order = this.order.subarray(0, n);
    order.sort((x, y) => depth[x] - depth[y]);
    const P = this.aPos.array as Float32Array, A = this.aA.array as Float32Array, B = this.aB.array as Float32Array;
    for (let j = 0; j < n; j++) {
      const i = order[j], i3 = i * 3, i8 = i * STRIDE, j4 = j * 4;
      const age = f[i8 + 2], t = age / f[i8 + 3];
      const pop = Math.min(1, age / 0.12);
      const fadeAt = g[i8 + 2];
      const er = t <= fadeAt ? 0 : (t - fadeAt) / (1 - fadeAt);
      P[j4] = p[i3];
      P[j4 + 1] = p[i3 + 1];
      P[j4 + 2] = p[i3 + 2];
      P[j4 + 3] = f[i8] * (0.35 + 0.65 * pop * (2 - pop)) * (1 + f[i8 + 1] * (1 - (1 - t) * (1 - t))) * (1 - er * er * 0.35);
      A[j4] = Math.max(0, f[i8 + 4] - f[i8 + 5] * age);
      A[j4 + 1] = f[i8 + 6];
      A[j4 + 2] = er * er * (3 - 2 * er);
      A[j4 + 3] = f[i8 + 7];
      B[j4] = g[i8 + 4];
      B[j4 + 1] = g[i8 + 5];
      B[j4 + 2] = g[i8 + 6];
      B[j4 + 3] = g[i8 + 7];
    }
    this.geo.instanceCount = n;
    this.mesh.visible = n > 0;
    if (n > 0) {
      for (const at of [this.aPos, this.aA, this.aB]) {
        at.clearUpdateRanges();
        at.addUpdateRange(0, n * 4);
        at.needsUpdate = true;
      }
    }
    const u = this.mat.uniforms;
    u.uTime.value = time % 1000;
    u.uSunV.value.copy(sunDir).transformDirection(camera.matrixWorldInverse);
    u.uDim.value = dim;
    if (fog) {
      u.uFogColor.value.copy(fog.color);
      u.uFogDensity.value = fog.density;
    }
  }

  clear() {
    for (let i = 0; i < this.cap; i++) this.f[i * STRIDE + 3] = 0;
    this.anchors.fill(null);
    this.alive = 0;
    this.geo.instanceCount = 0;
    this.mesh.visible = false;
  }
}

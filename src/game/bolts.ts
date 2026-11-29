// Lightning: jagged, branching bolts drawn as camera-facing ribbons with a hot core and a
// soft sheath. Each bolt lives a fraction of a second and re-forks a few times while it
// lasts, which is what makes it read as electricity and not as a drawn line. One mesh, one
// fixed buffer; nothing is allocated per bolt once the pool is warm.

import * as THREE from 'three';

interface Bolt {
  from: THREE.Vector3;
  to: THREE.Vector3;
  width: number;
  jag: number;
  branches: number;
  life: number;
  age: number;
  seed: number;
  /** Seconds until it re-forks. */
  flick: number;
  color: THREE.Color;
}

export interface BoltOptions {
  /** Half-width of the ribbon in metres. */
  width?: number;
  /** Sideways wander as a fraction of the bolt's length. */
  jag?: number;
  branches?: number;
  life?: number;
  color?: THREE.ColorRepresentation;
  intensity?: number;
}

const MAX_QUADS = 900;

/** Deterministic random numbers for one fork pattern. */
function rng(seed: number) {
  let a = (seed * 2654435761) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The path of one bolt: `from` to `to`, split `depth` times, each midpoint pushed sideways
 * by up to `jag` x the length of its piece. Pure: the same seed gives the same path, the
 * ends never move, and no point strays further than `jag` x the whole length from the line.
 */
export function boltPath(from: THREE.Vector3, to: THREE.Vector3, jag: number, depth: number, seed: number): THREE.Vector3[] {
  const rnd = rng(seed);
  let pts = [from.clone(), to.clone()];
  const axis = to.clone().sub(from);
  const len = axis.length();
  if (len < 1e-6) return pts;
  axis.divideScalar(len);
  // Any vector not along the axis gives a sideways direction.
  const side = (Math.abs(axis.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).cross(axis).normalize();
  const up = axis.clone().cross(side);
  // Each level wanders half as far as the one before: the sum stays under jag x len.
  let reach = len * jag * 0.5;
  for (let d = 0; d < depth; d++) {
    const next: THREE.Vector3[] = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const a = (rnd() * 2 - 1) * reach, b = (rnd() * 2 - 1) * reach;
      const k = Math.SQRT1_2;
      next.push(pts[i - 1].clone().lerp(pts[i], 0.5).addScaledVector(side, a * k).addScaledVector(up, b * k), pts[i]);
    }
    pts = next;
    reach *= 0.5;
  }
  return pts;
}

export class Bolts {
  readonly mesh: THREE.Mesh;
  alive = 0;
  private bolts: Bolt[] = [];
  private pos: Float32Array;
  private uv: Float32Array;
  private col: Float32Array;
  private geo: THREE.BufferGeometry;
  private quads = 0;
  private eye = new THREE.Vector3();
  private tmp = new THREE.Vector3();
  private sideV = new THREE.Vector3();

  constructor() {
    this.pos = new Float32Array(MAX_QUADS * 4 * 3);
    this.uv = new Float32Array(MAX_QUADS * 4 * 2);
    this.col = new Float32Array(MAX_QUADS * 4 * 4);
    const idx = new Uint16Array(MAX_QUADS * 6);
    for (let q = 0; q < MAX_QUADS; q++) idx.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4 + 2, q * 4 + 1, q * 4 + 3], q * 6);
    const geo = (this.geo = new THREE.BufferGeometry());
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.setDrawRange(0, 0);
    const mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      vertexShader: /* glsl */ `attribute vec4 aColor; varying vec2 vUv; varying vec4 vC; void main() { vUv = uv; vC = aColor; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `varying vec2 vUv; varying vec4 vC;
        void main() {
          float x = min(abs(vUv.y * 2.0 - 1.0), 1.0);
          // A white-hot thread inside a wider coloured glow.
          float core = smoothstep(0.22, 0.0, x);
          float sheath = pow(1.0 - x, 2.5);
          vec3 col = vC.rgb * sheath * 0.8 + vec3(2.2) * core;
          gl_FragColor = vec4(col * vC.a, (sheath * 0.8 + core) * vC.a);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
    this.mesh.visible = false;
  }

  add(from: THREE.Vector3, to: THREE.Vector3, o: BoltOptions = {}) {
    if (this.bolts.length > 90) this.bolts.shift();
    this.bolts.push({
      from: from.clone(), to: to.clone(), width: o.width ?? 0.12, jag: o.jag ?? 0.16, branches: o.branches ?? 2, life: o.life ?? 0.22, age: 0,
      seed: Math.floor(Math.random() * 1e6), flick: 0, color: new THREE.Color(o.color ?? '#ffd36a').multiplyScalar(o.intensity ?? 2.2),
    });
  }

  private ribbon(pts: THREE.Vector3[], width: number, c: THREE.Color, alpha: number) {
    const { pos, uv, col, eye, tmp, sideV } = this;
    for (let i = 0; i + 1 < pts.length && this.quads < MAX_QUADS; i++) {
      const a = pts[i], b = pts[i + 1];
      // Face the camera: widen across the view direction.
      sideV.subVectors(b, a).cross(tmp.subVectors(eye, a));
      const l = sideV.length();
      if (l < 1e-8) continue;
      // Tapers to the far end.
      const w0 = width * (1 - 0.6 * (i / pts.length)), w1 = width * (1 - 0.6 * ((i + 1) / pts.length));
      sideV.divideScalar(l);
      const q = this.quads++;
      const p = q * 12, u = q * 8, k = q * 16;
      pos[p] = a.x + sideV.x * w0; pos[p + 1] = a.y + sideV.y * w0; pos[p + 2] = a.z + sideV.z * w0;
      pos[p + 3] = a.x - sideV.x * w0; pos[p + 4] = a.y - sideV.y * w0; pos[p + 5] = a.z - sideV.z * w0;
      pos[p + 6] = b.x + sideV.x * w1; pos[p + 7] = b.y + sideV.y * w1; pos[p + 8] = b.z + sideV.z * w1;
      pos[p + 9] = b.x - sideV.x * w1; pos[p + 10] = b.y - sideV.y * w1; pos[p + 11] = b.z - sideV.z * w1;
      uv[u] = 0; uv[u + 1] = 0; uv[u + 2] = 0; uv[u + 3] = 1; uv[u + 4] = 1; uv[u + 5] = 0; uv[u + 6] = 1; uv[u + 7] = 1;
      for (let v = 0; v < 4; v++) {
        col[k + v * 4] = c.r; col[k + v * 4 + 1] = c.g; col[k + v * 4 + 2] = c.b; col[k + v * 4 + 3] = alpha;
      }
    }
  }

  update(dt: number, camera: THREE.Camera) {
    this.quads = 0;
    camera.getWorldPosition(this.eye);
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      b.age += dt;
      if (b.age >= b.life) {
        this.bolts.splice(i, 1);
        continue;
      }
      b.flick -= dt;
      if (b.flick <= 0) {
        b.flick = 0.035 + Math.random() * 0.03;
        b.seed = (b.seed * 31 + 7) % 1000003;
      }
      // Bright, then a quick stutter out.
      const t = b.age / b.life;
      const alpha = (1 - t * t) * (0.7 + 0.3 * Math.sin(b.seed * 12.9898));
      const pts = boltPath(b.from, b.to, b.jag, 4, b.seed);
      this.ribbon(pts, b.width, b.color, alpha);
      const rnd = rng(b.seed + 99);
      for (let k = 0; k < b.branches; k++) {
        // A fork leaves the trunk part way along and dies short of the target.
        const at = 2 + Math.floor(rnd() * (pts.length - 6));
        const start = pts[Math.max(0, Math.min(pts.length - 1, at))];
        const dir = this.tmp.subVectors(b.to, b.from).multiplyScalar(0.18 + rnd() * 0.22);
        const end = start.clone().add(dir).add(new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(dir.length() * 1.1));
        this.ribbon(boltPath(start, end, b.jag * 1.4, 3, b.seed + k * 17 + 3), b.width * 0.5, b.color, alpha * 0.7);
      }
    }
    this.alive = this.bolts.length;
    this.mesh.visible = this.quads > 0;
    this.geo.setDrawRange(0, this.quads * 6);
    if (this.quads > 0) {
      for (const name of ['position', 'uv', 'aColor'] as const) {
        const at = this.geo.getAttribute(name) as THREE.BufferAttribute;
        at.clearUpdateRanges();
        at.addUpdateRange(0, this.quads * 4 * at.itemSize);
        at.needsUpdate = true;
      }
    }
  }

  clear() {
    this.bolts.length = 0;
    this.quads = 0;
    this.alive = 0;
    this.mesh.visible = false;
    this.geo.setDrawRange(0, 0);
  }
}

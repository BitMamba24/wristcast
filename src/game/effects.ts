// Spell visuals: particles (sparks, embers, flame, smoke, mist, ice glints), the glowing
// cut arc, fireballs, explosion shockwaves, the frost wave and the fingertip trail.
// Colours above 1.0 are deliberate: the bloom pass only picks up what is brighter than white.

import * as THREE from 'three';

let glowTex: THREE.Texture | null = null;
export function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.7)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

let puffTex: THREE.Texture | null = null;
/** Soft, lumpy smoke puff (several overlapping blobs). */
export function puffTexture() {
  if (puffTex) return puffTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  let s = 13;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 22; i++) {
    const a = rnd() * Math.PI * 2;
    const r = rnd() * 26;
    const x = 64 + Math.cos(a) * r, y = 64 + Math.sin(a) * r;
    const rad = 18 + rnd() * 22;
    const grd = g.createRadialGradient(x, y, 0, x, y, rad);
    grd.addColorStop(0, 'rgba(255,255,255,0.32)');
    grd.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grd;
    g.fillRect(0, 0, 128, 128);
  }
  puffTex = new THREE.CanvasTexture(c);
  return puffTex;
}

let starTex: THREE.Texture | null = null;
/** Four-point glint for ice crystals and sparkles. */
export function starTexture() {
  if (starTex) return starTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 10);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  g.globalCompositeOperation = 'lighter';
  for (const [w, h] of [[2.2, 30], [30, 2.2]]) {
    const lg = g.createRadialGradient(32, 32, 0, 32, 32, 30);
    lg.addColorStop(0, 'rgba(255,255,255,0.9)');
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = lg;
    g.fillRect(32 - w, 32 - h, w * 2, h * 2);
  }
  starTex = new THREE.CanvasTexture(c);
  return starTex;
}

export interface EmitOptions {
  count: number;
  pos: THREE.Vector3;
  spread?: number;
  vel?: THREE.Vector3;
  speed?: number;
  color: THREE.ColorRepresentation;
  color2?: THREE.ColorRepresentation;
  /** Multiplies the colour; above 1 makes the particle bloom. */
  intensity?: number;
  size?: number;
  life?: number;
  gravity?: number;
  drag?: number;
  /** How much the particle grows over its life (smoke: 2-4). 0 = shrinks. */
  grow?: number;
  /** Colour at the end of life (fire turns red, then dark). */
  endColor?: THREE.ColorRepresentation;
}

export type ParticleLook = 'glow' | 'puff' | 'star';

export class Particles {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private col0: Float32Array;
  private col1: Float32Array;
  private size: Float32Array;
  private baseSize: Float32Array;
  private alpha: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private grav: Float32Array;
  private drag: Float32Array;
  private grow: Float32Array;
  private cursor = 0;
  private material: THREE.ShaderMaterial;
  /** Fraction of emitted particles actually spawned (quality setting). */
  budget = 1;
  alive = 0;

  constructor(private capacity: number, additive: boolean, look: ParticleLook = 'glow', private opacity = 1) {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.col0 = new Float32Array(capacity * 3);
    this.col1 = new Float32Array(capacity * 3);
    this.size = new Float32Array(capacity);
    this.baseSize = new Float32Array(capacity);
    this.alpha = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.grav = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    this.grow = new Float32Array(capacity);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    const map = look === 'puff' ? puffTexture() : look === 'star' ? starTexture() : glowTexture();
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { uScale: { value: 500 }, uMax: { value: 400 }, uMap: { value: map } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
        uniform float uScale, uMax;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          vColor = aColor; vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          // Capped: a puff right in front of the eye would otherwise fill the screen many
          // times over, and that overdraw is what makes a fight stutter.
          gl_PointSize = min(aSize * uScale / max(-mv.z, 0.1), uMax);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float a = texture2D(uMap, gl_PointCoord).a * vAlpha;
          if (a < 0.004) discard;
          gl_FragColor = vec4(vColor, a);
        }`,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = additive ? 6 : 5;
  }

  setScale(viewportHeight: number, fov: number) {
    this.material.uniforms.uScale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
    this.material.uniforms.uMax.value = viewportHeight * 0.38;
  }

  emit(o: EmitOptions) {
    const c1 = new THREE.Color(o.color);
    const c2 = new THREE.Color(o.color2 ?? o.color);
    const ce = o.endColor !== undefined ? new THREE.Color(o.endColor) : null;
    const k = o.intensity ?? 1;
    const tmp = new THREE.Color();
    const count = Math.max(1, Math.round(o.count * this.budget));
    for (let n = 0; n < count; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.capacity;
      const sp = o.spread ?? 0.2;
      this.pos[i * 3] = o.pos.x + (Math.random() - 0.5) * sp;
      this.pos[i * 3 + 1] = o.pos.y + (Math.random() - 0.5) * sp;
      this.pos[i * 3 + 2] = o.pos.z + (Math.random() - 0.5) * sp;
      // random direction on a sphere
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const speed = (o.speed ?? 2) * (0.4 + Math.random() * 0.8);
      this.vel[i * 3] = r * Math.cos(th) * speed + (o.vel?.x ?? 0);
      this.vel[i * 3 + 1] = u * speed + (o.vel?.y ?? 0);
      this.vel[i * 3 + 2] = r * Math.sin(th) * speed + (o.vel?.z ?? 0);
      tmp.copy(c1).lerp(c2, Math.random()).multiplyScalar(k);
      this.col0.set([tmp.r, tmp.g, tmp.b], i * 3);
      if (ce) this.col1.set([ce.r * k, ce.g * k, ce.b * k], i * 3);
      else this.col1.set([tmp.r, tmp.g, tmp.b], i * 3);
      this.col.set([tmp.r, tmp.g, tmp.b], i * 3);
      const life = (o.life ?? 0.8) * (0.6 + Math.random() * 0.8);
      this.life[i] = life;
      this.maxLife[i] = life;
      this.baseSize[i] = (o.size ?? 0.3) * (0.6 + Math.random() * 0.8);
      this.grav[i] = o.gravity ?? 0;
      this.drag[i] = o.drag ?? 1.5;
      this.grow[i] = o.grow ?? 0;
    }
  }

  update(dt: number) {
    let alive = 0;
    for (let i = 0; i < this.capacity; i++) {
      if (this.life[i] <= 0) {
        if (this.alpha[i] !== 0) {
          this.alpha[i] = 0;
          this.size[i] = 0;
        }
        continue;
      }
      alive++;
      this.life[i] -= dt;
      const k = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= k;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k - this.grav[i] * dt;
      this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]); // 1 -> 0
      const g = this.grow[i];
      if (g > 0) {
        // Smoke: fade in quickly, grow, fade out slowly.
        this.alpha[i] = Math.min(1, (1 - t) * 6) * Math.min(1, t * 1.4) * this.opacity;
        this.size[i] = this.baseSize[i] * (1 + (1 - t) * g);
      } else {
        this.alpha[i] = Math.min(1, t * 1.6) * this.opacity;
        this.size[i] = this.baseSize[i] * (0.5 + 0.5 * t);
      }
      const e = 1 - t;
      this.col[i * 3] = this.col0[i * 3] + (this.col1[i * 3] - this.col0[i * 3]) * e;
      this.col[i * 3 + 1] = this.col0[i * 3 + 1] + (this.col1[i * 3 + 1] - this.col0[i * 3 + 1]) * e;
      this.col[i * 3 + 2] = this.col0[i * 3 + 2] + (this.col1[i * 3 + 2] - this.col0[i * 3 + 2]) * e;
    }
    this.alive = alive;
    const geo = this.points.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  }

  clear() {
    this.life.fill(0);
  }
}

/** The glowing arc drawn while pinching; flares bright when the cut is released. */
export class CutTrail {
  readonly group = new THREE.Group();
  private core: THREE.Mesh;
  private glow: THREE.Mesh;
  private fade = 0;
  private flare = 0;
  private coreMat: THREE.MeshBasicMaterial;
  private glowMat: THREE.MeshBasicMaterial;
  private tint = new THREE.Color('#b48cff');

  constructor() {
    this.coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(5, 4.6, 6), transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    this.glowMat = new THREE.MeshBasicMaterial({ color: this.tint.clone().multiplyScalar(1.6), transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    this.core = new THREE.Mesh(new THREE.BufferGeometry(), this.coreMat);
    this.glow = new THREE.Mesh(new THREE.BufferGeometry(), this.glowMat);
    this.core.renderOrder = 20;
    this.glow.renderOrder = 19;
    this.group.add(this.glow, this.core);
    this.group.visible = false;
  }

  setPoints(points: THREE.Vector3[]) {
    if (points.length < 2) {
      this.group.visible = false;
      return;
    }
    const pts = points.length === 2 ? [points[0], points[0].clone().lerp(points[1], 0.5), points[1]] : points;
    const curve = new THREE.CatmullRomCurve3(pts);
    const segs = Math.min(96, pts.length * 3);
    this.core.geometry.dispose();
    this.glow.geometry.dispose();
    this.core.geometry = new THREE.TubeGeometry(curve, segs, 0.018, 6, false);
    this.glow.geometry = new THREE.TubeGeometry(curve, segs, 0.075, 8, false);
    this.group.visible = true;
    this.fade = 0;
    this.flare = 0;
    this.coreMat.opacity = 1;
    this.glowMat.opacity = 0.45;
    this.group.scale.setScalar(1);
  }

  release() {
    this.fade = 0.45;
    this.flare = 1;
  }

  hide() {
    this.group.visible = false;
    this.fade = 0;
  }

  update(dt: number) {
    if (this.fade > 0) {
      this.fade -= dt;
      this.flare = Math.max(0, this.flare - dt * 5);
      const t = Math.max(0, this.fade / 0.45);
      this.coreMat.opacity = t;
      this.glowMat.opacity = Math.min(1, 0.45 * t + this.flare * 0.8);
      this.coreMat.color.setRGB(5 + this.flare * 10, 4.6 + this.flare * 9, 6 + this.flare * 10);
      if (this.fade <= 0) this.group.visible = false;
    }
  }
}

export interface Fireball {
  mesh: THREE.Group;
  vel: THREE.Vector3;
  age: number;
  traveled: number;
}

export function makeFireballMesh() {
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.3, 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 4.2, 1.8), fog: false }));
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(3.2, 1.2, 0.35), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow.scale.setScalar(2.6);
  const glow2 = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(4, 2.6, 0.9), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow2.scale.setScalar(1.25);
  // No light here: adding a light to the scene recompiles every material. The game moves
  // one of its pooled fire lights along with the fireball instead.
  g.add(core, glow, glow2);
  return g;
}

/** Expanding ground ring of light and heat after an explosion. */
export class Shockwave {
  readonly mesh: THREE.Mesh;
  age = 0;
  private mat: THREE.ShaderMaterial;
  constructor(at: THREE.Vector3, private maxR = 9, color = new THREE.Color(2.4, 1.1, 0.35), private life = 0.6) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uT: { value: 0 }, uColor: { value: color } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uT; uniform vec3 uColor; varying vec2 vUv;
        void main() {
          float r = length(vUv - 0.5) * 2.0;
          float ring = smoothstep(uT - 0.18, uT, r) * smoothstep(uT + 0.04, uT, r);
          gl_FragColor = vec4(uColor, ring * (1.0 - uT));
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.copy(at);
    this.mesh.position.y += 0.15;
    this.mesh.scale.setScalar(this.maxR);
    this.mesh.renderOrder = 7;
  }
  /** Returns false once finished. */
  update(dt: number) {
    this.age += dt;
    const t = Math.min(1, this.age / this.life);
    this.mat.uniforms.uT.value = 1 - Math.pow(1 - t, 2.2);
    return t < 1;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

/** Cone of frost: a crystalline, noisy ring that travels and widens. */
export class FrostWave {
  mesh: THREE.Mesh;
  age = 0;
  private mat: THREE.ShaderMaterial;
  constructor(public origin: THREE.Vector3, public dir: THREE.Vector3, public range: number, public angle: number) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uFade: { value: 1 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uFade, uTime; varying vec2 vUv;
        float h(float x) { return fract(sin(x * 91.7) * 4375.85); }
        void main() {
          vec2 c = vUv - 0.5;
          float r = length(c) * 2.0;
          float a = atan(c.y, c.x);
          float spikes = 0.82 + 0.12 * h(floor(a * 9.0 + 40.0)) + 0.05 * sin(a * 31.0 + uTime * 4.0);
          float ring = smoothstep(spikes - 0.22, spikes, r) * smoothstep(spikes + 0.05, spikes, r);
          float inner = smoothstep(spikes, 0.2, r) * 0.035;
          vec3 col = mix(vec3(0.4, 0.9, 1.6), vec3(1.4, 1.9, 2.3), ring);
          gl_FragColor = vec4(col, (ring * 0.75 + inner) * uFade);
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    this.mesh.renderOrder = 6;
  }
  /** Returns the current front distance; the wave dies when it passes its range. */
  update(dt: number): number {
    this.age += dt;
    const d = this.age * 38;
    this.mesh.position.copy(this.origin).addScaledVector(this.dir, d);
    const r = Math.max(0.3, Math.tan(this.angle) * d);
    this.mesh.scale.setScalar(r);
    this.mat.uniforms.uFade.value = Math.max(0, 1 - d / this.range) * THREE.MathUtils.smoothstep(d, 1.5, 7);
    this.mat.uniforms.uTime.value = this.age;
    return d;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

/** A short ribbon of light that follows a point (the casting fingertip). Camera space. */
export class FingerTrail {
  readonly mesh: THREE.Mesh;
  private pts: THREE.Vector3[] = [];
  private positions: Float32Array;
  private alphas: Float32Array;
  private mat: THREE.ShaderMaterial;
  constructor(private n = 18) {
    const geo = new THREE.BufferGeometry();
    this.positions = new Float32Array(n * 2 * 3);
    this.alphas = new Float32Array(n * 2);
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aA', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 0; i < n - 1; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
      uniforms: { uColor: { value: new THREE.Color(2, 1.6, 3) } },
      vertexShader: /* glsl */ `attribute float aA; varying float vA; void main() { vA = aA; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `uniform vec3 uColor; varying float vA; void main() { gl_FragColor = vec4(uColor, vA); }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 31;
  }
  setColor(c: THREE.Color, intensity: number) {
    this.mat.uniforms.uColor.value.copy(c).multiplyScalar(intensity);
  }
  /** Adds the newest point (camera-local) and rebuilds the strip. */
  push(p: THREE.Vector3 | null, strength: number) {
    if (p) this.pts.unshift(p.clone());
    else if (this.pts.length) this.pts.pop();
    if (this.pts.length > this.n) this.pts.length = this.n;
    const side = new THREE.Vector3();
    const view = new THREE.Vector3(0, 0, 1);
    for (let i = 0; i < this.n; i++) {
      const a = this.pts[Math.min(i, this.pts.length - 1)];
      if (!a) {
        this.alphas[i * 2] = this.alphas[i * 2 + 1] = 0;
        continue;
      }
      const b = this.pts[Math.min(i + 1, this.pts.length - 1)];
      side.subVectors(a, b);
      if (side.lengthSq() < 1e-10) side.set(1, 0, 0);
      side.cross(view).normalize();
      const t = i / (this.n - 1);
      const w = 0.006 * (1 - t);
      this.positions.set([a.x + side.x * w, a.y + side.y * w, a.z + side.z * w], i * 6);
      this.positions.set([a.x - side.x * w, a.y - side.y * w, a.z - side.z * w], i * 6 + 3);
      const al = (1 - t) * (1 - t) * strength * (i < this.pts.length ? 1 : 0);
      this.alphas[i * 2] = this.alphas[i * 2 + 1] = al;
    }
    const g = this.mesh.geometry;
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aA') as THREE.BufferAttribute).needsUpdate = true;
  }
}

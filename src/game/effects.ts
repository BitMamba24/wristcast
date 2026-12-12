// Spell visuals: particles (sparks, embers, flame, smoke, mist, ice glints), the glowing
// fireballs, explosion shockwaves and the fingertip trail.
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

const EMIT_C1 = new THREE.Color();
const EMIT_C2 = new THREE.Color();
const EMIT_CE = new THREE.Color();
const EMIT_TMP = new THREE.Color();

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
    // Scratch colours: a fight emits thousands of times a second, and none of it may allocate.
    const c1 = EMIT_C1.set(o.color);
    const c2 = EMIT_C2.set(o.color2 ?? o.color);
    const ce = o.endColor !== undefined ? EMIT_CE.set(o.endColor) : null;
    const k = o.intensity ?? 1;
    const tmp = EMIT_TMP;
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
      const j = i * 3;
      this.col0[j] = this.col[j] = tmp.r;
      this.col0[j + 1] = this.col[j + 1] = tmp.g;
      this.col0[j + 2] = this.col[j + 2] = tmp.b;
      this.col1[j] = ce ? ce.r * k : tmp.r;
      this.col1[j + 1] = ce ? ce.g * k : tmp.g;
      this.col1[j + 2] = ce ? ce.b * k : tmp.b;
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

export interface Fireball {
  mesh: THREE.Group;
  vel: THREE.Vector3;
  age: number;
  traveled: number;
}

export function makeFireballMesh() {
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5, 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(6, 4.2, 1.8), fog: false }));
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(3.2, 1.2, 0.35), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow.scale.setScalar(4.4);
  const glow2 = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(4, 2.6, 0.9), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow2.scale.setScalar(2.1);
  // No light here: adding a light to the scene recompiles every material. The game moves
  // one of its pooled fire lights along with the fireball instead.
  g.add(core, glow, glow2);
  return g;
}

/**
 * A drawn shockwave: a crisp ring of light racing out along the ground with a thin white
 * line on its leading edge, and behind it a slower scalloped ring of smoke, both with the
 * wobble of a hand-drawn line rather than the soft fall-off of a glow.
 */
export class Shockwave {
  readonly mesh: THREE.Mesh;
  age = 0;
  private mat: THREE.ShaderMaterial;
  private smoke: THREE.ShaderMaterial;
  constructor(at: THREE.Vector3, private maxR = 9, color = new THREE.Color(2.4, 1.1, 0.35), private life = 0.6) {
    const vertexShader = /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
    const seed = Math.random() * 20;
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      uniforms: { uT: { value: 0 }, uColor: { value: color.clone().multiplyScalar(0.62) }, uSeed: { value: seed } },
      vertexShader,
      fragmentShader: /* glsl */ `
        uniform float uT, uSeed; uniform vec3 uColor; varying vec2 vUv;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float a = atan(p.y, p.x);
          // The line wobbles round the ring, as a brush would.
          float r = length(p) + (sin(a * 7.0 + uSeed) * 0.012 + sin(a * 17.0 + uSeed * 2.3) * 0.007) * (0.4 + uT);
          float band = smoothstep(uT - 0.13, uT - 0.11, r) * smoothstep(uT + 0.005, uT - 0.005, r);
          float line = smoothstep(uT - 0.035, uT - 0.025, r) * smoothstep(uT + 0.005, uT - 0.005, r);
          float second = smoothstep(uT * 0.62 - 0.03, uT * 0.62 - 0.02, r) * smoothstep(uT * 0.62 + 0.004, uT * 0.62 - 0.004, r);
          float fade = pow(1.0 - uT, 0.8);
          vec3 col = uColor * (band * 0.75 + second * 0.9) + vec3(1.0) * line * 1.1;
          gl_FragColor = vec4(col, max(band, max(line, second)) * fade);
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.mesh.rotation.x = -Math.PI / 2;
    this.mesh.position.copy(at);
    this.mesh.position.y += 0.15;
    this.mesh.scale.setScalar(this.maxR);
    this.mesh.renderOrder = 7;
    // The smoke ring: flat tones, a scalloped outer edge, hollow in the middle.
    this.smoke = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: { uT: { value: 0 }, uSeed: { value: seed } },
      vertexShader,
      fragmentShader: /* glsl */ `
        uniform float uT, uSeed; varying vec2 vUv;
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float a = atan(p.y, p.x);
          float r = length(p);
          float R = uT * 0.72;
          float puff = abs(sin(a * 9.0 + uSeed)) * 0.05 + abs(sin(a * 23.0 + uSeed * 1.7)) * 0.02;
          float w = 0.1 * (1.0 - uT * 0.5);
          float outer = smoothstep(R + puff + 0.008, R + puff - 0.008, r);
          float inner = smoothstep(R - w - puff * 0.5 - 0.008, R - w - puff * 0.5 + 0.008, r);
          float body = outer * inner;
          // Two tones: lit toward the outside, shaded inside.
          vec3 col = mix(vec3(0.62, 0.6, 0.66), vec3(0.96, 0.95, 0.93), smoothstep(R - w * 0.5, R - w * 0.5 + 0.02, r));
          gl_FragColor = vec4(col, body * smoothstep(1.0, 0.55, uT) * 0.85);
        }`,
    });
    const ring = new THREE.Mesh(this.mesh.geometry, this.smoke);
    ring.position.z = 0.04;
    ring.renderOrder = 6;
    this.mesh.add(ring);
  }
  /** Returns false once finished. */
  update(dt: number) {
    this.age += dt;
    const t = Math.min(1, this.age / this.life);
    this.mat.uniforms.uT.value = 1 - Math.pow(1 - t, 2.2);
    // The smoke trails the light and lingers.
    const ts = Math.min(1, this.age / (this.life * 1.9));
    this.smoke.uniforms.uT.value = 1 - Math.pow(1 - ts, 2.0);
    return ts < 1;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
    this.smoke.dispose();
  }
}

/**
 * The first instant of a great blast: a smooth ball of light, white at its heart with a
 * warm rim, that swells to full size in a third of a second and is then eaten from the
 * rim inward as the fire and smoke take its place.
 */
// Cream, not white: the ball is on screen for half a second, and nothing may sit at white that long.
const FLASH_HEART = new THREE.Color(1.5, 1.3, 0.86);
const FLASH_RIM = new THREE.Color(1.5, 0.62, 0.14);

export class Flashball {
  readonly mesh: THREE.Mesh;
  age = 0;
  private mat: THREE.ShaderMaterial;
  constructor(at: THREE.Vector3, private size = 12, heart = FLASH_HEART.clone(), rim = FLASH_RIM.clone(), private life = 0.55) {
    this.mat = new THREE.ShaderMaterial({
      fog: false,
      transparent: true,
      depthWrite: false,
      uniforms: { uT: { value: 0 }, uHeart: { value: heart }, uRim: { value: rim } },
      vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vV; varying vec3 vP; void main() { vP = position; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `
        uniform float uT; uniform vec3 uHeart, uRim; varying vec3 vN; varying vec3 vV; varying vec3 vP;
        float h3(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float n3(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(h3(i), h3(i + vec3(1, 0, 0)), f.x), mix(h3(i + vec3(0, 1, 0)), h3(i + vec3(1, 1, 0)), f.x), f.y),
                     mix(mix(h3(i + vec3(0, 0, 1)), h3(i + vec3(1, 0, 1)), f.x), mix(h3(i + vec3(0, 1, 1)), h3(i + vec3(1, 1, 1)), f.x), f.y), f.z); }
        void main() {
          float face = max(dot(normalize(vN), normalize(vV)), 0.0);
          // Two flat tones and a thin dark-gold line at the limb, as the rest of the world is drawn.
          vec3 col = mix(uRim, uHeart, smoothstep(0.34, 0.4, face));
          col = mix(uRim * 0.55, col, smoothstep(0.1, 0.16, face));
          // Late in its life holes open in it and spread.
          float eat = smoothstep(0.45, 1.0, uT);
          float n = n3(vP * 3.1) * 0.65 + n3(vP * 7.3 + 4.0) * 0.35;
          if (n < eat * 1.15) discard;
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 4), this.mat);
    this.mesh.position.copy(at);
    this.mesh.scale.setScalar(size * 0.15);
    this.mesh.renderOrder = 6;
    this.mesh.frustumCulled = false;
    this.mesh.userData.noAO = true;
  }
  /** Starts it again somewhere else: blasts keep a few of these and reuse them. */
  restart(at: THREE.Vector3, size: number, heart: THREE.Color = FLASH_HEART, rim: THREE.Color = FLASH_RIM, life = 0.55) {
    this.size = size;
    this.life = life;
    this.age = 0;
    (this.mat.uniforms.uHeart.value as THREE.Color).copy(heart);
    (this.mat.uniforms.uRim.value as THREE.Color).copy(rim);
    this.mat.uniforms.uT.value = 0;
    this.mesh.position.copy(at);
    this.mesh.scale.setScalar(size * 0.15);
    this.mesh.visible = true;
  }
  update(dt: number) {
    this.age += dt;
    const t = Math.min(1, this.age / this.life);
    this.mat.uniforms.uT.value = t;
    // Out fast, then it only creeps.
    this.mesh.scale.setScalar(this.size * (0.15 + 0.85 * (1 - Math.pow(1 - Math.min(1, t / 0.6), 3))) * (1 + 0.08 * t));
    return t < 1;
  }
  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

/**
 * The drawn flash of a hit: a many-pointed star, white with a coloured rim, that snaps
 * open facing the camera and is gone in a few frames.
 */
export class Starburst {
  readonly mesh: THREE.Mesh;
  age = 0;
  private mat: THREE.ShaderMaterial;
  constructor(at: THREE.Vector3, private size = 6, color = new THREE.Color(1.6, 0.8, 0.25), private life = 0.16, points = 9) {
    this.mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      depthTest: false,
      fog: false,
      uniforms: { uT: { value: 0 }, uColor: { value: color }, uPoints: { value: points }, uSeed: { value: Math.random() * 6.28 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uT, uPoints, uSeed; uniform vec3 uColor; varying vec2 vUv;
        float hash(float n) { return fract(sin(n * 91.3) * 43758.5453); }
        void main() {
          vec2 p = (vUv - 0.5) * 2.0;
          float a = atan(p.y, p.x) + uSeed;
          float r = length(p);
          // Spikes of uneven length round a small round heart.
          float k = a / 6.2832 * uPoints;
          float id = floor(k);
          float across = abs(fract(k) - 0.5) * 2.0;
          float len = 0.45 + 0.55 * hash(id + 3.0);
          float spike = (1.0 - across) * len;
          float edge = max(0.2, spike) * (0.5 + 0.5 * uT);
          float fill = smoothstep(edge + 0.012, edge - 0.012, r);
          float rim = smoothstep(edge * 0.72 - 0.01, edge * 0.72 + 0.01, r);
          vec3 col = mix(vec3(1.3, 1.2, 0.95), uColor, rim);
          // It opens from the middle as it dies: a ring of spikes, then nothing.
          float hole = smoothstep(uT * 1.1 - 0.35, uT * 1.1 - 0.3, r / max(edge, 0.01));
          gl_FragColor = vec4(col, fill * hole);
        }`,
    });
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.mesh.position.copy(at);
    this.mesh.scale.setScalar(size * 0.6);
    this.mesh.renderOrder = 20;
    this.mesh.frustumCulled = false;
    this.mesh.onBeforeRender = (_r, _s, camera) => {
      this.mesh.quaternion.copy(camera.quaternion);
    };
  }
  /** Starts it again somewhere else: blasts keep a few of these and reuse them. */
  restart(at: THREE.Vector3, size: number, color: THREE.Color, life = 0.16, points = 9) {
    this.size = size;
    this.life = life;
    this.age = 0;
    (this.mat.uniforms.uColor.value as THREE.Color).copy(color);
    this.mat.uniforms.uPoints.value = points;
    this.mat.uniforms.uSeed.value = Math.random() * 6.28;
    this.mat.uniforms.uT.value = 0;
    this.mesh.position.copy(at);
    this.mesh.scale.setScalar(size * 0.6);
    this.mesh.visible = true;
  }
  update(dt: number) {
    this.age += dt;
    const t = Math.min(1, this.age / this.life);
    this.mat.uniforms.uT.value = t;
    this.mesh.scale.setScalar(this.size * (0.6 + 0.55 * (1 - (1 - t) * (1 - t))));
    return t < 1;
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

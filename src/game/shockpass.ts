// The pressure wave of a great blast: a ring that bends the picture as it passes, the way
// hot air does. One screen pass before the grade; it runs only while a wave is alive, and
// not at all on Low.

import * as THREE from 'three';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';

/** Waves on screen at once; a new one takes the place of the oldest. */
export const MAX_WAVES = 3;

/** How far the front has run (m) at `t` (0..1) of its life: fast out, slowing. */
export function waveRadius(t: number, radius: number) {
  const k = Math.min(1, Math.max(0, t));
  return radius * (1 - (1 - k) * (1 - k));
}

/** How hard it bends at `t` of its life: in at once, then dying with the front. */
export function waveStrength(t: number, power: number) {
  if (t <= 0 || t >= 1) return 0;
  return power * Math.min(1, t / 0.06) * Math.pow(1 - t, 1.4);
}

/**
 * Radius on screen (share of the screen height) of a ring `radius` metres wide seen from
 * `dist` metres. From inside or beside it the ring fills the view, never more.
 */
export function screenRadius(radius: number, dist: number, tanHalfFov: number) {
  return Math.min(1.6, (radius / (Math.max(dist, 1) * tanHalfFov)) * 0.5);
}

const ShockShader = {
  name: 'WristcastShock',
  uniforms: {
    tDiffuse: { value: null as THREE.Texture | null },
    /** Per wave: centre (uv), radius (share of screen height), bend (share of screen height). */
    uWaves: { value: [] as THREE.Vector4[] },
    uAspect: { value: 1 },
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec4 uWaves[${MAX_WAVES}];
    uniform float uAspect;
    varying vec2 vUv;
    void main() {
      vec2 off = vec2(0.0);
      for (int i = 0; i < ${MAX_WAVES}; i++) {
        vec4 w = uWaves[i];
        vec2 d = vUv - w.xy;
        d.x *= uAspect;
        float len = max(length(d), 1e-4);
        // A thin band at the front: the picture is pushed out ahead of it and pulled in behind.
        float k = (len - w.z) / (0.02 + w.z * 0.14);
        vec2 dir = d / len;
        dir.x /= uAspect;
        off += dir * (k * exp(-1.6 * k * k)) * w.w;
      }
      vec4 c = texture2D(tDiffuse, vUv - off);
      // The front splits colour a little, like a lens edge.
      if (dot(off, off) > 1e-8) {
        c.r = texture2D(tDiffuse, vUv - off * 1.22).r;
        c.b = texture2D(tDiffuse, vUv - off * 0.78).b;
      }
      gl_FragColor = c;
    }`,
};

interface Wave {
  at: THREE.Vector3;
  radius: number;
  power: number;
  life: number;
  age: number;
}

const tmp = new THREE.Vector3();

export class ShockPass extends ShaderPass {
  /** The tier switch: false on Low, where the pass never runs. */
  allowed = true;
  private waves: Wave[] = [];
  /** Runs once on the first frame whatever the tier, so its shader is built before play. */
  private primed = false;

  constructor() {
    super(ShockShader);
    const slots: THREE.Vector4[] = [];
    for (let i = 0; i < MAX_WAVES; i++) {
      slots.push(new THREE.Vector4(0.5, 0.5, 0, 0));
      this.waves.push({ at: new THREE.Vector3(), radius: 0, power: 0, life: 1, age: 1 });
    }
    this.uniforms.uWaves.value = slots;
    this.enabled = true;
  }

  /** Starts a wave at a place in the world that runs out to `radius` metres in `life` seconds. */
  pulse(at: THREE.Vector3, radius: number, power = 1, life = 0.5) {
    if (!this.allowed) return;
    // A free slot, else the one furthest through its life.
    let best = this.waves[0];
    for (const w of this.waves) {
      if (w.age >= w.life) {
        best = w;
        break;
      }
      if (w.age / w.life > best.age / best.life) best = w;
    }
    best.at.copy(at);
    best.radius = radius;
    best.power = power;
    best.life = Math.max(0.05, life);
    best.age = 0;
  }

  /** Ends every wave (R key, respawn). `clear` is taken: it is a flag of every pass. */
  calm() {
    for (const w of this.waves) w.age = w.life;
  }

  /** Called every frame before the chain renders: moves the fronts and places them on screen. */
  tick(dt: number, camera: THREE.PerspectiveCamera) {
    const slots = this.uniforms.uWaves.value as THREE.Vector4[];
    const tanHalf = Math.tan(THREE.MathUtils.degToRad(camera.fov) * 0.5);
    let alive = 0;
    for (let i = 0; i < this.waves.length; i++) {
      const w = this.waves[i];
      const slot = slots[i];
      slot.w = 0;
      if (w.age >= w.life) continue;
      w.age += dt;
      const t = w.age / w.life;
      if (t >= 1) continue;
      alive++;
      // In front of the eye only: a point behind the camera has no place on screen.
      tmp.copy(w.at).applyMatrix4(camera.matrixWorldInverse);
      if (tmp.z > -0.5) continue;
      const dist = -tmp.z;
      const r = screenRadius(waveRadius(t, w.radius), dist, tanHalf);
      tmp.applyMatrix4(camera.projectionMatrix);
      // A far blast is small on screen: it bends in step with its size, never more than a near one.
      const reach = screenRadius(w.radius, dist, tanHalf);
      slot.set(tmp.x * 0.5 + 0.5, tmp.y * 0.5 + 0.5, r, waveStrength(t, w.power) * 0.036 * Math.min(1, 0.25 + reach * 2.2));
    }
    this.uniforms.uAspect.value = camera.aspect;
    this.enabled = !this.primed || (this.allowed && alive > 0);
    this.primed = true;
  }
}

/** What a spell calls. Does nothing where the pass is missing or the tier has it off. */
export function pressureWave(post: unknown, at: THREE.Vector3, radius: number, power = 1, life = 0.5) {
  (post as { shockwave?: (at: THREE.Vector3, radius: number, power: number, life: number) => void }).shockwave?.(at, radius, power, life);
}

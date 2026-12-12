// The wizard's staff, modelled in code and held in first person: a twisted wooden shaft
// with bronze bindings and a leather grip, three claws cradling a crystal orb, and two
// rune rings turning around the orb. The orb's colour, glow and particles follow the
// selected spell; it swells and shakes while charging and kicks back on a cast.
//
// With the mouse it rests at the lower right. With the webcam it floats beside the tracked
// hand (the hand is busy making gestures, so it cannot grip): the orb sits at the aim point
// just above the palm, so the staff follows wherever the hand goes.

import * as THREE from 'three';
import { addAura, addOutline, auraMaterial, outlineMaterial } from './toon';
import { castCurve, castDuration, castImpactTime, tremble } from './anim';
import { glowTexture } from './effects';
import { bandGeometry, runeBandMaterial } from './runes';
import type { SpellId, SpellParticles } from './spells/types';

const ORB_Y = 0.66;
/** Rest pose with the mouse: orb at the lower right, shaft running down off the screen. */
const REST_ORB = new THREE.Vector3(0.36, -0.15, -0.8);
const REST_AXIS = new THREE.Vector3(-0.2, 1, -0.3).normalize();
const UP = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _v = new THREE.Vector3();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();

/** Seconds the circle at the staff lasts: it snaps open on the release and is shut before the spell lands. */
export const SIGIL_LIFE = 0.34;

/** Size (0 to a little over 1) of the cast circle `t` seconds in: snaps open past its size, holds, falls shut. */
export function sigilOpen(t: number, life = SIGIL_LIFE) {
  if (!(t >= 0) || t >= life) return 0;
  const u = t / life;
  if (u < 0.28) {
    const k = u / 0.28;
    return (1 - (1 - k) * (1 - k) * (1 - k)) * (1 + 0.16 * Math.sin(k * Math.PI));
  }
  if (u < 0.62) return 1;
  const k = (u - 0.62) / 0.38;
  return 1 - k * k;
}

/** How much of the circle is written (0..1): once round in the first quarter of its life, not faded in. */
export function sigilSweep(t: number, life = SIGIL_LIFE) {
  return Math.min(1, Math.max(0, t / (life * 0.26)));
}

/** The circle that snaps open round the orb on a cast, with the star of the release in its middle. */
function sigilMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: false,
    fog: false,
    blending: THREE.AdditiveBlending,
    uniforms: { uSize: { value: 0 }, uSweep: { value: 0 }, uFade: { value: 0 }, uSpin: { value: 0 }, uStar: { value: 0 }, uColor: { value: new THREE.Color() }, uHot: { value: new THREE.Color() } },
    // Always faces the eye, wherever the staff leans.
    vertexShader: /* glsl */ `uniform float uSize; varying vec2 vUv;
      void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0); mv.xy += position.xy * uSize; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: /* glsl */ `
      uniform float uSweep, uFade, uSpin, uStar; uniform vec3 uColor, uHot; varying vec2 vUv;
      float hash(float n) { return fract(sin(n * 91.3) * 43758.5453); }
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        float a = atan(p.y, p.x);
        // Written round from the top, the way a pen would.
        float around = fract(0.25 - a / 6.2832);
        float drawn = step(around, uSweep);
        float rim = smoothstep(0.024, 0.008, abs(r - 0.93)) + smoothstep(0.018, 0.006, abs(r - 0.66));
        // Glyphs between the two circles: a stroke and a bar per cell, picked by a hash.
        float k = fract(around + uSpin) * 16.0;
        float id = floor(k), u = fract(k);
        float v = (r - 0.66) / 0.27;
        float h1 = hash(id + 1.0), h2 = hash(id + 9.0);
        float stroke = step(abs(u - 0.25 - 0.5 * h1), 0.07);
        float bar = step(abs(v - 0.3 - 0.4 * h2), 0.09) * step(0.2, u) * step(u, 0.8) * step(0.35, h2);
        float glyph = max(stroke, bar) * step(0.16, v) * step(v, 0.84);
        // An inner ring of ticks, turning the other way.
        float ticks = step(fract((around - uSpin * 1.7) * 24.0), 0.5) * smoothstep(0.022, 0.008, abs(r - 0.52));
        float ring = (rim + glyph * 0.85 + ticks * 0.7) * drawn;
        // The star of the release: uneven spikes thrown out of the orb for a few frames,
        // opening from the middle as it dies.
        float sk = a / 6.2832 * 9.0 + 0.3;
        float grow = 1.0 - uStar;
        float len = (0.35 + 0.65 * hash(floor(sk) + 4.0)) * (0.4 + 0.6 * grow);
        float edge = max(0.1, (1.0 - abs(fract(sk) - 0.5) * 2.0) * len);
        float star = smoothstep(edge + 0.014, edge - 0.014, r) * smoothstep(grow * 1.1 - 0.4, grow * 1.1 - 0.3, r / edge) * step(0.001, uStar);
        vec3 col = uColor * ring + mix(uHot, uColor, smoothstep(0.0, 0.7, r / edge)) * star;
        if (ring + star < 0.004) discard;
        gl_FragColor = vec4(col, uFade);
      }`,
  });
}

function twistedShaft(length: number, bottom: number) {
  const N = 56, R = 10;
  const pos: number[] = [];
  const col: number[] = [];
  const idx: number[] = [];
  const wood = new THREE.Color('#6b452a'), dark = new THREE.Color('#2f1c10'), pale = new THREE.Color('#9a6f45');
  const c = new THREE.Color();
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const y = bottom + t * length;
    // A gentle S-bend, knots, and a taper toward the top.
    const cx = Math.sin(t * 5.2) * 0.012 + Math.sin(t * 13) * 0.003;
    const cz = Math.cos(t * 3.4) * 0.01;
    const knot = Math.pow(Math.max(0, Math.sin(t * 17 + 1)), 6) * 0.006;
    const r = 0.024 - t * 0.007 + knot;
    const twist = t * Math.PI * 5.5;
    for (let j = 0; j < R; j++) {
      const a = (j / R) * Math.PI * 2;
      // Three-lobed cross-section, twisted along the length: reads as wound strands.
      const lobes = 1 + 0.2 * Math.cos(3 * (a - twist));
      pos.push(cx + Math.cos(a) * r * lobes, y, cz + Math.sin(a) * r * lobes);
      const groove = 0.5 + 0.5 * Math.cos(3 * (a - twist));
      c.copy(dark).lerp(wood, groove).lerp(pale, Math.pow(groove, 4) * 0.5);
      col.push(c.r, c.g, c.b);
    }
    if (i < N) {
      for (let j = 0; j < R; j++) {
        const a = i * R + j, b = i * R + ((j + 1) % R);
        idx.push(a, a + R, b, b, a + R, b + R);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** A tapered tube along a curve (claws, grip wrap). */
function taperedTube(points: THREE.Vector3[], r0: number, r1: number, segs = 20, radial = 6) {
  const curve = new THREE.CatmullRomCurve3(points);
  const g = new THREE.TubeGeometry(curve, segs, 1, radial, false);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const centre = new THREE.Vector3();
  const v = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    curve.getPointAt(i / segs, centre);
    const r = r0 + (r1 - r0) * (i / segs);
    for (let j = 0; j <= radial; j++) {
      const k = i * (radial + 1) + j;
      v.fromBufferAttribute(p, k).sub(centre).multiplyScalar(r).add(centre);
      p.setXYZ(k, v.x, v.y, v.z);
    }
  }
  g.computeVertexNormals();
  return g;
}

interface OrbStyle {
  /** Which particle pool the orb sheds, and how. */
  emit(fx: SpellParticles, pos: THREE.Vector3, k: number, time: number, c1: THREE.Color, c2: THREE.Color): void;
}

const STYLES: Record<SpellId, OrbStyle> = {
  fireball: {
    emit(fx, pos, k) {
      fx.flames.emit({ count: 1, pos, spread: 0.05, color: '#ffe08a', color2: '#ff7a22', endColor: '#7a1a04', intensity: 1.6, size: 0.07 + k * 0.05, life: 0.4, speed: 0.12, gravity: -0.9, grow: 0.8 });
      if (Math.random() < 0.5) fx.sparks.emit({ count: 1, pos, spread: 0.05, color: '#ffcf6b', color2: '#ff5a1a', intensity: 3.5, size: 0.014, life: 0.7, speed: 0.4, gravity: -0.6 });
    },
  },
  meteor: {
    emit(fx, pos, k, time) {
      const a = time * 7;
      fx.sparks.emit({ count: 1, pos: new THREE.Vector3(pos.x + Math.cos(a) * 0.09, pos.y, pos.z + Math.sin(a) * 0.09), spread: 0.02, color: '#ffd27a', color2: '#ff4a12', intensity: 4, size: 0.022 + k * 0.015, life: 0.8, speed: 0.1, gravity: -1.3 });
      if (Math.random() < 0.3) fx.smoke.emit({ count: 1, pos, spread: 0.05, color: '#3a2a22', size: 0.08, life: 0.7, speed: 0.1, gravity: -0.5, grow: 2 });
    },
  },
  singularity: {
    emit(fx, pos, k) {
      // Motes fall inward: spawn on a shell, moving toward the orb.
      const d = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
      const r = 0.2 + k * 0.1;
      fx.dark.emit({ count: 1, pos: pos.clone().addScaledVector(d, r), spread: 0.01, vel: d.multiplyScalar(-r / 0.5), color: '#1a0b33', color2: '#000000', size: 0.035, life: 0.5, speed: 0, drag: 0 });
      if (Math.random() < 0.5) fx.sparks.emit({ count: 1, pos: pos.clone().addScaledVector(d, -r), spread: 0.01, vel: d.multiplyScalar(0.6), color: '#b98cff', color2: '#ff9a4a', intensity: 3.5, size: 0.016, life: 0.5, speed: 0, drag: 0 });
    },
  },
  tornado: {
    emit(fx, pos, k, time) {
      const a = time * 11;
      const p = new THREE.Vector3(pos.x + Math.cos(a) * 0.07, pos.y - 0.03, pos.z + Math.sin(a) * 0.07);
      fx.flames.emit({ count: 1, pos: p, spread: 0.02, vel: new THREE.Vector3(-Math.sin(a) * 0.5, 0.7, Math.cos(a) * 0.5), color: '#ffb347', color2: '#ff5a1a', endColor: '#5a1204', intensity: 1.7, size: 0.06 + k * 0.03, life: 0.45, speed: 0, grow: 0.6, drag: 1 });
    },
  },
  vortex: {
    emit(fx, pos, k, time) {
      // Wisps circling the orb, tight and fast.
      const a = time * 14, r = 0.08 + k * 0.03;
      fx.sparks.emit({ count: 1, pos: new THREE.Vector3(pos.x + Math.cos(a) * r, pos.y + Math.sin(a * 0.7) * 0.03, pos.z + Math.sin(a) * r), spread: 0.01, vel: new THREE.Vector3(-Math.sin(a) * 0.5, 0, Math.cos(a) * 0.5), color: '#f2fff9', color2: '#8ff0d8', intensity: 2.8, size: 0.016 + k * 0.01, life: 0.4, speed: 0, drag: 1 });
    },
  },
  storm: {
    emit(fx, pos, k) {
      fx.sparks.emit({ count: 1, pos, spread: 0.16, color: '#ffffff', color2: '#ffd36a', intensity: 4, size: 0.012 + k * 0.01, life: 0.16, speed: 1.2 });
    },
  },
  sunlance: {
    emit(fx, pos, k) {
      fx.sparks.emit({ count: 1, pos, spread: 0.1, color: '#ffffff', color2: '#ffdf8a', intensity: 3.6, size: 0.02 + k * 0.02, life: 0.7, speed: 0.08, gravity: -0.5 });
    },
  },
  sunfall: { emit() {} }, // Cast with an empty hand.
  push: { emit() {} }, // Cast with empty hands.
  skyrend: {
    emit(fx, pos, k, time) {
      const t = Math.sin(time * 16);
      const p = pos.clone();
      p.x += t * 0.12;
      p.y += t * 0.055;
      fx.sparks.emit({ count: 1, pos: p, size: 0.014 + k * 0.015, spread: 0.01, color: '#fff2a1', color2: '#79e9ff', speed: 0.05, life: 0.26 });
    },
  },
  eclipse: {
    emit(fx, pos, k, time) {
      const a = time * 5.2;
      const r = 0.095 + k * 0.05;
      const p = pos.clone();
      p.x += r * Math.cos(a);
      p.y += r * Math.sin(a);
      fx.sparks.emit({ count: 1, pos: p, size: 0.019, spread: 0.008, color: '#ffd284', color2: '#c785ff', speed: 0.04, life: 0.45 });
    },
  },
  star: {
    emit(fx, pos, k) {
      // Motes drift in from a little way off, each its own colour.
      const d = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(0.22 + k * 0.12);
      fx.sparks.emit({ count: 1, pos: pos.clone().add(d), spread: 0.01, vel: d.multiplyScalar(-1.8), color: Math.random() < 0.5 ? '#ffb0e0' : '#9fe8ff', color2: '#fff4c8', intensity: 3.2, size: 0.016, life: 0.5, speed: 0, drag: 0 });
    },
  },
};

export interface StaffFrame {
  time: number;
  charge: number;
  /** Walk sway, -1..1, and speed in m/s. */
  sway: number;
  speed: number;
  /** How fast the view is turning (rad/s), for a little lag. */
  turn: number;
  /** Camera-space point the orb should sit at (webcam hand), or null for the rest pose. */
  orbTarget: THREE.Vector3 | null;
  /** Size of the staff when it follows the hand (it is held nearer the eye than at rest). */
  followScale?: number;
  /** 0..1: lowered out of view (the bare-hand spells put the staff away). */
  stow?: number;
}

export class Staff {
  readonly group = new THREE.Group();
  private head = new THREE.Group();
  private orbCore: THREE.Mesh;
  private orbShell: THREE.Mesh;
  private ring1: THREE.Mesh;
  private ring2: THREE.Mesh;
  private glow: THREE.Sprite;
  private flare: THREE.Sprite;
  private orbMat: THREE.ShaderMaterial;
  private ringColor = new THREE.Color();
  private c1 = new THREE.Color('#c9a8ff');
  private c2 = new THREE.Color('#ffffff');
  private shownC1 = new THREE.Color('#c9a8ff');
  private shownC2 = new THREE.Color('#ffffff');
  private spell: SpellId = 'fireball';
  // Recoil spring (position along the kick, and its speed) and spell-change flourish.
  private kickX = 0;
  private kickV = 0;
  private flourish = 0;
  private spin = 0;
  private lag = 0;
  private emitAcc = 0;
  private orbPos = REST_ORB.clone();
  /** The part of orbPos that is the staff being put away (eased the same way). */
  private sunk = new THREE.Vector3();
  private axis = REST_AXIS.clone();
  private follow = 0;
  // The cast moment: the circle that snaps open, and the pop when the charge is full.
  private sigil: THREE.Mesh;
  private sigilMat = sigilMaterial();
  private sigilAge = 99;
  private sigilLife = SIGIL_LIFE;
  private sigilSize = 0.17;
  private sigilStar = false;
  /** Frames the circle is drawn unseen at the start, so its shader is built before the first cast. */
  private primed = 0;
  private full = 0;
  private wasFull = false;
  private moteAcc = 0;
  private orbPrev = new THREE.Vector3();
  private orbVel = new THREE.Vector3();
  private tracked = false;
  /** Counts for tests: releases that flashed at the staff, and charges that popped when full. */
  readonly moments = { bursts: 0, pops: 0 };
  visible = true;

  constructor() {
    const g = this.group;
    // A little self-light keeps the staff readable with the sun behind the player.
    const woodMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.72, metalness: 0, emissive: new THREE.Color('#4a2e18'), emissiveIntensity: 0.55 });
    const bronze = new THREE.MeshStandardMaterial({ color: '#c08a3e', roughness: 0.34, metalness: 0.9, emissive: new THREE.Color('#5a3a12'), emissiveIntensity: 0.6 });
    const leather = new THREE.MeshStandardMaterial({ color: '#3a2418', roughness: 0.9 });
    const ink = outlineMaterial({ width: 0.0034, min: 0.25, far: 60 });
    const aura = auraMaterial(this.aura);
    const shaft = new THREE.Mesh(twistedShaft(1.42, -0.9), woodMat);
    addOutline(shaft, ink);
    addAura(shaft, aura);
    g.add(shaft);
    // Bronze bindings, each a pair of rings with a narrow band between.
    for (const y of [0.3, 0.43, -0.12]) {
      const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0235, 0.0245, 0.03, 14, 1, true), bronze);
      band.position.set(Math.sin(((y + 0.9) / 1.42) * 5.2) * 0.012, y, Math.cos(((y + 0.9) / 1.42) * 3.4) * 0.01);
      g.add(band);
      for (const dy of [-0.017, 0.017]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.0245, 0.0045, 6, 16), bronze);
        ring.rotation.x = Math.PI / 2;
        ring.position.copy(band.position).y += dy;
        g.add(ring);
      }
    }
    // Leather grip: a strap wound around the shaft.
    const wrap: THREE.Vector3[] = [];
    for (let i = 0; i <= 44; i++) {
      const t = i / 44;
      const y = -0.05 + t * 0.3;
      const a = t * Math.PI * 2 * 9;
      const sy = (y + 0.9) / 1.42;
      wrap.push(new THREE.Vector3(Math.sin(sy * 5.2) * 0.012 + Math.cos(a) * 0.024, y, Math.cos(sy * 3.4) * 0.01 + Math.sin(a) * 0.024));
    }
    g.add(new THREE.Mesh(taperedTube(wrap, 0.007, 0.007, 180, 5), leather));
    // A small charm hanging from the top binding: a bead on a cord.
    const bead = new THREE.Mesh(new THREE.OctahedronGeometry(0.012, 0), bronze);
    bead.position.set(0.04, 0.36, 0.01);
    g.add(bead);

    // Head: three claws growing out of the shaft, curling around the orb.
    const head = this.head;
    head.position.set(Math.sin(5.2) * 0.012, 0.52, Math.cos(3.4) * 0.01);
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + 0.4;
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const pts = [
        new THREE.Vector3(0, -0.02, 0),
        dir.clone().multiplyScalar(0.04).setY(0.03),
        dir.clone().multiplyScalar(0.085).setY(0.1),
        dir.clone().multiplyScalar(0.082).setY(0.17),
        dir.clone().multiplyScalar(0.05).setY(0.225),
      ];
      const claw = new THREE.Mesh(taperedTube(pts, 0.014, 0.003, 18, 6), woodMat);
      // Vertex colours: dark wood with a paler inside edge.
      const n = claw.geometry.getAttribute('position').count;
      const cols = new Float32Array(n * 3);
      for (let k = 0; k < n; k++) cols.set(k % 7 < 3 ? [0.36, 0.23, 0.13] : [0.2, 0.12, 0.07], k * 3);
      claw.geometry.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      addOutline(claw, ink);
      addAura(claw, aura);
      head.add(claw);
      const tip = new THREE.Mesh(new THREE.ConeGeometry(0.006, 0.03, 5), bronze);
      tip.position.copy(pts[4]).add(new THREE.Vector3(-dir.x * 0.012, 0.012, -dir.z * 0.012));
      tip.rotation.set(-dir.z * 0.9, 0, dir.x * 0.9);
      head.add(tip);
    }
    const collar = new THREE.Mesh(new THREE.TorusGeometry(0.02, 0.006, 6, 14), bronze);
    collar.rotation.x = Math.PI / 2;
    collar.position.y = -0.015;
    head.add(collar);

    // Orb: a faceted crystal shell around a swirling core of light.
    const orbY = ORB_Y - 0.52;
    this.orbMat = new THREE.ShaderMaterial({
      fog: false,
      uniforms: { uC1: { value: this.shownC1 }, uC2: { value: this.shownC2 }, uTime: { value: 0 }, uPower: { value: 0 } },
      vertexShader: /* glsl */ `varying vec3 vN; varying vec3 vP; varying vec3 vV;
        void main() { vN = normalize(normalMatrix * normal); vP = position; vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uC1, uC2; uniform float uTime, uPower; varying vec3 vN; varying vec3 vP; varying vec3 vV;
        float h(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float n3(vec3 p) { vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(h(i), h(i + vec3(1,0,0)), f.x), mix(h(i + vec3(0,1,0)), h(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(h(i + vec3(0,0,1)), h(i + vec3(1,0,1)), f.x), mix(h(i + vec3(0,1,1)), h(i + vec3(1,1,1)), f.x), f.y), f.z); }
        void main() {
          float ndv = max(dot(normalize(vN), normalize(vV)), 0.0);
          vec3 p = vP * 26.0;
          float a = uTime * 0.9;
          p.xz = mat2(cos(a), -sin(a), sin(a), cos(a)) * p.xz;
          float swirl = n3(p + vec3(0.0, uTime * 1.3, 0.0)) * 0.6 + n3(p * 2.1 - vec3(uTime, 0.0, uTime * 0.7)) * 0.4;
          vec3 col = mix(uC1, uC2, smoothstep(0.35, 0.8, swirl));
          float core = pow(ndv, 1.5);
          float k = 0.8 + uPower * 2.4;
          gl_FragColor = vec4(col * (0.4 + core * k + swirl * 0.7) + uC2 * pow(ndv, 9.0) * (0.5 + uPower * 1.8), 1.0);
        }`,
    });
    this.orbCore = new THREE.Mesh(new THREE.IcosahedronGeometry(0.038, 3), this.orbMat);
    this.orbCore.position.y = orbY;
    this.orbShell = new THREE.Mesh(
      new THREE.IcosahedronGeometry(0.052, 1),
      new THREE.MeshPhysicalMaterial({ color: '#ffffff', roughness: 0.05, metalness: 0, transparent: true, opacity: 0.22, flatShading: true, depthWrite: false, emissive: new THREE.Color('#ffffff'), emissiveIntensity: 0.25 }),
    );
    this.orbShell.position.y = orbY;
    head.add(this.orbCore, this.orbShell);
    // Rune rings.
    this.ring1 = new THREE.Mesh(bandGeometry(0.082, 0.108, 72), runeBandMaterial(this.ringColor, 16, 3));
    this.ring2 = new THREE.Mesh(bandGeometry(0.064, 0.076, 56), runeBandMaterial(this.ringColor, 11, 21));
    for (const r of [this.ring1, this.ring2]) {
      r.position.y = orbY;
      r.renderOrder = 32;
      head.add(r);
    }
    this.glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true }));
    this.glow.position.y = orbY;
    this.flare = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true, opacity: 0 }));
    this.flare.position.y = orbY;
    head.add(this.glow, this.flare);
    this.sigil = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.sigilMat);
    this.sigil.position.y = orbY;
    this.sigil.renderOrder = 33;
    head.add(this.sigil);
    g.add(head);
    g.traverse((o) => {
      o.frustumCulled = false;
      if ((o as THREE.Mesh).isMesh && !(o as THREE.Mesh).material) return;
      o.renderOrder = Math.max(o.renderOrder, 29);
    });
  }

  setSpell(id: SpellId, color: string, color2: string) {
    if (id !== this.spell) this.flourish = 1;
    this.spell = id;
    this.c1.set(color);
    this.c2.set(color2);
  }

  /** Recoil. 1 = a full cast. */
  kick(strength = 1, direction?: { x: number; y: number }) {
    // The cast is a gesture, not a jolt: a short pull back, a snap forward past the mark,
    // then the recoil (the spring) as follow-through. See castCurve.
    this.castAge = 0;
    this.castSpell = this.spell;
    this.swipeDir = direction ? { x: direction.x, y: direction.y } : null;
    this.castPower = strength;
    this.recoiled = false;
  }
  private startSigil(life: number, size: number, star: boolean) {
    this.sigilAge = 0;
    this.sigilLife = life;
    this.sigilSize = size;
    this.sigilStar = star;
  }
  /** The flame round the staff while a spell is charged (uAura 0..1). */
  readonly aura = { uAura: { value: 0 }, uColor: { value: new THREE.Color() }, uTime: { value: 0 } };
  private castAge = 99;
  private castSpell: SpellId | null = null;
  private swipeDir: { x: number; y: number } | null = null;
  private castPower = 1;
  private recoiled = true;

  /** World position of the orb (where spells leave the staff). */
  orbWorld(out = new THREE.Vector3()) {
    return this.orbCore.getWorldPosition(out);
  }

  /**
   * Where the orb is once the staff is up. A spell cast while the staff is still coming back
   * from being put away leaves from here, not from below the view (a fireball from down
   * there hits the ground a few metres out).
   */
  orbRaised(out = new THREE.Vector3()) {
    this.orbWorld(out);
    const parent = this.group.parent;
    if (!parent || this.sunk.lengthSq() === 0) return out;
    return out.sub(_v.copy(this.sunk).applyQuaternion(parent.getWorldQuaternion(_q)));
  }

  update(dt: number, f: StaffFrame, fx: SpellParticles) {
    this.group.visible = this.visible;
    if (!this.visible) return;
    const k = f.charge;
    // Colours ease to the new spell's.
    this.shownC1.lerp(this.c1, Math.min(1, dt * 8));
    this.shownC2.lerp(this.c2, Math.min(1, dt * 8));
    this.flourish = Math.max(0, this.flourish - dt * 2.4);
    this.castAge += dt;
    const thrust = this.castAge < castDuration() ? castCurve(this.castAge) * Math.min(1.2, this.castPower) : 0;
    const away = (f.stow ?? 0) > 0.5;
    const eye = this.group.parent;
    if (!this.recoiled && this.castAge >= castImpactTime()) {
      this.recoiled = true;
      this.kickV += 12 * this.castPower;
      this.flare.material.opacity = Math.min(1, this.castPower);
      // The release shows at the staff: the circle snaps open and sparks leave along the aim.
      if (!away) {
        this.moments.bursts++;
        this.startSigil(SIGIL_LIFE, 0.13 + 0.05 * Math.min(1.2, this.castPower), true);
        if (eye) {
          const p = this.orbWorld(_p);
          _d.set(0, 0, -1).applyQuaternion(eye.getWorldQuaternion(_q)).multiplyScalar(5).add(this.orbVel);
          fx.sparks.emit({ count: 8 + 9 * this.castPower, pos: p, spread: 0.03, vel: _d, speed: 2.2, color: this.shownC2, color2: this.shownC1, intensity: 3, size: 0.018, life: 0.24, drag: 4 });
        }
      }
    }
    // Full charge: one clear pop, then the rings burn brighter while it is held.
    const isFull = k >= 0.995;
    if (isFull && !this.wasFull && !away) {
      this.moments.pops++;
      this.startSigil(0.26, 0.12, false);
      this.flare.material.opacity = 0.85;
      this.kickV += 3;
      fx.sparks.emit({ count: 14, pos: this.orbWorld(_p), spread: 0.02, vel: this.orbVel, speed: 1.5, color: this.shownC2, color2: this.shownC1, intensity: 3.2, size: 0.016, life: 0.3, drag: 3 });
    }
    this.wasFull = isFull || (this.wasFull && k > 0.6);
    this.full += ((isFull ? 1 : 0) - this.full) * Math.min(1, dt * 12);
    // Recoil: a damped spring.
    this.kickV += (-this.kickX * 120 - this.kickV * 13) * dt;
    this.kickX += this.kickV * dt;
    this.lag += (THREE.MathUtils.clamp(f.turn, -3, 3) - this.lag) * Math.min(1, dt * 7);

    // Where the orb sits and which way the staff leans.
    const follow = f.orbTarget ? 1 : 0;
    this.follow += (follow - this.follow) * Math.min(1, dt * 7);
    const orb = new THREE.Vector3();
    const axis = new THREE.Vector3();
    if (f.orbTarget) {
      // Floating by the hand: upright, leaning a little toward the middle of the view.
      // The shaft leans away from the hand, toward the nearer side of the screen, so it
      // never runs down behind the arm.
      orb.copy(f.orbTarget);
      axis.set(-0.5 * Math.tanh(f.orbTarget.x * 5 + 0.4), 1, -0.12).normalize();
    } else {
      orb.copy(REST_ORB);
      orb.x += f.sway * 0.014;
      orb.y += -Math.abs(f.sway) * 0.014 + Math.sin(f.time * 1.6) * 0.004;
      axis.copy(REST_AXIS);
    }
    // Cock the staff while the cut is traced, then sweep across the seam when it opens.
    let sweep = 0;
    if (this.spell === 'skyrend' && this.castSpell === this.spell && this.castAge < 1.4) {
      const windup = THREE.MathUtils.smoothstep(this.castAge, 0, 0.53);
      const slice = THREE.MathUtils.smoothstep(this.castAge, 0.63, 0.81);
      const settle = 1 - THREE.MathUtils.smoothstep(this.castAge, 0.85, 1.4);
      sweep = (0.32 * windup - 1.14 * slice) * settle;
      if (this.swipeDir) {
        // Negative sweep is the forward stroke. Keep the world-space staff close to the tracked hand.
        const reach = f.orbTarget ? 0.055 : 0.30;
        orb.x -= sweep * reach * this.swipeDir.x;
        orb.y -= sweep * reach * this.swipeDir.y;
        sweep *= -this.swipeDir.x;
      } else {
        orb.x += sweep * (f.orbTarget ? 0.045 : 0.30);
        orb.y += sweep * 0.07;
      }
    }
    // Put away: it sinks below the view and tips back.
    const stow = f.stow ?? 0;
    orb.y -= stow * 0.75;
    orb.z += stow * 0.2;
    const ease = Math.min(1, dt * (f.orbTarget ? 16 : 9));
    this.orbPos.lerp(orb, ease);
    this.sunk.lerp(_v.set(0, -stow * 0.75, stow * 0.2), ease);
    this.axis.lerp(axis, Math.min(1, dt * 9)).normalize();
    this.aura.uAura.value += (Math.min(1, k * 1.3) - this.aura.uAura.value) * Math.min(1, dt * 9);
    this.aura.uColor.value.copy(this.shownC1);
    this.aura.uTime.value = f.time;
    // The charge trembles more and more toward full.
    const [shakeX, shakeY] = tremble(k, f.time);
    const shake = 0.0045;
    // Charging pulls the staff back and up; a cast kicks the head up and back.
    this.group.quaternion.setFromUnitVectors(UP, this.axis);
    this.group.quaternion.multiply(_q.setFromEuler(_e.set(-k * 0.12 + this.kickX * 0.45 - this.flourish * 0.2 - thrust * 0.3, 0, sweep + this.lag * 0.04 + Math.sin(f.time * 1.6) * 0.008 + f.sway * 0.02)));
    // In front of the tracked hand the staff is nearer the eye, and scaled down to look the
    // same size; so the fingers never hide the orb.
    const scale = 1 + ((f.followScale ?? 1) - 1) * this.follow;
    this.group.scale.setScalar(scale);
    _v.set(0, ORB_Y * scale, 0).applyQuaternion(this.group.quaternion);
    this.group.position.set(
      this.orbPos.x - _v.x + (shakeX * shake - this.lag * 0.014) * scale,
      this.orbPos.y - _v.y + (shakeY * shake + k * 0.035 - this.kickX * 0.05 + thrust * 0.03) * scale,
      this.orbPos.z - _v.z + (k * 0.06 + this.kickX * 0.12 - thrust * 0.15) * scale,
    );

    // Orb, rings and glow.
    const pulse = 1 + Math.sin(f.time * 3.1) * 0.04 + k * 0.55 + this.flourish * 0.5;
    this.orbCore.scale.setScalar(pulse);
    this.orbShell.scale.setScalar(1 + k * 0.4 + this.flourish * 0.25);
    this.orbShell.rotation.y += dt * (0.6 + k * 3);
    this.orbShell.rotation.x += dt * 0.35;
    this.orbMat.uniforms.uTime.value = f.time;
    this.orbMat.uniforms.uPower.value = k * 0.55 + this.flourish * 0.4 + this.flare.material.opacity * 0.6 + this.full * 0.25;
    (this.orbShell.material as THREE.MeshPhysicalMaterial).emissive.copy(this.shownC1);
    this.spin += dt * (0.9 + k * 7 + this.flourish * 9);
    const open = 1 + k * 0.32 + this.flourish * 0.3 + Math.max(0, this.kickX) * 2.2;
    this.ring1.scale.setScalar(open);
    this.ring2.scale.setScalar(open);
    this.ring1.rotation.set(0.5 + Math.sin(f.time * 0.7) * 0.15, this.spin, 0.25);
    this.ring2.rotation.set(-0.9 + this.flourish * 2, -this.spin * 1.6, 1.1 + Math.cos(f.time * 0.9) * 0.2);
    this.ringColor.copy(this.shownC1).lerp(this.shownC2, 0.25).multiplyScalar(1.25 + k * 0.9 + this.full * (0.5 + 0.25 * Math.sin(f.time * 17)));
    this.glow.material.color.copy(this.shownC1).multiplyScalar(0.3 + k * 0.4);
    this.glow.scale.setScalar(0.15 + k * 0.16 + Math.sin(f.time * 4.3) * 0.006);
    this.flare.material.color.copy(this.shownC2).multiplyScalar(1.4);
    this.flare.material.opacity = Math.max(0, this.flare.material.opacity - dt * 5);
    this.flare.scale.setScalar(0.24 + (1 - this.flare.material.opacity) * 0.5);

    // The cast circle. It is drawn unseen for the first frames so its shader is ready.
    this.sigilAge += dt;
    const su = this.sigilMat.uniforms;
    const snap = sigilOpen(this.sigilAge, this.sigilLife);
    this.sigil.visible = snap > 0 || this.primed < 3;
    if (this.primed < 3) this.primed++;
    su.uSize.value = this.sigilSize * snap * scale;
    su.uSweep.value = sigilSweep(this.sigilAge, this.sigilLife);
    su.uFade.value = snap > 0 ? Math.min(1, snap * 1.4) : 0;
    su.uSpin.value = this.sigilAge * 1.6;
    su.uStar.value = this.sigilStar ? Math.max(0, 1 - this.sigilAge / 0.11) : 0;
    (su.uColor.value as THREE.Color).copy(this.shownC1).lerp(this.shownC2, 0.3).multiplyScalar(1.5);
    (su.uHot.value as THREE.Color).copy(this.shownC2).lerp(this.shownC1, 0.25).multiplyScalar(1.7);

    // Where the orb is going, so motes thrown at it arrive while the caster walks or turns.
    const at = this.orbWorld(_p);
    if (this.tracked && dt > 1e-4) {
      _d.copy(at).sub(this.orbPrev).divideScalar(dt);
      if (_d.lengthSq() > 400) _d.setLength(20);
      this.orbVel.lerp(_d, Math.min(1, dt * 14));
    }
    this.orbPrev.copy(at);
    this.tracked = true;
    // Charging draws motes in from the air in front of the caster, faster toward full.
    if (k > 0.04 && !away && eye) {
      this.moteAcc += dt * (12 + k * 44);
      const n = Math.min(4, Math.floor(this.moteAcc));
      this.moteAcc -= n;
      if (n > 0) eye.getWorldQuaternion(_q);
      for (let i = 0; i < n; i++) {
        // From ahead and the sides, never from behind the eye.
        _d.set(Math.random() - 0.5, Math.random() - 0.5, -0.05 - Math.random() * 0.6).normalize().applyQuaternion(_q);
        const reach = (0.26 + Math.random() * 0.3 + k * 0.12) * scale;
        const life = 0.24 + Math.random() * 0.14;
        _v.copy(at).addScaledVector(_d, reach);
        _d.multiplyScalar(-reach / life).add(this.orbVel);
        fx.sparks.emit({ count: 1, pos: _v, spread: 0, vel: _d, speed: 0, drag: 0, color: this.shownC2, color2: this.shownC1, intensity: 2.6, size: (0.011 + k * 0.009) * scale, life });
      }
    } else this.moteAcc = 0;

    // Particles from the orb, more of them while charging.
    this.emitAcc += dt * (9 + k * 55);
    if (this.emitAcc >= 1) {
      const p = this.orbWorld();
      const n = Math.min(4, Math.floor(this.emitAcc));
      this.emitAcc -= n;
      for (let i = 0; i < n; i++) STYLES[this.spell].emit(fx, p, k, f.time + i * 0.07, this.shownC1, this.shownC2);
    }
  }
}

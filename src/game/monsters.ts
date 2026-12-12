// The monster: one giant moss golem at a time, modelled and animated in code. A hulking
// pile of boulders several times the player's height that walks straight at the player at a
// slow, steady pace, shakes the ground with every step, staggers under a heavy hit, slams
// the ground when it arrives, and falls apart into physics rubble when it dies. A new one
// then rises far away after a short pause.
// Its brain lives in monsterAI.ts. This file owns the body, the animation, the health bar
// and the one-at-a-time spawning.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { AI_CONFIG, newBrain, think, type AIState, type Brain, type MonsterKind } from './monsterAI';
import { Shockwave } from './effects';
import { sharedUniforms } from './materials';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addOutline, outlineMaterial } from './toon';
import type { DamageKind, DebrisApi, GrassApi, SpellParticles, SpellTarget } from './spells/types';
import type { Player } from './player';
import { SPAWN, WALK_LIMIT } from './world/heightmap';
import type { Sfx } from './audio';

export interface MonsterDeps {
  scene: THREE.Scene;
  physics: RAPIER.World;
  terrainCollider: RAPIER.Collider | null;
  groundHeight(x: number, z: number): number;
  fx: SpellParticles;
  debris: DebrisApi;
  grass: GrassApi;
  player: Player;
  sfx: Sfx;
  addShake(amount: number): void;
  stats: Record<string, number>;
  camera: THREE.Camera;
  /** Knocks down the trees and buildings in a circle on the ground (the giant walks through them). */
  trample(at: THREE.Vector3, radius: number, dir: THREE.Vector3): void;
  /** Told of every heavy hit and every kill (for the HUD). */
  onHit?(amount: number, lethal: boolean, at: THREE.Vector3): void;
}

/** The golem model is built about 3.5 m tall; the giant is this many times that. */
export const GIANT_SCALE = 3.2;
/** Seconds between one giant falling and the next rising. */
export const RESPAWN_DELAY = 6;
/** How far from the player a new giant rises (m). */
export const SPAWN_DISTANCE = 105;

const STATS: Record<MonsterKind, { hp: number; radius: number; height: number; mass: number; damage: number; fly: number }> = {
  golem: { hp: 1200, radius: 1.35 * GIANT_SCALE, height: 3.5 * GIANT_SCALE, mass: 12, damage: 45, fly: 0 },
};
/** Damage in one hit that makes it flinch. */
const STAGGER_AT = 60;

// ------------------------------------------------------------------ materials and shapes

interface MonsterUniforms {
  uFlash: { value: number };
  uFrost: { value: number };
  uDissolve: { value: number };
}

interface MonsterLook {
  /** 0..1: how much moss grows on the upward faces. */
  moss?: number;
  /** 0..1: glowing veins in the stone. */
  veins?: number;
  rough?: number;
}

/**
 * Rounded, painted stone with moss and tiny flowers on whatever faces up and veins of light
 * in the cracks, plus a hit flash and a noise dissolve (uniforms per monster).
 */
function monsterMaterial(color: THREE.ColorRepresentation, u: MonsterUniforms, look: MonsterLook = {}) {
  const m = new THREE.MeshStandardMaterial({ color, roughness: look.rough ?? 0.95, metalness: 0 });
  const own = { uDaylight: sharedUniforms.uDaylight, uMoss: { value: look.moss ?? 0.8 }, uVeins: { value: look.veins ?? 0.3 }, uTime: timeUniform };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, own);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vObj; varying float vUpN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position; vUpN = normalize(mat3(modelMatrix) * normal).y;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uFlash, uFrost, uDissolve, uMoss, uVeins, uTime, uDaylight; varying vec3 vObj; varying float vUpN;
        float mHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float mNoise(vec3 p) {
          vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(mHash(i), mHash(i + vec3(1,0,0)), f.x), mix(mHash(i + vec3(0,1,0)), mHash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(mHash(i + vec3(0,0,1)), mHash(i + vec3(1,0,1)), f.x), mix(mHash(i + vec3(0,1,1)), mHash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float mVein = 0.0;`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float dn = mNoise(vObj * 4.2) * 0.7 + mNoise(vObj * 11.0) * 0.3;
        if (uDissolve > 0.001 && dn < uDissolve) discard;
        // Painted stone: broad soft patches, no speckle.
        diffuseColor.rgb *= 0.9 + 0.2 * smoothstep(0.35, 0.65, mNoise(vObj * 2.2));
        // Moss on everything that faces up, with a ragged edge and tiny flowers in it.
        float mossN = mNoise(vObj * 3.1) * 0.65 + mNoise(vObj * 9.0) * 0.35;
        float moss = smoothstep(0.3, 0.38, vUpN + (mossN - 0.5) * 1.1) * uMoss;
        vec3 mossCol = mix(vec3(0.17, 0.52, 0.13), vec3(0.42, 0.74, 0.18), smoothstep(0.4, 0.6, mNoise(vObj * 5.0 + 2.0)));
        diffuseColor.rgb = mix(diffuseColor.rgb, mossCol, moss);
        vec3 cell = floor(vObj * 9.0);
        float fl = step(0.9, mHash(cell)) * smoothstep(0.42, 0.2, length(fract(vObj * 9.0) - 0.5)) * step(0.6, moss);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(1.0, 0.5, 0.78), vec3(1.0, 0.97, 0.7), step(0.5, mHash(cell + 3.0))), fl);
        // Veins of light in the cracks of the bare stone.
        mVein = smoothstep(0.014, 0.004, abs(mNoise(vObj * 2.6 + 7.0) - 0.5)) * smoothstep(0.45, 0.6, mNoise(vObj * 1.3 + 2.0)) * uVeins * (1.0 - moss);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.84, 1.0), uFrost * 0.82);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // A little self-light, so a monster with the sun behind it is not a black shape.
        totalEmissiveRadiance += diffuseColor.rgb * 0.16 * uDaylight;
        totalEmissiveRadiance += vec3(0.25, 1.5, 1.05) * mVein * (0.75 + 0.25 * sin(uTime * 2.0 + vObj.y * 3.0));
        // Light the cracks and grazing facets on a hit. The broad stone faces keep their shading.
        float grazing = 1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
        float hitLight = 0.10 + 0.65 * smoothstep(0.55, 0.95, grazing) + 1.1 * mVein;
        totalEmissiveRadiance += vec3(1.1, 0.81, 0.42) * uFlash * hitLight;
        totalEmissiveRadiance += vec3(0.2, 0.5, 0.9) * uFrost * (0.15 + pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.5));
        if (uDissolve > 0.001) totalEmissiveRadiance += vec3(0.7, 3.2, 1.4) * smoothstep(uDissolve + 0.1, uDissolve, dn);`,
      );
  };
  m.customProgramCacheKey = () => 'monster2';
  return m;
}
/** Seconds, for the pulse of the veins (set by the manager every frame). */
const timeUniform = { value: 0 };

function glowMaterial(r: number, g: number, b: number) {
  return new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), fog: false });
}

const geoCache = new Map<string, THREE.BufferGeometry>();
function cached<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key) as T | undefined;
  if (!g) geoCache.set(key, (g = make()));
  return g;
}
/** A river-worn boulder: a smooth ball with a few big soft lumps, never a facet. */
function rock(seed: number, sx: number, sy: number, sz: number, detail = 4) {
  return cached(`rock${seed},${sx},${sy},${sz},${detail}`, () => {
    const g = new THREE.IcosahedronGeometry(1, detail);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    const gn = g.getAttribute('normal') as THREE.BufferAttribute;
    const f = (x: number, y: number, z: number) => {
      const a = Math.sin(x * 2.1 + seed * 1.7) * Math.cos(y * 1.9 + seed) + Math.sin(z * 2.3 - seed * 0.6) * Math.cos(x * 1.3 + y * 1.1);
      const b = Math.sin(x * 4.7 + y * 3.9 + seed * 2.3) * Math.sin(z * 4.3 - seed);
      return 1 + 0.085 * a + 0.03 * b;
    };
    for (let i = 0; i < gp.count; i++) {
      const x = gp.getX(i), y = gp.getY(i), z = gp.getZ(i);
      const k = f(x, y, z);
      gp.setXYZ(i, x * k * sx, y * k * sy, z * k * sz);
      // Normal of the ellipsoid: close enough under such gentle lumps, and always smooth.
      const nx = x / sx, ny = y / sy, nz = z / sz;
      const l = Math.hypot(nx, ny, nz) || 1;
      gn.setXYZ(i, nx / l, ny / l, nz / l);
    }
    g.deleteAttribute('uv');
    g.computeBoundingSphere();
    return g;
  });
}

interface Rig {
  group: THREE.Group;
  mats: THREE.Material[];
  u: MonsterUniforms;
  /** Named pivots the animation moves. */
  parts: Record<string, THREE.Object3D>;
  /** Parts that glow (hidden while dissolving). */
  glows: THREE.Object3D[];
}

// Bright enough to glow a little, not so bright that the shapes wash out up close.
const EYE_GLOW = glowMaterial(0.35, 1.5, 0.85);
const EYE_HOT = glowMaterial(1.3, 1.9, 1.5);
const SOCKET = new THREE.MeshBasicMaterial({ color: '#16222a', fog: false });
const CORE_GLOW = glowMaterial(0.3, 1.35, 0.95);
const CORE_WHITE = glowMaterial(1.3, 1.9, 1.6);
const PETALS = [glowMaterial(1.0, 0.5, 0.78), glowMaterial(1.0, 0.95, 0.62), glowMaterial(0.98, 0.98, 1.0)];
const INK_MAT = outlineMaterial({ width: 0.0026, min: 3, far: 400 });

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  return m;
}

/** A small flower: a stem, five round petals and a heart. */
function flowerGeo() {
  return cached('petals', () => {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const p = new THREE.SphereGeometry(0.055, 7, 5);
      p.scale(1, 0.35, 0.75);
      p.translate(0.06, 0, 0);
      p.rotateY(a);
      parts.push(p);
    }
    const g = mergeGeometries(parts)!;
    g.translate(0, 0.16, 0);
    return g;
  });
}
function stemGeo() {
  return cached('stem', () => {
    const g = new THREE.CylinderGeometry(0.008, 0.012, 0.16, 5);
    g.translate(0, 0.08, 0);
    return g;
  });
}
function tuftGeo() {
  return cached('tuft', () => {
    // A clump of round leaves, like the bushes of the valley.
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = i * 1.7;
      const p = new THREE.IcosahedronGeometry(i === 0 ? 0.2 : 0.14, 2);
      p.translate(i === 0 ? 0 : Math.cos(a) * 0.14, i === 0 ? 0.12 : 0.07, i === 0 ? 0 : Math.sin(a) * 0.14);
      parts.push(p);
    }
    const g = mergeGeometries(parts)!;
    g.deleteAttribute('uv');
    return g;
  });
}

function buildGolem(): Rig {
  const u: MonsterUniforms = { uFlash: { value: 0 }, uFrost: { value: 0 }, uDissolve: { value: 0 } };
  const stone = monsterMaterial('#bdb7ab', u, { moss: 0.9, veins: 0.5 });
  const pale = monsterMaterial('#d2ccbf', u, { moss: 0.55, veins: 0.25 });
  const dark = monsterMaterial('#8e8a86', u, { moss: 0.3, veins: 0.7 });
  const leaf = monsterMaterial('#4fae3a', u, { moss: 0, veins: 0, rough: 1 });
  const stemMat = monsterMaterial('#3c8a30', u, { moss: 0, veins: 0 });
  const group = new THREE.Group();
  const body = new THREE.Group();
  body.position.y = 1.55;
  group.add(body);
  const inked: THREE.Mesh[] = [];
  const part = (geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    const m = mesh(geo, mat, x, y, z);
    inked.push(m);
    return m;
  };
  /** Moss tufts and flowers growing out of a stone, on its upper side. */
  const garden = (on: THREE.Object3D, spots: [number, number, number, number][], flowers = true) => {
    spots.forEach(([x, y, z, k], i) => {
      const t = mesh(tuftGeo(), leaf, x, y, z, false);
      t.scale.setScalar(k);
      t.rotation.y = i * 2.1;
      inked.push(t);
      on.add(t);
      if (!flowers) return;
      for (let f = 0; f < 2; f++) {
        const a = i * 1.9 + f * 2.7;
        const fx = x + Math.cos(a) * 0.2 * k, fz = z + Math.sin(a) * 0.2 * k;
        const st = mesh(stemGeo(), stemMat, fx, y + 0.05 * k, fz, false);
        const pt = mesh(flowerGeo(), PETALS[(i + f) % 3], fx, y + 0.05 * k, fz, false);
        st.scale.setScalar(1.5 * k);
        pt.scale.setScalar(1.5 * k);
        pt.rotation.set(Math.cos(a) * 0.3, a, Math.sin(a) * 0.3);
        on.add(st, pt);
      }
    });
  };

  // Torso: one great rounded boulder leaning forward, a lighter chest plate, a mossy back.
  const torso = part(rock(3, 1.3, 1.15, 1.02), stone, 0, 0.78, 0);
  torso.rotation.x = 0.2;
  const chest = part(rock(4, 0.95, 0.8, 0.5), pale, 0, 0.72, 0.62);
  const belly = part(rock(5, 0.98, 0.72, 0.84), dark, 0, 0.0, 0.05);
  const hump = part(rock(7, 1.08, 0.62, 0.8), stone, 0, 1.42, -0.32);
  hump.rotation.x = -0.3;
  garden(body, [[-0.55, 1.98, -0.3, 1.5], [0.5, 2.0, -0.42, 1.7], [0.0, 2.06, -0.6, 1.3], [-0.2, 1.9, 0.1, 0.9], [0.85, 1.75, -0.1, 1.0]]);
  // The core: a ball of light set deep in the chest, ringed with small stones.
  const core = mesh(cached('core', () => new THREE.SphereGeometry(0.27, 20, 14)), CORE_GLOW, 0, 0.74, 1.08, false);
  core.scale.set(1, 1, 0.45);
  const coreHeart = mesh(cached('coreHeart', () => new THREE.SphereGeometry(0.13, 14, 10)), CORE_WHITE, 0, 0.74, 1.16, false);
  coreHeart.scale.set(1, 1, 0.5);
  for (let i = 0; i < 7; i++) {
    const a = (i / 7) * Math.PI * 2 + 0.3;
    const s = part(rock(41 + i, 0.13, 0.13, 0.11, 2), i % 2 ? dark : stone, Math.cos(a) * 0.36, 0.74 + Math.sin(a) * 0.36, 1.06);
    body.add(s);
  }
  // Head: a round stone sunk between the shoulders, a heavy brow, two big glowing eyes.
  const head = new THREE.Group();
  head.position.set(0, 1.62, 0.5);
  head.add(part(rock(11, 0.56, 0.5, 0.54), pale));
  const brow = part(rock(13, 0.6, 0.2, 0.42), stone, 0, 0.36, 0.06);
  brow.rotation.x = 0.18;
  head.add(brow);
  head.add(part(rock(15, 0.34, 0.2, 0.3), dark, 0, -0.3, 0.2));
  const eyeGeo = cached('eye', () => new THREE.SphereGeometry(0.105, 14, 10));
  const eyeL = mesh(eyeGeo, EYE_GLOW, -0.22, 0.0, 0.5, false);
  const eyeR = mesh(eyeGeo, EYE_GLOW, 0.22, 0.0, 0.5, false);
  for (const e of [eyeL, eyeR]) e.scale.set(1, 1.2, 0.6);
  head.add(eyeL, eyeR);
  for (const e of [eyeL, eyeR]) {
    // A dark socket behind each eye and a bright pupil in it: the eyes read as eyes.
    const socket = mesh(eyeGeo, SOCKET, e.position.x, e.position.y, e.position.z - 0.035, false);
    socket.scale.set(1.4, 1.55, 0.6);
    const pupil = mesh(eyeGeo, EYE_HOT, e.position.x, e.position.y + 0.01, e.position.z + 0.045, false);
    pupil.scale.set(0.42, 0.55, 0.3);
    head.add(socket, pupil);
  }
  garden(head, [[0.05, 0.5, -0.1, 1.1], [-0.3, 0.42, -0.2, 0.8]]);
  body.add(torso, chest, belly, hump, core, coreHeart, head);
  const parts: Record<string, THREE.Object3D> = { body, head, torso };
  // Arms: great round shoulders, long forearms and fists like river boulders.
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side * 1.34, 1.18, 0.1);
    arm.add(part(rock(17 + side, 0.56, 0.52, 0.56), stone, side * 0.05, 0.06, 0));
    arm.add(part(rock(19 + side, 0.36, 0.66, 0.38), dark, side * 0.12, -0.72, 0));
    garden(arm, [[side * 0.1, 0.52, -0.05, 1.5], [side * 0.3, 0.4, 0.2, 0.9]]);
    const fore = new THREE.Group();
    fore.position.set(side * 0.18, -1.35, 0.05);
    fore.add(part(rock(23 + side, 0.46, 0.62, 0.48), pale, 0, -0.34, 0));
    fore.add(part(rock(29 + side, 0.66, 0.6, 0.68), stone, 0, -1.02, 0.05));
    // Knuckles.
    for (let k = 0; k < 3; k++) fore.add(part(rock(51 + k, 0.2, 0.2, 0.2, 2), dark, (k - 1) * 0.34, -1.36, 0.42));
    arm.add(fore);
    body.add(arm);
    parts[side < 0 ? 'armL' : 'armR'] = arm;
    parts[side < 0 ? 'foreL' : 'foreR'] = fore;
  }
  // Legs: short and thick, on broad round feet.
  for (const side of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(side * 0.62, 1.3, 0);
    leg.add(part(rock(31 + side, 0.5, 0.62, 0.5), dark, 0, -0.45, 0));
    leg.add(part(rock(37 + side, 0.62, 0.36, 0.78), stone, 0, -1.06, 0.14));
    for (let k = 0; k < 3; k++) leg.add(part(rock(61 + k, 0.17, 0.15, 0.2, 2), pale, (k - 1) * 0.3, -1.2, 0.82));
    group.add(leg);
    parts[side < 0 ? 'legL' : 'legR'] = leg;
  }
  for (const m of inked) addOutline(m, INK_MAT);
  return { group, mats: [stone, pale, dark, leaf, stemMat], u, parts, glows: [core, coreHeart, eyeL, eyeR] };
}

// ------------------------------------------------------------------ one monster

let nextId = 1;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();

export class Monster implements SpellTarget {
  readonly id = nextId++;
  /** Centre of the body (what spells aim at). */
  readonly pos = new THREE.Vector3();
  readonly feet = new THREE.Vector3();
  readonly home = new THREE.Vector3();
  readonly radius: number;
  hp: number;
  readonly maxHp: number;
  brain: Brain;
  rig: Rig;
  alive = true;
  /** Counts down after death while the body dissolves or pops. */
  dying = 0;
  gone = false;
  yaw = 0;
  camp = -1;
  private phase = Math.random() * 10;
  private impulse = new THREE.Vector3();
  /** Height above the ground (thrown by blasts, lifted by the tornado). */
  private air = 0;
  private airV = 0;
  private hitFlag = false;
  private trampleIn = 0;
  /** Stands still (review shots). */
  freeze = false;
  private barBg: THREE.Sprite;
  private barFill: THREE.Sprite;
  private barShow = 0;
  private attackAnim = 0;
  private stepPhase = 0;
  private growlIn = 2 + Math.random() * 6;

  constructor(readonly kind: MonsterKind, x: number, z: number, private deps: MonsterDeps) {
    const st = STATS[kind];
    this.radius = st.radius;
    this.hp = this.maxHp = st.hp;
    this.rig = buildGolem();
    this.rig.group.scale.setScalar(GIANT_SCALE);
    this.brain = newBrain(Math.random() * Math.PI * 2);
    this.feet.set(x, deps.groundHeight(x, z), z);
    this.home.copy(this.feet);
    this.yaw = Math.random() * Math.PI * 2;
    const w = 2.2;
    this.barBg = new THREE.Sprite(new THREE.SpriteMaterial({ color: '#1a1410', transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.barFill = new THREE.Sprite(new THREE.SpriteMaterial({ color: '#7fe26a', transparent: true, opacity: 0, depthWrite: false, fog: false }));
    const bh = 0.1;
    this.barBg.scale.set(w + 0.06, bh + 0.06, 1);
    this.barFill.scale.set(w, bh, 1);
    this.barFill.userData.w = w;
    for (const b of [this.barBg, this.barFill]) {
      b.renderOrder = 12;
      b.position.y = st.height / GIANT_SCALE + 0.45;
      this.rig.group.add(b);
    }
    this.place();
  }

  get state(): AIState {
    return this.brain.state;
  }

  private place() {
    const st = STATS[this.kind];
    const g = this.rig.group;
    g.position.copy(this.feet);
    g.position.y += this.air;
    g.rotation.y = this.yaw;
    this.pos.set(this.feet.x, this.feet.y + this.air + st.height * 0.5, this.feet.z);
  }

  damage(amount: number, kind: DamageKind, from?: THREE.Vector3, knockback = 0) {
    if (!this.alive) return;
    const mult = 1;
    void kind;
    this.hp -= amount;
    // A heavy hit flashes and makes it flinch; a burn ticking every frame only smoulders.
    const hard = amount >= 4;
    if (amount >= STAGGER_AT) this.hitFlag = true;
    this.rig.u.uFlash.value = Math.max(this.rig.u.uFlash.value, hard ? 1 : 0.12);
    this.barShow = 4;
    this.deps.stats.damageDealt += amount * mult;
    if (from && knockback > 0) {
      _v.copy(this.pos).sub(from);
      _v.y = 0;
      // A blast under its own feet has no "away": it is driven back the way it came, off the player.
      if (_v.lengthSq() < this.radius * this.radius) _v.copy(this.pos).sub(this.deps.player.pos).setY(0);
      if (_v.lengthSq() < 1e-4) _v.set(0, 0, 1);
      _v.normalize().multiplyScalar(knockback / STATS[this.kind].mass);
      this.impulse.add(_v);
      if (knockback > 6) this.airV += Math.min(9, knockback / STATS[this.kind].mass) * 0.5;
    }
    if (hard) this.deps.sfx.monsterHit?.(this.kind, this.pos);
    if (hard || this.hp <= 0) this.deps.onHit?.(amount, this.hp <= 0, this.pos);
    if (this.hp <= 0) this.die(from);
  }

  push(dv: THREE.Vector3) {
    if (!this.alive) return;
    const m = STATS[this.kind].mass;
    this.impulse.x += dv.x / m;
    this.impulse.z += dv.z / m;
    if (dv.y > 0) this.airV += dv.y / m;
    this.barShow = Math.max(this.barShow, 1);
  }

  private die(from?: THREE.Vector3) {
    const d = this.deps;
    this.alive = false;
    this.hp = 0;
    this.brain.state = 'dead';
    d.player.kills++;
    d.stats.kills++;
    d.stats[`kills_${this.kind}`]++;
    this.barBg.visible = this.barFill.visible = false;
    d.sfx.monsterDeath?.(this.kind, this.pos);
    const { dust, sparks } = d.fx;
    {
      // Falls apart: every boulder becomes a physics chunk.
      const away = from ? _v2.copy(this.pos).sub(from).setY(0).normalize() : _v2.set(0, 0, 0);
      const cols = ['#8d8a80', '#6a665d', '#4f7a2c', '#7b776d'];
      let n = 0;
      this.rig.group.updateMatrixWorld(true);
      this.rig.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !m.castShadow || n > 44) return;
        m.getWorldPosition(_v);
        const size = (0.3 + ((n * 37) % 10) * 0.035) * GIANT_SCALE * 0.7;
        d.debris.spawn(_v.clone(), new THREE.Vector3(away.x * 6 + (Math.random() - 0.5) * 9, 3 + Math.random() * 8, away.z * 6 + (Math.random() - 0.5) * 9), size, cols[n % cols.length], 12 + Math.random() * 6);
        n++;
      });
      dust.emit({ count: 60, pos: this.pos, spread: 7, color: '#9a927f', color2: '#6f7a55', size: 5, life: 3.6, speed: 5, grow: 2 });
      sparks.emit({ count: 140, pos: this.pos, spread: 3, color: '#bfffd0', color2: '#3bd98a', intensity: 3, size: 0.22, life: 2, speed: 14, gravity: 6 });
      d.addShake(1);
      this.dying = 0.05;
      this.rig.group.visible = false;
    }
  }

  /** Returns an attack to resolve ('melee' | 'bolt') or null. */
  update(dt: number, time: number, others: Monster[]): 'melee' | null {
    const d = this.deps;
    const u = this.rig.u;
    u.uFlash.value = Math.max(0, u.uFlash.value - dt * 6);
    if (!this.alive) {
      this.dying -= dt;
      if (this.dying <= 0) this.gone = true;
      return null;
    }
    const cfg = AI_CONFIG[this.kind];
    const pl = d.player;
    const dx = pl.pos.x - this.feet.x, dz = pl.pos.z - this.feet.z;
    const dist = Math.hypot(dx, dz);
    const intent = think(
      this.brain,
      { dist, homeDist: Math.hypot(this.feet.x - this.home.x, this.feet.z - this.home.z), playerAlive: !pl.dead, hp: this.hp, hit: this.hitFlag, rnd: Math.random() },
      cfg,
      dt,
    );
    this.hitFlag = false;
    const frozen = this.freeze;

    // Movement wish.
    let wx = 0, wz = 0;
    if (intent.move === 'toward' || intent.move === 'away') {
      const s = intent.move === 'toward' ? 1 : -1;
      wx = (dx / (dist || 1)) * s;
      wz = (dz / (dist || 1)) * s;
    } else if (intent.move === 'home') {
      const hx = this.home.x - this.feet.x, hz = this.home.z - this.feet.z;
      const hl = Math.hypot(hx, hz) || 1;
      wx = hx / hl;
      wz = hz / hl;
    } else if (intent.move === 'heading') {
      wx = Math.sin(this.brain.heading);
      wz = Math.cos(this.brain.heading);
    }
    const wl = Math.hypot(wx, wz);
    let speed = this.freeze ? 0 : intent.speed;
    if (wl > 1e-3) {
      wx /= wl;
      wz /= wl;
    } else speed = 0;
    // Keep apart from other monsters.
    let sx = 0, sz = 0;
    for (const o of others) {
      if (o === this || !o.alive) continue;
      const ox = this.feet.x - o.feet.x, oz = this.feet.z - o.feet.z;
      const od = Math.hypot(ox, oz);
      const min = this.radius + o.radius + 0.3;
      if (od < min && od > 1e-3) {
        sx += (ox / od) * (min - od) * 3;
        sz += (oz / od) * (min - od) * 3;
      }
    }
    let vx = wx * speed + sx + this.impulse.x;
    let vz = wz * speed + sz + this.impulse.z;
    this.impulse.multiplyScalar(Math.exp(-dt * 3.2));
    if (frozen) {
      vx = this.impulse.x;
      vz = this.impulse.z;
    }
    // Nothing turns it aside: trees and walls in its way are smashed, a few times a second.
    this.trampleIn -= dt;
    if (this.trampleIn <= 0 && (Math.abs(vx) > 0.2 || Math.abs(vz) > 0.2)) {
      this.trampleIn = 0.16;
      const sp = Math.hypot(vx, vz) || 1;
      _v2.set(vx / sp, 0, vz / sp);
      _v.set(this.feet.x + _v2.x * this.radius * 0.5, this.feet.y, this.feet.z + _v2.z * this.radius * 0.5);
      d.trample(_v, this.radius * 1.05, _v2);
    }
    this.feet.x = THREE.MathUtils.clamp(this.feet.x + vx * dt, -WALK_LIMIT, WALK_LIMIT);
    this.feet.z = THREE.MathUtils.clamp(this.feet.z + vz * dt, -WALK_LIMIT, WALK_LIMIT);
    this.feet.y = d.groundHeight(this.feet.x, this.feet.z);
    // Thrown into the air.
    if (this.air > 0 || this.airV > 0) {
      this.air += this.airV * dt;
      this.airV -= 22 * dt;
      if (this.air <= 0) {
        if (this.airV < -9) this.damage(Math.abs(this.airV) * 0.8, 'arcane');
        this.air = 0;
        this.airV = 0;
      }
    }
    // Facing.
    const moving = Math.hypot(vx, vz);
    let face = this.yaw;
    if (intent.facePlayer) face = Math.atan2(dx, dz);
    else if (moving > 0.3) face = Math.atan2(vx, vz);
    if (!frozen) {
      let dy = face - this.yaw;
      dy -= Math.PI * 2 * Math.floor((dy + Math.PI) / (Math.PI * 2));
      this.yaw += dy * Math.min(1, dt * 1.6);
    }
    this.place();
    if (!frozen) this.animate(dt, time, moving, intent.attack);

    // Health bar: faces the camera by itself (sprites), shows after a hit or when alerted.
    this.barShow = Math.max(0, this.barShow - dt);
    const show = 0; // the slim bar at the top of the screen carries its health
    const bm = this.barBg.material, fm = this.barFill.material;
    bm.opacity += (show * 0.75 - bm.opacity) * Math.min(1, dt * 8);
    fm.opacity += (show - fm.opacity) * Math.min(1, dt * 8);
    const f = Math.max(0, this.hp / this.maxHp);
    // The fill shrinks toward its left end: move the sprite's anchor so that end stays put.
    const ff = Math.max(0.02, f);
    this.barFill.scale.x = (this.barFill.userData.w as number) * ff;
    this.barFill.center.x = 1 / (2 * ff);
    fm.color.setHSL(f * 0.33, 0.75, 0.52);

    // Sounds: footfalls and the odd growl.
    if (moving > 0.3) {
      // Heavy footfalls: each one is heard, seen as dust and felt more the nearer it is.
      const before = Math.floor(this.stepPhase);
      this.stepPhase += moving * dt * 0.5;
      if (Math.floor(this.stepPhase) !== before) {
        d.sfx.monsterStep?.(this.pos);
        d.addShake(footShake(dist));
        const side = Math.floor(this.stepPhase) % 2 ? 1 : -1;
        _v.set(this.feet.x + Math.cos(this.yaw) * side * 2.4, this.feet.y + 0.3, this.feet.z - Math.sin(this.yaw) * side * 2.4);
        d.fx.dust.emit({ count: 9, pos: _v, spread: 2.4, color: '#a89a84', color2: '#7d8a5a', size: 2.6, life: 1.6, speed: 2.2, grow: 1.8 });
      }
    }
    this.growlIn -= dt;
    if (this.growlIn <= 0 && this.brain.alerted) {
      this.growlIn = 4 + Math.random() * 7;
      d.sfx.monsterGrowl?.(this.kind, this.pos);
    }
    if (intent.attack) return 'melee';
    return null;
  }

  private animate(dt: number, time: number, moving: number, attack: boolean) {
    const p = this.rig.parts;
    const b = this.brain;
    {
      this.phase += dt * (0.5 + moving * 0.9);
      const walk = Math.min(1, moving / 1.2);
      const s = Math.sin(this.phase);
      p.legL.rotation.x = s * 0.55 * walk;
      p.legR.rotation.x = -s * 0.55 * walk;
      p.body.position.y = 1.55 + Math.abs(Math.cos(this.phase)) * 0.12 * walk + Math.sin(time * 1.3 + this.id) * 0.03;
      p.body.rotation.z = s * 0.07 * walk;
      p.body.rotation.x = 0.08 * walk;
      // Arms: swing while walking, rise for the slam, crash down on the hit.
      let raise = 0;
      if (b.state === 'windup') raise = Math.min(1, b.t / AI_CONFIG.golem.windup);
      if (attack) this.attackAnim = 1;
      this.attackAnim = Math.max(0, this.attackAnim - dt * 2.2);
      const slam = this.attackAnim;
      const up = raise * (1 - slam) * -2.7 + slam * 0.9;
      p.armL.rotation.x = -s * 0.35 * walk + up;
      p.armR.rotation.x = s * 0.35 * walk + up;
      p.armL.rotation.z = -0.12 - raise * 0.25;
      p.armR.rotation.z = 0.12 + raise * 0.25;
      p.foreL.rotation.x = -0.25 - raise * 0.6;
      p.foreR.rotation.x = -0.25 - raise * 0.6;
      p.body.rotation.x += -raise * 0.25 + slam * 0.5;
      p.head.rotation.y = Math.sin(time * 0.7 + this.id) * 0.15;
    }
  }

  dispose() {
    this.deps.scene.remove(this.rig.group);
    for (const m of this.rig.mats) m.dispose();
    this.barBg.material.dispose();
    this.barFill.material.dispose();
  }
}

// ------------------------------------------------------------------ the giant, one at a time

/** Camera shake from one footfall heard `dist` metres away: nothing past 90 m, strong up close. */
export function footShake(dist: number) {
  const k = Math.max(0, 1 - dist / 90);
  return 0.5 * k * k;
}

/** Where the next giant rises: `SPAWN_DISTANCE` from the player at angle `a`, kept inside the valley. */
export function spawnPoint(px: number, pz: number, a: number, limit = WALK_LIMIT - 8) {
  // Near the edge of the valley the first direction can fall outside it: turn until one fits.
  for (let k = 0; k < 16; k++) {
    const b = a + (k % 2 ? -1 : 1) * Math.ceil(k / 2) * (Math.PI / 8);
    const x = px + Math.sin(b) * SPAWN_DISTANCE, z = pz + Math.cos(b) * SPAWN_DISTANCE;
    if (Math.abs(x) <= limit && Math.abs(z) <= limit) return { x, z };
  }
  // Cannot happen in a valley wider than the spawn distance; toward the middle if it does.
  const l = Math.hypot(px, pz) || 1;
  return { x: px - (px / l) * SPAWN_DISTANCE, z: pz - (pz / l) * SPAWN_DISTANCE };
}

export class Monsters {
  readonly list: Monster[] = [];
  private rings: Shockwave[] = [];
  /** A new giant rises when there is none. Tests switch this off and place their own. */
  enabled = true;
  /** How many giants have risen. */
  risen = 0;
  private nextIn = 4;
  onSpawn?: (n: number, m: Monster) => void;

  constructor(private deps: MonsterDeps) {}

  /** One, for shader warm-up. */
  static warmUp(deps: MonsterDeps): Monster[] {
    return [new Monster('golem', 0, 10, deps)];
  }

  spawn(_kind: MonsterKind, x: number, z: number, _alerted = true): Monster {
    const m = new Monster('golem', x, z, this.deps);
    m.brain.alerted = true;
    m.brain.state = 'chase';
    this.deps.scene.add(m.rig.group);
    this.list.push(m);
    return m;
  }

  /** The living giant, if there is one. */
  get giant(): Monster | null {
    return this.list.find((m) => m.alive) ?? null;
  }

  counts() {
    const total = this.list.filter((m) => m.alive).length;
    return { golem: total, total, chasing: total };
  }

  update(dt: number, time: number) {
    const d = this.deps;
    const pl = d.player;
    timeUniform.value = time;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const m = this.list[i];
      if (m.gone) {
        m.dispose();
        this.list.splice(i, 1);
        continue;
      }
      if (m.update(dt, time, this.list) === 'melee') this.melee(m);
    }
    for (let i = this.rings.length - 1; i >= 0; i--) {
      if (!this.rings[i].update(dt)) {
        d.scene.remove(this.rings[i].mesh);
        this.rings[i].dispose();
        this.rings.splice(i, 1);
      }
    }
    // One at a time: when it has fallen, the next rises far away after a pause.
    if (this.enabled && !pl.dead && !this.list.some((m) => m.alive)) {
      this.nextIn -= dt;
      if (this.nextIn <= 0) {
        this.nextIn = RESPAWN_DELAY;
        const at = spawnPoint(pl.pos.x, pl.pos.z, Math.random() * Math.PI * 2);
        const m = this.spawn('golem', at.x, at.z);
        this.risen++;
        this.onSpawn?.(this.risen, m);
      }
    }
  }

  /** The slam when it reaches the player: a wide shock, and a very hard hit. */
  private melee(m: Monster) {
    const d = this.deps;
    const pl = d.player;
    const dist = Math.hypot(pl.pos.x - m.feet.x, pl.pos.z - m.feet.z);
    const st = STATS.golem;
    const reach = 2 * GIANT_SCALE;
    const at = new THREE.Vector3(m.feet.x + Math.sin(m.yaw) * reach, m.feet.y, m.feet.z + Math.cos(m.yaw) * reach);
    const ring = new Shockwave(at, 6.5 * GIANT_SCALE, new THREE.Color(0.9, 1.5, 0.6), 0.7);
    this.rings.push(ring);
    d.scene.add(ring.mesh);
    d.fx.dust.emit({ count: 50, pos: at, spread: 6, color: '#a89a84', color2: '#7d8a5a', size: 4.5, life: 2.2, speed: 6, grow: 2 });
    d.sfx.monsterSlam?.(at);
    d.addShake(Math.max(0, 1 - dist / 80));
    for (let i = 0; i < 10; i++) d.debris.spawn(at.clone().add(new THREE.Vector3(0, 0.5, 0)), new THREE.Vector3((Math.random() - 0.5) * 14, 6 + Math.random() * 8, (Math.random() - 0.5) * 14), 0.3 + Math.random() * 0.4, '#6f6a5e', 6);
    if (pl.pos.distanceTo(at) < 4.4 * GIANT_SCALE * 0.75 && pl.pos.y - at.y < 5) {
      pl.hurt(st.damage, m.pos);
      pl.knock(new THREE.Vector3(((pl.pos.x - m.feet.x) / (dist || 1)) * 14, 7, ((pl.pos.z - m.feet.z) / (dist || 1)) * 14));
    }
  }

  /** Removes the giant; the next one rises after a short pause (R key). */
  reset() {
    for (const m of this.list) m.dispose();
    this.list.length = 0;
    for (const r of this.rings) {
      this.deps.scene.remove(r.mesh);
      r.dispose();
    }
    this.rings = [];
    this.risen = 0;
    this.nextIn = 4;
  }

  /** The player fell: the giant sinks away, and another will come once they are back up. */
  calm() {
    for (const m of this.list) if (m.alive) m.gone = true;
    this.nextIn = RESPAWN_DELAY;
  }
}

export { SPAWN };

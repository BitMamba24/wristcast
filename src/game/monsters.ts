// Monsters, all modelled and animated in code:
//   Moss golem  - a hulking pile of boulders with a mossy back; slow, hits hard, breaks into
//                 rubble (physics chunks) when it dies.
//   Gloom wisp  - a small darting spirit; comes in swarms, pops in a burst of sparks.
//   Bog shaman  - a hunched, masked caster that keeps its distance and throws hex bolts;
//                 dissolves when it dies.
// Brains live in monsterAI.ts. This file owns bodies, animation, health bars, projectiles,
// camps and waves.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { AI_CONFIG, freeze as freezeBrain, newBrain, think, type AIState, type Brain, type MonsterKind } from './monsterAI';
import { glowTexture, Shockwave } from './effects';
import type { DamageKind, DebrisApi, GrassApi, SpellParticles, SpellTarget } from './spells/types';
import type { Player } from './player';
import { SITES, SPAWN, WALK_LIMIT } from './world/heightmap';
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
}

const STATS: Record<MonsterKind, { hp: number; radius: number; height: number; mass: number; damage: number; fly: number }> = {
  golem: { hp: 230, radius: 1.35, height: 3.5, mass: 9, damage: 26, fly: 0 },
  wisp: { hp: 18, radius: 0.5, height: 1.1, mass: 0.45, damage: 6, fly: 1.25 },
  shaman: { hp: 74, radius: 0.7, height: 2.3, mass: 1.6, damage: 14, fly: 0 },
};

// ------------------------------------------------------------------ materials and shapes

interface MonsterUniforms {
  uFlash: { value: number };
  uFrost: { value: number };
  uDissolve: { value: number };
}

/** Lit material with a hit flash, an icy coat and a noise dissolve (uniforms per monster). */
function monsterMaterial(color: THREE.ColorRepresentation, u: MonsterUniforms, opts: { rough?: number; flat?: boolean; emissive?: THREE.ColorRepresentation; double?: boolean } = {}) {
  const m = new THREE.MeshStandardMaterial({
    color, roughness: opts.rough ?? 0.92, metalness: 0, flatShading: opts.flat ?? true,
    emissive: new THREE.Color(opts.emissive ?? '#000000'), side: opts.double ? THREE.DoubleSide : THREE.FrontSide,
  });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vObj;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uFlash, uFrost, uDissolve; varying vec3 vObj;
        float mHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float mNoise(vec3 p) {
          vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(mHash(i), mHash(i + vec3(1,0,0)), f.x), mix(mHash(i + vec3(0,1,0)), mHash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(mHash(i + vec3(0,0,1)), mHash(i + vec3(1,0,1)), f.x), mix(mHash(i + vec3(0,1,1)), mHash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float dn = mNoise(vObj * 4.2) * 0.7 + mNoise(vObj * 11.0) * 0.3;
        if (uDissolve > 0.001 && dn < uDissolve) discard;
        diffuseColor.rgb *= 0.86 + 0.28 * mNoise(vObj * 6.0);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.84, 1.0), uFrost * 0.82);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // A little self-light, so a monster with the sun behind it is not a black shape.
        totalEmissiveRadiance += diffuseColor.rgb * 0.2;
        totalEmissiveRadiance += vec3(1.6, 1.5, 1.4) * uFlash;
        totalEmissiveRadiance += vec3(0.2, 0.5, 0.9) * uFrost * (0.15 + pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.5));
        if (uDissolve > 0.001) totalEmissiveRadiance += vec3(0.7, 3.2, 1.4) * smoothstep(uDissolve + 0.1, uDissolve, dn);`,
      );
  };
  m.customProgramCacheKey = () => 'monster';
  return m;
}

function glowMaterial(r: number, g: number, b: number) {
  return new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), fog: false });
}

const geoCache = new Map<string, THREE.BufferGeometry>();
/** A lumpy boulder (jittered icosahedron). */
function rock(seed: number, sx: number, sy: number, sz: number, detail = 1) {
  const key = `rock${seed},${sx},${sy},${sz},${detail}`;
  let g = geoCache.get(key);
  if (g) return g;
  g = new THREE.IcosahedronGeometry(1, detail);
  const gp = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i), y = gp.getY(i), z = gp.getZ(i);
    const h = Math.sin(x * 12.9898 * (seed + 1) + y * 78.233 + z * 37.719 * seed) * 43758.5453;
    const k = 0.82 + 0.34 * (h - Math.floor(h));
    gp.setXYZ(i, x * k * sx, y * k * sy, z * k * sz);
  }
  g.computeVertexNormals();
  geoCache.set(key, g);
  return g;
}
function cached<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
  let g = geoCache.get(key) as T | undefined;
  if (!g) geoCache.set(key, (g = make()));
  return g;
}

interface Rig {
  group: THREE.Group;
  mats: THREE.MeshStandardMaterial[];
  u: MonsterUniforms;
  /** Named pivots the animation moves. */
  parts: Record<string, THREE.Object3D>;
  /** Parts that glow (hidden while dissolving). */
  glows: THREE.Object3D[];
}

const EYE_GREEN = glowMaterial(1.2, 4.2, 1.6);
const CRYSTAL = glowMaterial(0.5, 2.4, 1.6);
const WISP_CORE = glowMaterial(1.15, 0.6, 1.8);
const WISP_SHARD = glowMaterial(0.4, 0.7, 1.25);
const HEX = glowMaterial(2.2, 4.4, 0.7);

function mesh(geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0, shadow = true) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = shadow;
  return m;
}

function buildGolem(): Rig {
  const u: MonsterUniforms = { uFlash: { value: 0 }, uFrost: { value: 0 }, uDissolve: { value: 0 } };
  const stone = monsterMaterial('#a39f92', u);
  const dark = monsterMaterial('#7d786c', u);
  const moss = monsterMaterial('#5f9a34', u, { rough: 1 });
  const group = new THREE.Group();
  const body = new THREE.Group();
  body.position.y = 1.55;
  group.add(body);
  // Torso: a big boulder leaning forward, with a mossy back and shoulders.
  const torso = mesh(rock(3, 1.25, 1.1, 0.95), stone, 0, 0.75, 0);
  torso.rotation.x = 0.22;
  const belly = mesh(rock(5, 0.95, 0.7, 0.8), dark, 0, 0.0, 0.05);
  const back = mesh(rock(7, 1.2, 0.5, 0.75), moss, 0, 1.35, -0.3);
  back.rotation.x = -0.35;
  const sprouts = new THREE.Group();
  const sproutGeo = cached('sprout', () => new THREE.ConeGeometry(0.07, 0.5, 5));
  const capGeo = cached('cap', () => new THREE.SphereGeometry(0.16, 7, 4, 0, Math.PI * 2, 0, Math.PI / 2));
  for (let i = 0; i < 7; i++) {
    const a = i * 2.4;
    const s = mesh(i % 3 === 0 ? capGeo : sproutGeo, moss, Math.cos(a) * 0.7, 1.72 + (i % 2) * 0.1, -0.35 + Math.sin(a) * 0.35, false);
    s.rotation.set(Math.sin(a) * 0.4, a, Math.cos(a) * 0.4);
    sprouts.add(s);
  }
  // A crystal heart glowing in a crack of the chest.
  const heart = mesh(cached('heart', () => new THREE.OctahedronGeometry(0.26, 0)), CRYSTAL, 0, 0.75, 0.88, false);
  heart.scale.set(0.7, 1.3, 0.5);
  // Head: a small boulder sunk between the shoulders, two deep-set glowing eyes.
  const head = new THREE.Group();
  head.position.set(0, 1.55, 0.45);
  head.add(mesh(rock(11, 0.5, 0.45, 0.5), stone));
  head.add(mesh(rock(13, 0.52, 0.16, 0.4), moss, 0, 0.36, -0.05, false));
  const eyeGeo = cached('eye', () => new THREE.SphereGeometry(0.07, 8, 6));
  const eyeL = mesh(eyeGeo, EYE_GREEN, -0.19, 0.03, 0.42, false);
  const eyeR = mesh(eyeGeo, EYE_GREEN, 0.19, 0.03, 0.42, false);
  head.add(eyeL, eyeR);
  body.add(torso, belly, back, sprouts, heart, head);
  const parts: Record<string, THREE.Object3D> = { body, head, torso };
  // Arms: long, with boulder fists that hang to the knees.
  for (const side of [-1, 1]) {
    const arm = new THREE.Group();
    arm.position.set(side * 1.3, 1.15, 0.1);
    arm.add(mesh(rock(17 + side, 0.45, 0.42, 0.45), moss, side * 0.05, 0.05, 0));
    arm.add(mesh(rock(19 + side, 0.36, 0.7, 0.36), stone, side * 0.12, -0.75, 0));
    const fore = new THREE.Group();
    fore.position.set(side * 0.18, -1.35, 0.05);
    fore.add(mesh(rock(23 + side, 0.4, 0.6, 0.42), dark, 0, -0.35, 0));
    fore.add(mesh(rock(29 + side, 0.62, 0.55, 0.62), stone, 0, -1.0, 0.05));
    arm.add(fore);
    body.add(arm);
    parts[side < 0 ? 'armL' : 'armR'] = arm;
    parts[side < 0 ? 'foreL' : 'foreR'] = fore;
  }
  // Legs: short and thick.
  for (const side of [-1, 1]) {
    const leg = new THREE.Group();
    leg.position.set(side * 0.6, 1.3, 0);
    leg.add(mesh(rock(31 + side, 0.45, 0.6, 0.45), dark, 0, -0.45, 0));
    leg.add(mesh(rock(37 + side, 0.55, 0.36, 0.7), stone, 0, -1.05, 0.12));
    group.add(leg);
    parts[side < 0 ? 'legL' : 'legR'] = leg;
  }
  return { group, mats: [stone, dark, moss], u, parts, glows: [heart, eyeL, eyeR] };
}

function buildWisp(): Rig {
  const u: MonsterUniforms = { uFlash: { value: 0 }, uFrost: { value: 0 }, uDissolve: { value: 0 } };
  const shell = monsterMaterial('#4a3a7a', u, { rough: 0.4 });
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  const core = mesh(cached('wcore', () => new THREE.IcosahedronGeometry(0.17, 1)), WISP_CORE, 0, 0, 0, false);
  // A broken dark shell around the light: three curved plates.
  const plateGeo = cached('wplate', () => new THREE.SphereGeometry(0.3, 5, 3, 0, 1.25, 0.6, 1.4));
  const plates = new THREE.Group();
  for (let i = 0; i < 3; i++) {
    const p = mesh(plateGeo, shell, 0, 0, 0);
    p.rotation.set(i * 0.5, (i * Math.PI * 2) / 3, i * 0.3);
    plates.add(p);
  }
  // Orbiting shards of cold light.
  const shards = new THREE.Group();
  const shardGeo = cached('wshard', () => new THREE.OctahedronGeometry(0.1, 0).scale(0.45, 1.8, 0.45));
  for (let i = 0; i < 4; i++) {
    const s = mesh(shardGeo, WISP_SHARD, Math.cos((i * Math.PI) / 2) * 0.52, (i % 2) * 0.16 - 0.08, Math.sin((i * Math.PI) / 2) * 0.52, false);
    s.rotation.z = 0.5;
    shards.add(s);
  }
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(0.35, 0.18, 0.7), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  glow.scale.setScalar(1.0);
  // A wispy tail of dark tatters.
  const tail = mesh(cached('wtail', () => new THREE.ConeGeometry(0.22, 0.9, 5, 3, true).translate(0, -0.45, 0)), shell, 0, -0.1, 0, false);
  body.add(core, plates, shards, glow, tail);
  return { group, mats: [shell], u, parts: { body, plates, shards, tail, core }, glows: [core, shards, glow] };
}

function buildShaman(): Rig {
  const u: MonsterUniforms = { uFlash: { value: 0 }, uFrost: { value: 0 }, uDissolve: { value: 0 } };
  const robe = monsterMaterial('#566b3c', u, { rough: 1, double: true });
  const hide = monsterMaterial('#8f6e4a', u, { rough: 1 });
  const bone = monsterMaterial('#e6dcc3', u, { rough: 0.7 });
  const group = new THREE.Group();
  const body = new THREE.Group();
  group.add(body);
  // Robe: a flared, ragged cone.
  const robeGeo = cached('robe', () => {
    const pts = [[0.74, 0], [0.66, 0.2], [0.5, 0.7], [0.42, 1.15], [0.36, 1.5], [0.2, 1.72]].map(([r, y]) => new THREE.Vector2(r, y));
    const g = new THREE.LatheGeometry(pts, 11);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      if (gp.getY(i) < 0.05) gp.setY(i, (Math.sin(i * 7.3) * 0.5 + 0.5) * 0.22); // torn hem
    }
    g.computeVertexNormals();
    return g;
  });
  body.add(mesh(robeGeo, robe));
  // Hunched shoulders with a mantle of leaves, hood and bone mask.
  const upper = new THREE.Group();
  upper.position.set(0, 1.55, 0.08);
  upper.rotation.x = 0.3;
  upper.add(mesh(rock(41, 0.5, 0.36, 0.42), hide, 0, 0.05, 0));
  const leafGeo = cached('mantle', () => new THREE.ConeGeometry(0.16, 0.55, 4).translate(0, -0.27, 0));
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    const l = mesh(leafGeo, i % 2 ? robe : hide, Math.cos(a) * 0.46, 0.12, Math.sin(a) * 0.38, false);
    l.rotation.set(Math.sin(a) * 0.9, 0, -Math.cos(a) * 0.9);
    upper.add(l);
  }
  const head = new THREE.Group();
  head.position.set(0, 0.38, 0.2);
  const hood = mesh(cached('hood', () => new THREE.ConeGeometry(0.34, 0.75, 7).translate(0, 0.2, 0)), robe, 0, 0.05, -0.08);
  hood.rotation.x = -0.5;
  const mask = mesh(cached('mask', () => new THREE.SphereGeometry(0.24, 7, 5).scale(0.85, 1.25, 0.45)), bone, 0, -0.02, 0.17, false);
  const slitGeo = cached('slit', () => new THREE.BoxGeometry(0.1, 0.035, 0.03));
  const eyeL = mesh(slitGeo, HEX, -0.09, 0.03, 0.285, false);
  const eyeR = mesh(slitGeo, HEX, 0.09, 0.03, 0.285, false);
  eyeL.rotation.z = 0.3;
  eyeR.rotation.z = -0.3;
  // Antlers: two bent twigs.
  const twigGeo = cached('twig', () => new THREE.CylinderGeometry(0.012, 0.035, 0.6, 5).translate(0, 0.3, 0));
  for (const side of [-1, 1]) {
    const t1 = mesh(twigGeo, bone, side * 0.16, 0.2, 0, false);
    t1.rotation.z = -side * 0.7;
    const t2 = mesh(twigGeo, bone, side * 0.5, 0.52, 0, false);
    t2.rotation.z = side * 0.25;
    t2.scale.setScalar(0.7);
    const t3 = mesh(twigGeo, bone, side * 0.36, 0.42, 0, false);
    t3.rotation.z = -side * 1.2;
    t3.scale.setScalar(0.5);
    head.add(t1, t2, t3);
  }
  head.add(hood, mask, eyeL, eyeR);
  upper.add(head);
  body.add(upper);
  // Staff arm: a crooked stick topped with a caged ember of hex-light.
  const arm = new THREE.Group();
  arm.position.set(0.48, 1.5, 0.15);
  arm.add(mesh(cached('sarm', () => new THREE.CylinderGeometry(0.06, 0.05, 0.6, 5).translate(0, -0.3, 0)), hide, 0, 0, 0, false));
  const stick = new THREE.Group();
  stick.position.set(0, -0.55, 0.12);
  stick.add(mesh(cached('stick', () => new THREE.CylinderGeometry(0.03, 0.045, 2.1, 5).translate(0, 0.35, 0)), hide, 0, 0, 0));
  const orb = mesh(cached('sorb', () => new THREE.IcosahedronGeometry(0.13, 1)), HEX, 0, 1.52, 0, false);
  const cageGeo = cached('scage', () => new THREE.TorusGeometry(0.19, 0.018, 4, 10));
  const c1 = mesh(cageGeo, bone, 0, 1.52, 0, false);
  const c2 = mesh(cageGeo, bone, 0, 1.52, 0, false);
  c2.rotation.y = Math.PI / 2;
  const orbGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.2, 2.4, 0.4), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
  orbGlow.position.y = 1.52;
  orbGlow.scale.setScalar(0.9);
  stick.add(orb, c1, c2, orbGlow);
  arm.add(stick);
  const armL = new THREE.Group();
  armL.position.set(-0.48, 1.5, 0.15);
  armL.add(mesh(cached('sarm', () => new THREE.CylinderGeometry(0.06, 0.05, 0.6, 5).translate(0, -0.3, 0)), hide, 0, 0, 0, false));
  armL.rotation.x = -0.5;
  body.add(arm, armL);
  return { group, mats: [robe, hide, bone], u, parts: { body, upper, head, arm, armL, orb, orbGlow, stick }, glows: [eyeL, eyeR, orb, orbGlow] };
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
  private slowT = 0;
  private barBg: THREE.Sprite;
  private barFill: THREE.Sprite;
  private barShow = 0;
  private attackAnim = 0;
  private strafe = Math.random() * 6.28;
  private stepPhase = 0;
  private growlIn = 2 + Math.random() * 6;

  constructor(readonly kind: MonsterKind, x: number, z: number, private deps: MonsterDeps) {
    const st = STATS[kind];
    this.radius = st.radius;
    this.hp = this.maxHp = st.hp;
    this.rig = kind === 'golem' ? buildGolem() : kind === 'wisp' ? buildWisp() : buildShaman();
    this.brain = newBrain(Math.random() * Math.PI * 2);
    this.feet.set(x, deps.groundHeight(x, z), z);
    this.home.copy(this.feet);
    this.yaw = Math.random() * Math.PI * 2;
    const w = kind === 'golem' ? 2.2 : kind === 'shaman' ? 1.3 : 0.7;
    this.barBg = new THREE.Sprite(new THREE.SpriteMaterial({ color: '#1a1410', transparent: true, opacity: 0, depthWrite: false, fog: false }));
    this.barFill = new THREE.Sprite(new THREE.SpriteMaterial({ color: '#7fe26a', transparent: true, opacity: 0, depthWrite: false, fog: false }));
    const bh = kind === 'wisp' ? 0.06 : 0.1;
    this.barBg.scale.set(w + 0.06, bh + 0.06, 1);
    this.barFill.scale.set(w, bh, 1);
    this.barFill.userData.w = w;
    for (const b of [this.barBg, this.barFill]) {
      b.renderOrder = 12;
      b.position.y = kind === 'wisp' ? st.fly + 0.8 : st.height + 0.45;
      this.rig.group.add(b);
    }
    this.place();
  }

  get frozen() {
    return this.brain.state === 'frozen' ? this.brain.frozen : 0;
  }
  set frozen(_v: number) {
    /* read-only for spells; use freeze() */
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
    this.pos.set(this.feet.x, this.feet.y + this.air + st.fly + st.height * (this.kind === 'wisp' ? 0 : 0.5), this.feet.z);
  }

  damage(amount: number, kind: DamageKind, from?: THREE.Vector3, knockback = 0) {
    if (!this.alive) return;
    const mult = this.frozen > 0 && kind !== 'frost' ? 1.7 : 1;
    this.hp -= amount * mult;
    // A real hit flashes and staggers; a burn or crush ticking every frame only smoulders.
    const hard = amount * mult >= 4;
    if (hard) this.hitFlag = true;
    this.rig.u.uFlash.value = Math.max(this.rig.u.uFlash.value, hard ? 1 : 0.12);
    this.barShow = 4;
    this.deps.stats.damageDealt += amount * mult;
    if (from && knockback > 0) {
      _v.copy(this.pos).sub(from);
      _v.y = 0;
      if (_v.lengthSq() < 1e-4) _v.set(0, 0, 1);
      _v.normalize().multiplyScalar(knockback / STATS[this.kind].mass);
      this.impulse.add(_v);
      if (knockback > 6) this.airV += Math.min(9, knockback / STATS[this.kind].mass) * 0.5;
    }
    if (this.frozen > 0 && kind !== 'frost' && amount > 8) {
      // A hard hit breaks the ice.
      this.brain.frozen = Math.min(this.brain.frozen, 0.05);
      this.deps.fx.ice.emit({ count: 26, pos: this.pos, spread: this.radius * 1.4, color: '#ffffff', color2: '#9fe0ff', intensity: 3, size: 0.22, life: 0.8, speed: 5, gravity: 6 });
      this.deps.sfx.shatter();
    }
    if (hard) this.deps.sfx.monsterHit?.(this.kind, this.pos);
    else if (this.brain.state !== 'chase' && this.brain.state !== 'frozen') this.brain.alerted = true;
    if (this.hp <= 0) this.die(from);
  }

  freeze(seconds: number) {
    if (!this.alive) return;
    freezeBrain(this.brain, seconds * (this.kind === 'golem' ? 0.6 : 1));
    this.barShow = 4;
    this.deps.stats.monstersFrozen++;
  }

  slow(seconds: number) {
    this.slowT = Math.max(this.slowT, seconds);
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
    const { dust, sparks, leaves, dark, smoke } = d.fx;
    if (this.kind === 'golem') {
      // Falls apart: every boulder becomes a physics chunk.
      const away = from ? _v2.copy(this.pos).sub(from).setY(0).normalize() : _v2.set(0, 0, 0);
      const cols = ['#8d8a80', '#6a665d', '#4f7a2c', '#7b776d'];
      let n = 0;
      this.rig.group.updateMatrixWorld(true);
      this.rig.group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || !m.castShadow || n > 17) return;
        m.getWorldPosition(_v);
        const size = 0.3 + ((n * 37) % 10) * 0.035;
        d.debris.spawn(_v.clone(), new THREE.Vector3(away.x * 4 + (Math.random() - 0.5) * 5, 2 + Math.random() * 5, away.z * 4 + (Math.random() - 0.5) * 5), size, cols[n % cols.length], 7 + Math.random() * 4);
        n++;
      });
      dust.emit({ count: 26, pos: this.pos, spread: 2.2, color: '#9a927f', color2: '#6f7a55', size: 2.2, life: 2.4, speed: 2.5, grow: 2 });
      sparks.emit({ count: 40, pos: this.pos, spread: 1, color: '#bfffd0', color2: '#3bd98a', intensity: 3, size: 0.14, life: 1.2, speed: 7, gravity: 6 });
      d.addShake(0.4);
      this.dying = 0.05;
      this.rig.group.visible = false;
    } else if (this.kind === 'wisp') {
      sparks.emit({ count: 34, pos: this.pos, spread: 0.3, color: '#ffffff', color2: '#b98cff', intensity: 3.5, size: 0.12, life: 0.7, speed: 6, drag: 2.5 });
      dark.emit({ count: 14, pos: this.pos, spread: 0.4, color: '#2a1f47', color2: '#0d0a18', size: 0.5, life: 0.9, speed: 2.2, drag: 2 });
      this.dying = 0.3;
    } else {
      // Dissolves from the hem up, shedding leaves and smoke.
      leaves.emit({ count: 26, pos: this.pos, spread: 1.0, color: '#4a5a34', color2: '#8a7a45', size: 0.16, life: 2.2, speed: 2.2, gravity: 2.5, drag: 1.2 });
      smoke.emit({ count: 8, pos: this.pos, spread: 0.8, color: '#3d4a2f', color2: '#1f261a', size: 1.2, life: 1.6, speed: 0.8, gravity: -0.8, grow: 2 });
      this.dying = 1.3;
      for (const g of this.rig.glows) g.visible = false;
    }
  }

  /** Returns an attack to resolve ('melee' | 'bolt') or null. */
  update(dt: number, time: number, others: Monster[]): 'melee' | 'bolt' | null {
    const d = this.deps;
    const st = STATS[this.kind];
    const u = this.rig.u;
    u.uFlash.value = Math.max(0, u.uFlash.value - dt * 6);
    if (!this.alive) {
      this.dying -= dt;
      if (this.kind === 'shaman') {
        u.uDissolve.value = Math.min(1, 1 - this.dying / 1.3);
        this.rig.group.position.y += dt * 0.25;
      } else if (this.kind === 'wisp') this.rig.group.scale.setScalar(Math.max(0.01, this.dying / 0.3));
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
    const frozen = this.brain.state === 'frozen';
    u.uFrost.value += ((frozen ? 1 : 0) - u.uFrost.value) * Math.min(1, dt * 8);
    this.slowT = Math.max(0, this.slowT - dt);

    // Movement wish.
    let wx = 0, wz = 0;
    if (intent.move === 'toward' || intent.move === 'away') {
      const s = intent.move === 'toward' ? 1 : -1;
      wx = (dx / (dist || 1)) * s;
      wz = (dz / (dist || 1)) * s;
      if (this.kind === 'wisp') {
        // Wisps weave from side to side as they come.
        const w = Math.sin(time * 3.1 + this.strafe) * 0.75;
        wx += -wz * w;
        wz += wx * w;
      } else if (this.kind === 'shaman' && intent.move === 'away') {
        // Shamans circle while backing off.
        wx += -wz * 0.5;
        wz += wx * 0.5;
      }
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
    let speed = intent.speed * (this.slowT > 0 ? 0.4 : 1);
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
    // Walls, trees and rocks: slide along whatever is in the way.
    const vl = Math.hypot(vx, vz);
    if (vl > 0.05) {
      const ray = new RAPIER.Ray({ x: this.feet.x, y: this.feet.y + Math.min(1, st.height * 0.4) + st.fly, z: this.feet.z }, { x: vx / vl, y: 0, z: vz / vl });
      const hit = d.physics.castRayAndGetNormal(ray, this.radius + vl * dt + 0.25, true, RAPIER.QueryFilterFlags.ONLY_FIXED, undefined, d.terrainCollider ?? undefined);
      if (hit) {
        const into = vx * hit.normal.x + vz * hit.normal.z;
        if (into < 0) {
          vx -= hit.normal.x * into;
          vz -= hit.normal.z * into;
        }
      }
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
      this.yaw += dy * Math.min(1, dt * (this.kind === 'golem' ? 3 : 8));
    }
    this.place();
    if (!frozen) this.animate(dt, time, moving, intent.attack);

    // Health bar: faces the camera by itself (sprites), shows after a hit or when alerted.
    this.barShow = Math.max(0, this.barShow - dt);
    const show = this.barShow > 0 || (this.brain.alerted && dist < 45) ? 1 : 0;
    const bm = this.barBg.material, fm = this.barFill.material;
    bm.opacity += (show * 0.75 - bm.opacity) * Math.min(1, dt * 8);
    fm.opacity += (show - fm.opacity) * Math.min(1, dt * 8);
    const f = Math.max(0, this.hp / this.maxHp);
    // The fill shrinks toward its left end: move the sprite's anchor so that end stays put.
    const ff = Math.max(0.02, f);
    this.barFill.scale.x = (this.barFill.userData.w as number) * ff;
    this.barFill.center.x = 1 / (2 * ff);
    fm.color.setHSL(f * 0.33, 0.75, 0.52);
    if (frozen) fm.color.set('#8fdcff');

    // Sounds: footfalls and the odd growl.
    if (this.kind === 'golem' && moving > 0.5) {
      const before = Math.floor(this.stepPhase);
      this.stepPhase += moving * dt * 0.42;
      if (Math.floor(this.stepPhase) !== before) {
        d.sfx.monsterStep?.(this.pos);
        if (dist < 22) d.addShake(0.05 * (1 - dist / 22));
        d.fx.dust.emit({ count: 3, pos: this.feet, spread: 0.6, color: '#a89a84', size: 0.9, life: 0.9, speed: 0.7, grow: 1.5 });
      }
    }
    this.growlIn -= dt;
    if (this.growlIn <= 0 && this.brain.alerted) {
      this.growlIn = 4 + Math.random() * 7;
      d.sfx.monsterGrowl?.(this.kind, this.pos);
    }
    if (intent.attack) return cfg.ranged ? 'bolt' : 'melee';
    return null;
  }

  private animate(dt: number, time: number, moving: number, attack: boolean) {
    const p = this.rig.parts;
    const b = this.brain;
    if (this.kind === 'golem') {
      this.phase += dt * (1.2 + moving * 1.35);
      const walk = Math.min(1, moving / 2);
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
    } else if (this.kind === 'wisp') {
      this.phase += dt;
      p.body.position.y = STATS.wisp.fly + Math.sin(this.phase * 2.4) * 0.16;
      p.shards.rotation.y += dt * 3.2;
      p.shards.rotation.z = Math.sin(this.phase * 1.7) * 0.3;
      p.plates.rotation.y -= dt * 1.1;
      p.plates.rotation.x += dt * 0.6;
      p.tail.rotation.x = -0.5 - Math.min(0.7, moving * 0.12);
      const lunge = b.state === 'windup' ? 1 + b.t * 1.6 : 1;
      p.core.scale.setScalar(lunge + Math.sin(time * 9 + this.id) * 0.08);
      if (Math.random() < dt * 10) this.deps.fx.dark.emit({ count: 1, pos: this.pos, spread: 0.3, color: '#3a2a6a', color2: '#120d22', size: 0.34, life: 0.7, speed: 0.3, drag: 1 });
    } else {
      this.phase += dt * (1 + moving * 1.6);
      const walk = Math.min(1, moving / 2);
      p.body.position.y = Math.abs(Math.sin(this.phase * 2)) * 0.07 * walk;
      p.body.rotation.z = Math.sin(this.phase * 2) * 0.05 * walk + Math.sin(time * 0.9 + this.id) * 0.03;
      p.upper.rotation.x = 0.3 + Math.sin(time * 1.1 + this.id) * 0.05;
      p.head.rotation.y = Math.sin(time * 0.8 + this.id * 2) * 0.25;
      let raise = 0;
      if (b.state === 'windup') raise = Math.min(1, b.t / AI_CONFIG.shaman.windup);
      if (attack) this.attackAnim = 1;
      this.attackAnim = Math.max(0, this.attackAnim - dt * 3);
      p.arm.rotation.x = -0.35 - raise * 1.9 + this.attackAnim * 1.3;
      p.arm.rotation.z = -raise * 0.4;
      p.stick.rotation.x = 0.35 + raise * 0.5;
      const glow = 0.9 + raise * 1.6 + Math.sin(time * 6) * 0.1;
      p.orb.scale.setScalar(1 + raise * 0.9);
      p.orbGlow.scale.setScalar(glow);
      if (raise > 0.2 && Math.random() < dt * 30) {
        p.orb.getWorldPosition(_v);
        this.deps.fx.sparks.emit({ count: 1, pos: _v, spread: 0.5, color: '#d8ff7a', color2: '#7bd92a', intensity: 3, size: 0.07, life: 0.4, speed: 0.8 });
      }
    }
  }

  /** World position projectiles leave from. */
  muzzle(out: THREE.Vector3) {
    if (this.kind === 'shaman') return this.rig.parts.orb.getWorldPosition(out);
    return out.copy(this.pos);
  }

  dispose() {
    this.deps.scene.remove(this.rig.group);
    for (const m of this.rig.mats) m.dispose();
    this.barBg.material.dispose();
    this.barFill.material.dispose();
  }
}

// ------------------------------------------------------------------ all monsters

interface Bolt {
  mesh: THREE.Group;
  vel: THREE.Vector3;
  life: number;
  active: boolean;
}

interface Camp {
  x: number;
  z: number;
  spawn: [MonsterKind, number][];
  /** Seconds until the camp refills once it has been cleared. */
  refill: number;
}

/** Where monsters live. Three small groups sit near the start so there is a fight within a minute's walk. */
function campList(): Camp[] {
  const site = (n: string) => SITES.find((s) => s.name === n)!;
  const at = (s: { x: number; z: number }, spawn: [MonsterKind, number][]): Camp => ({ x: s.x, z: s.z, spawn, refill: 0 });
  return [
    at({ x: 42, z: 64 }, [['wisp', 4]]),
    at({ x: -40, z: -42 }, [['golem', 1]]),
    at({ x: 44, z: -36 }, [['shaman', 1], ['wisp', 2]]),
    at(site('Golem quarry'), [['golem', 2], ['shaman', 1]]),
    at(site('Shaman camp'), [['shaman', 3], ['wisp', 3]]),
    at(site('Wisp hollow'), [['wisp', 7], ['golem', 1]]),
    at(site('Hill ruins'), [['shaman', 1], ['wisp', 3]]),
    at(site('West ruins'), [['golem', 2]]),
    at(site('Watch ruins'), [['shaman', 2], ['golem', 1]]),
    at({ x: 176, z: -40 }, [['wisp', 5]]),
  ];
}

const ACTIVE_RANGE = 150;
/** Camps hold 39; a wave adds up to 6. */
export const MONSTER_CAP = 52;

export class Monsters {
  readonly list: Monster[] = [];
  private bolts: Bolt[] = [];
  private rings: Shockwave[] = [];
  private camps = campList();
  /** Timed waves that come for the player. Tests switch them off. */
  wavesEnabled = true;
  campsEnabled = true;
  wave = 0;
  private waveIn = 55;
  onWave?: (n: number) => void;

  constructor(private deps: MonsterDeps) {
    for (let i = 0; i < 14; i++) {
      const g = new THREE.Group();
      const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 1), HEX);
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(1.3, 2.6, 0.4), blending: THREE.AdditiveBlending, depthWrite: false, transparent: true }));
      glow.scale.setScalar(1.3);
      g.add(core, glow);
      g.visible = false;
      deps.scene.add(g);
      this.bolts.push({ mesh: g, vel: new THREE.Vector3(), life: 0, active: false });
    }
    this.fillCamps();
  }

  /** One of each monster, for shader warm-up. */
  static warmUp(deps: MonsterDeps): Monster[] {
    return (['golem', 'wisp', 'shaman'] as MonsterKind[]).map((k) => new Monster(k, 0, 10, deps));
  }

  private fillCamps() {
    if (!this.campsEnabled) return;
    this.camps.forEach((c, ci) => {
      for (const [kind, n] of c.spawn) {
        for (let i = 0; i < n; i++) {
          const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 7;
          this.spawn(kind, c.x + Math.cos(a) * r, c.z + Math.sin(a) * r).camp = ci;
        }
      }
    });
  }

  spawn(kind: MonsterKind, x: number, z: number, alerted = false): Monster {
    const m = new Monster(kind, x, z, this.deps);
    if (alerted) {
      m.brain.alerted = true;
      m.brain.state = 'chase';
    }
    this.deps.scene.add(m.rig.group);
    this.list.push(m);
    return m;
  }

  get alive() {
    return this.list.filter((m) => m.alive);
  }

  counts() {
    const out: Record<string, number> = { golem: 0, wisp: 0, shaman: 0, total: 0, chasing: 0 };
    for (const m of this.list) {
      if (!m.alive) continue;
      out[m.kind]++;
      out.total++;
      if (m.brain.alerted) out.chasing++;
    }
    return out;
  }

  update(dt: number, time: number) {
    const d = this.deps;
    const pl = d.player;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const m = this.list[i];
      if (m.gone) {
        m.dispose();
        this.list.splice(i, 1);
        continue;
      }
      // Far monsters sleep: no thinking, no drawing.
      const far = Math.hypot(m.feet.x - pl.pos.x, m.feet.z - pl.pos.z) > ACTIVE_RANGE;
      if (far && m.alive && !m.brain.alerted) {
        m.rig.group.visible = false;
        continue;
      }
      if (m.alive || m.kind !== 'golem') m.rig.group.visible = true;
      const attack = m.update(dt, time, this.list);
      if (attack === 'melee') this.melee(m);
      else if (attack === 'bolt') this.shoot(m);
    }
    this.updateBolts(dt);
    for (let i = this.rings.length - 1; i >= 0; i--) {
      if (!this.rings[i].update(dt)) {
        d.scene.remove(this.rings[i].mesh);
        this.rings[i].dispose();
        this.rings.splice(i, 1);
      }
    }
    // Cleared camps refill while the player is away.
    if (this.campsEnabled) {
      this.camps.forEach((c, ci) => {
        if (this.list.some((m) => m.camp === ci && m.alive)) return;
        c.refill += dt;
        if (c.refill > 75 && Math.hypot(c.x - pl.pos.x, c.z - pl.pos.z) > 90 && this.list.length < MONSTER_CAP - 8) {
          c.refill = 0;
          for (const [kind, n] of c.spawn) for (let i = 0; i < n; i++) this.spawn(kind, c.x + (Math.random() - 0.5) * 12, c.z + (Math.random() - 0.5) * 12).camp = ci;
        }
      });
    }
    // Waves: a pack that already knows where the player is, arriving from out of sight.
    if (this.wavesEnabled && !pl.dead) {
      this.waveIn -= dt;
      const chasing = this.list.filter((m) => m.alive && m.brain.alerted).length;
      const alive = this.list.filter((m) => m.alive).length;
      if (this.waveIn <= 0 && chasing < 5 && alive <= MONSTER_CAP - 6) {
        this.wave++;
        this.waveIn = 50 + Math.random() * 20;
        this.spawnWave(this.wave);
        this.onWave?.(this.wave);
      } else if (this.waveIn <= 0) this.waveIn = 10;
    }
  }

  spawnWave(n: number) {
    const pl = this.deps.player;
    // Behind the player, 42-55 m away.
    const back = pl.view.yaw + Math.PI + (Math.random() - 0.5) * 1.6;
    const r = 42 + Math.random() * 13;
    const cx = THREE.MathUtils.clamp(pl.pos.x - Math.sin(back) * r, -WALK_LIMIT + 5, WALK_LIMIT - 5);
    const cz = THREE.MathUtils.clamp(pl.pos.z - Math.cos(back) * r, -WALK_LIMIT + 5, WALK_LIMIT - 5);
    const packs: [MonsterKind, number][][] = [[['wisp', 4]], [['wisp', 3], ['shaman', 1]], [['golem', 1], ['wisp', 3]], [['shaman', 2], ['wisp', 4]], [['golem', 2], ['shaman', 1], ['wisp', 2]]];
    for (const [kind, count] of packs[Math.min(packs.length - 1, n - 1)]) {
      for (let i = 0; i < count; i++) this.spawn(kind, cx + (Math.random() - 0.5) * 10, cz + (Math.random() - 0.5) * 10, true);
    }
  }

  private melee(m: Monster) {
    const d = this.deps;
    const pl = d.player;
    const dist = Math.hypot(pl.pos.x - m.feet.x, pl.pos.z - m.feet.z);
    const st = STATS[m.kind];
    if (m.kind === 'golem') {
      // Ground slam: a ring of dust and a shock that reaches a little past the fists.
      const at = new THREE.Vector3(m.feet.x + Math.sin(m.yaw) * 2, m.feet.y, m.feet.z + Math.cos(m.yaw) * 2);
      const ring = new Shockwave(at, 6.5, new THREE.Color(0.9, 1.5, 0.6), 0.5);
      this.rings.push(ring);
      d.scene.add(ring.mesh);
      d.fx.dust.emit({ count: 22, pos: at, spread: 2, color: '#a89a84', color2: '#7d8a5a', size: 1.8, life: 1.6, speed: 3, grow: 2 });
      d.sfx.monsterSlam?.(at);
      d.addShake(Math.max(0, 0.6 * (1 - dist / 30)));
      for (let i = 0; i < 3; i++) d.debris.spawn(at.clone().add(new THREE.Vector3(0, 0.3, 0)), new THREE.Vector3((Math.random() - 0.5) * 6, 4 + Math.random() * 4, (Math.random() - 0.5) * 6), 0.14 + Math.random() * 0.12, '#6f6a5e', 4);
      if (pl.pos.distanceTo(at) < 4.4 && pl.pos.y - at.y < 2.2) {
        pl.hurt(st.damage, m.pos);
        pl.knock(new THREE.Vector3((pl.pos.x - m.feet.x) / (dist || 1) * 9, 5, (pl.pos.z - m.feet.z) / (dist || 1) * 9));
      }
    } else if (dist < 2.4) {
      pl.hurt(st.damage, m.pos);
      d.fx.sparks.emit({ count: 10, pos: m.pos, spread: 0.3, color: '#ffffff', color2: '#b98cff', intensity: 3, size: 0.1, life: 0.3, speed: 4 });
      d.sfx.monsterZap?.(m.pos);
    }
  }

  private shoot(m: Monster) {
    const b = this.bolts.find((x) => !x.active);
    if (!b) return;
    const pl = this.deps.player;
    m.muzzle(b.mesh.position);
    // Lead the target a little; the bolt arcs, so aim above.
    const t = b.mesh.position.distanceTo(pl.pos) / 17;
    _v.set(pl.pos.x + pl.vel.x * t * 0.6, pl.pos.y + 1.1, pl.pos.z + pl.vel.z * t * 0.6).sub(b.mesh.position);
    b.vel.copy(_v).normalize().multiplyScalar(17);
    b.vel.y += t * 2.6;
    b.life = 4;
    b.active = true;
    b.mesh.visible = true;
    this.deps.sfx.monsterBolt?.(b.mesh.position);
  }

  private updateBolts(dt: number) {
    const d = this.deps;
    const pl = d.player;
    for (const b of this.bolts) {
      if (!b.active) continue;
      b.life -= dt;
      b.vel.y -= 5.2 * dt;
      b.mesh.position.addScaledVector(b.vel, dt);
      const p = b.mesh.position;
      d.fx.sparks.emit({ count: 1, pos: p, spread: 0.12, color: '#d8ff7a', color2: '#5fbf1a', intensity: 3, size: 0.09, life: 0.45, speed: 0.4 });
      const hitPlayer = !pl.dead && Math.hypot(p.x - pl.pos.x, p.z - pl.pos.z) < 0.75 && p.y > pl.pos.y - 0.2 && p.y < pl.pos.y + 2;
      const hitGround = p.y < d.groundHeight(p.x, p.z) + 0.1;
      if (hitPlayer || hitGround || b.life <= 0) {
        b.active = false;
        b.mesh.visible = false;
        d.fx.sparks.emit({ count: 22, pos: p, spread: 0.3, color: '#eaff9a', color2: '#5fbf1a', intensity: 3, size: 0.12, life: 0.6, speed: 5, gravity: 5 });
        d.fx.smoke.emit({ count: 4, pos: p, spread: 0.5, color: '#3d4a2f', size: 1, life: 1.1, speed: 0.8, grow: 2 });
        d.sfx.monsterBoltHit?.(p);
        if (hitPlayer) pl.hurt(STATS.shaman.damage, p.clone().addScaledVector(b.vel, -0.2));
        else if (hitGround) d.grass.burn(p.x, p.z, 1.3, 0.8);
      }
    }
  }

  /** Removes everything and refills the camps (R key). */
  reset() {
    for (const m of this.list) m.dispose();
    this.list.length = 0;
    for (const b of this.bolts) {
      b.active = false;
      b.mesh.visible = false;
    }
    for (const r of this.rings) {
      this.deps.scene.remove(r.mesh);
      r.dispose();
    }
    this.rings = [];
    this.wave = 0;
    this.waveIn = 55;
    for (const c of this.camps) c.refill = 0;
    this.fillCamps();
  }

  /** Test hook: the next wave comes in `waveIn` seconds and cleared camps are due to refill. */
  hurry(waveIn: number) {
    this.waveIn = waveIn;
    this.camps.forEach((c, ci) => {
      if (!this.list.some((m) => m.camp === ci && m.alive)) c.refill = 74;
    });
  }

  /** Monsters stop hunting (after the player dies). */
  calm() {
    for (const m of this.list) {
      if (!m.alive) continue;
      m.brain.alerted = false;
      if (m.brain.state !== 'frozen') m.brain.state = 'idle';
    }
  }
}

export { SPAWN };

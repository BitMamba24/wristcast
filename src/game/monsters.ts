// The monster: one giant moss golem at a time, modelled and animated in code. A colossus of
// plated stone several times the player's height that climbs out of the ground far away,
// walks straight at the player at a slow, steady pace, shakes the ground with every step,
// rocks under every hit, staggers under a heavy one, is thrown off its feet by a great blast,
// slams the ground when it arrives, and falls apart into physics rubble when it dies. A new
// one then rises after a short pause.
// Its brain lives in monsterAI.ts, its body in giantBody.ts, the curves of its motion in
// giantMotion.ts. This file owns the animation, the reactions and the one-at-a-time spawning.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { AI_CONFIG, THROWN_AT, newBrain, think, thrownBy, type AIState, type Brain, type MonsterKind } from './monsterAI';
import { Shockwave } from './effects';
import { Spring } from './anim';
import { BURIED, HIP_Y, SHIN, THIGH, keepRig, takeRig, type BoneName, type RubbleAnchor, type Rig, type ShedPiece } from './giantBody';
import { DEATH_LOCK, RISE_TIME, STANCE, STEP_LENGTH, damageStage, deathGlow, flinchStrength, footPath, getUp, legAngles, rageOf, ramp, riseSink, slamPose, slamRecover, throwPlan, tumble, type FootPath, type LegAngles, type SlamPose, type ThrowPlan } from './giantMotion';
import { SlamTell } from './giantTell';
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
  /** Told when the fists land: where, and whether they struck the player (for an impact frame). */
  onSlam?(at: THREE.Vector3, struck: boolean): void;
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
/** The fists land this far ahead of its feet, and the blast reaches this far from there (m). */
const SLAM_AHEAD = 2 * GIANT_SCALE;
const SLAM_RADIUS = 4.4 * GIANT_SCALE * 0.75;
/** Fire damage that burns all its moss off. */
const BURN_OFF = 520;
/** Seconds to go over once thrown. */
const FALL_TIME = 0.6;
/** Chunks thrown off by the killing blow, before the body itself comes apart. */
const FIRST_WAVE = 26;
/** Root travel while one foot stands, and how high a foot is lifted (model units). */
const STRIDE = (STANCE * 2 * STEP_LENGTH) / GIANT_SCALE;
const FOOT_LIFT = 0.24;
const LEG = THIGH + SHIN;

const BONES: BoneName[] = ['hips', 'chest', 'head', 'jaw', 'armL', 'armR', 'foreL', 'foreR', 'legL', 'legR', 'shinL', 'shinR', 'footL', 'footR'];

// Its light: green when whole, amber as it is hurt, ember red when it is nearly dead.
const GLOW_CALM = new THREE.Color(0.25, 1.5, 1.05);
const GLOW_HURT = new THREE.Color(1.5, 1.05, 0.2);
const GLOW_RAGE = new THREE.Color(2.1, 0.5, 0.12);
const WHITE = new THREE.Color(1, 1, 1);

let nextId = 1;
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _away = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _fp: FootPath = { fwd: 0, up: 0, planted: true, swing: 0 };
const _la: LegAngles = { thigh: 0, knee: 0 };
const _slam: SlamPose = { coil: 0, raise: 0, swing: 0, tremble: 0, roar: 0 };
const wrap = (a: number) => a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
const clamp = THREE.MathUtils.clamp;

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
  /** Counts down after death while the body stands locked and then comes apart. */
  dying = 0;
  gone = false;
  yaw = 0;
  camp = -1;
  /** Stands still (review shots). */
  freeze = false;
  /** Told when the body bursts (the manager draws the ring). */
  onBurst?: (at: THREE.Vector3) => void;

  private impulse = new THREE.Vector3();
  /** Height above the ground (thrown by blasts, lifted by the tornado). */
  private air = 0;
  private airV = 0;
  private hitFlag = false;
  private trampleIn = 0;
  private growlIn = 2 + Math.random() * 6;

  // The walk: cycles of two steps, driven by the ground covered, so the feet do not slide.
  private gait = Math.random();
  private walk = 0;
  private hipH = new Spring(3.2, 0.62, LEG * 0.985);
  private drop = new Spring(2.2, 0.45);
  private nod = new Spring(1.5, 0.4);
  // Reactions: the body rocks away from a hit and the head follows late.
  private leanX = new Spring(1.7, 0.34);
  private leanZ = new Spring(1.7, 0.34);
  private headX = new Spring(1.15, 0.3);
  private headZ = new Spring(1.15, 0.3);
  private lookYaw = new Spring(1.1, 0.85);
  private lookPitch = new Spring(1.1, 0.85);
  private armsOut = new Spring(1.6, 0.5);
  /** Thrown: 0 while it flies with its limbs up, 1 once they have dropped to the ground (they bounce). */
  private flop = new Spring(2.4, 0.38);
  /** Which way the last heavy hit pushed it, in its own frame (x to its side, z ahead). */
  private pushX = 0;
  private pushZ = -1;
  private staggerLeg = 0;

  // Damage it shows.
  private stage = 0;
  private rage = 0;
  private burn = 0;
  private ember = 0;
  private smokeIn = 0;

  // Thrown off its feet: 1 going over, 2 lying, 3 getting up.
  private thrown = 0;
  private throwT = 0;
  private fall = 0;
  private plan: ThrowPlan = { lie: 0.5, getUp: 1.5, arc: 1.2 };
  private skidIn = 0;

  // Rising out of the ground (-1: not rising) and sinking back into it.
  private riseT = -1;
  private riseFxIn = 0;
  private leaving = false;

  // Dying.
  private deathT = 0;
  private burst = false;
  private sparkIn = 0;
  private lockPose = new Float32Array(BONES.length * 3);
  private spent: Uint8Array;
  private deathAway = new THREE.Vector3();

  constructor(readonly kind: MonsterKind, x: number, z: number, private deps: MonsterDeps) {
    const st = STATS[kind];
    this.radius = st.radius;
    this.hp = this.maxHp = st.hp;
    this.rig = takeRig();
    this.rig.group.scale.setScalar(GIANT_SCALE);
    this.spent = new Uint8Array(this.rig.anchors.length);
    this.brain = newBrain(Math.random() * Math.PI * 2);
    this.feet.set(x, deps.groundHeight(x, z), z);
    this.home.copy(this.feet);
    this.yaw = Math.random() * Math.PI * 2;
    this.place();
    this.animate(0, 0, 0, 1e3, 0);
  }

  get state(): AIState {
    return this.brain.state;
  }

  /** The colour of its light right now. */
  get glow(): THREE.Color {
    return this.rig.u.uGlow.value;
  }

  /** How much is spawned for looks: 1 on High, less on the lower tiers (the particle budget carries the tier). */
  private get detail() {
    return this.deps.fx.dust.budget;
  }

  private place() {
    const st = STATS[this.kind];
    const g = this.rig.group;
    g.position.copy(this.feet);
    g.position.y += this.air;
    g.rotation.y = this.yaw;
    this.pos.set(this.feet.x, this.feet.y + this.air + st.height * 0.5, this.feet.z);
  }

  // ---------------------------------------------------------------- being hit

  damage(amount: number, kind: DamageKind, from?: THREE.Vector3, knockback = 0) {
    if (!this.alive) return;
    this.hp -= amount;
    // A heavy hit flashes and makes it flinch; a burn ticking every frame only smoulders.
    const hard = amount >= 4;
    if (amount >= STAGGER_AT) this.hitFlag = true;
    const u = this.rig.u;
    u.uFlash.value = Math.max(u.uFlash.value, hard ? 1 : 0.12);
    this.deps.stats.damageDealt += amount;
    // Which way the hit pushes it: away from where it came from.
    _away.set(0, 0, 0);
    if (from) {
      _away.copy(this.pos).sub(from).setY(0);
      // A blast under its own feet has no "away": it is driven back the way it came, off the player.
      if (_away.lengthSq() < this.radius * this.radius) _away.copy(this.pos).sub(this.deps.player.pos).setY(0);
    }
    // No direction at all (a fall, a burn): it is rocked straight back.
    if (_away.lengthSq() < 1e-4) _away.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    _away.normalize();
    if (from && knockback > 0) {
      this.impulse.addScaledVector(_away, knockback / STATS[this.kind].mass);
      if (knockback > 6) this.airV += Math.min(9, knockback / STATS[this.kind].mass) * 0.5;
    }
    if (kind === 'fire') {
      this.burn = Math.min(1, this.burn + amount / BURN_OFF);
      this.ember = Math.min(1, this.ember + amount / 24);
    }
    if (hard) {
      this.flinch(_away, flinchStrength(amount, knockback));
      // The side it was struck on lights up.
      if (from) u.uHitDir.value.copy(from).sub(this.pos).normalize();
      else u.uHitDir.value.copy(_away).negate();
      this.deps.sfx.monsterHit?.(this.kind, this.pos);
    }
    if (this.hp > 0 && from && thrownBy(knockback, STATS[this.kind].mass)) this.throwOff(_away.x, _away.z, knockback / STATS[this.kind].mass);
    if (hard || this.hp <= 0) this.deps.onHit?.(amount, this.hp <= 0, this.pos);
    if (this.hp <= 0) this.die(from);
  }

  push(dv: THREE.Vector3) {
    if (!this.alive) return;
    const m = STATS[this.kind].mass;
    this.impulse.x += dv.x / m;
    this.impulse.z += dv.z / m;
    if (dv.y > 0) this.airV += dv.y / m;
    const shove = Math.hypot(dv.x, dv.z);
    if (thrownBy(shove, m)) this.throwOff(dv.x / shove, dv.z / shove, shove / m);
  }

  /** Rocks the body away from a hit: `away` is the world direction it is pushed, `k` 0..1 how hard. */
  private flinch(away: THREE.Vector3, k: number) {
    if (k <= 0) return;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const lx = away.x * c - away.z * s, lz = away.x * s + away.z * c;
    this.pushX = lx;
    this.pushZ = lz;
    // Pushed back: the chest goes back (negative pitch). Pushed to a side: it rolls that way.
    this.leanX.v += lz * k * 4.2;
    this.leanZ.v -= lx * k * 4.2;
    this.armsOut.v += k * 5;
    // The leg on the far side from the hit takes the step.
    this.staggerLeg = Math.abs(lx) > 0.25 ? (lx > 0 ? 1 : 0) : this.gait - Math.floor(this.gait) < 0.5 ? 1 : 0;
  }

  /** A blast took it off its feet: it goes over the way it was pushed (world `wx`, `wz`, at `speed` m/s), lies, and gets up. */
  private throwOff(wx: number, wz: number, speed: number) {
    if (this.thrown === 1) return;
    const c = Math.cos(this.yaw), s = Math.sin(this.yaw);
    const lx = wx * c - wz * s, lz = wx * s + wz * c;
    this.plan = throwPlan(Math.max(speed, Math.hypot(this.impulse.x, this.impulse.z)), THROWN_AT);
    // Already down: it is rolled on from where it lies.
    this.throwT = this.thrown ? FALL_TIME * 0.7 : 0;
    if (!this.thrown) {
      this.pushX = lx;
      this.pushZ = lz;
    }
    this.thrown = 1;
    this.riseT = -1;
    this.deps.sfx.monsterGrowl?.(this.kind, this.pos);
  }

  // ---------------------------------------------------------------- pieces and dust

  /** Turns one stone of the body into a chunk of rubble flying off. `force` 0..1. */
  private chunk(bone: THREE.Object3D, a: RubbleAnchor, force: number) {
    const d = this.deps;
    bone.localToWorld(_v.set(a.x, a.y, a.z));
    // Outward from the middle of the body, and along the blow.
    _v2.set(_v.x - this.pos.x, 0, _v.z - this.pos.z);
    const l = _v2.length() || 1;
    const out = 2 + Math.random() * 5;
    _v2.multiplyScalar(out / l).addScaledVector(this.deathAway, 5 * force);
    _v2.x += (Math.random() - 0.5) * 5 * force;
    _v2.z += (Math.random() - 0.5) * 5 * force;
    _v2.y = (1.5 + Math.random() * 6.5) * (0.4 + 0.6 * force);
    d.debris.spawn(_v, _v2, a.size * GIANT_SCALE * (0.72 + Math.random() * 0.2), a.color, 12 + Math.random() * 6);
  }

  /** A piece breaks off: it goes down as rubble in a puff of dust. Returns the chunks made. */
  private shedPiece(s: ShedPiece, force: number, dust = 1) {
    const d = this.deps;
    s.mesh.visible = false;
    s.bone.updateWorldMatrix(true, false);
    for (const a of s.anchors) this.chunk(s.bone, a, force);
    const a = s.anchors[0];
    s.bone.localToWorld(_v.set(a.x, a.y, a.z));
    d.fx.dust.emit({ count: Math.round(14 * dust), pos: _v, spread: 3.2, color: '#a89a84', color2: '#7d8a5a', size: 3 * (0.6 + 0.4 * dust), life: 2, speed: 3, grow: 1.8 });
    d.fx.leaves.emit({ count: 10, pos: _v, spread: 2.6, color: '#5aa53c', color2: '#8ccf3c', size: 0.3, life: 2.4, speed: 4, gravity: 3 });
    return s.anchors.length;
  }

  /** Dust thrown out in a ring on the ground, with clods of earth. */
  private dustRing(at: THREE.Vector3, radius: number, strength: number) {
    const d = this.deps;
    const n = this.detail >= 1 ? 8 : this.detail >= 0.8 ? 6 : 4;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + this.id;
      _v2.set(at.x + Math.cos(a) * radius, at.y + 0.4, at.z + Math.sin(a) * radius);
      _v3.set(Math.cos(a) * 3.2 * strength, 0.9, Math.sin(a) * 3.2 * strength);
      d.fx.dust.emit({ count: 2, pos: _v2, spread: 0.9, vel: _v3, color: '#b3a58c', color2: '#8a8f63', size: 2.1 * strength, life: 1.5, speed: 0.6, drag: 1.6, grow: 2 });
    }
    _v2.set(at.x, at.y + 0.3, at.z);
    _v3.set(0, 6.5 * strength, 0);
    d.fx.dust.emit({ count: 7, pos: _v2, spread: radius * 1.4, vel: _v3, color: '#5c4a35', color2: '#77633f', size: 0.5, life: 0.95, speed: 3.4, gravity: 17, drag: 0.2 });
  }

  /** A heavy foot comes down: heard, seen and felt more the nearer it is. */
  private footfall(foot: BoneName, dist: number, weight = 1) {
    const d = this.deps;
    d.sfx.monsterStep?.(this.pos);
    d.addShake(footShake(dist) * weight);
    const f = this.rig.parts[foot];
    f.updateWorldMatrix(true, false);
    _v.setFromMatrixPosition(f.matrixWorld);
    _v.y = d.groundHeight(_v.x, _v.z);
    this.dustRing(_v, 1.5, weight);
    this.drop.v -= 0.34 * weight;
    this.nod.v += 0.55 * weight;
    // Small stones jump from under it (High only, and only near enough to see).
    if (this.detail >= 1 && dist < 70) {
      for (let i = 0; i < 2; i++) {
        const a = Math.random() * Math.PI * 2;
        _v2.set(_v.x + Math.cos(a) * 1.6, _v.y + 0.3, _v.z + Math.sin(a) * 1.6);
        _v3.set(Math.cos(a) * (2 + Math.random() * 3), 4 + Math.random() * 3, Math.sin(a) * (2 + Math.random() * 3));
        d.debris.spawn(_v2, _v3, 0.14 + Math.random() * 0.12, '#6f6a5e', 2.6);
      }
    }
  }

  /** It came down hard (a fall, the end of a throw). */
  private crash(speed: number) {
    const d = this.deps;
    const k = clamp(speed / 12, 0.3, 1);
    _v.copy(this.feet);
    this.dustRing(_v, 2.6, 1 + k);
    d.fx.dust.emit({ count: Math.round(26 * k), pos: this.pos, spread: 7, color: '#a89a84', color2: '#7d8a5a', size: 4, life: 2.2, speed: 4, grow: 2 });
    d.sfx.monsterSlam?.(this.pos);
    const dist = Math.hypot(d.player.pos.x - this.feet.x, d.player.pos.z - this.feet.z);
    d.addShake(Math.max(0, 1 - dist / 80) * (0.4 + 0.5 * k));
    this.drop.v -= 0.9 * k;
    const n = this.detail >= 1 ? 6 : this.detail >= 0.8 ? 4 : 2;
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2;
      _v2.set(this.feet.x + Math.cos(a) * 3, this.feet.y + 0.5, this.feet.z + Math.sin(a) * 3);
      _v3.set(Math.cos(a) * (3 + Math.random() * 5), 5 + Math.random() * 6, Math.sin(a) * (3 + Math.random() * 5));
      d.debris.spawn(_v2, _v3, 0.25 + Math.random() * 0.3, '#6f6a5e', 6);
    }
  }

  /** The fists came down on empty ground (the player got clear): a thud, no blast. */
  private whiff() {
    const d = this.deps;
    _v.set(this.feet.x + Math.sin(this.yaw) * SLAM_AHEAD, 0, this.feet.z + Math.cos(this.yaw) * SLAM_AHEAD);
    _v.y = d.groundHeight(_v.x, _v.z);
    this.dustRing(_v, 2.4, 1.5);
    d.sfx.monsterStep?.(_v);
    const dist = Math.hypot(d.player.pos.x - _v.x, d.player.pos.z - _v.z);
    d.addShake(footShake(dist) * 1.4);
  }

  // ---------------------------------------------------------------- rising, leaving, dying

  /** Starts it under the ground: it climbs out as it comes on. Only its looks: it can be hit from the first moment. */
  beginRise() {
    this.riseT = 0;
    this.riseFxIn = 0;
    this.animate(0, 0, 0, 1e3, 0);
  }

  /** Sinks back into the ground without a kill (the player fell). */
  leave() {
    if (!this.alive) return;
    this.alive = false;
    this.leaving = true;
    this.dying = 1.5;
    this.deathT = 0;
    this.brain.state = 'dead';
  }

  private die(from?: THREE.Vector3) {
    const d = this.deps;
    this.alive = false;
    this.hp = 0;
    this.brain.state = 'dead';
    d.player.kills++;
    d.stats.kills++;
    d.stats[`kills_${this.kind}`]++;
    d.sfx.monsterGrowl?.(this.kind, this.pos);
    this.deathAway.set(0, 0, 0);
    if (from) {
      this.deathAway.copy(this.pos).sub(from).setY(0);
      if (this.deathAway.lengthSq() > 1e-4) this.deathAway.normalize();
    }
    // The killing blow strips it: what still rode on it and its outer plates fly off as rubble.
    // The body itself stands locked for a moment, light breaking out of it, before it comes apart.
    this.rig.group.updateMatrixWorld(true);
    let n = 0;
    for (const s of this.rig.shed) if (s.mesh.visible) n += this.shedPiece(s, 1, 0.4);
    const anchors = this.rig.anchors;
    for (let i = 0; i < anchors.length && n < FIRST_WAVE; i++) {
      if (anchors[i].size > 0.32) continue;
      this.spent[i] = 1;
      this.chunk(anchors[i].bone, anchors[i], 0.8);
      n++;
    }
    d.fx.sparks.emit({ count: 50, pos: this.pos, spread: 4, color: this.glow, intensity: 1.6, size: 0.22, life: 1.2, speed: 12, gravity: 6 });
    d.addShake(0.45);
    this.dying = DEATH_LOCK + 0.12;
    this.deathT = 0;
    this.burst = false;
    this.riseT = -1;
    BONES.forEach((name, i) => {
      const r = this.rig.parts[name].rotation;
      this.lockPose[i * 3] = r.x;
      this.lockPose[i * 3 + 1] = r.y;
      this.lockPose[i * 3 + 2] = r.z;
    });
  }

  /** The locked body comes apart: every stone of it becomes a physics chunk. */
  private fallApart() {
    const d = this.deps;
    this.burst = true;
    this.rig.group.updateMatrixWorld(true);
    const anchors = this.rig.anchors;
    let n = 0;
    for (let i = 0; i < anchors.length && n < 44; i++) {
      if (this.spent[i]) continue;
      this.chunk(anchors[i].bone, anchors[i], 1);
      n++;
    }
    d.fx.dust.emit({ count: 60, pos: this.pos, spread: 7, color: '#9a927f', color2: '#6f7a55', size: 5, life: 3.6, speed: 5, grow: 2 });
    _v.copy(this.feet);
    this.dustRing(_v, 3.4, 2.4);
    d.fx.sparks.emit({ count: 140, pos: this.pos, spread: 3, color: '#ffe9c0', color2: this.glow, intensity: 2.4, size: 0.22, life: 2, speed: 14, gravity: 6 });
    d.addShake(1);
    d.sfx.monsterDeath?.(this.kind, this.pos);
    this.onBurst?.(this.pos);
    this.rig.group.visible = false;
    this.dying = 0.05;
  }

  private updateDead(dt: number, time: number) {
    const d = this.deps;
    const u = this.rig.u;
    this.dying -= dt;
    this.deathT += dt;
    if (this.leaving) {
      // Back into the earth it came from.
      const k = ramp(0, 1.4, this.deathT);
      this.rig.tilt.position.y = HIP_Y - k * BURIED;
      this.riseFxIn -= dt;
      if (this.riseFxIn <= 0) {
        this.riseFxIn = 0.12;
        _v.copy(this.feet);
        _v.y += 0.5;
        d.fx.dust.emit({ count: 5, pos: _v, spread: 7, color: '#a89a84', color2: '#7d8a5a', size: 3.4, life: 1.8, speed: 2.4, grow: 2 });
      }
    } else if (!this.burst) {
      const g = deathGlow(this.deathT);
      u.uDeath.value = g;
      u.uCrack.value += (1 - u.uCrack.value) * Math.min(1, dt * 3);
      u.uPhase.value += dt * (6 + 22 * g);
      const flick = 0.65 + 0.35 * Math.sin(time * 43);
      u.uEye.value = 1.6 + 2.6 * g * flick;
      u.uCore.value = 1.4 + 2.6 * g;
      u.uRune.value = 1 + 2 * g;
      this.lockedPose(time, g);
      // Light leaks from the cracks.
      this.sparkIn -= dt;
      if (this.sparkIn <= 0) {
        this.sparkIn = 0.07;
        const a = this.rig.anchors[Math.floor(Math.random() * this.rig.anchors.length)];
        a.bone.updateWorldMatrix(true, false);
        a.bone.localToWorld(_v.set(a.x, a.y, a.z));
        d.fx.sparks.emit({ count: 2 + Math.round(5 * g), pos: _v, spread: 1.2, color: '#fff1cf', color2: this.glow, intensity: 1.4 + g, size: 0.2, life: 0.8, speed: 5 + 8 * g, gravity: 4 });
      }
      if (this.deathT >= DEATH_LOCK) this.fallApart();
    }
    if (this.dying <= 0) this.gone = true;
  }

  /** Struck rigid: the back arches, the arms are flung wide, the head goes back, and it shakes harder as the light grows. */
  private lockedPose(time: number, g: number) {
    const L = this.lockPose;
    const k = ramp(0, 0.22, this.deathT);
    const sh = (0.006 + 0.03 * g) * (0.4 + g);
    this.lockBone(0, k, L[0] - 0.12, L[1], L[2] + Math.sin(time * 61) * sh);
    this.lockBone(1, k, -0.42, L[4], Math.sin(time * 47 + 1) * sh * 1.5);
    this.lockBone(2, k, -0.55, 0, Math.sin(time * 53 + 2) * sh * 2);
    this.lockBone(3, k, 0.65, 0, 0);
    this.lockBone(4, k, -0.5 + Math.sin(time * 39) * sh * 2, 0, -1.0);
    this.lockBone(5, k, -0.5 + Math.sin(time * 41 + 1) * sh * 2, 0, 1.0);
    this.lockBone(6, k, -0.7, 0, 0);
    this.lockBone(7, k, -0.7, 0, 0);
    this.rig.tilt.position.x = Math.sin(time * 71) * sh * 0.5;
    this.rig.tilt.position.z = Math.sin(time * 67 + 2) * sh * 0.5;
  }

  /** Eases bone `i` from the pose it died in toward (x, y, z) by `k`. */
  private lockBone(i: number, k: number, x: number, y: number, z: number) {
    const L = this.lockPose;
    this.rig.parts[BONES[i]].rotation.set(L[i * 3] + (x - L[i * 3]) * k, L[i * 3 + 1] + (y - L[i * 3 + 1]) * k, L[i * 3 + 2] + (z - L[i * 3 + 2]) * k);
  }

  // ---------------------------------------------------------------- every frame

  /** Returns an attack to resolve ('melee') or null. */
  update(dt: number, time: number, others: Monster[]): 'melee' | null {
    const d = this.deps;
    const u = this.rig.u;
    u.uFlash.value = Math.max(0, u.uFlash.value - dt * 6);
    if (!this.alive) {
      this.updateDead(dt, time);
      return null;
    }
    const cfg = AI_CONFIG[this.kind];
    const pl = d.player;
    const dx = pl.pos.x - this.feet.x, dz = pl.pos.z - this.feet.z;
    const dist = Math.hypot(dx, dz);
    const was = this.brain.state;
    const intent = think(
      this.brain,
      { dist, homeDist: Math.hypot(this.feet.x - this.home.x, this.feet.z - this.home.z), playerAlive: !pl.dead, hp: this.hp, hit: this.hitFlag, held: this.thrown !== 0, rnd: Math.random() },
      cfg,
      dt,
    );
    this.hitFlag = false;
    const frozen = this.freeze;
    // The swing came down and the player was not under it.
    if (was === 'windup' && this.brain.state === 'recover' && !intent.attack) this.whiff();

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
    this.feet.x = clamp(this.feet.x + vx * dt, -WALK_LIMIT, WALK_LIMIT);
    this.feet.z = clamp(this.feet.z + vz * dt, -WALK_LIMIT, WALK_LIMIT);
    this.feet.y = d.groundHeight(this.feet.x, this.feet.z);
    // Thrown into the air.
    if (this.air > 0 || this.airV > 0) {
      this.air += this.airV * dt;
      this.airV -= 22 * dt;
      if (this.air <= 0) {
        const fell = -this.airV;
        this.air = 0;
        this.airV = 0;
        if (fell > 9) this.damage(fell * 0.8, 'arcane');
        if (!this.alive) {
          this.place();
          return null;
        }
        // Set down hard: the knees take it, the ground answers.
        if (fell > 4.5 && this.thrown === 0) this.crash(fell);
      }
    }
    // Facing: the player, or the way it walks. Not the way a blast shoves it (it is knocked back
    // looking at whoever hit it), and not while it is off its feet.
    let face = this.yaw;
    if (intent.facePlayer) face = Math.atan2(dx, dz);
    else if (speed > 0.3) face = Math.atan2(wx, wz);
    if (!frozen && this.thrown === 0) this.yaw += wrap(face - this.yaw) * Math.min(1, dt * 1.6);
    this.place();

    this.stepThrow(dt, dist);
    this.stepRise(dt, dist);
    this.showDamage(dt);
    this.animate(dt, time, this.thrown ? 0 : speed, dist, wrap(Math.atan2(dx, dz) - this.yaw));

    // Heavy footfalls, one for every two metres it walks. None while a spell holds it off the ground.
    if (speed > 0.05 && this.thrown === 0 && this.air < 0.4) {
      const before = Math.floor(this.gait * 2);
      this.gait += (speed * dt) / (2 * STEP_LENGTH);
      const now = Math.floor(this.gait * 2);
      // Under the ground its feet are not seen or felt yet.
      if (now !== before && (this.riseT < 0 || this.riseT > RISE_TIME * 0.8)) this.footfall(now % 2 === 0 ? 'footL' : 'footR', dist);
    }
    this.growlIn -= dt;
    if (this.growlIn <= 0 && this.brain.alerted) {
      this.growlIn = 4 + Math.random() * 7;
      d.sfx.monsterGrowl?.(this.kind, this.pos);
    }
    if (intent.attack) return 'melee';
    return null;
  }

  /** Off its feet: going over, lying, getting up. */
  private stepThrow(dt: number, dist: number) {
    if (this.thrown === 0) {
      this.fall = 0;
      return;
    }
    const d = this.deps;
    this.throwT += dt;
    if (this.thrown === 1) {
      this.fall = tumble(this.throwT / FALL_TIME);
      if (this.throwT >= FALL_TIME && this.air <= 0) {
        this.thrown = 2;
        this.throwT = 0;
        this.crash(8 + Math.hypot(this.impulse.x, this.impulse.z));
        // The whole body bounces once where it lands.
        this.drop.v += 3.2;
      }
    } else if (this.thrown === 2) {
      this.fall = 1;
      // It skids on its back while the throw still carries it.
      this.skidIn -= dt;
      const sliding = Math.hypot(this.impulse.x, this.impulse.z);
      if (sliding > 1.2 && this.skidIn <= 0) {
        this.skidIn = 0.09;
        _v.copy(this.feet);
        _v.y += 0.6;
        d.fx.dust.emit({ count: 3, pos: _v, spread: 5, color: '#b3a58c', color2: '#8a8f63', size: 2.6, life: 1.4, speed: 1.5, grow: 2 });
      }
      if (this.throwT >= this.plan.lie && sliding < 1.2) {
        this.thrown = 3;
        this.throwT = 0;
      }
    } else {
      this.fall = getUp(this.throwT / this.plan.getUp);
      if (this.throwT >= this.plan.getUp) {
        this.thrown = 0;
        this.fall = 0;
        // Back on its feet: one heavy step to find them, and the weight carries the head and chest on forward.
        this.footfall(this.staggerLeg ? 'footR' : 'footL', dist, 1.2);
        this.nod.v += 1.1;
        this.leanX.v += 0.7;
        d.sfx.monsterGrowl?.(this.kind, this.pos);
      }
    }
  }

  /** The earth breaks as it comes up out of it. */
  private stepRise(dt: number, dist: number) {
    if (this.riseT < 0) return;
    const d = this.deps;
    const before = this.riseT;
    this.riseT += dt;
    const crossed = (t: number) => before <= t && this.riseT > t;
    _v.copy(this.feet);
    if (crossed(0) || before === 0) {
      // The ground bursts.
      this.heave(1, dist);
      d.sfx.monsterGrowl?.(this.kind, this.pos);
    }
    if (crossed(RISE_TIME * 0.5)) this.heave(0.8, dist);
    if (crossed(RISE_TIME * 0.86)) d.sfx.monsterGrowl?.(this.kind, this.pos);
    // Earth pours off it for as long as it is coming up.
    this.riseFxIn -= dt;
    if (this.riseFxIn <= 0 && this.riseT < RISE_TIME * 0.9) {
      this.riseFxIn = this.detail >= 1 ? 0.08 : 0.14;
      _v2.set(this.feet.x + (Math.random() - 0.5) * 7, this.feet.y + 0.6, this.feet.z + (Math.random() - 0.5) * 7);
      _v3.set(0, 2.5, 0);
      d.fx.dust.emit({ count: 3, pos: _v2, spread: 3, vel: _v3, color: '#a89a84', color2: '#7d8a5a', size: 3.6, life: 2.2, speed: 2, grow: 2.2 });
      _v3.set(0, 7, 0);
      d.fx.dust.emit({ count: 3, pos: _v2, spread: 4, vel: _v3, color: '#5c4a35', color2: '#77633f', size: 0.55, life: 1.1, speed: 4, gravity: 16, drag: 0.2 });
    }
    if (this.riseT >= RISE_TIME) this.riseT = -1;
  }

  /** One heave of the rise: earth and stones thrown up round it, and the ground shakes. */
  private heave(k: number, dist: number) {
    const d = this.deps;
    _v.copy(this.feet);
    this.dustRing(_v, 3.6, 2.2 * k);
    _v.y += 1.5;
    d.fx.dust.emit({ count: Math.round(34 * k), pos: _v, spread: 8, color: '#a89a84', color2: '#6f6048', size: 5, life: 3, speed: 5, grow: 2.2 });
    d.sfx.monsterStep?.(this.pos);
    d.addShake(footShake(dist) * 2 * k);
    const n = Math.round((this.detail >= 1 ? 9 : this.detail >= 0.8 ? 6 : 3) * k);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * 3;
      _v2.set(this.feet.x + Math.cos(a) * r, this.feet.y + 0.6, this.feet.z + Math.sin(a) * r);
      _v3.set(Math.cos(a) * (2 + Math.random() * 5), 7 + Math.random() * 8, Math.sin(a) * (2 + Math.random() * 5));
      d.debris.spawn(_v2, _v3, 0.3 + Math.random() * 0.5, i % 3 ? '#6f6a5e' : '#5c4a35', 7);
    }
  }

  /** What its health and the fire have done to it: pieces lost, cracks, burnt moss, the heat of its light. */
  private showDamage(dt: number) {
    const d = this.deps;
    const u = this.rig.u;
    const f = clamp(this.hp / this.maxHp, 0, 1);
    const stage = damageStage(f);
    if (stage > this.stage) {
      this.stage = stage;
      this.deathAway.set(-Math.sin(this.yaw) * this.pushZ, 0, -Math.cos(this.yaw) * this.pushZ).multiplyScalar(-0.5);
      for (const s of this.rig.shed) if (s.mesh.visible && s.stage <= stage) this.shedPiece(s, 0.55);
      d.sfx.monsterHit?.(this.kind, this.pos);
      d.sfx.monsterGrowl?.(this.kind, this.pos);
      this.growlIn = 5;
    }
    const rage = rageOf(f);
    this.rage += (rage - this.rage) * Math.min(1, dt * 2);
    const r = this.rage;
    u.uCrack.value += (1 - f - u.uCrack.value) * Math.min(1, dt * 2.5);
    if (r < 0.5) u.uGlow.value.copy(GLOW_CALM).lerp(GLOW_HURT, r * 2);
    else u.uGlow.value.copy(GLOW_HURT).lerp(GLOW_RAGE, r * 2 - 2 + 1);
    u.uPhase.value += dt * (2 + 7 * r);
    u.uBurn.value += (this.burn - u.uBurn.value) * Math.min(1, dt * 1.5);
    this.ember = Math.max(0, this.ember - dt * 0.3);
    u.uEmber.value = Math.min(1, this.ember * 1.5);
    // What is burning on it smokes.
    if (this.ember > 0.15) {
      this.smokeIn -= dt;
      if (this.smokeIn <= 0) {
        this.smokeIn = this.detail >= 1 ? 0.12 : 0.25;
        const a = this.rig.anchors[Math.floor(Math.random() * this.rig.anchors.length)];
        a.bone.updateWorldMatrix(true, false);
        a.bone.localToWorld(_v.set(a.x, a.y + 0.3, a.z));
        _v3.set(0, 2.2, 0);
        d.fx.smoke.emit({ count: 1, pos: _v, spread: 1.2, vel: _v3, color: '#4a4540', color2: '#2d2a28', size: 2.4, life: 1.8, speed: 0.6, grow: 2.2 });
        d.fx.sparks.emit({ count: 2, pos: _v, spread: 1.4, vel: _v3, color: '#ffb347', color2: '#ff6a1a', intensity: 1.6, size: 0.16, life: 0.9, speed: 1.6, gravity: -1.5 });
      }
    }
  }

  /**
   * Poses the body. `speed`: its own walking pace; `dist` and `bearing`: where the player is
   * (metres away, and the angle off straight ahead).
   */
  private animate(dt: number, time: number, speed: number, dist: number, bearing: number) {
    const p = this.rig.parts;
    const b = this.brain;
    const cfg = AI_CONFIG[this.kind];
    const u = this.rig.u;
    const r = this.rage;
    const fall = this.fall;
    const up = 1 - fall;

    // The slam: a dip, the long rise of the arms, a held beat, the downswing; then the fists stay in the ground.
    let coil = 0, raise = 0, swing = 0, tremble = 0, roar = 0, press = 0;
    if (b.state === 'windup') {
      slamPose(b.t, cfg.windup, _slam);
      coil = _slam.coil;
      raise = _slam.raise;
      swing = _slam.swing;
      tremble = _slam.tremble;
      roar = _slam.roar;
    } else if (b.state === 'recover') press = slamRecover(b.t, cfg.recover);
    const strike = Math.max(swing, press);
    const high = raise * (1 - strike);

    // A stagger: one leg steps the way it was shoved, the arms fly out.
    let stag = 0, stagStep = 0;
    if (b.state === 'stagger' && this.thrown === 0) {
      const su = b.t / cfg.stagger;
      stag = Math.sin(Math.PI * Math.min(1, su));
      stagStep = ramp(0, 0.5, su);
    }

    // Rising: bent forward, hauling itself up on its arms; the last of it is a roar.
    let rise = 0, haul = 0, sink = 0;
    if (this.riseT >= 0) {
      const ru = this.riseT / RISE_TIME;
      sink = riseSink(this.riseT) * BURIED;
      rise = 1 - ramp(0.7, 1, ru);
      haul = ramp(0.05, 0.3, ru) * (1 - ramp(0.42, 0.6, ru));
      roar = Math.max(roar, ramp(0.8, 0.88, ru) * (1 - ramp(0.94, 1, ru)));
    }
    // Lifted off the ground by a spell: the legs hang, the arms spread.
    const lifted = ramp(0.6, 2.6, this.air) * up;
    // Thrown: the limbs fly up and thrash in the air, drop when it lands, and the arms push it up again.
    if (this.thrown === 0) this.flop.snap(0);
    const down = this.thrown ? this.flop.step(this.thrown >= 2 ? 1 : 0, dt) : 0;
    const flying = fall * (1 - Math.min(1, down));
    const lying = fall * down;
    const prop = this.thrown === 3 ? ramp(0, 0.22, this.throwT / this.plan.getUp) : 0;
    // Where an arm must point for its fist to rest on the ground under the shoulder, as the body comes up.
    const tip = fall * 1.5;
    const propAx = (tip - Math.acos(Math.min(1, (HIP_Y - 0.34 * fall * fall + 1.3 * Math.cos(tip)) / 2))) * -this.pushZ;

    // ---- legs
    this.walk += ((speed > 0.2 ? 1 : 0) - this.walk) * Math.min(1, dt * 4);
    const walk = this.walk * up * (1 - lifted);
    const gp = this.gait * Math.PI * 2;
    let support = LEG * 0.985;
    const legs: [BoneName, BoneName, BoneName][] = LEGS;
    let fwd0 = 0, up0 = 0, fwd1 = 0, up1 = 0, toe0 = 0, toe1 = 0;
    for (let i = 0; i < 2; i++) {
      footPath(this.gait + i * 0.5, STRIDE, FOOT_LIFT, _fp);
      let f = _fp.fwd * walk, h = _fp.up * walk;
      // The foot leaves the ground toe last and comes back heel first.
      let toe = _fp.planted ? -0.2 * (1 - ramp(0, 0.05, (this.gait + i * 0.5) % 1)) : 0.45 * ramp(0, 0.2, _fp.swing) * (1 - ramp(0.25, 0.6, _fp.swing)) - 0.2 * ramp(0.7, 1, _fp.swing);
      toe *= walk;
      if (stag > 0 && i === this.staggerLeg) {
        f += this.pushZ * 0.34 * stagStep;
        h += 0.2 * stag;
      }
      if (_fp.planted || walk < 0.5) support = Math.min(support, Math.sqrt(Math.max(0.2, (LEG * 0.985) ** 2 - f * f)));
      if (i === 0) {
        fwd0 = f;
        up0 = h;
        toe0 = toe;
      } else {
        fwd1 = f;
        up1 = h;
        toe1 = toe;
      }
    }
    // The hips ride over the standing leg and drop as the weight comes onto the next foot.
    const hipH = this.hipH.step(support, dt);
    const dip = this.drop.step(0, dt);
    let crouch = LEG - hipH - dip + 0.03;
    crouch += 0.16 * coil + 0.05 * high + 0.26 * strike + 0.1 * stag + 0.22 * rise * (1 - haul) + 0.3 * fall;
    crouch = Math.max(0.012, crouch * (1 - lifted));
    const hipY = HIP_Y - crouch;
    for (let i = 0; i < 2; i++) {
      const [leg, shin, foot] = legs[i];
      // In the air the legs kick; on the ground one knee stays up, the other leg lies out.
      const f = (i === 0 ? fwd0 : fwd1) + 0.12 * lifted - 0.25 * fall * this.pushZ + 0.24 * flying * Math.sin(time * 7.5 + i * Math.PI);
      const h = (i === 0 ? up0 : up1) + 0.1 * fall + 0.16 * flying + (i === this.staggerLeg ? 0.2 : 0.02) * lying;
      legAngles(f, LEG - crouch - h, THIGH, SHIN, _la);
      const kick = lifted * Math.sin(time * 2.1 + i * 2.4) * 0.18;
      p[leg].position.y = hipY;
      p[leg].rotation.x = -_la.thigh + kick;
      p[shin].rotation.x = _la.knee + lifted * 0.3;
      // The foot stays flat while it stands.
      p[foot].rotation.x = _la.thigh - _la.knee - kick - lifted * 0.3 + (i === 0 ? toe0 : toe1) + lifted * 0.4;
    }

    // ---- hips and chest
    const breathe = Math.sin(time * (1.3 + 1.5 * r) + this.id) * (1 + 1.4 * r) * (1 - 0.6 * walk);
    const sway = Math.sin(gp), fore = Math.cos(gp);
    const nod = this.nod.step(0, dt);
    const leanX = this.leanX.step(0, dt), leanZ = this.leanZ.step(0, dt);
    const shake = Math.sin(time * 47) * tremble;
    p.hips.position.set(-0.05 * sway * walk, hipY, 0.05 * Math.cos(2 * gp + 0.6) * walk + 0.1 * strike - 0.06 * high);
    p.hips.rotation.set(
      0.05 * walk + 0.1 * coil - 0.16 * high + 0.4 * strike + leanX * 0.45 + 0.3 * rise + 0.1 * r * up,
      0.09 * fore * walk,
      -0.05 * sway * walk + leanZ * 0.45 + lifted * Math.sin(time * 1.3) * 0.08,
    );
    p.chest.rotation.set(
      0.06 * walk + nod + 0.12 * coil - 0.3 * high + 0.36 * strike + leanX + 0.25 * rise + 0.12 * r * up - 0.014 * breathe - 0.25 * fall,
      -0.2 * Math.cos(gp - 0.35) * walk + this.lookYaw.x * 0.22,
      0.045 * sway * walk + leanZ + shake * 0.012,
    );
    const br = 0.012 * breathe;
    p.chest.scale.set(1 + br, 1 + br * 1.5, 1 + br * 1.6);

    // ---- head: it watches the player, and follows the body late
    this.lookYaw.step(this.thrown ? 0 : clamp(bearing, -1, 1), dt);
    const headUp = this.feet.y + 9 - (this.deps.player.pos.y + 1.6);
    this.lookPitch.step(this.thrown ? 0 : clamp(Math.atan2(headUp, Math.max(4, dist)), -0.15, 0.8), dt);
    const hx = this.headX.step(leanX + nod, dt), hz = this.headZ.step(leanZ, dt);
    p.head.rotation.set(
      this.lookPitch.x * 0.75 - 0.22 * roar + 0.3 * high + 0.1 * strike + (hx - leanX - nod) * 1.6 + 0.3 * flying * this.pushZ - 0.3 * lying * (1 - prop),
      this.lookYaw.x * 0.72,
      (hz - leanZ) * 1.6 + shake * 0.02,
    );
    p.jaw.rotation.x = 0.06 + 0.55 * roar + 0.12 * tremble + 0.1 * r * (0.5 + 0.5 * breathe) + 0.35 * stag + 0.4 * fall;

    // ---- arms
    const armsOut = this.armsOut.step(0, dt);
    const sw = Math.cos(gp - 0.5);
    for (let i = 0; i < 2; i++) {
      const sd = i === 0 ? -1 : 1;
      const arm = p[i === 0 ? 'armL' : 'armR'], forearm = p[i === 0 ? 'foreL' : 'foreR'];
      const swingArm = -sd * 0.3 * sw * walk + Math.sin(time * 0.9 + i) * 0.03;
      // Walking swing, then the wind-up carries them overhead and the strike brings them down in front.
      let ax = swingArm * (1 - raise) * (1 - press) + 0.25 * coil - 2.85 * high - 1.22 * strike;
      ax += shake * 0.04 - leanX * 0.8 - 1.5 * haul - 0.5 * rise * (1 - haul) - 0.9 * lifted - stag * this.pushZ * -0.5;
      // Thrown: up and thrashing in the air, flat on the ground beside it, then planted behind it to push.
      ax += flying * (-1.05 + 0.4 * Math.sin(time * 8.5 + i * 2.6)) + lying * 0.1 * (1 - prop) * -this.pushZ + prop * propAx;
      let az = sd * (0.1 + 0.26 * high + 0.02 * breathe + Math.abs(armsOut) * 0.5 + 0.45 * stag + 0.5 * lifted + 0.6 * flying + lying * (0.95 - 0.6 * prop) + 0.12 * strike + 0.2 * haul);
      az += leanZ * 0.5;
      arm.rotation.set(ax, 0, az);
      let ex = -0.22 - 0.2 * Math.max(0, sd * sw) * walk - 0.55 * high + 0.1 * strike - 0.5 * haul - 0.4 * stag - 0.5 * lifted - 0.6 * flying - lying * (0.3 - 0.25 * prop);
      ex += shake * 0.03;
      forearm.rotation.x = Math.min(0, ex);
    }

    // ---- the tumble of a throw, and the sink of the rise
    const tilt = this.rig.tilt;
    if (fall > 0) {
      _axis.set(this.pushZ, 0, -this.pushX);
      // (The bounce of the landing is the same spring that dips the hips at a footfall.)
      const bounce = this.thrown >= 2 ? Math.max(0, dip) * fall : 0;
      tilt.quaternion.setFromAxisAngle(_axis, fall * 1.5 - bounce * 0.5);
      const arc = this.thrown === 1 ? Math.sin(Math.PI * Math.min(1, this.throwT / FALL_TIME)) * this.plan.arc : 0;
      tilt.position.set(0, HIP_Y - (0.34 - 0.45 * Math.abs(this.pushX)) * fall * fall + arc / GIANT_SCALE + bounce, 0);
    } else {
      tilt.quaternion.identity();
      tilt.position.set(0, HIP_Y - sink, 0);
    }

    // ---- its light: hotter as it is hurt, flaring as it winds up
    const flare = high + strike * 0.6;
    u.uEye.value = (1.05 + 1.5 * r) * (1 + 0.9 * flare + 0.8 * roar) * (1 - 0.12 * r * Math.sin(time * 31)) * (1 + 0.5 * u.uFlash.value);
    u.uCore.value = (0.9 + 0.9 * r) * (1 + 1.3 * flare) * (0.92 + 0.08 * Math.sin(u.uPhase.value));
    u.uRune.value = (0.55 + 0.9 * r) * (1 + 1.2 * flare);
  }

  dispose() {
    this.deps.scene.remove(this.rig.group);
    keepRig(this.rig);
  }
}

const LEGS: [BoneName, BoneName, BoneName][] = [['legL', 'shinL', 'footL'], ['legR', 'shinR', 'footR']];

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
  private tell = new SlamTell();
  private at = new THREE.Vector3();
  private ringColor = new THREE.Color();
  /** A new giant rises when there is none. Tests switch this off and place their own. */
  enabled = true;
  /** How many giants have risen. */
  risen = 0;
  private nextIn = 4;
  onSpawn?: (n: number, m: Monster) => void;

  /** The manager of the running game (the warm-up draws its slam warning once). */
  private static live: Monsters | null = null;

  constructor(private deps: MonsterDeps) {
    deps.scene.add(this.tell.mesh);
    Monsters.live = this;
  }

  /** One, for shader warm-up. Its rig is kept and becomes the first giant's. */
  static warmUp(deps: MonsterDeps): Monster[] {
    const m = new Monster('golem', 0, 10, deps);
    // The slam warning is shown for the warm-up frame, so its shader is compiled with the rest
    // (a hidden mesh is not drawn, and a shader is only ready once it has been drawn).
    const tell = Monsters.live?.tell;
    if (tell) {
      tell.update(1, 0, m.feet, m.feet, SLAM_RADIUS, SLAM_RADIUS, 0.5, m.glow, deps.groundHeight);
      const done = m.dispose.bind(m);
      m.dispose = () => {
        tell.hide();
        done();
      };
    }
    return [m];
  }

  spawn(_kind: MonsterKind, x: number, z: number, _alerted = true): Monster {
    const m = new Monster('golem', x, z, this.deps);
    m.brain.alerted = true;
    m.brain.state = 'chase';
    m.onBurst = (at) => this.ring(at, 5.5 * GIANT_SCALE, this.tint(m.glow, 0.25), 0.8);
    this.deps.scene.add(m.rig.group);
    this.list.push(m);
    return m;
  }

  /** A giant that climbs out of the ground at a point, as the ones that come by themselves do (review shots). */
  rise(x: number, z: number): Monster {
    const m = this.spawn('golem', x, z);
    m.beginRise();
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

  /** The giant's light as a plain colour no brighter than white (its own is brighter, to bloom), `pale` 0..1 toward white. */
  private tint(glow: THREE.Color, pale: number) {
    const c = this.ringColor.copy(glow);
    c.multiplyScalar(1 / Math.max(1, c.r, c.g, c.b));
    return c.lerp(WHITE, pale);
  }

  private ring(at: THREE.Vector3, radius: number, color: THREE.Color, life: number) {
    const ring = new Shockwave(at, radius, color, life);
    this.rings.push(ring);
    this.deps.scene.add(ring.mesh);
  }

  update(dt: number, time: number) {
    const d = this.deps;
    const pl = d.player;
    let winding: Monster | null = null;
    for (let i = this.list.length - 1; i >= 0; i--) {
      const m = this.list[i];
      if (m.gone) {
        m.dispose();
        this.list.splice(i, 1);
        continue;
      }
      if (m.update(dt, time, this.list) === 'melee') this.melee(m);
      if (m.alive && m.state === 'windup') winding = m;
    }
    // The ground it is about to hit is marked for as long as it winds up.
    if (winding) {
      this.at.set(winding.feet.x + Math.sin(winding.yaw) * SLAM_AHEAD, winding.feet.y, winding.feet.z + Math.cos(winding.yaw) * SLAM_AHEAD);
      const cfg = AI_CONFIG.golem;
      this.tell.update(dt, time, this.at, winding.feet, SLAM_RADIUS, cfg.attackRange * 1.35, winding.brain.t / cfg.windup, winding.glow, d.groundHeight);
    } else this.tell.update(dt, time, null, this.at, SLAM_RADIUS, 1, 0, this.ringColor, d.groundHeight);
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
        // It walks from the first moment, as always; the earth is still falling off it.
        m.yaw = Math.atan2(pl.pos.x - at.x, pl.pos.z - at.z);
        m.beginRise();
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
    const at = this.at.set(m.feet.x + Math.sin(m.yaw) * SLAM_AHEAD, m.feet.y, m.feet.z + Math.cos(m.yaw) * SLAM_AHEAD);
    this.ring(at, 6.5 * GIANT_SCALE, this.tint(m.glow, 0.7), 0.7);
    d.fx.dust.emit({ count: 50, pos: at, spread: 6, color: '#a89a84', color2: '#7d8a5a', size: 4.5, life: 2.2, speed: 6, grow: 2 });
    // Earth thrown outward along the ground from where the fists land.
    const n = d.fx.dust.budget >= 1 ? 12 : d.fx.dust.budget >= 0.8 ? 8 : 5;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      _v2.set(at.x + Math.cos(a) * 3, at.y + 0.5, at.z + Math.sin(a) * 3);
      _v3.set(Math.cos(a) * 9, 1.6, Math.sin(a) * 9);
      d.fx.dust.emit({ count: 2, pos: _v2, spread: 1.4, vel: _v3, color: '#b3a58c', color2: '#8a8f63', size: 3.4, life: 1.7, speed: 0.8, drag: 1.7, grow: 2.2 });
    }
    _v2.set(at.x, at.y + 0.4, at.z);
    _v3.set(0, 10, 0);
    d.fx.dust.emit({ count: 14, pos: _v2, spread: 6, vel: _v3, color: '#5c4a35', color2: '#77633f', size: 0.6, life: 1.2, speed: 6, gravity: 17, drag: 0.2 });
    d.sfx.monsterSlam?.(at);
    d.addShake(Math.max(0, 1 - dist / 80));
    for (let i = 0; i < 10; i++) {
      _v2.set(at.x, at.y + 0.5, at.z);
      _v3.set((Math.random() - 0.5) * 14, 6 + Math.random() * 8, (Math.random() - 0.5) * 14);
      d.debris.spawn(_v2, _v3, 0.3 + Math.random() * 0.4, '#6f6a5e', 6);
    }
    const struck = pl.pos.distanceTo(at) < SLAM_RADIUS && pl.pos.y - at.y < 5;
    if (struck) {
      pl.hurt(st.damage, m.pos);
      pl.knock(_v.set(((pl.pos.x - m.feet.x) / (dist || 1)) * 14, 7, ((pl.pos.z - m.feet.z) / (dist || 1)) * 14));
    }
    d.onSlam?.(at, struck);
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
    this.tell.hide();
    this.risen = 0;
    this.nextIn = 4;
  }

  /** The player fell: the giant sinks away, and another will come once they are back up. */
  calm() {
    for (const m of this.list) m.leave();
    this.tell.hide();
    this.nextIn = RESPAWN_DELAY;
  }
}

export { SPAWN };

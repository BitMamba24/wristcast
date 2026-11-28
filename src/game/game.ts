// Game core: scene, loop, spells, and the mapping from gestures (or mouse) to spells.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Destructibles, type Piece } from './destructibles';
import { buildVillage } from './village';
import { buildEnvironment, groundHeight, type Environment } from './environment';
import { CutTrail, FrostWave, makeFireballMesh, Particles, type Fireball } from './effects';
import { Hand3D, imageToNdc } from './hand3d';
import { Sfx } from './audio';
import { GestureRecognizer, PushDetector, type GestureLabel, type RecognizerState, type Vec3 } from '../tracking/gestures';
import { OneEuroPoints } from '../tracking/oneEuro';
import type { HandFrame } from '../tracking/tracker';

export type Spell = 'cleave' | 'fireball' | 'freeze';
export const SPELLS: Spell[] = ['cleave', 'fireball', 'freeze'];
export const SPELL_COLORS: Record<Spell, string> = { cleave: '#c9a8ff', fireball: '#ff9a4a', freeze: '#8fdcff' };
/** Gesture held to pick each spell. */
export const SELECT_GESTURE: Record<Spell, GestureLabel> = { cleave: 'point', fireball: 'two', freeze: 'three' };
const DWELL_MS = 400;

export interface GameEvents {
  onSpell(s: Spell): void;
  onGesture(state: RecognizerState, action: string): void;
  onDwell(spell: Spell | null, progress: number): void;
  onCharge(level: number): void;
}

interface Stroke {
  ndc: THREE.Vector2[];
  world: THREE.Vector3[];
  source: 'hand' | 'mouse';
}

export class Game {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly destructibles = new Destructibles();
  readonly sfx = new Sfx();
  readonly hand = new Hand3D();
  private env!: Environment;
  private sparks = new Particles(3000, true);
  private dust = new Particles(1200, false);
  private trail = new CutTrail();
  private flash = new THREE.PointLight('#ffaa55', 0, 30, 1.6);
  private fireballs: Fireball[] = [];
  private waves: { wave: FrostWave; frozen: Set<number>; last: number }[] = [];
  private stroke: Stroke | null = null;
  private raycaster = new THREE.Raycaster();
  private timer = new THREE.Timer();
  private time = 0;
  private accumulator = 0;
  private shake = 0;
  private yaw = 0;
  private yawInput = 0;
  private baseCam = new THREE.Vector3(0, 3.1, 24);
  private lookAt = new THREE.Vector3(0, 3.2, -8);

  spell: Spell = 'cleave';
  // freeze charge (both hand and mouse)
  private charge = 0;
  private charging: 'hand' | 'mouse' | null = null;

  // hand pipeline
  private recognizer = new GestureRecognizer();
  private push = new PushDetector();
  private imgFilter = new OneEuroPoints(21, 1.4, 0.9);
  private worldFilter = new OneEuroPoints(21, 1.4, 0.9);
  private lastHandTime = 0;
  private lastFilterNow = 0;
  private dwellDone = false;
  gesture: RecognizerState | null = null;
  action = '';
  videoAspect = 4 / 3;
  /** Injected synthetic hand (debug/test hook); overrides the tracker. */
  injected: HandFrame | null = null;
  handSource: (() => HandFrame | null) | null = null;

  // stats
  fps = 0;
  private frameTimes: number[] = [];
  slices = 0;
  cuts = 0;
  cpuMs = 0;
  explosions = 0;
  freezes = 0;
  shatters = 0;
  errors: string[] = [];

  constructor(private canvas: HTMLCanvasElement, private events: GameEvents) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.03, 1200);
    this.camera.position.copy(this.baseCam);
    this.camera.lookAt(this.lookAt);
    this.scene.add(this.camera);
    this.camera.add(this.hand.group);
  }

  async init() {
    await RAPIER.init();
    this.destructibles.initPhysics();
    this.env = buildEnvironment(this.scene);
    this.scene.add(this.destructibles.group, this.sparks.points, this.dust.points, this.trail.group, this.flash);
    this.destructibles.onRemove = (p) => {
      if (p.dieAt === Infinity && p.volume > 0.05) this.dust.emit({ count: 4, pos: p.mesh.position, spread: p.radius, color: '#c9bba3', size: 0.9, life: 1.2, speed: 0.6, drag: 1 });
    };
    buildVillage(this.destructibles);
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.renderer.compile(this.scene, this.camera);
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const px = h * this.renderer.getPixelRatio();
    this.sparks.setScale(px, this.camera.fov);
    this.dust.setScale(px, this.camera.fov);
  }

  setSpell(s: Spell) {
    if (s === this.spell) return;
    this.spell = s;
    this.cancelStroke();
    this.charge = 0;
    this.charging = null;
    this.hand.spellColor.set(SPELL_COLORS[s]);
    this.events.onSpell(s);
    this.events.onCharge(0);
    this.sfx.select();
  }

  announceSpell() {
    this.hand.spellColor.set(SPELL_COLORS[this.spell]);
    this.events.onSpell(this.spell);
  }

  reset() {
    this.destructibles.clear();
    buildVillage(this.destructibles);
    for (const f of this.fireballs) this.scene.remove(f.mesh);
    this.fireballs = [];
    for (const w of this.waves) this.scene.remove(w.wave.mesh);
    this.waves = [];
    this.sparks.clear();
    this.dust.clear();
    this.cancelStroke();
    this.slices = this.explosions = this.freezes = this.shatters = 0;
  }

  turn(dir: number) {
    this.yawInput = dir;
  }

  // ---------------------------------------------------------------- loop

  start() {
    const loop = () => {
      const t0 = performance.now();
      try {
        this.frame();
        this.cpuMs = this.cpuMs * 0.95 + (performance.now() - t0) * 0.05;
      } catch (e) {
        console.error(e);
        this.errors.push(String(e));
      }
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  private frame() {
    this.timer.update();
    const dt = Math.min(this.timer.getDelta(), 0.1);
    this.time += dt;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 60) this.frameTimes.shift();
    this.fps = this.frameTimes.length / this.frameTimes.reduce((a, b) => a + b, 0);

    // Camera: gentle breathing sway, optional turn, shake.
    this.yaw = THREE.MathUtils.clamp(this.yaw + this.yawInput * dt * 0.8, -0.7, 0.7);
    const sway = new THREE.Vector3(Math.sin(this.time * 0.5) * 0.04, Math.sin(this.time * 0.8) * 0.03, 0);
    this.camera.position.copy(this.baseCam).add(sway);
    const look = this.lookAt.clone().sub(this.baseCam).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw).add(this.baseCam);
    this.camera.lookAt(look);
    if (this.shake > 0) {
      this.shake = Math.max(0, this.shake - dt * 1.8);
      const s = this.shake * this.shake * 0.25;
      this.camera.position.add(new THREE.Vector3((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, 0));
    }
    this.camera.updateMatrixWorld();

    this.updateHand(dt);

    // Fixed-step physics
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= 1 / 60 && steps < 3) {
      this.destructibles.step(1 / 60);
      this.accumulator -= 1 / 60;
      steps++;
    }
    if (steps === 3) this.accumulator = 0;

    this.updateFireballs(dt);
    this.updateWaves(dt);
    if (this.charging) {
      const before = this.charge;
      this.charge = Math.min(1, this.charge + dt / 1.1);
      if (Math.floor(before * 4) !== Math.floor(this.charge * 4) && this.charge < 1) this.sfx.freezeCharge();
      this.events.onCharge(this.charge);
      if (Math.random() < 0.5) {
        const p = this.charging === 'hand' ? this.hand.palmPoint().applyMatrix4(this.camera.matrixWorld) : this.camera.position.clone().add(this.rayDir(new THREE.Vector2(0.35, -0.45)).multiplyScalar(1.2));
        this.sparks.emit({ count: 2, pos: p, spread: 0.08, color: '#bfeaff', color2: '#ffffff', size: 0.03 + this.charge * 0.03, life: 0.4, speed: 0.25 });
      }
    }
    this.hand.charge = this.charging === 'hand' ? this.charge : 0;
    this.hand.update(dt);
    this.trail.update(dt);
    this.sparks.update(dt);
    this.dust.update(dt);
    this.flash.intensity = Math.max(0, this.flash.intensity - dt * 160);
    this.env.update(this.time);
    this.renderer.render(this.scene, this.camera);
  }

  // ---------------------------------------------------------------- hand

  private updateHand(dt: number) {
    const frame = this.injected ?? this.handSource?.() ?? null;
    const now = performance.now();
    const fresh = frame && frame.time !== this.lastHandTime;
    if (!this.injected && this.handSource === null && (!this.gesture || this.gesture.label === 'none')) return;
    if (frame && !fresh && !this.injected) {
      // No new detection this render frame: keep the hand where it is.
      return;
    }
    const fdt = THREE.MathUtils.clamp((now - (this.lastFilterNow || now - 33)) / 1000, 1 / 120, 0.25);
    this.lastFilterNow = now;
    let state: RecognizerState;
    if (frame) {
      this.lastHandTime = frame.time;
      const img = this.imgFilter.filter(frame.image, fdt);
      const world = this.worldFilter.filter(frame.world, fdt);
      state = this.recognizer.update(world, now);
      this.hand.setLandmarks(img, world, this.camera, this.videoAspect);
      this.applyGesture(state, img, now);
    } else {
      this.lastHandTime = now;
      state = this.recognizer.update(null, now);
      if (!state.lost) {
        this.imgFilter.reset();
        this.worldFilter.reset();
        this.hand.hide();
        this.push.reset();
      }
      this.applyGesture(state, null, now);
    }
    this.gesture = state;
    this.events.onGesture(state, this.action);
    void dt;
  }

  private applyGesture(s: RecognizerState, img: Vec3[] | null, now: number) {
    const label = s.label;

    if (label === 'none') {
      // Hand gone past the grace period: drop whatever was in progress.
      if (this.stroke?.source === 'hand') this.cancelStroke();
      if (this.charging === 'hand') {
        this.charging = null;
        this.charge = 0;
        this.events.onCharge(0);
      }
      this.hand.showBlade(false);
      this.action = '';
      this.events.onDwell(null, 0);
      return;
    }
    if (s.lost) return; // inside the grace period: hold state, do nothing new

    // Spell selection by dwell.
    if (s.changed) this.dwellDone = false;
    const target = (Object.keys(SELECT_GESTURE) as Spell[]).find((k) => SELECT_GESTURE[k] === label) ?? null;
    if (target && target !== this.spell && !this.dwellDone) {
      const prog = Math.min(1, s.heldMs / DWELL_MS);
      this.events.onDwell(target, prog);
      if (prog >= 1) {
        this.dwellDone = true;
        this.setSpell(target);
        this.events.onDwell(null, 0);
      }
    } else {
      this.events.onDwell(null, 0);
    }

    // Cleave
    const cleave = this.spell === 'cleave';
    this.hand.showBlade(cleave && (label === 'point' || label === 'pinch'));
    if (cleave && label === 'point' && s.changed) this.sfx.blade();
    if (cleave && label === 'pinch') {
      const ndc = this.handPinchNdc();
      if (!this.stroke) this.beginStroke(ndc, 'hand');
      else this.extendStroke(ndc);
      this.action = 'Drawing the cut';
    } else if (this.stroke?.source === 'hand') {
      this.releaseStroke();
    } else if (cleave) {
      this.action = label === 'point' ? 'Blade ready: pinch and drag' : label === 'open' ? 'Ready: point to draw the blade' : '';
    }

    // Fireball: open palm pushed toward the screen.
    if (this.spell === 'fireball') {
      const isOpen = label === 'open';
      const size = img ? Math.hypot((img[9].x - img[0].x) * this.videoAspect, img[9].y - img[0].y) : 0;
      if (this.push.update(isOpen, size, now)) {
        const palm = this.hand.palmPoint().applyMatrix4(this.camera.matrixWorld);
        const pc = this.hand.palmPoint().project(this.camera);
        this.launchFireball(palm, this.rayDir(new THREE.Vector2(pc.x, pc.y)));
        this.action = 'Fireball!';
      } else this.action = isOpen ? 'Push your palm forward' : 'Open your hand';
    }

    // Freeze: fist charges, opening releases.
    if (this.spell === 'freeze') {
      if (label === 'fist') {
        if (this.charging !== 'hand') {
          this.charging = 'hand';
          this.charge = 0;
        }
        this.action = 'Charging frost';
      } else if (this.charging === 'hand') {
        if (label === 'open' && this.charge > 0.2) {
          const palm = this.hand.palmPoint().applyMatrix4(this.camera.matrixWorld);
          const pc = this.hand.palmPoint().project(this.camera);
          this.releaseFrost(palm, this.rayDir(new THREE.Vector2(pc.x, pc.y)), this.charge);
          this.action = 'Frost wave!';
        }
        if (label === 'open' || label === 'unknown') {
          this.charging = label === 'unknown' ? 'hand' : null;
          if (!this.charging) {
            this.charge = 0;
            this.events.onCharge(0);
          }
        } else {
          this.charging = null;
          this.charge = 0;
          this.events.onCharge(0);
        }
      } else this.action = 'Make a fist to charge';
    }
  }

  private handPinchNdc(): THREE.Vector2 {
    const p = this.hand.pinchPoint().applyMatrix4(this.camera.matrixWorld).project(this.camera);
    return new THREE.Vector2(p.x, p.y);
  }

  /** Feeds a synthetic hand (used by tests and the debug hook). */
  injectHand(image: Vec3[] | null, world: Vec3[] | null) {
    this.injected = image && world ? { image, world, handedness: 'Right', time: performance.now() } : null;
  }

  // ---------------------------------------------------------------- mouse

  pointerDown(ndc: THREE.Vector2) {
    this.sfx.unlock();
    if (this.spell === 'cleave') this.beginStroke(ndc, 'mouse');
    else if (this.spell === 'fireball') {
      const dir = this.rayDir(ndc);
      const origin = this.camera.position.clone().add(this.rayDir(new THREE.Vector2(0.45, -0.55)).multiplyScalar(1.0));
      this.launchFireball(origin, dir);
    } else {
      this.charging = 'mouse';
      this.charge = 0;
    }
  }

  pointerMove(ndc: THREE.Vector2) {
    if (this.stroke?.source === 'mouse') this.extendStroke(ndc);
  }

  pointerUp(ndc: THREE.Vector2) {
    if (this.stroke?.source === 'mouse') this.releaseStroke();
    if (this.charging === 'mouse') {
      const origin = this.camera.position.clone().add(this.rayDir(new THREE.Vector2(0.35, -0.45)).multiplyScalar(1.2));
      this.releaseFrost(origin, this.rayDir(ndc), Math.max(0.35, this.charge));
      this.charging = null;
      this.charge = 0;
      this.events.onCharge(0);
    }
  }

  // ---------------------------------------------------------------- cleave

  rayDir(ndc: THREE.Vector2) {
    return new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(this.camera).sub(this.camera.position).normalize();
  }

  private strokeWorld(ndc: THREE.Vector2) {
    return this.camera.position.clone().addScaledVector(this.rayDir(ndc), 5);
  }

  private beginStroke(ndc: THREE.Vector2, source: 'hand' | 'mouse') {
    this.stroke = { ndc: [ndc.clone()], world: [this.strokeWorld(ndc)], source };
    this.sfx.blade();
  }

  private extendStroke(ndc: THREE.Vector2) {
    if (!this.stroke) return;
    const last = this.stroke.ndc[this.stroke.ndc.length - 1];
    if (last.distanceTo(ndc) < 0.012) return;
    this.stroke.ndc.push(ndc.clone());
    this.stroke.world.push(this.strokeWorld(ndc));
    if (this.stroke.ndc.length > 80) {
      this.stroke.ndc.splice(1, 1);
      this.stroke.world.splice(1, 1);
    }
    this.trail.setPoints(this.stroke.world);
    if (Math.random() < 0.6) this.sparks.emit({ count: 2, pos: this.stroke.world[this.stroke.world.length - 1], spread: 0.03, color: '#ffffff', color2: SPELL_COLORS.cleave, size: 0.05, life: 0.35, speed: 0.4 });
  }

  private cancelStroke() {
    this.stroke = null;
    this.trail.hide();
  }

  private releaseStroke() {
    const s = this.stroke;
    this.stroke = null;
    this.trail.release();
    if (!s || s.ndc.length < 2) return;
    const a = s.ndc[0];
    const b = s.ndc[s.ndc.length - 1];
    if (a.distanceTo(b) < 0.06) return;
    this.performCut(a, b);
  }

  /** Slices every piece crossed by the plane through the eye and the stroke ends. */
  performCut(a: THREE.Vector2, b: THREE.Vector2): number {
    this.cuts++;
    const cam = this.camera.position.clone();
    const dA = this.rayDir(a);
    const dB = this.rayDir(b);
    const n = new THREE.Vector3().crossVectors(dA, dB);
    if (n.lengthSq() < 1e-8) return 0;
    n.normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, cam);
    const u = dA.clone();
    const w = new THREE.Vector3().crossVectors(n, u);
    const angB = Math.atan2(dB.dot(w), dB.dot(u)) + 0.04;
    const hit: Piece[] = [];
    for (const p of this.destructibles.pieces.values()) {
      if (p.dieAt < Infinity) continue;
      const c = p.mesh.position;
      if (Math.abs(plane.distanceToPoint(c)) > p.radius) continue;
      const rel = c.clone().sub(cam);
      const proj = rel.addScaledVector(n, -rel.dot(n));
      const len = proj.length();
      if (len > 160 || len < 0.5) continue;
      const ang = Math.atan2(proj.dot(w), proj.dot(u));
      const half = Math.asin(Math.min(1, p.radius / len));
      if (ang + half < -0.04 || ang - half > angB) continue;
      hit.push(p);
    }
    this.sfx.slash();
    let count = 0;
    const touched = new Set<number>();
    for (const p of hit) {
      if (p.frozen) {
        this.shatterPiece(p, p.mesh.position.clone().addScaledVector(n, 0.5));
        count++;
        continue;
      }
      const parts = this.destructibles.slicePiece(p, plane, { separate: 0.9 });
      if (parts.length) {
        count++;
        touched.add(p.building);
        const c = parts[0].mesh.position.clone().lerp(parts[1]?.mesh.position ?? parts[0].mesh.position, 0.5);
        this.sparks.emit({ count: 14, pos: c, spread: p.radius, color: '#ffffff', color2: SPELL_COLORS.cleave, size: 0.18, life: 0.6, speed: 2.5 });
        this.dust.emit({ count: 5, pos: c, spread: p.radius, color: '#d8ccb4', size: 0.8, life: 1.4, speed: 0.8 });
      }
    }
    for (const b2 of touched) this.destructibles.activateBuilding(b2);
    if (touched.size) this.splitApart(plane, touched);
    if (count) {
      this.sfx.crack(Math.min(2, count / 4));
      this.shake = Math.min(0.6, this.shake + 0.15);
    }
    this.slices += count;
    return count;
  }

  /**
   * Makes a cut read clearly: on a slanted cut everything above the plane slides down the
   * slope; on a steep cut the two sides lean apart.
   */
  private splitApart(plane: THREE.Plane, buildings: Set<number>) {
    const nUp = plane.normal.y >= 0 ? plane.normal.clone() : plane.normal.clone().negate();
    const flatness = nUp.y; // 1 = horizontal cut, 0 = vertical cut
    const down = new THREE.Vector3(0, -1, 0);
    const downhill = down.clone().addScaledVector(nUp, -down.dot(nUp));
    if (downhill.lengthSq() > 1e-6) downhill.normalize();
    const pl = new THREE.Plane(nUp, plane.normal.y >= 0 ? plane.constant : -plane.constant);
    const up = new THREE.Vector3(0, 1, 0);
    for (const p of this.destructibles.pieces.values()) {
      if (!buildings.has(p.building) || p.frozen || !p.dynamic) continue;
      const side = pl.distanceToPoint(p.mesh.position);
      const v = p.body.linvel();
      if (flatness > 0.3) {
        if (side <= 0) continue;
        const k = 1.4 + 3.2 * Math.sqrt(1 - flatness * flatness);
        p.body.setLinvel({ x: v.x + downhill.x * k, y: v.y + downhill.y * k, z: v.z + downhill.z * k }, true);
      } else {
        const s = Math.sign(side) || 1;
        const n = pl.normal.clone().multiplyScalar(s);
        p.body.setLinvel({ x: v.x + n.x * 1.1, y: v.y, z: v.z + n.z * 1.1 }, true);
        const axis = new THREE.Vector3().crossVectors(up, n).multiplyScalar(-0.6 * Math.min(1, p.mesh.position.y / 6));
        const w = p.body.angvel();
        p.body.setAngvel({ x: w.x - axis.x, y: w.y, z: w.z - axis.z }, true);
      }
    }
  }

  // ---------------------------------------------------------------- fireball

  launchFireball(origin: THREE.Vector3, dir: THREE.Vector3) {
    const mesh = makeFireballMesh();
    mesh.position.copy(origin);
    this.scene.add(mesh);
    this.fireballs.push({ mesh, vel: dir.clone().multiplyScalar(34), age: 0, traveled: 0 });
    this.sfx.fireLaunch();
  }

  private updateFireballs(dt: number) {
    for (const f of [...this.fireballs]) {
      f.age += dt;
      const step = f.vel.clone().multiplyScalar(dt);
      const len = step.length();
      this.raycaster.set(f.mesh.position, step.clone().normalize());
      this.raycaster.far = len + 0.3;
      const hits = this.raycaster.intersectObjects(this.destructibles.meshes(), false);
      let at: THREE.Vector3 | null = hits.length ? hits[0].point.clone() : null;
      f.mesh.position.add(step);
      f.traveled += len;
      const gp = f.mesh.position;
      if (!at && gp.y < groundHeight(gp.x, gp.z) + 0.2) at = gp.clone();
      this.sparks.emit({ count: 3, pos: gp, spread: 0.25, color: '#ffb347', color2: '#ff5a1f', size: 0.45, life: 0.45, speed: 0.6, vel: f.vel.clone().multiplyScalar(-0.05) });
      if (at || f.traveled > 160 || f.age > 6) {
        this.scene.remove(f.mesh);
        this.fireballs.splice(this.fireballs.indexOf(f), 1);
        if (at) this.explode(at);
      }
    }
  }

  explode(at: THREE.Vector3, radius = 6.5) {
    this.explosions++;
    this.sfx.explosion();
    this.shake = Math.min(1, this.shake + 0.55);
    this.flash.position.copy(at).add(new THREE.Vector3(0, 1, 0));
    this.flash.intensity = 60;
    this.sparks.emit({ count: 140, pos: at, spread: 0.8, color: '#fff1a8', color2: '#ff6a1a', size: 0.9, life: 0.8, speed: 9, drag: 3 });
    this.sparks.emit({ count: 60, pos: at, spread: 0.5, color: '#ffcf6b', color2: '#ff3d00', size: 0.18, life: 1.6, speed: 12, gravity: 9, drag: 0.6 });
    this.dust.emit({ count: 40, pos: at, spread: 1.5, color: '#5a4d44', color2: '#9a8c7c', size: 2.6, life: 2.4, speed: 2.5, gravity: -0.6, drag: 1.2 });

    const near = [...this.destructibles.pieces.values()].filter((p) => p.dieAt === Infinity && p.mesh.position.distanceTo(at) < radius + p.radius);
    const touched = new Set<number>();
    for (const p of near) {
      if (!this.destructibles.pieces.has(p.id)) continue;
      const d = p.mesh.position.distanceTo(at);
      if (p.frozen) {
        this.shatterPiece(p, at);
        continue;
      }
      touched.add(p.building);
      let parts = [p];
      // Fracture what is close to the blast.
      if (d < 2.6 + p.radius * 0.5 && p.radius > 0.35) {
        const rnd = () => Math.random() * 2 - 1;
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(rnd(), rnd(), rnd()).normalize(), p.mesh.position.clone().lerp(at, 0.3));
        const split = this.destructibles.slicePiece(p, plane, { forceDynamic: true, separate: 1 });
        if (split.length) parts = split;
        else if (!this.destructibles.pieces.has(p.id)) parts = [];
      }
      for (const q of parts) {
        this.destructibles.makeDynamic(q);
        const dir = q.mesh.position.clone().sub(at);
        const dist = Math.max(0.5, dir.length());
        dir.normalize();
        dir.y += 0.6;
        const falloff = Math.max(0, 1 - dist / (radius + q.radius));
        const mass = q.body.mass();
        q.body.applyImpulse({ x: dir.x * 16 * mass * falloff, y: dir.y * 16 * mass * falloff, z: dir.z * 16 * mass * falloff }, true);
        q.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * mass * 3, y: (Math.random() - 0.5) * mass * 3, z: (Math.random() - 0.5) * mass * 3 }, true);
      }
    }
    for (const b of touched) this.destructibles.activateBuilding(b);
  }

  // ---------------------------------------------------------------- frost

  releaseFrost(origin: THREE.Vector3, dir: THREE.Vector3, power: number) {
    const angle = 0.16 + 0.2 * power;
    const range = 30 + 50 * power;
    const wave = new FrostWave(origin, dir.clone().normalize(), range, angle);
    this.scene.add(wave.mesh);
    this.waves.push({ wave, frozen: new Set(), last: 0 });
    this.sfx.frost();
    this.freezes++;
  }

  private updateWaves(dt: number) {
    for (const w of [...this.waves]) {
      const d = w.wave.update(dt);
      const { origin, dir, angle, range } = w.wave;
      const front = w.wave.mesh.position;
      const r = Math.tan(angle) * d;
      for (let i = 0; i < 6; i++) {
        const off = new THREE.Vector3((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2).multiplyScalar(r * 0.7);
        this.sparks.emit({ count: 1, pos: front.clone().add(off), spread: 0.2, color: '#dff6ff', color2: '#7fd0ff', size: 0.25 + d * 0.01, life: 0.7, speed: 0.4, gravity: 0.5 });
      }
      for (const p of this.destructibles.pieces.values()) {
        if (p.frozen || w.frozen.has(p.id) || p.dieAt < Infinity) continue;
        const rel = p.mesh.position.clone().sub(origin);
        const along = rel.dot(dir);
        if (along < w.last - p.radius || along > d + p.radius) continue;
        const off = rel.addScaledVector(dir, -along).length();
        if (off > Math.tan(angle) * Math.max(along, 1) + p.radius) continue;
        w.frozen.add(p.id);
        this.destructibles.freeze(p);
        this.sparks.emit({ count: 6, pos: p.mesh.position, spread: p.radius, color: '#ffffff', color2: '#9fe0ff', size: 0.2, life: 0.8, speed: 0.6 });
      }
      w.last = d;
      if (d > range) {
        this.scene.remove(w.wave.mesh);
        this.waves.splice(this.waves.indexOf(w), 1);
      }
    }
  }

  private shatterPiece(p: Piece, from: THREE.Vector3) {
    const pos = p.mesh.position.clone();
    this.destructibles.shatter(p, from, 7);
    this.shatters++;
    this.sfx.shatter();
    this.sparks.emit({ count: 30, pos, spread: p.radius, color: '#ffffff', color2: '#8fdcff', size: 0.22, life: 0.9, speed: 4, gravity: 6 });
  }

  // ---------------------------------------------------------------- debug

  /** Screen position (CSS px) of a building's centre, for automated tests. */
  buildingScreen(name: string): { x: number; y: number; top: number; bottom: number } | null {
    const def = this.destructibles.buildings.find((b) => b.name === name);
    if (!def) return null;
    const box = new THREE.Box3();
    for (const p of this.destructibles.pieces.values()) if (p.building === def.id) box.expandByObject(p.mesh);
    if (box.isEmpty()) return null;
    const rect = this.canvas.getBoundingClientRect();
    const toPx = (v: THREE.Vector3) => {
      const s = v.clone().project(this.camera);
      return { x: rect.left + ((s.x + 1) / 2) * rect.width, y: rect.top + ((1 - s.y) / 2) * rect.height };
    };
    const c = toPx(box.getCenter(new THREE.Vector3()));
    const top = toPx(new THREE.Vector3((box.min.x + box.max.x) / 2, box.max.y, (box.min.z + box.max.z) / 2));
    const bottom = toPx(new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2));
    return { x: c.x, y: c.y, top: top.y, bottom: bottom.y };
  }

  rendererInfo() {
    const gl = this.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  }
}

export { imageToNdc };

// Game core: scene, loop, spells, and the mapping from gestures (or mouse) to spells.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Destructibles, type Piece } from './destructibles';
import { buildVillage } from './village';
import { buildEnvironment, groundHeight, type Environment } from './environment';
import { CutTrail, FrostWave, makeFireballMesh, Particles, Shockwave, type Fireball } from './effects';
import { PostFX } from './post';
import { loadMaterialTextures, patchHeightFog, sharedUniforms } from './materials';
import { AutoQuality, loadQuality, lower, saveQuality, settingsFor, type Quality, type QualitySettings } from './quality';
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
  private flames = new Particles(900, true, 'puff');
  private smoke = new Particles(700, false, 'puff', 0.8);
  private dust = new Particles(900, false, 'puff', 0.7);
  private mist = new Particles(500, false, 'puff', 0.3);
  private ice = new Particles(900, true, 'star');
  private shockwaves: Shockwave[] = [];
  private post!: PostFX;
  quality: Quality;
  qualitySettings: QualitySettings;
  /** True while the first-run auto pick is still measuring. */
  autoQuality = false;
  private auto = new AutoQuality();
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
    const stored = loadQuality();
    this.quality = stored ?? 'high';
    this.autoQuality = stored === null;
    this.qualitySettings = settingsFor(this.quality, window.devicePixelRatio);
    // MSAA happens in the composer's HDR target, so the canvas itself needs none.
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(this.qualitySettings.pixelRatio);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.03, 1200);
    this.camera.position.copy(this.baseCam);
    this.camera.lookAt(this.lookAt);
    this.scene.add(this.camera);
    this.camera.add(this.hand.group);
  }

  async init() {
    patchHeightFog();
    const base = import.meta.env.BASE_URL;
    // Heavy assets load in the background; the scene works with flat tints and a simple
    // hand until they arrive.
    void loadMaterialTextures(base, this.renderer.capabilities.getMaxAnisotropy() > 4 ? 8 : 4).catch((e) => console.warn('Textures failed to load', e));
    void this.hand.load(`${base}assets/hand-right.glb`);
    await RAPIER.init();
    this.destructibles.initPhysics();
    this.env = buildEnvironment(this.scene);
    this.scene.add(this.destructibles.group, this.sparks.points, this.flames.points, this.smoke.points, this.dust.points, this.mist.points, this.ice.points, this.trail.group, this.flash);
    this.post = new PostFX(this.renderer, this.scene, this.camera, this.qualitySettings);
    if (new URLSearchParams(location.search).has('dof')) void this.post.enableDof(30);
    this.applyQuality();
    this.destructibles.onRemove = (p) => {
      if (p.dieAt === Infinity && p.volume > 0.05) this.dust.emit({ count: 3, pos: p.mesh.position, spread: p.radius, color: '#c9bba3', color2: '#a89a84', size: 1.4, life: 1.6, speed: 0.5, drag: 1, grow: 1.5 });
    };
    buildVillage(this.destructibles);
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.warmUp();
  }

  /** Compiles every shader the spells use up front, so the first cast does not hitch. */
  private warmUp() {
    const tmp: THREE.Object3D[] = [
      makeFireballMesh(),
      new Shockwave(new THREE.Vector3(0, 1, 0)).mesh,
      new FrostWave(new THREE.Vector3(0, 2, 10), new THREE.Vector3(0, 0, -1), 10, 0.3).mesh,
    ];
    for (const o of tmp) {
      o.position.set(0, 3, 10);
      this.scene.add(o);
    }
    this.trail.setPoints([new THREE.Vector3(0, 3, 15), new THREE.Vector3(1, 3, 15)]);
    const frozen = this.destructibles.pieces.values().next().value;
    const keep = frozen?.mesh.material;
    if (frozen) frozen.mesh.material = this.destructibles.frozenMaterial;
    this.renderer.compile(this.scene, this.camera);
    this.post.render(0, 0);
    if (frozen && keep) frozen.mesh.material = keep;
    for (const o of tmp) this.scene.remove(o);
    this.trail.hide();
  }

  resize() {
    const w = this.canvas.clientWidth || window.innerWidth;
    const h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    // After the projection update: GTAO copies the camera projection in setSize.
    this.post?.setSize(w, h, this.renderer.getPixelRatio());
    const px = h * this.renderer.getPixelRatio();
    for (const ps of this.particleSystems()) ps.setScale(px, this.camera.fov);
  }

  private particleSystems() {
    return [this.sparks, this.flames, this.smoke, this.dust, this.mist, this.ice];
  }

  // ---------------------------------------------------------------- quality

  /** Switches quality now. `persist` stores it (a manual choice ends auto-picking). */
  setQuality(q: Quality, persist = true) {
    this.quality = q;
    this.qualitySettings = settingsFor(q, window.devicePixelRatio);
    if (persist) {
      saveQuality(q);
      this.autoQuality = false;
    }
    this.applyQuality();
  }

  private applyQuality() {
    const s = this.qualitySettings;
    this.renderer.setPixelRatio(s.pixelRatio);
    this.post.apply(s);
    this.env.setQuality(s);
    for (const ps of this.particleSystems()) ps.budget = s.particles;
    this.resize();
  }

  /** Starts the first-run measurement (call when play begins). No-op with a stored choice. */
  beginAutoQuality() {
    if (this.autoQuality) this.auto.arm(performance.now());
  }

  private stepAutoQuality(dt: number) {
    if (!this.autoQuality || document.visibilityState !== 'visible') return;
    const now = performance.now();
    const verdict = this.auto.frame(now, dt);
    if (verdict === 'down') {
      const next = lower(this.quality);
      if (next) {
        this.setQuality(next, false);
        this.auto.arm(now);
        if (next !== 'low') return;
      }
      saveQuality(this.quality);
      this.autoQuality = false;
    } else if (verdict === 'ok') {
      saveQuality(this.quality);
      this.autoQuality = false;
    }
  }

  get aoEnabled() {
    return this.post.aoEnabled;
  }
  grassCount() {
    return this.env.grassCount();
  }
  shadowMapSize() {
    return this.env.sun.shadow.mapSize.x;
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
    for (const w of this.waves) {
      this.scene.remove(w.wave.mesh);
      w.wave.dispose();
    }
    this.waves = [];
    for (const sw of this.shockwaves) {
      this.scene.remove(sw.mesh);
      sw.dispose();
    }
    this.shockwaves = [];
    for (const ps of this.particleSystems()) ps.clear();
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

  private frameNo = 0;

  private frame() {
    this.frameNo++;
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
    // Game logic reads mesh poses: put moving pieces back on their real physics pose.
    this.destructibles.snap();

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
        this.ice.emit({ count: 2, pos: p, spread: 0.1, color: '#bfeaff', color2: '#ffffff', intensity: 2.2, size: 0.04 + this.charge * 0.04, life: 0.45, speed: 0.25 });
      }
    }
    this.hand.charge = this.charging === 'hand' ? this.charge : 0;
    this.hand.casting = this.stroke?.source === 'hand' ? 1 : 0;
    this.hand.update(dt);
    this.trail.update(dt);
    for (const ps of this.particleSystems()) ps.update(dt);
    for (const sw of [...this.shockwaves]) {
      if (!sw.update(dt)) {
        this.scene.remove(sw.mesh);
        sw.dispose();
        this.shockwaves.splice(this.shockwaves.indexOf(sw), 1);
      }
    }
    this.flash.intensity = Math.max(0, this.flash.intensity - dt * 220);
    this.env.update(this.time, this.camera);
    sharedUniforms.uTime.value = this.time;
    // Render-only: blend moving pieces between the last two physics steps.
    this.destructibles.interpolate(Math.min(1, this.accumulator * 60));
    this.post.render(dt, this.time);
    this.stepAutoQuality(dt);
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
      this.hand.setLandmarks(img, world, this.camera, this.videoAspect, frame.handedness);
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
  injectHand(image: Vec3[] | null, world: Vec3[] | null, handedness = 'Right') {
    this.injected = image && world ? { image, world, handedness, time: performance.now() } : null;
  }

  // ---------------------------------------------------------------- mouse

  pointerDown(ndc: THREE.Vector2) {
    this.destructibles.snap(); // input arrives between frames, on interpolated poses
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
    this.destructibles.snap();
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
    if (Math.random() < 0.7) this.sparks.emit({ count: 2, pos: this.stroke.world[this.stroke.world.length - 1], spread: 0.03, color: '#ffffff', color2: SPELL_COLORS.cleave, intensity: 3, size: 0.05, life: 0.35, speed: 0.4 });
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
        this.sparks.emit({ count: 16, pos: c, spread: p.radius, color: '#ffffff', color2: SPELL_COLORS.cleave, intensity: 4, size: 0.14, life: 0.55, speed: 3.5, gravity: 4 });
        this.sparks.emit({ count: 8, pos: c, spread: p.radius * 0.6, color: '#ffe6b0', color2: '#ffb36b', intensity: 3, size: 0.06, life: 0.8, speed: 5, gravity: 9, drag: 0.8 });
        this.dust.emit({ count: 5, pos: c, spread: p.radius, color: '#d8ccb4', color2: '#b9ab92', size: 1.2, life: 1.8, speed: 0.8, grow: 2 });
      }
    }
    for (const b2 of touched) this.destructibles.activateBuilding(b2);
    if (touched.size) this.splitApart(plane, touched);
    if (count) {
      this.sfx.crack(Math.min(2, count / 4));
      this.shake = Math.min(0.6, this.shake + 0.15);
      this.post.kick(0.15);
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
    // One light for all fire (lights are never added during play: that recompiles every
    // material). It rides the newest fireball, then flares at the explosion and decays.
    const f0 = this.fireballs[this.fireballs.length - 1];
    if (f0 && this.flash.intensity < 8) {
      this.flash.position.copy(f0.mesh.position);
      this.flash.intensity = 8;
    }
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
      const back = f.vel.clone().multiplyScalar(-0.05);
      this.flames.emit({ count: 3, pos: gp, spread: 0.3, color: '#fff0b0', color2: '#ffb347', endColor: '#c2300a', intensity: 2, size: 0.7, life: 0.32, speed: 0.6, vel: back, grow: 0.8 });
      this.sparks.emit({ count: 2, pos: gp, spread: 0.3, color: '#ffcf6b', color2: '#ff6a1a', intensity: 3.5, size: 0.08, life: 0.7, speed: 1.2, gravity: 2, vel: back });
      if (Math.random() < 0.5) this.smoke.emit({ count: 1, pos: gp, spread: 0.2, color: '#5a5048', color2: '#7a7066', size: 0.6, life: 1.2, speed: 0.3, grow: 2.5, gravity: -0.5 });
      if (at || f.traveled > 160 || f.age > 6) {
        this.scene.remove(f.mesh);
        f.mesh.traverse((o) => {
          const m = o as THREE.Mesh;
          m.geometry?.dispose();
          (m.material as THREE.Material | undefined)?.dispose();
        });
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
    this.flash.intensity = 30;
    this.post.kick(0.4);
    this.post.flashColor(0.07, 0.04, 0.01);
    // Fire burst, hot core, embers, smoke column, ground shockwave.
    this.flames.emit({ count: 30, pos: at, spread: 1.2, color: '#ffc867', color2: '#ff7a22', endColor: '#5a1204', intensity: 1.25, size: 1.5, life: 0.65, speed: 6.5, drag: 3.5, grow: 1.4 });
    this.sparks.emit({ count: 50, pos: at, spread: 0.6, color: '#ffe08a', color2: '#ff6a1a', intensity: 1.8, size: 0.3, life: 0.4, speed: 10, drag: 4 });
    this.sparks.emit({ count: 70, pos: at, spread: 0.5, color: '#ffcf6b', color2: '#ff3d00', intensity: 3, size: 0.1, life: 1.8, speed: 13, gravity: 9, drag: 0.6 });
    this.smoke.emit({ count: 20, pos: at.clone().add(new THREE.Vector3(0, 0.6, 0)), spread: 1.6, color: '#3a332e', color2: '#6d645b', size: 2.4, life: 3.2, speed: 2.2, gravity: -0.9, drag: 1.4, grow: 2.6 });
    this.dust.emit({ count: 20, pos: at, spread: 2.2, color: '#9a8c7c', color2: '#c4b59c', size: 1.8, life: 2.0, speed: 3.5, gravity: 1.5, drag: 1.8, grow: 1.8 });
    const sw = new Shockwave(new THREE.Vector3(at.x, Math.max(at.y - 0.5, groundHeight(at.x, at.z)), at.z), radius * 1.5);
    this.shockwaves.push(sw);
    this.scene.add(sw.mesh);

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
      // Nothing right in front of the eye: puffs there would fill the screen.
      for (let i = 0; i < (d > 4 ? 4 : 0); i++) {
        const off = new THREE.Vector3((Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2, (Math.random() - 0.5) * 2).multiplyScalar(r * 0.7);
        this.ice.emit({ count: 1, pos: front.clone().add(off), spread: 0.2, color: '#dff6ff', color2: '#7fd0ff', intensity: 1.6, size: 0.26 + d * 0.01, life: 0.8, speed: 0.4, gravity: 0.5 });
      }
      if (d > 12 && Math.random() < 0.6) this.mist.emit({ count: 2, pos: front, spread: r, color: '#d8f0ff', color2: '#a9d8f5', size: 1.0 + d * 0.03, life: 1.6, speed: 0.5, grow: 1.6, drag: 2 });
      for (const p of this.destructibles.pieces.values()) {
        if (p.frozen || w.frozen.has(p.id) || p.dieAt < Infinity) continue;
        const rel = p.mesh.position.clone().sub(origin);
        const along = rel.dot(dir);
        if (along < w.last - p.radius || along > d + p.radius) continue;
        const off = rel.addScaledVector(dir, -along).length();
        if (off > Math.tan(angle) * Math.max(along, 1) + p.radius) continue;
        w.frozen.add(p.id);
        this.destructibles.freeze(p);
        this.ice.emit({ count: 5, pos: p.mesh.position, spread: p.radius, color: '#ffffff', color2: '#9fe0ff', intensity: 3, size: 0.22, life: 1.0, speed: 0.6 });
        if (Math.random() < 0.3) this.mist.emit({ count: 1, pos: p.mesh.position, spread: p.radius, color: '#e6f6ff', size: p.radius * 2, life: 2.2, speed: 0.2, grow: 1.2 });
      }
      w.last = d;
      if (d > range) {
        this.scene.remove(w.wave.mesh);
        w.wave.dispose();
        this.waves.splice(this.waves.indexOf(w), 1);
      }
    }
  }

  private shatterFxFrame = -1;
  private shatterFxCount = 0;

  private shatterPiece(p: Piece, from: THREE.Vector3) {
    const pos = p.mesh.position.clone();
    this.destructibles.shatter(p, from, 7);
    this.shatters++;
    // One blast can shatter dozens of frozen pieces in a frame; full effects for the first
    // few only, or the overlapping glints and mist white out the screen.
    if (this.shatterFxFrame !== this.frameNo) {
      this.shatterFxFrame = this.frameNo;
      this.shatterFxCount = 0;
    }
    if (++this.shatterFxCount > 6) {
      if (Math.random() < 0.25) this.ice.emit({ count: 3, pos, spread: p.radius, color: '#ffffff', color2: '#cfefff', intensity: 3, size: 0.25, life: 0.6, speed: 2, gravity: 2 });
      return;
    }
    this.sfx.shatter();
    this.sparks.emit({ count: 26, pos, spread: p.radius, color: '#ffffff', color2: '#8fdcff', intensity: 3, size: 0.16, life: 0.9, speed: 4.5, gravity: 7 });
    this.ice.emit({ count: 10, pos, spread: p.radius * 1.4, color: '#ffffff', color2: '#cfefff', intensity: 3, size: 0.3, life: 0.7, speed: 2.5, gravity: 2 });
    this.mist.emit({ count: 3, pos, spread: p.radius, color: '#e6f6ff', size: p.radius * 2.2, life: 1.8, speed: 0.6, grow: 1.6 });
    this.post.kick(0.22);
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

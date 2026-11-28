// Game core: scene, loop, spells, and the mapping from gestures (or mouse) to spells.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Destructibles, type Piece } from './destructibles';
import { buildVillage } from './village';
import { buildEnvironment, groundHeight, type Environment } from './environment';
import { Particles } from './effects';
import { createSpells, DwellSelector, type Aim, type Spell, type SpellContext, type SpellId, type SpellTarget } from './spells';
import { clearBlasts, updateBlasts } from './spells/explosion';
import { PostFX } from './post';
import { loadMaterialTextures, patchHeightFog, sharedUniforms } from './materials';
import { AutoQuality, loadQuality, lower, saveQuality, settingsFor, type Quality, type QualitySettings } from './quality';
import { Hand3D, imageToNdc } from './hand3d';
import { Sfx } from './audio';
import { GestureRecognizer, PushDetector, type RecognizerState, type Vec3 } from '../tracking/gestures';
import { OneEuroPoints } from '../tracking/oneEuro';
import type { HandFrame } from '../tracking/tracker';


export interface GameEvents {
  onSpell(s: SpellId): void;
  onGesture(state: RecognizerState, action: string): void;
  onDwell(spell: SpellId | null, progress: number): void;
  onCharge(level: number): void;
}

export class Game implements SpellContext {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly destructibles = new Destructibles();
  readonly sfx = new Sfx();
  readonly hand = new Hand3D();
  private env!: Environment;
  readonly fx = {
    sparks: new Particles(3000, true),
    flames: new Particles(900, true, 'puff'),
    smoke: new Particles(700, false, 'puff', 0.8),
    dust: new Particles(900, false, 'puff', 0.7),
    mist: new Particles(500, false, 'puff', 0.3),
    ice: new Particles(900, true, 'star'),
    leaves: new Particles(600, false, 'glow'),
    dark: new Particles(900, false, 'glow'),
  };
  readonly spells: Spell[] = createSpells();
  post!: PostFX;
  // SpellContext parts that later phases fill in.
  monsters: SpellTarget[] = [];
  debris = { spawn() {}, forEach() {} };
  grass = { burn() {}, freeze() {}, grow() {} };
  player = { pos: new THREE.Vector3(0, 3.1, 24), heal() {}, hurt() {} };
  /** Counters for the HUD and the tests. */
  stats: Record<string, number> = { slices: 0, cuts: 0, explosions: 0, freezes: 0, shatters: 0, fireballs: 0, casts: 0 };
  quality: Quality;
  qualitySettings: QualitySettings;
  /** True while the first-run auto pick is still measuring. */
  autoQuality = false;
  private auto = new AutoQuality();
  readonly flash = new THREE.PointLight('#ffaa55', 0, 30, 1.6);
  private strokeSource: 'hand' | 'mouse' | null = null;
  private selector = new DwellSelector();
  private raycaster = new THREE.Raycaster();
  private timer = new THREE.Timer();
  time = 0;
  private accumulator = 0;
  private shake = 0;
  private yaw = 0;
  private yawInput = 0;
  private baseCam = new THREE.Vector3(0, 3.1, 24);
  private lookAt = new THREE.Vector3(0, 3.2, -8);

  spell: SpellId = 'cleave';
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
  gesture: RecognizerState | null = null;
  action = '';
  videoAspect = 4 / 3;
  /** Injected synthetic hand (debug/test hook); overrides the tracker. */
  injected: HandFrame | null = null;
  handSource: (() => HandFrame | null) | null = null;

  // stats
  fps = 0;
  private frameTimes: number[] = [];
  cpuMs = 0;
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
    this.scene.add(this.destructibles.group, ...this.particleSystems().map((p) => p.points), this.flash);
    this.post = new PostFX(this.renderer, this.scene, this.camera, this.qualitySettings);
    if (new URLSearchParams(location.search).has('dof')) void this.post.enableDof(30);
    this.applyQuality();
    this.destructibles.onRemove = (p) => {
      if (p.dieAt === Infinity && p.volume > 0.05) this.fx.dust.emit({ count: 3, pos: p.mesh.position, spread: p.radius, color: '#c9bba3', color2: '#a89a84', size: 1.4, life: 1.6, speed: 0.5, drag: 1, grow: 1.5 });
    };
    buildVillage(this.destructibles);
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.warmUp();
  }

  /** Compiles every shader the spells use up front, so the first cast does not hitch. */
  private warmUp() {
    const tmp: THREE.Object3D[] = this.spells.flatMap((sp) => sp.warmUp?.(this) ?? []);
    for (const o of tmp) {
      o.position.set(0, 3, 10);
      this.scene.add(o);
    }
    const frozen = this.destructibles.pieces.values().next().value;
    const keep = frozen?.mesh.material;
    if (frozen) frozen.mesh.material = this.destructibles.frozenMaterial;
    this.renderer.compile(this.scene, this.camera);
    this.post.render(0, 0);
    if (frozen && keep) frozen.mesh.material = keep;
    for (const o of tmp) this.scene.remove(o);
    for (const sp of this.spells) sp.reset(this);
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
    return Object.values(this.fx);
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

  get current(): Spell {
    return this.spells.find((sp) => sp.id === this.spell) ?? this.spells[0];
  }

  setSpell(s: SpellId) {
    if (s === this.spell || !this.spells.some((sp) => sp.id === s)) return;
    this.cancelStroke();
    this.spell = s;
    this.charge = 0;
    this.charging = null;
    this.hand.spellColor.set(this.current.color);
    this.events.onSpell(s);
    this.events.onCharge(0);
    this.sfx.select();
  }

  announceSpell() {
    this.hand.spellColor.set(this.current.color);
    this.events.onSpell(this.spell);
  }

  reset() {
    this.destructibles.clear();
    buildVillage(this.destructibles);
    this.cancelStroke();
    for (const sp of this.spells) sp.reset(this);
    clearBlasts(this);
    for (const ps of this.particleSystems()) ps.clear();
    for (const k of Object.keys(this.stats)) this.stats[k] = 0;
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

  frameNo = 0;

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

    for (const sp of this.spells) sp.update(this, dt);
    updateBlasts(this, dt);
    if (this.charging) {
      const before = this.charge;
      this.charge = Math.min(1, this.charge + dt / (this.current.chargeTime ?? 1.1));
      if (Math.floor(before * 4) !== Math.floor(this.charge * 4) && this.charge < 1) this.sfx.freezeCharge();
      this.events.onCharge(this.charge);
      if (Math.random() < 0.5) {
        const p = this.charging === 'hand' ? this.hand.palmPoint().applyMatrix4(this.camera.matrixWorld) : this.camera.position.clone().add(this.rayDir(new THREE.Vector2(0.35, -0.45)).multiplyScalar(1.2));
        this.fx.ice.emit({ count: 2, pos: p, spread: 0.1, color: this.current.color, color2: '#ffffff', intensity: 2.2, size: 0.04 + this.charge * 0.04, life: 0.45, speed: 0.25 });
      }
    }
    this.hand.charge = this.charging === 'hand' ? this.charge : 0;
    this.hand.casting = this.strokeSource === 'hand' ? 1 : 0;
    this.hand.update(dt);
    for (const ps of this.particleSystems()) ps.update(dt);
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

  private stopCharge() {
    this.charging = null;
    this.charge = 0;
    this.events.onCharge(0);
  }

  private applyGesture(s: RecognizerState, img: Vec3[] | null, now: number) {
    const label = s.label;
    const spell = this.current;

    if (label === 'none') {
      // Hand gone past the grace period: drop whatever was in progress.
      if (this.strokeSource === 'hand') this.cancelStroke();
      if (this.charging === 'hand') this.stopCharge();
      this.hand.showBlade(false);
      this.action = '';
      this.events.onDwell(null, 0);
      return;
    }
    if (s.lost) return; // inside the grace period: hold state, do nothing new

    // Spell selection by dwell (never in the middle of a cast).
    const busy = this.charging !== null || this.strokeSource !== null;
    const dwell = this.selector.update(label, s.heldMs, s.changed, this.spell, busy, this.spells.map((sp) => sp.id));
    if (dwell.select) this.setSpell(dwell.select);
    this.events.onDwell(dwell.target, dwell.progress);

    const openish = label === 'open' || label === 'side' || label === 'down';
    this.hand.showBlade(spell.style === 'stroke' && (label === 'point' || label === 'pinch'));
    if (spell.style === 'stroke') {
      if (label === 'point' && s.changed) this.sfx.blade();
      if (label === 'pinch') {
        const ndc = this.handPinchNdc();
        if (this.strokeSource !== 'hand') {
          this.strokeSource = 'hand';
          spell.strokeBegin?.(this, ndc);
        } else spell.strokeMove?.(this, ndc);
        this.action = 'Drawing the cut';
      } else if (this.strokeSource === 'hand') {
        this.strokeSource = null;
        spell.strokeEnd?.(this);
      } else this.action = label === 'point' ? spell.hint.hand : label === 'open' ? spell.hint.ready : '';
    } else if (spell.style === 'instant') {
      // An open palm pushed toward the screen.
      const isOpen = label === 'open';
      const size = img ? Math.hypot((img[9].x - img[0].x) * this.videoAspect, img[9].y - img[0].y) : 0;
      if (this.push.update(isOpen, size, now)) {
        this.castNow(this.handAim(), 1);
        this.action = `${spell.name}!`;
      } else this.action = isOpen ? spell.hint.hand : spell.hint.ready;
    } else {
      // A fist charges, opening the hand releases.
      if (label === 'fist') {
        if (this.charging !== 'hand') {
          this.charging = 'hand';
          this.charge = 0;
        }
        this.action = `Charging ${spell.name.toLowerCase()}`;
      } else if (this.charging === 'hand') {
        if (openish && this.charge > 0.2) {
          this.castNow(this.handAim(), this.charge);
          this.action = `${spell.name}!`;
        }
        // 'unknown' is the hand half way between fist and open: keep the charge.
        if (label !== 'unknown') this.stopCharge();
      } else this.action = spell.hint.ready;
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

  // ---------------------------------------------------------------- aim + cast

  rayDir(ndc: THREE.Vector2) {
    return new THREE.Vector3(ndc.x, ndc.y, 0.5).unproject(this.camera).sub(this.camera.position).normalize();
  }

  /** Builds the aim for a cast: where the ray from the eye through `ndc` lands. */
  aimFrom(ndc: THREE.Vector2, origin: THREE.Vector3): Aim {
    const eye = this.camera.position.clone();
    const dir = this.rayDir(ndc);
    this.raycaster.set(eye, dir);
    this.raycaster.far = 260;
    const hits = this.raycaster.intersectObjects(this.destructibles.meshes(), false);
    let dist = hits.length ? hits[0].distance : 260;
    // March the terrain.
    for (let t = 1; t < dist; t += Math.max(0.5, t * 0.04)) {
      const x = eye.x + dir.x * t, y = eye.y + dir.y * t, z = eye.z + dir.z * t;
      if (y < this.groundHeight(x, z)) {
        dist = t;
        break;
      }
    }
    const point = eye.clone().addScaledVector(dir, dist);
    const ground = new THREE.Vector3(point.x, this.groundHeight(point.x, point.z), point.z);
    return { eye, dir, origin, point, ground };
  }

  private handAim(): Aim {
    const pc = this.hand.palmPoint().project(this.camera);
    return this.aimFrom(new THREE.Vector2(pc.x, pc.y), this.hand.palmPoint().applyMatrix4(this.camera.matrixWorld));
  }

  private mouseAim(ndc: THREE.Vector2): Aim {
    return this.aimFrom(ndc, this.camera.position.clone().add(this.rayDir(new THREE.Vector2(0.45, -0.55)).multiplyScalar(1.0)));
  }

  private castNow(aim: Aim, power: number) {
    this.destructibles.snap();
    this.current.cast?.(this, aim, power);
    this.stats.casts++;
  }

  private cancelStroke() {
    this.strokeSource = null;
    this.current.strokeCancel?.(this);
  }

  // ---------------------------------------------------------------- mouse

  pointerDown(ndc: THREE.Vector2) {
    this.destructibles.snap(); // input arrives between frames, on interpolated poses
    this.sfx.unlock();
    const spell = this.current;
    if (spell.style === 'stroke') {
      this.strokeSource = 'mouse';
      spell.strokeBegin?.(this, ndc);
    } else if (spell.style === 'instant') this.castNow(this.mouseAim(ndc), 1);
    else {
      this.charging = 'mouse';
      this.charge = 0;
    }
  }

  pointerMove(ndc: THREE.Vector2) {
    if (this.strokeSource === 'mouse') this.current.strokeMove?.(this, ndc);
  }

  pointerUp(ndc: THREE.Vector2) {
    this.destructibles.snap();
    if (this.strokeSource === 'mouse') {
      this.strokeSource = null;
      this.current.strokeEnd?.(this);
    }
    if (this.charging === 'mouse') {
      this.castNow(this.mouseAim(ndc), Math.max(0.35, this.charge));
      this.stopCharge();
    }
  }

  // ---------------------------------------------------------------- shared spell helpers

  addShake(amount: number) {
    this.shake = Math.min(1, this.shake + amount);
  }

  groundHeight(x: number, z: number) {
    return groundHeight(x, z);
  }

  private shatterFxFrame = -1;
  private shatterFxCount = 0;

  shatterPiece(p: Piece, from: THREE.Vector3) {
    const pos = p.mesh.position.clone();
    this.destructibles.shatter(p, from, 7);
    this.stats.shatters++;
    // One blast can shatter dozens of frozen pieces in a frame; full effects for the first
    // few only, or the overlapping glints and mist white out the screen.
    if (this.shatterFxFrame !== this.frameNo) {
      this.shatterFxFrame = this.frameNo;
      this.shatterFxCount = 0;
    }
    const { sparks, ice, mist } = this.fx;
    if (++this.shatterFxCount > 6) {
      if (Math.random() < 0.25) ice.emit({ count: 3, pos, spread: p.radius, color: '#ffffff', color2: '#cfefff', intensity: 3, size: 0.25, life: 0.6, speed: 2, gravity: 2 });
      return;
    }
    this.sfx.shatter();
    sparks.emit({ count: 26, pos, spread: p.radius, color: '#ffffff', color2: '#8fdcff', intensity: 3, size: 0.16, life: 0.9, speed: 4.5, gravity: 7 });
    ice.emit({ count: 10, pos, spread: p.radius * 1.4, color: '#ffffff', color2: '#cfefff', intensity: 3, size: 0.3, life: 0.7, speed: 2.5, gravity: 2 });
    mist.emit({ count: 3, pos, spread: p.radius, color: '#e6f6ff', size: p.radius * 2.2, life: 1.8, speed: 0.6, grow: 1.6 });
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

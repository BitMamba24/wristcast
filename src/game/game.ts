// Game core: scene, loop, the player in the open world, aiming, and the mapping from
// gestures (or mouse and keys) to spells. Spells live in ./spells, monsters in ./monsters.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Destructibles } from './destructibles';
import { buildVillage } from './village';
import { buildEnvironment, type Environment } from './environment';
import { Particles } from './effects';
import { VolumeFx } from './volume';
import { Bolts } from './bolts';
import { FireLights } from './lights';
import { GrassFires } from './fires';
import { MoodMixer, shakeAt, type MoodId } from './reaction';
import { SUN_DIR } from './environment';
import { Sunfall, aimsAtSun } from './spells/sunfall';
import { createSpells, DwellSelector, type Aim, type Spell, type SpellContext, type SpellId, type SpellTarget } from './spells';
import { clearBlasts, updateBlasts } from './spells/explosion';
import type { GatheringStar } from './spells/star';
import { PostFX } from './post';
import { inkUniforms, patchToon, setWorldInk } from './toon';
import { LAYER, loadMaterialTextures, patchHeightFog, sharedUniforms } from './materials';
import { AutoQuality, loadQuality, lower, saveQuality, settingsFor, type Quality, type QualitySettings } from './quality';
import { Hand3D } from './hand3d';
import { Staff } from './staff';
import { Caster } from './caster';
import { boomCamera, CAST_VIEW } from './castView';
import { Sfx, type LoopHandle } from './audio';
import { Player, type MoveInput } from './player';
import { LAND_DUST, LAND_SHAKE, landImpact } from './movement';
import { MoveKeys } from './moveKeys';
import { HandLag, loadReducedMotion, prefersReducedMotion, saveReducedMotion, shakeNoise, Trauma, VIEW, ViewMotion, type ViewFrame } from './viewMotion';
import { Debris, DEBRIS_MAX } from './debris';
import { Shards } from './shards';
import { HitStop, ImpactFrame, ZoomPunch } from './juice';
import { chargeEase } from './anim';
import { TREE_KINDS, treeParts, type TreeParts } from './scenery';
import { Monster, Monsters, type MonsterDeps } from './monsters';
import type { MonsterKind } from './monsterAI';
import { AimSmoother, anglesToward, applyLook, clampPitch, handEdgeTurn, forward, handAimNdc, handScreenNdc, marchHeight, rayFromNdc, wrapAngle } from './aim';
import { GRID, lakeDistance, rapierHeights, riverDistance, smooth, WORLD_SIZE } from './world/heightmap';
import { GestureRecognizer, handsRaised, handsStacked, handsTogether, PushDetector, type RecognizerState, type Vec3 } from '../tracking/gestures';
import { toImageSpace } from '../tracking/synth';
import { bareHands, spellHandPoses } from './handPoses';
import { imageToNdc } from './aim';
import { palmCenter } from './hand3d';
import { HandsMidpoint, palmScale, STAR_HOLD_LINE, STAR_RAISE_LINE, StarRelease, TwoHandPush } from '../tracking/twoHands';
import { SkyRendSwipe, SWIPE_GAP_MS, type SkyRendStroke } from '../tracking/skyRendSwipe';
import { HAND_FILTER, OneEuroPoints } from '../tracking/oneEuro';
import { castCurve, castDuration, castImpactTime, CAST } from './anim';
import type { HandFrame } from '../tracking/tracker';

const BASE_FOV = 62;

const NO_KEYS: MoveInput = { forward: 0, right: 0, sprint: false, jump: false, turn: 0 };

export interface GameEvents {
  onSpell(s: SpellId): void;
  onGesture(state: RecognizerState, action: string): void;
  onDwell(spell: SpellId | null, progress: number): void;
  onCharge(level: number): void;
  /** Short messages for the middle of the screen (waves, death, respawn). */
  onMessage(text: string, ms: number): void;
  /** A spell hurt the giant: `amount` of health, `lethal` when it killed it, `at` its body (world). Heavy hits and kills only. */
  onHit?(amount: number, lethal: boolean, at: THREE.Vector3): void;
  /** The player dashed; the next dash is ready in `readyIn` seconds. */
  onDash?(readyIn: number): void;
}

/** A glowing ring on the ground that hugs the terrain: where an area spell will land. */
class GroundMarker {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private N = 72;
  private show = 0;
  constructor() {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((this.N + 1) * 6), 3).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array((this.N + 1) * 4);
    const idx: number[] = [];
    for (let i = 0; i <= this.N; i++) {
      uv.set([i / this.N, 0, i / this.N, 1], i * 4);
      if (i < this.N) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
      polygonOffset: true, polygonOffsetFactor: -6,
      uniforms: { uColor: { value: new THREE.Color() }, uTime: { value: 0 }, uFade: { value: 0 }, uCharge: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uTime, uFade, uCharge; varying vec2 vUv;
        void main() {
          float rim = smoothstep(0.55, 1.0, vUv.y) * smoothstep(1.0, 0.9, vUv.y);
          float dash = 0.55 + 0.45 * step(0.5, fract(vUv.x * 24.0 - uTime * 0.4));
          float inner = smoothstep(0.0, 1.0, vUv.y) * 0.12;
          gl_FragColor = vec4(uColor * (1.2 + uCharge * 2.0), (rim * dash + inner) * uFade);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }
  update(dt: number, time: number, at: THREE.Vector3 | null, radius: number, color: string, charge: number, height: (x: number, z: number) => number) {
    this.show += ((at ? 1 : 0) - this.show) * Math.min(1, dt * 12);
    this.mesh.visible = this.show > 0.02;
    if (!at || !this.mesh.visible) return;
    const pos = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const inner = radius * 0.72;
    for (let i = 0; i <= this.N; i++) {
      const a = (i / this.N) * Math.PI * 2;
      const c = Math.cos(a), s = Math.sin(a);
      const x0 = at.x + c * inner, z0 = at.z + s * inner, x1 = at.x + c * radius, z1 = at.z + s * radius;
      pos.setXYZ(i * 2, x0, height(x0, z0) + 0.12, z0);
      pos.setXYZ(i * 2 + 1, x1, height(x1, z1) + 0.12, z1);
    }
    pos.needsUpdate = true;
    const u = this.mat.uniforms;
    (u.uColor.value as THREE.Color).set(color);
    u.uTime.value = time;
    u.uFade.value = this.show * 0.8;
    u.uCharge.value = charge;
  }
}

const STAT_KEYS = ['explosions', 'fireballs', 'casts', 'meteors', 'singularities', 'tornadoes', 'vortexes', 'storms', 'sunlances', 'stars', 'skyrends', 'eclipses', 'sunsTaken', 'sunsThrown', 'sunbursts', 'consumed', 'kills', 'kills_golem', 'damageDealt', 'damageTaken', 'treesFelled', 'trampled', 'hitStops', 'impactFrames', 'pushes', 'pushBlocks', 'pushTrees'];

export class Game implements SpellContext {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly destructibles = new Destructibles();
  readonly sfx = new Sfx();
  readonly hand = new Hand3D();
  /** The other hand: drawn for the two-hand spells. */
  readonly hand2 = new Hand3D();
  readonly staff = new Staff();
  /** The caster seen from outside, while Almighty Push holds the view behind and above them (see castView.ts). */
  readonly caster = new Caster();
  env!: Environment;
  readonly fx = {
    sparks: new Particles(3600, true),
    flames: new Particles(1400, true, 'puff'),
    smoke: new Particles(800, false, 'puff', 0.8),
    dust: new Particles(900, false, 'puff', 0.7),
    mist: new Particles(500, false, 'puff', 0.3),
    ice: new Particles(1000, true, 'star'),
    leaves: new Particles(700, true, 'glow'),
    dark: new Particles(700, false, 'glow', 0.85),
  };
  readonly vol = new VolumeFx(1500);
  readonly bolts = new Bolts();
  readonly fireLights = new FireLights();
  readonly fires = new GrassFires();
  readonly moods = new MoodMixer();
  readonly spells: Spell[] = createSpells();
  readonly sunfall = this.spells.find((sp): sp is Sunfall => sp instanceof Sunfall)!;
  sunTaken = 0;
  private pointingAtSunSince = -1;
  private lastSunLock = -Infinity;
  post!: PostFX;
  player!: Player;
  monsterMgr!: Monsters;
  debris!: Debris;
  shards!: Shards;
  grass = {
    burn: (x: number, z: number, r: number, amount?: number) => {
      this.env.grassState.burn(x, z, r, amount);
      // Fresh, strong burns catch fire; the flames follow the heat in the grass map.
      if ((amount ?? 1) > 0.5 && r >= 1.2) this.fires.note(x, z, r);
    },
    scour: (x: number, z: number, r: number) => this.env.grassState.scour(x, z, r),
  };
  /** Counters for the HUD and the tests. */
  stats: Record<string, number> = Object.fromEntries(STAT_KEYS.map((k) => [k, 0]));
  quality: Quality;
  qualitySettings: QualitySettings;
  /** True while the first-run auto pick is still measuring. */
  autoQuality = false;
  private webcam = false;
  private auto = new AutoQuality();
  readonly flash = new THREE.PointLight('#ffaa55', 0, 30, 1.6);
  private marker = new GroundMarker();
  private selector = new DwellSelector();
  private swipe = new SkyRendSwipe();
  get skyRendSwipe() {
    return this.swipe.preview;
  }
  private timer = new THREE.Timer();
  time = 0;
  private accumulator = 0;
  /** Camera shake: knocks add up as trauma, the shake is its square (see viewMotion.ts). */
  private trauma = new Trauma();
  private shakeN = { x: 0, y: 0, r: 0 };
  /** Head bob, roll, the sprint's wider view and the landing dip: for the picture only, never the aim. */
  private view = new ViewMotion();
  private viewFrame: ViewFrame = { speed: 0, grounded: true, strafe: 0, turn: 0, stride: 0, dashing: false, reduced: false, level: false };
  /** How the staff and the posed hands trail a fast turn, a jump and a landing. */
  private handLag = new HandLag();
  private staffRig = new THREE.Group();
  /**
   * For players that motion makes ill: no head bob, no roll, no widening of the view at a
   * sprint or a dash, and much less dip and shake. Follows the browser's
   * prefers-reduced-motion until the player chooses (setReducedMotion).
   */
  reducedMotion = loadReducedMotion() ?? prefersReducedMotion();

  /** How the game is being played: 'camera' = webcam hand, 'mouse' = mouse and keys. */
  mode: 'none' | 'camera' | 'mouse' = 'none';
  /** Mouse look is engaged (pointer locked, or free look where locking is unavailable). */
  looking = false;
  /** The movement keys. The page writes them; a tap of the sprint key and a held jump are read from when they change (moveKeys.ts). */
  readonly input = new MoveKeys();
  /** Where the reticle is on screen (NDC). The crosshair with the mouse, the hand with the webcam. */
  readonly aimNdc = new THREE.Vector2();
  aim: Aim = { eye: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, -1), origin: new THREE.Vector3(), point: new THREE.Vector3(), ground: new THREE.Vector3() };
  /** Monster under the reticle, if any (the reticle lights up). */
  aimTarget: Monster | null = null;
  private aimSmooth = new AimSmoother();
  private handAiming = false;
  /** Where the palm is in the webcam picture (0..1, not mirrored). */
  private palmImage = { x: 0.5, y: 0.5 };
  /** How hard the hand at the edge of the picture is turning the view, -1..1 each way (for the edge markers). */
  readonly edgeTurn = { x: 0, y: 0 };
  /** True while a hand is steering the aim (webcam play). */
  get handSteering() {
    return this.handAiming;
  }
  private lastYaw = 0;
  private lastPitch = 0;
  /** How fast the view turns and tips (rad/s), from every source: keys, mouse, the hand at the edge. */
  private turnRate = 0;
  private tiltRate = 0;
  private deadTilt = 0;
  /** Review shots only: raises the eye this many metres. */
  eyeLift = 0;

  spell: SpellId = 'fireball';
  private charge = 0;
  private charging: 'hand' | 'mouse' | null = null;
  /** The hand charge was started by two hands held together (not by a fist). */
  private chargeByTwo = false;
  private castInCharge = false;
  handsTogether = false;
  /** The wrists are together with one hand above the other (the Sunlance pose). */
  handsStacked = false;
  /** Both hands are held up high (webcam). */
  handsRaised = false;
  /** A second hand is in the webcam picture. */
  secondHand = false;
  private secondSeenAt = -9;
  // Spirit Bomb with the webcam: the point between the two palms, the two-hand push, and
  // the rules for starting, throwing and letting go.
  private mid = new HandsMidpoint();
  private push2 = new TwoHandPush();
  private starRelease = new StarRelease();
  private starPushed = false;
  private pushFrameTime = -1;
  private pushesSeen = 0;
  private starRaised = false;
  private midNdc: THREE.Vector2 | null = null;
  /**
   * Where the middle between the two tracked palms is on screen (NDC, smoothed), while the
   * Spirit Bomb is being gathered with both hands. Null with the mouse and for other spells.
   */
  get handsMid(): THREE.Vector2 | null {
    return this.charging === 'hand' && this.spell === 'star' ? this.midNdc : null;
  }
  private twoOkAt = -9;
  private lastTwoNote = -9;
  /** 0..1: the bare hands are out and the staff is put away. */
  bare = 0;
  /** Seconds since the last bare-hand cast (the thrust of the hands follows castCurve). */
  private castAge = 99;
  /** How far into the thrust the hands are: below 0 pulling back, above 1 overshooting. */
  private thrust = 0;
  readonly palms: THREE.Vector3[] = [];
  private fovPunch = 0;
  /** The punctuation of a big hit: the world's clock stops, the picture flashes to ink. */
  readonly hitStop = new HitStop();
  readonly impactFrame = new ImpactFrame();
  private zoom = new ZoomPunch();
  private speedLines = 0;
  private chargeDust = 0;
  private chargeSound: LoopHandle | null = null;

  // hand pipeline
  private recognizer = new GestureRecognizer();
  private push = new PushDetector();
  private imgFilter = new OneEuroPoints(21, HAND_FILTER.image[0], HAND_FILTER.image[1]);
  private worldFilter = new OneEuroPoints(21, HAND_FILTER.world[0], HAND_FILTER.world[1]);
  // Gestures, the palm push and the aim read a steadier copy of the hand than the one that
  // is drawn: a quick filter keeps the drawn hand on the real one, but lets through wobble
  // that would make a held gesture flicker.
  private imgSteady = new OneEuroPoints(21, HAND_FILTER.steady[0], HAND_FILTER.steady[1]);
  private worldSteady = new OneEuroPoints(21, HAND_FILTER.steady[0], HAND_FILTER.steady[1]);
  private img2Filter = new OneEuroPoints(21, HAND_FILTER.image[0], HAND_FILTER.image[1]);
  private world2Filter = new OneEuroPoints(21, HAND_FILTER.world[0], HAND_FILTER.world[1]);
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
  /** Smoothed milliseconds per frame spent in physics, and in the render call. */
  physMs = 0;
  renderMs = 0;
  errors: string[] = [];
  frameNo = 0;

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
    // Tone mapping happens in the final post pass (see post.ts).
    this.renderer.toneMapping = THREE.NoToneMapping;
    // Count draw calls over the whole frame (every pass), for the tests and the report.
    this.renderer.info.autoReset = false;
    this.camera = new THREE.PerspectiveCamera(BASE_FOV, 1, 0.03, 1600);
    this.camera.rotation.order = 'YXZ';
    this.scene.add(this.camera);
    // The staff hangs from a small rig so it can trail the view (the hands are placed in
    // camera space by the spells, so they stay on the camera itself).
    this.staffRig.add(this.staff.group);
    this.camera.add(this.hand.group, this.hand2.group, this.staffRig);
  }

  get monsters(): SpellTarget[] {
    return this.monsterMgr.list;
  }

  async init() {
    patchHeightFog();
    patchToon();
    const base = import.meta.env.BASE_URL;
    // Heavy assets load in the background; the scene works with flat tints and a simple
    // hand until they arrive.
    void loadMaterialTextures(base, this.renderer.capabilities.getMaxAnisotropy() > 4 ? 8 : 4).catch((e) => console.warn('Textures failed to load', e));
    void this.hand.load(`${base}assets/hand-right.glb`);
    void this.hand2.load(`${base}assets/hand-right.glb`);
    await RAPIER.init();
    this.destructibles.initPhysics();
    this.env = buildEnvironment(this.scene, this.renderer);
    this.destructibles.addTerrain(rapierHeights(this.env.world), GRID - 1, WORLD_SIZE, this.env.obstacles);
    this.debris = new Debris(this.destructibles.world);
    this.shards = new Shards(this.destructibles.world);
    this.debris.also = (cb) => this.shards.forEach(cb);
    this.scene.add(this.shards.group);
    this.player = new Player(this.destructibles.world, (x, z) => this.env.world.height(x, z));
    this.scene.add(this.destructibles.group, this.destructibles.baked, this.debris.mesh, ...this.particleSystems().map((p) => p.points), this.flash, ...this.fireLights.lights, this.vol.mesh, this.bolts.mesh, this.marker.mesh);
    this.post = new PostFX(this.renderer, this.scene, this.camera, this.qualitySettings);
    if (new URLSearchParams(location.search).has('dof')) void this.post.enableDof(30);
    this.destructibles.onRemove = (p) => {
      if (p.dieAt === Infinity && p.volume > 0.05) this.fx.dust.emit({ count: 3, pos: p.mesh.position, spread: p.radius, color: '#c9bba3', color2: '#a89a84', size: 1.4, life: 1.6, speed: 0.5, drag: 1, grow: 1.5 });
    };
    this.destructibles.onImpact = (p, drop) => this.sfx.rubble(p.mesh.position, p.layer === LAYER.wood, Math.min(1.5, (drop / 8) * Math.min(1, p.volume * 2 + 0.3)));
    buildVillage(this.destructibles);
    this.destructibles.bake();
    this.monsterMgr = new Monsters(this.monsterDeps());
    this.monsterMgr.onSpawn = (n) => {
      this.events.onMessage(n === 1 ? 'Something huge is walking toward you' : 'Another one rises in the distance', 3200);
      this.sfx.wave();
    };
    const pl = this.player;
    pl.onStep = () => this.sfx.step(pl.inWater);
    pl.onJump = () => {
      this.sfx.jump();
      this.view.jump();
    };
    pl.onAirJump = () => this.airJumpFx();
    pl.onDash = (readyIn) => this.dashFx(readyIn);
    pl.onLand = (v) => {
      this.sfx.land(v);
      this.landFx(v);
    };
    pl.onHurt = (n) => {
      this.stats.damageTaken += n;
      this.sfx.hurt();
      this.addShake(0.25 + n / 60);
      this.post.flashColor(0.22, 0.0, 0.0);
      this.post.kick(0.3);
    };
    pl.onDeath = () => {
      this.sunfall.cancelHeld(this);
      this.clearSunInput();
      this.swipe.reset();
      this.sfx.death();
      this.stopCharge();
      this.monsterMgr.calm();
      this.events.onMessage('You fell. Returning to the meadow...', 2600);
    };
    pl.onRespawn = () => this.events.onMessage('Back on your feet', 1600);
    this.applyQuality();
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.listenForTaps();
    this.placeCamera(0);
    this.warmUp();
  }

  /**
   * The page (main.ts) owns the keys; these listeners only tell a tap from a hold. Space
   * coming up ends "jump held". Any key that is not a movement key, pressed while Shift is
   * down, spoils the dash tap, so Shift with "?" or a digit never dashes. They listen in
   * the capture phase, ahead of the page's own: a key that makes the page let go of every
   * key ("?" opening the help sheet, the window losing focus) would otherwise look like
   * Shift coming up a moment after it went down, which is a tap.
   */
  private listenForTaps() {
    window.addEventListener('keyup', (e) => this.input.keyUp(e.code));
    window.addEventListener('keydown', (e) => {
      if (!e.repeat) this.input.keyDown(e.code);
    }, true);
    window.addEventListener('blur', () => this.input.blur(), true);
    // Until the player chooses for themselves, follow the system setting as it changes.
    try {
      matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', (e) => {
        if (loadReducedMotion() === null) this.reducedMotion = e.matches;
      });
    } catch {
      /* no matchMedia: the value read at the start stands */
    }
  }

  /** Turns head bob, roll and the widening of the view off (or back on). `persist` stores the choice; null goes back to following the browser. */
  setReducedMotion(on: boolean | null, persist = true) {
    if (persist) saveReducedMotion(on);
    this.reducedMotion = on ?? prefersReducedMotion();
  }

  private monsterDeps(): MonsterDeps {
    return {
      scene: this.scene, physics: this.destructibles.world, terrainCollider: this.destructibles.terrainCollider,
      groundHeight: (x, z) => this.groundHeight(x, z), fx: this.fx, debris: this.debris, grass: this.grass, player: this.player, sfx: this.sfx,
      addShake: (a) => this.addShake(a), stats: this.stats, camera: this.camera,
      trample: (at, radius, dir) => this.trample(at, radius, dir),
      onHit: (amount, lethal, at) => this.events.onHit?.(amount, lethal, at),
      // A slam that lands on the player: the world holds its breath, as for the player's own great hits.
      onSlam: (at, struck) => {
        if (struck) this.impact(at, 1, [0.35, 1, 0.8]);
      },
    };
  }

  /** Compiles every shader the game uses up front, so the first cast or monster does not hitch. */
  private warmUp() {
    const tmp: THREE.Object3D[] = this.spells.flatMap((sp) => sp.warmUp?.(this) ?? []);
    const beasts = Monsters.warmUp(this.monsterDeps());
    for (const b of beasts) tmp.push(b.rig.group);
    const at = this.camera.position.clone().add(new THREE.Vector3(0, 0, -10));
    for (const o of tmp) {
      o.position.copy(at);
      this.scene.add(o);
    }
    beasts[0].rig.u.uDissolve.value = 0.5;
    this.marker.update(1, 0, at, 4, '#ffffff', 0, (x, z) => this.groundHeight(x, z));
    this.debris.spawn(at, new THREE.Vector3(), 0.3, '#888888', 0.1);
    this.debris.render(1);
    this.vol.emit({ pos: at, size: 1, life: 1, heat: 1 });
    this.vol.update(0, 0, this.camera, SUN_DIR, null);
    this.bolts.add(at, at.clone().add(new THREE.Vector3(1, 1, 0)));
    this.bolts.update(0.001, this.camera);
    this.scene.add(this.caster.group);
    this.caster.group.position.copy(at);
    this.caster.visible = true;
    this.renderer.compile(this.scene, this.camera);
    this.post.render(0, 0);
    this.caster.visible = false;
    for (const o of tmp) this.scene.remove(o);
    for (const b of beasts) b.dispose();
    for (const sp of this.spells) sp.reset(this);
    this.sfx.calm();
    this.debris.clear();
    this.vol.clear();
    this.bolts.clear();
    this.marker.mesh.visible = false;
    for (const k of STAT_KEYS) this.stats[k] = 0;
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
    this.qualitySettings = settingsFor(q, window.devicePixelRatio, this.webcam);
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
    this.vol.budget = s.volume;
    this.vol.setFine(s.fancyGrade);
    // Ink round the world's shapes costs a second pass over them: off on Low.
    setWorldInk(s.ink >= 2);
    inkUniforms.uInkScale.value = s.ink > 0 ? 1 : 0;
    this.shards.setLimit(s.shards);
    this.destructibles.setLooseShadows(s.rubbleShadows);
    this.debris.limit = Math.round(DEBRIS_MAX * (s.particles >= 1 ? 1 : s.particles >= 0.8 ? 0.7 : 0.45));
    this.resize();
  }

  /** The hand tracker shares the GPU: with it running, every tier renders lighter (see quality.ts). */
  setWebcam(on: boolean) {
    if (this.webcam === on) return;
    this.webcam = on;
    this.qualitySettings = settingsFor(this.quality, window.devicePixelRatio, on);
    this.applyQuality();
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

  // ---------------------------------------------------------------- spells

  get current(): Spell {
    return this.spells.find((sp) => sp.id === this.spell) ?? this.spells[0];
  }

  setSpell(s: SpellId) {
    if (s === this.spell || !this.spells.some((sp) => sp.id === s)) return;
    this.stopCharge();
    this.sunfall.cancelHeld(this);
    this.clearSunInput();
    this.swipe.reset();
    if (s === 'skyrend') this.aimSmooth.reset();
    this.spell = s;
    this.announceSpell();
    this.sfx.select(this.spells.findIndex((sp) => sp.id === s));
  }

  announceSpell() {
    const sp = this.current;
    this.hand.spellColor.set(sp.color);
    this.staff.setSpell(sp.id, sp.color, sp.color2);
    this.events.onSpell(this.spell);
  }

  /** R: rebuild the world as it was, with full health and a clean score. */
  reset() {
    this.clearSunInput();
    this.swipe.reset();
    this.stopCharge();
    this.destructibles.clear();
    buildVillage(this.destructibles);
    this.destructibles.bake();
    for (const sp of this.spells) sp.reset(this);
    this.sfx.calm();
    clearBlasts(this);
    for (const ps of this.particleSystems()) ps.clear();
    this.vol.clear();
    this.bolts.clear();
    this.fires.clear();
    this.fireLights.off();
    this.moods.reset();
    this.post.calm();
    this.hitStop.reset();
    this.impactFrame.reset();
    this.zoom.reset();
    this.trauma.reset();
    this.debris.clear();
    this.shards.clear();
    this.env.restoreTrees();
    this.destructibles.restoreObstacles();
    this.env.grassState.clear();
    this.monsterMgr.reset();
    this.player.kills = 0;
    this.player.deaths = 0;
    this.player.respawn();
    this.castK = 0;
    this.caster.visible = false;
    for (const k of STAT_KEYS) this.stats[k] = 0;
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

  private placeCamera(dt: number) {
    const pl = this.player;
    // The steady eye: the aim ray starts here too. Everything added below is for the
    // picture only, so bob, roll, dip and shake never move where a spell goes.
    pl.eye(this.camera.position);
    this.camera.position.y += this.eyeLift;
    // Fallen: the view sinks and rolls to the side.
    this.deadTilt += ((pl.dead ? 1 : 0) - this.deadTilt) * Math.min(1, dt * 3);
    this.camera.position.y -= this.deadTilt * 1.1;
    // On foot: the head bobs with the stride, leans into a sidestep or a turn, and dips on a landing.
    const yaw = pl.view.yaw, cy = Math.cos(yaw), sy = Math.sin(yaw);
    const carried = pl.dead || pl.hovering;
    const vf = this.viewFrame;
    vf.speed = carried ? 0 : pl.speed;
    vf.grounded = pl.grounded && !carried;
    vf.strafe = carried ? 0 : pl.vel.x * cy - pl.vel.z * sy;
    // The keys' turn in full, the mouse's at half: a flick of the wrist should not swim.
    vf.turn = pl.dead ? 0 : pl.turning + 0.5 * THREE.MathUtils.clamp(this.turnRate - pl.turning, -4, 4);
    vf.stride = pl.stride;
    vf.dashing = pl.dashing;
    vf.reduced = this.reducedMotion;
    // Level while a webcam hand aims: its reticle is off-centre, and a rolled view would slide out from under it.
    vf.level = this.handAiming;
    const m = this.view.step(dt, vf);
    this.camera.position.x += cy * m.x;
    this.camera.position.z -= sy * m.x;
    this.camera.position.y += m.y;
    // A spell may tip the view up to show what hangs overhead; it eases there and back.
    this.lift += (this.liftWant - this.lift) * Math.min(1, dt * 3);
    this.liftWant = 0;
    this.camera.rotation.set(THREE.MathUtils.clamp(pl.view.pitch + this.lift, -1.45, 1.45), pl.view.yaw, this.deadTilt * 0.6 + m.roll);
    this.placeCaster(dt);
    // Trauma squared, driven by a few fast sines: a shudder with weight, not white noise.
    const s = this.trauma.step(dt) * (this.reducedMotion ? VIEW.reducedShake : 1);
    if (s > 0) {
      const n = shakeNoise(this.time, this.shakeN);
      this.camera.position.x += n.x * s * 0.2;
      this.camera.position.y += n.y * s * 0.24;
      this.camera.rotation.x += n.y * s * 0.022;
      this.camera.rotation.y += n.x * s * 0.016;
      this.camera.rotation.z += n.r * s * 0.03;
    }
    // Field of view: wider at a sprint, a kick wider on a dash or a lunge, punched in on a release.
    const zoom = this.zoom.step(dt);
    this.fovPunch = Math.max(0, this.fovPunch - dt * 2.2);
    const punch = 16 * this.fovPunch * this.fovPunch * (3 - 2 * this.fovPunch) * (this.reducedMotion ? 0.4 : 1);
    const fov = BASE_FOV + m.fov + punch + zoom;
    if (Math.abs(fov - this.camera.fov) > 0.01) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.updateMatrixWorld();
  }

  private fxP = new THREE.Vector3();
  private fxV = new THREE.Vector3();

  /** The feet come down: a hard landing dips the view, bumps what is held and kicks up dust; a soft one barely shows. */
  private landFx(fallSpeed: number) {
    const pl = this.player;
    this.view.land(fallSpeed);
    this.handLag.land(fallSpeed);
    const k = landImpact(fallSpeed);
    if (k < LAND_DUST) return;
    if (k > LAND_SHAKE) this.addShake(0.2 * k);
    const p = this.fxP.set(pl.pos.x, pl.pos.y + 0.15, pl.pos.z);
    if (pl.inWater) this.fx.mist.emit({ count: Math.round(4 + 8 * k), pos: p, spread: 0.8, vel: this.fxV.set(0, 1.5 + 2 * k, 0), color: '#e4f3f7', color2: '#a9d3e0', size: 0.6 + 0.5 * k, life: 0.7, speed: 1.5 + 1.5 * k, gravity: 5, drag: 1.2, grow: 1.3 });
    else this.fx.dust.emit({ count: Math.round(2 + 10 * k), pos: p, spread: 0.7 + 0.6 * k, vel: this.fxV.set(0, 0.4 + 0.8 * k, 0), color: '#d9c9a4', color2: '#b7c08a', size: 0.55 + 0.75 * k, life: 0.7 + 0.6 * k, speed: 1.4 + 2.2 * k, drag: 2.4, grow: 1.6 });
  }

  /** The player's own dash: its sound, the HUD's cooldown, a kick of the view with speed lines, dust off the heels. */
  private dashFx(readyIn: number) {
    const pl = this.player;
    this.sfx.dash();
    this.events.onDash?.(readyIn);
    if (!this.reducedMotion) {
      this.fovKick(0.5);
      this.post.kick(0.12);
    }
    const p = this.fxP.set(pl.pos.x, pl.pos.y + 0.2, pl.pos.z);
    const d = pl.dashDir;
    if (pl.grounded && !pl.inWater) this.fx.dust.emit({ count: 6, pos: p, spread: 0.6, vel: this.fxV.set(-d.x * 2.5, 0.8, -d.z * 2.5), color: '#d9c9a4', color2: '#b7c08a', size: 0.7, life: 0.7, speed: 1.2, drag: 2.2, grow: 1.7 });
    else this.fx.mist.emit({ count: 6, pos: p, spread: 0.5, vel: this.fxV.set(-d.x * 3, 0.3, -d.z * 3), color: '#ffffff', color2: '#cfe6ee', size: 0.5, life: 0.4, speed: 1, drag: 2.5, grow: 1.5 });
  }

  /** The second jump: its own sound and a small ring of pale air pushed down from under the feet. */
  private airJumpFx() {
    const pl = this.player;
    this.sfx.airJump();
    this.view.jump();
    this.fx.mist.emit({ count: 9, pos: this.fxP.set(pl.pos.x, pl.pos.y + 0.05, pl.pos.z), spread: 0.5, vel: this.fxV.set(0, -2.2, 0), color: '#ffffff', color2: '#cfe6ee', size: 0.5, life: 0.45, speed: 2.4, drag: 3, grow: 1.6 });
  }

  private frame() {
    this.frameNo++;
    this.renderer.info.reset();
    this.timer.update();
    const dt = Math.min(this.timer.getDelta(), 0.1);
    // Hit-stop: `sim` is how far the world moves this frame (0 while frozen). The player's
    // own body, the hands, the camera and the sound keep real time.
    const sim = this.hitStop.step(dt);
    this.time += sim;
    this.frameTimes.push(dt);
    if (this.frameTimes.length > 60) this.frameTimes.shift();
    this.fps = this.frameTimes.length / this.frameTimes.reduce((a, b) => a + b, 0);
    const pl = this.player;

    // The hand near a screen edge turns the view (webcam play).
    // Not while a two-hand spell is held: hands raised over the head sit at the top edge of
    // the picture, and would tip the view up at the sky for the whole charge.
    const twoHeld = bareHands(this.spell) === 2 && (this.charging === 'hand' || this.handsRaised || this.handsTogether);
    let edgeX = 0, edgeY = 0;
    if (this.handAiming && !pl.dead && !twoHeld && !this.swipe.preview) {
      const turn = handEdgeTurn(this.palmImage.x, this.palmImage.y);
      pl.view.yaw += turn.yaw * dt;
      pl.view.pitch = clampPitch(pl.view.pitch + turn.pitch * dt);
      edgeX = turn.amount.x;
      edgeY = turn.amount.y;
    }
    this.edgeTurn.x += (edgeX - this.edgeTurn.x) * Math.min(1, dt * 12);
    this.edgeTurn.y += (edgeY - this.edgeTurn.y) * Math.min(1, dt * 12);
    pl.step(dt, this.mode === 'none' ? NO_KEYS : this.input);
    this.input.jump = false;
    this.input.dash = false;
    if (dt > 0) {
      // (The mouse keeps the yaw within half a turn either way: take the short way round.)
      this.turnRate = wrapAngle(pl.view.yaw - this.lastYaw) / dt;
      this.tiltRate = (pl.view.pitch - this.lastPitch) / dt;
    }
    this.lastYaw = pl.view.yaw;
    this.lastPitch = pl.view.pitch;
    this.placeCamera(dt);
    // Game logic reads mesh poses: put moving pieces back on their real physics pose.
    this.destructibles.snap();

    this.updateHand(dt);
    this.updateAim();

    // Fixed-step physics
    this.accumulator += sim;
    const tPhys = performance.now();
    let steps = 0;
    while (this.accumulator >= 1 / 60 && steps < 3) {
      this.destructibles.step(1 / 60);
      this.debris.step(1 / 60);
      this.shards.step(1 / 60);
      this.accumulator -= 1 / 60;
      steps++;
    }
    if (steps === 3) this.accumulator = 0;
    this.physMs = this.physMs * 0.95 + (performance.now() - tPhys) * 0.05;

    this.monsterMgr.update(sim, this.time);
    const spell = this.current;
    if (this.mode !== 'none' && !pl.dead) {
      spell.held?.(this, this.aim, sim);
      if (this.charging) spell.charging?.(this, this.aim, Math.min(1, this.charge + dt / (spell.chargeTime ?? 1.1)), sim);
    }
    for (const sp of this.spells) sp.update(this, sim);
    updateBlasts(this, sim);
    this.chargeFx(dt);
    if (this.charging) {
      this.charge = Math.min(1, this.charge + dt / (spell.chargeTime ?? 1.1));
      this.chargeSound?.setRate(0.75 + this.charge * 0.9, 0.05);
      this.events.onCharge(this.charge);
    }
    this.updateBareHands(dt);
    // Seen from outside, the first-person hands go away (the figure below shows the arms).
    if (this.castK >= CAST_VIEW.hideHeld) for (const h of [this.hand, this.hand2]) h.suppressed = true;
    this.hand.charge = this.charging === 'hand' && !bareHands(this.spell) ? this.charge : 0;
    this.hand.casting = 0;
    this.hand.update(dt);
    this.hand2.update(dt);

    // The staff: at rest by the right hip with the mouse, floating at the hand's aim point.
    let orbTarget: THREE.Vector3 | null = null;
    if (this.handAiming) {
      // Nearer than the hand can be (0.45 m), so the orb is drawn over the fingers.
      const d = 0.4, th = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
      orbTarget = new THREE.Vector3(this.aimNdc.x * d * th * this.camera.aspect, (this.aimNdc.y - 0.06) * d * th, -d);
    }
    this.staff.visible = !pl.dead && this.bare < 0.97 && this.castK < CAST_VIEW.hideHeld;
    // What is held trails the view a little: down as the player rises, up as they fall, a bump on landing.
    // Not while the staff floats at a tracked hand: there its orb has to sit on the reticle.
    const lag = this.handLag.step(dt, this.turnRate, this.tiltRate, pl.grounded || pl.hovering || pl.dead ? 0 : pl.vel.y);
    this.staffRig.position.y = this.handAiming ? 0 : lag.y;
    this.staff.update(dt, { time: this.time, charge: this.charging ? this.charge : 0, sway: pl.sway, speed: pl.speed, turn: this.turnRate, orbTarget: this.bare > 0.5 ? null : orbTarget, followScale: 0.4, stow: this.bare }, this.fx);

    // Area spells show where they will land.
    const radius = spell.areaRadius?.(this.charging ? this.charge : 0.35);
    const showMarker = radius !== undefined && !pl.dead && this.mode !== 'none' && (this.mode === 'camera' ? this.handAiming : true);
    this.marker.update(dt, this.time, showMarker ? this.aim.ground : null, radius ?? 1, spell.color, this.charging ? this.charge : 0, (x, z) => this.groundHeight(x, z));

    for (const ps of this.particleSystems()) ps.update(sim);
    this.flash.intensity = Math.max(0, this.flash.intensity - dt * (60 + this.flash.intensity * 4));
    this.fires.update(sim, this.fireDeps, this.camera.position);
    this.fireLights.update(dt, this.camera.position);
    this.updateMood(dt);
    const fog = this.scene.fog as THREE.FogExp2 | null;
    this.vol.update(sim, this.time, this.camera, SUN_DIR, fog, (1 - 0.35 * this.storm) * (1 - 0.65 * this.sunTaken));
    this.bolts.update(sim, this.camera);
    const f = forward(pl.view);
    this.env.update(this.time, sim, this.camera, new THREE.Vector3(pl.pos.x + f.x * 16, pl.pos.y, pl.pos.z + f.z * 16));
    sharedUniforms.uTime.value = this.time;
    this.sfx.setListener(this.camera.position, new THREE.Vector3(f.x, f.y, f.z));
    if (this.frameNo % 20 === 0) {
      const water = 1 - smooth(3, 45, Math.min(riverDistance(pl.pos.x, pl.pos.z), lakeDistance(pl.pos.x, pl.pos.z)));
      this.sfx.setAmbience(water, pl.speed, pl.pos.y, this.env.grassState.at(pl.pos.x, pl.pos.z).heat);
    }
    // Render-only: blend moving pieces between the last two physics steps.
    const alpha = Math.min(1, this.accumulator * 60);
    this.destructibles.interpolate(alpha);
    this.debris.render(alpha);
    this.shards.render(alpha);
    // Sun shafts show while the sun is on (or just off) screen.
    const sunUv = this.uvOf(this.sunTmp.copy(this.camera.position).addScaledVector(SUN_DIR, 500));
    this.post.setSun(sunUv.u, sunUv.v, sunUv.strength * (1 - this.storm) * (1 - this.sunTaken));
    const look = this.impactFrame.step(dt);
    this.post.setImpact(look.amount, look.inverted);
    // Speed lines: while a charge builds, and through a dash (the widened view).
    const wantLines = Math.max(this.fovPunch, this.charging && this.spell !== 'push' ? Math.pow(this.charge, 1.6) * 0.75 : 0);
    this.speedLines += (wantLines - this.speedLines) * Math.min(1, dt * (wantLines > this.speedLines ? 10 : 5));
    this.post.setSpeed(this.speedLines);
    const tRender = performance.now();
    this.post.render(dt, this.time);
    this.renderMs = this.renderMs * 0.95 + (performance.now() - tRender) * 0.05;
    this.stepAutoQuality(dt);
  }

  // ---------------------------------------------------------------- hand

  private updateHand(dt: number) {
    const frame = this.injected ?? this.handSource?.() ?? null;
    const now = performance.now();
    const fresh = frame && frame.time !== this.lastHandTime;
    // Reacquiring a stationary hand elsewhere must not draw a line from its old position.
    if (this.spell === 'skyrend' && (!frame || frame.time - this.lastHandTime > SWIPE_GAP_MS)) {
      this.imgSteady.reset();
      this.aimSmooth.reset();
    }
    if (!frame || this.mode !== 'camera') this.swipe.reset();
    else this.swipe.expire(now);
    if (!this.injected && this.handSource === null && (!this.gesture || this.gesture.label === 'none')) {
      this.handAiming = false;
      return;
    }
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
      const imgSteady = this.imgSteady.filter(frame.image, fdt);
      state = this.recognizer.update(this.worldSteady.filter(frame.world, fdt), now);
      // The reticle follows the hand; the hand is drawn just below it.
      const cutAspect = this.spell === 'skyrend' ? this.videoAspect / this.camera.aspect : undefined;
      const target = handAimNdc(imgSteady, cutAspect);
      const star = this.spell === 'star';
      // The second hand gets the same smoothing as the first.
      const img2 = frame.second && bareHands(this.spell) === 2 ? this.img2Filter.filter(frame.second, fdt) : null;
      let holdAim = false;
      if (star && img2) {
        // Spirit Bomb is aimed with both hands: the reticle sits between them.
        const t2 = handAimNdc(img2);
        target.x = (target.x + t2.x) / 2;
        target.y = (target.y + t2.y) / 2;
      } else if (star && this.charging === 'hand') holdAim = true; // one hand dropped out: the aim waits for it
      if (!holdAim) this.aimSmooth.update(target.x, target.y, fdt);
      this.aimNdc.set(this.aimSmooth.x, this.aimSmooth.y);
      // Bare-hand spells show the player's own hand where it really is in the picture, at the
      // depth its size says, free to cross the whole screen. With the staff out the (hidden)
      // hand stays under the reticle.
      const live = bareHands(this.spell) > 0;
      const pa = palmCenter(img);
      this.palmImage.x = pa.x;
      this.palmImage.y = pa.y;
      this.hand.depthRange = live ? [0.36, 1.05] : [0.45, 0.95];
      this.hand.setLandmarks(img, world, this.camera, this.videoAspect, frame.handedness, live ? imageToNdc(pa.x, pa.y) : handScreenNdc(this.aimNdc));
      this.handAiming = true;
      // "Together" for the Sunlance means wrist to wrist, one hand over the other; hands held
      // side by side still count, as the easier fallback.
      this.handsStacked = handsStacked(frame.image, frame.second, this.videoAspect);
      this.handsTogether = this.handsStacked || handsTogether(frame.image, frame.second, this.videoAspect);
      this.handsRaised = handsRaised(frame.image, frame.second, STAR_RAISE_LINE);
      this.secondHand = !!frame.second;
      if (star) {
        // The sphere hangs between the two palms as they are drawn; a hand the tracker
        // drops for a moment leaves the point where it was.
        const pb = img2 ? palmCenter(img2) : null;
        const m = this.mid.update(imageToNdc(pa.x, pa.y), pb ? imageToNdc(pb.x, pb.y) : null, now, fdt);
        if (m) (this.midNdc ??= new THREE.Vector2()).set(m.x, m.y);
        else if (this.charging !== 'hand') this.midNdc = null;
        // The push is read from the raw landmarks of both hands, each keyed by its side of the picture.
        const sizes = frame.second ? [frame.image, frame.second].map((lm) => ({ x: palmCenter(lm).x, size: palmScale(lm, this.videoAspect) })) : [];
        // Only a new detection counts: the same landmarks seen twice are not two readings.
        // Set afresh each time, so a push seen while it cannot be used (the player is down) is not kept for later.
        this.starPushed = frame.time !== this.pushFrameTime && this.push2.update(sizes, frame.time);
        if (this.starPushed) this.pushesSeen++;
        this.pushFrameTime = frame.time;
        this.starRaised = handsRaised(frame.image, frame.second, this.charging === 'hand' ? STAR_HOLD_LINE : STAR_RAISE_LINE);
      } else this.clearStarHands();
      if (frame.second) this.secondSeenAt = this.time;
      // The second hand is drawn for the two-hand spells, where it is in the picture
      // relative to the first.
      if (frame.second && img2) {
        // Its own true place and depth.
        const world2 = this.world2Filter.filter(frame.secondWorld ?? frame.second, fdt);
        const b = palmCenter(img2);
        this.hand2.forceChirality(null);
        this.hand2.depthRange = [0.36, 1.05];
        this.hand2.setLandmarks(img2, world2, this.camera, this.videoAspect, frame.handedness === 'Right' ? 'Left' : 'Right', imageToNdc(b.x, b.y));
      } else {
        this.hand2.hide();
        this.img2Filter.reset();
        this.world2Filter.reset();
      }
      this.applyGesture(state, imgSteady, now);
    } else {
      this.lastHandTime = now;
      state = this.recognizer.update(null, now);
      if (!state.lost) {
        this.imgFilter.reset();
        this.worldFilter.reset();
        this.imgSteady.reset();
        this.worldSteady.reset();
        this.aimSmooth.reset();
        this.hand.hide();
        this.push.reset();
        this.handAiming = false;
        this.handsTogether = false;
        this.handsStacked = false;
        this.handsRaised = false;
        this.secondHand = false;
        this.hand2.hide();
        this.clearStarHands();
      }
      this.applyGesture(state, null, now);
    }
    this.gesture = state;
    this.events.onGesture(state, this.action);
    void dt;
  }

  /** For the tests: where the Spirit Bomb's sphere and the point between the hands are on screen (NDC). */
  starDebug() {
    const sp = this.spells.find((s) => s.id === 'star') as GatheringStar | undefined;
    const at = sp?.place3;
    const p = at ? at.clone().project(this.camera) : null;
    const r = (v: number) => Math.round(v * 1000) / 1000;
    return { pushes: this.pushesSeen, sphere: p ? { x: r(p.x), y: r(p.y) } : null, mid: this.handsMid ? { x: r(this.handsMid.x), y: r(this.handsMid.y) } : null, palms: this.palms.map((q) => { const w = q.clone().applyMatrix4(this.camera.matrixWorld).project(this.camera); return { x: r(w.x), y: r(w.y) }; }) };
  }

  private clearStarHands() {
    this.mid.reset();
    this.push2.reset();
    this.starPushed = false;
    this.starRaised = false;
    this.midNdc = null;
  }

  /** False (with a message) while the selected spell is recharging. */
  private spellReady() {
    const left = this.current.cooldownLeft?.() ?? 0;
    if (left <= 0) return true;
    if (this.time - this.lastCooldownNote > 1.2) {
      this.lastCooldownNote = this.time;
      this.events.onMessage(`${this.current.name} is gathering strength: ${Math.ceil(left)} s`, 1200);
    }
    return false;
  }
  private lastCooldownNote = -9;

  /**
   * The bare hands of the spells cast without the staff. With the webcam they are the
   * player's own tracked hands; with the mouse they are posed from the spell's state.
   * Either way the staff sinks away as they come up, and comes back when they go.
   */
  private updateBareHands(dt: number) {
    const n = this.mode === 'none' || this.player.dead ? 0 : bareHands(this.spell);
    this.bare += ((n ? 1 : 0) - this.bare) * Math.min(1, dt * 6);
    if (this.bare < 0.002) this.bare = 0;
    // The thrust holds while a beam is still burning, then relaxes.
    const holding = n > 0 && this.spell === 'sunlance' && (this.current.cooldownLeft?.() ?? 0) > 0;
    this.castAge += dt;
    // A beam still burning keeps the hands out at the end of the thrust.
    if (holding) this.castAge = Math.min(this.castAge, castImpactTime() + CAST.hold * 0.8);
    this.thrust = this.castAge < castDuration() ? castCurve(this.castAge) : 0;
    // Staff spells show the staff alone, bare-hand spells the hands alone: never both.
    for (const h of [this.hand, this.hand2]) {
      h.tipLight = false;
      h.suppressed = !n;
    }
    this.palms.length = 0;
    if (this.mode === 'mouse') {
      if (!n) {
        this.hand.hide();
        this.hand2.hide();
        return;
      }
      const cuppingSun = this.spell === 'sunfall' && this.sunfall.phase === 'held';
      const poses = spellHandPoses(this.spell, { charge: cuppingSun ? 1 : this.charging ? this.charge : 0, cast: this.thrust, appear: this.bare, time: this.time });
      const hands = [this.hand, this.hand2];
      // The posed hands trail a fast turn like the staff does (tracked hands stay where the real ones are).
      const lag = this.handLag.out;
      poses.forEach((p, i) => {
        hands[i].forceChirality(p.right);
        hands[i].setLandmarks(toImageSpace(p.world, 0.5, 0.5, p.size), p.world, this.camera, 1, p.right ? 'Right' : 'Left', this.lagNdc.set(p.ndc.x + lag.x * 2, p.ndc.y + lag.y * 3.2));
      });
      for (let i = poses.length; i < 2; i++) hands[i].hide();
    } else this.hand.forceChirality(null);
    if (!n) return;
    for (const h of [this.hand, this.hand2]) if (h.visibleTarget) this.palms.push(h.palmPoint());
  }

  private lagNdc = new THREE.Vector2();

  private startCharge(source: 'hand' | 'mouse') {
    if (this.charging === source) return;
    if (!this.spellReady()) return;
    this.castInCharge = false;
    this.charging = source;
    this.charge = 0;
    this.chargeSound?.stop(0.1);
    // Eclipse Gate and Almighty Push bring their own sound for the gather; Push wants quiet.
    this.chargeSound = this.spell === 'eclipse' || this.spell === 'push' ? null : this.sfx.chargeLoop();
  }

  private stopCharge() {
    if (this.charging && !this.castInCharge) this.current.chargeCancel?.(this);
    this.castInCharge = false;
    this.charging = null;
    this.charge = 0;
    this.chargeSound?.stop(0.15);
    this.chargeSound = null;
    this.events.onCharge(0);
  }

  setSunTaken(amount: number) {
    this.sunTaken = THREE.MathUtils.clamp(amount, 0, 1);
    this.env.setSunTaken(this.sunTaken);
  }

  private clearSunInput() {
    this.pointingAtSunSince = -1;
    this.lastSunLock = -Infinity;
    this.push.reset();
  }

  /** A wall or tree between the eye and the solar disc blocks the grab. */
  private seesSun(dir: THREE.Vector3) {
    if (!aimsAtSun(dir)) return false;
    const ray = new RAPIER.Ray(this.camera.position, SUN_DIR);
    return !this.destructibles.world.castRay(ray, 400, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
      undefined, this.player.collider);
  }

  sunHint() {
    const spell = this.sunfall;
    if (spell.phase === 'held') return this.mode === 'camera' ? 'Aim and push an open palm to throw' : 'Aim and click to throw';
    if (spell.phase === 'pulling') return 'Drawing the sun into your hand';
    if (spell.phase === 'flying') return 'Sun in flight';
    if (spell.cooldownLeft() > 0) return `Sunfall is resting: ${Math.ceil(spell.cooldownLeft())} s`;
    if (this.seesSun(this.aim.dir)) return this.mode === 'camera' ? 'Close your fist to take the sun' : 'Click to take the sun';
    if (aimsAtSun(this.aim.dir)) return 'Find a clear view of the sun';
    const local = this.sunTmp.copy(SUN_DIR).transformDirection(this.camera.matrixWorldInverse);
    const horizontal = Math.abs(local.x) > 0.13 || local.z > 0 ? (local.x < 0 ? 'left' : 'right') : '';
    const vertical = Math.abs(local.y) > 0.13 ? (local.y > 0 ? 'up' : 'down') : '';
    const where = [vertical, horizontal].filter(Boolean).join(' and ');
    return where ? `Look ${where} for the sun` : 'Put the reticle on the sun';
  }

  private applyGesture(s: RecognizerState, img: Vec3[] | null, now: number) {
    const label = s.label;
    if (!img || s.lost) {
      this.pointingAtSunSince = -1;
      this.lastSunLock = -Infinity;
    }
    if (label === 'none') {
      // Hand gone past the grace period: drop whatever was in progress.
      if (this.charging === 'hand') this.stopCharge();
      this.action = '';
      this.events.onDwell(null, 0);
      return;
    }
    if (s.lost || this.player.dead) return; // inside the grace period: hold state, do nothing new

    // The sky gives the pointing gesture a second meaning: point at the sun to select Sunfall.
    // A short lock lets the tracked fingers curl without switching to Sky Rend.
    const carryingSun = this.sunfall.phase === 'held' || this.sunfall.phase === 'pulling';
    const solarPoint = label === 'point' && !this.charging && this.sunfall.phase === 'idle' &&
      this.sunfall.cooldownLeft() === 0 && this.seesSun(this.rayDir(this.aimNdc));
    if (solarPoint) {
      if (this.pointingAtSunSince < 0) this.pointingAtSunSince = now;
      const progress = Math.min(1, (now - this.pointingAtSunSince) / 400);
      if (this.spell !== 'sunfall' && progress === 1) this.setSpell('sunfall');
      this.lastSunLock = now;
      this.events.onDwell(this.spell === 'sunfall' ? null : 'sunfall', progress);
      this.action = 'Close your fist to take the sun';
      return;
    }
    this.pointingAtSunSince = -1;
    const seekingSun = this.spell === 'sunfall' && label === 'point' && now - this.lastSunLock < 550;
    const busy = this.charging !== null || carryingSun || seekingSun;
    const dwell = this.selector.update(label, s.heldMs, s.changed, this.spell, busy, this.spells.map((sp) => sp.id));
    if (dwell.select) this.setSpell(dwell.select);
    this.events.onDwell(dwell.target, dwell.progress);
    const spell = this.current;
    if (spell.id === 'sunfall') {
      if (this.sunfall.phase === 'idle' && this.sunfall.cooldownLeft() === 0 && label === 'fist') {
        this.castNow(1);
      } else if (this.sunfall.phase === 'held' && img) {
        if (this.push.update(label === 'open', palmScale(img, this.videoAspect), now)) this.castNow(1);
      } else {
        this.push.reset();
      }
      this.action = this.sunHint();
      return;
    }
    if (spell.id === 'skyrend') {
      const cooldown = spell.cooldownLeft?.() ?? 0;
      if (this.mode !== 'camera' || !img || (label !== 'open' && label !== 'point') || cooldown > 0) {
        this.swipe.reset();
      } else if (!dwell.select) {
        const stroke = this.swipe.update(label, this.aimNdc, palmScale(img, this.videoAspect), this.lastHandTime, this.camera.aspect);
        if (stroke) this.castNow(1, stroke);
      }
      this.action = cooldown > 0 ? `${spell.name} is resting: ${Math.ceil(cooldown)} s` : spell.hint.hand;
      return;
    }

    const openish = label === 'open' || label === 'side' || label === 'down';
    if (spell.style === 'instant') {
      // An open palm pushed toward the screen.
      const isOpen = label === 'open';
      const size = img ? Math.hypot((img[9].x - img[0].x) * this.videoAspect, img[9].y - img[0].y) : 0;
      if (this.push.update(isOpen, size, now) && this.spellReady()) {
        this.castNow(1);
        this.action = `${spell.name}!`;
      } else this.action = isOpen ? spell.hint.hand : spell.hint.ready;
    } else {
      // A fist charges, opening the hand releases.
      if (spell.id === 'star') {
        // Spirit Bomb: both hands raised gather it, both pushed toward the screen throw it.
        // Lowering the hands never throws it; kept low (or out of view) too long, the light scatters.
        const step = this.starRelease.update({ charging: this.charging === 'hand', charge: this.charge, both: this.secondHand, raised: this.starRaised, pushed: this.starPushed, now });
        const left = spell.cooldownLeft?.() ?? 0;
        if (step === 'start' && left > 0) this.action = `${spell.name} is resting: ${Math.ceil(left)} s`;
        else if (step === 'start' || step === 'hold') {
          this.chargeByTwo = true;
          this.startCharge('hand');
          this.action = `Charging ${spell.name.toLowerCase()}: ${this.starRaised ? '' : 'keep your hands up, '}push your hands forward to throw`;
        } else if (step === 'throw') {
          this.castNow(this.charge);
          this.action = `${spell.name}!`;
          this.stopCharge();
        } else {
          if (step === 'cancel') this.stopCharge();
          if (this.time - this.secondSeenAt > 0.4) {
            this.action = `${spell.name} needs both hands: show your other hand`;
            if (this.time - this.lastTwoNote > 4) {
              this.lastTwoNote = this.time;
              this.events.onMessage(`${spell.name} needs both hands in view`, 1800);
            }
          } else this.action = `${spell.name}: raise both hands above your head`;
        }
      } else if (bareHands(spell.id) === 2) {
        // Sunlance charges while both hands are held together; parting them lets it go. A
        // hand that drops out of the picture for a moment does not count as letting go.
        const want = this.handsTogether;
        if (want) this.twoOkAt = this.time;
        const held = want || (this.charging === 'hand' && this.time - this.twoOkAt < 0.25);
        const how = ['press your wrists together, one hand above the other', 'part your hands to fire'];
        if (held) {
          this.chargeByTwo = true;
          this.startCharge('hand');
          this.action = `Charging ${spell.name.toLowerCase()}: ${how[1]}`;
        } else if (this.charging === 'hand') {
          if (this.charge > 0.2) {
            this.castNow(this.charge);
            this.action = `${spell.name}!`;
          }
          this.stopCharge();
        } else if (this.time - this.secondSeenAt > 0.4) {
          this.action = `${spell.name} needs both hands: show your other hand`;
          if (this.time - this.lastTwoNote > 4) {
            this.lastTwoNote = this.time;
            this.events.onMessage(`${spell.name} needs both hands in view`, 1800);
          }
        } else this.action = `${spell.name}: ${how[0]}`;
      } else if (label === 'fist') {
        this.chargeByTwo = false;
        this.startCharge('hand');
        this.action = `Charging ${spell.name.toLowerCase()}: open your hand to release`;
      } else if (this.charging === 'hand') {
        if ((openish || this.chargeByTwo) && this.charge > 0.2) {
          this.castNow(this.charge);
          this.action = `${spell.name}!`;
        }
        // 'unknown' is the hand half way between fist and open: keep the charge.
        if (label !== 'unknown' || this.chargeByTwo) this.stopCharge();
      } else this.action = spell.hint.ready;
    }
  }

  /** Feeds a synthetic hand (used by tests and the debug hook). */
  injectHand(image: Vec3[] | null, world: Vec3[] | null, handedness = 'Right', second?: Vec3[], secondWorld?: Vec3[]) {
    this.injected = image && world ? { image, world, handedness, time: performance.now(), second, secondWorld } : null;
  }

  // ---------------------------------------------------------------- aim + cast

  rayDir(ndc: THREE.Vector2) {
    const d = rayFromNdc(ndc.x, ndc.y, this.camera.fov, this.camera.aspect, this.player.view);
    return new THREE.Vector3(d.x, d.y, d.z);
  }

  private monsterOnRay(eye: THREE.Vector3, dir: THREE.Vector3, dist: number) {
    let target: Monster | null = null;
    for (const m of this.monsterMgr.list) {
      if (!m.alive) continue;
      const rel = m.pos.clone().sub(eye);
      const along = rel.dot(dir);
      if (along < 0 || along > dist) continue;
      const off = rel.addScaledVector(dir, -along).length();
      // A little generous: aiming near a monster counts.
      if (off < m.radius + 0.35) {
        dist = Math.max(0.5, along - m.radius * 0.6);
        target = m;
      }
    }
    return { target, dist };
  }

  /** Where the ray from the eye through the reticle lands: terrain, buildings, trees or a monster. */
  private updateAim() {
    if (this.mode !== 'camera' || !this.handAiming) {
      this.aimNdc.set(0, 0);
    }
    const a = this.aim;
    // From the steady eye, not the shaken camera: a blast must not move where the next cast lands.
    this.player.eye(a.eye);
    // Carried aloft by a spell, the view is tipped down at the ground: the aim follows the
    // picture then, so the target is what the reticle is on.
    if (this.player.hovering) {
      const d = rayFromNdc(this.aimNdc.x, this.aimNdc.y, this.camera.fov, this.camera.aspect, { yaw: this.player.view.yaw, pitch: THREE.MathUtils.clamp(this.player.view.pitch + this.lift, -1.45, 1.45) });
      a.dir.set(d.x, d.y, d.z);
    } else a.dir.copy(this.rayDir(this.aimNdc));
    const FAR = 140;
    let dist = FAR;
    // Bits of broken tree lying about do not stop the aim: it goes through to what is behind.
    const hit = this.destructibles.world.castRay(new RAPIER.Ray(a.eye, a.dir), 400, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS, undefined, this.player.collider, undefined, (c) => !this.shards.owns(c.handle));
    let solid = false;
    if (hit) {
      dist = hit.timeOfImpact;
      solid = true;
    } else {
      // The physics query can miss for a frame while bodies are being added or removed
      // (a reset, a blast throwing rubble). The terrain itself is always known.
      const t = marchHeight(a.eye, a.dir, (x, z) => this.groundHeight(x, z), 400);
      if (t !== null) {
        dist = t;
        solid = true;
      }
    }
    const monster = this.monsterOnRay(a.eye, a.dir, dist);
    this.aimTarget = monster.target;
    dist = monster.dist;
    solid ||= monster.target !== null;
    a.point.copy(a.eye).addScaledVector(a.dir, dist);
    if (!solid) {
      // Aimed at the sky: area spells land where the level ray would, out at a fair range.
      const flat = Math.hypot(a.dir.x, a.dir.z) || 1;
      a.ground.set(a.eye.x + (a.dir.x / flat) * 45, 0, a.eye.z + (a.dir.z / flat) * 45);
    } else a.ground.set(a.point.x, 0, a.point.z);
    a.ground.y = this.groundHeight(a.ground.x, a.ground.z);
    // A staff spell leaves the orb. Right after a bare-hand spell the staff is still coming
    // up from below the view: the cast leaves from where the orb will be.
    this.staff.orbRaised(a.origin);
    // Bare-hand spells leave the hands: the palm, or the space between two palms. (The
    // hands of the spell before, still sinking away, are not this spell's.)
    if (bareHands(this.spell) && this.bare > 0.5 && this.palms.length) {
      a.origin.set(0, 0, 0);
      for (const p of this.palms) a.origin.add(p);
      a.origin.multiplyScalar(1 / this.palms.length);
      a.origin.z -= 0.06;
      a.origin.applyMatrix4(this.camera.matrixWorld);
    }
  }

  /** Choose a visible surface near the middle of the stroke. If the middle is empty,
   * sample outwards along the same line so a stroke finishing past a wall still cuts it. */
  private aimAlongSwipe(aim: Aim, stroke: SkyRendStroke) {
    aim.skyRendStroke = stroke;
    this.camera.getWorldPosition(aim.eye);
    const raycaster = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    const buildings = new Set<number>();
    for (const p of this.destructibles.pieces.values()) {
      if (p.dieAt === Infinity) buildings.add(p.body.handle);
    }
    const mid = 8;
    for (let i = 0; i <= 2 * mid; i++) {
      const offset = Math.ceil(i / 2) * (i % 2 === 0 ? 1 : -1);
      ndc.lerpVectors(stroke.start, stroke.end, (mid + offset) / (2 * mid));
      raycaster.setFromCamera(ndc, this.camera);
      const dir = raycaster.ray.direction;
      const hit = this.destructibles.world.castRay(new RAPIER.Ray(aim.eye, dir), 96, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS,
        undefined, this.player.collider, undefined, c => !this.shards.owns(c.handle));
      const body = hit?.collider.parent();
      const onBuilding = !!body && buildings.has(body.handle);
      const monster = this.monsterOnRay(aim.eye, dir, hit?.timeOfImpact ?? 96);
      const onTarget = onBuilding || monster.target !== null;
      if (i === 0 || onTarget) {
        aim.dir.copy(dir);
        aim.point.copy(aim.eye).addScaledVector(dir, monster.dist);
      }
      if (onTarget) break;
    }
    aim.ground.copy(aim.point);
    aim.ground.y = this.groundHeight(aim.point.x, aim.point.z);
  }

  private castNow(power: number, stroke?: SkyRendStroke) {
    if (this.player.dead) return;
    this.destructibles.snap();
    this.updateAim();
    // The release of a charged spell punches the view in.
    if (this.current.style === 'charge' && power > 0.45) this.zoom.kick(power, this.spell === 'star' || this.spell === 'meteor' ? 10 : 7);
    const aim: Aim = { eye: this.aim.eye.clone(), dir: this.aim.dir.clone(), origin: this.aim.origin.clone(), point: this.aim.point.clone(), ground: this.aim.ground.clone() };
    if (stroke) this.aimAlongSwipe(aim, stroke);
    if (this.current === this.sunfall) {
      if (this.sunfall.phase === 'idle') {
        // Closing the fist can shift the tracked knuckles. Briefly retain an explicit solar lock.
        if (this.mode === 'camera' && performance.now() - this.lastSunLock < 550) aim.dir.copy(SUN_DIR);
        if (!this.seesSun(aim.dir)) return;
      }
      if (!this.sunfall.cast(this, aim)) return;
      this.push.reset();
      if (this.sunfall.phase === 'flying') {
        this.castAge = 0;
        this.stats.casts++;
      }
      return;
    }
    this.castInCharge = true;
    // A spell that refuses the cast (too little charge, still resting) is not counted and gets no recoil.
    if (this.current.cast?.(this, aim, power) === false) return;
    if (bareHands(this.spell)) this.castAge = 0;
    const direction = stroke ? new THREE.Vector2((stroke.end.x - stroke.start.x) * this.camera.aspect, stroke.end.y - stroke.start.y).normalize() : undefined;
    this.afterCast(0.6 + power * 0.6, direction);
  }

  private afterCast(kick: number, direction?: THREE.Vector2) {
    this.stats.casts++;
    this.staff.kick(kick, direction);
    this.sfx.cast(this.aim.origin);
  }

  // ---------------------------------------------------------------- mouse and keys

  /** Mouse moved by (dx, dy) pixels while looking. */
  look(dx: number, dy: number) {
    if (this.player.dead) return;
    // Some browsers report one enormous jump when the pointer lock starts or the window
    // regains focus. No hand moves a mouse 400 px between two events.
    if (Math.abs(dx) > 400 || Math.abs(dy) > 400) return;
    this.player.view = applyLook(this.player.view, dx, dy);
  }

  /** Left button down: cast at the crosshair, start a charge, or start drawing a cut. */
  pointerDown() {
    if (this.player.dead || this.mode === 'none') return;
    this.destructibles.snap(); // input arrives between frames, on interpolated poses
    const spell = this.current;
    if (spell.style === 'instant') {
      if (this.spellReady()) this.castNow(1);
    } else this.startCharge('mouse');
  }

  pointerUp() {
    this.destructibles.snap();
    if (this.charging === 'mouse') {
      this.castNow(Math.max(0.3, this.charge));
      this.stopCharge();
    }
  }

  // ---------------------------------------------------------------- shared spell helpers

  addShake(amount: number, at?: THREE.Vector3, reach = 70) {
    this.trauma.add(at ? shakeAt(amount, at.distanceTo(this.player.pos), reach) : amount);
  }

  // ---------------------------------------------------------------- breaking the scenery

  private partsOf = new Map<number, TreeParts>();
  private smashV = new THREE.Vector3();
  private smashP = new THREE.Vector3();
  private smashQ = new THREE.Quaternion();

  /** Fells one tree: the instance is hidden, its trunk stops blocking, and its pieces fly. */
  private fellTree(i: number, from: THREE.Vector3, force: number) {
    const sp = this.env.trees[i];
    if (!this.env.fellTree(i)) return false;
    if (sp.obstacle >= 0) this.destructibles.removeObstacle(sp.obstacle);
    let parts = this.partsOf.get(sp.kind);
    if (!parts) this.partsOf.set(sp.kind, (parts = treeParts(TREE_KINDS[sp.kind])));
    // Away from the blast (toward it when the force pulls), and up.
    const away = this.smashV.set(sp.x - from.x, 0, sp.z - from.z);
    if (away.lengthSq() < 0.01) away.set(Math.random() - 0.5, 0, Math.random() - 0.5);
    away.normalize();
    const pull = force < 0;
    const k = Math.min(16, Math.abs(force)) * (pull ? -1 : 1);
    const cs = Math.cos(sp.rot), sn = Math.sin(sp.rot);
    if (parts.trunkH > 0) {
      const len = ((parts.trunkH + 0.9) * sp.sc) / 2;
      for (let n = 0; n < 2; n++) {
        this.smashP.set(sp.x, sp.y + len * (n + 0.5), sp.z);
        // The trunk snaps and tips over away from the blow.
        this.smashQ.setFromAxisAngle(this.smashV.set(away.z, 0, -away.x), 0.25 * (pull ? -1 : 1));
        const vel = new THREE.Vector3(away.x * k * 0.35, (pull ? 1.5 : 2.5) + n * 1.5, away.z * k * 0.35);
        this.shards.log(this.smashP, this.smashQ, vel, parts.trunkR * sp.sc * (1.15 - n * 0.25), len * 0.98, parts.bark);
        away.set(sp.x - from.x, 0, sp.z - from.z).normalize();
      }
    }
    for (const l of parts.lumps) {
      this.smashP.set(sp.x + (l.x * cs + l.z * sn) * sp.sc, sp.y + l.y * sp.sc, sp.z + (-l.x * sn + l.z * cs) * sp.sc);
      const vel = new THREE.Vector3(away.x * k * 0.55 + (Math.random() - 0.5) * 4, 3 + Math.random() * 4 + Math.abs(k) * 0.12, away.z * k * 0.55 + (Math.random() - 0.5) * 4);
      this.shards.lump(this.smashP, vel, l.r * sp.sc * 0.82, l.color);
    }
    // A burst of loose leaves and a puff of dust where it stood.
    this.smashP.set(sp.x, sp.y + (parts.trunkH + 1.5) * sp.sc, sp.z);
    const leaf = parts.lumps[0]?.color ?? '#4aa838';
    this.fx.leaves.emit({ count: 14, pos: this.smashP, spread: 2.2 * sp.sc, color: leaf, color2: '#ffffff', intensity: 1, size: 0.16, life: 2.2, speed: 5, gravity: 3, drag: 1.2 });
    this.fx.dust.emit({ count: 5, pos: this.smashP.set(sp.x, sp.y + 0.6, sp.z), spread: 1.2, color: '#b9ab8f', color2: '#8f9a66', size: 1.8, life: 1.4, speed: 1.5, grow: 1.6 });
    this.stats.treesFelled++;
    this.sfx.rubble(this.smashP, true, 0.9);
    return true;
  }

  smash(at: THREE.Vector3, radius: number, force: number) {
    let n = 0;
    const trees = this.env.trees;
    for (let i = 0; i < trees.length; i++) {
      const sp = trees[i];
      if (!sp.alive) continue;
      const dx = sp.x - at.x, dz = sp.z - at.z;
      const reach = radius + 0.8 * sp.sc;
      if (dx * dx + dz * dz > reach * reach || at.y - sp.y > 9 * sp.sc + radius || sp.y - at.y > radius + 2) continue;
      if (this.fellTree(i, at, force)) n++;
    }
    return n;
  }

  /** The giant's feet: trees go down, walls and roofs are shoved out of the way. */
  private trample(at: THREE.Vector3, radius: number, dir: THREE.Vector3) {
    const pushFrom = this.smashP.copy(at).addScaledVector(dir, -radius).clone();
    this.smash(pushFrom.setY(at.y), radius * 2, 8);
    const d = this.destructibles;
    const touched = new Set<number>();
    for (const p of d.pieces.values()) {
      if (p.dieAt < Infinity) continue;
      const dx = p.mesh.position.x - at.x, dz = p.mesh.position.z - at.z;
      const r = radius + p.radius;
      if (dx * dx + dz * dz > r * r || p.mesh.position.y - at.y > 13) continue;
      const fresh = !p.dynamic;
      if (fresh) {
        touched.add(p.building);
        d.makeDynamic(p);
      }
      // A kick the way it walks, and outward from its legs; fresh pieces get the full blow.
      const dist = Math.hypot(dx, dz) || 1;
      const m = p.body.mass() * (fresh ? 7 : 1.2);
      p.body.applyImpulse({ x: (dir.x * 0.8 + (dx / dist) * 0.5) * m, y: (fresh ? 0.55 : 0.1) * m, z: (dir.z * 0.8 + (dz / dist) * 0.5) * m }, true);
    }
    for (const b of touched) {
      d.activateBuilding(b);
      this.stats.trampled++;
    }
  }

  private liftWant = 0;
  private lift = 0;
  get viewTip() {
    return this.lift;
  }
  viewLift(radians: number) {
    if (Math.abs(radians) > Math.abs(this.liftWant)) this.liftWant = radians;
  }

  private castWant = 0;
  private castRaise = 0;
  private castBursts = 0;
  /** 0..1: how far the view has pulled out behind the caster. */
  castK = 0;
  castView(weight: number, raise: number, bursts: number) {
    if (weight <= this.castWant) return;
    this.castWant = weight;
    this.castRaise = raise;
    this.castBursts = bursts;
  }

  private boomTmp = new THREE.Vector3();
  /**
   * Almighty Push: the camera slides back along the line of sight from the caster's chest,
   * so the figure sits in the middle of the picture with the valley below and round it.
   * Only for the push itself: another spell chosen in the air, or a fall, brings the eye back.
   */
  private placeCaster(dt: number) {
    const pl = this.player;
    const want = pl.dead || this.spell !== 'push' || !pl.hovering ? 0 : this.castWant;
    this.castWant = 0;
    // On the ground again (or dead, or another spell): back to the eyes quickly, not over a second.
    this.castK += (want - this.castK) * Math.min(1, dt * (want > 0 ? CAST_VIEW.ease : pl.hovering ? CAST_VIEW.ease * 1.5 : 10));
    if (this.castK < 0.002) this.castK = 0;
    const at = this.boomTmp.set(pl.pos.x, pl.pos.y + CAST_VIEW.chest, pl.pos.z);
    if (this.castK > 0) {
      const ground = this.groundHeight(this.camera.position.x, this.camera.position.z);
      boomCamera(this.camera.position, at, this.camera.rotation.x, this.camera.rotation.y, this.castK, ground);
    }
    // Drawn only once the camera is well clear of it: never a close-up of the back of the head.
    this.caster.visible = this.castK > 0 && this.camera.position.distanceTo(at) > CAST_VIEW.showFrom;
    this.caster.shadows = this.qualitySettings.shadowMap > 0;
    this.caster.update(dt, { pos: pl.pos, yaw: pl.view.yaw, raise: this.castRaise, burst: this.castBursts, time: this.time });
  }

  fovKick(amount: number) {
    this.fovPunch = Math.min(1, Math.max(this.fovPunch, amount));
  }

  mood(id: MoodId, weight: number, at?: THREE.Vector3) {
    this.moods.set(id, weight, at);
  }

  light(pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, distance: number) {
    this.fireLights.request(pos, color, intensity, distance);
  }

  private ndcTmp = new THREE.Vector3();
  private sunTmp = new THREE.Vector3();
  /** Where a world point is on screen (uv), and how much of it is in view (0..1). */
  private uvOf(p: { x: number; y: number; z: number }) {
    const v = this.ndcTmp.set(p.x, p.y, p.z).applyMatrix4(this.camera.matrixWorldInverse);
    const front = v.z < -0.5;
    v.applyMatrix4(this.camera.projectionMatrix);
    const off = Math.max(Math.abs(v.x), Math.abs(v.y));
    return { u: v.x * 0.5 + 0.5, v: v.y * 0.5 + 0.5, strength: front ? 1 - THREE.MathUtils.smoothstep(off, 1.0, 1.6) : 0 };
  }

  impact(at: THREE.Vector3, size: number, flash: [number, number, number] = [1, 0.55, 0.2]) {
    const dist = at.distanceTo(this.camera.position);
    // Full strength inside a few blast sizes, fading out by about fifteen.
    const k = Math.min(1, size) * shakeAt(1, dist, 30 + size * 90);
    if (k <= 0.01) return;
    const s = this.uvOf(at);
    this.post.kick(0.5 * k);
    this.post.punch(0.95 * k * (0.35 + 0.65 * s.strength), s.u, s.v);
    this.post.flashColor(flash[0] * 0.22 * k, flash[1] * 0.22 * k, flash[2] * 0.22 * k);
    // A big hit near enough to matter: the world holds its breath, and the biggest flash to ink.
    // (`k` already carries both the size of the blast and how far away it is.)
    if (k > 0.3 && this.hitStop.trigger((k - 0.3) / 0.5)) this.stats.hitStops++;
    if (k > 0.5 && s.strength > 0 && this.impactFrame.trigger((k - 0.5) / 0.5)) {
      this.post.aimImpact(s.u, s.v, flash);
      this.stats.impactFrames++;
    }
  }

  /**
   * What a charge does to the ground round the caster: dust is drawn up and small stones
   * lift off and hang, more of both the fuller the charge.
   */
  private chargeFx(dt: number) {
    const bare = bareHands(this.spell) > 0;
    const level = this.charging ? chargeEase(this.charge) : 0;
    for (const h of [this.hand, this.hand2]) h.auraLevel = bare ? level : 0;
    if (level < 0.12 || this.player.dead) return;
    this.chargeDust += dt * (5 + level * 34) * this.qualitySettings.particles;
    const p = this.player.pos;
    while (this.chargeDust >= 1) {
      this.chargeDust -= 1;
      const a = Math.random() * Math.PI * 2, r = 0.9 + Math.random() * 2.6;
      const x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r;
      const y = this.groundHeight(x, z);
      if (Math.random() < 0.45) {
        // A stone lifts off, hangs, and drops when the spell goes.
        this.fx.dark.emit({ count: 1, pos: this.chargeP.set(x, y + 0.05, z), spread: 0.05, vel: this.chargeV.set(0, 0.9 + level * 2.2 + Math.random(), 0), color: '#6b6258', color2: '#3d3630', size: 0.06 + Math.random() * 0.09, life: 0.7 + Math.random() * 0.6, speed: 0.2, gravity: -0.6, drag: 1.4 });
      } else {
        this.fx.dust.emit({ count: 1, pos: this.chargeP.set(x, y + 0.1, z), spread: 0.2, vel: this.chargeV.set(-Math.cos(a) * 0.8, 0.7 + level * 1.4, -Math.sin(a) * 0.8), color: '#d9c9a4', color2: '#b7c08a', size: 0.5 + level * 0.5, life: 0.9, speed: 0.3, drag: 1.2, grow: 1.4 });
      }
    }
  }
  private chargeP = new THREE.Vector3();
  private chargeV = new THREE.Vector3();

  /** Spell weather this frame (0..1), read by the smoke shading. */
  storm = 0;
  private updateMood(dt: number) {
    this.moods.update(dt);
    const g = this.moods.grade();
    this.storm = g.storm;
    this.env.setStorm(g.storm, g.stormTint[0], g.stormTint[1], g.stormTint[2]);
    const f = this.moods.focus();
    this.post.setGrade(g, f ? this.uvOf(f) : null);
  }

  private fireDeps = {
    stateAt: (x: number, z: number) => this.env.grassState.at(x, z),
    groundHeight: (x: number, z: number) => this.groundHeight(x, z),
    vol: this.vol,
    light: (pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, distance: number) => this.light(pos, color, intensity, distance),
  };

  groundHeight(x: number, z: number) {
    return this.env.world.height(x, z);
  }

  // ---------------------------------------------------------------- debug and test hooks

  /** Turns the view to look at a world point. */
  lookAt(x: number, y: number, z: number) {
    // From the steady eye (where the aim ray starts), not from a camera in mid bob or shake.
    const eye = this.player.eye(this.fxP);
    eye.y += this.eyeLift;
    this.player.view = anglesToward(eye, { x, y, z });
    this.placeCamera(0);
  }

  teleport(x: number, z: number, yaw = 0) {
    this.player.teleport(x, z, yaw);
    this.castK = 0;
    this.caster.visible = false;
    this.view.reset();
    this.handLag.reset();
    this.placeCamera(0);
  }

  /** Spawns a monster `dist` metres ahead of the player, `side` metres to the right. */
  spawnMonster(kind: MonsterKind, dist = 14, side = 0, alerted = false) {
    const f = forward({ yaw: this.player.view.yaw, pitch: 0 });
    return this.monsterMgr.spawn(kind, this.player.pos.x + f.x * dist - f.z * side, this.player.pos.z + f.z * dist + f.x * side, alerted);
  }

  /** Screen position (CSS px) of a world point, or null when it is behind the camera. */
  screenOf(v: THREE.Vector3) {
    const s = v.clone().project(this.camera);
    if (s.z > 1) return null;
    const rect = this.canvas.getBoundingClientRect();
    return { x: rect.left + ((s.x + 1) / 2) * rect.width, y: rect.top + ((1 - s.y) / 2) * rect.height };
  }

  /** World-space box of a building, for automated tests. */
  buildingBox(name: string): THREE.Box3 | null {
    const def = this.destructibles.buildings.find((b) => b.name === name);
    if (!def) return null;
    const box = new THREE.Box3();
    for (const p of this.destructibles.pieces.values()) if (p.building === def.id) box.expandByObject(p.mesh);
    return box.isEmpty() ? null : box;
  }

  /** Counts for the tests and the report: what can break, what has, and what a frame costs. */
  worldStats() {
    const d = this.destructibles;
    const trees = this.env.trees;
    const info = this.renderer.info.render;
    return {
      buildings: d.buildings.length,
      buildingPieces: d.pieces.size,
      baked: d.bakedCount,
      loose: d.looseCount,
      rubble: d.rubbleCount,
      looseAwake: d.awakeCount,
      trees: trees.length,
      treesDown: trees.filter((t) => !t.alive).length,
      shards: this.shards.active,
      shardsAwake: this.shards.awake,
      shardLimit: this.shards.limit,
      // Everything that can come apart: building blocks, plus what each tree breaks into.
      breakable: d.pieces.size + trees.reduce((n, t) => n + this.treePieceCount(t.kind), 0),
      calls: info.calls,
      triangles: info.triangles,
    };
  }

  private treePieceCount(kind: number) {
    let parts = this.partsOf.get(kind);
    if (!parts) this.partsOf.set(kind, (parts = treeParts(TREE_KINDS[kind])));
    return parts.lumps.length + (parts.trunkH > 0 ? 2 : 0);
  }

  rendererInfo() {
    const gl = this.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : String(gl.getParameter(gl.RENDERER));
  }
}

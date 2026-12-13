// The common shape of a spell. Each spell lives in its own module and talks to the game
// only through SpellContext, so spells can be added without touching the game loop.

import type * as THREE from 'three';
import type { Destructibles } from '../destructibles';
import type { Particles } from '../effects';
import type { PostFX } from '../post';
import type { Sfx } from '../audio';
import type { GestureLabel } from '../../tracking/gestures';
import type { SkyRendStroke } from '../../tracking/skyRendSwipe';
import type { VolumeFx } from '../volume';
import type { Bolts } from '../bolts';
import type { MoodId } from '../reaction';

export type SpellId = 'fireball' | 'meteor' | 'singularity' | 'tornado' | 'vortex' | 'storm' | 'sunlance' | 'star' | 'skyrend' | 'eclipse' | 'sunfall' | 'push';

/**
 * How a spell is cast.
 *  instant: one palm push, a Sky Rend swipe, or one click.
 *  charge:  hold (fist, both hands, or the mouse button) to charge, let go to release.
 */
export type CastStyle = 'instant' | 'charge';

/** Where a cast is aimed. Built by the game from the mouse or the tracked hand. */
export interface Aim {
  /** Directed Sky Rend gesture in display NDC (right and up positive). */
  skyRendStroke?: SkyRendStroke;
  /** The eye (camera position). */
  eye: THREE.Vector3;
  /** Unit direction from the eye through the reticle. */
  dir: THREE.Vector3;
  /** Where the spell leaves the staff (world space). */
  origin: THREE.Vector3;
  /** First thing the aim ray hits (terrain, building or monster), or a far point. */
  point: THREE.Vector3;
  /** The ground under (or at) the hit point, for area spells. */
  ground: THREE.Vector3;
}

export type DamageKind = 'fire' | 'arcane';

/** What spells may do to a monster. */
export interface SpellTarget {
  readonly pos: THREE.Vector3;
  readonly radius: number;
  readonly alive: boolean;
  damage(amount: number, kind: DamageKind, from?: THREE.Vector3, knockback?: number): void;
  /** Adds velocity (pulls, updrafts). Heavy monsters resist. */
  push(dv: THREE.Vector3): void;
}

export interface SpellParticles {
  sparks: Particles;
  flames: Particles;
  smoke: Particles;
  dust: Particles;
  mist: Particles;
  ice: Particles;
  leaves: Particles;
  dark: Particles;
}

export interface DebrisApi {
  spawn(pos: THREE.Vector3, vel: THREE.Vector3, size: number, color: THREE.ColorRepresentation, life?: number): void;
  /** Calls back for each live chunk; `impulse` is applied when returned. */
  forEach(cb: (pos: THREE.Vector3, mass: number) => THREE.Vector3 | null): void;
}

export interface GrassApi {
  burn(x: number, z: number, radius: number, amount?: number): void;
  /** Strips the grass to bare earth in a circle, with no heat and no flames. */
  scour?(x: number, z: number, radius: number): void;
}

export interface SpellContext {
  setSunTaken(amount: number): void;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  time: number;
  frameNo: number;
  fx: SpellParticles;
  /** Solid fire, smoke and mist (see volume.ts). */
  vol: VolumeFx;
  /** Lightning. */
  bolts: Bolts;
  destructibles: Destructibles;
  post: PostFX;
  sfx: Sfx;
  /** The one shared spell light (lights are never added at run time). */
  flash: THREE.PointLight;
  groundHeight(x: number, z: number): number;
  /**
   * Shakes the camera. With `at`, the shake falls off with the distance from the player
   * out to `reach` metres (default 70); without it, it is felt in full.
   */
  addShake(amount: number, at?: THREE.Vector3, reach?: number): void;
  /** Asks for a screen mood this frame (0..1); it eases in, and out once nobody asks. */
  mood(id: MoodId, weight: number, at?: THREE.Vector3): void;
  /** Asks for one of the pooled fire lights this frame. */
  light(pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, distance: number): void;
  /** Tips the view up (or, negative, down) by `radians` while asked every frame (looks only: the aim stays put). Eases back by itself. */
  viewLift(radians: number): void;
  /**
   * Pulls the view out behind the caster, who is then drawn floating in the middle of the
   * picture (Almighty Push). Ask every frame: `weight` 0..1 how far out, `raise` 0..1 how far
   * the arms are up, `bursts` a count that goes up by one at each release.
   */
  castView?(weight: number, raise: number, bursts: number): void;
  /** How far the view is tipped right now (radians, up positive): it eases toward what viewLift asked for. */
  readonly viewTip: number;
  /** Widens the view for a moment (speed): 1 = a hard kick. Eases back by itself. */
  fovKick(amount: number): void;
  /** A big hit at `at`: flash, radial blur and colour split, scaled by size and distance. */
  impact(at: THREE.Vector3, size: number, flash?: [number, number, number]): void;
  /**
   * Breaks the scenery near `at`: trees within `radius` come down as logs and leafy lumps
   * thrown with `force` (negative pulls them in). Returns how many trees fell.
   */
  smash(at: THREE.Vector3, radius: number, force: number): number;
  /** Counters the HUD and the tests read. */
  stats: Record<string, number>;
  monsters: SpellTarget[];
  debris: DebrisApi;
  grass: GrassApi;
  player: {
    pos: THREE.Vector3;
    readonly dead: boolean;
    /** True while some spell holds the player in the air (see hover). */
    readonly hovering: boolean;
    /** Holds the player this many metres above where they stood (call every frame); null sets them down. */
    hover(height: number | null): void;
    heal(amount: number): void;
    hurt(amount: number, from?: THREE.Vector3): void;
    /** Carries the player along a ground direction at `speed` m/s for `seconds` (walls still stop it). */
    dash(dx: number, dz: number, speed: number, seconds: number): void;
  };
  /** The live aim (updated every frame): for spells that follow the reticle after the cast. */
  aim: Aim;
  /** True while a second hand is held next to the casting hand (webcam). */
  handsTogether: boolean;
  /**
   * Screen point (NDC, smoothed) half way between the two tracked palms while the Spirit
   * Bomb is gathered with the webcam; null with the mouse.
   */
  handsMid: THREE.Vector2 | null;
  /** Camera-local palm points of the bare hands on show (none while the staff is out). */
  palms: THREE.Vector3[];
  /** Direction from the eye through a screen point (NDC). */
  rayDir(ndc: THREE.Vector2): THREE.Vector3;
}

export interface Spell {
  readonly id: SpellId;
  readonly name: string;
  readonly color: string;
  /** Second colour for the staff orb and its particles. */
  readonly color2: string;
  /** Gesture held to select the spell. */
  readonly gesture: GestureLabel;
  readonly style: CastStyle;
  readonly hint: { hand: string; mouse: string; ready: string };
  /** Seconds to full charge (charge spells). */
  readonly chargeTime?: number;
  /** Radius of the ground marker for area spells (omit for aimed spells). */
  areaRadius?(power: number): number;
  /** Objects whose shaders should be compiled before play (added and removed by the game). */
  warmUp?(ctx: SpellContext): THREE.Object3D[];
  /** Seconds until the spell can be cast again (0 or absent = ready). */
  cooldownLeft?(): number;
  /** Called every frame while this spell is the selected one (idle effects on the staff). */
  held?(ctx: SpellContext, aim: Aim, dt: number): void;
  /** Called every frame while this spell is being charged (`level` 0..1). */
  charging?(ctx: SpellContext, aim: Aim, level: number, dt: number): void;
  /** The charge was dropped without a cast. */
  chargeCancel?(ctx: SpellContext): void;
  /** Instant and charge spells. `power` is 0..1 (1 for instant spells). */
  cast?(ctx: SpellContext, aim: Aim, power: number): boolean | void;
  update(ctx: SpellContext, dt: number): void;
  /** Removes everything in flight (R key, respawn). */
  reset(ctx: SpellContext): void;
}

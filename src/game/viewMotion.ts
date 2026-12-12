// What moving does to the view, as pure math: head bob tied to the stride, a slight roll
// into a sidestep or a turn, a wider view at a sprint, a dip on landing, the shake
// (trauma), and the way the staff and the hands trail a little behind a fast turn.
// All of it is added to the camera, never to the eye the aim ray starts from, so none of
// it moves where a spell goes. With `reduced` on (for players that motion makes ill) the
// bob, the roll and the widening are exactly zero and the rest is turned well down.

import { Spring } from './anim';
import { TURN_SPEED } from './aim';
import { landImpact, SPRINT, WALK } from './movement';

const DEG = Math.PI / 180;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export const VIEW = {
  /** Metres the eye rises and falls with each step at a walk, and sways to each side. */
  bobY: 0.026,
  bobX: 0.014,
  /** A sprint bobs this much more. */
  bobSprint: 0.55,
  /** Radians of roll at a full sidestep, and at a full keyboard turn. */
  rollStrafe: 1.3 * DEG,
  rollTurn: 1.0 * DEG,
  rollMax: 2 * DEG,
  /** Degrees the view widens by at a full sprint. */
  sprintFov: 5,
  /** Metres the view dips on the hardest landing. */
  dip: 0.17,
  /** What is left of the dip and the shake with reduced motion on. */
  reducedDip: 0.3,
  reducedShake: 0.4,
};

/**
 * Where the stride puts the eye: `phase` is the stride (a step falls every half turn),
 * `amount` 0..1 how much of the bob is on. The eye is lowest as each foot comes down and
 * swings once to each side over two steps.
 */
export function bobOffset(phase: number, amount: number, out = { x: 0, y: 0 }) {
  out.x = Math.sin(phase) * VIEW.bobX * amount;
  out.y = -Math.cos(phase * 2) * VIEW.bobY * amount;
  return out;
}

/** Roll (radians, positive tips the head to the left) for a sidestep speed (m/s, right positive) and a turn rate (rad/s, left positive). */
export function rollFor(strafe: number, turn: number) {
  // Lean the way you go: right for a step right, into the bend of a turn.
  const r = (-clamp(strafe / WALK, -1.5, 1.5)) * VIEW.rollStrafe + clamp(turn / TURN_SPEED, -1.3, 1.3) * VIEW.rollTurn;
  return clamp(r, -VIEW.rollMax, VIEW.rollMax);
}

/** How much of the sprint's wider view is on, 0..1, from the ground speed. */
export function sprintShare(speed: number) {
  return clamp((speed - WALK) / (SPRINT - WALK), 0, 1);
}

export interface ViewFrame {
  /** Ground speed, m/s. */
  speed: number;
  grounded: boolean;
  /** Speed to the right of where the view faces, m/s. */
  strafe: number;
  /** How fast the view turns, rad/s, left positive. */
  turn: number;
  /** Where the stride is (radians). */
  stride: number;
  /** A dash is under way: the bob rests. */
  dashing: boolean;
  /** Reduced motion: no bob, no roll, no widening. */
  reduced: boolean;
  /** No roll (a webcam hand is aiming off-centre, where a rolled view would slide out from under the reticle). */
  level: boolean;
}

/** View offsets for this frame: metres to the right and up, roll in radians, degrees of extra field of view. */
export interface ViewOffsets {
  x: number;
  y: number;
  roll: number;
  fov: number;
}

/**
 * The camera's side of walking. Feed it every frame; `land` and `jump` are the events.
 * Everything eases, so nothing pops when the player starts, stops or leaves the ground.
 */
export class ViewMotion {
  readonly out: ViewOffsets = { x: 0, y: 0, roll: 0, fov: 0 };
  /** How much of the bob is on, 0..1 and a little over at a sprint. */
  private amp = 0;
  private roll = new Spring(2.6, 1);
  /** The landing dip: a spring that is knocked down and comes back with one small rebound. */
  private dip = new Spring(3.1, 0.6);
  private fov = 0;
  private bob = { x: 0, y: 0 };

  step(dt: number, f: ViewFrame): ViewOffsets {
    const o = this.out;
    const moving = f.grounded && !f.dashing ? Math.min(1, f.speed / WALK) + sprintShare(f.speed) * VIEW.bobSprint : 0;
    const ease = (rate: number) => 1 - Math.exp(-Math.max(0, dt) * rate);
    this.amp += (moving - this.amp) * ease(moving > this.amp ? 7 : 10);
    const dip = clamp(this.dip.step(0, dt), -0.3, 0.08);
    const wantRoll = f.reduced || f.level ? 0 : rollFor(f.strafe, f.turn);
    const roll = this.roll.step(wantRoll, dt);
    const wantFov = f.reduced ? 0 : sprintShare(f.speed) * VIEW.sprintFov;
    this.fov += (wantFov - this.fov) * ease(wantFov > this.fov ? 5 : 3.5);
    if (f.reduced) {
      o.x = 0;
      o.y = dip * VIEW.reducedDip;
      o.roll = 0;
      o.fov = 0;
      return o;
    }
    bobOffset(f.stride, this.amp, this.bob);
    o.x = this.bob.x;
    o.y = this.bob.y + dip;
    o.roll = Math.abs(roll) < 1e-5 ? 0 : roll;
    o.fov = this.fov < 1e-3 ? 0 : this.fov;
    return o;
  }

  /** The feet came down at `fallSpeed` m/s: the view is knocked down by how hard that was. */
  land(fallSpeed: number) {
    const k = landImpact(fallSpeed);
    // An impulse: the spring turns it into a dip of about `VIEW.dip` at k = 1.
    this.dip.v -= k * VIEW.dip * DIP_KICK;
  }

  /** Pushing off: the view sinks a hair as the legs load. */
  jump() {
    this.dip.v -= 0.02 * DIP_KICK;
  }

  /** How much of the bob is on right now (0 at rest and in the air). */
  get bobAmount() {
    return this.amp;
  }

  /** Still, level and unwidened at once (teleport, respawn). */
  reset() {
    this.amp = 0;
    this.fov = 0;
    this.roll.snap(0);
    this.dip.snap(0);
    this.out.x = this.out.y = this.out.roll = this.out.fov = 0;
  }
}

/** Speed to give the dip spring for one metre of dip (found from the spring's own shape: 3.1 Hz, damping 0.6). */
const DIP_KICK = 39;

/**
 * Camera shake as trauma: every knock adds to it, it drains by itself, and the shake is
 * its square, so a string of small knocks stays a tremor and only a big one rattles the view.
 */
export class Trauma {
  /** 0..1. */
  value = 0;

  add(amount: number) {
    if (amount > 0) this.value = Math.min(1, this.value + amount);
  }

  /** Drains for `dt` seconds (faster the more there is), then returns the shake: trauma squared. */
  step(dt: number) {
    if (this.value > 0 && dt > 0) this.value = Math.max(0, this.value - dt * (0.9 + this.value * 1.1));
    return this.value * this.value;
  }

  reset() {
    this.value = 0;
  }
}

/**
 * Three wobbles in -1..1 for the shake at time `t`: side, up and roll. A few fast sines
 * each: a shudder with weight, not white noise, and the same for the same `t`.
 */
export function shakeNoise(t: number, out = { x: 0, y: 0, r: 0 }) {
  out.x = Math.sin(t * 61.3) * 0.6 + Math.sin(t * 37.1 + 1.7) * 0.4;
  out.y = Math.sin(t * 53.7 + 0.6) * 0.6 + Math.sin(t * 29.9 + 4.1) * 0.4;
  out.r = Math.sin(t * 47.3 + 2.2) * 0.6 + Math.sin(t * 23.3 + 0.3) * 0.4;
  return out;
}

/**
 * How what is held trails the view: turn fast and the staff or the hands lag a little the
 * other way, jump and they sink, fall and they float up, land and they bump down. In
 * metres, to the right and up, in view space.
 */
export class HandLag {
  readonly out = { x: 0, y: 0 };
  private sx = new Spring(3.4, 0.7);
  private sy = new Spring(3.4, 0.7);

  /** `turn`, `tilt`: how fast the view turns left and tips up (rad/s). `rise`: vertical speed, m/s. */
  step(dt: number, turn: number, tilt: number, rise: number) {
    const x = clamp(turn, -4, 4) * 0.006;
    const y = -clamp(tilt, -3, 3) * 0.006 - clamp(rise, -12, 12) * 0.0022;
    this.out.x = this.sx.step(x, dt);
    this.out.y = this.sy.step(y, dt);
    return this.out;
  }

  /** A landing bumps what is held down. */
  land(fallSpeed: number) {
    this.sy.v -= landImpact(fallSpeed) * 0.9;
  }

  reset() {
    this.sx.snap(0);
    this.sy.snap(0);
    this.out.x = this.out.y = 0;
  }
}

export const REDUCED_MOTION_KEY = 'wristcast.reducedMotion';

/** The player's own stored choice for reduced motion, or null when they have made none (follow the browser). */
export function loadReducedMotion(): boolean | null {
  try {
    const v = localStorage.getItem(REDUCED_MOTION_KEY);
    return v === '1' ? true : v === '0' ? false : null;
  } catch {
    return null;
  }
}

/** Stores the choice; null forgets it (back to following the browser). */
export function saveReducedMotion(on: boolean | null) {
  try {
    if (on === null) localStorage.removeItem(REDUCED_MOTION_KEY);
    else localStorage.setItem(REDUCED_MOTION_KEY, on ? '1' : '0');
  } catch {
    /* private mode or blocked storage: the choice just lasts this session */
  }
}

/** What the browser says the player asked their system for. */
export function prefersReducedMotion() {
  try {
    return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

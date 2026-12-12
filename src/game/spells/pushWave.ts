// Almighty Push, the part that is only numbers: how much charge it needs, how wide the wave
// is and how its front moves, what the front has reached at a given moment, the order of
// the release (stillness, wave, watching, coming down), and who may lift the caster.
// Pure, so it can be tested without a scene.

import { Levitation } from '../levitate';

/** Below this share of a full charge the cast is refused and the caster floats down. */
export const PUSH_MIN_CHARGE = 0.35;
/** Seconds of rest after a cast. */
export const PUSH_COOLDOWN = 28;
/**
 * Seconds of stillness between letting go and the wave leaving: the held breath, and the
 * gap the sound falls silent in (the largest hits are given about 0.3 s of it).
 */
export const PUSH_STILL = 0.3;
/** Seconds the caster hangs after the wave has stopped, to watch. */
export const PUSH_WATCH = 1.7;
/** Metres the caster is lifted, and seconds up and down. Faster up than the charge, so even a small push leaves from high. */
export const PUSH_TOP = 38;
export const PUSH_RISE = 2.4;
export const PUSH_DESCEND = 3.2;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** True when a release at `power` (0..1) is enough for a push. */
export function pushCastable(power: number) {
  return power >= PUSH_MIN_CHARGE - 1e-6;
}

/** 0 at the smallest push that can be cast, 1 at a full charge. */
export function pushShare(power: number) {
  return clamp01((power - PUSH_MIN_CHARGE) / (1 - PUSH_MIN_CHARGE));
}

/** How far the wave reaches (m): 60 at the smallest push, 120 at a full charge. */
export function pushRadius(power: number) {
  return 60 + 60 * pushShare(power);
}

/** Seconds the front takes to reach its edge: 1.5 for the smallest push, 2.5 for the full one. */
export function pushTravel(power: number) {
  return 1.5 + pushShare(power);
}

/**
 * Radius of the ring drawn on the ground while the charge builds. Below the minimum it
 * grows toward the smallest push (it is not a promise yet); from there on it is the reach.
 */
export function pushRingRadius(level: number) {
  const l = clamp01(level);
  if (l >= PUSH_MIN_CHARGE) return pushRadius(l);
  const k = l / PUSH_MIN_CHARGE;
  return 60 * (0.25 + 0.75 * k * (2 - k));
}

/** How hard the front brakes on its way out: 1 would be a steady pace. */
const BRAKE = 1.7;

/** Where the front is `t` seconds after it left (m from the centre). It starts fast and slows to a stop at `radius`. */
export function frontRadius(t: number, radius: number, travel: number) {
  if (!(t > 0) || !(travel > 0)) return 0;
  const u = Math.min(1, t / travel);
  return radius * (1 - Math.pow(1 - u, BRAKE));
}

/** Speed of the front at `t` (m/s). */
export function frontSpeed(t: number, radius: number, travel: number) {
  if (!(travel > 0) || t < 0 || t >= travel) return 0;
  return ((BRAKE * radius) / travel) * Math.pow(1 - t / travel, BRAKE - 1);
}

/** True once the front, `t` seconds out, has reached something `dist` metres from the centre. */
export function reached(dist: number, t: number, radius: number, travel: number) {
  return dist <= radius && dist <= frontRadius(t, radius, travel);
}

/**
 * True when the front went over something `dist` metres out between two frames (`prev` and
 * `now` are the front's radius then and now). Start `prev` below zero so the very centre counts.
 */
export function crossed(dist: number, prev: number, now: number) {
  return dist > prev && dist <= now;
}

/**
 * Everything the wave will reach, nearest first, handed out as the front arrives. Filled
 * once at the release, so no frame has to look at the whole world again.
 */
export class Sweep<T> {
  private items: T[] = [];
  private dist: number[] = [];
  private next = 0;

  /** Keeps what lies within `radius`, sorted by distance. */
  load(all: Iterable<T>, distance: (item: T) => number, radius: number) {
    const found: { d: number; item: T }[] = [];
    for (const item of all) {
      const d = distance(item);
      if (d <= radius) found.push({ d, item });
    }
    found.sort((a, b) => a.d - b.d);
    this.items = found.map((f) => f.item);
    this.dist = found.map((f) => f.d);
    this.next = 0;
  }

  /** Total loaded, and how many the front has not reached yet. */
  get size() {
    return this.items.length;
  }
  get left() {
    return this.items.length - this.next;
  }

  /**
   * Calls `hit` for each item the front (now at `front` metres) has reached and that was
   * not handed out before, nearest first, at most `max` of them. Returns how many.
   */
  take(front: number, hit: (item: T, dist: number) => void, max = Infinity) {
    let n = 0;
    while (this.next < this.items.length && n < max && this.dist[this.next] <= front) {
      hit(this.items[this.next], this.dist[this.next]);
      this.next++;
      n++;
    }
    return n;
  }

  clear() {
    this.items = [];
    this.dist = [];
    this.next = 0;
  }
}

export type PushPhase = 'idle' | 'gather' | 'still' | 'wave' | 'watch' | 'settle';

/**
 * What the release is doing `age` seconds after the hands opened: held still, the wave on
 * its way out, the caster watching, or over (the caster comes down while the dust settles).
 */
export function releasePhase(age: number, power: number): Exclude<PushPhase, 'idle' | 'gather'> {
  if (age < PUSH_STILL) return 'still';
  if (age < PUSH_STILL + pushTravel(power)) return 'wave';
  if (age < PUSH_STILL + pushTravel(power) + PUSH_WATCH) return 'watch';
  return 'settle';
}

/**
 * Whether the push wants the caster in the air: while the charge builds, and from the
 * release until the watching is over. A caster who died in the middle of it stays down
 * when they come back, though the wave goes on.
 */
export function pushHolds(phase: PushPhase, fallen: boolean) {
  if (phase === 'gather') return true;
  return !fallen && (phase === 'still' || phase === 'wave' || phase === 'watch');
}

/** Seconds from the release until the caster starts to come down. */
export function pushAloft(power: number) {
  return PUSH_STILL + pushTravel(power) + PUSH_WATCH;
}

/** Share of the blocks thrown high instead of far: they are the pieces still falling once the wave has gone. */
export const PUSH_LOFTED = 0.14;

/** How a torn-up block leaves: metres a second outward and upward, and seconds in the air over level ground. */
export interface PushThrow {
  out: number;
  up: number;
  air: number;
  lofted: boolean;
}

/**
 * The throw of a block the front reaches `t` seconds after leaving, `dist` metres out. Most
 * are thrown so that they come down near the rim (the wreck travels behind the front and
 * ends as a ring at the edge of the circle); a few go high and land late, inside it. None
 * lands ahead of the front by more than a few metres. `u` and `v` are two random numbers in
 * 0..1. `gravity` is the physics' own.
 */
export function pushThrow(dist: number, t: number, radius: number, travel: number, u: number, v: number, into: PushThrow, gravity = 12) {
  const lofted = v < PUSH_LOFTED;
  const up = lofted ? 21 + 11 * u : 7 + 9 * u;
  const air = (2 * up) / gravity;
  const aim = lofted ? dist + Math.max(0, radius - dist) * (0.1 + 0.5 * u) : radius * (0.82 + 0.26 * u);
  // Where the front will be when the block comes down: it does not get past that.
  const land = Math.max(dist, Math.min(aim, frontRadius(t + air, radius, travel)));
  // At least a walking pace outward, so nothing goes straight up and comes straight down.
  into.out = Math.max(PUSH_DRIFT, (land - dist) / air);
  into.up = up;
  into.air = air;
  into.lofted = lofted;
  return into;
}
/** The slowest a thrown block moves outward (m/s). */
export const PUSH_DRIFT = 3;

/**
 * A building the wave only clips is left standing: under this share of its blocks inside
 * the circle, none of them is touched. (Otherwise a corner torn off the castle would bring
 * the whole of it down.)
 */
export const PUSH_CLIP = 0.3;
export function pushSpares(inside: number, total: number) {
  return total > 0 && inside < total * PUSH_CLIP;
}

/** Share of the full damage a monster takes `dist` metres out: all of it under the caster, half at the edge. */
export function pushFalloff(dist: number, radius: number) {
  if (dist > radius) return 0;
  return 1 - 0.5 * clamp01(dist / radius);
}

/**
 * The caster's height, and the rule that keeps two spells from fighting over it.
 * `player.hover` has no owner: whoever calls it last in a frame wins, and a `hover(null)`
 * from one spell would drop a caster that another is holding. So Push only ever touches the
 * height while it is the one that lifted the caster: it does not begin while another spell
 * (the Spirit Bomb) has them in the air, and it sets them down only if it took them up.
 */
export class PushHover {
  readonly lev = new Levitation(PUSH_TOP, PUSH_RISE, PUSH_DESCEND, 0.28);
  /** Another spell is carrying the caster: Push has to wait until they are down. */
  blocked = false;
  /** Metres Push holds the caster at now (0 when it does not). */
  height = 0;

  /** True while Push itself has the caster off the ground. */
  get mine() {
    return this.lev.active;
  }

  /**
   * `wantUp`: the spell wants the caster in the air (gathering, the wave, watching).
   * `aloft`: somebody (anybody) is carrying the caster right now. `hover` is the player's.
   */
  update(dt: number, wantUp: boolean, aloft: boolean, dead: boolean, hover: (height: number | null) => void) {
    if (dead) {
      // The fall takes the caster out of the air by itself (see Player.hurt).
      this.lev.reset();
      this.blocked = false;
      this.height = 0;
      return 0;
    }
    this.blocked = aloft && !this.lev.active;
    const was = this.lev.active;
    this.height = this.lev.update(dt, wantUp && !this.blocked);
    if (this.lev.active) hover(this.height);
    else if (was) {
      this.height = 0;
      hover(null);
    }
    return this.height;
  }

  reset() {
    this.lev.reset();
    this.blocked = false;
    this.height = 0;
  }
}

// How the player moves, as pure math, so every rule can be unit-tested without physics:
// getting up to speed and skidding to a stop, steering in the air, gravity that falls
// faster than it rises, the jump rules (coyote time, a remembered press, a second jump in
// the air, a short hop on a short press), the dash curve and its rules, and the tap of
// the sprint key that asks for a dash. player.ts moves the capsule with these.

export const WALK = 5.2;
export const SPRINT = 9.4;

export const MOVE = {
  /** m/s² toward the wished velocity on the ground: walking pace in under a tenth of a second. */
  accel: 56,
  /** m/s² when the keys ask for the other way: a turn-around is sharper than a start. */
  brake: 80,
  /** m/s² with no key held: a short skid (0.4 m from a walk, 1.4 m from a sprint). */
  friction: 32,
  /** m/s² of steering in the air: about a quarter of the ground's. */
  airAccel: 15,
  /** 1/s: how fast speed bleeds away in the air with no key held. */
  airDrag: 2,
};

export const JUMP = {
  /** m/s up: 1.55 m high when the key is held. */
  speed: 8.8,
  /** m/s up for the second jump, whatever the fall speed was. */
  airSpeed: 8,
  gravity: 25,
  /** Gravity is this much stronger on the way down. */
  fall: 1.4,
  /** And this much stronger on the way up once the key is let go: a short press is a short hop. */
  release: 1.6,
  /** Seconds a jump always rises at full strength, so the shortest tap is still a real jump (1.25 m). */
  minHold: 0.1,
  /** Seconds after walking off an edge in which a jump still counts as from the ground. */
  coyote: 0.1,
  /** Seconds a press is remembered: pressed just before landing, it jumps on landing. */
  buffer: 0.12,
  airJumps: 1,
  /** m/s: the fastest fall. */
  terminal: 45,
};

export const DASH = {
  /** Metres thrown, in `time` seconds. */
  distance: 6.4,
  time: 0.18,
  /** Seconds from one dash to the next. */
  cooldown: 1.2,
  /** The sprint key down and up again within this many seconds is a tap. */
  tap: 0.2,
  /** Seconds a tap is remembered while the dash is not ready yet. */
  buffer: 0.15,
  /** m/s carried out of the dash, so it runs on into a walk instead of stopping dead. */
  exit: WALK,
  /**
   * Metres of dash the character controller is asked for at a time. In one piece (a metre
   * or more a frame) the capsule slides up the bevel of a kerb or the lip of the bridge
   * like a ramp and is thrown half a metre into the air; in walking-sized pieces it steps
   * up and follows the ground as a walk does.
   */
  stride: 0.15,
  /** The most pieces in one frame (a very slow frame takes longer ones). */
  maxParts: 32,
};

/** Anything with a ground-plane velocity (the player's THREE.Vector3 fits). */
export interface Flat {
  x: number;
  z: number;
}

/** Moves `v` toward (tx, tz) by at most `step`. */
function toward(v: Flat, tx: number, tz: number, step: number) {
  const dx = tx - v.x, dz = tz - v.z;
  const d = Math.hypot(dx, dz);
  if (d <= step || d < 1e-9) {
    v.x = tx;
    v.z = tz;
  } else {
    v.x += (dx / d) * step;
    v.z += (dz / d) * step;
  }
  return v;
}

/**
 * One step of ground velocity. `wishX`, `wishZ` is where the keys point (length 0..1),
 * `top` the speed they ask for. Quick to start, sharper to reverse, and with no key a
 * steady brake to a stop. Changes `v` and returns it.
 */
export function groundVelocity(v: Flat, wishX: number, wishZ: number, top: number, dt: number) {
  if (!(dt > 0)) return v;
  if (Math.hypot(wishX, wishZ) < 1e-3) return toward(v, 0, 0, MOVE.friction * dt);
  const against = v.x * wishX + v.z * wishZ < 0;
  return toward(v, wishX * top, wishZ * top, (against ? MOVE.brake : MOVE.accel) * dt);
}

/**
 * One step of velocity in the air. The keys steer at a fraction of the ground's grip and
 * never brake speed already carried their way (a sprint jump, a shove, the end of a
 * dash); they cannot add speed past `top` either. With no key the speed bleeds off slowly.
 */
export function airVelocity(v: Flat, wishX: number, wishZ: number, top: number, dt: number) {
  if (!(dt > 0)) return v;
  const wl = Math.hypot(wishX, wishZ);
  if (wl < 1e-3) {
    const k = Math.exp(-MOVE.airDrag * dt);
    v.x *= k;
    v.z *= k;
    return v;
  }
  const dx = wishX / wl, dz = wishZ / wl;
  const along = v.x * dx + v.z * dz;
  const speed = Math.max(top * wl, along);
  return toward(v, dx * speed, dz * speed, MOVE.airAccel * dt);
}

/**
 * Gravity for this frame (m/s², positive pulls down). Falling is faster than rising, and a
 * jump whose key was let go early (`shortHop`) is pulled back sooner.
 */
export function gravityFor(vy: number, shortHop: boolean) {
  if (vy <= 0) return JUMP.gravity * JUMP.fall;
  return shortHop ? JUMP.gravity * JUMP.release : JUMP.gravity;
}

export type JumpKind = 'ground' | 'air';

/**
 * The jump rules. Feed it every frame; it answers with the jump to start now, if any.
 * - Coyote time: for a moment after walking off an edge a press still jumps from the ground.
 * - Buffer: a press that cannot jump yet is remembered for a moment (just before landing).
 * - One more jump in the air, given back on landing.
 * - A short press makes a short hop: see `shortHop`.
 */
export class Jumper {
  /** Seconds since the feet were last on the ground. */
  private sinceGround = 0;
  /** Seconds the last press is still remembered for. */
  private buffer = 0;
  /** Left the ground by jumping: there is no coyote jump after that. */
  private jumped = false;
  /** Rising from a jump (not from a shove). */
  private rising = false;
  private let = false;
  private sinceJump = 99;
  airJumps = JUMP.airJumps;

  /**
   * `grounded`: on the ground as this frame begins. `pressed`: the key went down since the
   * last frame. `held`: it is still down. `vy`: vertical speed.
   */
  update(dt: number, grounded: boolean, pressed: boolean, held: boolean, vy: number): JumpKind | null {
    if (grounded) {
      this.sinceGround = 0;
      this.jumped = false;
      this.airJumps = JUMP.airJumps;
    } else this.sinceGround += dt;
    this.sinceJump += dt;
    // The rise is over at the top (or on the ground again): the short hop only shapes the way up.
    if (this.rising && (vy <= 0 || (grounded && this.sinceJump > 0.05))) this.rising = false;
    if (this.rising && !held) this.let = true;
    this.buffer = pressed ? JUMP.buffer : Math.max(0, this.buffer - dt);
    if (this.buffer <= 0) return null;
    let kind: JumpKind | null = null;
    if (!this.jumped && this.sinceGround <= JUMP.coyote) kind = 'ground';
    else if (!grounded && this.airJumps > 0) {
      this.airJumps--;
      kind = 'air';
    }
    if (!kind) return null;
    this.buffer = 0;
    this.jumped = true;
    this.rising = true;
    this.let = !held;
    this.sinceJump = 0;
    return kind;
  }

  /** True while a jump is still rising with its key let go, past the part every jump gets in full. */
  get shortHop() {
    return this.rising && this.let && this.sinceJump >= JUMP.minHold;
  }

  /** A shove took over (a hit, a blast): what follows is not a jump to cut short. */
  shoved() {
    this.rising = false;
  }

  /** Forget everything (teleport, respawn, carried by a spell): no press waits, the air jump is back. */
  reset() {
    this.sinceGround = 0;
    this.buffer = 0;
    this.jumped = false;
    this.rising = false;
    this.let = false;
    this.sinceJump = 99;
    this.airJumps = JUMP.airJumps;
  }
}

/** How fast the dash leaves the gate against how gently it ends: 0 = even speed, 1 = stops dead at the end. */
const DASH_EASE = 0.8;

/**
 * Share of the dash's distance (0..1) covered after share `u` of its time: most of the way
 * in the first half, arriving at about running pace. The dash is moved by the difference
 * between two readings of this, so a slow frame cannot carry the player further than asked.
 */
export function dashCurve(u: number) {
  const t = Math.min(1, Math.max(0, u));
  return t * (1 + DASH_EASE * (1 - t));
}

/**
 * The dash rules: a tap asks, the cooldown and the air rule answer. One dash per airtime;
 * on the ground only the cooldown limits it. A tap a moment too early is remembered.
 */
export class Dasher {
  /** Seconds until the next dash is ready. */
  cooldown = 0;
  private airUsed = false;
  private want = 0;

  /** The cooldown runs in real time, also while the player is down or carried by a spell. */
  tick(dt: number) {
    this.cooldown = Math.max(0, this.cooldown - dt);
  }

  /**
   * `tapped`: the sprint key was tapped since the last frame. `able`: nothing else is
   * moving the player (no spell dash in progress). True when a dash starts now.
   */
  update(dt: number, tapped: boolean, grounded: boolean, able: boolean) {
    if (grounded) this.airUsed = false;
    this.want = tapped ? DASH.buffer : Math.max(0, this.want - dt);
    if (this.want <= 0 || !able || this.cooldown > 0 || (!grounded && this.airUsed)) return false;
    this.want = 0;
    this.cooldown = DASH.cooldown;
    if (!grounded) this.airUsed = true;
    return true;
  }

  /** Drops a remembered tap (while a spell carries the player, nothing may fire on set-down). */
  forget() {
    this.want = 0;
  }

  reset() {
    this.cooldown = 0;
    this.airUsed = false;
    this.want = 0;
  }
}

/**
 * A tap of a key that also has a held meaning (Shift: hold to sprint, tap to dash). The
 * dash fires on the release, and only when the key came up again within `window` seconds
 * with no other key pressed meanwhile, so holding it to sprint, or Shift with "?" or a
 * digit, can never dash by accident. Times are in seconds, from any clock.
 */
export class TapDetector {
  private held = false;
  private downAt = 0;
  private spoiled = false;
  constructor(public window = DASH.tap) {}

  /** The key went down or came up at `now`. True when this release completes a tap. */
  set(down: boolean, now: number) {
    if (down) {
      if (!this.held) {
        this.held = true;
        this.downAt = now;
        this.spoiled = false;
      }
      return false;
    }
    const tap = this.held && !this.spoiled && now - this.downAt <= this.window;
    this.held = false;
    return tap;
  }

  /** Another key was pressed, or the window lost focus: this press is not a tap any more. */
  cancel() {
    this.spoiled = true;
  }
}

/**
 * How far the stride moves on per metre walked (radians; a step falls every half turn).
 * A sprint takes longer strides, so its steps and its head bob do not turn into a rattle:
 * 2.6 steps a second at a walk, 3.4 at a sprint.
 */
export function strideRate(speed: number) {
  const k = Math.min(1, Math.max(0, (speed - WALK) / (SPRINT - WALK)));
  return 1.55 - 0.4 * k;
}

/**
 * How hard a landing is, 0..1, from the speed of the fall (m/s): stepping off a kerb is
 * nothing, a plain jump (about 10 m/s) barely registers, the second jump's landing is
 * felt, a drop from a roof (20 m/s and more) is a hard one.
 */
export function landImpact(fallSpeed: number) {
  return Math.min(1, Math.max(0, (fallSpeed - 8) / 14));
}

/** Landings at least this hard kick up dust; harder than `LAND_SHAKE` they shake the view too. A plain jump is under both. */
export const LAND_DUST = 0.25;
export const LAND_SHAKE = 0.55;

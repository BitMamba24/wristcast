// The player: a capsule moved by Rapier's kinematic character controller (walk, sprint,
// jump and jump again in the air, dash, slide along walls, step over rubble), view angles,
// health, and respawn. The rules of the moves themselves are pure math in movement.ts.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { easeTurn, forward, type ViewAngles } from './aim';
import { airVelocity, DASH, dashCurve, Dasher, gravityFor, groundVelocity, JUMP, Jumper, SPRINT, strideRate, WALK } from './movement';
import { SPAWN, WALK_LIMIT, WATER_LEVEL } from './world/heightmap';

export interface MoveInput {
  /** -1..1, forward positive. */
  forward: number;
  /** -1..1, right positive. */
  right: number;
  sprint: boolean;
  /** The jump key went down since the last step. */
  jump: boolean;
  /** Keyboard turn, -1..1, left positive. */
  turn: number;
  /** The jump key is still down: let go early, the jump is lower. Left out, every jump is a full one. */
  jumpHeld?: boolean;
  /** The sprint key was tapped since the last step: dash. */
  dash?: boolean;
}

const RADIUS = 0.32;
const HALF_HEIGHT = 0.5;
/** The gap the character controller keeps between the capsule and the world. */
const SKIN = 0.04;
/** The steepest slope the capsule walks up (degrees), and the least a floor's normal points up. */
const MAX_CLIMB = 56;
const FLOOR_NORMAL = Math.cos((MAX_CLIMB * Math.PI) / 180);
export const EYE_HEIGHT = 1.62;

export class Player {
  /** Feet position. */
  readonly pos = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  view: ViewAngles = { yaw: 0, pitch: 0 };
  hp = 100;
  readonly maxHp = 100;
  dead = false;
  /** Takes no damage (screenshots and tests). */
  invulnerable = false;
  grounded = true;
  inWater = false;
  kills = 0;
  deaths = 0;
  /** Metres walked (for tests and footstep timing). */
  walked = 0;
  /** 0..1, decays: drives the red screen flash. */
  hurtFlash = 0;
  /** Direction the last hit came from (world space), for the damage indicator. */
  readonly hurtFrom = new THREE.Vector3();
  private sinceHurt = 99;
  private respawnIn = 0;
  private body!: RAPIER.RigidBody;
  collider!: RAPIER.Collider;
  private controller!: RAPIER.KinematicCharacterController;
  private bob = 0;
  private turnRate = 0;
  /** How fast the keys are turning the view right now (rad/s, left positive). */
  get turning() {
    return this.turnRate;
  }
  private jumper = new Jumper();
  private dasher = new Dasher();
  /** Seconds until the next dash is ready (0 = ready). */
  get dashReadyIn() {
    return this.dasher.cooldown;
  }
  /** Jumps left in the air (given back on landing). */
  get airJumpsLeft() {
    return this.jumper.airJumps;
  }
  /** Where the stride is (radians; a step falls every half turn). The head bob reads it. */
  get stride() {
    return this.bob;
  }
  /** Metres a spell is holding the player above `hoverBase`; null on foot. */
  private hoverH: number | null = null;
  private hoverBase = 0;
  /** True while a spell carries the player through the air: no walking, no gravity. */
  get hovering() {
    return this.hoverH !== null;
  }
  /**
   * Holds the player `height` metres above where they stood when it began (call it every
   * frame with the new height). Null, or a height of 0 or less, puts them back on their
   * feet there, standing: there is no fall, so no landing thump and nothing to hurt.
   */
  hover(height: number | null) {
    if (this.dead) height = null;
    if (height !== null && height > 0) {
      if (this.hoverH === null) {
        this.hoverBase = this.pos.y;
        this.dashT = 0;
        this.moveDash = false;
      }
      this.hoverH = height;
    } else if (this.hoverH !== null) {
      this.hoverH = null;
      this.place(this.hoverBase);
      this.vel.set(0, -1, 0);
      this.grounded = true;
      // Set down as if they had never left: no press or tap from up there fires now.
      this.jumper.reset();
      this.dasher.forget();
    }
  }
  private place(feetY: number) {
    this.pos.y = feetY;
    this.center.set(this.pos.x, feetY + HALF_HEIGHT + RADIUS, this.pos.z);
    this.body.setNextKinematicTranslation(this.center);
  }
  /**
   * Where the capsule's centre is now. The physics body only moves on a physics step (60 Hz),
   * so on a 120 Hz display its translation is stale every other frame; reading it back would
   * halve the walking speed.
   */
  private center = new THREE.Vector3();
  onDeath?: () => void;
  onRespawn?: () => void;
  onHurt?: (amount: number) => void;
  onStep?: () => void;
  onLand?: (speed: number) => void;
  onJump?: () => void;
  /** The second jump, in the air. */
  onAirJump?: () => void;
  /** A dash began (the player's own, not a spell's lunge); the next is ready in `readyIn` seconds. */
  onDash?: (readyIn: number) => void;

  constructor(world: RAPIER.World, private ground: (x: number, z: number) => number) {
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);
    this.controller = world.createCharacterController(SKIN);
    this.controller.enableAutostep(0.5, 0.2, false);
    this.controller.enableSnapToGround(0.45);
    this.controller.setMaxSlopeClimbAngle((MAX_CLIMB * Math.PI) / 180);
    this.controller.setMinSlopeSlideAngle((62 * Math.PI) / 180);
    this.controller.setApplyImpulsesToDynamicBodies(false);
    this.teleport(SPAWN.x, SPAWN.z, 0);
  }

  teleport(x: number, z: number, yaw = this.view.yaw, pitch = 0) {
    this.pos.set(x, this.ground(x, z) + 0.02, z);
    this.vel.set(0, 0, 0);
    this.hoverH = null;
    // A dash in progress ends here: it must not carry on from the new place.
    this.dashT = 0;
    this.moveDash = false;
    this.jumper.reset();
    this.dasher.reset();
    this.turnRate = 0;
    this.view = { yaw, pitch };
    this.center.set(x, this.pos.y + HALF_HEIGHT + RADIUS, z);
    this.body.setTranslation(this.center, true);
    this.body.setNextKinematicTranslation(this.center);
  }

  /**
   * The steady eye: where the aim ray starts. Head bob, the dip of a landing and the shake
   * are added to the camera only (game.ts), so they never move where a spell goes.
   */
  eye(out = new THREE.Vector3()) {
    return out.set(this.pos.x, this.pos.y + EYE_HEIGHT, this.pos.z);
  }

  /** Sideways sway of the held staff while walking. */
  get sway() {
    const speed = Math.hypot(this.vel.x, this.vel.z);
    return Math.sin(this.bob) * Math.min(1, speed / WALK) * (this.grounded ? 1 : 0.2);
  }

  get speed() {
    return Math.hypot(this.vel.x, this.vel.z);
  }

  step(dt: number, input: MoveInput) {
    this.hurtFlash = Math.max(0, this.hurtFlash - dt * 1.6);
    this.sinceHurt += dt;
    // The dash comes back in real time, also while the player is down or carried by a spell.
    this.dasher.tick(dt);
    if (this.dead) {
      this.respawnIn -= dt;
      if (this.respawnIn <= 0) this.respawn();
      return;
    }
    if (this.sinceHurt > 5 && this.hp < this.maxHp) this.hp = Math.min(this.maxHp, this.hp + dt * 5);
    // Keyboard turning eases in and out (A/D and the arrows), and is a little faster at a sprint.
    this.turnRate = easeTurn(this.turnRate, input.turn, input.sprint, dt);
    this.view.yaw += this.turnRate * dt;
    if (this.hoverH !== null) {
      // Carried by a spell: the keys still turn the view, nothing else moves the player.
      // No jump, air jump or dash fires up here, and none waits to fire on the way down.
      this.vel.set(0, 0, 0);
      this.grounded = false;
      this.place(this.hoverBase + this.hoverH);
      this.jumper.reset();
      this.dasher.forget();
      return;
    }

    const f = forward({ yaw: this.view.yaw, pitch: 0 });
    let mx = f.x * input.forward - f.z * input.right;
    let mz = f.z * input.forward + f.x * input.right;
    const ml = Math.hypot(mx, mz);
    if (ml > 1) {
      mx /= ml;
      mz /= ml;
    }
    this.inWater = this.ground(this.pos.x, this.pos.z) < WATER_LEVEL - 0.2 && this.pos.y < WATER_LEVEL;
    const slow = this.inWater ? 0.55 : 1;
    const top = (input.sprint && input.forward > 0 ? SPRINT : WALK) * slow;
    // Up to speed quickly and a short skid to a stop on the ground; in the air the keys only steer.
    if (this.grounded) groundVelocity(this.vel, mx, mz, top, dt);
    else airVelocity(this.vel, mx, mz, top, dt);

    const onGround = this.grounded;
    const jump = this.jumper.update(dt, onGround, input.jump, input.jumpHeld ?? true, this.vel.y);
    if (jump === 'ground') {
      this.vel.y = JUMP.speed;
      this.grounded = false;
      this.dashFloat = false;
      this.onJump?.();
    } else if (jump === 'air') {
      this.vel.y = JUMP.airSpeed;
      this.dashFloat = false;
      // The second jump can change direction: what speed there is goes the way the keys point.
      if (ml > 0.01) {
        const carry = Math.max(Math.hypot(this.vel.x, this.vel.z), WALK * slow);
        this.vel.x = (mx / Math.min(1, ml)) * carry;
        this.vel.z = (mz / Math.min(1, ml)) * carry;
      }
      this.onAirJump?.();
    }
    if (this.dasher.update(dt, !!input.dash, onGround, this.dashT <= 0)) {
      // Along the keys; straight ahead with none held.
      const along = ml > 0.01;
      const dl = along ? Math.min(1, ml) : 1;
      this.dashV.set(along ? mx / dl : f.x, 0, along ? mz / dl : f.z);
      this.moveDash = true;
      this.dashAge = 0;
      this.dashDone = 0;
      this.dashLen = DASH.distance * slow;
      this.dashT = this.dashLen;
      // In the air (and not on the frame of a jump) it flies level.
      this.dashFloat = !onGround && jump === null;
      if (this.dashFloat) this.vel.y = 0;
      this.onDash?.(this.dasher.cooldown);
    }

    // Gravity. The height moved is the mean of the speed before and after, so a jump is the
    // same height at 30 frames a second as at 144. An air dash holds its height instead.
    const vy0 = this.vel.y;
    if (this.moveDash && this.dashFloat) this.vel.y = 0;
    else this.vel.y = Math.max(-JUMP.terminal, vy0 - gravityFor(vy0, this.jumper.shortHop) * dt);
    const want = this.want;
    want.x = this.vel.x * dt;
    want.y = this.moveDash && this.dashFloat ? 0 : (vy0 + this.vel.y) * 0.5 * dt;
    want.z = this.vel.z * dt;
    const dashed = this.moveDash;
    let dashStep = 0;
    if (this.dashT > 0) {
      if (this.moveDash) {
        // The player's own dash: where the curve says it should be by now, less what is
        // done, so a slow frame cannot carry it further than asked.
        this.dashAge += dt;
        const done = this.dashLen * dashCurve(this.dashAge / DASH.time);
        dashStep = done - this.dashDone;
        this.dashDone = done;
        this.dashT = this.dashAge >= DASH.time ? 0 : Math.max(1e-6, this.dashLen - done);
      } else {
        // A spell's lunge owns this displacement only. Walking velocity must not inherit the
        // 70 m/s lunge or the caster slides through the target after reaching the stop.
        dashStep = Math.min(this.dashT, this.dashSpeed * dt);
        this.dashT -= dashStep;
      }
      want.x = this.dashV.x * dashStep;
      want.z = this.dashV.z * dashStep;
    }
    const wasGrounded = this.grounded;
    const fallSpeed = -this.vel.y;
    const walled = this.sweep(want, dashed ? Math.min(DASH.maxParts, Math.ceil(dashStep / DASH.stride)) : 1);
    const mv = this.moved;
    const t = this.from.copy(this.center);
    let nx = t.x + mv.x, ny = t.y + mv.y, nz = t.z + mv.z;
    // The edge of the world: a soft wall.
    nx = THREE.MathUtils.clamp(nx, -WALK_LIMIT, WALK_LIMIT);
    nz = THREE.MathUtils.clamp(nz, -WALK_LIMIT, WALK_LIMIT);
    // Never under the terrain (a safety net for tunnelling on steep ground).
    const floor = this.ground(nx, nz) + HALF_HEIGHT + RADIUS;
    if (ny < floor - 0.05) {
      ny = floor;
      this.grounded = true;
    }
    if (this.grounded) {
      if (!wasGrounded && fallSpeed > 4) this.onLand?.(fallSpeed);
      if (this.vel.y < 0) this.vel.y = -1;
    }
    const moved = Math.hypot(nx - t.x, nz - t.z);
    // Blocked by a wall: do not keep pushing into it. On the second frame running, so one
    // short frame (a kerb, a steep yard of hillside) is not a stop that has to be run up from.
    if (dt > 0) {
      const ax = (nx - t.x) / dt, az = (nz - t.z) / dt;
      if (Math.hypot(ax, az) < Math.hypot(this.vel.x, this.vel.z) * 0.5) {
        if (++this.blockedFor >= 2) {
          this.vel.x = ax;
          this.vel.z = az;
        }
      } else this.blockedFor = 0;
    }
    if (this.moveDash) {
      // The dash ends when its distance is done, or against a wall. It runs out into a walk
      // rather than stopping dead; a wall takes all of it.
      const blocked = walled || (dashStep > 1e-4 && moved < dashStep * 0.3);
      if (blocked || this.dashT <= 0) {
        const out = blocked ? 0 : DASH.exit * slow;
        this.moveDash = false;
        this.dashT = 0;
        this.vel.x = this.dashV.x * out;
        this.vel.z = this.dashV.z * out;
      }
    }
    this.center.set(nx, ny, nz);
    this.body.setNextKinematicTranslation(this.center);
    this.pos.set(nx, ny - HALF_HEIGHT - RADIUS, nz);
    if (this.grounded) {
      const before = Math.floor(this.bob / Math.PI);
      // The feet do not count out steps under a dash.
      if (!dashed) this.bob += moved * strideRate(Math.hypot(this.vel.x, this.vel.z));
      this.walked += moved;
      if (Math.floor(this.bob / Math.PI) !== before) this.onStep?.();
    }
  }

  /**
   * Asks the character controller how far the capsule really gets when it wants to move by
   * `want`: into `moved`, and `grounded`. The player's own dash is asked for in `parts`
   * walking-sized pieces (see DASH.stride), each from where the last one ended; true when a
   * wall stopped one of them. Loose rubble never blocks the player; the capsule pushes it
   * aside in the physics step.
   */
  private sweep(want: { x: number; y: number; z: number }, parts: number) {
    const out = this.moved;
    if (parts <= 1) {
      this.ask(want, null);
      const mv = this.controller.computedMovement();
      out.x = mv.x;
      out.y = mv.y;
      out.z = mv.z;
      return false;
    }
    // The controller starts from where the collider is, and that only moves in a physics
    // step: each piece is asked from where the capsule has got to.
    const part = this.part, spot = this.spot;
    part.x = want.x / parts;
    part.y = want.y / parts;
    part.z = want.z / parts;
    const asked = Math.hypot(part.x, part.z);
    out.x = out.y = out.z = 0;
    let walled = false;
    for (let i = 0; i < parts && !walled; i++) {
      spot.x = this.center.x + out.x;
      spot.y = this.center.y + out.y;
      spot.z = this.center.z + out.z;
      this.ask(part, spot);
      const mv = this.controller.computedMovement();
      out.x += mv.x;
      out.y += mv.y;
      out.z += mv.z;
      walled = Math.hypot(mv.x, mv.z) < asked * 0.3;
    }
    return walled;
  }

  /**
   * One question to the character controller: the capsule at `from` (where the collider
   * is, when null) wants to move by `want`. Sets `grounded`; the answer is the controller's
   * computedMovement().
   *
   * Sliding along flat ground at the edge of its own skin, the controller now and then
   * answers "hardly at all" for one frame though only the floor is in the way (it runs out
   * of tries on a floor it is already touching). At a walk that was one lost frame; with a
   * velocity that has to build up again it is a stumble, and it would stop a dash dead. So
   * when the answer is short and nothing steeper than a floor was touched, the question is
   * asked again from a skin's width higher and level, clear of the floor. A wall, a kerb
   * too high to step on and a slope too steep to climb still say no.
   */
  private ask(want: { x: number; y: number; z: number }, from: { x: number; y: number; z: number } | null) {
    const flags = RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS;
    const c = this.controller;
    const home = from ? this.collider.translation() : null;
    if (from) this.collider.setTranslation(from);
    c.computeColliderMovement(this.collider, want, flags);
    this.grounded = c.computedGrounded();
    const asked = Math.hypot(want.x, want.z);
    const mv = c.computedMovement();
    if (asked > 1e-4 && Math.hypot(mv.x, mv.z) < asked * 0.5 && this.onlyFloorsTouched()) {
      const base = from ?? this.collider.translation();
      const lifted = this.lifted, level = this.level;
      lifted.x = base.x;
      lifted.y = base.y + SKIN;
      lifted.z = base.z;
      level.x = want.x;
      level.y = 0;
      level.z = want.z;
      const grounded = this.grounded;
      this.collider.setTranslation(lifted);
      c.computeColliderMovement(this.collider, level, flags);
      this.collider.setTranslation(home ?? base);
      // Still on the ground if it was: the second question was asked from above it.
      this.grounded = grounded || c.computedGrounded();
      return;
    }
    if (home) this.collider.setTranslation(home);
  }

  /** What the controller touched on its last question was all floor (nothing steeper than the capsule can climb), and it touched something. */
  private onlyFloorsTouched() {
    const c = this.controller, n = c.numComputedCollisions();
    for (let i = 0; i < n; i++) {
      const hit = c.computedCollision(i, this.hit);
      if (hit && hit.normal1.y < FLOOR_NORMAL) return false;
    }
    return n > 0;
  }

  private hit: RAPIER.CharacterCollision | undefined = undefined;
  private lifted = { x: 0, y: 0, z: 0 };
  private level = { x: 0, y: 0, z: 0 };
  /** Frames in a row the capsule got less than half as far as its velocity asked. */
  private blockedFor = 0;
  private moved = { x: 0, y: 0, z: 0 };
  private part = { x: 0, y: 0, z: 0 };
  private spot = { x: 0, y: 0, z: 0 };
  private want = { x: 0, y: 0, z: 0 };
  private from = new THREE.Vector3();
  private dashV = new THREE.Vector3();
  /** Metres of dash still to go. */
  private dashT = 0;
  private dashSpeed = 0;
  /** The dash in progress is the player's own (a tap of the sprint key), not a spell's lunge. */
  private moveDash = false;
  private dashAge = 0;
  private dashLen = 0;
  private dashDone = 0;
  /** The player's dash began in the air: it flies level until it is over. */
  private dashFloat = false;
  /** Carries the player along the ground at a fixed speed for a moment; walls still stop it. (A spell's lunge.) */
  dash(dx: number, dz: number, speed: number, seconds: number) {
    const l = Math.hypot(dx, dz);
    if (l < 1e-6 || this.dead) return;
    this.dashV.set(dx / l, 0, dz / l);
    this.dashSpeed = speed;
    this.moveDash = false;
    // Kept as a distance: a slow frame must not carry the player further than asked.
    this.dashT = speed * seconds;
  }
  /** True while any dash carries the player: a spell's lunge or their own. */
  get dashing() {
    return this.dashT > 0;
  }
  /** True while the player's own dash (a tap of the sprint key) is under way. */
  get dashingOwn() {
    return this.moveDash;
  }
  /** Which way the dash in progress (or the last one) goes: a unit vector on the ground. */
  get dashDir(): Readonly<THREE.Vector3> {
    return this.dashV;
  }

  /** A shove (monster hits, blasts). */
  knock(v: THREE.Vector3) {
    this.vel.add(v);
    if (v.y > 1) this.grounded = false;
    this.jumper.shoved();
  }

  hurt(amount: number, from?: THREE.Vector3) {
    if (this.dead || amount <= 0 || this.invulnerable) return;
    this.hp -= amount;
    this.sinceHurt = 0;
    this.hurtFlash = Math.min(1, 0.45 + amount / 40);
    if (from) this.hurtFrom.copy(from);
    this.onHurt?.(amount);
    if (this.hp <= 0) {
      this.hp = 0;
      this.dead = true;
      this.deaths++;
      this.respawnIn = 2.8;
      this.vel.set(0, 0, 0);
      this.hoverH = null;
      this.onDeath?.();
    }
  }

  heal(amount: number) {
    if (this.dead) return;
    this.hp = Math.min(this.maxHp, this.hp + amount);
  }

  respawn() {
    this.dead = false;
    this.hp = this.maxHp;
    this.hurtFlash = 0;
    this.teleport(SPAWN.x, SPAWN.z, 0);
    this.onRespawn?.();
  }
}

// The player: a capsule moved by Rapier's kinematic character controller (walk, sprint,
// jump, slide along walls, step over rubble), view angles, health, and respawn.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { easeTurn, forward, type ViewAngles } from './aim';
import { SPAWN, WALK_LIMIT, WATER_LEVEL } from './world/heightmap';

export interface MoveInput {
  /** -1..1, forward positive. */
  forward: number;
  /** -1..1, right positive. */
  right: number;
  sprint: boolean;
  jump: boolean;
  /** Keyboard turn, -1..1, left positive. */
  turn: number;
}

const RADIUS = 0.32;
const HALF_HEIGHT = 0.5;
export const EYE_HEIGHT = 1.62;
const WALK = 5.2;
const SPRINT = 9.4;
const GRAVITY = 24;
const JUMP = 7.8;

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
  private landKick = 0;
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
      }
      this.hoverH = height;
    } else if (this.hoverH !== null) {
      this.hoverH = null;
      this.place(this.hoverBase);
      this.vel.set(0, -1, 0);
      this.grounded = true;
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

  constructor(world: RAPIER.World, private ground: (x: number, z: number) => number) {
    this.body = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased());
    this.collider = world.createCollider(RAPIER.ColliderDesc.capsule(HALF_HEIGHT, RADIUS), this.body);
    this.controller = world.createCharacterController(0.04);
    this.controller.enableAutostep(0.5, 0.2, false);
    this.controller.enableSnapToGround(0.45);
    this.controller.setMaxSlopeClimbAngle((56 * Math.PI) / 180);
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
    this.turnRate = 0;
    this.view = { yaw, pitch };
    this.center.set(x, this.pos.y + HALF_HEIGHT + RADIUS, z);
    this.body.setTranslation(this.center, true);
    this.body.setNextKinematicTranslation(this.center);
  }

  eye(out = new THREE.Vector3()) {
    const speed = Math.hypot(this.vel.x, this.vel.z);
    const k = this.grounded ? Math.min(1, speed / WALK) : 0;
    return out.set(this.pos.x, this.pos.y + EYE_HEIGHT + Math.sin(this.bob * 2) * 0.035 * k - this.landKick * 0.12, this.pos.z);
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
    this.landKick = Math.max(0, this.landKick - dt * 5);
    this.sinceHurt += dt;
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
      this.vel.set(0, 0, 0);
      this.grounded = false;
      this.place(this.hoverBase + this.hoverH);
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
    const top = (input.sprint && input.forward > 0 ? SPRINT : WALK) * (this.inWater ? 0.55 : 1);
    const k = 1 - Math.exp(-dt * (this.grounded ? 12 : 2.5));
    this.vel.x += (mx * top - this.vel.x) * k;
    this.vel.z += (mz * top - this.vel.z) * k;
    this.vel.y -= GRAVITY * dt;
    if (input.jump && this.grounded) {
      this.vel.y = JUMP;
      this.grounded = false;
      this.onJump?.();
    }
    const want = { x: this.vel.x * dt, y: this.vel.y * dt, z: this.vel.z * dt };
    if (this.dashT > 0) {
      // The dash owns this displacement only. Walking velocity must not inherit the
      // 70 m/s lunge or the caster slides through the target after reaching the stop.
      const step = Math.min(this.dashT, this.dashSpeed * dt);
      want.x = this.dashV.x * step;
      want.z = this.dashV.z * step;
      this.dashT -= step;
    }
    // Loose rubble never blocks the player; the capsule pushes it aside in the physics step.
    this.controller.computeColliderMovement(this.collider, want, RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC | RAPIER.QueryFilterFlags.EXCLUDE_SENSORS);
    const mv = this.controller.computedMovement();
    const wasGrounded = this.grounded;
    const fallSpeed = -this.vel.y;
    this.grounded = this.controller.computedGrounded();
    const t = { x: this.center.x, y: this.center.y, z: this.center.z };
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
      if (!wasGrounded && fallSpeed > 4) {
        this.landKick = Math.min(1, fallSpeed / 14);
        this.onLand?.(fallSpeed);
      }
      if (this.vel.y < 0) this.vel.y = -1;
    }
    // Blocked by a wall: do not keep pushing into it.
    if (dt > 0) {
      const ax = (nx - t.x) / dt, az = (nz - t.z) / dt;
      if (Math.hypot(ax, az) < Math.hypot(this.vel.x, this.vel.z) * 0.5) {
        this.vel.x = ax;
        this.vel.z = az;
      }
    }
    const moved = Math.hypot(nx - t.x, nz - t.z);
    this.center.set(nx, ny, nz);
    this.body.setNextKinematicTranslation(this.center);
    this.pos.set(nx, ny - HALF_HEIGHT - RADIUS, nz);
    if (this.grounded) {
      const before = Math.floor(this.bob / Math.PI);
      this.bob += moved * 1.55;
      this.walked += moved;
      if (Math.floor(this.bob / Math.PI) !== before) this.onStep?.();
    }
  }

  private dashV = new THREE.Vector3();
  /** Metres of dash still to go. */
  private dashT = 0;
  private dashSpeed = 0;
  /** Carries the player along the ground at a fixed speed for a moment; walls still stop it. */
  dash(dx: number, dz: number, speed: number, seconds: number) {
    const l = Math.hypot(dx, dz);
    if (l < 1e-6 || this.dead) return;
    this.dashV.set(dx / l, 0, dz / l);
    this.dashSpeed = speed;
    // Kept as a distance: a slow frame must not carry the player further than asked.
    this.dashT = speed * seconds;
  }
  get dashing() {
    return this.dashT > 0;
  }

  /** A shove (monster hits, blasts). */
  knock(v: THREE.Vector3) {
    this.vel.add(v);
    if (v.y > 1) this.grounded = false;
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

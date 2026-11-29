// What trees break into: logs and leafy lumps, as pooled physics bodies drawn with two
// instanced meshes. Bodies are made once and switched on and off, they go to sleep when they
// come to rest (a sleeping body costs nothing and its matrix is left alone), and the oldest
// piece is taken over when the pool is full. See pool.ts for the bookkeeping.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { SlotPool } from './pool';
import { addOutline, outlineMaterial } from './toon';

export const SHARDS_MAX = 420;
const LOG_SHARE = 0.3;

class ShardSet {
  readonly mesh: THREE.InstancedMesh;
  readonly pool: SlotPool;
  private bodies: RAPIER.RigidBody[] = [];
  private scale: THREE.Vector3[] = [];
  private prev: THREE.Vector3[] = [];
  private cur: THREE.Vector3[] = [];
  private prevQ: THREE.Quaternion[] = [];
  private curQ: THREE.Quaternion[] = [];
  private asleep: Uint8Array;
  private calm: Float32Array;
  private age: Float32Array;
  private mass: Float32Array;
  private dirty: Uint8Array;
  private m = new THREE.Matrix4();
  private p = new THREE.Vector3();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private color = new THREE.Color();
  private zero = new THREE.Matrix4().makeScale(0, 0, 0);

  constructor(world: RAPIER.World, private kind: 'log' | 'lump', capacity: number, geo: THREE.BufferGeometry, handles: Set<number>) {
    this.pool = new SlotPool(capacity);
    this.asleep = new Uint8Array(capacity);
    this.calm = new Float32Array(capacity);
    this.age = new Float32Array(capacity);
    this.mass = new Float32Array(capacity);
    this.dirty = new Uint8Array(capacity);
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92 }), capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = kind === 'log';
    this.mesh.frustumCulled = false;
    for (let i = 0; i < capacity; i++) {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -200 - i, 0).setLinearDamping(kind === 'log' ? 0.15 : 0.9).setAngularDamping(kind === 'log' ? 0.5 : 1.6));
      const shape = kind === 'log' ? RAPIER.ColliderDesc.cylinder(0.5, 0.2) : RAPIER.ColliderDesc.ball(0.5);
      handles.add(world.createCollider(shape.setDensity(kind === 'log' ? 0.7 : 0.08).setFriction(0.9).setRestitution(kind === 'log' ? 0.1 : 0.3), body).handle);
      body.setEnabled(false);
      this.bodies.push(body);
      this.scale.push(new THREE.Vector3(1, 1, 1));
      this.prev.push(new THREE.Vector3());
      this.cur.push(new THREE.Vector3());
      this.prevQ.push(new THREE.Quaternion());
      this.curQ.push(new THREE.Quaternion());
      this.mesh.setMatrixAt(i, this.zero);
      this.mesh.setColorAt(i, this.color.set('#888888'));
    }
    addOutline(this.mesh, outlineMaterial({ width: 0.0022, min: 3, far: 90 }), true);
  }

  /** `size`: a log's (radius, length), a lump's radius. */
  spawn(pos: THREE.Vector3, quat: THREE.Quaternion, vel: THREE.Vector3, radius: number, length: number, color: THREE.ColorRepresentation, life: number) {
    const got = this.pool.acquire(life);
    if (!got) return;
    const i = got.index;
    const body = this.bodies[i];
    const col = body.collider(0);
    if (this.kind === 'log') {
      col.setRadius(radius);
      col.setHalfHeight(length / 2);
      this.scale[i].set(radius, length, radius);
    } else {
      col.setRadius(radius * 0.8);
      this.scale[i].setScalar(radius);
    }
    body.setEnabled(true);
    body.setTranslation(pos, true);
    body.setRotation(quat, true);
    body.setLinvel(vel, true);
    const spin = this.kind === 'log' ? 3 : 5;
    body.setAngvel({ x: (Math.random() - 0.5) * spin, y: (Math.random() - 0.5) * spin, z: (Math.random() - 0.5) * spin }, true);
    this.prev[i].copy(pos);
    this.cur[i].copy(pos);
    this.prevQ[i].copy(quat);
    this.curQ[i].copy(quat);
    this.asleep[i] = 0;
    this.calm[i] = 0;
    this.age[i] = 0;
    this.mass[i] = body.mass() || 1;
    this.mesh.setColorAt(i, this.color.set(color).offsetHSL(0, 0, (Math.random() - 0.5) * 0.06));
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  forEach(cb: (pos: THREE.Vector3, mass: number) => THREE.Vector3 | null) {
    for (let i = 0; i < this.pool.capacity; i++) {
      if (!this.pool.isActive(i)) continue;
      const imp = cb(this.cur[i], this.mass[i]);
      if (!imp) continue;
      if (this.asleep[i] === 2) {
        // A blast reaches a piece that was lying still: back into the physics.
        this.bodies[i].setEnabled(true);
        this.asleep[i] = 0;
        this.calm[i] = 0;
        this.age[i] = 0;
      }
      this.bodies[i].applyImpulse(imp, true);
    }
  }

  private off(i: number) {
    this.bodies[i].setEnabled(false);
    this.mesh.setMatrixAt(i, this.zero);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  step(dt: number) {
    for (const i of this.pool.step(dt)) this.off(i);
    for (let i = 0; i < this.pool.capacity; i++) {
      if (!this.pool.isActive(i)) continue;
      const body = this.bodies[i];
      if (this.asleep[i] === 2) continue; // at rest and switched off
      const was = this.asleep[i];
      this.asleep[i] = body.isSleeping() ? 1 : 0;
      if (was && this.asleep[i]) continue;
      // Logs and lumps on a slope can creep for ever: once all but still for a second, sleep.
      if (!this.asleep[i]) {
        const v = body.linvel(), w = body.angvel();
        const sp = Math.hypot(v.x, v.y, v.z);
        this.calm[i] = sp < 0.5 && Math.hypot(w.x, w.y, w.z) < 1.5 ? this.calm[i] + dt : 0;
        this.age[i] += dt;
        // And anything still trundling downhill after a few seconds is stopped where it is
        // (never with body.sleep(), which leaves a body falling with nothing under it).
        if (this.calm[i] > 0.8 || (this.age[i] > (this.kind === 'log' ? 6 : 3.5) && sp < 2.5)) {
          // Left lying where it is, out of the physics until a blast reaches it (see forEach).
          const t = body.translation(), r = body.rotation();
          this.prev[i].set(t.x, t.y, t.z);
          this.cur[i].copy(this.prev[i]);
          this.prevQ[i].set(r.x, r.y, r.z, r.w);
          this.curQ[i].copy(this.prevQ[i]);
          body.setEnabled(false);
          this.asleep[i] = 2;
          this.dirty[i] = 1;
          continue;
        }
      }
      const t = body.translation();
      const r = body.rotation();
      this.prev[i].copy(this.cur[i]);
      this.prevQ[i].copy(this.curQ[i]);
      this.cur[i].set(t.x, t.y, t.z);
      this.curQ[i].set(r.x, r.y, r.z, r.w);
      if (t.y < -40) {
        this.pool.release(i);
        this.off(i);
      }
    }
  }

  render(alpha: number) {
    let dirty = false;
    for (let i = 0; i < this.pool.capacity; i++) {
      if (!this.pool.isActive(i)) continue;
      const left = this.pool.left(i);
      // At rest and not fading: the matrix written last time still holds.
      if (this.asleep[i] && left > 0.7 && !this.dirty[i] && this.prev[i].equals(this.cur[i])) continue;
      this.dirty[i] = 0;
      const fade = Math.min(1, left / 0.6);
      this.p.lerpVectors(this.prev[i], this.cur[i], alpha);
      this.q.slerpQuaternions(this.prevQ[i], this.curQ[i], alpha);
      this.m.compose(this.p, this.q, this.s.copy(this.scale[i]).multiplyScalar(fade));
      this.mesh.setMatrixAt(i, this.m);
      if (this.asleep[i]) this.prev[i].copy(this.cur[i]);
      dirty = true;
    }
    if (dirty) this.mesh.instanceMatrix.needsUpdate = true;
  }

  awake() {
    let n = 0;
    for (let i = 0; i < this.pool.capacity; i++) if (this.pool.isActive(i) && this.asleep[i] === 0) n++;
    return n;
  }

  setLimit(n: number) {
    for (const i of this.pool.setLimit(n)) this.off(i);
  }

  clear() {
    for (let i = 0; i < this.pool.capacity; i++) if (this.pool.isActive(i)) this.off(i);
    this.pool.clear();
  }
}

export class Shards {
  readonly group = new THREE.Group();
  /** Collider handles of every piece: the aim ray looks through them (see owns). */
  private handles = new Set<number>();
  private logs: ShardSet;
  private lumps: ShardSet;

  constructor(world: RAPIER.World) {
    const log = new THREE.CylinderGeometry(1, 1.12, 1, 9, 1);
    const lump = new THREE.IcosahedronGeometry(1, 2);
    const lp = lump.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < lp.count; i++) {
      const x = lp.getX(i), y = lp.getY(i), z = lp.getZ(i);
      const k = 0.86 + 0.2 * Math.sin(x * 3.1 + y * 2.3) * Math.cos(z * 2.7 + x);
      lp.setXYZ(i, x * k, y * k * 0.85, z * k);
    }
    this.logs = new ShardSet(world, 'log', Math.round(SHARDS_MAX * LOG_SHARE), log, this.handles);
    this.lumps = new ShardSet(world, 'lump', SHARDS_MAX - Math.round(SHARDS_MAX * LOG_SHARE), lump, this.handles);
    this.group.add(this.logs.mesh, this.lumps.mesh);
  }

  /** True for the collider of a log or a leafy lump. Spells are aimed past these, not at them. */
  owns(handle: number) {
    return this.handles.has(handle);
  }

  log(pos: THREE.Vector3, quat: THREE.Quaternion, vel: THREE.Vector3, radius: number, length: number, color: THREE.ColorRepresentation, life = 45) {
    this.logs.spawn(pos, quat, vel, radius, length, color, life);
  }

  lump(pos: THREE.Vector3, vel: THREE.Vector3, radius: number, color: THREE.ColorRepresentation, life = 16) {
    this.lumps.spawn(pos, new THREE.Quaternion(), vel, radius, 0, color, life);
  }

  forEach(cb: (pos: THREE.Vector3, mass: number) => THREE.Vector3 | null) {
    this.logs.forEach(cb);
    this.lumps.forEach(cb);
  }

  step(dt: number) {
    this.logs.step(dt);
    this.lumps.step(dt);
  }

  render(alpha: number) {
    this.logs.render(alpha);
    this.lumps.render(alpha);
  }

  /** Pieces in use, and how many of them are still moving. */
  get active() {
    return this.logs.pool.active + this.lumps.pool.active;
  }
  get awake() {
    return this.logs.awake() + this.lumps.awake();
  }
  get limit() {
    return this.logs.pool.limit + this.lumps.pool.limit;
  }

  setLimit(total: number) {
    const logs = Math.round(Math.min(SHARDS_MAX, total) * LOG_SHARE);
    this.logs.setLimit(logs);
    this.lumps.setLimit(Math.min(SHARDS_MAX, total) - logs);
  }

  clear() {
    this.logs.clear();
    this.lumps.clear();
  }
}

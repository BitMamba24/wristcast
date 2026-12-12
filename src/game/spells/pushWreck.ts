// The wreckage Almighty Push carries: hundreds of blocks in the air at once. A physics body
// for each would stop the frame (1,200 loose blocks cost 40 ms a step), so most of them are
// drawn from one pool here and flown by hand: thrown, tumbling, one bounce, then they lie
// where they fell. One draw call, no bodies; a block at rest costs nothing.

import * as THREE from 'three';
import { addOutline, outlineMaterial } from '../toon';

/** Blocks the pool can hold (High draws all of them; the lower tiers use a share). */
export const WRECK_MAX = 720;
/** The same pull the physics uses, so flown blocks and real ones fall together. */
export const WRECK_GRAVITY = 12;

const FREE = 0, FLYING = 1, LYING = 2;

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q0 = new THREE.Quaternion();
const _axis = new THREE.Vector3();
const _pos = new THREE.Vector3();
const _size = new THREE.Vector3();

export class Wreck {
  readonly mesh: THREE.InstancedMesh;
  private shell: THREE.InstancedMesh;
  /** How many of the pool's blocks this tier may use. */
  limit = WRECK_MAX;
  /** Blocks in the air now. */
  flying = 0;
  /** Blocks thrown since the last `begin`. */
  thrown = 0;
  private state = new Uint8Array(WRECK_MAX);
  private bounced = new Uint8Array(WRECK_MAX);
  private pos = new Float32Array(WRECK_MAX * 3);
  private vel = new Float32Array(WRECK_MAX * 3);
  private size = new Float32Array(WRECK_MAX * 3);
  private quat = new Float32Array(WRECK_MAX * 4);
  /** Axis (x, y, z) and rate (radians a second) of each block's tumble. */
  private spin = new Float32Array(WRECK_MAX * 4);
  private next = 0;

  constructor() {
    const geo = new THREE.BoxGeometry(1, 1, 1);
    // The ink shell is pushed out along the corners, or a box's edges would come apart.
    const p = geo.getAttribute('position') as THREE.BufferAttribute;
    const out = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      _pos.set(p.getX(i), p.getY(i), p.getZ(i)).normalize();
      out.set([_pos.x, _pos.y, _pos.z], i * 3);
    }
    geo.setAttribute('aOutN', new THREE.BufferAttribute(out, 3));
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.94 }), WRECK_MAX);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    const grey = new THREE.Color('#777777');
    for (let i = 0; i < WRECK_MAX; i++) {
      this.mesh.setMatrixAt(i, _m.identity());
      this.mesh.setColorAt(i, grey);
    }
    this.shell = addOutline(this.mesh, outlineMaterial({ smooth: true, width: 0.0016, far: 260 }), true) as THREE.InstancedMesh;
    this.draw(0);
  }

  /**
   * Only the blocks in use are drawn. (An unused one cannot be hidden by a scale of zero:
   * the ink shell divides by the scale, and the broken vertices that gives black the screen.)
   */
  private draw(count: number) {
    this.mesh.count = this.shell.count = count;
    this.mesh.visible = count > 0;
  }

  /** A new push: the count of thrown blocks starts again. */
  begin(limit: number) {
    this.limit = Math.max(1, Math.min(WRECK_MAX, Math.round(limit)));
    this.thrown = 0;
  }

  /** True while this push may still throw a block (each push gets the tier's share of the pool, once). */
  get room() {
    return this.thrown < this.limit;
  }

  /**
   * Throws one block. It takes the place of the oldest one lying about, so the rubble of
   * earlier pushes stays until the pool comes round to it.
   */
  add(at: THREE.Vector3, turn: THREE.Quaternion, size: THREE.Vector3, color: THREE.Color, vx: number, vy: number, vz: number, spinAxis: THREE.Vector3, spinRate: number) {
    if (!this.room) return false;
    const i = this.next;
    this.next = (this.next + 1) % this.limit;
    this.thrown++;
    if (i >= this.mesh.count) this.draw(i + 1);
    if (this.state[i] !== FLYING) this.flying++;
    this.state[i] = FLYING;
    this.bounced[i] = 0;
    this.pos.set([at.x, at.y, at.z], i * 3);
    this.vel.set([vx, vy, vz], i * 3);
    this.size.set([size.x, size.y, size.z], i * 3);
    this.quat.set([turn.x, turn.y, turn.z, turn.w], i * 4);
    this.spin.set([spinAxis.x, spinAxis.y, spinAxis.z, spinRate], i * 4);
    this.mesh.setColorAt(i, color);
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.write(i);
    this.mesh.instanceMatrix.needsUpdate = true;
    return true;
  }

  private write(i: number) {
    const a = i * 3, b = i * 4;
    _m.compose(_pos.set(this.pos[a], this.pos[a + 1], this.pos[a + 2]), _q.set(this.quat[b], this.quat[b + 1], this.quat[b + 2], this.quat[b + 3]), _size.set(this.size[a], this.size[a + 1], this.size[a + 2]));
    this.mesh.setMatrixAt(i, _m);
  }

  /**
   * Flies what is in the air. `ground` is the terrain height; `landed` is told where a
   * block came down for good (for a puff of dust).
   */
  update(dt: number, ground: (x: number, z: number) => number, landed?: (x: number, y: number, z: number, size: number) => void) {
    if (!this.flying || dt <= 0) return;
    const { pos, vel, size, quat, spin, state } = this;
    const n = this.mesh.count;
    for (let i = 0; i < n; i++) {
      if (state[i] !== FLYING) continue;
      const a = i * 3, b = i * 4;
      vel[a + 1] -= WRECK_GRAVITY * dt;
      pos[a] += vel[a] * dt;
      pos[a + 1] += vel[a + 1] * dt;
      pos[a + 2] += vel[a + 2] * dt;
      // Tumbling.
      _q0.set(quat[b], quat[b + 1], quat[b + 2], quat[b + 3]);
      _q.setFromAxisAngle(_axis.set(spin[b], spin[b + 1], spin[b + 2]), spin[b + 3] * dt).multiply(_q0);
      quat[b] = _q.x; quat[b + 1] = _q.y; quat[b + 2] = _q.z; quat[b + 3] = _q.w;
      const half = Math.min(size[a], size[a + 1], size[a + 2]) * 0.5;
      const g = ground(pos[a], pos[a + 2]) + half;
      if (pos[a + 1] <= g && vel[a + 1] < 0) {
        pos[a + 1] = g;
        if (!this.bounced[i] && vel[a + 1] < -7) {
          // One bounce: most of the pace is lost in the dirt.
          this.bounced[i] = 1;
          vel[a] *= 0.45;
          vel[a + 1] *= -0.26;
          vel[a + 2] *= 0.45;
          spin[b + 3] *= 0.5;
          // The first blow is the one that is seen and heard.
          landed?.(pos[a], g, pos[a + 2], Math.max(size[a], size[a + 1], size[a + 2]));
        } else {
          state[i] = LYING;
          this.flying--;
          if (!this.bounced[i]) landed?.(pos[a], g, pos[a + 2], Math.max(size[a], size[a + 1], size[a + 2]));
        }
      }
      this.write(i);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Everything gone (R, or before play). */
  clear() {
    this.state.fill(FREE);
    this.flying = 0;
    this.thrown = 0;
    this.next = 0;
    this.draw(0);
  }

  /** Shown once before play, so its shaders are compiled (see the spell's warmUp). */
  prime() {
    this.draw(1);
  }
}

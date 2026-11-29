// Loose rubble: rock chunks thrown by explosions and left by shattered golems. A fixed pool
// of physics bodies drawn as one instanced mesh, so a heavy fight never creates bodies or
// draw calls. The oldest chunk is recycled when the pool is full.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import type { DebrisApi } from './spells/types';

export const DEBRIS_MAX = 140;

interface Chunk {
  body: RAPIER.RigidBody;
  size: number;
  life: number;
  maxLife: number;
  active: boolean;
  born: number;
  prev: THREE.Vector3;
  cur: THREE.Vector3;
  prevQ: THREE.Quaternion;
  curQ: THREE.Quaternion;
}

export class Debris implements DebrisApi {
  readonly mesh: THREE.InstancedMesh;
  private chunks: Chunk[] = [];
  private clock = 0;
  /** Share of the pool in use (quality setting caps it). */
  limit = DEBRIS_MAX;
  active = 0;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private p = new THREE.Vector3();
  private s = new THREE.Vector3();
  private color = new THREE.Color();

  constructor(world: RAPIER.World) {
    // A lumpy rock: a squashed, jittered icosahedron with flat faces.
    const geo = new THREE.IcosahedronGeometry(1, 0);
    const gp = geo.getAttribute('position') as THREE.BufferAttribute;
    let seed = 77;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const jitter = new Map<string, number>();
    for (let i = 0; i < gp.count; i++) {
      const key = `${gp.getX(i).toFixed(3)},${gp.getY(i).toFixed(3)},${gp.getZ(i).toFixed(3)}`;
      if (!jitter.has(key)) jitter.set(key, 0.72 + rnd() * 0.5);
      const k = jitter.get(key)!;
      gp.setXYZ(i, gp.getX(i) * k * 1.15, gp.getY(i) * k * 0.8, gp.getZ(i) * k);
    }
    geo.computeVertexNormals();
    this.mesh = new THREE.InstancedMesh(geo, new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.92, flatShading: true }), DEBRIS_MAX);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = DEBRIS_MAX;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < DEBRIS_MAX; i++) {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, -100 - i, 0).setLinearDamping(0.1).setAngularDamping(0.4));
      world.createCollider(RAPIER.ColliderDesc.ball(1).setDensity(1.6).setFriction(0.8).setRestitution(0.2), body);
      body.setEnabled(false);
      this.chunks.push({ body, size: 1, life: 0, maxLife: 1, active: false, born: 0, prev: new THREE.Vector3(), cur: new THREE.Vector3(), prevQ: new THREE.Quaternion(), curQ: new THREE.Quaternion() });
      this.mesh.setMatrixAt(i, zero);
      this.mesh.setColorAt(i, this.color.set('#777'));
    }
  }

  spawn(pos: THREE.Vector3, vel: THREE.Vector3, size: number, color: THREE.ColorRepresentation, life = 7) {
    // A free chunk, or else the oldest one.
    let idx = -1;
    let oldest = Infinity;
    for (let i = 0; i < this.limit; i++) {
      const c = this.chunks[i];
      if (!c.active) {
        idx = i;
        break;
      }
      if (c.born < oldest) {
        oldest = c.born;
        idx = i;
      }
    }
    if (idx < 0) return;
    const c = this.chunks[idx];
    c.active = true;
    c.size = size;
    c.life = c.maxLife = life;
    c.born = this.clock;
    c.body.setEnabled(true);
    const col = c.body.collider(0);
    col.setRadius(size * 0.8);
    c.body.setTranslation(pos, true);
    c.body.setRotation({ x: Math.random() - 0.5, y: Math.random() - 0.5, z: Math.random() - 0.5, w: 1 }, true);
    c.body.setLinvel(vel, true);
    c.body.setAngvel({ x: (Math.random() - 0.5) * 12, y: (Math.random() - 0.5) * 12, z: (Math.random() - 0.5) * 12 }, true);
    c.prev.copy(pos);
    c.cur.copy(pos);
    this.mesh.setColorAt(idx, this.color.set(color).offsetHSL(0, 0, (Math.random() - 0.5) * 0.08));
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  /** Other loose things that spells should push the same way (broken trees). */
  also: ((cb: (pos: THREE.Vector3, mass: number) => THREE.Vector3 | null) => void) | null = null;

  forEach(cb: (pos: THREE.Vector3, mass: number) => THREE.Vector3 | null) {
    this.also?.(cb);
    for (const c of this.chunks) {
      if (!c.active) continue;
      const imp = cb(c.cur, c.body.mass());
      if (imp) c.body.applyImpulse(imp, true);
    }
  }

  /** After each physics step. */
  step(dt: number) {
    this.clock += dt;
    let n = 0;
    for (const c of this.chunks) {
      if (!c.active) continue;
      n++;
      c.life -= dt;
      const t = c.body.translation();
      const r = c.body.rotation();
      c.prev.copy(c.cur);
      c.prevQ.copy(c.curQ);
      c.cur.set(t.x, t.y, t.z);
      c.curQ.set(r.x, r.y, r.z, r.w);
      if (c.life <= 0 || t.y < -40) {
        c.active = false;
        c.body.setEnabled(false);
      }
    }
    this.active = n;
  }

  /** Before rendering: blends between the last two physics poses. */
  render(alpha: number) {
    for (let i = 0; i < DEBRIS_MAX; i++) {
      const c = this.chunks[i];
      if (!c.active) {
        this.m.makeScale(0, 0, 0);
      } else {
        const fade = Math.min(1, c.life / 0.6);
        this.p.lerpVectors(c.prev, c.cur, alpha);
        this.q.slerpQuaternions(c.prevQ, c.curQ, alpha);
        this.m.compose(this.p, this.q, this.s.setScalar(c.size * fade));
      }
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  clear() {
    for (const c of this.chunks) {
      if (c.active) c.body.setEnabled(false);
      c.active = false;
    }
    this.active = 0;
  }
}

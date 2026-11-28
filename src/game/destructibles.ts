// Breakable world pieces: one convex hull = one mesh + one Rapier body.
// Buildings start as fixed bodies. The first hit on a building wakes every piece in it,
// so whatever was cut loose falls under gravity and the rest settles.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { buildHull, paintHull, splitHull } from './hull';

export interface Piece {
  id: number;
  mesh: THREE.Mesh;
  body: RAPIER.RigidBody;
  /** Hull vertices in body-local space (centroid at origin). */
  local: THREE.Vector3[];
  /** Planes of earlier cuts, in body-local space, for inner-face coloring. */
  cuts: THREE.Plane[];
  volume: number;
  radius: number;
  building: number;
  base: THREE.Color;
  inner: THREE.Color;
  frozen: boolean;
  /** Fragments from shattering fade out and disappear. */
  dieAt: number;
  spawnPos: THREE.Vector3;
  spawnQuat: THREE.Quaternion;
  dynamic: boolean;
}

export interface BuildingDef {
  id: number;
  name: string;
  active: boolean;
}

const MAX_PIECES = 520;
const MIN_VOLUME = 0.004;

export class Destructibles {
  readonly group = new THREE.Group();
  readonly pieces = new Map<number, Piece>();
  readonly buildings: BuildingDef[] = [];
  world!: RAPIER.World;
  private nextId = 1;
  private material: THREE.MeshStandardMaterial;
  private frozenMaterial: THREE.MeshStandardMaterial;
  private totalVolume = 0;
  private removedVolume = 0;
  private time = 0;
  private seed = 7;
  frozenCount = 0;
  private buildingVolume: number[] = [];
  private buildingRemoved: number[] = [];
  /** Called for each piece that gets removed (for dust effects). */
  onRemove?: (p: Piece) => void;

  constructor() {
    this.material = new THREE.MeshStandardMaterial({ vertexColors: true, flatShading: true, roughness: 0.88, metalness: 0 });
    this.frozenMaterial = new THREE.MeshStandardMaterial({
      vertexColors: false,
      flatShading: true,
      roughness: 0.2,
      metalness: 0.1,
      color: new THREE.Color('#b4e2ff'),
      emissive: new THREE.Color('#2a6c9a'),
      emissiveIntensity: 0.55,
      transparent: true,
      opacity: 0.92,
    });
  }

  initPhysics() {
    this.world = new RAPIER.World({ x: 0, y: -12, z: 0 });
    this.world.timestep = 1 / 60;
    const ground = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0));
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(300, 1, 300).setFriction(0.9), ground);
  }

  addBuilding(name: string): number {
    const id = this.buildings.length;
    this.buildings.push({ id, name, active: false });
    this.buildingVolume[id] = 0;
    this.buildingRemoved[id] = 0;
    return id;
  }

  /** Adds a fixed building piece from world-space points. */
  addStatic(points: THREE.Vector3[], color: THREE.ColorRepresentation, inner: THREE.ColorRepresentation, building: number) {
    const hull = buildHull(points);
    if (!hull) return;
    const local = hull.vertices.map((v) => v.clone().sub(hull.centroid));
    hull.geometry.translate(-hull.centroid.x, -hull.centroid.y, -hull.centroid.z);
    const p = this.createPiece(hull.geometry, local, [], hull.volume, hull.radius, hull.centroid, new THREE.Quaternion(), new THREE.Color(color), new THREE.Color(inner), building, false);
    if (p) {
      this.totalVolume += hull.volume;
      this.buildingVolume[building] += hull.volume;
    }
  }

  private createPiece(
    geometry: THREE.BufferGeometry,
    local: THREE.Vector3[],
    cuts: THREE.Plane[],
    volume: number,
    radius: number,
    pos: THREE.Vector3,
    quat: THREE.Quaternion,
    base: THREE.Color,
    inner: THREE.Color,
    building: number,
    dynamic: boolean,
  ): Piece | null {
    const flat = new Float32Array(local.length * 3);
    local.forEach((v, i) => flat.set([v.x, v.y, v.z], i * 3));
    const cdesc = RAPIER.ColliderDesc.convexHull(flat);
    if (!cdesc) {
      geometry.dispose();
      return null;
    }
    cdesc.setDensity(1).setFriction(cuts.length ? 0.45 : 0.85).setRestitution(0.08);
    const bdesc = (dynamic ? RAPIER.RigidBodyDesc.dynamic() : RAPIER.RigidBodyDesc.fixed())
      .setTranslation(pos.x, pos.y, pos.z)
      .setRotation({ x: quat.x, y: quat.y, z: quat.z, w: quat.w })
      .setLinearDamping(0.05)
      .setAngularDamping(0.25)
      .setCcdEnabled(volume < 0.4);
    const body = this.world.createRigidBody(bdesc);
    this.world.createCollider(cdesc, body);

    this.seed = (this.seed * 48271) % 2147483647;
    paintHull(geometry, base, inner, cuts, this.seed);
    const mesh = new THREE.Mesh(geometry, this.material);
    mesh.castShadow = volume > 0.02;
    mesh.receiveShadow = true;
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    const id = this.nextId++;
    mesh.userData.pieceId = id;
    this.group.add(mesh);
    const piece: Piece = {
      id, mesh, body, local, cuts, volume, radius, building, base, inner,
      frozen: false, dieAt: Infinity,
      spawnPos: pos.clone(), spawnQuat: quat.clone(), dynamic,
    };
    this.pieces.set(id, piece);
    return piece;
  }

  activateBuilding(b: number) {
    const def = this.buildings[b];
    if (!def || def.active) return;
    def.active = true;
    for (const p of this.pieces.values()) {
      if (p.building === b && !p.dynamic && !p.frozen) this.makeDynamic(p);
    }
  }

  makeDynamic(p: Piece) {
    if (p.dynamic) return;
    p.dynamic = true;
    p.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    p.body.wakeUp();
  }

  removePiece(p: Piece, countAsDestroyed = true) {
    if (!this.pieces.has(p.id)) return;
    this.onRemove?.(p);
    this.pieces.delete(p.id);
    if (p.frozen) this.frozenCount--;
    this.world.removeRigidBody(p.body);
    this.group.remove(p.mesh);
    p.mesh.geometry.dispose();
    if (countAsDestroyed) {
      this.removedVolume += p.volume;
      this.buildingRemoved[p.building] = (this.buildingRemoved[p.building] ?? 0) + p.volume;
    }
  }

  /**
   * Slices one piece by a world-space plane. Returns the new pieces (two, or none when
   * the plane missed or the result was degenerate).
   */
  slicePiece(p: Piece, worldPlane: THREE.Plane, opts: { separate?: number; forceDynamic?: boolean } = {}): Piece[] {
    if (!this.pieces.has(p.id)) return [];
    if (this.pieces.size >= MAX_PIECES) this.cull();
    const m = p.mesh.matrixWorld.clone();
    p.mesh.updateMatrixWorld();
    m.copy(p.mesh.matrixWorld);
    const inv = m.clone().invert();
    const localPlane = worldPlane.clone().applyMatrix4(inv);
    const parts = splitHull(p.local, localPlane);
    if (!parts) return [];

    const results: { hull: NonNullable<ReturnType<typeof buildHull>>; side: number }[] = [];
    for (let s = 0; s < 2; s++) {
      const hull = buildHull(parts[s]);
      if (!hull) continue;
      results.push({ hull, side: s === 0 ? 1 : -1 });
    }
    if (results.length < 2) {
      results.forEach((r) => r.hull.geometry.dispose());
      return [];
    }

    const linvel = p.body.linvel();
    const angvel = p.body.angvel();
    const quat = p.mesh.quaternion.clone();
    const wasFrozen = p.frozen;
    const dynamic = opts.forceDynamic || p.dynamic || this.buildings[p.building]?.active || false;
    this.removePiece(p, false);

    const out: Piece[] = [];
    const worldN = worldPlane.normal;
    for (const { hull, side } of results) {
      if (hull.volume < MIN_VOLUME) {
        hull.geometry.dispose();
        this.removedVolume += hull.volume;
        this.buildingRemoved[p.building] = (this.buildingRemoved[p.building] ?? 0) + hull.volume;
        continue;
      }
      const c = hull.centroid;
      const local = hull.vertices.map((v) => v.clone().sub(c));
      const cuts = [...p.cuts, localPlane].map((pl) => {
        // Re-centre: plane n·x + d = 0 with x = x' + c  ->  n·x' + (d + n·c) = 0
        return new THREE.Plane(pl.normal.clone(), pl.constant + pl.normal.dot(c));
      });
      hull.geometry.translate(-c.x, -c.y, -c.z);
      const wpos = c.clone().applyMatrix4(m);
      const np = this.createPiece(hull.geometry, local, cuts, hull.volume, hull.radius, wpos, quat, p.base, p.inner, p.building, dynamic);
      if (!np) continue;
      if (dynamic) {
        const sep = opts.separate ?? 0.6;
        np.body.setLinvel({ x: linvel.x + worldN.x * side * sep, y: linvel.y + worldN.y * side * sep, z: linvel.z + worldN.z * side * sep }, true);
        np.body.setAngvel(angvel, true);
      }
      if (wasFrozen) this.freeze(np);
      out.push(np);
    }
    return out;
  }

  freeze(p: Piece) {
    if (p.frozen) return;
    p.frozen = true;
    this.frozenCount++;
    p.mesh.material = this.frozenMaterial;
    p.body.setBodyType(RAPIER.RigidBodyType.Fixed, false);
  }

  /** Breaks a frozen piece into icy shards that fly apart and fade. */
  shatter(p: Piece, from: THREE.Vector3, strength = 6): Piece[] {
    const center = p.mesh.position.clone();
    let parts: Piece[] = [p];
    const rnd = () => Math.random() * 2 - 1;
    for (let k = 0; k < 3; k++) {
      const next: Piece[] = [];
      for (const q of parts) {
        const n = new THREE.Vector3(rnd(), rnd(), rnd()).normalize();
        const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, q.mesh.position.clone().add(new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(q.radius * 0.2)));
        const split = this.slicePiece(q, plane, { separate: 0, forceDynamic: true });
        if (split.length) next.push(...split);
        else if (this.pieces.has(q.id)) next.push(q);
      }
      parts = next;
    }
    for (const s of parts) {
      if (!this.pieces.has(s.id)) continue;
      if (s.frozen) {
        s.frozen = false;
        this.frozenCount--;
      }
      s.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
      s.dynamic = true;
      const dir = s.mesh.position.clone().sub(from).normalize().add(s.mesh.position.clone().sub(center).normalize()).normalize();
      s.body.setLinvel({ x: dir.x * strength, y: dir.y * strength + 2.5, z: dir.z * strength }, true);
      s.body.setAngvel({ x: rnd() * 6, y: rnd() * 6, z: rnd() * 6 }, true);
      s.dieAt = this.time + 2.5 + Math.random() * 1.5;
    }
    return parts;
  }

  /** Removes the smallest loose fragments when the piece budget runs out. */
  private cull() {
    const loose = [...this.pieces.values()].filter((p) => p.dynamic).sort((a, b) => a.volume - b.volume);
    for (let i = 0; i < 40 && i < loose.length; i++) this.removePiece(loose[i]);
  }

  step(dt: number) {
    this.time += dt;
    this.world.timestep = dt;
    this.world.step();
    for (const p of [...this.pieces.values()]) {
      if (p.dynamic && !p.frozen) {
        const t = p.body.translation();
        const r = p.body.rotation();
        p.mesh.position.set(t.x, t.y, t.z);
        p.mesh.quaternion.set(r.x, r.y, r.z, r.w);
        if (t.y < -30) this.removePiece(p);
      }
      if (p.dieAt < Infinity) {
        const left = p.dieAt - this.time;
        if (left <= 0) this.removePiece(p);
        else if (left < 0.6) p.mesh.scale.setScalar(left / 0.6);
      }
    }
  }

  /**
   * How much of the village is wrecked (0..1): for each building, the share of its volume
   * knocked loose (moved, tipped or removed), averaged over buildings so a cottage counts
   * as much as the big solid tower.
   */
  destruction(): number {
    const n = this.buildings.length;
    if (n === 0) return 0;
    const moved = this.buildingRemoved.slice();
    for (const p of this.pieces.values()) {
      if (!p.dynamic) continue;
      const d = p.mesh.position.distanceTo(p.spawnPos);
      const ang = p.mesh.quaternion.angleTo(p.spawnQuat);
      if (d > 0.75 || ang > 0.35) moved[p.building] = (moved[p.building] ?? 0) + p.volume;
    }
    let sum = 0;
    for (let b = 0; b < n; b++) sum += this.buildingVolume[b] > 0 ? Math.min(1, moved[b] / (this.buildingVolume[b] * 0.85)) : 0;
    return Math.min(1, sum / n);
  }

  meshes(): THREE.Object3D[] {
    return this.group.children;
  }

  pieceFromMesh(o: THREE.Object3D): Piece | undefined {
    return this.pieces.get(o.userData.pieceId as number);
  }

  clear() {
    for (const p of [...this.pieces.values()]) this.removePiece(p, false);
    this.buildings.length = 0;
    this.totalVolume = 0;
    this.removedVolume = 0;
    this.frozenCount = 0;
    this.buildingVolume = [];
    this.buildingRemoved = [];
  }
}

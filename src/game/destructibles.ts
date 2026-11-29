// Breakable world pieces: one convex hull = one mesh + one Rapier body.
// Buildings start as fixed bodies. The first hit on a building wakes every piece in it,
// so whatever was cut loose falls under gravity and the rest settles.

import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { bevelPoints, buildHull, splitHull } from './hull';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bakeSurface, LAYER, makeSurfaceMaterial } from './materials';
import { addOutline, addSmoothNormals, dropOutline, outlineMaterial } from './toon';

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
  /** Fragments from shattering fade out and disappear. */
  dieAt: number;
  spawnPos: THREE.Vector3;
  spawnQuat: THREE.Quaternion;
  dynamic: boolean;
  /** Texture layer of the outside faces (see materials.ts). */
  layer: number;
  /** Body-local -> rest space (where the piece sat in the intact building). */
  rest: THREE.Matrix4;
  /** Physics poses of the last two steps, for render interpolation. */
  prevPos: THREE.Vector3;
  prevQuat: THREE.Quaternion;
  curPos: THREE.Vector3;
  curQuat: THREE.Quaternion;
  /** Decorations (windows, trims) hang on a wall piece and stay fixed until it moves. */
  supportId: number | null;
  /** Speed after the last physics step (to notice hard landings). */
  speed: number;
  /** The body was asleep at the last step, and the mesh has caught up with it. */
  asleep?: boolean;
  settled?: boolean;
  /** Seconds it has been all but still. */
  calm?: number;
  /** Came to rest after being knocked loose, and was made a fixed body again. */
  frozen?: boolean;
  /** Seconds since it last moved fast. */
  looseFor?: number;
}

export interface BuildingDef {
  id: number;
  name: string;
  active: boolean;
}

/**
 * Each loose piece is a draw call and a physics body. An untouched building is drawn as one
 * merged mesh (see bake) and its bodies are fixed, so the world can start with well over a
 * thousand pieces and only what has been hit costs anything.
 */
const MAX_PIECES = 3200;
const MIN_VOLUME = 0.004;

export class Destructibles {
  readonly group = new THREE.Group();
  /** One merged mesh per untouched building. */
  readonly baked = new THREE.Group();
  private bakedOf = new Map<number, THREE.Mesh>();
  private ink = outlineMaterial({ width: 0.0022, min: 3, far: 170, smooth: true });
  /** Called once when a building is first disturbed (moving parts hand over to physics). */
  readonly onWake = new Map<number, () => void>();
  readonly pieces = new Map<number, Piece>();
  /** The pieces that can move: the only ones the per-step work looks at. */
  private loose = new Set<Piece>();
  /** Fixed decorations still hanging on a wall. */
  private hung = new Set<Piece>();
  /** Rubble that has come to rest and been made fixed again. */
  private frozen = new Set<Piece>();
  readonly buildings: BuildingDef[] = [];
  world!: RAPIER.World;
  terrainCollider: RAPIER.Collider | null = null;
  private nextId = 1;
  readonly material: THREE.MeshStandardMaterial;
  private totalVolume = 0;
  private removedVolume = 0;
  private time = 0;
  private seed = 7;
  private buildingVolume: number[] = [];
  private buildingRemoved: number[] = [];
  /** Called for each piece that gets removed (for dust effects). */
  onRemove?: (p: Piece) => void;
  /** Called when a flying piece lands hard (for impact sounds). `drop` is the speed lost. */
  onImpact?: (p: Piece, drop: number) => void;

  constructor() {
    this.material = makeSurfaceMaterial();
  }

  initPhysics() {
    this.world = new RAPIER.World({ x: 0, y: -12, z: 0 });
    this.world.timestep = 1 / 60;
  }

  /** The terrain as a heightfield, plus tree trunks and boulders as simple fixed shapes. */
  addTerrain(heights: Float32Array, cells: number, size: number, obstacles: { x: number; y: number; z: number; r: number; h: number; kind: string }[]) {
    const ground = this.world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    this.terrainCollider = this.world.createCollider(RAPIER.ColliderDesc.heightfield(cells, cells, heights, { x: size, y: 1, z: size }).setFriction(0.9), ground);
    this.ground = ground;
    this.obstacles = obstacles;
    this.obstacleColliders = obstacles.map((o) => this.obstacleCollider(o));
  }

  private ground!: RAPIER.RigidBody;
  private obstacles: { x: number; y: number; z: number; r: number; h: number; kind: string }[] = [];
  private obstacleColliders: (RAPIER.Collider | null)[] = [];
  private obstacleCollider(o: { x: number; y: number; z: number; r: number; h: number; kind: string }) {
    const desc = o.kind === 'tree' ? RAPIER.ColliderDesc.cylinder(o.h / 2, o.r).setTranslation(o.x, o.y + o.h / 2, o.z) : RAPIER.ColliderDesc.ball(o.r).setTranslation(o.x, o.y, o.z);
    return this.world.createCollider(desc.setFriction(0.8), this.ground);
  }
  /** A tree came down: its trunk no longer blocks anything. */
  removeObstacle(i: number) {
    const c = this.obstacleColliders[i];
    if (!c) return;
    this.world.removeCollider(c, false);
    this.obstacleColliders[i] = null;
  }
  /** Every felled tree's trunk is solid again (R key). */
  restoreObstacles() {
    this.obstacleColliders.forEach((c, i) => {
      if (!c) this.obstacleColliders[i] = this.obstacleCollider(this.obstacles[i]);
    });
  }

  addBuilding(name: string): number {
    const id = this.buildings.length;
    this.buildings.push({ id, name, active: false });
    this.buildingVolume[id] = 0;
    this.buildingRemoved[id] = 0;
    return id;
  }

  /** Adds a fixed building piece from world-space points. */
  addStatic(points: THREE.Vector3[], color: THREE.ColorRepresentation, inner: THREE.ColorRepresentation, building: number, layer: number = LAYER.plaster, bevel = 0.045, anchored = false) {
    const hull = buildHull(bevelPoints(points, bevel)) ?? buildHull(points);
    if (!hull) return;
    const local = hull.vertices.map((v) => v.clone().sub(hull.centroid));
    hull.geometry.translate(-hull.centroid.x, -hull.centroid.y, -hull.centroid.z);
    const rest = new THREE.Matrix4().makeTranslation(hull.centroid.x, hull.centroid.y, hull.centroid.z);
    const p = this.createPiece(hull.geometry, local, [], hull.volume, hull.radius, hull.centroid, new THREE.Quaternion(), new THREE.Color(color), new THREE.Color(inner), building, false, layer, rest);
    if (p) {
      this.totalVolume += hull.volume;
      this.buildingVolume[building] += hull.volume;
      if (anchored) {
        // Hang it on the nearest structural piece of the same building.
        let best: Piece | null = null;
        let bd = Infinity;
        for (const q of this.pieces.values()) {
          if (q === p || q.building !== building || q.supportId !== null) continue;
          const dd = q.mesh.position.distanceTo(p.mesh.position) - q.radius;
          if (dd < bd) {
            bd = dd;
            best = q;
          }
        }
        p.supportId = best ? best.id : null;
        if (best) this.hung.add(p);
      }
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
    layer: number,
    rest: THREE.Matrix4,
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
    paintPiece(geometry, rest, base, inner, layer, cuts, this.seed);
    const mesh = new THREE.Mesh(geometry, this.material);
    // Fixed pieces never move: their matrix is written once. Loose ones are updated by hand.
    mesh.matrixAutoUpdate = false;
    mesh.castShadow = volume > 0.02;
    mesh.receiveShadow = true;
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    const id = this.nextId++;
    mesh.userData.pieceId = id;
    mesh.updateMatrix();
    this.group.add(mesh);
    const piece: Piece = {
      id, mesh, body, local, cuts, volume, radius, building, base, inner,
      dieAt: Infinity,
      spawnPos: pos.clone(), spawnQuat: quat.clone(), dynamic, layer, rest,
      prevPos: pos.clone(), prevQuat: quat.clone(), curPos: pos.clone(), curQuat: quat.clone(),
      supportId: null,
      speed: 0,
    };
    this.pieces.set(id, piece);
    if (dynamic) {
      this.loose.add(piece);
      if (!this.looseShadows) mesh.castShadow = false;
    }
    return piece;
  }

  /**
   * Draws every untouched building as one mesh with an ink outline; its pieces stay in the
   * physics world and in `pieces`, only hidden. Call after building the world.
   */
  bake(only?: number) {
    const by = new Map<number, Piece[]>();
    for (const p of this.pieces.values()) {
      if (only === undefined ? p.dynamic || this.buildings[p.building]?.active : p.building !== only) continue;
      if (this.bakedOf.has(p.building)) continue;
      if (!by.has(p.building)) by.set(p.building, []);
      by.get(p.building)!.push(p);
    }
    for (const [b, list] of by) {
      const geos = list.map((p) => {
        const g = p.mesh.geometry.clone();
        if (p.dynamic) {
          p.mesh.position.copy(p.curPos);
          p.mesh.quaternion.copy(p.curQuat);
        }
        g.applyMatrix4(p.mesh.matrix.compose(p.mesh.position, p.mesh.quaternion, p.mesh.scale));
        return g;
      });
      const merged = mergeGeometries(geos);
      geos.forEach((g) => g.dispose());
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, this.material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      // Standing buildings get an ink line; a heap of rubble merged in mid-fight does not
      // (the smoothed normals it needs are too slow to work out without a hitch).
      if (only === undefined) {
        addSmoothNormals(merged, 2e-2);
        mesh.userData.shell = addOutline(mesh, this.ink, true);
      }
      this.baked.add(mesh);
      this.bakedOf.set(b, mesh);
      for (const p of list) p.mesh.visible = false;
    }
  }

  /** The building is about to change: back to one mesh per piece. */
  private unbake(b: number) {
    const mesh = this.bakedOf.get(b);
    if (!mesh) return;
    this.bakedOf.delete(b);
    this.baked.remove(mesh);
    if (mesh.userData.shell) dropOutline(mesh.userData.shell as THREE.Object3D);
    mesh.geometry.dispose();
    for (const p of this.pieces.values()) if (p.building === b) p.mesh.visible = true;
    const wake = this.onWake.get(b);
    if (wake) {
      this.onWake.delete(b);
      wake();
    }
  }

  /**
   * Wreckage that has come to rest is merged back into one mesh per building, so a field of
   * rubble costs one draw call until something stirs it. Checked a few buildings at a time.
   */
  private settleCursor = 0;
  private settle() {
    const n = this.buildings.length;
    if (!n) return;
    const b = this.settleCursor++ % n;
    if (!this.buildings[b].active || this.bakedOf.has(b)) return;
    // Nothing of it still moving, and some of it lying as rubble.
    for (const p of this.loose) if (p.building === b) return;
    let count = 0;
    for (const p of this.frozen) if (p.building === b) count++;
    if (count > 3) this.bake(b);
  }

  /** Freezes pieces that have come to rest (see step). */
  forceSleep = true;

  /** Whether loose pieces cast shadows (a quality tier can switch it off). */
  looseShadows = true;
  setLooseShadows(on: boolean) {
    this.looseShadows = on;
    for (const p of this.loose) p.mesh.castShadow = on && p.volume > 0.02;
  }

  /** Loose pieces, and how many of them are still moving (for tests and the report). */
  get looseCount() {
    return this.loose.size;
  }
  /** Pieces knocked loose that have come to rest and been frozen. */
  get rubbleCount() {
    return this.frozen.size;
  }
  get awakeCount() {
    let n = 0;
    for (const p of this.loose) if (!p.asleep) n++;
    return n;
  }

  /** How many buildings are still drawn as one mesh (for tests). */
  get bakedCount() {
    return this.bakedOf.size;
  }

  activateBuilding(b: number) {
    const def = this.buildings[b];
    if (!def || def.active) return;
    this.unbake(b);
    def.active = true;
    for (const p of this.pieces.values()) {
      if (p.building === b && !p.dynamic && p.supportId === null) this.makeDynamic(p);
    }
  }

  /**
   * A loose piece that has come to rest becomes a fixed body again: it costs the physics
   * nothing, can be stood on, and is woken with the rest of its building's rubble the next
   * time anything there is knocked loose.
   */
  private freeze(p: Piece) {
    if (!p.dynamic) return;
    p.dynamic = false;
    p.frozen = true;
    p.calm = 0;
    p.looseFor = 0;
    this.loose.delete(p);
    this.frozen.add(p);
    p.prevPos.copy(p.curPos);
    p.prevQuat.copy(p.curQuat);
    p.mesh.position.copy(p.curPos);
    p.mesh.quaternion.copy(p.curQuat);
    p.mesh.updateMatrix();
    p.body.setBodyType(RAPIER.RigidBodyType.Fixed, false);
  }

  makeDynamic(p: Piece) {
    p.supportId = null;
    this.hung.delete(p);
    if (p.dynamic) return;
    this.unbake(p.building);
    const thaw = p.frozen;
    p.frozen = false;
    this.frozen.delete(p);
    p.calm = 0;
    p.looseFor = 0;
    p.asleep = false;
    p.settled = false;
    p.dynamic = true;
    this.loose.add(p);
    if (!this.looseShadows) p.mesh.castShadow = false;
    p.prevPos.copy(p.mesh.position);
    p.curPos.copy(p.mesh.position);
    p.prevQuat.copy(p.mesh.quaternion);
    p.curQuat.copy(p.mesh.quaternion);
    p.body.setBodyType(RAPIER.RigidBodyType.Dynamic, true);
    p.body.wakeUp();
    // Rubble stirred: whatever else of this building lies frozen wakes too, or it would
    // hang in the air when what it rests on goes.
    if (thaw) for (const q of [...this.frozen]) if (q.building === p.building) this.makeDynamic(q);
  }

  removePiece(p: Piece, countAsDestroyed = true) {
    if (!this.pieces.has(p.id)) return;
    this.unbake(p.building);
    this.onRemove?.(p);
    this.pieces.delete(p.id);
    this.loose.delete(p);
    this.hung.delete(p);
    this.frozen.delete(p);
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
    p.mesh.updateMatrix();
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
      const rest = p.rest.clone().multiply(new THREE.Matrix4().makeTranslation(c.x, c.y, c.z));
      const np = this.createPiece(hull.geometry, local, cuts, hull.volume, hull.radius, wpos, quat, p.base, p.inner, p.building, dynamic, p.layer, rest);
      if (!np) continue;
      if (dynamic) {
        const sep = opts.separate ?? 0.6;
        np.body.setLinvel({ x: linvel.x + worldN.x * side * sep, y: linvel.y + worldN.y * side * sep, z: linvel.z + worldN.z * side * sep }, true);
        np.body.setAngvel(angvel, true);
      }
      out.push(np);
    }
    return out;
  }

  /** Removes the smallest loose fragments when the piece budget runs out. */
  private cull() {
    const loose = [...this.pieces.values()].filter((p) => p.dynamic).sort((a, b) => a.volume - b.volume);
    for (let i = 0; i < 40 && i < loose.length; i++) this.removePiece(loose[i]);
  }

  /** A turning part (windmill sails) drawn as plain meshes until its building is disturbed. */
  addSpinner(building: number, holder: THREE.Object3D, group: THREE.Object3D, speed: number, toPieces: () => void) {
    this.baked.add(holder);
    const sp = { holder, group, speed };
    this.spinners.push(sp);
    this.onWake.set(building, () => {
      this.spinners.splice(this.spinners.indexOf(sp), 1);
      toPieces();
      this.baked.remove(holder);
    });
  }
  private spinners: { holder: THREE.Object3D; group: THREE.Object3D; speed: number }[] = [];

  step(dt: number) {
    this.time += dt;
    for (const sp of this.spinners) sp.group.rotation.z += sp.speed * dt;
    this.world.timestep = dt;
    this.world.step();
    // Decorations let go once the wall they hang on moves, breaks or is gone.
    this.settle();
    for (const p of [...this.hung]) {
      if (p.supportId === null || p.dynamic) continue;
      const s = this.pieces.get(p.supportId);
      if (!s || (s.dynamic && (s.mesh.position.distanceTo(s.spawnPos) > 0.6 || s.mesh.quaternion.angleTo(s.spawnQuat) > 0.2))) this.makeDynamic(p);
    }
    for (const p of [...this.loose]) {
      // A piece that has come to rest costs nothing until something wakes it.
      const asleep = p.body.isSleeping();
      if (asleep && p.asleep && p.dieAt === Infinity) continue;
      // Stirred: its building's merged wreckage comes apart again.
      if (!asleep && this.bakedOf.has(p.building)) this.unbake(p.building);
      p.asleep = asleep;
      {
        const t = p.body.translation();
        const r = p.body.rotation();
        p.prevPos.copy(p.curPos);
        p.prevQuat.copy(p.curQuat);
        p.curPos.set(t.x, t.y, t.z);
        p.curQuat.set(r.x, r.y, r.z, r.w);
        if (asleep) {
          p.prevPos.copy(p.curPos);
          p.prevQuat.copy(p.curQuat);
        } else p.settled = false;
        p.mesh.position.copy(p.curPos);
        p.mesh.quaternion.copy(p.curQuat);
        {
          const v = p.body.linvel();
          const sp = Math.hypot(v.x, v.y, v.z);
          if (this.onImpact && p.speed - sp > 3.5 && p.volume > 0.03) this.onImpact(p, p.speed - sp);
          p.speed = sp;
          // Rubble in a heap can rock for ever without falling asleep. Once a piece has barely
          // moved for a second (or has ground on slowly for ten) it is frozen where it lies:
          // a fixed body again, until something disturbs its building (see freeze).
          // (Never body.sleep(): a body put to sleep by hand keeps falling with nothing
          // holding it up, and a woken tower sank through the ground that way.)
          const w = p.body.angvel();
          p.calm = sp < 0.6 && Math.hypot(w.x, w.y, w.z) < 1.4 ? (p.calm ?? 0) + dt : 0;
          p.looseFor = sp > 3 ? 0 : (p.looseFor ?? 0) + dt;
          if (this.forceSleep && p.dieAt === Infinity && (p.calm > 1 || (p.looseFor > 10 && sp < 1.5))) {
            this.freeze(p);
            continue;
          }
        }
        // Squeezed through the ground (it happens in a collapsing heap): gone.
        if (t.y < -8) this.removePiece(p);
      }
      if (p.dieAt < Infinity) {
        const left = p.dieAt - this.time;
        if (left <= 0) this.removePiece(p);
        else if (left < 0.6) p.mesh.scale.setScalar(left / 0.6);
      }
    }
  }

  /** Puts every moving piece back on its latest physics pose (game logic reads meshes). */
  snap() {
    for (const p of this.loose) {
      if (p.asleep) continue;
      p.mesh.position.copy(p.curPos);
      p.mesh.quaternion.copy(p.curQuat);
    }
  }

  /**
   * Render-only: blends each moving piece between its last two physics poses, so a
   * 60 Hz simulation looks smooth on a 120 Hz display. Call snap() before game logic.
   */
  interpolate(alpha: number) {
    for (const p of this.loose) {
      if (p.asleep && p.settled) continue;
      p.mesh.position.lerpVectors(p.prevPos, p.curPos, alpha);
      p.mesh.quaternion.slerpQuaternions(p.prevQuat, p.curQuat, alpha);
      p.mesh.updateMatrix();
      // One more frame after it falls asleep, so the mesh ends exactly on its rest pose.
      p.settled = p.asleep && p.prevPos.equals(p.curPos);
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
    for (const p of [...this.loose, ...this.frozen]) {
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
    this.onWake.clear();
    for (const sp of this.spinners) this.baked.remove(sp.holder);
    this.spinners = [];
    for (const b of [...this.bakedOf.keys()]) this.unbake(b);
    for (const p of [...this.pieces.values()]) this.removePiece(p, false);
    this.loose.clear();
    this.hung.clear();
    this.frozen.clear();
    this.buildings.length = 0;
    this.totalVolume = 0;
    this.removedVolume = 0;
    this.buildingVolume = [];
    this.buildingRemoved = [];
  }
}

const _tmpC = new THREE.Color();
/** Bakes the surface attributes: cut faces get the broken-stone layer and inner colour. */
function paintPiece(geometry: THREE.BufferGeometry, rest: THREE.Matrix4, base: THREE.Color, inner: THREE.Color, layer: number, cuts: THREE.Plane[], seed: number) {
  let s = seed;
  bakeSurface(geometry, rest, (a, b, _c, n) => {
    let isCut = false;
    for (const pl of cuts) {
      if (Math.abs(Math.abs(n.dot(pl.normal)) - 1) < 1e-3 && Math.abs(pl.distanceToPoint(a)) < 2e-3 && Math.abs(pl.distanceToPoint(b)) < 2e-3) {
        isCut = true;
        break;
      }
    }
    s = (s * 16807) % 2147483647;
    const jitter = ((s % 1000) / 1000 - 0.5) * 0.05;
    _tmpC.copy(isCut ? inner : base).offsetHSL(0, 0, jitter);
    return { layer: isCut && layer !== LAYER.glass ? LAYER.broken : layer, color: _tmpC };
  });
}

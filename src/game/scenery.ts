// Soft, rounded scenery built in code: trees with blob canopies (round oaks, pines, pink
// blossom trees, slim birches), bushes, boulders, and the rings of layered hills and far
// mountains round the valley. Trees are instanced per chunk with two levels of detail and
// can be knocked down one by one (the instance is hidden; game code spawns the pieces).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addOutline, outlineMaterial } from './toon';
import { cloudsOver } from './shade';
import { fbm, HALF, lakeDistance, noise, RIVER, RIVER_HALF, riverDistance, SITES, smooth, SPAWN, WORLD_SIZE, type World } from './world/heightmap';

export interface Obstacle {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  kind: 'tree' | 'rock';
}

export type TreeKindName = 'oak' | 'pine' | 'blossom' | 'birch' | 'bush';
export const TREE_KINDS: TreeKindName[] = ['oak', 'pine', 'blossom', 'birch', 'bush'];

/** What a tree is made of, for the pieces it breaks into (unit scale). */
export interface TreeParts {
  trunkH: number;
  trunkR: number;
  bark: string;
  /** Canopy lumps: centre, radius, colour. */
  lumps: { x: number; y: number; z: number; r: number; color: string }[];
}

export interface TreeSpot {
  x: number;
  y: number;
  z: number;
  sc: number;
  rot: number;
  kind: number;
  alive: boolean;
  /** Index into the obstacle list (-1 for bushes). */
  obstacle: number;
  slots: { mesh: THREE.InstancedMesh; i: number }[];
}

type Rnd = () => number;
const rng = (seed: number): Rnd => () => ((seed = (seed * 16807) % 2147483647) / 2147483647);

interface Wind {
  uDaylight: { value: number };
  uTime: { value: number };
  uWind: { value: THREE.Vector2 };
}

// ------------------------------------------------------------------ tree geometry

/** A lumpy ball with sphere normals, vertex colours darker underneath, aLeaf = 1. */
function lump(cx: number, cy: number, cz: number, r: number, detail: number, color: THREE.Color, seed: number, squash = 0.86, canopyY = cy, canopyH = r) {
  const g = new THREE.IcosahedronGeometry(1, detail);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  const leaf = new Float32Array(p.count).fill(1);
  const c = new THREE.Color();
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    // Big soft bumps: the silhouette of a cloud of leaves, not of a ball.
    const k = 0.86 + 0.26 * noise(x * 1.5 + seed, y * 1.5 + z * 1.3 + seed * 0.37) + 0.05 * noise(x * 3.3 + seed, z * 3.3 - y * 2.6);
    const px = cx + x * r * k, py = cy + y * r * k * squash, pz = cz + z * r * k;
    p.setXYZ(i, px, py, pz);
    n.setXYZ(i, x, y * 1.1 + 0.12, z);
    const t = THREE.MathUtils.clamp((py - (canopyY - canopyH)) / (2 * canopyH), 0, 1);
    c.copy(color).multiplyScalar(0.62 + 0.46 * t);
    col.set([c.r, c.g, c.b], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aLeaf', new THREE.BufferAttribute(leaf, 1));
  g.deleteAttribute('uv');
  g.normalizeNormals();
  return g;
}

function trunk(h: number, r0: number, r1: number, color: THREE.Color, seed: number, sides = 8) {
  const g = new THREE.CylinderGeometry(r1, r0, h, sides, 4);
  g.translate(0, h / 2, 0);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const y = p.getY(i);
    // A gentle lean, and roots that flare.
    const flare = 1 + 0.5 * Math.pow(1 - Math.min(1, y / (h * 0.3)), 2);
    p.setXYZ(i, p.getX(i) * flare + Math.sin(y * 0.8 + seed) * 0.09 * (y / h), y, p.getZ(i) * flare);
    const k = 0.8 + 0.3 * (y / h);
    col.set([color.r * k, color.g * k, color.b * k], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aLeaf', new THREE.BufferAttribute(new Float32Array(p.count), 1));
  g.deleteAttribute('uv');
  g.computeVertexNormals();
  return g;
}

function pineTier(y: number, r: number, h: number, color: THREE.Color, seed: number, sides: number) {
  const g = new THREE.ConeGeometry(r, h, sides, 3);
  g.translate(0, y + h / 2, 0);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const n = g.getAttribute('normal') as THREE.BufferAttribute;
  const col = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), py = p.getY(i), z = p.getZ(i);
    const t = (py - y) / h;
    const a = Math.atan2(z, x);
    // Scalloped, drooping skirt: boughs, not a traffic cone.
    const k = 1 + (1 - t) * (0.16 * Math.sin(a * 5 + seed) + 0.1 * Math.sin(a * 9 + seed * 2));
    p.setXYZ(i, x * k, py - (1 - t) * (1 - t) * h * 0.14 * (1 + 0.5 * Math.sin(a * 5 + seed)), z * k);
    const nl = Math.hypot(x, z) || 1;
    n.setXYZ(i, (x / nl) * 0.8, 0.6, (z / nl) * 0.8);
    const sh = 0.6 + 0.5 * t;
    col.set([color.r * sh, color.g * sh, color.b * sh], i * 3);
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aLeaf', new THREE.BufferAttribute(new Float32Array(p.count).fill(0.6), 1));
  g.deleteAttribute('uv');
  g.normalizeNormals();
  return g;
}

/** The list of parts of each kind of tree: the mesh and the breakage both come from it. */
export function treeParts(kind: TreeKindName, seed = 1): TreeParts {
  const rnd = rng(seed * 7919 + 13);
  const lumps: TreeParts['lumps'] = [];
  if (kind === 'oak') {
    const greens = ['#3f8c38', '#4c9a3b', '#5ea743', '#37823c'];
    lumps.push({ x: 0, y: 4.9, z: 0, r: 2.15, color: greens[1] });
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + rnd();
      lumps.push({ x: Math.cos(a) * 1.55, y: 4.0 + rnd() * 0.9, z: Math.sin(a) * 1.55, r: 1.25 + rnd() * 0.45, color: greens[i % greens.length] });
    }
    lumps.push({ x: 0.3, y: 6.3, z: -0.2, r: 1.35, color: greens[2] });
    return { trunkH: 3.6, trunkR: 0.3, bark: '#7a5433', lumps };
  }
  if (kind === 'blossom') {
    const pinks = ['#ff9cc6', '#ffb4d4', '#ff86b8', '#ffd0e4'];
    lumps.push({ x: 0, y: 3.7, z: 0, r: 1.7, color: pinks[0] });
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + rnd() * 1.4;
      lumps.push({ x: Math.cos(a) * 1.35, y: 3.1 + rnd() * 0.8, z: Math.sin(a) * 1.35, r: 1.0 + rnd() * 0.4, color: pinks[(i + 1) % pinks.length] });
    }
    lumps.push({ x: -0.2, y: 4.7, z: 0.2, r: 1.05, color: pinks[3] });
    return { trunkH: 2.7, trunkR: 0.22, bark: '#5b3d33', lumps };
  }
  if (kind === 'birch') {
    const greens = ['#8cbb42', '#a0c74e', '#7aae3d'];
    for (let i = 0; i < 4; i++) lumps.push({ x: (rnd() - 0.5) * 0.5, y: 3.6 + i * 1.25, z: (rnd() - 0.5) * 0.5, r: 1.35 - i * 0.2, color: greens[i % 3] });
    return { trunkH: 4.4, trunkR: 0.17, bark: '#e9e2d2', lumps };
  }
  if (kind === 'bush') {
    const greens = ['#3f8a3c', '#4f9b41', '#5ca84a'];
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + rnd();
      lumps.push({ x: Math.cos(a) * 0.55, y: 0.5 + rnd() * 0.2, z: Math.sin(a) * 0.55, r: 0.7 + rnd() * 0.3, color: greens[i] });
    }
    return { trunkH: 0, trunkR: 0, bark: '#5b3d33', lumps };
  }
  // Pine: the lumps stand for its tiers when it breaks.
  const tiers = [[1.5, 2.1], [3.0, 1.7], [4.4, 1.3], [5.7, 0.85]];
  for (const [y, r] of tiers) lumps.push({ x: 0, y: y + 0.8, z: 0, r: r * 0.8, color: '#27805a' });
  return { trunkH: 2.2, trunkR: 0.24, bark: '#6b4a31', lumps };
}

function buildTree(kind: TreeKindName, lod: boolean): THREE.BufferGeometry {
  const parts = treeParts(kind);
  const geos: THREE.BufferGeometry[] = [];
  if (parts.trunkH > 0) geos.push(trunk(parts.trunkH + 0.9, parts.trunkR * 1.25, parts.trunkR * 0.7, new THREE.Color(parts.bark), 3, lod ? 5 : 8));
  if (kind === 'pine') {
    const dark = new THREE.Color('#1f7350'), light = new THREE.Color('#2f9163');
    const tiers: [number, number, number][] = [[1.5, 2.1, 2.6], [3.0, 1.7, 2.3], [4.4, 1.3, 2.0], [5.7, 0.85, 1.8]];
    tiers.forEach(([y, r, h], i) => geos.push(pineTier(y, r, h, dark.clone().lerp(light, i / 3), 5 + i * 3, lod ? 7 : 12)));
  } else {
    const ys = parts.lumps.map((l) => l.y);
    const mid = (Math.min(...ys) + Math.max(...ys)) / 2;
    const half = (Math.max(...ys) - Math.min(...ys)) / 2 + 1.6;
    parts.lumps.forEach((l, i) => geos.push(lump(l.x, l.y, l.z, l.r, lod ? 1 : 3, new THREE.Color(l.color), 11 + i * 5, kind === 'birch' ? 1.15 : 0.86, mid, half)));
  }
  const g = mergeGeometries(geos.map((x) => (x.index ? x.toNonIndexed() : x)))!;
  geos.forEach((x) => x.dispose());
  return g;
}

const SWAY_GLSL = /* glsl */ `
  #ifdef USE_INSTANCING
    vec3 ip = instanceMatrix[3].xyz;
    float sway = (sin(uTime * 1.1 + ip.x * 0.37) * 0.6 + sin(uTime * 1.9 + ip.z * 0.5) * 0.4) * 0.006 * position.y * position.y;
    transformed.xz += uWind * sway;
    transformed += normal * sin(uTime * 2.6 + dot(position, vec3(1.3, 0.9, 1.1)) + ip.x) * 0.045 * aLeaf;
  #endif`;

function treeMaterial(wind: Wind) {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.9, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wind);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec2 uWind; attribute float aLeaf; varying float vLeaf; varying vec3 vObj;')
      .replace('#include <begin_vertex>', `vec3 transformed = vec3(position);\nvLeaf = aLeaf; vObj = position;\n${SWAY_GLSL}`);
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uDaylight; varying float vLeaf; varying vec3 vObj;
        float tHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float tNoise(vec3 p) {
          vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(tHash(i), tHash(i + vec3(1,0,0)), f.x), mix(tHash(i + vec3(0,1,0)), tHash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(tHash(i + vec3(0,0,1)), tHash(i + vec3(1,0,1)), f.x), mix(tHash(i + vec3(0,1,1)), tHash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        // Painted leaf clumps: two flat tones dabbed over the canopy.
        // Clumps that catch the sun go yellow-green, the hollows between them blue-green.
        float dab = smoothstep(0.44, 0.56, tNoise(vObj * 1.6)) * 0.6 + smoothstep(0.56, 0.64, tNoise(vObj * 4.4 + 3.0)) * 0.4;
        diffuseColor.rgb *= mix(vec3(1.0), mix(vec3(0.72, 0.85, 0.9), vec3(1.17, 1.13, 0.8), dab), step(0.3, vLeaf));`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.07, 0.1, 0.13) * vLeaf * uDaylight;`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
        {
          // A rim of light where the sunlit edge of the crown turns away from the eye.
          float lit = clamp(dot(reflectedLight.directDiffuse, vec3(1.0)) / max(dot(diffuseColor.rgb * directionalLights[0].color, vec3(1.0)) * RECIPROCAL_PI * 0.5, 1e-5), 0.0, 1.0);
          float rim = pow(1.0 - max(dot(geometryNormal, geometryViewDir), 0.0), 3.0) * step(0.3, vLeaf);
          reflectedLight.directDiffuse += diffuseColor.rgb * directionalLights[0].color * vec3(1.0, 0.96, 0.7) * (rim * lit * 0.2);
        }
        #endif`,
      );
    cloudsOver(sh);
  };
  m.customProgramCacheKey = () => 'tree-blob2';
  return m;
}

export function blockedForTree(world: World, x: number, z: number, margin = 3) {
  if (riverDistance(x, z) < RIVER_HALF + 3 || lakeDistance(x, z) < 3) return true;
  if (world.sample(world.path, x, z) > 0.15) return true;
  for (const s of SITES) if (Math.hypot(x - s.x, z - s.z) < s.r + margin) return true;
  // Keep the first view (spawn looking at the village) open.
  if (Math.abs(x - SPAWN.x) < 16 && z > -30 && z < SPAWN.z + 12) return true;
  return world.height(x, z) > 40 || Math.max(Math.abs(x), Math.abs(z)) > HALF - 6;
}

const TREE_CHUNK = 128;

export function makeTrees(world: World, obstacles: Obstacle[], wind: Wind) {
  const mat = treeMaterial(wind);
  const ink = outlineMaterial({ width: 0.0024, min: 4, far: 130, uniforms: wind as unknown as Record<string, THREE.IUniform>, pars: 'uniform float uTime; uniform vec2 uWind; attribute float aLeaf;', displace: SWAY_GLSL });
  const kinds = TREE_KINDS.map((k) => ({ hi: buildTree(k, false), lo: buildTree(k, true) }));

  // Jittered grid: dense where the forest mask is high, lone trees and bushes in the meadows.
  const rnd = rng(5);
  const spots: TreeSpot[] = [];
  const STEP = 7.5;
  for (let gz = -HALF + 6; gz < HALF - 6; gz += STEP) {
    for (let gx = -HALF + 6; gx < HALF - 6; gx += STEP) {
      const x = gx + rnd() * STEP * 0.8, z = gz + rnd() * STEP * 0.8;
      const pick = rnd(), sc = 0.85 + rnd() * 0.7, rot = rnd() * 6.28, kr = rnd(), br = rnd();
      const f = world.sample(world.forest, x, z);
      const tree = pick <= f * 0.9 + 0.03;
      // Bushes: at forest edges and dotted over the meadows.
      const bush = !tree && br < 0.05 + smooth(0.05, 0.4, f) * 0.25;
      if (!tree && !bush) continue;
      if (blockedForTree(world, x, z, bush ? 0 : 3)) continue;
      const y = world.height(x, z);
      let kind: number;
      if (bush) kind = 4;
      // Pines up the hills; oaks, blossom trees and birches lower down. Blossom trees gather in groves.
      else if (y > 16) kind = kr < 0.8 ? 1 : 3;
      else if (noise(x * 0.018 + 5, z * 0.018 + 9) > 0.6) kind = kr < 0.7 ? 2 : 0;
      else kind = kr < 0.5 ? 0 : kr < 0.68 ? 3 : kr < 0.9 ? 1 : 2;
      const spot: TreeSpot = { x, z, y: y - 0.12, sc: bush ? 0.8 + sc * 0.5 : sc, kind, rot, alive: true, obstacle: -1, slots: [] };
      if (!bush) {
        spot.obstacle = obstacles.length;
        obstacles.push({ x, y, z, r: 0.32 * sc, h: 5 * sc, kind: 'tree' });
      }
      spots.push(spot);
    }
  }
  const group = new THREE.Group();
  interface TreeChunk {
    x: number;
    z: number;
    hi: THREE.Object3D[];
    lo: THREE.Object3D[];
    bushes: THREE.Object3D[];
  }
  const chunks: TreeChunk[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const tint = new THREE.Color();
  const per = WORLD_SIZE / TREE_CHUNK;
  for (let cz = 0; cz < per; cz++) {
    for (let cx = 0; cx < per; cx++) {
      const x0 = cx * TREE_CHUNK - HALF, z0 = cz * TREE_CHUNK - HALF;
      const chunk: TreeChunk = { x: x0 + TREE_CHUNK / 2, z: z0 + TREE_CHUNK / 2, hi: [], lo: [], bushes: [] };
      kinds.forEach((k, ki) => {
        const mine = spots.filter((sp) => sp.kind === ki && sp.x >= x0 && sp.x < x0 + TREE_CHUNK && sp.z >= z0 && sp.z < z0 + TREE_CHUNK);
        if (!mine.length) return;
        for (const lod of ['hi', 'lo'] as const) {
          const mesh = new THREE.InstancedMesh(k[lod], mat, mine.length);
          mine.forEach((sp, i) => {
            m.compose(p.set(sp.x, sp.y, sp.z), q.setFromAxisAngle(up, sp.rot), s.set(sp.sc, sp.sc * (0.92 + ((i * 37) % 10) * 0.016), sp.sc));
            mesh.setMatrixAt(i, m);
            // A little of its own colour per tree.
            const hsh = Math.sin(sp.x * 12.9 + sp.z * 78.2) * 43758.5;
            const r = hsh - Math.floor(hsh);
            mesh.setColorAt(i, tint.setHSL(0, 0, 0.88 + r * 0.2));
            sp.slots.push({ mesh, i });
          });
          mesh.castShadow = lod === 'hi';
          // Lumpy canopies shadow themselves facet by facet; they only cast.
          mesh.receiveShadow = false;
          mesh.computeBoundingSphere();
          mesh.visible = lod === 'lo';
          group.add(mesh);
          chunk[lod].push(mesh);
          if (ki === 4) chunk.bushes.push(mesh);
          if (lod === 'hi') addOutline(mesh, ink, true);
        }
      });
      if (chunk.hi.length) chunks.push(chunk);
    }
  }
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);
  const api = {
    group,
    spots,
    count: spots.filter((sp) => sp.kind !== 4).length,
    lodBias: 1,
    bushes: true,
    update(cam: THREE.Vector3) {
      for (const c of chunks) {
        const d = Math.hypot(Math.max(0, Math.abs(cam.x - c.x) - TREE_CHUNK / 2), Math.max(0, Math.abs(cam.z - c.z) - TREE_CHUNK / 2));
        const hi = d < 80 * api.lodBias;
        const gone = d > 340 * api.lodBias;
        for (const o of c.hi) o.visible = hi;
        for (const o of c.lo) o.visible = !hi && !gone;
        // Bushes are small: far away they are not drawn at all.
        if (!api.bushes || d > 150 * api.lodBias) for (const o of c.bushes) o.visible = false;
      }
    },
    /** Hides one tree (its pieces are the caller's business). False when it was already down. */
    fell(i: number) {
      const sp = spots[i];
      if (!sp || !sp.alive) return false;
      sp.alive = false;
      for (const sl of sp.slots) {
        sl.mesh.setMatrixAt(sl.i, zero);
        sl.mesh.instanceMatrix.needsUpdate = true;
      }
      return true;
    },
    /** Stands every fallen tree up again (R key). */
    restore() {
      for (const sp of spots) {
        if (sp.alive) continue;
        sp.alive = true;
        for (const sl of sp.slots) {
          m.compose(p.set(sp.x, sp.y, sp.z), q.setFromAxisAngle(up, sp.rot), s.set(sp.sc, sp.sc * (0.92 + ((sl.i * 37) % 10) * 0.016), sp.sc));
          sl.mesh.setMatrixAt(sl.i, m);
          sl.mesh.instanceMatrix.needsUpdate = true;
        }
      }
    },
  };
  return api;
}

// ------------------------------------------------------------------ rocks

export function makeRocks(world: World, obstacles: Obstacle[]) {
  const rnd = rng(41);
  const spots: [number, number, number][] = [];
  // Along the river banks, plus boulders of every size across the meadows and hills.
  for (let i = 0; i < 90; i++) {
    const t = rnd();
    const seg = Math.floor(t * (RIVER.length - 1));
    const f = t * (RIVER.length - 1) - seg;
    const [ax, az] = RIVER[seg];
    const [bx, bz] = RIVER[seg + 1];
    const x = ax + (bx - ax) * f;
    const z = az + (bz - az) * f + (rnd() < 0.5 ? -1 : 1) * (RIVER_HALF + 0.3 + rnd() * 1.2);
    if (Math.abs(x) > HALF - 10) continue;
    spots.push([x, z, 0.25 + rnd() * 0.5]);
  }
  for (let i = 0; i < 520; i++) {
    const x = (rnd() * 2 - 1) * (HALF - 12), z = (rnd() * 2 - 1) * (HALF - 12);
    // Mostly small stones, some boulders, now and then a great one.
    const big = rnd();
    const r = big > 0.97 ? 2.6 + rnd() * 1.6 : 0.35 + rnd() * rnd() * 2.0;
    if (blockedForTree(world, x, z)) continue;
    if (rnd() > 0.3 + smooth(4, 24, world.height(x, z)) * 0.7) continue;
    spots.push([x, z, r]);
    // Big ones come with a litter of small ones.
    if (r > 1.2) for (let k = 0; k < 3; k++) spots.push([x + (rnd() - 0.5) * r * 3.4, z + (rnd() - 0.5) * r * 3.4, 0.2 + rnd() * 0.4]);
  }
  const grey = new THREE.Color('#aeb2ba'), warm = new THREE.Color('#c2b8a6'), moss = new THREE.Color('#5aa53c'), under = new THREE.Color('#6d7080');
  const BUCKET = WORLD_SIZE / 3;
  const buckets = new Map<number, THREE.BufferGeometry[]>();
  const c = new THREE.Color();
  for (const [x, z, r] of spots) {
    const g = new THREE.IcosahedronGeometry(1, r > 1 ? 3 : 2);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    const gn = g.getAttribute('normal') as THREE.BufferAttribute;
    const k = rnd() * 10;
    const sx = 1.0 + rnd() * 0.45, sy = 0.62 + rnd() * 0.3, sz = 0.85 + rnd() * 0.3;
    const base = grey.clone().lerp(warm, rnd() * 0.6).offsetHSL(0, 0, (rnd() - 0.5) * 0.08);
    const mossy = rnd() < 0.6 ? 0.35 + rnd() * 0.4 : 2;
    const col = new Float32Array(gp.count * 3);
    const rot = rnd() * 6.28, cr = Math.cos(rot), sr = Math.sin(rot);
    const y0 = world.height(x, z);
    for (let i = 0; i < gp.count; i++) {
      const vx = gp.getX(i), vy = gp.getY(i), vz = gp.getZ(i);
      // Low-frequency lumps only: a rounded, river-worn stone.
      const d = 0.8 + 0.32 * noise(vx * 1.3 + k, vz * 1.3 + vy * 1.1 + k) + 0.08 * noise(vx * 3.1 + k, vy * 3.1 - vz * 2.0);
      const lx = vx * d * sx, ly = vy * d * sy, lz = vz * d * sz;
      gp.setXYZ(i, x + (lx * cr - lz * sr) * r, y0 + (ly + sy * 0.25) * r, z + (lx * sr + lz * cr) * r);
      const nx = vx / sx, ny = vy / sy, nz = vz / sz;
      const nl = Math.hypot(nx, ny, nz) || 1;
      gn.setXYZ(i, (nx * cr - nz * sr) / nl, ny / nl, (nx * sr + nz * cr) / nl);
      c.copy(base).lerp(under, smooth(0.1, -0.7, vy) * 0.6);
      c.lerp(moss, smooth(mossy, mossy + 0.18, vy + (noise(vx * 2.5 + k, vz * 2.5) - 0.5) * 0.5));
      col.set([c.r, c.g, c.b], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.deleteAttribute('uv');
    const bi = Math.min(2, Math.floor((x + HALF) / BUCKET)) + 3 * Math.min(2, Math.floor((z + HALF) / BUCKET));
    if (!buckets.has(bi)) buckets.set(bi, []);
    buckets.get(bi)!.push(g);
    if (r > 0.7) obstacles.push({ x, y: y0 + r * 0.2, z, r: r * 0.8, h: r * 0.6, kind: 'rock' });
  }
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0 });
  mat.onBeforeCompile = (sh) => cloudsOver(sh);
  mat.customProgramCacheKey = () => 'rock';
  const ink = outlineMaterial({ width: 0.0022, min: 3, far: 110 });
  for (const geos of buckets.values()) {
    const mesh = new THREE.Mesh(mergeGeometries(geos)!, mat);
    geos.forEach((g) => g.dispose());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    addOutline(mesh, ink, true);
    group.add(mesh);
  }
  return { group, stones: spots.map(([x, z, r]) => ({ x, z, r })) };
}

// ------------------------------------------------------------------ hills and mountains

/**
 * Three rings round the valley, each further, higher and bluer than the last: wooded hills,
 * blue-green ridges, and pale mountains with snow. Flat painted colours with one shade tone
 * on the side away from the sun, like a backdrop.
 */
export function makeHills(sunDir: THREE.Vector3) {
  const group = new THREE.Group();
  const rings = [
    // Each ring further off is paler and bluer than the one in front: the air between does that.
    { r0: 318, r1: 500, h: 62, base: 6, freq: 2.3, seed: 3, lit: '#5fa052', shade: '#34726c', haze: 0.26, snow: 9 },
    { r0: 470, r1: 700, h: 150, base: 20, freq: 1.7, seed: 17, lit: '#6a9fb4', shade: '#4274a8', haze: 0.44, snow: 9 },
    { r0: 640, r1: 980, h: 320, base: 40, freq: 1.25, seed: 41, lit: '#a4bbea', shade: '#7391d8', haze: 0.56, snow: 0.6 },
  ];
  const hazeBase = new THREE.Color('#b7d9f2'), hazeWarm = new THREE.Color('#f0dcb4');
  const hazeC = new THREE.Color();
  const sunFlat = new THREE.Vector2(sunDir.x, sunDir.z).normalize();
  const snowC = new THREE.Color('#fff4e2'), snowShade = new THREE.Color('#c2d2ee');
  const mat = new THREE.MeshBasicMaterial({ vertexColors: true, fog: false, side: THREE.DoubleSide });
  const SEG = 360, ROWS = 14;
  for (const ring of rings) {
    const pos = new Float32Array((SEG + 1) * (ROWS + 1) * 3);
    const col = new Float32Array((SEG + 1) * (ROWS + 1) * 3);
    const hgt = new Float32Array((SEG + 1) * (ROWS + 1));
    const idx: number[] = [];
    const H = (i: number, j: number) => {
      const a = (i / SEG) * Math.PI * 2;
      const t = j / ROWS;
      const ca = Math.cos(a), sa = Math.sin(a);
      // The crest line wanders in and out and up and down; big soft shapes, small ones on top.
      const big = fbm(ca * ring.freq + ring.seed, sa * ring.freq + ring.seed * 0.7, 3);
      const peak = Math.pow(smooth(0.3, 0.75, fbm(ca * ring.freq * 2.2 + 9 + ring.seed, sa * ring.freq * 2.2 + 4, 3)), 1.4);
      const small = fbm(ca * ring.freq * 6 + 31, sa * ring.freq * 6 + t * 1.5 + ring.seed, 2) - 0.5;
      const crest = 0.42 + (big - 0.5) * 0.25;
      // A rounded hump across the ring, peaking at the crest.
      const u = t < crest ? t / crest : 1 - (t - crest) / (1 - crest);
      const dome = Math.pow(Math.sin(Math.min(1, Math.max(0, u)) * Math.PI * 0.5), 1.15);
      return ring.base * Math.min(1, t * 6) + dome * ring.h * (0.38 + big * 0.5 + peak * 0.75) * (1 + small * 0.22 * dome);
    };
    for (let i = 0; i <= SEG; i++) for (let j = 0; j <= ROWS; j++) hgt[i * (ROWS + 1) + j] = H(i % SEG, j);
    const lit = new THREE.Color(ring.lit), shade = new THREE.Color(ring.shade);
    const c = new THREE.Color();
    const nrm = new THREE.Vector3();
    for (let i = 0; i <= SEG; i++) {
      const a = (i / SEG) * Math.PI * 2;
      for (let j = 0; j <= ROWS; j++) {
        const k = i * (ROWS + 1) + j;
        const r = ring.r0 + (ring.r1 - ring.r0) * (j / ROWS);
        const y = hgt[k];
        pos.set([Math.cos(a) * r, y - 3, Math.sin(a) * r], k * 3);
        // Slope from neighbours, for the two-tone shade.
        const ip = ((i + 1) % (SEG + 1)) * (ROWS + 1) + j, im = ((i + SEG) % (SEG + 1)) * (ROWS + 1) + j;
        const dA = (hgt[ip] - hgt[im]) / (2 * ((Math.PI * 2 * r) / SEG));
        const dR = (hgt[i * (ROWS + 1) + Math.min(ROWS, j + 1)] - hgt[i * (ROWS + 1) + Math.max(0, j - 1)]) / (2 * ((ring.r1 - ring.r0) / ROWS));
        nrm.set(-dR * Math.cos(a) + dA * Math.sin(a), 1, -dR * Math.sin(a) - dA * Math.cos(a)).normalize();
        const light = smooth(0.38, 0.5, nrm.dot(sunDir));
        const top = y / (ring.h * 1.4);
        c.copy(shade).lerp(lit, light);
        if (top > ring.snow * 0.9) c.lerp(light > 0.5 ? snowC : snowShade, smooth(ring.snow, ring.snow + 0.07, top + (noise(a * 40, r * 0.05) - 0.5) * 0.16));
        // Distance haze: thick at the foot, thinner toward the crests, warm under the sun.
        const toSun = Math.max(0, Math.cos(a) * sunFlat.x + Math.sin(a) * sunFlat.y);
        hazeC.copy(hazeBase).lerp(hazeWarm, toSun * toSun * toSun * 0.6);
        c.lerp(hazeC, ring.haze + (1 - ring.haze) * 0.5 * (1 - smooth(0, 0.5, top)) * ring.haze * 2);
        col.set([c.r, c.g, c.b], k * 3);
        if (i < SEG && j < ROWS) idx.push(k, k + 1, k + ROWS + 1, k + 1, k + ROWS + 2, k + ROWS + 1);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    g.setIndex(idx);
    const mesh = new THREE.Mesh(g, mat);
    mesh.frustumCulled = false;
    mesh.userData.noAO = true;
    group.add(mesh);
  }
  // The floor of the world beyond the valley's edge.
  const floor = new THREE.Mesh(new THREE.RingGeometry(300, 1000, 64), new THREE.MeshBasicMaterial({ color: new THREE.Color('#5b9c49').lerp(hazeBase, 0.5), fog: false }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -1.5;
  floor.userData.noAO = true;
  group.add(floor);
  const dayFloor = floor.material.color.clone();
  const nightTint = new THREE.Color(0.042, 0.06, 0.13);
  const stormTint = new THREE.Color(1, 1, 1);
  let taken = 0, storm = 0;
  // The mountain rings use baked sunlight in their vertex colours: one tint darkens them all.
  const tint = () => {
    mat.color.setRGB(1, 1, 1).lerp(stormTint, storm * 0.8).lerp(nightTint, taken);
    floor.material.color.copy(dayFloor).multiply(mat.color);
  };
  return {
    group,
    setSunTaken(amount: number) {
      taken = amount;
      tint();
    },
    /** Spell weather reaches the mountains too. */
    setStorm(amount: number, color: THREE.Color) {
      storm = amount;
      stormTint.copy(color).multiplyScalar(0.85);
      tint();
    },
  };
}

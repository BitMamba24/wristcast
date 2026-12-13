// The shape of the world, as pure math: a 640 m square with a river valley through the
// middle, a lake in the east, hills and forests around it, paths, and flat pads where
// villages, camps and ruins stand. No rendering here, so the same data feeds the terrain
// mesh, the physics heightfield, the grass shader textures, monster AI and the tests.

export const WORLD_SIZE = 640;
export const HALF = WORLD_SIZE / 2;
/** Metres between height samples. */
export const CELL = 2;
/** Samples per side. */
export const GRID = WORLD_SIZE / CELL + 1;
/** The player may walk this far from the centre. */
export const WALK_LIMIT = 292;

export const SPAWN = { x: 0, z: 24 };
export const WATER_LEVEL = -0.26;
export const RIVER_HALF = 2.6;
export const RIVER: [number, number][] = [
  [-330, 46], [-250, 34], [-180, 24], [-110, 16], [-60, 11], [-30, 13], [-8, 11.5], [12, 9], [35, 11], [65, 8], [110, 10], [150, 17], [182, 24],
];
export const LAKE = { x: 212, z: 30, r: 44 };

export type SiteKind = 'village' | 'hamlet' | 'camp' | 'ruin' | 'castle' | 'mill';
export interface Site {
  name: string;
  kind: SiteKind;
  x: number;
  z: number;
  /** Radius of the flat pad. */
  r: number;
  /** Pad height (filled in when the world is built). */
  y: number;
}

/** Flat pads. The first one is the starting village, on the valley floor at height 0. */
export const SITES: Site[] = [
  { name: 'Meadow village', kind: 'village', x: 0, z: -11, r: 44, y: 0 },
  { name: 'Lakeside hamlet', kind: 'hamlet', x: 150, z: -62, r: 24, y: 0 },
  { name: 'Golem quarry', kind: 'camp', x: -118, z: -92, r: 17, y: 0 },
  { name: 'Shaman camp', kind: 'camp', x: 92, z: -158, r: 15, y: 0 },
  { name: 'Wisp hollow', kind: 'camp', x: -62, z: 112, r: 15, y: 0 },
  { name: 'Hill ruins', kind: 'ruin', x: 64, z: 86, r: 11, y: 0 },
  { name: 'West ruins', kind: 'ruin', x: -196, z: -18, r: 11, y: 0 },
  { name: 'Watch ruins', kind: 'ruin', x: 236, z: -92, r: 11, y: 0 },
  { name: 'Castle', kind: 'castle', x: 46, z: -80, r: 25, y: 0 },
  { name: 'Windmill', kind: 'mill', x: -54, z: -30, r: 9, y: 0 },
  { name: 'Meadow stones', kind: 'ruin', x: -46, z: 54, r: 10, y: 0 },
];

/** Building footprints (x, z, radius): bare earth, no grass, no trees. */
export const FOOTPRINTS: [number, number, number][] = [
  [-7, -12, 4], [5, -6, 4.5], [15, -15, 4.2], [-18, -3, 4.3], [4, -22, 4.8], [-20, -20, 5], [20, -2, 5], [29, -19, 4.2], [-33, -12, 4.2],
  // The town houses, round houses, the council hall and the great gate
  [-10, 3, 4.4], [12, 4, 4.4], [-14, -33, 4.6], [-27, 6, 4.2], [8, -37, 4], [-4, -46, 9.2], [30, -38.3, 6.5],
  // Castle yard, windmill, meadow stones
  [46, -80, 17], [-54, -30, 4.5], [-46, 54, 7.5],
  // Lakeside hamlet
  [142, -57, 4.6], [159, -69, 4.4], [153, -46, 4.4], [140, -74, 3],
  // Camps and ruins
  [-118, -92, 9], [92, -158, 9], [-62, 112, 9], [64, 86, 7.5], [-196, -18, 7.5], [236, -92, 7.5],
];

/** Dirt paths (polylines) between the places. */
export const PATHS: [number, number][][] = [
  [[0, 26], [1, 6], [-1, -8], [10, -30], [44, -44], [98, -58], [132, -62]],
  [[-12, -24], [-48, -52], [-88, -78], [-104, -88]],
  [[150, -84], [128, -118], [104, -146]],
  [[-4, 30], [-30, 66], [-52, 100]],
  [[20, 30], [44, 60], [58, 78]],
  [[-130, -84], [-170, -50], [-190, -28]],
  [[44, -44], [46, -56], [46, -66]],
  [[-24, -34], [-40, -34], [-50, -32]],
  [[-14, 34], [-30, 44], [-40, 50]],
];
const PATH_HALF = 1.5;

function hash(x: number, z: number) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
export function noise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
export function fbm(x: number, z: number, octaves = 4) {
  let s = 0, a = 0.5;
  for (let i = 0; i < octaves; i++) {
    s += a * noise(x, z);
    x = x * 2.03 + 17.1;
    z = z * 2.03 + 9.7;
    a *= 0.5;
  }
  return s;
}
export const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}
function polyDist(line: [number, number][], x: number, z: number) {
  let d = Infinity;
  for (let i = 0; i < line.length - 1; i++) d = Math.min(d, segDist(x, z, line[i][0], line[i][1], line[i + 1][0], line[i + 1][1]));
  return d;
}
export function riverDistance(x: number, z: number) {
  return polyDist(RIVER, x, z);
}
/** Distance to the lake shore: negative inside the lake. */
export function lakeDistance(x: number, z: number) {
  // A slightly wobbly outline so the shore is not a perfect circle.
  const a = Math.atan2(z - LAKE.z, x - LAKE.x);
  return Math.hypot(x - LAKE.x, z - LAKE.z) - LAKE.r * (1 + 0.12 * Math.sin(a * 3 + 1) + 0.07 * Math.sin(a * 5 + 2.3));
}
export function pathDistance(x: number, z: number) {
  let d = Infinity;
  for (const p of PATHS) d = Math.min(d, polyDist(p, x, z));
  return d;
}

/**
 * The cliff behind the village: a wall of rock about 26 m high across the north side, its
 * face turned to the houses. Big faces are carved into it (see carvings.ts). It is laid over
 * everything else, but never over another place's flat pad.
 */
export const CLIFF = { x0: -50, x1: 14, taper: 12, height: 26, rise: 8 };
/** Where the foot of the cliff is, at `x` (its face runs from here back `CLIFF.rise` metres). */
export function cliffToe(x: number) {
  return -60 + (noise(x * 0.07 + 4.3, 1.7) - 0.5) * 5;
}
export function cliffHeight(x: number, z: number) {
  const along = smooth(CLIFF.x0 - CLIFF.taper, CLIFF.x0, x) * (1 - smooth(CLIFF.x1, CLIFF.x1 + CLIFF.taper, x));
  if (along <= 0) return 0;
  const toe = cliffToe(x);
  if (z > toe) return 0;
  const across = smooth(toe, toe - CLIFF.rise, z);
  // A few ledges and cracks in the face, and a top that rolls a little.
  const top = CLIFF.height + 5 * (fbm(x * 0.03 + 8, z * 0.03 + 2, 3) - 0.5);
  const ledges = across * (1 - across) * 3 * (noise(x * 0.35, z * 0.35 + 9) - 0.5);
  return Math.max(0, top * across * along + ledges);
}

/** Height before pads, river and lake are cut in. */
function naturalHeight(x: number, z: number) {
  // The valley: flat near the river, the lake and the starting village.
  const dv = Math.min(riverDistance(x, z), lakeDistance(x, z), Math.hypot(x, z + 8) - 34);
  const v = smooth(16, 120, dv);
  const ridge = fbm(x * 0.0052 + 3.1, z * 0.0052 + 1.7, 4);
  const hills = 3 + 46 * Math.pow(Math.max(0, ridge - 0.18), 1.35) + 7 * fbm(x * 0.021, z * 0.021, 3);
  let h = v * hills;
  // Rim: the land climbs toward the mountains at the edge of the world.
  h += smooth(250, 330, Math.max(Math.abs(x), Math.abs(z))) * 26;
  return h;
}

/** The exact (unsampled) height. The game uses World.height(), the bilinear grid. */
export function heightAt(x: number, z: number) {
  let h = naturalHeight(x, z);
  let pad = 0;
  for (const s of SITES) {
    const w = 1 - smooth(s.r, s.r + 16, Math.hypot(x - s.x, z - s.z));
    if (w > 0) {
      h += (s.y - h) * w;
      pad = Math.max(pad, w);
    }
  }
  // Small undulation everywhere except on the pads, which must be exactly flat.
  h += (noise(x * 0.12, z * 0.12) - 0.5) * 0.3 * (1 - pad);
  // The cliff stands over the land, but stays off every flat pad except the village's own back edge.
  const cliff = cliffHeight(x, z);
  if (cliff > 0) {
    let keep = 1;
    for (const s of SITES) if (s.kind !== 'village') keep = Math.min(keep, smooth(s.r, s.r + 10, Math.hypot(x - s.x, z - s.z)));
    h = Math.max(h, h * (1 - keep) + cliff * keep);
  }
  const rd = riverDistance(x, z);
  h -= (1 - smooth(RIVER_HALF - 0.6, RIVER_HALF + 2.2, rd)) * 0.78;
  const ld = lakeDistance(x, z);
  if (ld < 4) h = Math.min(h, h - (1 - smooth(-10, 4, ld)) * 2.6);
  return h;
}

export interface World {
  /** Heights at grid points, row-major: index = iz * GRID + ix. */
  heights: Float32Array;
  /** 0..1 per grid point: how much grass grows there. */
  grass: Float32Array;
  /** 0..1: forest (trees, darker ground). */
  forest: Float32Array;
  /** 0..1: dirt path. */
  path: Float32Array;
  /** 0..1: sand and mud near water. */
  shore: Float32Array;
  sites: Site[];
  height(x: number, z: number): number;
  normal(x: number, z: number): [number, number, number];
  sample(grid: Float32Array, x: number, z: number): number;
}

let cached: World | null = null;

export function buildWorld(): World {
  if (cached) return cached;
  for (const s of SITES) if (s.kind !== 'village') s.y = Math.max(0.6, naturalHeight(s.x, s.z));
  const n = GRID;
  const heights = new Float32Array(n * n);
  const grass = new Float32Array(n * n);
  const forest = new Float32Array(n * n);
  const path = new Float32Array(n * n);
  const shore = new Float32Array(n * n);
  for (let iz = 0; iz < n; iz++) {
    const z = iz * CELL - HALF;
    for (let ix = 0; ix < n; ix++) {
      const x = ix * CELL - HALF;
      const i = iz * n + ix;
      const h = heightAt(x, z);
      heights[i] = h;
      const rd = riverDistance(x, z);
      const ld = lakeDistance(x, z);
      const water = Math.min(rd - RIVER_HALF, ld);
      const pd = pathDistance(x, z);
      const p = 1 - smooth(PATH_HALF * 0.5, PATH_HALF + 1.2, pd + (noise(x * 0.4, z * 0.4) - 0.5) * 1.2);
      let pad = 0;
      for (const s of SITES) pad = Math.max(pad, (1 - smooth(s.r * 0.55, s.r * 0.95, Math.hypot(x - s.x, z - s.z))) * (s.kind === 'village' ? 0 : s.kind === 'castle' || s.kind === 'mill' ? 0.3 : 0.75));
      const f = smooth(0.5, 0.64, fbm(x * 0.011 + 40, z * 0.011 + 7, 3)) * smooth(26, 60, Math.min(rd, ld)) * (1 - smooth(0, 1, pad * 2)) * (1 - p) * smooth(20, 60, Math.hypot(x - SPAWN.x, z - SPAWN.z + 20));
      let foot = 0;
      for (const [fx, fz, fr] of FOOTPRINTS) foot = Math.max(foot, 1 - smooth(fr - 1.5, fr + 1.2, Math.hypot(x - fx, z - fz)));
      // The cliff's face is bare stone: no grass, no trees, the bare-earth colour.
      const rock = cliffHeight(x, z) > 0 ? smooth(0.45, 1.0, Math.abs(cliffHeight(x, z + 1) - cliffHeight(x, z - 1)) / 2) : 0;
      forest[i] = f * (1 - rock);
      path[i] = Math.max(p, pad * 0.8, foot * 0.85, rock);
      shore[i] = 1 - smooth(0, 1.6, water);
      grass[i] = Math.max(0, Math.min(1, smooth(0.2, 1.2, water) * (1 - Math.max(p, pad * 0.8, smooth(0.3, 0.75, foot))) * (1 - f * 0.45) * (1 - smooth(34, 52, h)))) * (1 - rock);
    }
  }
  const sample = (g: Float32Array, x: number, z: number) => {
    const fx = Math.max(0, Math.min(n - 1.001, (x + HALF) / CELL));
    const fz = Math.max(0, Math.min(n - 1.001, (z + HALF) / CELL));
    const ix = Math.floor(fx), iz = Math.floor(fz);
    const tx = fx - ix, tz = fz - iz;
    const i = iz * n + ix;
    return (g[i] * (1 - tx) + g[i + 1] * tx) * (1 - tz) + (g[i + n] * (1 - tx) + g[i + n + 1] * tx) * tz;
  };
  const height = (x: number, z: number) => sample(heights, x, z);
  cached = {
    heights, grass, forest, path, shore, sites: SITES, sample, height,
    normal(x, z) {
      const e = CELL;
      const nx = height(x - e, z) - height(x + e, z);
      const nz = height(x, z - e) - height(x, z + e);
      const l = Math.hypot(nx, 2 * e, nz);
      return [nx / l, (2 * e) / l, nz / l];
    },
  };
  return cached;
}

/** Heights in the column-major layout Rapier's heightfield wants (rows along z). */
export function rapierHeights(w: World): Float32Array {
  const n = GRID;
  const out = new Float32Array(n * n);
  for (let ix = 0; ix < n; ix++) for (let iz = 0; iz < n; iz++) out[iz + ix * n] = w.heights[iz * n + ix];
  return out;
}

// Everything built by hands in the valley: the village under the carved cliff (plaster houses
// with warm tiled or flat roofs and water tanks up top, round houses, a council hall, a great
// wooden gate), a castle with a keep, a windmill, a bridge, fences, ruins, stone circles, a camp.
// All of it is made of convex blocks, so every block can be cut, thrown and knocked down.

import * as THREE from 'three';
import type { Destructibles } from './destructibles';
import { boxPoints, conePoints, gablePoints, prismPoints, roofSlabPoints } from './hull';
import { LAYER } from './materials';
import { buildWorld, SITES } from './world/heightmap';
import { addOutline, outlineMaterial } from './toon';

type Pts = THREE.Vector3[];

/** Ground height of the pad the current building stands on. */
let baseY = 0;

function place(points: Pts, x: number, z: number, rotY: number, y = baseY): Pts {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rotY);
  return points.map((p) => p.clone().applyQuaternion(q).add(new THREE.Vector3(x, y, z)));
}

interface HouseStyle {
  wall: string;
  wallInner: string;
  roof: string;
  roofInner: string;
  trim: string;
}

const STYLES: HouseStyle[] = [
  { wall: '#f6ecd4', wallInner: '#c9a57a', roof: '#d9482f', roofInner: '#8a2a1c', trim: '#5e3d26' },
  { wall: '#f3e6d0', wallInner: '#c09a72', roof: '#3f6fc9', roofInner: '#27447f', trim: '#4f3524' },
  { wall: '#f7f0dc', wallInner: '#bfa57e', roof: '#2f9a86', roofInner: '#1d6154', trim: '#5a3b25' },
  { wall: '#f1e2c6', wallInner: '#b8946a', roof: '#e0862c', roofInner: '#8f5216', trim: '#4a3122' },
  { wall: '#f5ead6', wallInner: '#c2a078', roof: '#7b57c9', roofInner: '#4a3380', trim: '#523726' },
];

/** The village under the cliff: cream plaster, roofs in warm reds, terracotta and moss. */
const TOWN: HouseStyle[] = [
  { wall: '#f4ead3', wallInner: '#c4a47c', roof: '#c9412b', roofInner: '#7a2418', trim: '#6b4a32' },
  { wall: '#efe2c8', wallInner: '#b99a72', roof: '#d8703a', roofInner: '#87411c', trim: '#5e4130' },
  { wall: '#f6eedb', wallInner: '#c6a982', roof: '#a8432f', roofInner: '#62241a', trim: '#5a3d2b' },
  { wall: '#ece0c4', wallInner: '#b4946b', roof: '#5f8a4a', roofInner: '#35532a', trim: '#5a4030' },
  { wall: '#f2e6cf', wallInner: '#bea07a', roof: '#d9562f', roofInner: '#83301a', trim: '#4f3a2b' },
];

function house(d: Destructibles, x: number, z: number, rot: number, w: number, depth: number, h: number, style: HouseStyle, name: string, timber = true) {
  const b = d.addBuilding(name);
  const t = 0.35;
  const add = (pts: Pts, color: string, inner: string, layer: number = LAYER.plaster, bevel = 0.045, anchored = false) => d.addStatic(place(pts, x, z, rot), color, inner, b, layer, bevel, anchored);
  const glassC = '#ffd9a0';
  /** A lit window on a wall whose outer face is at `face` along the wall normal. */
  const win = (cx: number, cy: number, face: number, axis: 'x' | 'z', sign: number, ww = 0.72, wh = 0.86) => {
    // Build facing +z (z = 0 is the wall's outer face), then turn to the wall. The parts are
    // stacked outward and never overlap: overlapping hulls get pushed apart by the physics
    // the moment the building wakes, and the windows would burst off.
    const fh = wh + 0.18;
    const parts: [Pts, string, string, number, number][] = [
      [boxPoints(ww + 0.18, fh, 0.06, 0, 0, 0.035), style.trim, style.roofInner, LAYER.wood, 0.015],
      [boxPoints(ww, wh, 0.02, 0, 0, 0.076), glassC, '#6b4a2f', LAYER.glass, 0.0],
      [boxPoints(0.06, wh, 0.03, 0, 0, 0.102), style.trim, style.roofInner, LAYER.wood, 0.008],
      [boxPoints(ww, 0.06, 0.03, 0, 0.02, 0.138), style.trim, style.roofInner, LAYER.wood, 0.008],
      [boxPoints(ww + 0.32, 0.08, 0.2, 0, -fh / 2 - 0.045, 0.106), style.trim, style.roofInner, LAYER.wood, 0.015],
    ];
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), axis === 'z' ? (sign > 0 ? 0 : Math.PI) : sign > 0 ? Math.PI / 2 : -Math.PI / 2);
    for (const [pts, c, inner, layer, bev] of parts) {
      const moved = pts.map((p) => p.clone().applyQuaternion(q).add(axis === 'z' ? new THREE.Vector3(cx, cy, face * sign) : new THREE.Vector3(face * sign, cy, cx)));
      add(moved, c, inner, layer, bev, true);
    }
  };
  const rows = 2;
  const rh = h / rows;

  // Front and back walls (along x), three columns; front has a door in the middle.
  const cols = 3;
  const cw = w / cols;
  for (const side of [1, -1]) {
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const isDoor = side === 1 && c === 1 && r === 0;
        if (isDoor) continue;
        if (side === 1 && r === 1) {
          // One long block above the door so nothing rests on air.
          if (c === 0) add(boxPoints(w - 0.02, rh - 0.02, t, 0, rh * 1.5, depth / 2 - t / 2), style.wall, style.wallInner);
          continue;
        }
        const cx = -w / 2 + cw * (c + 0.5);
        add(boxPoints(cw - 0.02, rh - 0.02, t, cx, rh * (r + 0.5), side * (depth / 2 - t / 2)), style.wall, style.wallInner);
      }
    }
  }
  // Side walls (along z), between front and back.
  const inner = depth - 2 * t;
  for (const side of [1, -1]) {
    for (let c = 0; c < 2; c++) {
      for (let r = 0; r < rows; r++) {
        const cz = -inner / 2 + (inner / 2) * (c + 0.5);
        add(boxPoints(t, rh - 0.02, inner / 2 - 0.02, side * (w / 2 - t / 2), rh * (r + 0.5), cz), style.wall, style.wallInner);
      }
    }
  }
  // Door frame lintel already covered by the upper block; add a small step and frame posts.
  add(boxPoints(cw * 0.9, 0.18, 0.5, 0, 0.09, depth / 2 + 0.2), style.trim, style.roofInner, LAYER.stone);
  // Plank door in the doorway.
  add(boxPoints(cw * 0.78, rh * 0.94, 0.1, 0, rh * 0.47 + 0.02, depth / 2 - t * 0.35), style.trim, style.roofInner, LAYER.wood, 0.02);
  // Lit windows: two either side of the door, two upstairs, one on each side wall.
  for (const c of [0, 2]) {
    const cx = -w / 2 + cw * (c + 0.5);
    win(cx, rh * 0.55, depth / 2, 'z', 1);
    win(cx, rh * 1.5, depth / 2, 'z', 1, 0.62, 0.72);
  }
  for (const sx of [1, -1]) win(0, rh * 0.6, w / 2, 'x', sx);

  // Half-timbering: dark beams on the plaster, hung on the walls (they fall when the wall goes).
  const bt = 0.07, bw = 0.15;
  if (timber) {
  const beam = (pts: Pts) => add(pts, style.trim, style.roofInner, LAYER.wood, 0.02, true);
  for (const side of [1, -1]) {
    const fz = side * (depth / 2 + bt / 2 + 0.004);
    const xs = [-w / 2 + bw / 2, -cw / 2, cw / 2, w / 2 - bw / 2];
    for (const bx of xs) beam(boxPoints(bw, h - 0.06, bt, bx, h / 2, fz));
    for (let i = 0; i < 3; i++) {
      const x0 = xs[i] + bw / 2 + 0.01, x1 = xs[i + 1] - bw / 2 - 0.01;
      if (!(side === 1 && i === 1)) beam(boxPoints(x1 - x0, bw * 0.8, bt, (x0 + x1) / 2, rh, fz));
      beam(boxPoints(x1 - x0, bw * 0.8, bt, (x0 + x1) / 2, h - 0.1, fz));
      // Diagonal braces on the blind back wall.
      if (side === -1 && i !== 1) {
        const len = Math.hypot(x1 - x0, rh - 0.3) * 0.86;
        const ang = Math.atan2(rh - 0.3, x1 - x0) * (i === 0 ? 1 : -1);
        beam(boxPoints(len, bw * 0.7, bt, 0, 0, 0).map((p) => p.applyAxisAngle(new THREE.Vector3(0, 0, 1), ang).add(new THREE.Vector3((x0 + x1) / 2, rh * 1.47, fz))));
      }
    }
  }
  for (const side of [1, -1]) {
    const fx = side * (w / 2 + bt / 2 + 0.004);
    const zs = [-depth / 2 + bw / 2 + 0.01, depth / 2 - bw / 2 - 0.01];
    for (const bz of zs) beam(boxPoints(bt, h - 0.06, bw, fx, h / 2, bz));
    beam(boxPoints(bt, bw * 0.8, zs[1] - zs[0] - bw - 0.02, fx, rh, 0));
    beam(boxPoints(bt, bw * 0.8, zs[1] - zs[0] - bw - 0.02, fx, h - 0.1, 0));
  }
  }

  // Gable roof along x.
  // (Steeper than this and the slabs slide off when the house is woken.)
  const rise = Math.min(w, depth) * 0.42;
  const half = depth / 2 + 0.35;
  for (const side of [1, -1] as const) add(roofSlabPoints(w + 0.6, half, rise, 0.22, side, h + 0.02), style.roof, style.roofInner, LAYER.roof, 0.03);
  for (const sx of [1, -1]) add(gablePoints(depth / 2 - 0.02, rise - 0.1, t, h + 0.02, sx * (w / 2 - t / 2)), style.wall, style.wallInner);
  // Ridge beam.
  add(boxPoints(w + 0.7, 0.16, 0.2, 0, h + 0.02 + rise + 0.22 + 0.085, 0), style.trim, style.roofInner, LAYER.wood, 0.03);
  // Chimney through the back slab.
  add(boxPoints(0.55, 1.6, 0.55, w * 0.25, h + rise * 0.6 + 0.4, -depth * 0.2), '#a49a8c', '#6d655b', LAYER.stone, 0.04);
}

function tower(d: Destructibles, x: number, z: number, name = 'Tower', R = 2.6, courses = 6, roof = '#4a5cc4') {
  const b = d.addBuilding(name);
  const stone = '#ebe3d2';
  const stoneInner = '#8d8476';
  const add = (pts: Pts, c = stone, i = stoneInner, layer: number = LAYER.stone, bevel = 0.05, anchored = false) => d.addStatic(place(pts, x, z, 0), c, i, b, layer, bevel, anchored);
  const segH = 2.4;
  const n = 8;
  let y = 0;
  for (let s = 0; s < courses; s++) {
    const r0 = R - s * 0.08;
    const r1 = R - (s + 1) * 0.08;
    // Two half-octagon blocks per course, alternating orientation like masonry.
    const rot = (s % 2) * (Math.PI / 4);
    for (const halfIdx of [0, 1]) {
      const pts: Pts = [];
      for (let k = 0; k <= n / 2; k++) {
        const a = rot + halfIdx * Math.PI + (k / n) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r0, y + 0.01, Math.sin(a) * r0));
        pts.push(new THREE.Vector3(Math.cos(a) * r1, y + segH - 0.01, Math.sin(a) * r1));
      }
      add(pts, s % 2 ? stone : '#ded5c2');
    }
    y += segH;
  }
  // Corbelled collar and battlements.
  const top = R - courses * 0.08;
  add(prismPoints(n, top, y, y + 0.7, top + 0.85, Math.PI / 8));
  y += 0.7;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const pts = boxPoints(0.9, 0.9, 0.5, 0, 0, 0).map((p) => p.applyAxisAngle(new THREE.Vector3(0, 1, 0), -a + Math.PI / 2).add(new THREE.Vector3(Math.cos(a) * (top + 0.5), y + 0.45, Math.sin(a) * (top + 0.5))));
    // Mortared to the collar: they stay put until the collar itself moves (loose, they used
    // to creep off the edge of an untouched tower).
    add(pts, stone, stoneInner, LAYER.stone, 0.05, true);
  }
  // Pointed roof in two parts.
  // Base inside the battlements (inner edge at r 2.35): overlapping hulls get pushed apart.
  add(prismPoints(n, top + 0.15, y + 0.05, y + 2.4, top * 0.62, Math.PI / 8), roof, '#232c52', LAYER.roof, 0.03);
  add(conePoints(n, top * 0.62, y + 2.4, 3.2, Math.PI / 8), roof, '#232c52', LAYER.roof, 0.03);
  // Banner pole tip
  add(prismPoints(4, 0.08, y + 5.6, y + 6.6), '#d8b04a', '#8a6c22', LAYER.wood, 0, true);
  // Two lit arrow-slit windows facing the meadow (on octagon faces, not corners).
  for (const [a, wy] of [[Math.PI * 0.375, 6.2], [Math.PI * 0.625, 10.6]] as const) {
    if (wy > courses * segH - 1) continue;
    // Outer face of the course (largest radius of its taper), plus a hair of clearance.
    const r = (R - Math.floor(wy / segH) * 0.08) * Math.cos(Math.PI / 8) + 0.012;
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2 - a);
    const at = new THREE.Vector3(Math.cos(a) * r, wy, Math.sin(a) * r);
    add(boxPoints(0.62, 1.3, 0.1, 0, 0, 0.05).map((p) => p.applyQuaternion(q).add(at)), '#a9a091', stoneInner, LAYER.stone, 0.02, true);
    add(boxPoints(0.34, 1.0, 0.03, 0, 0, 0.12).map((p) => p.applyQuaternion(q).add(at)), '#ffd9a0', stoneInner, LAYER.glass, 0, true);
  }
}

function ruins(d: Destructibles, x: number, z: number, rot: number, seed: number) {
  const b = d.addBuilding('Ruins');
  const stone = '#bdb6a8';
  const inner = '#857d71';
  const add = (pts: Pts, c = stone, layer: number = LAYER.moss) => d.addStatic(place(pts, x, z, rot), c, inner, b, layer, 0.06);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);

  // A row of columns with broken, slanted tops.
  for (let i = 0; i < 4; i++) {
    const cx = -4.5 + i * 3;
    const h = 2 + rnd() * 3.5;
    const pts = prismPoints(6, 0.55, 0, h, 0.5).map((p) => {
      if (p.y > 0) p.y = h + (rnd() - 0.5) * 0.8;
      return p.add(new THREE.Vector3(cx, 0, 0));
    });
    // split tall columns into drums
    if (h > 3.2) {
      const mid = 1.6;
      add(prismPoints(6, 0.55, 0, mid, 0.53).map((p) => p.add(new THREE.Vector3(cx, 0, 0))));
      add(pts.map((p) => (p.y < 0.1 ? new THREE.Vector3(p.x, mid + 0.01, p.z) : p)));
    } else add(pts);
    add(boxPoints(1.4, 0.3, 1.4, cx, 0.15, 0).map((p) => p), '#a9a293', LAYER.stone);
  }
  // An arch: two piers and a lintel.
  const ax = 0;
  const az = -4;
  add(boxPoints(0.9, 3.4, 0.9, ax - 1.6, 1.7, az));
  add(boxPoints(0.9, 3.4, 0.9, ax + 1.6, 1.7, az));
  add(boxPoints(4.4, 0.8, 1.0, ax, 3.8, az), '#c7c0b1', LAYER.stone);
  // Broken wall with a stepped top.
  for (let i = 0; i < 5; i++) {
    const hh = 0.8 + rnd() * 1.6 + (i === 2 ? 1 : 0);
    add(boxPoints(1.18, hh, 0.7, -6 + i * 1.2 + 0.6, hh / 2, 3.2));
  }
}

/** A ring of standing stones with a few lintels: where golems sleep and wisps gather. */
function stoneCircle(d: Destructibles, x: number, z: number, seed: number, name: string) {
  const b = d.addBuilding(name);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const add = (pts: Pts, c: string, layer: number = LAYER.moss) => d.addStatic(place(pts, x, z, 0), c, '#7d766a', b, layer, 0.07);
  const N = 7;
  const tops: [number, number, number][] = [];
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + rnd() * 0.2;
    const h = 2.6 + rnd() * 1.8;
    const w = 1.0 + rnd() * 0.5;
    const pts = boxPoints(w, h, 0.7, 0, h / 2, 0).map((p) => {
      // Taper and lean a little, like stones raised by hand.
      const k = 1 - (p.y / h) * 0.22;
      return new THREE.Vector3(p.x * k, p.y, p.z * k).applyAxisAngle(new THREE.Vector3(0, 1, 0), -a + Math.PI / 2).add(new THREE.Vector3(Math.cos(a) * 6.2, 0, Math.sin(a) * 6.2));
    });
    add(pts, i % 2 ? '#b3ad9f' : '#a59f92');
    tops.push([a, h, w]);
  }
  // Two lintels across neighbouring stones of similar height.
  for (const i of [0, 3]) {
    const [a0, h0] = tops[i];
    const [a1, h1] = tops[i + 1];
    const y = Math.min(h0, h1) + 0.02;
    const p0 = new THREE.Vector3(Math.cos(a0) * 6.2, 0, Math.sin(a0) * 6.2);
    const p1 = new THREE.Vector3(Math.cos(a1) * 6.2, 0, Math.sin(a1) * 6.2);
    const mid = p0.clone().add(p1).multiplyScalar(0.5);
    const ang = Math.atan2(p1.z - p0.z, p1.x - p0.x);
    add(boxPoints(p0.distanceTo(p1) + 1.1, 0.6, 0.8, 0, y + 0.3, 0).map((p) => p.applyAxisAngle(new THREE.Vector3(0, 1, 0), -ang).add(mid)), '#bdb7a9', LAYER.stone);
  }
  // An altar slab in the middle.
  add(boxPoints(2.4, 0.5, 1.4, 0, 0.25, 0), '#9d978a', LAYER.stone);
}

/** Hide tents and carved totem poles around a fire ring. */
function camp(d: Destructibles, x: number, z: number, seed: number, name: string) {
  const b = d.addBuilding(name);
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const add = (pts: Pts, c: string, inner: string, layer: number, bevel = 0.04) => d.addStatic(place(pts, x, z, 0), c, inner, b, layer, bevel);
  const hides = ['#a8794f', '#8f6a48', '#b58a5c'];
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 0.5;
    const cx = Math.cos(a) * 5.6, cz = Math.sin(a) * 5.6;
    const r = 1.9 + rnd() * 0.5;
    // Two stacked frusta: a tent that can be cut and that falls apart in sensible pieces.
    add(prismPoints(7, r, 0, 1.5, r * 0.55, a).map((p) => p.add(new THREE.Vector3(cx, 0, cz))), hides[i], '#5d432c', LAYER.wood);
    add(conePoints(7, r * 0.55, 1.5, 1.7, a).map((p) => p.add(new THREE.Vector3(cx, 0, cz))), hides[(i + 1) % 3], '#5d432c', LAYER.wood);
  }
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * Math.PI * 2 + 1.55;
    const cx = Math.cos(a) * 3.4, cz = Math.sin(a) * 3.4;
    let y = 0;
    for (let k = 0; k < 4; k++) {
      const h = 0.75 + rnd() * 0.2;
      const r = 0.34 - k * 0.03 + (k === 2 ? 0.16 : 0);
      add(prismPoints(6, r, y, y + h - 0.01, r * 0.9, rnd()).map((p) => p.add(new THREE.Vector3(cx, 0, cz))), k % 2 ? '#7a4a2c' : '#94603a', '#4d2e1b', LAYER.wood, 0.03);
      y += h;
    }
  }
  // Fire ring stones.
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    add(boxPoints(0.5, 0.32, 0.38, 0, 0.16, 0).map((p) => p.applyAxisAngle(new THREE.Vector3(0, 1, 0), -a).add(new THREE.Vector3(Math.cos(a) * 0.95, 0, Math.sin(a) * 0.95))), '#8f887c', '#5f5a52', LAYER.stone, 0.05);
  }
}


/**
 * A lit window on a building's wall, as three blocks stacked outward (frame, glass, sill).
 * `at` is the point on the wall's outer face, `out` the angle of the wall's outward normal
 * (0 faces +z). Every part is mortared on: it falls only when its wall does.
 */
function windowOn(add: (pts: Pts, c: string, inner: string, layer: number, bevel: number, anchored: boolean) => void, at: THREE.Vector3, out: number, style: HouseStyle, ww = 0.7, wh = 0.82) {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), out);
  const fh = wh + 0.16;
  const parts: [Pts, string, string, number, number][] = [
    [boxPoints(ww + 0.16, fh, 0.06, 0, 0, 0.035), style.trim, style.roofInner, LAYER.wood, 0.015],
    [boxPoints(ww, wh, 0.02, 0, 0, 0.076), '#ffd9a0', '#6b4a2f', LAYER.glass, 0],
    [boxPoints(ww + 0.3, 0.08, 0.18, 0, -fh / 2 - 0.045, 0.1), style.trim, style.roofInner, LAYER.wood, 0.015],
  ];
  for (const [pts, c, inner, layer, bev] of parts) add(pts.map((p) => p.applyQuaternion(q).add(at)), c, inner, layer, bev, true);
}

/** A round water tank on four short legs, standing on a flat roof at height `y`. */
function waterTank(add: (pts: Pts, c: string, inner: string, layer: number, bevel: number, anchored: boolean) => void, cx: number, cz: number, y: number, r = 0.72) {
  const leg = 0.75;
  for (const [lx, lz] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) add(boxPoints(0.13, leg, 0.13, cx + lx * r * 0.62, y + leg / 2, cz + lz * r * 0.62), '#6b5442', '#3e3026', LAYER.wood, 0.01, true);
  add(boxPoints(r * 1.9, 0.12, r * 1.9, cx, y + leg + 0.06, cz), '#7a604a', '#45362a', LAYER.wood, 0.015, true);
  const tank = prismPoints(10, r, y + leg + 0.13, y + leg + 1.35).map((p) => p.add(new THREE.Vector3(cx, 0, cz)));
  add(tank, '#9a8a73', '#5d5244', LAYER.wood, 0.02, true);
  add(conePoints(10, r + 0.08, y + leg + 1.36, 0.42).map((p) => p.add(new THREE.Vector3(cx, 0, cz))), '#7d3a2a', '#4a2118', LAYER.roof, 0.015, true);
}

/**
 * A plain two-storey town house with a flat roof: plaster walls in blocks, a door, a few lit
 * windows, a coloured eave all round, and a water tank (or a small room) up on the roof.
 */
function flatHouse(d: Destructibles, x: number, z: number, rot: number, w: number, depth: number, h: number, style: HouseStyle, name: string, top: 'tank' | 'room' | 'both' = 'tank') {
  const b = d.addBuilding(name);
  const t = 0.35;
  const add = (pts: Pts, c: string, inner: string, layer: number = LAYER.plaster, bevel = 0.045, anchored = false) => d.addStatic(place(pts, x, z, rot), c, inner, b, layer, bevel, anchored);
  const rows = 2, rh = h / rows, cols = 3, cw = w / cols;
  for (const side of [1, -1]) {
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        if (side === 1 && c === 1 && r === 0) continue;
        if (side === 1 && r === 1) {
          if (c === 0) add(boxPoints(w - 0.02, rh - 0.02, t, 0, rh * 1.5, depth / 2 - t / 2), style.wall, style.wallInner);
          continue;
        }
        add(boxPoints(cw - 0.02, rh - 0.02, t, -w / 2 + cw * (c + 0.5), rh * (r + 0.5), side * (depth / 2 - t / 2)), style.wall, style.wallInner);
      }
    }
  }
  const inner = depth - 2 * t;
  for (const side of [1, -1]) for (let r = 0; r < rows; r++) add(boxPoints(t, rh - 0.02, inner - 0.02, side * (w / 2 - t / 2), rh * (r + 0.5), 0), style.wall, style.wallInner);
  // Door, step and a little tiled hood over the door.
  add(boxPoints(cw * 0.78, rh * 0.94, 0.1, 0, rh * 0.47 + 0.02, depth / 2 - t * 0.35), style.trim, style.roofInner, LAYER.wood, 0.02);
  add(boxPoints(cw * 0.9, 0.18, 0.5, 0, 0.09, depth / 2 + 0.2), '#b8ad9b', '#7a7064', LAYER.stone);
  add(boxPoints(cw * 1.3, 0.14, 0.7, 0, rh * 0.98, depth / 2 + 0.36), style.roof, style.roofInner, LAYER.roof, 0.03, true);
  // Windows: front, both storeys either side of the door, and one upstairs on each end.
  for (const c of [0, 2]) for (const r of [0, 1]) windowOn(add, new THREE.Vector3(-w / 2 + cw * (c + 0.5), rh * (r + 0.55), depth / 2), 0, style);
  for (const sx of [1, -1]) windowOn(add, new THREE.Vector3(sx * w / 2, rh * 1.55, 0), sx * Math.PI / 2, style);
  // Flat roof: a slab with a coloured eave band hanging over every side.
  add(boxPoints(w + 0.5, 0.24, depth + 0.5, 0, h + 0.12, 0), '#d8cdb7', '#9a8f7c', LAYER.stone, 0.03);
  for (const sz of [1, -1]) add(boxPoints(w + 0.8, 0.3, 0.32, 0, h + 0.1, sz * (depth / 2 + 0.41)), style.roof, style.roofInner, LAYER.roof, 0.03, true);
  for (const sx of [1, -1]) add(boxPoints(0.32, 0.3, depth + 0.5, sx * (w / 2 + 0.41), h + 0.1, 0), style.roof, style.roofInner, LAYER.roof, 0.03, true);
  const roofY = h + 0.24;
  if (top === 'room' || top === 'both') {
    const rw = w * 0.42, rd = depth * 0.5, rhh = 1.9;
    add(boxPoints(rw, rhh, rd, -w * 0.22, roofY + rhh / 2, -depth * 0.18), style.wall, style.wallInner);
    add(boxPoints(rw + 0.5, 0.2, rd + 0.5, -w * 0.22, roofY + rhh + 0.1, -depth * 0.18), style.roof, style.roofInner, LAYER.roof, 0.03);
  }
  if (top === 'tank' || top === 'both') waterTank(add, w * 0.26, -depth * 0.12, roofY);
}

/** A round house: a ring of plaster blocks in two storeys, a flat roof disc with a red rim, a tank on top. */
function roundHouse(d: Destructibles, x: number, z: number, rot: number, R: number, h: number, style: HouseStyle, name: string) {
  const b = d.addBuilding(name);
  const t = 0.4, n = 10, rows = 2, rh = h / rows;
  const add = (pts: Pts, c: string, inner: string, layer: number = LAYER.plaster, bevel = 0.045, anchored = false) => d.addStatic(place(pts, x, z, rot), c, inner, b, layer, bevel, anchored);
  // Segment k spans angles k..k+1; segment 0 faces +z on the ground floor and is the doorway.
  const gap = 0.012;
  for (let r = 0; r < rows; r++) {
    for (let k = 0; k < n; k++) {
      if (r === 0 && k === 0) continue;
      const a0 = Math.PI / 2 - Math.PI / n + (k / n) * Math.PI * 2 + gap, a1 = a0 + (Math.PI * 2) / n - 2 * gap;
      const pts: Pts = [];
      for (const a of [a0, a1]) for (const rr of [R - t, R]) for (const y of [r * rh + 0.01, (r + 1) * rh - 0.01]) pts.push(new THREE.Vector3(Math.cos(a) * rr, y, Math.sin(a) * rr));
      add(pts, style.wall, style.wallInner);
    }
  }
  add(boxPoints(1.0, rh * 0.94, 0.1, 0, rh * 0.47 + 0.02, R - t * 0.4), style.trim, style.roofInner, LAYER.wood, 0.02);
  // Windows on the segments either side of the door (both storeys) and on the back, upstairs.
  for (const k of [2, 8, 5]) {
    const a = Math.PI / 2 + (k / n) * Math.PI * 2;
    const ro = R * Math.cos(Math.PI / n) + 0.01;
    for (const r of k === 5 ? [1] : [0, 1]) windowOn(add, new THREE.Vector3(Math.cos(a) * ro, rh * (r + 0.55), Math.sin(a) * ro), Math.PI / 2 - a, style, 0.6, 0.78);
  }
  add(prismPoints(14, R + 0.35, h, h + 0.24, R + 0.35), '#d8cdb7', '#9a8f7c', LAYER.stone, 0.03);
  add(prismPoints(14, R + 0.6, h - 0.06, h + 0.3, R + 0.5), style.roof, style.roofInner, LAYER.roof, 0.03, true);
  waterTank(add, 0, -R * 0.2, h + 0.3, 0.8);
}

/**
 * The council hall: two broad octagonal storeys, each under its own wide flared roof in
 * vermilion, a gallery round the upper storey, and a pale lantern drum on top.
 */
function councilHall(d: Destructibles, x: number, z: number, rot: number) {
  const b = d.addBuilding('Council hall');
  const add = (pts: Pts, c: string, inner: string, layer: number = LAYER.plaster, bevel = 0.05, anchored = false) => d.addStatic(place(pts, x, z, rot), c, inner, b, layer, bevel, anchored);
  const wall = '#f3e7cf', wallIn = '#bfa27c', red = '#c63b27', redIn = '#6f2015', wood = '#5b3d29';
  const n = 8;
  const ring = (R: number, t: number, y0: number, y1: number, skip: (k: number) => boolean) => {
    for (let k = 0; k < n; k++) {
      if (skip(k)) continue;
      const a0 = Math.PI / 2 - Math.PI / n + (k / n) * Math.PI * 2 + 0.01, a1 = a0 + (Math.PI * 2) / n - 0.02;
      const pts: Pts = [];
      for (const a of [a0, a1]) for (const rr of [R - t, R]) for (const y of [y0 + 0.01, y1 - 0.01]) pts.push(new THREE.Vector3(Math.cos(a) * rr, y, Math.sin(a) * rr));
      add(pts, wall, wallIn);
    }
  };
  // Stone plinth, then the ground storey (doorway facing +z) in two courses.
  add(prismPoints(n, 7.4, 0, 0.6, 7.2, Math.PI / n), '#b9ae9a', '#7b7163', LAYER.stone, 0.05);
  ring(6.4, 0.5, 0.6, 3.1, (k) => k === 0);
  ring(6.4, 0.5, 3.1, 5.6, () => false);
  add(boxPoints(2.2, 2.4, 0.12, 0, 1.8, 6.4 * Math.cos(Math.PI / n) - 0.25), wood, '#3a281b', LAYER.wood, 0.02);
  // Wide lower roof: a flared skirt over the ground storey.
  add(prismPoints(n, 8.6, 5.6, 6.9, 5.4, Math.PI / n), red, redIn, LAYER.roof, 0.04);
  // Upper storey and its gallery rail.
  ring(4.6, 0.45, 6.9, 10.2, () => false);
  add(prismPoints(n, 5.6, 6.9, 7.15, 5.6, Math.PI / n), '#d8cdb7', '#9a8f7c', LAYER.wood, 0.03);
  // Upper roof, then the lantern drum and its cap.
  add(prismPoints(n, 6.6, 10.2, 11.6, 2.6, Math.PI / n), red, redIn, LAYER.roof, 0.04);
  add(prismPoints(n, 2.0, 11.6, 13.0, 2.0, Math.PI / n), '#f1e3c2', wallIn, LAYER.plaster, 0.03);
  add(conePoints(n, 2.6, 13.0, 1.6, Math.PI / n), red, redIn, LAYER.roof, 0.03);
  // Windows round both storeys.
  for (let k = 1; k < n; k++) {
    const a = Math.PI / 2 + (k / n) * Math.PI * 2;
    const ro = 6.4 * Math.cos(Math.PI / n) + 0.01;
    windowOn(add, new THREE.Vector3(Math.cos(a) * ro, 3.0, Math.sin(a) * ro), Math.PI / 2 - a, TOWN[0], 1.0, 1.2);
  }
  for (let k = 0; k < n; k += 2) {
    const a = Math.PI / 2 + (k / n) * Math.PI * 2;
    const ro = 4.6 * Math.cos(Math.PI / n) + 0.01;
    windowOn(add, new THREE.Vector3(Math.cos(a) * ro, 8.7, Math.sin(a) * ro), Math.PI / 2 - a, TOWN[0], 0.9, 1.0);
  }
}

/** The great gate: two tall posts, a double lintel under a tiled cap, and its two doors standing open. */
function greatGate(d: Destructibles, x: number, z: number, rot: number) {
  const b = d.addBuilding('Great gate');
  const add = (pts: Pts, c: string, inner: string, layer: number = LAYER.wood, bevel = 0.04, anchored = false) => d.addStatic(place(pts, x, z, rot), c, inner, b, layer, bevel, anchored);
  const wood = '#6e4a2f', woodIn = '#3f2a1a', W = 8.4, H = 8.5;
  for (const sx of [-1, 1]) {
    add(boxPoints(1.4, 0.8, 1.4, sx * (W / 2 + 0.6), 0.4, 0), '#b4a994', '#776d5f', LAYER.stone);
    add(boxPoints(1.0, H, 1.0, sx * (W / 2 + 0.6), 0.8 + H / 2, 0), wood, woodIn);
  }
  add(boxPoints(W + 3.6, 0.7, 1.2, 0, 0.8 + H + 0.35, 0), wood, woodIn);
  add(boxPoints(W + 2.2, 0.5, 0.9, 0, 0.8 + H - 1.3, 0), wood, woodIn);
  // Tiled cap over the lintel, in two slabs.
  for (const side of [1, -1] as const) add(roofSlabPoints(W + 4.4, 1.25, 0.7, 0.2, side, 0.8 + H + 0.72), '#4b5a4d', '#283028', LAYER.roof, 0.03);
  // The doors, swung open against the inside of the posts.
  for (const sx of [-1, 1]) add(boxPoints(0.3, H - 1.8, W / 2 - 0.3, sx * (W / 2 - 0.25), 0.8 + (H - 1.8) / 2, -(W / 4) - 0.3), '#7d5636', woodIn, LAYER.wood, 0.03);
}

/** A stone well for the hamlet square. */
function well(d: Destructibles, x: number, z: number) {
  const b = d.addBuilding('Well');
  const add = (pts: Pts, c: string, layer: number) => d.addStatic(place(pts, x, z, 0), c, '#7d766a', b, layer, 0.04);
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * Math.PI * 2;
    add(boxPoints(1.0, 0.9, 0.36, 0, 0.45, 0).map((p) => p.applyAxisAngle(new THREE.Vector3(0, 1, 0), -a + Math.PI / 2).add(new THREE.Vector3(Math.cos(a) * 0.95, 0, Math.sin(a) * 0.95))), '#b3ad9f', LAYER.stone);
  }
  for (const sx of [1, -1]) add(boxPoints(0.16, 2.3, 0.16, sx * 1.25, 1.15, 0), '#6b4a2f', LAYER.wood);
  add(boxPoints(2.9, 0.16, 0.2, 0, 2.38, 0), '#6b4a2f', LAYER.wood);
  for (const side of [1, -1] as const) add(roofSlabPoints(3.2, 0.9, 0.6, 0.1, side, 2.47), '#566a8f', LAYER.roof);
}

/** A straight curtain wall of big blocks from (x0, z0) to (x1, z1), with battlements and an optional gate. */
function wall(d: Destructibles, name: string, x0: number, z0: number, x1: number, z1: number, gate = false) {
  const b = d.addBuilding(name);
  const len = Math.hypot(x1 - x0, z1 - z0);
  const rot = Math.atan2(-(z1 - z0), x1 - x0);
  const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
  const cols = Math.max(2, Math.round(len / 2));
  const bl = len / cols, bh = 1.15, th = 1.1, rows = 4;
  const add = (pts: Pts, c: string, layer: number = LAYER.stone, anchored = false, bevel = 0.07) => d.addStatic(place(pts, cx, cz, rot), c, '#8d8476', b, layer, bevel, anchored);
  const mid = (cols - 1) / 2;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const inGate = gate && Math.abs(c - mid) < 1;
      if (inGate && r < rows - 1) continue;
      // The lintel: one long block over the gate, resting on the blocks either side.
      if (gate && r === rows - 1 && Math.abs(c - mid) < 2) {
        if (c === Math.ceil(mid - 2 + 0.01)) {
          const n = Math.abs(mid % 1) > 0.1 ? 4 : 3;
          add(boxPoints(bl * n - 0.03, bh - 0.02, th, 0, bh * (r + 0.5), 0), '#cfc8ba');
        }
        continue;
      }
      add(boxPoints(bl - 0.03, bh - 0.02, th, -len / 2 + bl * (c + 0.5), bh * (r + 0.5), 0), (r + c) % 2 ? '#ebe3d2' : '#ddd4c1');
    }
  }
  for (let c = 0; c < cols; c += 2) add(boxPoints(bl * 0.62, 0.8, th * 0.8, -len / 2 + bl * (c + 0.5), bh * rows + 0.4, 0), '#d6d0c4', LAYER.stone, true);
  if (gate) {
    // Two wooden doors standing open, hung on the gateposts.
    for (const sx of [-1, 1]) add(boxPoints(0.16, bh * 2.8, bl * 0.9, sx * (bl * (Math.abs(mid % 1) > 0.1 ? 1 : 0.5) - 0.1), bh * 1.4 + 0.02, th / 2 + bl * 0.45 + 0.02), '#7a4f2c', LAYER.wood, true, 0.03);
  }
}

/** The square keep in the middle of the castle. */
function keep(d: Destructibles, x: number, z: number) {
  const b = d.addBuilding('Keep');
  const add = (pts: Pts, c: string, layer: number = LAYER.stone, anchored = false, bevel = 0.08, inner = '#8d8476') => d.addStatic(place(pts, x, z, 0), c, inner, b, layer, bevel, anchored);
  const W = 8, t = 1.3, bh = 1.5, rows = 7;
  const cols = ['#efe8d8', '#e0d7c4', '#e7dfcd'];
  // Laid like a log cabin: each course is four long blocks, and the pair that runs the full
  // width swaps every course, so the corners lock and the keep stands when it is woken.
  for (let r = 0; r < rows; r++) {
    const longX = r % 2 === 0;
    for (const side of [1, -1]) {
      add(boxPoints(longX ? W : W - 2 * t - 0.02, bh - 0.02, t, 0, bh * (r + 0.5), side * (W / 2 - t / 2)), cols[(r + (side > 0 ? 0 : 1)) % 3]);
      add(boxPoints(t, bh - 0.02, longX ? W - 2 * t - 0.02 : W, side * (W / 2 - t / 2), bh * (r + 0.5), 0), cols[(r + (side > 0 ? 2 : 1)) % 3]);
    }
  }
  const y = bh * rows;
  add(boxPoints(W + 0.8, 0.5, W + 0.8, 0, y + 0.25, 0), '#c7c0b2');
  for (let i = 0; i < 4; i++) {
    for (const k of [-3.3, -1.1, 1.1, 3.3]) {
      const p = i < 2 ? new THREE.Vector3(k, y + 0.95, (i ? 1 : -1) * 4.05) : new THREE.Vector3((i === 2 ? 1 : -1) * 4.05, y + 0.95, k);
      if (i >= 2 && Math.abs(k) > 3) continue;
      add(boxPoints(1.0, 0.9, 0.7, 0, 0, 0).map((q) => (i < 2 ? q : q.applyAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2)).add(p)), '#dcd6ca', LAYER.stone, true);
    }
  }
  // A pointed blue roof set back from the battlements, and a banner.
  add(prismPoints(4, 4.4, y + 0.52, y + 2.4, 2.6, Math.PI / 4), '#3f5fc4', LAYER.roof, false, 0.04, '#232c52');
  add(conePoints(4, 2.6, y + 2.42, 4.2, Math.PI / 4), '#3f5fc4', LAYER.roof, false, 0.04, '#232c52');
  add(prismPoints(4, 0.09, y + 6.5, y + 9.2), '#d8b04a', LAYER.wood, true, 0);
  add(boxPoints(1.7, 0.95, 0.05, 0.95, y + 8.6, 0), '#e0402f', LAYER.roof, true, 0.01);
  // Door and lit windows on the side that faces the gate (+z).
  add(boxPoints(1.7, 2.6, 0.14, 0, 1.3, W / 2 + 0.08), '#7a4f2c', LAYER.wood, true, 0.03);
  for (const [wx, wy] of [[-2, 5.4], [2, 5.4], [0, 8.4]]) {
    add(boxPoints(0.9, 1.5, 0.1, wx, wy, W / 2 + 0.06), '#b9b2a4', LAYER.stone, true, 0.02);
    add(boxPoints(0.55, 1.15, 0.03, wx, wy, W / 2 + 0.13), '#ffd9a0', LAYER.glass, true, 0);
  }
}

function castle(d: Destructibles, x: number, z: number) {
  const H = 14, R = 2.3;
  const corners: [number, number][] = [[-H, -H], [H, -H], [H, H], [-H, H]];
  const savedY = baseY;
  corners.forEach(([cx, cz], i) => tower(d, x + cx, z + cz, `Castle tower ${i + 1}`, R, 3, i % 2 ? '#3f5fc4' : '#d9482f'));
  baseY = savedY;
  const g = R + 0.1;
  wall(d, 'North wall', x - H + g, z - H, x + H - g, z - H);
  wall(d, 'East wall', x + H, z - H + g, x + H, z + H - g);
  wall(d, 'West wall', x - H, z + H - g, x - H, z - H + g);
  wall(d, 'Gate wall', x + H - g, z + H, x - H + g, z + H, true);
  keep(d, x, z - 2);
}

/** A white windmill with turning sails that fly off as pieces when it is hit. */
function windmill(d: Destructibles, x: number, z: number, rot: number) {
  const b = d.addBuilding('Windmill');
  const add = (pts: Pts, c: string, inner: string, layer: number = LAYER.plaster, bevel = 0.06, anchored = false) => d.addStatic(place(pts, x, z, rot), c, inner, b, layer, bevel, anchored);
  const n = 8, segH = 2.2;
  let y = 0;
  for (let s = 0; s < 4; s++) {
    const r0 = 2.7 - s * 0.26, r1 = 2.7 - (s + 1) * 0.26;
    const turn = Math.PI / 8 + (s % 2) * (Math.PI / 4);
    for (const half of [0, 1]) {
      const pts: Pts = [];
      for (let k = 0; k <= n / 2; k++) {
        const a = turn + half * Math.PI + (k / n) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r0, y + 0.01, Math.sin(a) * r0), new THREE.Vector3(Math.cos(a) * r1, y + segH - 0.01, Math.sin(a) * r1));
      }
      add(pts, s === 0 ? '#cfc8ba' : '#f7f0de', '#c9a57a', s === 0 ? LAYER.stone : LAYER.plaster);
    }
    y += segH;
  }
  add(prismPoints(n, 1.95, y, y + 0.5, 2.1, Math.PI / 8), '#5e3d26', '#3a2416', LAYER.wood);
  add(conePoints(n, 2.1, y + 0.5, 2.3, Math.PI / 8), '#d9482f', '#8a2a1c', LAYER.roof, 0.04);
  // Door and a round window toward the sails.
  add(boxPoints(1.1, 2.0, 0.14, 0, 1.0, 2.7 * Math.cos(Math.PI / 8) + 0.02), '#7a4f2c', '#3a2416', LAYER.wood, 0.03, true);
  add(prismPoints(8, 0.42, 0, 0.06).map((p) => new THREE.Vector3(p.x, p.z + 5.0, p.y + 2.08 * Math.cos(Math.PI / 8) + 0.06)), '#ffd9a0', '#6b4a2f', LAYER.glass, 0, true);
  // The axle, and the sails as a turning group.
  const hubY = y - 0.6, hubZ = 2.55;
  add(boxPoints(0.34, 0.34, 1.3, 0, hubY, hubZ - 0.5), '#5e3d26', '#3a2416', LAYER.wood, 0.04, true);
  const group = new THREE.Group();
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), rot);
  group.quaternion.copy(q);
  group.position.copy(new THREE.Vector3(0, hubY, hubZ + 0.22).applyQuaternion(q).add(new THREE.Vector3(x, baseY, z)));
  const sails = new THREE.Group();
  group.add(sails);
  const wood = new THREE.MeshStandardMaterial({ color: '#6b4528', roughness: 0.9 });
  const cloth = new THREE.MeshStandardMaterial({ color: '#f6efdc', roughness: 0.95 });
  const ink = outlineMaterial({ width: 0.0022, min: 3, far: 170 });
  const boxes: { size: [number, number, number]; at: [number, number, number]; turn: number; cloth: boolean }[] = [];
  for (let i = 0; i < 4; i++) {
    const turn = (i / 4) * Math.PI * 2;
    boxes.push({ size: [0.16, 5.6, 0.12], at: [0, 2.9, 0], turn, cloth: false });
    boxes.push({ size: [1.25, 4.1, 0.05], at: [0.72, 3.5, 0], turn, cloth: true });
    for (const yy of [1.6, 3.5, 5.4]) boxes.push({ size: [1.4, 0.1, 0.09], at: [0.7, yy, 0.02], turn, cloth: false });
  }
  for (const bx of boxes) {
    const m = new THREE.Mesh(new THREE.BoxGeometry(...bx.size), bx.cloth ? cloth : wood);
    const arm = new THREE.Group();
    arm.rotation.z = bx.turn;
    m.position.set(...bx.at);
    m.castShadow = true;
    addOutline(m, ink, true);
    arm.add(m);
    sails.add(arm);
  }
  d.addSpinner(b, group, sails, 0.55, () => {
    // Hand each sail part over to physics where it is right now.
    sails.updateWorldMatrix(true, true);
    sails.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || m.userData.outline) return;
      const size = (m.geometry as THREE.BoxGeometry).parameters;
      const pts = boxPoints(size.width, size.height, size.depth).map((p) => p.applyMatrix4(m.matrixWorld));
      const before = new Set(d.pieces.keys());
      d.addStatic(pts, m.material === cloth ? '#f6efdc' : '#6b4528', '#3a2416', b, m.material === cloth ? LAYER.plaster : LAYER.wood, 0.02);
      for (const p of d.pieces.values()) if (!before.has(p.id)) d.makeDynamic(p);
    });
  });
}

/** A humpbacked stone bridge along z, centred on (x, z): two ramps, a deck, piers and parapets. */
function bridge(d: Destructibles, x: number, z: number) {
  const b = d.addBuilding('Bridge');
  const add = (pts: Pts, c: string, layer: number = LAYER.stone, bevel = 0.06, anchored = false) => d.addStatic(place(pts, x, z, 0), c, '#8d8476', b, layer, bevel, anchored);
  const W = 3.6, L = 6.2, top = 1.0;
  /** A slab across the bridge from z0 to z1 whose top runs from height y0 to y1. */
  const slab = (z0: number, z1: number, y0: number, y1: number, b0: number, b1: number): Pts => {
    const pts: Pts = [];
    for (const sx of [-1, 1]) {
      pts.push(new THREE.Vector3((sx * W) / 2, y0, z0), new THREE.Vector3((sx * W) / 2, y1, z1), new THREE.Vector3((sx * W) / 2, b0, z0), new THREE.Vector3((sx * W) / 2, b1, z1));
    }
    return pts;
  };
  const zs = [-L, -2.4, 0, 2.4, L];
  const hs = [0.14, top * 0.86, top, top * 0.86, 0.14];
  // Undersides stay clear of the bank and the river bed: a block set into the ground is
  // thrown out of it the moment the bridge is woken.
  const bs = [0.03, -0.1, 0.25, -0.1, 0.03];
  for (let i = 0; i < 4; i++) add(slab(zs[i] + 0.01, zs[i + 1] - 0.01, hs[i], hs[i + 1], i === 1 || i === 2 ? 0.25 : bs[i], i === 1 || i === 2 ? 0.25 : bs[i + 1]), i % 2 ? '#ebe3d2' : '#ddd4c1');
  // Piers standing on the river bed.
  for (const pz of [-1.85, 1.85]) add(boxPoints(W - 0.2, 0.94, 1.0, 0, -0.245, pz), '#cfc8ba');
  // Parapets: low walls that follow the hump, with a post and a lantern at each end.
  for (const sx of [-1, 1]) {
    for (let i = 0; i < 4; i++) {
      const pts: Pts = [];
      for (const dx of [-0.2, 0.2]) {
        pts.push(new THREE.Vector3(sx * (W / 2 - 0.22) + dx, hs[i] + 0.01, zs[i] + 0.02), new THREE.Vector3(sx * (W / 2 - 0.22) + dx, hs[i + 1] + 0.01, zs[i + 1] - 0.02));
        pts.push(new THREE.Vector3(sx * (W / 2 - 0.22) + dx, hs[i] + 0.7, zs[i] + 0.02), new THREE.Vector3(sx * (W / 2 - 0.22) + dx, hs[i + 1] + 0.7, zs[i + 1] - 0.02));
      }
      add(pts, '#dcd6ca', LAYER.stone, 0.05, true);
    }
    for (const ez of [-L - 0.35, L + 0.35]) {
      add(boxPoints(0.6, 1.3, 0.6, sx * (W / 2 - 0.2), 0.68, ez), '#ddd4c1');
      add(boxPoints(0.3, 0.34, 0.3, sx * (W / 2 - 0.2), 1.48, ez), '#ffd9a0', LAYER.glass, 0, true);
      add(conePoints(4, 0.32, 1.66, 0.3, Math.PI / 4).map((p) => p.add(new THREE.Vector3(sx * (W / 2 - 0.2), 0, ez))), '#5e3d26', LAYER.wood, 0.02, true);
    }
  }
}

/** A post-and-rail fence along a line on the ground. Every post and rail is its own piece. */
function fence(d: Destructibles, name: string, line: [number, number][]) {
  const b = d.addBuilding(name);
  const ground = buildWorld().height;
  const posts: THREE.Vector3[] = [];
  for (let i = 0; i < line.length - 1; i++) {
    const [ax, az] = line[i], [bx, bz] = line[i + 1];
    const n = Math.max(1, Math.round(Math.hypot(bx - ax, bz - az) / 2.3));
    for (let k = i === 0 ? 0 : 1; k <= n; k++) {
      const px = ax + ((bx - ax) * k) / n, pz = az + ((bz - az) * k) / n;
      posts.push(new THREE.Vector3(px, ground(px, pz), pz));
    }
  }
  posts.forEach((p, i) => {
    d.addStatic(boxPoints(0.2, 1.25, 0.2, p.x, p.y + 0.55, p.z), i % 2 ? '#b98a5a' : '#a97a4c', '#6b4528', b, LAYER.wood, 0.04);
    if (i === posts.length - 1) return;
    const q = posts[i + 1];
    const dir = q.clone().sub(p).setY(0).normalize();
    const side = new THREE.Vector3(-dir.z, 0, dir.x).multiplyScalar(0.045);
    const a = p.clone().addScaledVector(dir, 0.11), e = q.clone().addScaledVector(dir, -0.11);
    for (const ry of [0.42, 0.88]) {
      const pts: Pts = [];
      for (const end of [a, e]) for (const s of [-1, 1]) for (const dy of [-0.07, 0.07]) pts.push(end.clone().addScaledVector(side, s).add(new THREE.Vector3(0, ry + dy, 0)));
      d.addStatic(pts, '#c99a66', '#6b4528', b, LAYER.wood, 0.015, true);
    }
  });
}

export function buildVillage(d: Destructibles) {
  const y = (name: string) => SITES.find((s) => s.name === name)?.y ?? 0;
  baseY = 0;
  // The village under the cliff (see TOWN): plaster houses, flat roofs with water tanks,
  // round houses, the council hall against the cliff and the great gate on the east road.
  tower(d, -7, -12, 'Tower', 2.6, 6, '#c9412b');
  house(d, 5, -6, -0.25, 6, 4.6, 3.2, TOWN[0], 'Cottage', false);
  house(d, 15, -15, -0.55, 5.4, 4.4, 3, TOWN[1], 'Blue cottage', false);
  house(d, -18, -3, 0.45, 5.8, 4.4, 3.1, TOWN[3], 'Green cottage', false);
  house(d, 4, -22, 0.1, 6.4, 5, 3.4, TOWN[2], 'Long house', false);
  house(d, 29, -19, -0.9, 5.4, 4.4, 3.1, TOWN[4], 'Weaver house', false);
  house(d, -33, -12, 0.9, 5.6, 4.4, 3, TOWN[1], 'Miller house', false);
  flatHouse(d, -20, -20, 0.35, 6, 5, 5.2, TOWN[0], 'Tank house', 'tank');
  flatHouse(d, 20, -2, -0.5, 5.6, 5, 5, TOWN[4], 'Corner house', 'both');
  flatHouse(d, -10, 3, 0.2, 5, 4.6, 4.8, TOWN[2], 'Lane house', 'tank');
  flatHouse(d, 12, 4, -0.15, 5.2, 4.6, 5, TOWN[1], 'Bridge house', 'room');
  flatHouse(d, -14, -33, 0.4, 5.6, 4.8, 5.2, TOWN[3], 'Cliff house', 'tank');
  roundHouse(d, -27, 6, 0.6, 3, 4.6, TOWN[0], 'Round house');
  roundHouse(d, 8, -37, -0.3, 2.8, 4.4, TOWN[4], 'Drum house');
  councilHall(d, -4, -46, 0);
  greatGate(d, 30, -38.3, Math.atan2(34, -14));
  bridge(d, 0.6, 10.5);
  fence(d, 'Meadow fence', [[6, 19.5], [20, 18.5], [32, 22], [36, 34], [30, 44]]);
  fence(d, 'Path fence', [[-5, 20.5], [-17, 21], [-28, 26], [-33, 38]]);
  fence(d, 'Village fence', [[-27, 0], [-38, -3], [-42, -13], [-38, -23], [-28, -27]]);
  fence(d, 'Orchard fence', [[26, -8], [36, -10], [40, -20], [36, -30]]);
  baseY = y('Lakeside hamlet');
  house(d, 142, -57, 0.5, 5.8, 4.4, 3.1, STYLES[1], 'Fisher house');
  house(d, 159, -69, -0.7, 5.4, 4.4, 3, STYLES[3], 'Lake house');
  house(d, 153, -46, 2.2, 5.6, 4.4, 3, STYLES[2], 'Reed house');
  well(d, 140, -74);
  baseY = y('Castle');
  castle(d, 46, -80);
  baseY = y('Windmill');
  windmill(d, -54, -30, Math.PI / 4);
  baseY = y('Meadow stones');
  stoneCircle(d, -46, 54, 113, 'Meadow stones');
  baseY = y('Golem quarry');
  stoneCircle(d, -118, -92, 31, 'Quarry stones');
  baseY = y('Shaman camp');
  camp(d, 92, -158, 47, 'Shaman camp');
  baseY = y('Wisp hollow');
  stoneCircle(d, -62, 112, 59, 'Hollow stones');
  baseY = y('Hill ruins');
  ruins(d, 64, 86, 0.8, 71);
  baseY = y('West ruins');
  ruins(d, -196, -18, 2.1, 83);
  baseY = y('Watch ruins');
  ruins(d, 236, -92, -0.4, 97);
  baseY = 0;
}

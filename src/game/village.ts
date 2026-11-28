// The breakable village: a stone tower, four cottages and two ruins, all built from
// convex blocks so the slicer can cut them.

import * as THREE from 'three';
import type { Destructibles } from './destructibles';
import { boxPoints, conePoints, gablePoints, prismPoints, roofSlabPoints } from './hull';
import { LAYER } from './materials';

type Pts = THREE.Vector3[];

function place(points: Pts, x: number, z: number, rotY: number, y = 0): Pts {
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
  { wall: '#f1e4c6', wallInner: '#b7713f', roof: '#c65a3c', roofInner: '#7d3522', trim: '#7a5236' },
  { wall: '#e8c7b4', wallInner: '#a8603a', roof: '#566a8f', roofInner: '#2f3d58', trim: '#5d4632' },
  { wall: '#efe9d8', wallInner: '#9b7a55', roof: '#6f8f4e', roofInner: '#3f5a2a', trim: '#6b4a2f' },
  { wall: '#dccfb3', wallInner: '#8e6a45', roof: '#b44a52', roofInner: '#6e2830', trim: '#4f3a28' },
];

function house(d: Destructibles, x: number, z: number, rot: number, w: number, depth: number, h: number, style: HouseStyle, name: string) {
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

  // Gable roof along x.
  const rise = Math.min(w, depth) * 0.42;
  const half = depth / 2 + 0.35;
  for (const side of [1, -1] as const) add(roofSlabPoints(w + 0.6, half, rise, 0.22, side, h + 0.02), style.roof, style.roofInner, LAYER.roof, 0.03);
  for (const sx of [1, -1]) add(gablePoints(depth / 2 - 0.02, rise - 0.1, t, h + 0.02, sx * (w / 2 - t / 2)), style.wall, style.wallInner);
  // Ridge beam.
  add(boxPoints(w + 0.7, 0.16, 0.2, 0, h + 0.02 + rise + 0.22 + 0.085, 0), style.trim, style.roofInner, LAYER.wood, 0.03);
  // Chimney through the back slab.
  add(boxPoints(0.55, 1.6, 0.55, w * 0.25, h + rise * 0.6 + 0.4, -depth * 0.2), '#a49a8c', '#6d655b', LAYER.stone, 0.04);
}

function tower(d: Destructibles, x: number, z: number) {
  const b = d.addBuilding('Tower');
  const stone = '#cbc3b3';
  const stoneInner = '#8d8476';
  const add = (pts: Pts, c = stone, i = stoneInner, layer: number = LAYER.stone, bevel = 0.05, anchored = false) => d.addStatic(place(pts, x, z, 0), c, i, b, layer, bevel, anchored);
  const segH = 2.4;
  const n = 8;
  let y = 0;
  for (let s = 0; s < 6; s++) {
    const r0 = 2.6 - s * 0.08;
    const r1 = 2.6 - (s + 1) * 0.08;
    // Two half-octagon blocks per course, alternating orientation like masonry.
    const rot = (s % 2) * (Math.PI / 4);
    for (const halfIdx of [0, 1]) {
      const pts: Pts = [];
      for (let k = 0; k <= n / 2; k++) {
        const a = rot + halfIdx * Math.PI + (k / n) * Math.PI * 2;
        pts.push(new THREE.Vector3(Math.cos(a) * r0, y + 0.01, Math.sin(a) * r0));
        pts.push(new THREE.Vector3(Math.cos(a) * r1, y + segH - 0.01, Math.sin(a) * r1));
      }
      add(pts, s % 2 ? stone : '#c3bba9');
    }
    y += segH;
  }
  // Corbelled collar and battlements.
  add(prismPoints(n, 2.1, y, y + 0.7, 2.95, Math.PI / 8));
  y += 0.7;
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * Math.PI * 2;
    const pts = boxPoints(0.9, 0.9, 0.5, 0, 0, 0).map((p) => p.applyAxisAngle(new THREE.Vector3(0, 1, 0), -a + Math.PI / 2).add(new THREE.Vector3(Math.cos(a) * 2.6, y + 0.45, Math.sin(a) * 2.6)));
    add(pts);
  }
  // Pointed roof in two parts.
  // Base inside the battlements (inner edge at r 2.35): overlapping hulls get pushed apart.
  add(prismPoints(n, 2.25, y + 0.05, y + 2.4, 1.3, Math.PI / 8), '#4a5c9a', '#232c52', LAYER.roof, 0.03);
  add(conePoints(n, 1.3, y + 2.4, 3.2, Math.PI / 8), '#4a5c9a', '#232c52', LAYER.roof, 0.03);
  // Banner pole tip
  add(prismPoints(4, 0.08, y + 5.6, y + 6.6), '#d8b04a', '#8a6c22', LAYER.wood, 0, true);
  // Two lit arrow-slit windows facing the meadow (on octagon faces, not corners).
  for (const [a, wy] of [[Math.PI * 0.375, 6.2], [Math.PI * 0.625, 10.6]] as const) {
    // Outer face of the course (largest radius of its taper), plus a hair of clearance.
    const r = (2.6 - Math.floor(wy / segH) * 0.08) * Math.cos(Math.PI / 8) + 0.012;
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

export function buildVillage(d: Destructibles) {
  tower(d, -7, -12);
  house(d, 5, -6, -0.25, 6, 4.6, 3.2, STYLES[0], 'Cottage');
  house(d, 15, -15, -0.55, 5.4, 4.4, 3, STYLES[1], 'Blue cottage');
  house(d, -18, -3, 0.45, 5.8, 4.4, 3.1, STYLES[2], 'Green cottage');
  house(d, 4, -22, 0.1, 6.4, 5, 3.4, STYLES[3], 'Long house');
  ruins(d, -20, -20, 0.35, 11);
  ruins(d, 20, -2, -0.9, 23);
}

/** Footprints (x, z, radius) to keep grass and trees out of. */
export const FOOTPRINTS: [number, number, number][] = [
  [-7, -12, 4],
  [5, -6, 4.5],
  [15, -15, 4.2],
  [-18, -3, 4.3],
  [4, -22, 4.8],
  [-20, -20, 7.5],
  [20, -2, 7.5],
];

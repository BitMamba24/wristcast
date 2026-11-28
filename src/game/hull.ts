// Convex hull helpers. Every breakable piece in the world is a convex hull stored as a
// small point set. Cutting a convex hull by a plane gives two convex hulls, so slicing
// never needs general mesh boolean operations.

import * as THREE from 'three';
import { ConvexGeometry } from 'three/addons/geometries/ConvexGeometry.js';
import { ConvexHull } from 'three/addons/math/ConvexHull.js';

const EPS = 1e-4;

/** Removes points closer than `eps` to an earlier point. */
export function dedupe(points: THREE.Vector3[], eps = 1e-3): THREE.Vector3[] {
  const out: THREE.Vector3[] = [];
  const e2 = eps * eps;
  for (const p of points) {
    if (!out.some((q) => q.distanceToSquared(p) < e2)) out.push(p);
  }
  return out;
}

/**
 * Splits the convex hull of `points` by `plane`. Returns the point sets for the
 * front (positive) side and the back side, or null when the plane misses the hull.
 * Uses every pair of points as a candidate edge: for a convex hull every such segment
 * lies inside the hull, and the true hull edges are among them, so the hull of the
 * result is exact. Point sets are small (under ~40), so the O(n^2) pass is cheap.
 */
export function splitHull(points: THREE.Vector3[], plane: THREE.Plane): [THREE.Vector3[], THREE.Vector3[]] | null {
  const d = points.map((p) => plane.distanceToPoint(p));
  let pos = 0;
  let neg = 0;
  for (const v of d) {
    if (v > EPS) pos++;
    else if (v < -EPS) neg++;
  }
  if (pos === 0 || neg === 0) return null;
  const front: THREE.Vector3[] = [];
  const back: THREE.Vector3[] = [];
  for (let i = 0; i < points.length; i++) {
    if (d[i] >= -EPS) front.push(points[i].clone());
    if (d[i] <= EPS) back.push(points[i].clone());
  }
  for (let i = 0; i < points.length; i++) {
    for (let j = i + 1; j < points.length; j++) {
      if ((d[i] > EPS && d[j] < -EPS) || (d[i] < -EPS && d[j] > EPS)) {
        const t = d[i] / (d[i] - d[j]);
        const p = points[i].clone().lerp(points[j], t);
        front.push(p);
        back.push(p.clone());
      }
    }
  }
  return [dedupe(front), dedupe(back)];
}

export interface HullMesh {
  geometry: THREE.BufferGeometry;
  /** Unique hull vertices (the reduced point set). */
  vertices: THREE.Vector3[];
  volume: number;
  centroid: THREE.Vector3;
  radius: number;
}

/** Builds the hull geometry; returns null for degenerate (flat or tiny) point sets. */
export function buildHull(points: THREE.Vector3[]): HullMesh | null {
  if (points.length < 4) return null;
  let geometry: THREE.BufferGeometry;
  try {
    geometry = new ConvexGeometry(points);
  } catch {
    return null;
  }
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  if (!pos || pos.count < 12) {
    geometry.dispose();
    return null;
  }
  // Volume and centroid from signed tetrahedra against the origin.
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const c = new THREE.Vector3();
  let vol = 0;
  const cen = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1);
    c.fromBufferAttribute(pos, i + 2);
    const v = a.dot(b.clone().cross(c)) / 6;
    vol += v;
    cen.x += v * (a.x + b.x + c.x) / 4;
    cen.y += v * (a.y + b.y + c.y) / 4;
    cen.z += v * (a.z + b.z + c.z) / 4;
  }
  if (!(vol > 1e-6)) {
    geometry.dispose();
    return null;
  }
  cen.divideScalar(vol);
  const verts: THREE.Vector3[] = [];
  for (let i = 0; i < pos.count; i++) verts.push(new THREE.Vector3().fromBufferAttribute(pos, i));
  const vertices = dedupe(verts, 1e-4);
  let radius = 0;
  for (const v of vertices) radius = Math.max(radius, v.distanceTo(cen));
  return { geometry, vertices, volume: vol, centroid: cen, radius };
}

/**
 * Chamfers every sharp hull edge by `d` metres: each edge contributes two points pulled
 * in from its ends, and the original corners are dropped. Flat bevel faces catch the
 * light, so blocks stop looking like perfect CG boxes. Returns the input on failure.
 */
export function bevelPoints(points: THREE.Vector3[], d: number): THREE.Vector3[] {
  if (d <= 0 || points.length < 4) return points;
  let hull: ConvexHull;
  try {
    hull = new ConvexHull().setFromPoints(points);
  } catch {
    return points;
  }
  const out: THREE.Vector3[] = [];
  const seen = new Set<string>();
  for (const face of hull.faces) {
    let e = face.edge;
    do {
      const twin = e.twin;
      if (twin && face.normal.dot(twin.face.normal) < 0.9995) {
        const a = e.tail()!.point;
        const b = e.head().point;
        const key = a.x < b.x || (a.x === b.x && a.y < b.y) ? `${a.x},${a.y},${a.z}|${b.x},${b.y},${b.z}` : `${b.x},${b.y},${b.z}|${a.x},${a.y},${a.z}`;
        if (!seen.has(key)) {
          seen.add(key);
          const len = a.distanceTo(b);
          const k = Math.min(d, len * 0.3) / len;
          out.push(a.clone().lerp(b, k), b.clone().lerp(a, k));
        }
      }
      e = e.next;
    } while (e !== face.edge);
  }
  return out.length >= 4 ? dedupe(out, 1e-4) : points;
}

// Shape helpers -------------------------------------------------------------

export function boxPoints(w: number, h: number, d: number, cx = 0, cy = 0, cz = 0): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (const x of [-w / 2, w / 2]) for (const y of [-h / 2, h / 2]) for (const z of [-d / 2, d / 2]) pts.push(new THREE.Vector3(cx + x, cy + y, cz + z));
  return pts;
}

/** Regular n-gon prism from y0 to y1, optionally tapered (r1 at top). */
export function prismPoints(n: number, r0: number, y0: number, y1: number, r1 = r0, rot = 0): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * r0, y0, Math.sin(a) * r0));
    pts.push(new THREE.Vector3(Math.cos(a) * r1, y1, Math.sin(a) * r1));
  }
  return pts;
}

export function conePoints(n: number, r: number, y0: number, h: number, rot = 0): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < n; i++) {
    const a = rot + (i / n) * Math.PI * 2;
    pts.push(new THREE.Vector3(Math.cos(a) * r, y0, Math.sin(a) * r));
  }
  pts.push(new THREE.Vector3(0, y0 + h, 0));
  return pts;
}

/** Half of a gable roof: a slab from the eave line up to the ridge, along x. */
export function roofSlabPoints(len: number, halfSpan: number, rise: number, thick: number, side: 1 | -1, y0: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (const x of [-len / 2, len / 2]) {
    pts.push(new THREE.Vector3(x, y0, side * halfSpan));
    pts.push(new THREE.Vector3(x, y0 + rise, 0));
    pts.push(new THREE.Vector3(x, y0 + thick, side * halfSpan));
    pts.push(new THREE.Vector3(x, y0 + rise + thick, 0));
  }
  return pts;
}

/** Triangular gable end (solid wedge), spanning z, thickness along x. */
export function gablePoints(halfSpan: number, rise: number, thick: number, y0: number, x: number): THREE.Vector3[] {
  const pts: THREE.Vector3[] = [];
  for (const dx of [-thick / 2, thick / 2]) {
    pts.push(new THREE.Vector3(x + dx, y0, -halfSpan));
    pts.push(new THREE.Vector3(x + dx, y0, halfSpan));
    pts.push(new THREE.Vector3(x + dx, y0 + rise, 0));
  }
  return pts;
}

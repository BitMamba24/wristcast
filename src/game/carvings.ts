// Four great faces carved into the cliff behind the village, side by side, looking down over
// the roofs. Each is its own: one with a crown of spikes, one with a smooth fringe, one with
// a knot of hair on top, one with long locks down the sides. They are scenery, cut from the
// cliff's own stone: no spell breaks them.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { addOutline, outlineMaterial } from './toon';
import { cliffToe, CLIFF } from './world/heightmap';

type Hair = 'spikes' | 'fringe' | 'knot' | 'locks';
const FACES: { x: number; hair: Hair; tilt: number }[] = [
  { x: -34, hair: 'locks', tilt: 0.06 },
  { x: -20, hair: 'knot', tilt: -0.04 },
  { x: -6, hair: 'fringe', tilt: 0.03 },
  { x: 8, hair: 'spikes', tilt: -0.05 },
];

/** Height of the head's centre on the cliff, as a share of the cliff's height. */
const UP = 0.6;

function head(stone: THREE.Material, dark: THREE.Material, ink: THREE.ShaderMaterial, hair: Hair) {
  const g = new THREE.Group();
  const mesh = (geo: THREE.BufferGeometry, mat = stone, ol = true) => {
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = m.receiveShadow = true;
    if (ol) addOutline(m, ink);
    g.add(m);
    return m;
  };
  // Skull and jaw.
  mesh(new THREE.SphereGeometry(3.6, 18, 14)).scale.set(1, 1.15, 0.85);
  const jaw = mesh(new THREE.SphereGeometry(2.7, 14, 10));
  jaw.scale.set(0.95, 0.75, 0.8);
  jaw.position.set(0, -2.3, 0.7);
  // Brow, nose, cheeks.
  mesh(new THREE.BoxGeometry(5.0, 0.7, 1.4)).position.set(0, 0.95, 2.55);
  const nose = mesh(new THREE.ConeGeometry(0.8, 2.3, 4));
  nose.rotation.set(-Math.PI / 2 - 0.35, Math.PI / 4, 0);
  nose.position.set(0, -0.35, 3.2);
  for (const sx of [-1, 1]) {
    mesh(new THREE.SphereGeometry(0.75, 10, 8)).position.set(sx * 3.45, -0.2, 0.2);
    // Deep-cut eyes and a set mouth: the shadowed hollows of carved stone.
    const eye = mesh(new THREE.BoxGeometry(1.15, 0.38, 0.4), dark, false);
    eye.position.set(sx * 1.25, 0.25, 2.95);
    eye.rotation.z = sx * 0.08;
  }
  mesh(new THREE.BoxGeometry(1.7, 0.2, 0.4), dark, false).position.set(0, -1.75, 2.95);
  // Hair.
  if (hair === 'spikes') {
    for (let i = 0; i < 9; i++) {
      const a = -1.25 + (i / 8) * 2.5;
      const s = mesh(new THREE.ConeGeometry(0.95, 3.4 - Math.abs(a) * 0.5, 5));
      s.position.set(Math.sin(a) * 3.1, 2.3 + Math.cos(a) * 1.9, -0.4 + (i % 2) * 0.5);
      s.rotation.set(-0.25, 0, -a * 0.9);
    }
  } else {
    const cap = mesh(new THREE.SphereGeometry(3.85, 18, 10, 0, Math.PI * 2, 0, Math.PI * 0.5));
    cap.scale.set(1, 0.95, 0.9);
    cap.position.set(0, 1.25, -0.2);
    if (hair === 'fringe') {
      for (let i = 0; i < 5; i++) {
        const f = mesh(new THREE.BoxGeometry(1.3, 1.6, 0.9));
        f.position.set(-2.4 + i * 1.2, 2.0, 2.3);
        f.rotation.z = (i - 2) * 0.12;
      }
    } else if (hair === 'knot') {
      mesh(new THREE.SphereGeometry(1.3, 12, 10)).position.set(0, 5.4, -0.8);
      mesh(new THREE.CylinderGeometry(0.7, 0.9, 0.7, 10)).position.set(0, 4.4, -0.6);
    } else {
      for (const sx of [-1, 1]) {
        const lock = mesh(new THREE.BoxGeometry(1.3, 6.2, 1.8));
        lock.position.set(sx * 3.45, -1.0, 0.4);
        lock.rotation.z = sx * 0.06;
      }
    }
  }
  return g;
}

/** Builds the faces and sets them into the cliff; `ground` is the terrain's height. */
export function makeCarvings(ground: (x: number, z: number) => number) {
  const group = new THREE.Group();
  const stone = new THREE.MeshStandardMaterial({ color: '#b9ae9b', roughness: 0.95, metalness: 0, flatShading: true });
  const dark = new THREE.MeshStandardMaterial({ color: '#5a5248', roughness: 1, metalness: 0 });
  const ink = outlineMaterial({ width: 0.0024, min: 2, far: 420 });
  for (const f of FACES) {
    const h = head(stone, dark, ink, f.hair);
    // Into the face at the height UP of the way up, standing out of it by a few metres.
    const toe = cliffToe(f.x);
    let z = toe;
    const want = ground(f.x, toe - CLIFF.rise) * UP;
    while (z > toe - CLIFF.rise && ground(f.x, z) < want) z -= 0.25;
    h.position.set(f.x, want + 0.5, z + 0.8);
    h.rotation.set(-0.12, f.tilt, 0);
    h.scale.setScalar(1.05);
    group.add(h);
  }
  // Drawn as one mesh per material (stone, the dark hollows) and one ink shell: a few draws, not a hundred and fifty.
  group.updateMatrixWorld(true);
  const parts = new Map<THREE.Material, THREE.BufferGeometry[]>();
  group.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || m.userData.outline) return;
    const g = (m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone()).applyMatrix4(m.matrixWorld);
    for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
    const mat = m.material as THREE.Material;
    if (!parts.has(mat)) parts.set(mat, []);
    parts.get(mat)!.push(g);
  });
  const out = new THREE.Group();
  for (const [mat, geos] of parts) {
    const merged = mergeGeometries(geos)!;
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = mesh.receiveShadow = true;
    if (mat === stone) addOutline(mesh, ink);
    out.add(mesh);
  }
  return out;
}

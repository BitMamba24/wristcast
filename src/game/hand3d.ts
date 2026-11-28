// The player's stylized 3D hand, built from spheres and capsules that follow the 21
// tracked landmarks. It lives in camera space, so it always sits in front of the view.

import * as THREE from 'three';
import type { Vec3 } from '../tracking/gestures';
import { glowTexture } from './effects';

const BONES: [number, number, number][] = [
  // [from, to, radius]
  [0, 1, 0.016], [1, 2, 0.014], [2, 3, 0.012], [3, 4, 0.011],
  [5, 6, 0.0115], [6, 7, 0.0105], [7, 8, 0.0095],
  [9, 10, 0.012], [10, 11, 0.011], [11, 12, 0.0098],
  [13, 14, 0.0112], [14, 15, 0.0102], [15, 16, 0.0092],
  [17, 18, 0.0098], [18, 19, 0.009], [19, 20, 0.0085],
  [0, 5, 0.016], [5, 9, 0.014], [9, 13, 0.014], [13, 17, 0.014], [0, 17, 0.017], [1, 5, 0.014],
];
const JOINT_R = [
  0.022, 0.017, 0.014, 0.012, 0.0115,
  0.0135, 0.0118, 0.0105, 0.0098,
  0.014, 0.0122, 0.011, 0.01,
  0.0132, 0.0115, 0.0102, 0.0094,
  0.0125, 0.0102, 0.0092, 0.0087,
];
const PALM = [0, 1, 5, 9, 13, 17];

export interface HandPose {
  /** Camera-local joint positions. */
  joints: THREE.Vector3[];
}

export class Hand3D {
  readonly group = new THREE.Group();
  readonly joints: THREE.Vector3[] = Array.from({ length: 21 }, () => new THREE.Vector3());
  private spheres: THREE.InstancedMesh;
  private bones: THREE.InstancedMesh;
  private palm: THREE.Mesh;
  private palmPos: Float32Array;
  private blade: THREE.Group;
  private bladeLen = 0;
  private bladeTarget = 0;
  private tipGlow: THREE.Sprite;
  private palmGlow: THREE.Sprite;
  private opacity = 0;
  private material: THREE.MeshStandardMaterial;
  visibleTarget = false;
  spellColor = new THREE.Color('#c9a8ff');
  charge = 0;

  constructor() {
    this.material = new THREE.MeshStandardMaterial({
      color: '#f2c9a5',
      roughness: 0.55,
      metalness: 0,
      emissive: new THREE.Color('#7a4a32'),
      emissiveIntensity: 0.45,
      transparent: true,
      side: THREE.DoubleSide,
    });
    const sphere = new THREE.SphereGeometry(1, 14, 10);
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
    this.spheres = new THREE.InstancedMesh(sphere, this.material, 21);
    this.bones = new THREE.InstancedMesh(cyl, this.material, BONES.length);
    for (const m of [this.spheres, this.bones]) {
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }

    // Palm: a thick polygon whose vertices track the palm landmarks.
    const n = PALM.length;
    this.palmPos = new Float32Array(n * 2 * 3);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.palmPos, 3).setUsage(THREE.DynamicDrawUsage));
    const idx: number[] = [];
    for (let i = 1; i < n - 1; i++) {
      idx.push(0, i, i + 1); // front
      idx.push(n, n + i + 1, n + i); // back
    }
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(i, n + i, j, j, n + i, n + j);
    }
    g.setIndex(idx);
    this.palm = new THREE.Mesh(g, this.material);
    this.palm.frustumCulled = false;

    // Spell blade: a slim glowing crystal blade along the index finger.
    this.blade = new THREE.Group();
    const bladeGeo = new THREE.OctahedronGeometry(1, 0);
    bladeGeo.scale(0.018, 0.5, 0.006);
    bladeGeo.translate(0, 0.5, 0);
    const core = new THREE.Mesh(bladeGeo, new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.95, fog: false }));
    const glowGeo = new THREE.OctahedronGeometry(1, 0);
    glowGeo.scale(0.05, 0.56, 0.03);
    glowGeo.translate(0, 0.5, 0);
    const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ color: '#b48cff', transparent: true, opacity: 0.32, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.blade.add(glow, core);
    this.blade.visible = false;

    this.tipGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#c9a8ff', blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true }));
    this.tipGlow.scale.setScalar(0.06);
    this.palmGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#8fd8ff', blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true, opacity: 0 }));
    this.palmGlow.scale.setScalar(0.2);

    this.group.add(this.palm, this.bones, this.spheres, this.blade, this.tipGlow, this.palmGlow);
    this.group.visible = false;
    this.group.renderOrder = 30;
  }

  /**
   * Places the hand. `image` = smoothed image landmarks (not mirrored); `world` = smoothed
   * world landmarks (metres). The palm centre goes where the hand is in the (mirrored)
   * webcam frame; the shape comes from the world landmarks.
   */
  setLandmarks(image: Vec3[], world: Vec3[], camera: THREE.PerspectiveCamera, aspectVideo: number) {
    const pc = palmCenter(image);
    const ndc = imageToNdc(pc.x, pc.y);
    // Apparent palm size drives depth: a closer hand looks bigger and sits closer.
    const size = Math.hypot((image[9].x - image[0].x) * aspectVideo, image[9].y - image[0].y);
    const depth = THREE.MathUtils.clamp(0.62 * (0.17 / Math.max(size, 0.02)), 0.45, 0.95);
    const th = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const anchor = new THREE.Vector3(ndc.x * depth * th * camera.aspect, ndc.y * depth * th, -depth);
    const wc = palmCenter(world);
    for (let i = 0; i < 21; i++) {
      const w = world[i];
      // MediaPipe (x right, y down, z away from webcam) -> player's eye frame.
      this.joints[i].set(-(w.x - wc.x), -(w.y - wc.y), w.z - wc.z).add(anchor);
    }
    this.visibleTarget = true;
  }

  showBlade(on: boolean) {
    this.bladeTarget = on ? 1 : 0;
  }

  /** Camera-local midpoint between thumb tip and index tip. */
  pinchPoint(out = new THREE.Vector3()) {
    return out.copy(this.joints[4]).add(this.joints[8]).multiplyScalar(0.5);
  }

  palmPoint(out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    for (const i of [0, 5, 9, 13, 17]) out.add(this.joints[i]);
    return out.multiplyScalar(0.2);
  }

  update(dt: number) {
    const target = this.visibleTarget ? 1 : 0;
    this.opacity += (target - this.opacity) * Math.min(1, dt * 10);
    this.group.visible = this.opacity > 0.02;
    this.material.opacity = this.opacity;
    if (!this.group.visible) return;

    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < 21; i++) {
      m.compose(this.joints[i], q.identity(), s.setScalar(JOINT_R[i]));
      this.spheres.setMatrixAt(i, m);
    }
    const dir = new THREE.Vector3();
    const mid = new THREE.Vector3();
    BONES.forEach(([a, b, r], k) => {
      dir.subVectors(this.joints[b], this.joints[a]);
      const len = dir.length();
      mid.addVectors(this.joints[a], this.joints[b]).multiplyScalar(0.5);
      q.setFromUnitVectors(up, dir.normalize());
      m.compose(mid, q, s.set(r, len, r));
      this.bones.setMatrixAt(k, m);
    });
    this.spheres.instanceMatrix.needsUpdate = true;
    this.bones.instanceMatrix.needsUpdate = true;

    // Palm slab: offset front/back along the palm normal.
    const a = this.joints[0];
    const n = new THREE.Vector3().subVectors(this.joints[5], a).cross(new THREE.Vector3().subVectors(this.joints[17], a)).normalize().multiplyScalar(0.011);
    PALM.forEach((j, i) => {
      const p = this.joints[j];
      this.palmPos.set([p.x + n.x, p.y + n.y, p.z + n.z], i * 3);
      this.palmPos.set([p.x - n.x, p.y - n.y, p.z - n.z], (i + PALM.length) * 3);
    });
    const pg = this.palm.geometry;
    (pg.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    pg.computeVertexNormals();

    // Blade
    this.bladeLen += (this.bladeTarget - this.bladeLen) * Math.min(1, dt * 14);
    this.blade.visible = this.bladeLen > 0.02;
    if (this.blade.visible) {
      const d = new THREE.Vector3().subVectors(this.joints[8], this.joints[6]).normalize();
      this.blade.position.copy(this.joints[8]);
      this.blade.quaternion.setFromUnitVectors(up, d);
      this.blade.scale.set(1, 0.24 * this.bladeLen, 1);
      const glowMat = (this.blade.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial;
      glowMat.color.copy(this.spellColor);
    }

    // Fingertip glow in the spell colour; palm glow while charging frost.
    this.tipGlow.position.copy(this.joints[8]);
    (this.tipGlow.material as THREE.SpriteMaterial).color.copy(this.spellColor);
    (this.tipGlow.material as THREE.SpriteMaterial).opacity = this.opacity * 0.9;
    this.palmPoint(this.palmGlow.position);
    const pm = this.palmGlow.material as THREE.SpriteMaterial;
    pm.opacity = this.charge * this.opacity;
    this.palmGlow.scale.setScalar(0.08 + this.charge * 0.2 + Math.sin(performance.now() * 0.02) * 0.01 * this.charge);
  }

  hide() {
    this.visibleTarget = false;
  }
}

export function palmCenter(lm: Vec3[]): Vec3 {
  const ids = [0, 5, 9, 13, 17];
  let x = 0, y = 0, z = 0;
  for (const i of ids) {
    x += lm[i].x;
    y += lm[i].y;
    z += lm[i].z;
  }
  return { x: x / 5, y: y / 5, z: z / 5 };
}

/** Maps a (non-mirrored) image point to screen NDC, mirrored, with a little gain so the
 * player can reach the screen edges without leaving the camera frame. */
export function imageToNdc(x: number, y: number) {
  const gain = 1.35;
  return {
    x: THREE.MathUtils.clamp((1 - x - 0.5) * 2 * gain, -1.2, 1.2),
    y: THREE.MathUtils.clamp(-(y - 0.5) * 2 * gain + 0.15, -1.2, 1.2),
  };
}

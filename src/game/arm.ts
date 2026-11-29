// A first-person arm: a robe sleeve from the wrist back to an elbow and on to a shoulder that
// is always off screen. The elbow comes from a two-bone reach (anim.ts) and then lags on a
// spring, so the sleeve swings behind a fast hand and settles after it. Camera space.

import * as THREE from 'three';
import { solveArm, Spring } from './anim';
import { addOutline, outlineMaterial } from './toon';

const UPPER = 0.46;
const FORE = 0.43;
const UP = new THREE.Vector3(0, 1, 0);
const INK = outlineMaterial({ width: 0.0034, min: 0.25, far: 60 });

export class Arm {
  readonly group = new THREE.Group();
  private cuff: THREE.Group;
  private fore: THREE.Mesh;
  private upper: THREE.Mesh;
  private joint: THREE.Mesh;
  private wristCap: THREE.Mesh;
  private springs = [new Spring(4.2, 0.5), new Spring(4.2, 0.5), new Spring(4.2, 0.5)];
  private cuffDir = new THREE.Vector3(0, -1, 0);
  private fresh = true;
  /** Where the elbow is drawn (camera space), for tests. */
  readonly elbow = new THREE.Vector3();
  readonly shoulder = new THREE.Vector3();

  constructor() {
    const cloth = new THREE.MeshStandardMaterial({ color: '#2b1a60', roughness: 0.92, metalness: 0, emissive: new THREE.Color('#1a0f3a'), emissiveIntensity: 0.5 });
    const gold = new THREE.MeshStandardMaterial({ color: '#e6bc4e', roughness: 0.45, metalness: 0.5, emissive: new THREE.Color('#5a3f0c'), emissiveIntensity: 0.6 });
    // The cuff: a short flared bell over the wrist, with a gold band.
    const profile = [[0.033, -0.008], [0.039, 0.0], [0.043, 0.03], [0.051, 0.09], [0.058, 0.17]].map(([r, y]) => new THREE.Vector2(r, y));
    const bell = new THREE.Mesh(new THREE.LatheGeometry(profile, 22), cloth);
    cloth.side = THREE.DoubleSide;
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.0425, 0.04, 0.016, 22, 1, true), gold);
    band.position.y = 0.014;
    gold.side = THREE.DoubleSide;
    this.cuff = new THREE.Group();
    this.cuff.add(bell, band);
    // Forearm and upper arm: unit-long tapered tubes, stretched between the joints.
    const tube = (r0: number, r1: number) => {
      const g = new THREE.CylinderGeometry(r1, r0, 1, 16, 1, true);
      g.translate(0, 0.5, 0);
      return new THREE.Mesh(g, cloth);
    };
    this.fore = tube(0.046, 0.058);
    this.upper = tube(0.06, 0.074);
    this.joint = new THREE.Mesh(new THREE.SphereGeometry(0.062, 16, 12), cloth);
    // Closes the wrist end of the forearm when the hand bends the cuff away from it.
    this.wristCap = new THREE.Mesh(new THREE.SphereGeometry(0.046, 14, 10), cloth);
    for (const m of [bell, band, this.fore, this.upper, this.joint, this.wristCap]) {
      m.frustumCulled = false;
      m.renderOrder = 30;
      if (m !== band) addOutline(m, INK);
    }
    this.group.add(this.cuff, this.fore, this.upper, this.joint, this.wristCap);
  }

  /** The next update puts the arm where it belongs at once (the hand has just appeared). */
  reset() {
    this.fresh = true;
  }

  /**
   * `wrist` and `back` (the unit direction from the knuckles to the wrist) are in camera
   * space; `scale` is the size of the hand relative to the model.
   */
  update(dt: number, wrist: THREE.Vector3, back: THREE.Vector3, right: boolean, scale: number) {
    const side = right ? 1 : -1;
    const r = solveArm({ x: 0.27 * side, y: -0.46, z: 0.2 }, wrist, UPPER * scale, FORE * scale, { x: 0.55 * side, y: -1, z: 0.25 });
    this.shoulder.set(r.shoulder.x, r.shoulder.y, r.shoulder.z);
    if (this.fresh) {
      this.springs[0].snap(r.elbow.x);
      this.springs[1].snap(r.elbow.y);
      this.springs[2].snap(r.elbow.z);
      this.fresh = false;
    }
    // Secondary motion: the elbow follows where the reach puts it, late and with a little swing.
    this.elbow.set(this.springs[0].step(r.elbow.x, dt), this.springs[1].step(r.elbow.y, dt), this.springs[2].step(r.elbow.z, dt));
    const toElbow = _a.subVectors(this.elbow, wrist);
    const foreLen = toElbow.length() || 1e-4;
    toElbow.multiplyScalar(1 / foreLen);
    // The cuff sits on the wrist the way the hand points, bent toward the forearm.
    this.cuffDir.copy(back).multiplyScalar(0.6).addScaledVector(toElbow, 0.4).normalize();
    this.cuff.position.copy(wrist).addScaledVector(this.cuffDir, -0.012 * scale);
    this.cuff.quaternion.setFromUnitVectors(UP, this.cuffDir);
    this.cuff.scale.setScalar(scale);
    this.fore.position.copy(wrist).addScaledVector(toElbow, 0.05 * scale);
    this.fore.quaternion.setFromUnitVectors(UP, toElbow);
    this.fore.scale.set(scale, Math.max(0.01, foreLen - 0.05 * scale), scale);
    this.wristCap.position.copy(this.fore.position);
    this.wristCap.scale.setScalar(scale);
    this.joint.position.copy(this.elbow);
    this.joint.scale.setScalar(scale);
    const toShoulder = _b.subVectors(this.shoulder, this.elbow);
    const upLen = toShoulder.length() || 1e-4;
    toShoulder.multiplyScalar(1 / upLen);
    this.upper.position.copy(this.elbow);
    this.upper.quaternion.setFromUnitVectors(UP, toShoulder);
    this.upper.scale.set(scale, upLen, scale);
  }
}
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();

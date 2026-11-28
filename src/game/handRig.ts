// Pure solver: turns 21 MediaPipe-style landmarks into world rotations and positions for
// the 25 bones of the WebXR generic hand rig. No DOM, no loaders, so tests can run it.
//
// The rig's bones are all direct children of one Armature node (a flat hierarchy), so the
// solver returns every bone's pose in rig space. It keeps a logical parent chain
// (wrist -> metacarpal -> proximal -> intermediate -> distal -> tip) and does forward
// kinematics with the model's own bone lengths: rotations come from the landmarks, the
// lengths from the mesh, so the skin never stretches.

import * as THREE from 'three';

export const FINGERS = ['thumb', 'index-finger', 'middle-finger', 'ring-finger', 'pinky-finger'] as const;

/** Rig bone names, in parent-first order. */
export const BONE_NAMES: string[] = ['wrist'];
/** Logical parent index per bone (-1 for the wrist). */
export const BONE_PARENT: number[] = [-1];
/** Landmark index per bone, or -1 when MediaPipe has no landmark for it (metacarpals). */
export const BONE_LANDMARK: number[] = [0];
/** Next bone in the chain (to aim at), or -1 for tips. */
export const BONE_CHILD: number[] = [-1];

for (let f = 0; f < 5; f++) {
  const segs = f === 0
    ? ['metacarpal', 'phalanx-proximal', 'phalanx-distal', 'tip']
    : ['metacarpal', 'phalanx-proximal', 'phalanx-intermediate', 'phalanx-distal', 'tip'];
  // Thumb landmarks: 1 CMC (= metacarpal bone), 2 MCP, 3 IP, 4 tip.
  // Finger landmarks: 5 + 4(f-1) MCP (= proximal bone), +1 PIP, +2 DIP, +3 tip.
  const lms = f === 0 ? [1, 2, 3, 4] : [-1, 5 + (f - 1) * 4, 6 + (f - 1) * 4, 7 + (f - 1) * 4, 8 + (f - 1) * 4];
  let parent = 0;
  segs.forEach((s, k) => {
    const idx = BONE_NAMES.length;
    BONE_NAMES.push(`${FINGERS[f]}-${s}`);
    BONE_PARENT.push(parent);
    BONE_LANDMARK.push(lms[k]);
    BONE_CHILD.push(k < segs.length - 1 ? idx + 1 : -1);
    parent = idx;
  });
}

export const boneIndex = (name: string) => BONE_NAMES.indexOf(name);
const I_WRIST = 0;
const I_INDEX = boneIndex('index-finger-phalanx-proximal');
const I_MIDDLE = boneIndex('middle-finger-phalanx-proximal');
const I_PINKY = boneIndex('pinky-finger-phalanx-proximal');

export interface BindPose {
  pos: THREE.Vector3[];
  quat: THREE.Quaternion[];
}

export interface RigSolution {
  /** Uniform scale to put on the rig root so the hand matches the landmark size. */
  scale: number;
  /** Bone positions in rig units (before `scale`). */
  pos: THREE.Vector3[];
  /** Bone world rotations in rig space. */
  quat: THREE.Quaternion[];
}

function frame(wrist: THREE.Vector3, index: THREE.Vector3, pinky: THREE.Vector3, out: THREE.Matrix4) {
  const x = new THREE.Vector3().subVectors(pinky, index).normalize();
  const mid = new THREE.Vector3().addVectors(index, pinky).multiplyScalar(0.5);
  const y = mid.sub(wrist);
  y.addScaledVector(x, -y.dot(x)).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  return out.makeBasis(x, y, z);
}

export function makeSolution(): RigSolution {
  return {
    scale: 1,
    pos: BONE_NAMES.map(() => new THREE.Vector3()),
    quat: BONE_NAMES.map(() => new THREE.Quaternion()),
  };
}

const _bf = new THREE.Matrix4();
const _tf = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _qd = new THREE.Quaternion();
const _d0 = new THREE.Vector3();
const _d1 = new THREE.Vector3();
const _v = new THREE.Vector3();

/**
 * Solves the rig for one set of landmarks.
 * @param bind  bind pose of each bone in rig space, indexed like BONE_NAMES
 * @param lm    21 landmarks in the rig root's parent space (metres, any orientation),
 *              already mirrored for a left hand
 */
export function solveHand(bind: BindPose, lm: THREE.Vector3[], out: RigSolution = makeSolution()): RigSolution {
  const bindLen = bind.pos[I_MIDDLE].distanceTo(bind.pos[I_WRIST]);
  const s = lm[9].distanceTo(lm[0]) / Math.max(bindLen, 1e-6);
  out.scale = s;
  const L = lm.map((p) => p.clone().divideScalar(s));

  // Wrist: align the bind palm frame (wrist, index knuckle, pinky knuckle) to the landmarks.
  frame(bind.pos[I_WRIST], bind.pos[I_INDEX], bind.pos[I_PINKY], _bf);
  frame(L[0], L[5], L[17], _tf);
  _q.setFromRotationMatrix(_tf.multiply(_bf.transpose()));
  out.quat[I_WRIST].copy(_q).multiply(bind.quat[I_WRIST]);
  out.pos[I_WRIST].copy(L[0]);

  for (let b = 1; b < BONE_NAMES.length; b++) {
    const p = BONE_PARENT[b];
    // Parent delta rotation (solved world * inverse bind world).
    _qd.copy(bind.quat[p]).invert().premultiply(out.quat[p]);
    // FK position: keep the bind offset from the parent, rotated by the parent's delta.
    _v.subVectors(bind.pos[b], bind.pos[p]).applyQuaternion(_qd);
    out.pos[b].copy(out.pos[p]).add(_v);
    // Start from the bind rotation carried by the parent, then swing toward the target.
    out.quat[b].copy(_qd).multiply(bind.quat[b]);
    const c = BONE_CHILD[b];
    if (c < 0) continue;
    const lc = BONE_LANDMARK[c];
    if (lc < 0) continue;
    _d0.subVectors(bind.pos[c], bind.pos[b]).applyQuaternion(_qd).normalize();
    const lb = BONE_LANDMARK[b];
    if (lb >= 0) _d1.subVectors(L[lc], L[lb]);
    else _d1.subVectors(L[lc], out.pos[b]);
    if (_d1.lengthSq() < 1e-12) continue;
    _d1.normalize();
    _q.setFromUnitVectors(_d0, _d1);
    out.quat[b].premultiply(_q);
  }
  return out;
}

/**
 * Chirality from the landmarks' own geometry: fingers (and the thumb) bend toward the palm,
 * and which side of the palm frame that is flips between a left and a right hand.
 * Returns a score in palm lengths: clearly negative = right hand, clearly positive = left.
 * Near zero (a flat, hyper-extended hand) it says nothing. Input in the game's camera frame.
 */
export function chiralityScore(lm: THREE.Vector3[]) {
  const x = new THREE.Vector3().subVectors(lm[17], lm[5]).normalize();
  const y = new THREE.Vector3().addVectors(lm[5], lm[17]).multiplyScalar(0.5).sub(lm[0]);
  y.addScaledVector(x, -y.dot(x)).normalize();
  const z = new THREE.Vector3().crossVectors(x, y);
  const palm = Math.max(lm[9].distanceTo(lm[0]), 1e-6);
  let s = 0;
  for (const [m, t] of [[5, 8], [9, 12], [13, 16], [17, 20]]) s += _v.subVectors(lm[t], lm[m]).dot(z);
  s += _v.subVectors(lm[4], lm[0]).dot(z);
  return s / palm;
}

/**
 * Right or left hand. Geometry decides when it is clear; otherwise the tracker's label
 * (MediaPipe labels as if the image were mirrored; the tracker already swaps it back to
 * the physical hand).
 */
export function isRightHand(handedness: string, lm?: THREE.Vector3[]) {
  if (lm) {
    const s = chiralityScore(lm);
    if (s < -0.3) return true;
    if (s > 0.3) return false;
  }
  return handedness !== 'Left';
}

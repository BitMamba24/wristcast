import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import bindJson from './fixtures/hand-bind.json';
import { BONE_CHILD, BONE_LANDMARK, BONE_NAMES, boneIndex, solveHand, type BindPose } from '../src/game/handRig';
import { POSES, synthHand, type PoseName } from '../src/tracking/synth';

const raw = bindJson as Record<string, { p: number[]; q: number[] }>;
const bind: BindPose = {
  pos: BONE_NAMES.map((n) => new THREE.Vector3().fromArray(raw[n].p)),
  quat: BONE_NAMES.map((n) => new THREE.Quaternion().fromArray(raw[n].q)),
};

/** MediaPipe world landmarks -> the game's camera-local frame (same mapping as hand3d). */
const toGame = (w: { x: number; y: number; z: number }[]) => w.map((p) => new THREE.Vector3(-p.x, -p.y, p.z));

const deg = (a: THREE.Vector3, b: THREE.Vector3) => THREE.MathUtils.radToDeg(a.angleTo(b));

describe('hand rig solver', () => {
  it('names every rig bone in the fixture', () => {
    for (const n of BONE_NAMES) expect(raw[n], n).toBeDefined();
    expect(BONE_NAMES).toHaveLength(25);
  });

  for (const pose of Object.keys(POSES) as PoseName[]) {
    it(`matches segment directions for "${pose}"`, () => {
      for (let seed = 1; seed <= 5; seed++) {
        const lm = toGame(synthHand(pose, { seed, maxRotation: 0.4, noise: 0 }));
        const sol = solveHand(bind, lm);
        for (let b = 0; b < BONE_NAMES.length; b++) {
          const c = BONE_CHILD[b];
          if (c < 0 || BONE_LANDMARK[b] < 0 || BONE_LANDMARK[c] < 0) continue;
          const solved = sol.pos[c].clone().sub(sol.pos[b]);
          const want = lm[BONE_LANDMARK[c]].clone().sub(lm[BONE_LANDMARK[b]]);
          expect(deg(solved, want), `${pose} ${BONE_NAMES[b]}`).toBeLessThan(3);
        }
        // The whole hand lands where the landmarks are: fingertips in the right direction.
        for (const [bone, l] of [['thumb-tip', 4], ['index-finger-tip', 8], ['pinky-finger-tip', 20]] as const) {
          const tip = sol.pos[boneIndex(bone)].clone().multiplyScalar(sol.scale).sub(lm[0]);
          expect(deg(tip, lm[l].clone().sub(lm[0])), `${pose} ${bone}`).toBeLessThan(20);
        }
      }
    });
  }

  it('keeps the thumb on the thumb side (no mirrored palm)', () => {
    const lm = toGame(synthHand('open', { seed: 3, maxRotation: 0.2, noise: 0 }));
    const sol = solveHand(bind, lm);
    // Thumb tip should be nearer the index knuckle than the pinky knuckle, as in the landmarks.
    const t = sol.pos[boneIndex('thumb-tip')].clone().multiplyScalar(sol.scale);
    const i = sol.pos[boneIndex('index-finger-phalanx-proximal')].clone().multiplyScalar(sol.scale);
    const p = sol.pos[boneIndex('pinky-finger-phalanx-proximal')].clone().multiplyScalar(sol.scale);
    expect(t.distanceTo(i)).toBeLessThan(t.distanceTo(p));
  });
});

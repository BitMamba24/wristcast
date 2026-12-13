import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { boomCamera, CAST_VIEW } from '../src/game/castView';

// The camera's line of sight for rotation order YXZ at these angles.
const sight = (pitch: number, yaw: number) => new THREE.Vector3(0, 0, -1).applyEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));

describe('the view from outside during Almighty Push', () => {
  const chest = new THREE.Vector3(3, 40, -7);

  it('leaves the first-person eye alone at weight 0', () => {
    const eye = new THREE.Vector3(3, 40.5, -7);
    boomCamera(eye, chest, -1.1, 0.4, 0, 0);
    expect(eye.toArray()).toEqual([3, 40.5, -7]);
  });

  it('all the way out, the chest is dead ahead at the boom length', () => {
    for (const [pitch, yaw] of [[-1.0, 0], [-1.3, 2.1], [-0.6, -2.8]]) {
      const cam = boomCamera(new THREE.Vector3(3, 40.5, -7), chest, pitch, yaw, 1, 0);
      const to = chest.clone().sub(cam);
      expect(to.length()).toBeCloseTo(CAST_VIEW.boom, 5);
      expect(to.normalize().dot(sight(pitch, yaw))).toBeCloseTo(1, 5);
      // Looking down, the camera is above and behind the caster.
      expect(cam.y).toBeGreaterThan(chest.y);
    }
  });

  it('eases out smoothly: half weight is part of the way', () => {
    const half = boomCamera(new THREE.Vector3(3, 40.5, -7), chest, -1, 0, 0.5, 0);
    const full = boomCamera(new THREE.Vector3(3, 40.5, -7), chest, -1, 0, 1, 0);
    expect(half.z).toBeGreaterThan(-7);
    expect(half.z).toBeLessThan(full.z);
  });

  it('never puts the camera under the ground', () => {
    const low = new THREE.Vector3(0, 1.2, 0);
    const cam = boomCamera(new THREE.Vector3(0, 1.6, 0), low, 0.6, 0, 1, 0.5);
    expect(cam.y).toBeGreaterThanOrEqual(0.5 + CAST_VIEW.clearance - 1e-9);
  });
});

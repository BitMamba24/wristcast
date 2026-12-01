import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Staff } from '../src/game/staff';

// A fireball cast right after a bare-hand spell used to leave from the staff while it was
// still below the view, and hit the ground a few metres from the caster.
describe('staff: where a cast leaves from while the staff is put away', () => {
  // The staff draws its glow sprites on a canvas: none in this run, so a stand-in that takes any call.
  beforeAll(() => {
    const g2d = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {}, fillStyle: '' };
    (globalThis as { document?: unknown }).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => g2d }) };
  });
  const fx = { flames: { emit() {} }, sparks: { emit() {} } } as never;
  const frame = (stow: number) => ({ time: 0, charge: 0, sway: 0, speed: 0, turn: 0, orbTarget: null, stow });
  const rig = () => {
    const eye = new THREE.Object3D();
    eye.position.set(-34, 3.8, 46);
    eye.rotation.set(-0.2, 0.5, 0, 'YXZ');
    const staff = new Staff();
    eye.add(staff.group);
    for (let i = 0; i < 90; i++) staff.update(1 / 60, frame(0), fx);
    return { staff, up: staff.orbWorld() };
  };

  it('is the orb itself when the staff is up', () => {
    const { staff, up } = rig();
    expect(staff.orbRaised().distanceTo(up)).toBeLessThan(1e-6);
  });

  it('stays where the orb is when up, through going away and coming back', () => {
    const { staff, up } = rig();
    let lowest = Infinity;
    for (const stow of [1, 0]) {
      for (let i = 0; i < 90; i++) {
        staff.update(1 / 60, frame(stow), fx);
        lowest = Math.min(lowest, staff.orbWorld().y);
        expect(staff.orbRaised().distanceTo(up)).toBeLessThan(0.01);
      }
    }
    // The orb itself did sink: this is what a cast must not start from.
    expect(up.y - lowest).toBeGreaterThan(0.5);
  });
});

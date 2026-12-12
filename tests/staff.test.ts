import { beforeAll, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { castImpactTime } from '../src/game/anim';
import { SIGIL_LIFE, sigilOpen, sigilSweep, Staff } from '../src/game/staff';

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

describe('staff: the cast moment', () => {
  beforeAll(() => {
    const g2d = { createRadialGradient: () => ({ addColorStop() {} }), fillRect() {}, fillStyle: '' };
    (globalThis as { document?: unknown }).document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => g2d }) };
  });
  const rig = () => {
    const emits: { count: number }[] = [];
    const fx = { flames: { emit() {} }, sparks: { emit: (o: { count: number }) => emits.push(o) } } as never;
    const eye = new THREE.Object3D();
    const staff = new Staff();
    eye.add(staff.group);
    const run = (seconds: number, charge = 0, stow = 0) => {
      for (let t = 0; t < seconds; t += 1 / 60) staff.update(1 / 60, { time: t, charge, sway: 0, speed: 0, turn: 0, orbTarget: null, stow }, fx);
    };
    return { staff, emits, run };
  };

  it('the circle snaps open past its size, holds, and is shut at the end', () => {
    expect(sigilOpen(0)).toBe(0);
    expect(sigilOpen(-1)).toBe(0);
    expect(sigilOpen(SIGIL_LIFE)).toBe(0);
    let peak = 0, peakAt = 0;
    for (let t = 0; t < SIGIL_LIFE; t += 0.002) {
      const o = sigilOpen(t);
      if (o > peak) { peak = o; peakAt = t; }
    }
    expect(peak).toBeGreaterThan(1.03);
    expect(peak).toBeLessThan(1.3);
    // Open within the first third: it is a snap, not a fade.
    expect(peakAt).toBeLessThan(SIGIL_LIFE / 3);
    expect(sigilOpen(SIGIL_LIFE * 0.5)).toBe(1);
    expect(sigilOpen(SIGIL_LIFE * 0.95)).toBeLessThan(0.3);
  });

  it('the circle is written once round, early', () => {
    expect(sigilSweep(0)).toBe(0);
    expect(sigilSweep(SIGIL_LIFE * 0.13)).toBeCloseTo(0.5, 6);
    expect(sigilSweep(SIGIL_LIFE * 0.3)).toBe(1);
    expect(sigilSweep(SIGIL_LIFE)).toBe(1);
  });

  it('a cast flashes at the staff once, at the release', () => {
    const { staff, emits, run } = rig();
    run(0.5);
    staff.kick(1);
    run(castImpactTime() * 0.5);
    expect(staff.moments.bursts).toBe(0);
    emits.length = 0;
    run(castImpactTime() + 0.6);
    expect(staff.moments.bursts).toBe(1);
    // A handful of sparks leave along the aim.
    expect(emits.some((e) => e.count >= 10)).toBe(true);
  });

  it('a staff that is put away does not flash', () => {
    const { staff, run } = rig();
    run(1, 0, 1);
    staff.kick(1);
    run(1, 0, 1);
    expect(staff.moments.bursts).toBe(0);
  });

  it('a full charge pops once, and again only after the charge is let go', () => {
    const { staff, emits, run } = rig();
    run(0.3, 0.5);
    expect(staff.moments.pops).toBe(0);
    // Charging draws motes in, one at a time.
    expect(emits.length).toBeGreaterThan(3);
    run(0.5, 1);
    run(0.2, 0.97);
    run(0.5, 1);
    expect(staff.moments.pops).toBe(1);
    run(0.2, 0);
    run(0.5, 1);
    expect(staff.moments.pops).toBe(2);
  });
});

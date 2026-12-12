import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { lipHeight, motePosition, ringRadius, tierShare } from '../src/game/spells/aftermath';

describe('shock ring along the ground', () => {
  it('starts at the hit, ends at its full reach and never runs backwards', () => {
    expect(ringRadius(0, 14)).toBe(0);
    expect(ringRadius(1, 14)).toBeCloseTo(14, 6);
    let last = -1;
    for (let i = 0; i <= 60; i++) {
      const r = ringRadius(i / 60, 14);
      expect(r).toBeGreaterThan(last);
      last = r;
    }
  });

  it('is out fast: over half way in the first quarter of its life', () => {
    expect(ringRadius(0.25, 10)).toBeGreaterThan(4.5);
    // Asked for a time outside its life, it stays inside its reach.
    expect(ringRadius(-1, 10)).toBe(0);
    expect(ringRadius(7, 10)).toBeCloseTo(10, 6);
  });

  it('stands taller for a bigger blast, within bounds a person can read', () => {
    expect(lipHeight(2)).toBeCloseTo(0.45, 6);
    expect(lipHeight(14.4)).toBeGreaterThan(1);
    expect(lipHeight(38)).toBeGreaterThan(lipHeight(14.4));
    expect(lipHeight(400)).toBeCloseTo(3.4, 6);
  });
});

describe('quality tiers', () => {
  it('Low spawns far less than High, Medium sits between', () => {
    expect(tierShare(1)).toBe(1);
    expect(tierShare(0.8)).toBeCloseTo(0.7, 6);
    expect(tierShare(0.5)).toBeLessThanOrEqual(0.3);
    expect(tierShare(0.5)).toBeGreaterThan(0);
  });
});

describe('streaks and embers', () => {
  const p0 = new THREE.Vector3(1, 2, 3);
  const out = new THREE.Vector3();

  it('a streak flies out, slows and falls back below where it started', () => {
    const v = new THREE.Vector3(12, 10, 0);
    expect(motePosition(out, p0, v, 0, 11).distanceTo(p0)).toBeLessThan(1e-6);
    const early = motePosition(out, p0, v, 0.2, 11).clone();
    expect(early.x).toBeGreaterThan(p0.x + 1.5);
    expect(early.y).toBeGreaterThan(p0.y);
    // Drag: the second 0.2 s covers less ground than the first.
    const later = motePosition(out, p0, v, 0.4, 11).clone();
    expect(later.x - early.x).toBeLessThan(early.x - p0.x);
    expect(motePosition(out, p0, v, 2, 11).y).toBeLessThan(p0.y);
  });

  it('an ember (negative gravity) keeps rising', () => {
    const v = new THREE.Vector3(0.4, 2, 0);
    let last = p0.y;
    for (let t = 0.25; t <= 3; t += 0.25) {
      const y = motePosition(out, p0, v, t, -0.8).y;
      expect(y).toBeGreaterThan(last);
      last = y;
    }
  });
});

describe('ground marker', () => {
  it('shows the charge as an arc that closes at full', async () => {
    const { markerArc } = await import('../src/game/spells/marker');
    expect(markerArc(0)).toBe(0);
    expect(markerArc(0.01)).toBeGreaterThan(0.05);
    expect(markerArc(0.5)).toBeCloseTo(0.53, 6);
    expect(markerArc(1)).toBe(1);
    expect(markerArc(7)).toBe(1);
    expect(markerArc(-1)).toBe(0);
  });
});

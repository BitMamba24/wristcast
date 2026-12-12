import { describe, expect, it } from 'vitest';
import { screenRadius, waveRadius, waveStrength } from '../src/game/shockpass';

describe('pressure wave', () => {
  it('the front runs out fast and stops at its reach', () => {
    expect(waveRadius(0, 20)).toBe(0);
    expect(waveRadius(1, 20)).toBeCloseTo(20, 6);
    expect(waveRadius(0.3, 20)).toBeGreaterThan(10);
    let last = -1;
    for (let i = 0; i <= 40; i++) {
      const r = waveRadius(i / 40, 20);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    expect(waveRadius(3, 20)).toBeCloseTo(20, 6);
  });

  it('bends nothing before it starts or after it ends, and is strongest early', () => {
    expect(waveStrength(0, 1)).toBe(0);
    expect(waveStrength(1, 1)).toBe(0);
    expect(waveStrength(1.4, 1)).toBe(0);
    const early = waveStrength(0.08, 1);
    expect(early).toBeGreaterThan(0.8);
    expect(waveStrength(0.5, 1)).toBeLessThan(early);
    expect(waveStrength(0.9, 1)).toBeLessThan(0.1);
    // Never more than the power asked for.
    for (let i = 1; i < 50; i++) expect(waveStrength(i / 50, 1.5)).toBeLessThanOrEqual(1.5);
  });

  it('is smaller on screen from further off, and never larger than the view', () => {
    const tan = Math.tan((62 * Math.PI) / 360);
    const near = screenRadius(10, 15, tan);
    const far = screenRadius(10, 60, tan);
    expect(near).toBeGreaterThan(far);
    expect(far).toBeCloseTo(near / 4, 6);
    // Standing in the blast: capped, not infinite.
    expect(screenRadius(40, 0, tan)).toBeLessThanOrEqual(1.6);
  });
});

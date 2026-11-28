import { describe, expect, it } from 'vitest';
import { OneEuro } from '../src/tracking/oneEuro';

describe('OneEuro', () => {
  it('smooths jitter around a still value', () => {
    const f = new OneEuro(1.0, 0.0);
    let maxDev = 0;
    for (let i = 0; i < 200; i++) {
      const v = f.filter(0.5 + (i % 2 ? 0.01 : -0.01), 1 / 30);
      if (i > 20) maxDev = Math.max(maxDev, Math.abs(v - 0.5));
    }
    expect(maxDev).toBeLessThan(0.006);
  });
  it('follows a fast move with little lag', () => {
    const f = new OneEuro(1.0, 0.5);
    let v = 0;
    for (let i = 0; i < 30; i++) v = f.filter(i * 0.05, 1 / 30);
    expect(Math.abs(v - 29 * 0.05)).toBeLessThan(0.15);
  });
});

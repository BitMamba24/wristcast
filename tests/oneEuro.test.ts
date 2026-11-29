import { describe, expect, it } from 'vitest';
import { HAND_FILTER, OneEuro } from '../src/tracking/oneEuro';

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

describe('hand tuning (HAND_FILTER)', () => {
  const DT = 1 / 30;
  /** Seconds the filter trails a steady move at `speed` units a second. */
  const lag = ([cut, beta]: readonly [number, number], speed: number) => {
    const f = new OneEuro(cut, beta);
    let v = 0;
    const n = 24;
    for (let i = 0; i <= n; i++) v = f.filter(i * DT * speed, DT);
    return (n * DT * speed - v) / speed;
  };
  /** Largest wander of the output for a still value with `noise` of alternating error. */
  const jitter = ([cut, beta]: readonly [number, number], noise: number) => {
    const f = new OneEuro(cut, beta);
    let max = 0;
    for (let i = 0; i < 240; i++) {
      const v = f.filter(0.5 + (i % 2 ? noise : -noise) * (0.6 + 0.4 * Math.sin(i * 1.7)), DT);
      if (i > 40) max = Math.max(max, Math.abs(v - 0.5));
    }
    return max;
  };

  it('a hand sweeping the picture is drawn well under two camera frames behind', () => {
    // 1 picture-width a second is a brisk wave; 2.5 is a flick.
    expect(lag(HAND_FILTER.image, 1)).toBeLessThan(0.03);
    expect(lag(HAND_FILTER.image, 2.5)).toBeLessThan(0.015);
  });

  it('fingers curling keep up too (world landmarks, metres)', () => {
    expect(lag(HAND_FILTER.world, 0.3)).toBeLessThan(0.02);
    expect(lag(HAND_FILTER.world, 0.8)).toBeLessThan(0.01);
  });

  it('is far quicker on fast motion than the old tuning', () => {
    expect(lag(HAND_FILTER.image, 1)).toBeLessThan(lag([1.4, 0.9], 1) * 0.4);
    expect(lag(HAND_FILTER.world, 0.3)).toBeLessThan(lag([1.4, 0.9], 0.3) * 0.25);
  });

  it('a hand held still does not shiver', () => {
    // MediaPipe wobbles by about a fifth of a percent of the picture, and half a millimetre.
    expect(jitter(HAND_FILTER.image, 0.002)).toBeLessThan(0.0009);
    expect(jitter(HAND_FILTER.world, 0.0005)).toBeLessThan(0.00025);
  });
});

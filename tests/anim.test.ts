import { describe, expect, it } from 'vitest';
import { backOut, CAST, castCurve, castDuration, castImpactTime, chargeEase, solveArm, Spring, tremble } from '../src/game/anim';

describe('the shape of a cast', () => {
  const samples = (n = 2000) => Array.from({ length: n + 1 }, (_, i) => (i / n) * (castDuration() + 0.1));

  it('starts and ends at rest', () => {
    expect(castCurve(0)).toBeCloseTo(0, 9);
    expect(castCurve(castDuration())).toBeCloseTo(0, 9);
    expect(castCurve(castDuration() + 5)).toBe(0);
    expect(castCurve(-1)).toBe(0);
    expect(castCurve(NaN)).toBe(0);
  });

  it('pulls back before the release (anticipation)', () => {
    const min = Math.min(...samples().map((t) => castCurve(t)));
    expect(min).toBeLessThan(-0.1);
    expect(castCurve(CAST.antic)).toBeCloseTo(min, 2);
    // The pull back comes first: nothing above rest during it.
    for (let t = 0; t <= CAST.antic; t += 0.005) expect(castCurve(t)).toBeLessThanOrEqual(0);
  });

  it('snaps past the mark and settles on it (overshoot, follow-through)', () => {
    const at = castImpactTime();
    expect(castCurve(at)).toBeGreaterThan(1.08);
    expect(Math.max(...samples().map((t) => castCurve(t)))).toBeLessThan(1.3);
    // Rings below 1 once, then is on the mark well before the hold ends.
    expect(Math.min(...samples().filter((t) => t > at && t < at + 0.25).map((t) => castCurve(t)))).toBeLessThan(1);
    expect(castCurve(at + CAST.hold * 0.9)).toBeCloseTo(1, 1);
  });

  it('the release is fast: most of the travel in a tenth of a second', () => {
    expect(CAST.snap).toBeLessThan(0.12);
    expect(castCurve(castImpactTime()) - castCurve(CAST.antic)).toBeGreaterThan(1.2);
  });

  it('has no jumps anywhere', () => {
    const ts = samples(4000);
    for (let i = 1; i < ts.length; i++) expect(Math.abs(castCurve(ts[i]) - castCurve(ts[i - 1]))).toBeLessThan(0.02);
  });

  it('comes back to rest slower than it went out', () => {
    expect(CAST.recover).toBeGreaterThan(CAST.snap * 3);
    const at = castImpactTime() + CAST.hold;
    expect(castCurve(at + CAST.recover * 0.5)).toBeGreaterThan(0.3);
    expect(castCurve(at + CAST.recover * 0.5)).toBeLessThan(0.7);
  });
});

describe('charge build-up', () => {
  it('eases from 0 to 1 without going backwards', () => {
    expect(chargeEase(0)).toBe(0);
    expect(chargeEase(1)).toBe(1);
    expect(chargeEase(-1)).toBe(0);
    expect(chargeEase(2)).toBe(1);
    let last = 0;
    for (let c = 0; c <= 1.0001; c += 0.02) {
      expect(chargeEase(c)).toBeGreaterThanOrEqual(last);
      last = chargeEase(c);
    }
    expect(chargeEase(0.5)).toBeGreaterThan(0.5);
  });

  it('trembles more and more toward full charge, and not at all at the start', () => {
    const peak = (c: number) => Math.max(...Array.from({ length: 400 }, (_, i) => Math.hypot(...tremble(c, i * 0.003))));
    expect(tremble(0, 1.23)).toEqual([0, 0]);
    expect(peak(0.3)).toBeLessThan(0.05);
    expect(peak(0.6)).toBeLessThan(peak(0.9));
    expect(peak(0.9)).toBeLessThan(peak(1));
    expect(peak(1)).toBeGreaterThan(0.6);
    expect(peak(1)).toBeLessThan(1.5);
  });

  it('backOut runs a little past the end and lands on it', () => {
    expect(backOut(0)).toBeCloseTo(0);
    expect(backOut(1)).toBeCloseTo(1);
    expect(Math.max(...Array.from({ length: 101 }, (_, i) => backOut(i / 100)))).toBeGreaterThan(1.03);
  });
});

describe('spring', () => {
  it('reaches its target and rests there', () => {
    const s = new Spring(5, 0.6);
    for (let i = 0; i < 240; i++) s.step(1, 1 / 120);
    expect(s.x).toBeCloseTo(1, 3);
    expect(Math.abs(s.v)).toBeLessThan(0.01);
  });

  it('overshoots when underdamped, not when critically damped', () => {
    const run = (damping: number) => {
      const s = new Spring(5, damping);
      let max = 0;
      for (let i = 0; i < 240; i++) max = Math.max(max, s.step(1, 1 / 120));
      return max;
    };
    expect(run(0.4)).toBeGreaterThan(1.1);
    expect(run(1)).toBeLessThan(1.001);
  });

  it('lags a moving target (secondary motion) and stays stable on a slow frame', () => {
    const s = new Spring(4, 0.7);
    let x = 0;
    for (let i = 0; i < 30; i++) {
      x += 0.02;
      s.step(x, 1 / 60);
    }
    expect(s.x).toBeLessThan(x);
    expect(s.x).toBeGreaterThan(x - 0.15);
    const slow = new Spring(8, 0.3);
    for (let i = 0; i < 50; i++) slow.step(1, 0.1);
    expect(Number.isFinite(slow.x)).toBe(true);
    expect(slow.x).toBeCloseTo(1, 2);
  });

  it('snap puts it at rest somewhere else', () => {
    const s = new Spring(5, 0.5);
    s.step(1, 0.05);
    s.snap(3);
    expect(s.x).toBe(3);
    expect(s.v).toBe(0);
  });
});

describe('two-bone arm', () => {
  const len = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const shoulder = { x: 0.26, y: -0.42, z: 0.18 };
  const pole = { x: 0.5, y: -1, z: 0.2 };

  it('keeps both bone lengths for a wrist in reach', () => {
    for (const wrist of [{ x: 0.1, y: -0.3, z: -0.4 }, { x: -0.2, y: -0.1, z: -0.3 }, { x: 0.3, y: -0.3, z: -0.2 }]) {
      const r = solveArm(shoulder, wrist, 0.45, 0.42, pole);
      expect(len(r.shoulder, r.elbow)).toBeCloseTo(0.45, 4);
      expect(len(r.elbow, wrist)).toBeCloseTo(0.42, 4);
      expect(r.shoulder).toEqual(shoulder);
    }
  });

  it('bends the elbow toward the pole: down and out', () => {
    const wrist = { x: 0.05, y: -0.1, z: -0.45 };
    const r = solveArm(shoulder, wrist, 0.45, 0.42, pole);
    const mid = { x: (shoulder.x + wrist.x) / 2, y: (shoulder.y + wrist.y) / 2, z: (shoulder.z + wrist.z) / 2 };
    expect(r.elbow.y).toBeLessThan(mid.y);
    expect(r.elbow.x).toBeGreaterThan(mid.x);
  });

  it('leans the shoulder into a reach that is too long, never locking the elbow straight', () => {
    const wrist = { x: 0, y: 0.2, z: -1.2 };
    const r = solveArm(shoulder, wrist, 0.45, 0.42, pole);
    expect(len(r.shoulder, r.elbow)).toBeCloseTo(0.45, 4);
    expect(len(r.elbow, wrist)).toBeCloseTo(0.42, 4);
    expect(len(r.shoulder, wrist)).toBeLessThan(0.87);
    expect(len(r.shoulder, shoulder)).toBeGreaterThan(0.3);
    // The shoulder moved along the line to the wrist.
    expect(len(r.shoulder, wrist) + len(r.shoulder, shoulder)).toBeCloseTo(len(shoulder, wrist), 4);
  });

  it('moves smoothly as the wrist crosses the edge of its reach', () => {
    let last = solveArm(shoulder, { x: 0, y: 0, z: -0.3 }, 0.45, 0.42, pole).elbow;
    for (let z = -0.3; z > -1.2; z -= 0.01) {
      const e = solveArm(shoulder, { x: 0, y: 0, z }, 0.45, 0.42, pole).elbow;
      expect(len(e, last)).toBeLessThan(0.05);
      last = e;
    }
  });

  it('survives a wrist on the shoulder and a pole along the arm', () => {
    const a = solveArm(shoulder, shoulder, 0.45, 0.42, pole);
    expect(Number.isFinite(a.elbow.x + a.elbow.y + a.elbow.z)).toBe(true);
    const b = solveArm({ x: 0, y: 0, z: 0 }, { x: 0, y: -0.5, z: 0 }, 0.45, 0.42, { x: 0, y: -1, z: 0 });
    expect(Number.isFinite(b.elbow.x + b.elbow.y + b.elbow.z)).toBe(true);
    expect(len({ x: 0, y: 0, z: 0 }, b.elbow)).toBeCloseTo(0.45, 4);
  });
});

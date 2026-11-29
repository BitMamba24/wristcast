import { describe, expect, it } from 'vitest';
import { AutoQuality, lower, settingsFor } from '../src/game/quality';

const run = (auto: AutoQuality, fps: number, seconds: number, start = 0) => {
  let verdict: 'down' | 'ok' | null = null;
  let t = start;
  const dt = 1 / fps;
  while (t < start + seconds * 1000 && verdict === null) {
    t += dt * 1000;
    verdict = auto.frame(t, dt);
  }
  return verdict;
};

describe('quality tiers', () => {
  it('Low is lighter than High in every costly setting', () => {
    const hi = settingsFor('high', 2);
    const lo = settingsFor('low', 2);
    expect(lo.ao).toBe(false);
    expect(hi.ao).toBe(true);
    expect(lo.shadowMap).toBeLessThan(hi.shadowMap);
    expect(lo.grass).toBeLessThan(hi.grass);
    expect(lo.pixelRatio).toBeLessThanOrEqual(hi.pixelRatio);
    expect(lo.msaa).toBe(0);
    // Solid fire and smoke: fewer puffs on each lower tier, never none.
    const med = settingsFor('medium', 2);
    expect(lo.volume).toBeLessThan(med.volume);
    expect(med.volume).toBeLessThan(hi.volume);
    expect(lo.volume).toBeGreaterThan(0.2);
  });

  it('renders lighter while the webcam tracker shares the GPU', () => {
    for (const q of ['high', 'medium', 'low'] as const) {
      const cam = settingsFor(q, 2, true);
      expect(cam.ao).toBe(false);
      expect(cam.pixelRatio).toBeLessThanOrEqual(1);
      // Everything else stays as chosen.
      expect(cam.grass).toBe(settingsFor(q, 2).grass);
      expect(cam.shadowMap).toBe(settingsFor(q, 2).shadowMap);
    }
    expect(settingsFor('high', 2).ao).toBe(true);
  });

  it('steps down in order and stops at Low', () => {
    expect(lower('high')).toBe('medium');
    expect(lower('medium')).toBe('low');
    expect(lower('low')).toBeNull();
  });
});

describe('auto quality', () => {
  it('waits for the settle period, then keeps a fast machine', () => {
    const a = new AutoQuality(50, 2500, 1500);
    a.arm(0);
    expect(run(a, 120, 1.4)).toBeNull();
    expect(run(a, 120, 5, 1400)).toBe('ok');
  });

  it('accepts a 60 Hz display capped at 60 fps', () => {
    const a = new AutoQuality(50, 2500, 0);
    a.arm(0);
    expect(run(a, 60, 5)).toBe('ok');
  });

  it('steps down when the median frame rate is low', () => {
    const a = new AutoQuality(50, 2500, 0);
    a.arm(0);
    expect(run(a, 35, 5)).toBe('down');
  });

  it('ignores hitches from tab switches (huge frame times)', () => {
    const a = new AutoQuality(50, 2500, 0);
    a.arm(0);
    expect(a.frame(10, 2)).toBeNull();
    expect(run(a, 90, 5, 10)).toBe('ok');
  });

  it('scales the drawn look and the destruction by tier', () => {
    const hi = settingsFor('high', 2), med = settingsFor('medium', 2), lo = settingsFor('low', 2);
    // Ink round the world's shapes and sun shafts are the first things Low gives up.
    expect([hi.ink, med.ink, lo.ink]).toEqual([2, 2, 1]);
    expect([hi.rays, med.rays, lo.rays]).toEqual([true, true, false]);
    // Fewer pooled tree pieces and less scenery on each lower tier, never none.
    expect(hi.shards).toBeGreaterThan(med.shards);
    expect(med.shards).toBeGreaterThan(lo.shards);
    expect(lo.shards).toBeGreaterThanOrEqual(100);
    expect(hi.scenery).toBeGreaterThan(lo.scenery);
    expect([hi.rubbleShadows, lo.rubbleShadows]).toEqual([true, false]);
    // With the webcam running the sun shafts go on every tier (the tracker shares the GPU).
    expect(settingsFor('high', 2, true).rays).toBe(false);
  });
});

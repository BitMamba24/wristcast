import { describe, expect, it } from 'vitest';
import { blendGrades, ease, MoodMixer, MOODS, MOOD_IDS, NEUTRAL, shakeAt, shakeFalloff } from '../src/game/reaction';

describe('shake falloff', () => {
  it('is full strength close to the source and zero at the reach and beyond', () => {
    expect(shakeFalloff(0, 70)).toBe(1);
    expect(shakeFalloff(10, 70)).toBe(1); // inside the inner fifth
    expect(shakeFalloff(70, 70)).toBe(0);
    expect(shakeFalloff(500, 70)).toBe(0);
  });

  it('falls monotonically with distance', () => {
    let last = 1;
    for (let d = 0; d <= 80; d += 2) {
      const v = shakeFalloff(d, 70);
      expect(v).toBeLessThanOrEqual(last + 1e-9);
      expect(v).toBeGreaterThanOrEqual(0);
      last = v;
    }
  });

  it('a bigger reach is felt further away', () => {
    expect(shakeFalloff(60, 200)).toBeGreaterThan(shakeFalloff(60, 70));
  });

  it('scales with the amount and never goes negative', () => {
    expect(shakeAt(0.8, 0, 50)).toBeCloseTo(0.8);
    expect(shakeAt(0.8, 35, 50)).toBeLessThan(0.8);
    expect(shakeAt(-1, 0, 50)).toBe(0);
    expect(shakeAt(1, 10, 0)).toBe(0);
  });
});

describe('grade blending', () => {
  it('no moods is the neutral grade', () => {
    expect(blendGrades({})).toEqual(NEUTRAL);
  });

  it('one mood at full weight is exactly that mood', () => {
    for (const id of MOOD_IDS) {
      const g = blendGrades({ [id]: 1 });
      const m = MOODS[id];
      for (let c = 0; c < 3; c++) expect(g.tint[c]).toBeCloseTo(m.tint[c]);
      expect(g.saturation).toBeCloseTo(m.saturation);
      expect(g.exposure).toBeCloseTo(m.exposure);
      expect(g.storm).toBeCloseTo(m.storm);
      expect(g.lens).toBeCloseTo(m.lens);
      if (m.storm > 0) for (let c = 0; c < 3; c++) expect(g.stormTint[c]).toBeCloseTo(m.stormTint[c]);
    }
  });

  it('half weight is halfway from neutral', () => {
    const g = blendGrades({ singularity: 0.5 });
    expect(g.saturation).toBeCloseTo(1 + (MOODS.singularity.saturation - 1) * 0.5);
    expect(g.exposure).toBeCloseTo(1 + (MOODS.singularity.exposure - 1) * 0.5);
    expect(g.lens).toBeCloseTo(0.5);
  });

  it('several moods at once share the picture and stay inside the range of the moods', () => {
    const all = Object.fromEntries(MOOD_IDS.map((id) => [id, 1]));
    const g = blendGrades(all);
    const range = (pick: (id: (typeof MOOD_IDS)[number]) => number) => {
      const v = MOOD_IDS.map(pick);
      return [Math.min(1, ...v), Math.max(1, ...v)];
    };
    const [sLo, sHi] = range((id) => MOODS[id].saturation);
    expect(g.saturation).toBeGreaterThanOrEqual(sLo - 1e-9);
    expect(g.saturation).toBeLessThanOrEqual(sHi + 1e-9);
    const [eLo, eHi] = range((id) => MOODS[id].exposure);
    expect(g.exposure).toBeGreaterThanOrEqual(eLo - 1e-9);
    expect(g.exposure).toBeLessThanOrEqual(eHi + 1e-9);
    for (let c = 0; c < 3; c++) {
      const [lo, hi] = range((id) => MOODS[id].tint[c]);
      expect(g.tint[c]).toBeGreaterThanOrEqual(lo - 1e-9);
      expect(g.tint[c]).toBeLessThanOrEqual(hi + 1e-9);
    }
    expect(g.storm).toBeLessThanOrEqual(1);
    expect(g.haze).toBeLessThanOrEqual(1);
    // Two equal moods: the plain average.
    const two = blendGrades({ meteor: 1, tornado: 1 });
    expect(two.saturation).toBeCloseTo((MOODS.meteor.saturation + MOODS.tornado.saturation) / 2);
  });

  it('weights outside 0..1 are clamped', () => {
    expect(blendGrades({ tornado: 7 })).toEqual(blendGrades({ tornado: 1 }));
    expect(blendGrades({ tornado: -3 })).toEqual(NEUTRAL);
  });

  it('the lens is not diluted by other moods: it belongs to one place', () => {
    expect(blendGrades({ singularity: 1, tornado: 1, meteor: 1 }).lens).toBeCloseTo(1);
  });
});

describe('mood mixer', () => {
  it('eases in while asked and back to nothing once nobody asks', () => {
    const m = new MoodMixer();
    let last = 0;
    for (let i = 0; i < 120; i++) {
      m.set('meteor', 1);
      m.update(1 / 60);
      const w = m.weights().meteor ?? 0;
      expect(w).toBeGreaterThanOrEqual(last);
      expect(w).toBeLessThanOrEqual(1);
      last = w;
    }
    expect(last).toBeGreaterThan(0.95);
    // One frame in: no jump.
    const fresh = new MoodMixer();
    fresh.set('meteor', 1);
    fresh.update(1 / 60);
    expect(fresh.total()).toBeLessThan(0.1);
    for (let i = 0; i < 600; i++) {
      m.update(1 / 60);
      const w = m.weights().meteor ?? 0;
      expect(w).toBeLessThanOrEqual(last);
      last = w;
    }
    expect(m.total()).toBe(0);
    expect(m.grade()).toEqual(NEUTRAL);
  });

  it('takes the strongest request in a frame and remembers where it is', () => {
    const m = new MoodMixer(1000, 1000);
    m.set('singularity', 0.3, { x: 1, y: 2, z: 3 });
    m.set('singularity', 0.9, { x: 4, y: 5, z: 6 });
    m.set('singularity', 0.5, { x: 7, y: 8, z: 9 });
    m.update(1);
    expect(m.weights().singularity).toBeCloseTo(0.9);
    expect(m.focus()).toEqual({ x: 4, y: 5, z: 6 });
  });

  it('moods without a lens give no focus; reset clears everything', () => {
    const m = new MoodMixer(1000, 1000);
    m.set('tornado', 1, { x: 1, y: 1, z: 1 });
    m.update(1);
    expect(m.focus()).toBeNull();
    m.reset();
    expect(m.total()).toBe(0);
  });

  it('is frame-rate independent', () => {
    const run = (fps: number) => {
      const m = new MoodMixer();
      for (let i = 0; i < fps / 2; i++) {
        m.set('tornado', 1);
        m.update(1 / fps);
      }
      return m.weights().tornado ?? 0;
    };
    expect(run(30)).toBeCloseTo(run(120), 2);
  });
});

describe('ease', () => {
  it('moves toward the target without overshooting, whatever the step', () => {
    expect(ease(0, 1, 0, 5)).toBe(0);
    expect(ease(0, 1, 1000, 5)).toBeCloseTo(1);
    expect(ease(0, 1, 0.1, 5)).toBeGreaterThan(0);
    expect(ease(0, 1, 0.1, 5)).toBeLessThan(1);
  });
});

import { describe, expect, it } from 'vitest';
import { classifyHand, GestureRecognizer, PushDetector } from '../src/tracking/gestures';
import { synthHand, POSES, type PoseName } from '../src/tracking/synth';

const poses = Object.keys(POSES) as PoseName[];

describe('classifyHand', () => {
  for (const pose of poses) {
    it(`recognizes "${pose}" across 40 random rotations, scales and noise`, () => {
      let correct = 0;
      const wrong: string[] = [];
      for (let seed = 1; seed <= 40; seed++) {
        const label = classifyHand(synthHand(pose, { seed, maxRotation: 0.6, noise: 0.02 })).label;
        if (label === pose) correct++;
        else wrong.push(label);
      }
      // Allow at most one miss in 40 noisy samples; misses must not be a different pose.
      expect(correct, `misses: ${wrong.join(',')}`).toBeGreaterThanOrEqual(39);
      for (const w of wrong) expect(w).toBe('unknown');
    });
  }

  it('is scale invariant (image-sized vs metre-sized input)', () => {
    const hand = synthHand('point', { seed: 3 });
    const big = hand.map((p) => ({ x: p.x * 40, y: p.y * 40, z: p.z * 40 }));
    expect(classifyHand(big).label).toBe('point');
  });

  it('never reads a fist as a pinch even though thumb and index are close', () => {
    for (let seed = 1; seed <= 30; seed++) {
      expect(classifyHand(synthHand('fist', { seed })).label).not.toBe('pinch');
    }
  });

  it('rejects wrong landmark counts', () => {
    expect(() => classifyHand([])).toThrow();
  });
});

describe('GestureRecognizer', () => {
  it('debounces: a single-frame flicker does not change the stable label', () => {
    const r = new GestureRecognizer({ confirmMs: 90 });
    let t = 0;
    for (let i = 0; i < 10; i++) r.update(synthHand('open', { seed: i }), (t += 33));
    expect(r.update(synthHand('open', { seed: 99 }), (t += 33)).label).toBe('open');
    // one stray fist frame
    expect(r.update(synthHand('fist', { seed: 5 }), (t += 33)).label).toBe('open');
    expect(r.update(synthHand('open', { seed: 6 }), (t += 33)).label).toBe('open');
    // a held fist switches after the confirm time
    let s = r.update(synthHand('fist', { seed: 7 }), (t += 33));
    for (let i = 0; i < 4; i++) s = r.update(synthHand('fist', { seed: 8 + i }), (t += 33));
    expect(s.label).toBe('fist');
  });

  it('keeps the pinch through jitter around the enter threshold (hysteresis)', () => {
    const r = new GestureRecognizer({ confirmMs: 60 });
    let t = 0;
    let s;
    for (let i = 0; i < 6; i++) s = r.update(synthHand('pinch', { seed: i, noise: 0.01 }), (t += 33));
    expect(s!.label).toBe('pinch');
    // Open the pinch slightly: tips 0.3 palm apart (above enter 0.25, below exit 0.4).
    const loose = synthHand('pinch', { seed: 2, noise: 0 });
    const palm = Math.hypot(loose[9].x - loose[0].x, loose[9].y - loose[0].y, loose[9].z - loose[0].z);
    const dir = { x: loose[4].x - loose[8].x, y: loose[4].y - loose[8].y, z: loose[4].z - loose[8].z };
    const d = Math.hypot(dir.x, dir.y, dir.z) || 1;
    const k = (0.3 * palm) / d;
    loose[4] = { x: loose[8].x + dir.x * k, y: loose[8].y + dir.y * k, z: loose[8].z + dir.z * k };
    for (let i = 0; i < 5; i++) s = r.update(loose, (t += 33));
    expect(s!.label).toBe('pinch');
  });

  it('holds the last label for the grace period, then reports no hand', () => {
    const r = new GestureRecognizer({ confirmMs: 60, lostGraceMs: 300 });
    let t = 0;
    for (let i = 0; i < 6; i++) r.update(synthHand('point', { seed: i }), (t += 33));
    let s = r.update(null, (t += 100));
    expect(s.label).toBe('point');
    expect(s.lost).toBe(true);
    s = r.update(null, (t += 300));
    expect(s.label).toBe('none');
    expect(s.lost).toBe(false);
  });

  it('reports dwell time for spell selection', () => {
    const r = new GestureRecognizer({ confirmMs: 60 });
    let t = 0;
    let s;
    for (let i = 0; i < 20; i++) s = r.update(synthHand('two', { seed: i }), (t += 33));
    expect(s!.label).toBe('two');
    expect(s!.heldMs).toBeGreaterThan(450);
  });
});

describe('PushDetector', () => {
  it('fires when the open palm grows fast, not when it drifts slowly', () => {
    const p = new PushDetector(220, 1.18, 600);
    let t = 0;
    let fired = false;
    // slow drift: +1% per frame
    let s = 0.1;
    for (let i = 0; i < 30; i++) fired ||= p.update(true, (s *= 1.01), (t += 33));
    expect(fired).toBe(false);
    // fast push: +8% per frame
    for (let i = 0; i < 6; i++) fired ||= p.update(true, (s *= 1.08), (t += 33));
    expect(fired).toBe(true);
  });

  it('ignores growth while the hand is not open', () => {
    const p = new PushDetector();
    let t = 0;
    let s = 0.1;
    let fired = false;
    for (let i = 0; i < 10; i++) fired ||= p.update(false, (s *= 1.1), (t += 33));
    expect(fired).toBe(false);
  });
});

import { describe, expect, it } from 'vitest';
import { Vector2 } from 'three';
import { HAND_NEUTRAL, handAimNdc } from '../src/game/aim';
import { SkyRendSwipe, type SkyRendStroke } from '../src/tracking/skyRendSwipe';

function hand() {
  const swipe = new SkyRendSwipe();
  const casts: SkyRendStroke[] = [];
  let time = 0;
  const sample = (x: number, y: number, palm = 0.18, pose: 'point' | 'open' = 'open') => {
    time += 25;
    const stroke = swipe.update(pose, new Vector2(x, y), palm, time, 1);
    if (stroke) casts.push(stroke);
  };
  return { swipe, casts, sample };
}

describe('Sky Rend hand stroke', () => {
  it.each([[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, 1], [1, -1], [-1, -1]])(
    'waits for the end of a pointing swipe in direction (%i, %i) and fires just once', (dx, dy) => {
      const { casts, sample, swipe } = hand();
      for (let i = 0; i <= 20; i++) sample(dx * i / 30, dy * i / 30, 0.18, 'point');
      expect(casts).toHaveLength(0);
      expect(swipe.preview).not.toBeNull();
      for (let i = 0; i < 40; i++) sample(dx * 2 / 3, dy * 2 / 3, 0.18, 'point');
      expect(casts).toHaveLength(1);
      expect(casts[0].start.toArray()).toEqual([dx * 0, dy * 0]);
      expect(casts[0].end.toArray()).toEqual([dx * 2 / 3, dy * 2 / 3]);
      expect(swipe.preview).toBeNull();
    },
  );

  it('ignores jitter, a depth push with slight sideways motion, and slow drift', () => {
    const { swipe, casts, sample } = hand();
    for (let i = 0; i < 100; i++) sample(0.013 * Math.sin(i), 0.01 * Math.cos(i));
    for (let i = 0; i <= 15; i++) sample(0.26 * i / 15, 0, 0.18 + i * 0.012);
    for (let i = 0; i < 16; i++) sample(0.26, 0, 0.36);
    swipe.reset();
    for (let i = 0; i < 100; i++) sample(i * 0.006, 0);
    for (let i = 0; i < 16; i++) sample(0.60, 0);
    expect(casts).toHaveLength(0);
  });

  it('cancels a stroke across a missing hand, a camera stall or a selection gesture change', () => {
    for (const kind of ['lost', 'stall', 'pose']) {
      const { swipe, casts, sample } = hand();
      for (let i = 0; i < 10; i++) sample(i / 30, 0);
      expect(swipe.preview).not.toBeNull();
      if (kind === 'lost') swipe.reset();
      if (kind === 'stall') swipe.expire(1000);
      for (let i = 0; i < 20; i++) sample(0.6, 0.6, 0.18, kind === 'pose' ? 'point' : 'open');
      expect(casts).toHaveLength(0);
      expect(swipe.preview).toBeNull();
    }
  });

  it.each([[4/3, 16/9], [16/9, 4/3], [4/3, 375/812], [16/9, 375/812]])(
    'a mirrored 45 degree camera stroke stays 45 degrees (camera %f, viewport %f)', (videoAspect, screenAspect) => {
      const points = (x: number, y: number) => Array.from({ length: 21 }, () => ({ x, y, z: 0 }));
      const start = handAimNdc(points(HAND_NEUTRAL.x, HAND_NEUTRAL.y), videoAspect / screenAspect);
      const end = handAimNdc(points(HAND_NEUTRAL.x - 0.085 / videoAspect, HAND_NEUTRAL.y - 0.085), videoAspect / screenAspect);
      expect(start).toEqual({ x: 0, y: 0 });
      expect(end.x).toBeGreaterThan(start.x);
      expect((end.x - start.x) * screenAspect).toBeCloseTo(end.y - start.y, 6);
    },
  );
});

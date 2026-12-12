import { describe, expect, it } from 'vitest';
import { Levitation } from '../src/game/levitate';
import { STAR_COOLDOWN } from '../src/game/spells/star';
import {
  crossed, frontRadius, frontSpeed, pushAloft, pushCastable, pushFalloff, pushHolds, PushHover, pushRadius, pushRingRadius, pushShare, pushSpares, pushThrow, pushTravel, reached, releasePhase, Sweep,
  PUSH_CLIP, PUSH_COOLDOWN, PUSH_DESCEND, PUSH_DRIFT, PUSH_LOFTED, PUSH_MIN_CHARGE, PUSH_RISE, PUSH_STILL, PUSH_TOP, PUSH_WATCH, type PushThrow,
} from '../src/game/spells/pushWave';

const DT = 1 / 60;

describe('Almighty Push: the charge', () => {
  it('needs about a third of a charge', () => {
    expect(PUSH_MIN_CHARGE).toBeGreaterThanOrEqual(0.3);
    expect(PUSH_MIN_CHARGE).toBeLessThanOrEqual(0.4);
    expect(pushCastable(0)).toBe(false);
    // What a quick mouse click sends (the game floors it at 0.3) is refused.
    expect(pushCastable(0.3)).toBe(false);
    expect(pushCastable(PUSH_MIN_CHARGE)).toBe(true);
    expect(pushCastable(1)).toBe(true);
  });

  it('reaches 60 m at the smallest push and 120 m at a full charge, growing in between', () => {
    expect(pushRadius(PUSH_MIN_CHARGE)).toBeCloseTo(60, 6);
    expect(pushRadius(1)).toBeCloseTo(120, 6);
    let last = 0;
    for (let p = PUSH_MIN_CHARGE; p <= 1.0001; p += 0.05) {
      const r = pushRadius(p);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    // Out of range in, in range out.
    expect(pushRadius(-1)).toBe(60);
    expect(pushRadius(7)).toBe(120);
    expect(pushShare(PUSH_MIN_CHARGE)).toBe(0);
    expect(pushShare(1)).toBe(1);
  });

  it('crosses its ground in 1.5 to 2.5 seconds', () => {
    expect(pushTravel(PUSH_MIN_CHARGE)).toBeCloseTo(1.5, 6);
    expect(pushTravel(1)).toBeCloseTo(2.5, 6);
  });

  it('draws a ring that grows with the charge and never jumps', () => {
    let last = pushRingRadius(0);
    expect(last).toBeGreaterThan(5);
    for (let l = 0.005; l <= 1; l += 0.005) {
      const r = pushRingRadius(l);
      expect(r).toBeGreaterThanOrEqual(last - 1e-9);
      expect(r - last).toBeLessThan(2.2);
      last = r;
    }
    // From the minimum on, the ring is the reach of the wave.
    for (const l of [PUSH_MIN_CHARGE, 0.5, 0.8, 1]) expect(pushRingRadius(l)).toBeCloseTo(pushRadius(l), 6);
  });

  it('rests long after a cast, longer than the Spirit Bomb', () => {
    expect(PUSH_COOLDOWN).toBeGreaterThanOrEqual(25);
    expect(PUSH_COOLDOWN).toBeLessThanOrEqual(30);
    expect(PUSH_COOLDOWN).toBeGreaterThan(STAR_COOLDOWN);
  });
});

describe('Almighty Push: the front', () => {
  it('starts at the centre, never goes back and stops exactly at the edge', () => {
    for (const power of [PUSH_MIN_CHARGE, 0.7, 1]) {
      const R = pushRadius(power), T = pushTravel(power);
      expect(frontRadius(0, R, T)).toBe(0);
      expect(frontRadius(-1, R, T)).toBe(0);
      let last = 0;
      for (let t = 0; t <= T + 1; t += DT) {
        const r = frontRadius(t, R, T);
        expect(r).toBeGreaterThanOrEqual(last);
        expect(r).toBeLessThanOrEqual(R + 1e-9);
        last = r;
      }
      expect(frontRadius(T, R, T)).toBeCloseTo(R, 6);
      expect(frontRadius(T + 9, R, T)).toBeCloseTo(R, 6);
    }
  });

  it('is a front in time: it takes many frames to cross, and no frame takes more than a few metres', () => {
    const R = pushRadius(1), T = pushTravel(1);
    let frames = 0, biggest = 0, last = 0;
    for (let t = DT; t <= T + 1e-9; t += DT) {
      const r = frontRadius(t, R, T);
      biggest = Math.max(biggest, r - last);
      last = r;
      frames++;
    }
    expect(frames).toBeGreaterThan(100);
    expect(biggest).toBeLessThan(2); // under 120 m/s
    // Fast at first, slow at the end.
    expect(frontSpeed(0, R, T)).toBeGreaterThan(60);
    expect(frontSpeed(T * 0.9, R, T)).toBeLessThan(frontSpeed(T * 0.1, R, T) * 0.4);
    expect(frontSpeed(T + 1, R, T)).toBe(0);
  });

  it('matches its own speed (the speed is the slope of the radius)', () => {
    const R = 100, T = 2;
    for (const t of [0.1, 0.5, 1, 1.7]) {
      const slope = (frontRadius(t + 1e-4, R, T) - frontRadius(t - 1e-4, R, T)) / 2e-4;
      expect(frontSpeed(t, R, T)).toBeCloseTo(slope, 2);
    }
  });

  it('knows what the front has reached at a given moment', () => {
    const R = pushRadius(1), T = pushTravel(1);
    // The starting village is reached early, the far edge only at the end.
    expect(reached(20, 0.05, R, T)).toBe(false);
    expect(reached(20, 0.5, R, T)).toBe(true);
    expect(reached(110, 0.5, R, T)).toBe(false);
    expect(reached(110, T, R, T)).toBe(true);
    // Beyond the edge: never.
    expect(reached(R + 0.5, T + 60, R, T)).toBe(false);
    // Under the caster: at once.
    expect(reached(0, 0, R, T)).toBe(true);
  });

  it('counts a crossing once', () => {
    const R = 90, T = 2;
    for (const dist of [0, 3, 40, 89.9, 90]) {
      let n = 0, prev = -1;
      for (let t = 0; t <= T + 0.5; t += DT) {
        const now = frontRadius(t, R, T);
        if (crossed(dist, prev, now)) n++;
        prev = now;
      }
      expect(n).toBe(1);
    }
    let n = 0, prev = -1;
    for (let t = 0; t <= T + 0.5; t += DT) {
      const now = frontRadius(t, R, T);
      if (crossed(90.5, prev, now)) n++;
      prev = now;
    }
    expect(n).toBe(0);
  });

  it('hurts most under the caster and half as much at the edge', () => {
    expect(pushFalloff(0, 100)).toBe(1);
    expect(pushFalloff(100, 100)).toBeCloseTo(0.5, 6);
    expect(pushFalloff(100.1, 100)).toBe(0);
    expect(pushFalloff(50, 100)).toBeCloseTo(0.75, 6);
  });
});

describe('Almighty Push: the sweep', () => {
  // 1,600 blocks scattered over the valley, as the game has.
  const blocks = Array.from({ length: 1600 }, (_, i) => ({ id: i, d: ((i * 7919) % 1600) * 0.11 }));

  it('hands out each block once, nearest first, and never before the front is there', () => {
    const R = pushRadius(1), T = pushTravel(1);
    const sweep = new Sweep<{ id: number; d: number }>();
    sweep.load(blocks, (b) => b.d, R);
    const inside = blocks.filter((b) => b.d <= R).length;
    expect(sweep.size).toBe(inside);
    const seen = new Set<number>();
    let lastD = -1, most = 0, frames = 0;
    for (let t = 0; t <= T + 0.2; t += DT) {
      const front = frontRadius(t, R, T);
      const n = sweep.take(front, (b, d) => {
        expect(seen.has(b.id)).toBe(false);
        seen.add(b.id);
        expect(d).toBe(b.d);
        expect(d).toBeLessThanOrEqual(front);
        expect(d).toBeGreaterThanOrEqual(lastD);
        lastD = d;
      });
      most = Math.max(most, n);
      if (n) frames++;
    }
    expect(seen.size).toBe(inside);
    expect(sweep.left).toBe(0);
    // The wreck travels with the front: spread over many frames, a small share in any one.
    expect(frames).toBeGreaterThan(60);
    expect(most).toBeLessThan(inside * 0.05);
    // Nothing beyond the edge is touched.
    for (const b of blocks) if (b.d > R) expect(seen.has(b.id)).toBe(false);
  });

  it('can be held to a number of blocks per frame, and catches up later', () => {
    const sweep = new Sweep<{ id: number; d: number }>();
    sweep.load(blocks, (b) => b.d, 50);
    const total = sweep.size;
    expect(sweep.take(50, () => {}, 40)).toBe(40);
    expect(sweep.left).toBe(total - 40);
    let n = 40;
    while (sweep.left) n += sweep.take(50, () => {}, 40);
    expect(n).toBe(total);
  });

  it('is empty again after a clear', () => {
    const sweep = new Sweep<{ id: number; d: number }>();
    sweep.load(blocks, (b) => b.d, 50);
    sweep.clear();
    expect(sweep.size).toBe(0);
    expect(sweep.take(1e9, () => {})).toBe(0);
  });
});

describe('Almighty Push: the throw', () => {
  const into: PushThrow = { out: 0, up: 0, air: 0, lofted: false };
  const rnd = (i: number) => ((i * 9301 + 49297) % 233280) / 233280;

  it('lands the wreck near the rim, behind the front, never short of where it stood', () => {
    for (const power of [PUSH_MIN_CHARGE, 1]) {
      const R = pushRadius(power), T = pushTravel(power);
      let far = 0, near = 0, n = 0;
      for (let i = 0; i < 1500; i++) {
        const dist = rnd(i) * R, u = rnd(i + 7), v = PUSH_LOFTED + rnd(i + 13) * (1 - PUSH_LOFTED);
        // The moment the front reaches it.
        let t = 0;
        while (frontRadius(t, R, T) < dist) t += DT;
        const th = pushThrow(dist, t, R, T, u, v, into);
        expect(th.lofted).toBe(false);
        expect(th.up).toBeGreaterThan(5);
        expect(th.out).toBeGreaterThanOrEqual(PUSH_DRIFT);
        const land = dist + th.out * th.air;
        expect(land).toBeGreaterThan(dist);
        // It comes down behind the front, or a few metres past where the front has stopped.
        expect(land).toBeLessThanOrEqual(frontRadius(t + th.air, R, T) + PUSH_DRIFT * th.air + 1e-6);
        expect(land).toBeLessThanOrEqual(R * 1.08 + PUSH_DRIFT * th.air + 1e-6);
        // It is in the air while the front moves: the wreck is seen travelling, not placed.
        expect(th.air).toBeGreaterThan(1);
        n++;
        if (land > R * 0.8) far++;
        if (land < R * 0.5) near++;
      }
      // A ring at the edge: most of it lands in the outer fifth, little of it in the inner half.
      expect(far / n).toBeGreaterThan(0.7);
      expect(near / n).toBeLessThan(0.12);
    }
  });

  it('throws a few high, to come down inside the circle after the wave has gone', () => {
    const R = pushRadius(1), T = pushTravel(1);
    for (let i = 0; i < 500; i++) {
      const dist = rnd(i) * R * 0.9, u = rnd(i + 3);
      let t = 0;
      while (frontRadius(t, R, T) < dist) t += DT;
      const th = pushThrow(dist, t, R, T, u, PUSH_LOFTED * rnd(i + 5), into);
      expect(th.lofted).toBe(true);
      expect(th.air).toBeGreaterThan(3.4);
      expect(dist + th.out * th.air).toBeLessThanOrEqual(R + PUSH_DRIFT * th.air);
      // Still in the air when the wave has stopped.
      expect(t + th.air).toBeGreaterThan(T);
    }
    // Thrown half way through the wave, the last of them land well after it has stopped.
    expect(T * 0.5 + pushThrow(40, T * 0.5, R, T, 1, 0, into).air).toBeGreaterThan(T + 2);
    expect(PUSH_LOFTED).toBeGreaterThan(0.05);
    expect(PUSH_LOFTED).toBeLessThan(0.3);
  });

  it('leaves a building standing when the wave only clips it', () => {
    expect(pushSpares(0, 40)).toBe(true);
    expect(pushSpares(5, 40)).toBe(true);
    expect(pushSpares(Math.ceil(40 * PUSH_CLIP), 40)).toBe(false);
    expect(pushSpares(40, 40)).toBe(false);
    expect(pushSpares(0, 0)).toBe(false);
  });
});

describe('Almighty Push: the order of the release', () => {
  it('is still, then the wave, then watching, then over', () => {
    for (const power of [PUSH_MIN_CHARGE, 1]) {
      const T = pushTravel(power);
      expect(releasePhase(0, power)).toBe('still');
      expect(releasePhase(PUSH_STILL - 0.01, power)).toBe('still');
      expect(releasePhase(PUSH_STILL + 0.01, power)).toBe('wave');
      expect(releasePhase(PUSH_STILL + T - 0.01, power)).toBe('wave');
      expect(releasePhase(PUSH_STILL + T + 0.01, power)).toBe('watch');
      expect(releasePhase(PUSH_STILL + T + PUSH_WATCH + 0.01, power)).toBe('settle');
      expect(pushAloft(power)).toBeCloseTo(PUSH_STILL + T + PUSH_WATCH, 6);
    }
    // A held breath, not a pause: between a quarter and three quarters of a second.
    // A held breath, not a pause: the silence before the largest hits is 0.15 to 0.3 s.
    expect(PUSH_STILL).toBeGreaterThanOrEqual(0.15);
    expect(PUSH_STILL).toBeLessThanOrEqual(0.4);
    expect(PUSH_WATCH).toBeGreaterThan(1);
  });
});

/** The part of Player.hover that matters here: a base, a height, and no owner. */
class Body {
  h: number | null = null;
  base = 0;
  y = 0;
  /** Times the body was put back on the ground. */
  setDowns = 0;
  hover = (height: number | null) => {
    if (height !== null && height > 0) {
      if (this.h === null) this.base = this.y;
      this.h = height;
    } else if (this.h !== null) {
      this.h = null;
      this.y = this.base;
      this.setDowns++;
    }
  };
  /** The player's own step: carried, it sits at base + height. */
  step() {
    if (this.h !== null) this.y = this.base + this.h;
  }
  get hovering() {
    return this.h !== null;
  }
}

/** The Spirit Bomb's way of holding the caster (star.ts): its own Levitation, hover while up, hover(null) once down. */
class Star {
  lev = new Levitation();
  update(dt: number, hold: boolean, body: Body) {
    const was = this.lev.active;
    const h = this.lev.update(dt, hold);
    if (this.lev.active) body.hover(h);
    else if (was) body.hover(null);
  }
}

describe('Almighty Push: the caster\'s height', () => {
  it('rises 30 to 45 m, higher than the Spirit Bomb, smoothly', () => {
    expect(PUSH_TOP).toBeGreaterThanOrEqual(30);
    expect(PUSH_TOP).toBeLessThanOrEqual(45);
    expect(PUSH_TOP).toBeGreaterThan(new Levitation().top);
    const body = new Body(), push = new PushHover();
    let last = 0;
    for (let t = 0; t < PUSH_RISE + 1; t += DT) {
      push.update(DT, true, body.hovering, false, body.hover);
      body.step();
      expect(body.y - last).toBeLessThan(0.5); // under 30 m/s
      expect(body.y - last).toBeGreaterThan(-0.02); // only the bob ever goes down
      last = body.y;
    }
    expect(body.y).toBeGreaterThan(PUSH_TOP - 0.5);
    expect(body.y).toBeLessThan(PUSH_TOP + 0.5);
    expect(push.mine).toBe(true);
  });

  it('is most of the way up by the time the smallest push can leave', () => {
    const body = new Body(), push = new PushHover();
    // The shortest charge that casts, then the stillness.
    const seconds = PUSH_MIN_CHARGE * 3.2 + PUSH_STILL;
    for (let t = 0; t < seconds; t += DT) push.update(DT, true, body.hovering, false, body.hover);
    expect(push.height).toBeGreaterThan(PUSH_TOP * 0.6);
  });

  it('comes down without a fall and sets the caster down once', () => {
    const body = new Body(), push = new PushHover();
    body.y = 3; // standing on a rise
    for (let t = 0; t < 4; t += DT) {
      push.update(DT, true, body.hovering, false, body.hover);
      body.step();
    }
    let last = body.y, steepest = 0;
    for (let t = 0; t < PUSH_DESCEND + 0.2; t += DT) {
      push.update(DT, false, body.hovering, false, body.hover);
      body.step();
      steepest = Math.max(steepest, last - body.y);
      last = body.y;
    }
    expect(steepest).toBeLessThan(0.5);
    expect(body.hovering).toBe(false);
    expect(body.y).toBe(3);
    expect(body.setDowns).toBe(1);
    expect(push.mine).toBe(false);
    // Left alone on the ground, it does not touch the caster again.
    for (let t = 0; t < 1; t += DT) push.update(DT, false, body.hovering, false, body.hover);
    expect(body.setDowns).toBe(1);
  });

  it('does not begin while the Spirit Bomb has the caster in the air, and never drops them', () => {
    const body = new Body(), star = new Star(), push = new PushHover();
    // The star is gathered and thrown: the caster is 16 m up.
    for (let t = 0; t < 4; t += DT) {
      star.update(DT, true, body);
      push.update(DT, false, body.hovering, false, body.hover);
      body.step();
    }
    expect(body.y).toBeGreaterThan(14);
    expect(push.blocked).toBe(true);
    // The player holds Push now (the game runs the star's update first, then Push's).
    const before = body.y;
    for (let t = 0; t < 1; t += DT) {
      star.update(DT, true, body);
      push.update(DT, true, body.hovering, false, body.hover);
      body.step();
      expect(push.mine).toBe(false);
      expect(push.height).toBe(0);
      expect(Math.abs(body.y - before)).toBeLessThan(0.6); // the star's own bob, nothing else
    }
    expect(body.setDowns).toBe(0);
    // The star lets go: the caster floats down on the star's curve, with Push still held.
    let last = body.y;
    for (let t = 0; t < 1.5 + 2 * DT; t += DT) {
      star.update(DT, false, body);
      push.update(DT, true, body.hovering, false, body.hover);
      // Whatever Push did this frame, the height is the star's until the star is down.
      if (star.lev.active) expect(push.mine).toBe(false);
      body.step();
      expect(last - body.y).toBeLessThan(0.5);
      last = body.y;
    }
    expect(star.lev.active).toBe(false);
    // Down, set down exactly once (by the star), and only now does Push take the caster up.
    expect(body.setDowns).toBe(1);
    for (let t = 0; t < 0.5; t += DT) {
      star.update(DT, false, body);
      push.update(DT, true, body.hovering, false, body.hover);
      body.step();
    }
    expect(push.blocked).toBe(false);
    expect(push.mine).toBe(true);
    expect(body.y).toBeGreaterThan(0.1);
    expect(body.setDowns).toBe(1);
  });

  it('keeps the caster when the Spirit Bomb is begun under it, and the star cannot drop them', () => {
    const body = new Body(), star = new Star(), push = new PushHover();
    for (let t = 0; t < 4; t += DT) {
      star.update(DT, false, body);
      push.update(DT, true, body.hovering, false, body.hover);
      body.step();
    }
    const top = body.y;
    expect(top).toBeGreaterThan(PUSH_TOP - 1);
    // The star is charged and let go again while Push holds the caster: Push's height stands.
    for (let t = 0; t < 1; t += DT) {
      star.update(DT, true, body);
      push.update(DT, true, body.hovering, false, body.hover);
      body.step();
      expect(Math.abs(body.y - top)).toBeLessThan(0.7);
    }
    for (let t = 0; t < 2; t += DT) {
      star.update(DT, false, body);
      push.update(DT, true, body.hovering, false, body.hover);
      body.step();
      expect(Math.abs(body.y - top)).toBeLessThan(0.7);
      expect(body.hovering).toBe(true);
    }
  });

  it('lets go at once when the caster falls', () => {
    const body = new Body(), push = new PushHover();
    for (let t = 0; t < 2; t += DT) push.update(DT, true, body.hovering, false, body.hover);
    expect(push.mine).toBe(true);
    push.update(DT, true, false, true, body.hover);
    expect(push.mine).toBe(false);
    expect(push.height).toBe(0);
    expect(push.blocked).toBe(false);
  });

  it('holds the caster up from the gathering to the end of the watching, then lets them down', () => {
    expect(pushHolds('idle', false)).toBe(false);
    expect(pushHolds('gather', false)).toBe(true);
    for (const phase of ['still', 'wave', 'watch'] as const) expect(pushHolds(phase, false)).toBe(true);
    expect(pushHolds('settle', false)).toBe(false);
  });

  it('does not lift a caster again who died while the wave was going out', () => {
    for (const phase of ['still', 'wave', 'watch', 'settle', 'idle'] as const) expect(pushHolds(phase, true)).toBe(false);
    // Fallen in the wave, back on their feet while it still runs: they stay on the ground.
    const body = new Body(), push = new PushHover();
    for (let t = 0; t < 3; t += DT) {
      push.update(DT, pushHolds('gather', false), body.hovering, false, body.hover);
      body.step();
    }
    expect(body.y).toBeGreaterThan(30);
    push.update(DT, pushHolds('wave', true), body.hovering, true, body.hover);
    body.hover(null);
    for (let t = 0; t < 4; t += DT) {
      push.update(DT, pushHolds(t < 2 ? 'wave' : 'watch', true), body.hovering, false, body.hover);
      body.step();
      expect(body.hovering).toBe(false);
      expect(body.y).toBe(0);
      expect(push.mine).toBe(false);
    }
  });

  it('is on the ground again after a reset', () => {
    const push = new PushHover(), body = new Body();
    for (let t = 0; t < 2; t += DT) push.update(DT, true, body.hovering, false, body.hover);
    push.reset();
    expect(push.mine).toBe(false);
    expect(push.height).toBe(0);
  });
});

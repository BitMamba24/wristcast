import { describe, expect, it } from 'vitest';
import { HitStop, ImpactFrame, ZoomPunch } from '../src/game/juice';

describe('hit-stop', () => {
  /** Runs `seconds` at `fps` and returns how much world time went by. */
  const run = (h: HitStop, seconds: number, fps = 120) => {
    let world = 0;
    for (let i = 0; i < Math.round(seconds * fps); i++) world += h.step(1 / fps);
    return world;
  };

  it('does nothing until triggered', () => {
    const h = new HitStop();
    expect(h.step(1 / 60)).toBeCloseTo(1 / 60);
    expect(h.frozen).toBe(false);
  });

  it('freezes the world for 60 to 120 ms by strength, whatever the frame rate', () => {
    for (const fps of [30, 60, 120, 144]) {
      for (const [strength, ms] of [[0, 60], [0.5, 90], [1, 120]] as const) {
        const h = new HitStop();
        expect(h.trigger(strength)).toBe(true);
        expect(h.frozen).toBe(true);
        const world = run(h, 1, fps);
        expect(1 - world, `${fps} fps, strength ${strength}`).toBeCloseTo(ms / 1000, 3);
        expect(h.frozen).toBe(false);
      }
    }
  });

  it('gives back the rest of the frame in which the freeze ends', () => {
    const h = new HitStop();
    h.trigger(0);
    expect(h.step(0.05)).toBe(0);
    expect(h.step(0.05)).toBeCloseTo(0.04, 6);
    expect(h.step(0.05)).toBeCloseTo(0.05, 6);
  });

  it('never stacks, and refuses a new freeze during the cooldown', () => {
    const h = new HitStop();
    expect(h.trigger(1)).toBe(true);
    expect(h.trigger(1)).toBe(false);
    run(h, 0.2);
    expect(h.trigger(1)).toBe(false);
    run(h, 0.4);
    expect(h.trigger(1)).toBe(true);
    expect(h.count).toBe(2);
  });

  it('a hit on every frame (a beam, a tornado) cannot hold the game still', () => {
    const h = new HitStop();
    let world = 0;
    for (let i = 0; i < 600; i++) {
      h.trigger(1);
      world += h.step(1 / 120);
    }
    // Five seconds of constant hits: at most a quarter of the time is frozen.
    expect(world).toBeGreaterThan(5 * 0.75);
  });

  it('stays within its limits for any strength, and survives odd frame times', () => {
    const h = new HitStop();
    h.trigger(99);
    expect(1 - run(h, 1)).toBeCloseTo(0.12, 3);
    expect(h.step(0)).toBe(0);
    expect(h.step(-1)).toBe(0);
    expect(h.step(NaN)).toBe(0);
  });

  it('reset ends a freeze at once', () => {
    const h = new HitStop();
    h.trigger(1);
    h.reset();
    expect(h.step(0.01)).toBeCloseTo(0.01);
    expect(h.trigger(1)).toBe(true);
  });
});

describe('impact frame', () => {
  it('is off until triggered', () => {
    expect(new ImpactFrame().step(1 / 60)).toEqual({ amount: 0, inverted: false });
  });

  it('shows white-on-black, then black-on-white, then nothing: under a tenth of a second in all', () => {
    const f = new ImpactFrame();
    f.trigger();
    const seen: string[] = [];
    let on = 0;
    for (let i = 0; i < 60; i++) {
      const l = f.step(1 / 240);
      if (l.amount > 0) on += 1 / 240;
      const tag = l.amount === 0 ? 'off' : l.inverted ? 'inv' : 'plain';
      if (seen[seen.length - 1] !== tag) seen.push(tag);
    }
    expect(seen).toEqual(['inv', 'plain', 'off']);
    expect(on).toBeGreaterThan(0.06);
    expect(on).toBeLessThan(0.1);
  });

  it('lasts one or two frames of each at 60 frames a second', () => {
    const f = new ImpactFrame();
    f.trigger();
    const looks = Array.from({ length: 8 }, () => f.step(1 / 60));
    const inv = looks.filter((l) => l.amount > 0 && l.inverted).length;
    const plain = looks.filter((l) => l.amount > 0 && !l.inverted).length;
    expect(inv).toBeGreaterThanOrEqual(1);
    expect(inv).toBeLessThanOrEqual(3);
    expect(plain).toBeGreaterThanOrEqual(1);
    expect(plain).toBeLessThanOrEqual(3);
    expect(looks[7].amount).toBe(0);
  });

  it('does not strobe: a second trigger inside the cooldown is refused', () => {
    const f = new ImpactFrame();
    expect(f.trigger()).toBe(true);
    for (let i = 0; i < 12; i++) f.step(1 / 60);
    expect(f.trigger()).toBe(false);
    for (let i = 0; i < 30; i++) f.step(1 / 60);
    expect(f.trigger()).toBe(true);
    expect(f.count).toBe(2);
  });

  it('can be held on for a screenshot, and let go', () => {
    const f = new ImpactFrame();
    f.hold = true;
    f.trigger();
    for (let i = 0; i < 120; i++) expect(f.step(1 / 60)).toEqual({ amount: 1, inverted: true });
    f.hold = false;
    for (let i = 0; i < 12; i++) f.step(1 / 60);
    expect(f.step(1 / 60).amount).toBe(0);
  });
});

describe('zoom punch', () => {
  it('snaps the view in, swings a little wide, and settles back to nothing', () => {
    const z = new ZoomPunch();
    expect(z.step(1 / 60)).toBe(0);
    z.kick(1, 9);
    let min = 0, max = 0, last = 0;
    for (let i = 0; i < 600; i++) {
      last = z.step(1 / 120);
      min = Math.min(min, last);
      max = Math.max(max, last);
    }
    expect(min).toBeLessThan(-6);
    expect(min).toBeGreaterThanOrEqual(-9.001);
    expect(max).toBeGreaterThan(0.5);
    expect(max).toBeLessThan(4);
    expect(last).toBe(0);
  });

  it('holds the punch for a moment, so one slow frame cannot skip it', () => {
    const z = new ZoomPunch();
    z.kick(1, 10);
    expect(z.step(0.1)).toBeCloseTo(-10, 5);
    expect(z.step(0.016)).toBeLessThan(-8);
  });

  it('scales with the amount and never kicks past the hardest punch', () => {
    const a = new ZoomPunch();
    a.kick(0.5, 8);
    expect(a.step(1e-6)).toBeCloseTo(-4, 2);
    a.kick(1, 8);
    a.kick(0.2, 8);
    expect(a.step(1e-6)).toBeCloseTo(-8, 2);
  });
});

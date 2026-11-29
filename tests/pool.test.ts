import { describe, expect, it } from 'vitest';
import { SlotPool } from '../src/game/pool';

describe('slot pool (broken trees, rubble)', () => {
  it('hands out free slots first and counts them', () => {
    const p = new SlotPool(4);
    const got = [p.acquire(5), p.acquire(5), p.acquire(5)].map((g) => g!.index);
    expect(new Set(got).size).toBe(3);
    expect(p.active).toBe(3);
    expect(got.every((i) => p.isActive(i))).toBe(true);
  });

  it('takes over the oldest slot when full, and never grows', () => {
    const p = new SlotPool(3);
    const a = p.acquire(10)!.index;
    p.step(1);
    const b = p.acquire(10)!.index;
    p.step(1);
    const c = p.acquire(10)!.index;
    p.step(1);
    const d = p.acquire(10)!;
    expect(d).toEqual({ index: a, recycled: true });
    expect(p.active).toBe(3);
    // The next oldest goes next.
    expect(p.acquire(10)!.index).toBe(b);
    expect(p.acquire(10)!.index).toBe(c);
    expect(p.active).toBe(3);
  });

  it('several taken in the same tick recycle in order, not the same slot twice', () => {
    const p = new SlotPool(2);
    p.acquire(10);
    p.acquire(10);
    const x = p.acquire(10)!.index;
    const y = p.acquire(10)!.index;
    expect(x).not.toBe(y);
  });

  it('frees a slot when its time runs out, and reuses it', () => {
    const p = new SlotPool(2);
    const a = p.acquire(1)!.index;
    const b = p.acquire(3)!.index;
    expect(p.step(0.5)).toEqual([]);
    expect(p.left(a)).toBeCloseTo(0.5);
    expect(p.step(0.6)).toEqual([a]);
    expect(p.isActive(a)).toBe(false);
    expect(p.active).toBe(1);
    expect(p.acquire(1)).toEqual({ index: a, recycled: false });
    expect(p.isActive(b)).toBe(true);
  });

  it('respects a lower limit (quality tiers) and frees what is above it', () => {
    const p = new SlotPool(6);
    for (let i = 0; i < 6; i++) p.acquire(9);
    const freed = p.setLimit(2);
    expect(freed.sort()).toEqual([2, 3, 4, 5]);
    expect(p.active).toBe(2);
    for (let i = 0; i < 5; i++) expect(p.acquire(9)!.index).toBeLessThan(2);
    expect(p.active).toBe(2);
  });

  it('gives nothing at a limit of zero, and everything back after clear', () => {
    const p = new SlotPool(3);
    p.setLimit(0);
    expect(p.acquire(1)).toBeNull();
    p.setLimit(3);
    p.acquire(1);
    p.acquire(1);
    p.clear();
    expect(p.active).toBe(0);
    expect(p.acquire(1)!.recycled).toBe(false);
  });

  it('release is safe to call twice', () => {
    const p = new SlotPool(2);
    const a = p.acquire(1)!.index;
    p.release(a);
    p.release(a);
    expect(p.active).toBe(0);
  });
});

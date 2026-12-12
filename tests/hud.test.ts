import { describe, expect, it } from 'vitest';
import { CooldownRings, DamageNumbers, DamageTrail, DashMeter, cooldownText, hitWeight, hudBlocksGame, hudReduce, initialHud } from '../src/hudState';

describe('thin HUD state', () => {
  it('spells the controls out on the first visit only', () => {
    expect(initialHud(false).firstRun).toBe(true);
    expect(initialHud(true).firstRun).toBe(false);
    expect(hudReduce(initialHud(false), 'enter').firstRun).toBe(false);
  });

  it('starts with nothing open and the webcam preview on', () => {
    const s = initialHud(true);
    expect(s).toMatchObject({ help: false, settings: false, preview: true });
    expect(hudBlocksGame(s)).toBe(false);
  });

  it('opens and closes the help sheet, which takes the keys from the game', () => {
    let s = hudReduce(initialHud(true), 'toggleHelp');
    expect(s.help).toBe(true);
    expect(hudBlocksGame(s)).toBe(true);
    s = hudReduce(s, 'toggleHelp');
    expect(s.help).toBe(false);
  });

  it('shows one popover at a time', () => {
    let s = hudReduce(initialHud(true), 'toggleSettings');
    expect(s.settings).toBe(true);
    expect(hudBlocksGame(s)).toBe(false);
    s = hudReduce(s, 'toggleHelp');
    expect(s).toMatchObject({ help: true, settings: false });
    s = hudReduce(s, 'toggleSettings');
    expect(s).toMatchObject({ help: false, settings: true });
    expect(hudReduce(s, 'close')).toMatchObject({ help: false, settings: false });
  });

  it('hides and shows the preview without touching the popovers', () => {
    let s = hudReduce(hudReduce(initialHud(true), 'toggleSettings'), 'togglePreview');
    expect(s).toMatchObject({ preview: false, settings: true });
    s = hudReduce(s, 'togglePreview');
    expect(s.preview).toBe(true);
  });

  it('entering the game closes whatever was open', () => {
    const s = hudReduce(hudReduce(initialHud(false), 'toggleHelp'), 'enter');
    expect(s).toMatchObject({ help: false, settings: false, firstRun: false });
  });
});

describe('cooldown rings', () => {
  it('empties from full as the rest runs down, whatever its length', () => {
    const r = new CooldownRings();
    expect(r.update('star', 14)).toBe(1);
    expect(r.update('star', 7)).toBeCloseTo(0.5);
    expect(r.update('star', 1.4)).toBeCloseTo(0.1);
    expect(r.update('star', 0)).toBe(0);
  });

  it('starts over on the next cast and keeps spells apart', () => {
    const r = new CooldownRings();
    r.update('star', 14);
    r.update('star', 0);
    expect(r.update('star', 2)).toBe(1);
    expect(r.update('sunlance', 1)).toBe(1);
    expect(r.update('star', 1)).toBeCloseTo(0.5);
  });

  it('is empty for a spell that never rests', () => {
    expect(new CooldownRings().update('fireball', 0)).toBe(0);
  });
});

describe('seconds on a resting spell', () => {
  it('counts whole seconds and goes blank in the last moment', () => {
    expect(cooldownText(13.2)).toBe('14');
    expect(cooldownText(1)).toBe('1');
    expect(cooldownText(0.9)).toBe('');
    expect(cooldownText(0)).toBe('');
  });
});

describe('the trail behind a health bar', () => {
  it('stays where the bar was, then runs down to it', () => {
    const t = new DamageTrail(1, 0.4, 1);
    expect(t.update(0.6, 0.016)).toBe(1); // the hit: the trail has not moved
    expect(t.trailing).toBe(true);
    for (let i = 0; i < 20; i++) t.update(0.6, 0.016); // 0.32 s: still waiting
    expect(t.value).toBe(1);
    for (let i = 0; i < 20; i++) t.update(0.6, 0.016); // past the wait: on its way down
    expect(t.value).toBeLessThan(1);
    expect(t.value).toBeGreaterThanOrEqual(0.6);
    for (let i = 0; i < 200; i++) t.update(0.6, 0.016);
    expect(t.value).toBeCloseTo(0.6);
    expect(t.trailing).toBe(false);
  });

  it('starts the wait again when another hit lands, so a flurry reads as one loss', () => {
    const t = new DamageTrail(1, 0.4, 1);
    t.update(0.8, 0.016);
    for (let i = 0; i < 20; i++) t.update(0.8, 0.016);
    t.update(0.6, 0.016); // a second hit, 0.32 s in
    for (let i = 0; i < 20; i++) t.update(0.6, 0.016);
    expect(t.value).toBe(1);
  });

  it('never shows less than the bar, and goes straight up when health comes back', () => {
    const t = new DamageTrail(0.5);
    expect(t.update(0.9, 0.016)).toBe(0.9);
    expect(t.trailing).toBe(false);
    expect(t.update(0.2, 5)).toBeGreaterThanOrEqual(0.2);
    expect(t.update(2, 0.016)).toBe(1);
    expect(t.update(-1, 100)).toBeGreaterThanOrEqual(0);
  });
});

describe('damage numbers', () => {
  it('reads a scratch small and a meteor large', () => {
    expect(hitWeight(0)).toBe(0);
    expect(hitWeight(4)).toBeLessThan(0.2);
    expect(hitWeight(120)).toBeGreaterThan(0.6);
    expect(hitWeight(5000)).toBe(1);
    expect(hitWeight(-3)).toBe(0);
  });

  it('adds the hits of one moment into one number', () => {
    const n = new DamageNumbers(4, 1, 0.2);
    const a = n.add(10, false, 100, 100, 0);
    expect(a).toEqual({ slot: 0, fresh: true });
    const b = n.add(15, false, 300, 300, 0.1);
    expect(b).toEqual({ slot: 0, fresh: false });
    expect(n.slots[0]).toMatchObject({ amount: 25, x: 100, y: 100, lethal: false });
    // The killing blow marks the number it joins.
    n.add(5, true, 0, 0, 0.15);
    expect(n.slots[0]).toMatchObject({ amount: 30, lethal: true });
    expect(n.active).toBe(1);
  });

  it('gives a later hit its own number', () => {
    const n = new DamageNumbers(4, 1, 0.2);
    n.add(10, false, 0, 0, 0);
    expect(n.add(10, false, 5, 5, 0.3)).toEqual({ slot: 1, fresh: true });
    expect(n.active).toBe(2);
  });

  it('never shows more than its pool: a beam takes over the oldest number', () => {
    const n = new DamageNumbers(3, 10, 0.1);
    for (let i = 0; i < 40; i++) n.add(5, false, i, i, i * 0.25);
    expect(n.active).toBe(3);
    // 37, 38 and 39 are the three still up.
    expect(n.slots.map((s) => s.x).sort((a, b) => a - b)).toEqual([37, 38, 39]);
  });

  it('puts a number away when its time is up, and reuses the slot', () => {
    const n = new DamageNumbers(2, 1, 0.2);
    n.add(10, false, 0, 0, 0);
    n.add(10, false, 0, 0, 0.5);
    const gone: number[] = [];
    n.expire(0.9, (s) => gone.push(s));
    expect(gone).toEqual([]);
    n.expire(1.1, (s) => gone.push(s));
    expect(gone).toEqual([0]);
    expect(n.active).toBe(1);
    expect(n.add(7, false, 9, 9, 1.2)).toEqual({ slot: 0, fresh: true });
    // A hit does not join a number that has been put away.
    n.expire(3, () => {});
    expect(n.add(7, false, 1, 1, 3.05).fresh).toBe(true);
  });
});

describe('the dash pip', () => {
  it('is not shown until the player has dashed once', () => {
    const d = new DashMeter();
    expect(d.shown(0)).toBe(false);
    expect(d.shown(100)).toBe(false);
    expect(d.fill(5)).toBe(1);
  });

  it('empties on a dash, fills until the next is ready, lingers a moment and goes', () => {
    const d = new DashMeter();
    d.begin(2, 10);
    expect(d.fill(10)).toBe(0);
    expect(d.fill(11)).toBeCloseTo(0.5);
    expect(d.fill(12)).toBe(1);
    expect(d.fill(50)).toBe(1);
    expect(d.shown(10)).toBe(true);
    expect(d.shown(12.5)).toBe(true);
    expect(d.shown(13)).toBe(false);
  });

  it('starts over when the player dashes again, and survives a dash with no wait', () => {
    const d = new DashMeter();
    d.begin(2, 10);
    d.begin(4, 11);
    expect(d.fill(11)).toBe(0);
    expect(d.fill(13)).toBeCloseTo(0.5);
    d.begin(0, 20);
    expect(d.fill(20)).toBe(1);
    expect(d.shown(20.2)).toBe(true);
  });
});

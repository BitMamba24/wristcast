import { describe, expect, it } from 'vitest';
import { DwellSelector, DWELL_MS, SELECT_GESTURE, SPELL_KEYS, SPELL_ORDER, spellForGesture, spellForKey } from '../src/game/spells/select';
import { classifyHand, GestureRecognizer, type GestureLabel } from '../src/tracking/gestures';
import { synthHand, type PoseName } from '../src/tracking/synth';
import { GrassState } from '../src/game/world/grassState';

describe('gesture -> spell selection', () => {
  it('gives every spell its own select gesture, none of them a casting pose', () => {
    const used = Object.values(SELECT_GESTURE);
    expect(new Set(used).size).toBe(SPELL_ORDER.length);
    for (const g of used) expect(['open', 'fist', 'pinch', 'none', 'unknown']).not.toContain(g);
    expect(SPELL_ORDER.length).toBeGreaterThanOrEqual(6);
  });

  it('maps gestures and number keys to spells', () => {
    expect(spellForGesture('two')).toBe('fireball');
    expect(spellForGesture('rock')).toBe('meteor');
    expect(spellForGesture('pinky')).toBe('singularity');
    expect(spellForGesture('side')).toBe('tornado');
    expect(spellForGesture('twoSide')).toBe('vortex');
    expect(spellForGesture('threeSide')).toBe('storm');
    expect(spellForGesture('rockSide')).toBe('sunlance');
    expect(spellForGesture('pinkySide')).toBe('star');
    expect(spellForGesture('point')).toBe('skyrend');
    expect(spellForGesture('three')).toBe('eclipse');
    for (const g of ['open', 'fist', 'pinch', 'none', 'unknown'] as GestureLabel[]) expect(spellForGesture(g)).toBeNull();
    expect(SPELL_ORDER).toEqual(['fireball', 'meteor', 'singularity', 'tornado', 'vortex', 'storm', 'sunlance', 'star', 'skyrend', 'eclipse', 'sunfall', 'push']);
    SPELL_ORDER.slice(0, 10).forEach((id, i) => expect(spellForKey(`Digit${SPELL_KEYS[i]}`)).toBe(id));
    expect(spellForKey('KeyF')).toBe('sunfall');
    expect(spellForKey('KeyG')).toBe('push');
    expect(spellForGesture('twoDown')).toBe('push');
    expect(spellForGesture('down')).toBe('sunfall');
    expect(spellForKey('Digit10')).toBeNull();
    expect(spellForKey('Numpad1')).toBe('fireball');
    expect(spellForKey('Equal')).toBeNull();
    expect(spellForKey('KeyW')).toBeNull();
  });

  it('selects after the dwell time, once per hold', () => {
    const s = new DwellSelector();
    let r = s.update('two', 100, true, 'meteor');
    expect(r.select).toBeNull();
    expect(r.target).toBe('fireball');
    expect(r.progress).toBeCloseTo(100 / DWELL_MS);
    r = s.update('two', DWELL_MS, false, 'meteor');
    expect(r.select).toBe('fireball');
    // Still holding: nothing more happens, even if the game were back on Meteor.
    r = s.update('two', DWELL_MS + 500, false, 'meteor');
    expect(r.select).toBeNull();
    expect(r.target).toBeNull();
    // Let go and hold again: it can select again.
    s.update('open', 0, true, 'meteor');
    expect(s.update('two', DWELL_MS, true, 'meteor').select).toBe('fireball');
  });

  it('never re-selects the current spell and ignores casting poses', () => {
    const s = new DwellSelector();
    expect(s.update('two', 5000, true, 'fireball').select).toBeNull();
    expect(s.update('fist', 5000, true, 'fireball').select).toBeNull();
    expect(s.update('open', 5000, true, 'fireball').select).toBeNull();
  });

  it('cannot switch spells in the middle of a charge', () => {
    const s = new DwellSelector();
    const r = s.update('pinky', 5000, true, 'meteor', true);
    expect(r.select).toBeNull();
    expect(r.progress).toBe(0);
    // Once the cast is over the same hold selects.
    expect(s.update('pinky', 5200, false, 'meteor', false).select).toBe('singularity');
  });

  it('only offers spells that exist', () => {
    const s = new DwellSelector();
    expect(s.update('rock', 5000, true, 'tornado', false, ['tornado', 'fireball']).select).toBeNull();
  });

  it('synthetic hands for every select gesture reach the right spell through the recognizer', () => {
    for (const id of SPELL_ORDER) {
      const pose = SELECT_GESTURE[id] as PoseName;
      expect(classifyHand(synthHand(pose, { seed: 3, maxRotation: 0.2 })).label).toBe(pose);
      const rec = new GestureRecognizer();
      const sel = new DwellSelector();
      const current = id === 'fireball' ? 'meteor' : 'fireball';
      let picked: string | null = null;
      let t = 0;
      for (let i = 0; i < 30 && !picked; i++) {
        const st = rec.update(synthHand(pose, { seed: i + 1, maxRotation: 0.2, noise: 0.01 }), (t += 33));
        picked = sel.update(st.label, st.heldMs, st.changed, current).select;
      }
      expect(picked, `${pose} should select ${id}`).toBe(id);
    }
  });

  it('an open hand tilted a little is still "open", not a select gesture', () => {
    for (let seed = 1; seed <= 30; seed++) expect(classifyHand(synthHand('open', { seed, maxRotation: 0.5 })).label).toBe('open');
  });
});

describe('grass state', () => {
  it('burns a circle, and only that circle', () => {
    const g = new GrassState(640);
    g.burn(10, -20, 6);
    expect(g.at(10, -20).burnt).toBeGreaterThan(0.9);
    expect(g.at(10, -20).heat).toBeGreaterThan(0.9);
    expect(g.at(30, -20).burnt).toBe(0);
    const area = g.areas().burnt;
    expect(area).toBeGreaterThan(Math.PI * 36 * 0.45);
    expect(area).toBeLessThan(Math.PI * 36 * 1.4);
    expect(g.dirty).toBe(true);
  });

  it('embers cool but the scorch stays', () => {
    const g = new GrassState(640);
    g.burn(0, 0, 5);
    for (let i = 0; i < 40; i++) g.update(0.25);
    expect(g.at(0, 0).heat).toBe(0);
    expect(g.at(0, 0).burnt).toBeGreaterThan(0.8);
  });

  it('burnt grass grows back by itself in about a minute and a half, once the embers are out', () => {
    const g = new GrassState(640);
    g.burn(0, 0, 5);
    for (let i = 0; i < 4 * 30; i++) g.update(0.25);
    const mid = g.at(0, 0).burnt;
    expect(mid).toBeGreaterThan(0.5);
    expect(mid).toBeLessThan(0.95);
    for (let i = 0; i < 4 * 90; i++) g.update(0.25);
    expect(g.at(0, 0).burnt).toBe(0);
    expect(g.areas().burnt).toBe(0);
  });

  it('regrowth spreads from a centre, clears burns and leaves it lush', () => {
    const g = new GrassState(640);
    g.burn(-40, 60, 8);
    g.grow(-40, 60, 10);
    g.update(0.1);
    expect(g.at(-40, 60).burnt).toBeLessThan(0.05); // the centre regrows first
    expect(g.at(-35, 60).burnt).toBeGreaterThan(0.3); // further out has not been reached yet
    for (let i = 0; i < 30; i++) g.update(0.1);
    expect(g.at(-35, 60).burnt).toBeLessThan(0.05);
    expect(g.at(-40, 60).lush).toBeGreaterThan(0.9);
    expect(g.areas().burnt).toBe(0);
    expect(g.areas().lush).toBeGreaterThan(150);
  });

  it('clear wipes everything', () => {
    const g = new GrassState(640);
    g.burn(0, 0, 9);
    g.clear();
    expect(g.areas()).toEqual({ burnt: 0, frozen: 0, lush: 0 });
  });
});

import { describe, expect, it } from 'vitest';
import { bareHands, HAND_SCRIPTS, spellHandPoses } from '../src/game/handPoses';
import { SPELL_ORDER } from '../src/game/spells/select';
import { classifyHand, handsRaised } from '../src/tracking/gestures';
import { synthHand, toImageSpace } from '../src/tracking/synth';

const state = (o: Partial<{ charge: number; cast: number; appear: number; time: number }> = {}) => ({ charge: 0, cast: 0, appear: 1, time: 0, ...o });

describe('bare hands', () => {
  it('the four newest spells are cast with bare hands, the rest with the staff', () => {
    expect(SPELL_ORDER.filter((id) => bareHands(id) > 0)).toEqual(['vortex', 'storm', 'sunlance', 'star']);
    expect(bareHands('vortex')).toBe(1);
    expect(bareHands('storm')).toBe(1);
    expect(bareHands('sunlance')).toBe(2);
    expect(bareHands('star')).toBe(2);
    expect(spellHandPoses('fireball', state())).toEqual([]);
  });

  it('each pose is a whole hand: 21 finite points about a palm length across', () => {
    for (const id of Object.keys(HAND_SCRIPTS) as (keyof typeof HAND_SCRIPTS)[]) {
      for (const s of [state(), state({ charge: 1 }), state({ charge: 0.4, cast: 1 }), state({ appear: 0 })]) {
        const poses = spellHandPoses(id, s);
        expect(poses.length).toBe(bareHands(id));
        for (const p of poses) {
          expect(p.world.length).toBe(21);
          for (const q of p.world) expect(Number.isFinite(q.x + q.y + q.z)).toBe(true);
          const palm = Math.hypot(p.world[9].x - p.world[0].x, p.world[9].y - p.world[0].y, p.world[9].z - p.world[0].z);
          expect(palm).toBeGreaterThan(0.06);
          expect(palm).toBeLessThan(0.12);
          expect(p.size).toBeGreaterThan(0.05);
        }
      }
    }
  });

  it('the first hand is the right one; in a two-hand pose the left is its mirror image', () => {
    const [r, l] = spellHandPoses('star', state({ charge: 1 }));
    expect(r.right).toBe(true);
    expect(l.right).toBe(false);
    expect(l.ndc.x).toBeCloseTo(-r.ndc.x);
    expect(l.ndc.y).toBeCloseTo(r.ndc.y);
    for (let i = 0; i < 21; i++) {
      expect(l.world[i].x).toBeCloseTo(-r.world[i].x);
      expect(l.world[i].y).toBeCloseTo(r.world[i].y);
      expect(l.world[i].z).toBeCloseTo(r.world[i].z);
    }
  });

  it('Gathering Star raises both hands as it charges; Sunlance holds them together at the side', () => {
    const rest = spellHandPoses('star', state());
    const up = spellHandPoses('star', state({ charge: 1 }));
    expect(up[0].ndc.y).toBeGreaterThan(rest[0].ndc.y + 0.8);
    expect(up[0].ndc.y).toBeGreaterThan(0.3);
    const [r, l] = spellHandPoses('sunlance', state({ charge: 1 }));
    expect(Math.abs(r.ndc.x - l.ndc.x)).toBeLessThan(0.45);
    // Off to one side, not centred.
    expect((r.ndc.x + l.ndc.x) / 2).toBeGreaterThan(0.2);
  });

  it('moves smoothly: a small change in charge, cast or appear is a small move', () => {
    for (const id of ['vortex', 'storm', 'sunlance', 'star'] as const) {
      for (const key of ['charge', 'cast', 'appear'] as const) {
        let last = spellHandPoses(id, state({ [key]: 0 }))[0];
        for (let v = 0.02; v <= 1.0001; v += 0.02) {
          const now = spellHandPoses(id, state({ [key]: v }))[0];
          expect(Math.hypot(now.ndc.x - last.ndc.x, now.ndc.y - last.ndc.y)).toBeLessThan(0.09);
          expect(Math.abs(now.world[8].x - last.world[8].x)).toBeLessThan(0.02);
          last = now;
        }
      }
    }
  });

  it('the hands come up from below the view when the spell is picked', () => {
    for (const id of ['vortex', 'storm', 'sunlance', 'star'] as const) {
      expect(spellHandPoses(id, state({ appear: 0 }))[0].ndc.y).toBeLessThan(-1.2);
      expect(spellHandPoses(id, state({ appear: 1 }))[0].ndc.y).toBeGreaterThan(-0.95);
    }
  });

  it('the cast is a thrust: the hand goes toward the middle of the view and away from the eye', () => {
    for (const id of ['vortex', 'storm', 'sunlance'] as const) {
      const held = spellHandPoses(id, state({ charge: 1 }))[0];
      const thrust = spellHandPoses(id, state({ charge: 1, cast: 1 }))[0];
      expect(thrust.size).toBeLessThan(held.size);
      expect(Math.abs(thrust.ndc.x)).toBeLessThan(Math.abs(held.ndc.x) + 1e-9);
    }
  });
});

describe('both hands raised', () => {
  const hand = (cx: number, cy: number) => toImageSpace(synthHand('open', { seed: 2, maxRotation: 0 }), cx, cy, 0.16);

  it('needs both hands high in the picture', () => {
    expect(handsRaised(hand(0.62, 0.26), hand(0.36, 0.26))).toBe(true);
    expect(handsRaised(hand(0.62, 0.26), hand(0.36, 0.62))).toBe(false);
    expect(handsRaised(hand(0.62, 0.62), hand(0.36, 0.62))).toBe(false);
    expect(handsRaised(hand(0.62, 0.26), null)).toBe(false);
  });

  it('a raised open hand is still an open hand to the classifier', () => {
    expect(classifyHand(synthHand('open', { seed: 4, maxRotation: 0.2 })).label).toBe('open');
  });
});

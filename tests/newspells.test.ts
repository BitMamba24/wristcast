import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { boltPath } from '../src/game/bolts';
import { orbDamage, orbRadius } from '../src/game/spells/vortex';
import { DASH_RANGE, planDash } from '../src/game/spells/storm';
import { beamRadius, beamSeconds, distanceToBeam } from '../src/game/spells/sunlance';
import { STAR_COOLDOWN, starBlast, starRadius } from '../src/game/spells/star';
import { SELECT_GESTURE, SPELL_KEYS, SPELL_ORDER, spellForGesture, spellForKey } from '../src/game/spells/select';
import { classifyHand, handsTogether, primaryHand } from '../src/tracking/gestures';
import { synthHand, toImageSpace } from '../src/tracking/synth';

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe('the second row of spells: keys and gestures', () => {
  it('8, 9, 0 and minus pick them, and every slot has a key', () => {
    expect(spellForKey('Digit8')).toBe('vortex');
    expect(spellForKey('Digit9')).toBe('storm');
    expect(spellForKey('Digit0')).toBe('sunlance');
    expect(spellForKey('Minus')).toBe('star');
    expect(spellForKey('Numpad0')).toBe('sunlance');
    expect(spellForKey('NumpadSubtract')).toBe('star');
    expect(spellForKey('Digit1')).toBe('cleave');
    expect(spellForKey('Equal')).toBeNull();
    expect(SPELL_KEYS.length).toBe(SPELL_ORDER.length);
  });

  it('no two spells share a select gesture, and none uses a casting pose', () => {
    const used = Object.values(SELECT_GESTURE);
    expect(new Set(used).size).toBe(used.length);
    for (const g of ['open', 'fist', 'pinch', 'none', 'unknown']) expect(used).not.toContain(g);
    for (const id of SPELL_ORDER) expect(spellForGesture(SELECT_GESTURE[id])).toBe(id);
  });

  it('a finger shape turned sideways is a different gesture from the same shape upright', () => {
    for (const [up, side] of [['two', 'twoSide'], ['three', 'threeSide'], ['rock', 'rockSide'], ['pinky', 'pinkySide']] as const) {
      for (let seed = 1; seed <= 20; seed++) {
        expect(classifyHand(synthHand(up, { seed, maxRotation: 0.3 })).label).toBe(up);
        expect(classifyHand(synthHand(side, { seed, maxRotation: 0.3 })).label).toBe(side);
      }
    }
  });
});

describe('two hands', () => {
  const hand = (cx: number, cy: number, size = 0.18) => toImageSpace(synthHand('open', { seed: 2, maxRotation: 0 }), cx, cy, size);

  it('are together when side by side and not when far apart or alone', () => {
    expect(handsTogether(hand(0.56, 0.6), hand(0.4, 0.6))).toBe(true);
    expect(handsTogether(hand(0.8, 0.6), hand(0.2, 0.6))).toBe(false);
    expect(handsTogether(hand(0.5, 0.6), undefined)).toBe(false);
    expect(handsTogether(hand(0.5, 0.6), null)).toBe(false);
  });

  it('the casting hand stays the one nearest to where it was, whatever order they arrive in', () => {
    const a = { x: 0.3, y: 0.6 }, b = { x: 0.7, y: 0.6 };
    expect(primaryHand([a, b], { x: 0.32, y: 0.6 })).toBe(0);
    expect(primaryHand([b, a], { x: 0.32, y: 0.6 })).toBe(1);
    expect(primaryHand([a, b], null)).toBe(0);
    expect(primaryHand([a], { x: 0.9, y: 0.9 })).toBe(0);
  });
});

describe('Vortex Orb', () => {
  it('grows and hits harder with the charge, within fixed bounds', () => {
    expect(orbRadius(0)).toBeLessThan(orbRadius(1));
    expect(orbDamage(0)).toBeLessThan(orbDamage(1));
    expect(orbRadius(5)).toBe(orbRadius(1));
    expect(orbRadius(-1)).toBe(orbRadius(0));
    expect(orbDamage(9)).toBe(orbDamage(1));
  });
});

describe('Storm Edge dash', () => {
  const eye = v(0, 1.6, 0), fwd = v(0, 0, -1);
  const mon = (x: number, z: number, alive = true, radius = 0.8) => ({ pos: v(x, 1, z), radius, alive });

  it('stops in front of the first monster on the line and marks it', () => {
    const p = planDash(eye, fwd, 100, [mon(0, -12), mon(0, -7)]);
    expect(p.target).toBe(1);
    expect(p.distance).toBeGreaterThan(3);
    expect(p.distance).toBeLessThan(7 - 0.8);
    // It stops a few strides short: the strike has to land in front of the caster.
    expect(7 - p.distance).toBeGreaterThan(2.5);
  });

  it('ignores monsters that are dead, behind, off the line or out of reach', () => {
    expect(planDash(eye, fwd, 100, [mon(0, -6, false)]).target).toBe(-1);
    expect(planDash(eye, fwd, 100, [mon(0, 6)]).target).toBe(-1);
    expect(planDash(eye, fwd, 100, [mon(5, -6)]).target).toBe(-1);
    expect(planDash(eye, fwd, 100, [mon(0, -30)]).target).toBe(-1);
  });

  it('with nothing to hit goes the full range, or stops short of a wall', () => {
    expect(planDash(eye, fwd, 100, []).distance).toBeCloseTo(DASH_RANGE);
    expect(planDash(eye, fwd, 6, []).distance).toBeCloseTo(4.5);
    expect(planDash(eye, fwd, 0.5, []).distance).toBe(0);
  });

  it('never dashes backwards, and a monster at arm\'s length means no dash at all', () => {
    const p = planDash(eye, fwd, 100, [mon(0, -2.5)]);
    expect(p.target).toBe(0);
    expect(p.distance).toBe(0);
  });

  it('aimed steeply up or down it covers less ground', () => {
    const up = v(0, 0.8, -0.6).normalize();
    expect(planDash(eye, up, 100, []).distance).toBeCloseTo(DASH_RANGE * Math.hypot(up.x, up.z));
  });
});

describe('Sunlance beam', () => {
  it('burns longer and wider with the charge', () => {
    expect(beamSeconds(0)).toBeGreaterThan(1);
    expect(beamSeconds(1)).toBeGreaterThan(beamSeconds(0));
    expect(beamSeconds(1)).toBeLessThanOrEqual(2.3);
    expect(beamRadius(1)).toBeGreaterThan(beamRadius(0));
  });

  it('measures distance to the lit part of the line only', () => {
    const a = v(0, 0, 0), dir = v(1, 0, 0);
    expect(distanceToBeam(v(5, 2, 0), a, dir, 10)).toBeCloseTo(2);
    expect(distanceToBeam(v(5, 0, 0), a, dir, 10)).toBeCloseTo(0);
    // Behind the caster and past the end, the nearest point is an end of the beam.
    expect(distanceToBeam(v(-3, 0, 0), a, dir, 10)).toBeCloseTo(3);
    expect(distanceToBeam(v(14, 3, 0), a, dir, 10)).toBeCloseTo(5);
  });
});

describe('Gathering Star', () => {
  it('the sphere grows smoothly with the charge', () => {
    let last = 0;
    for (let k = 0; k <= 1.0001; k += 0.05) {
      const r = starRadius(k);
      expect(r).toBeGreaterThanOrEqual(last);
      last = r;
    }
    expect(starRadius(0)).toBeLessThan(1);
    expect(starRadius(1)).toBeGreaterThan(4);
  });

  it('at full charge its ball of fire is bigger than the meteor\'s (15 m), and it rests a long time', () => {
    expect(starBlast(1)).toBeGreaterThan(15);
    expect(starBlast(0)).toBeLessThan(starBlast(1));
    expect(STAR_COOLDOWN).toBeGreaterThanOrEqual(10);
  });
});

describe('lightning paths', () => {
  const a = v(0, 2, 0), b = v(10, 3, -4);

  it('start and end exactly where asked, and repeat for the same seed', () => {
    const p = boltPath(a, b, 0.2, 4, 7);
    expect(p.length).toBe(17);
    expect(p[0].distanceTo(a)).toBe(0);
    expect(p[p.length - 1].distanceTo(b)).toBe(0);
    const q = boltPath(a, b, 0.2, 4, 7);
    for (let i = 0; i < p.length; i++) expect(p[i].distanceTo(q[i])).toBe(0);
    expect(boltPath(a, b, 0.2, 4, 8)[5].distanceTo(p[5])).toBeGreaterThan(0);
  });

  it('never wander further from the straight line than the jag allows', () => {
    const len = a.distanceTo(b);
    const line = new THREE.Line3(a, b);
    const near = new THREE.Vector3();
    for (let seed = 1; seed <= 40; seed++) {
      for (const p of boltPath(a, b, 0.25, 5, seed)) {
        line.closestPointToPoint(p, true, near);
        expect(p.distanceTo(near)).toBeLessThanOrEqual(len * 0.25 + 1e-6);
      }
    }
  });

  it('a bolt of no length is just its two ends', () => {
    expect(boltPath(a, a.clone(), 0.2, 4, 1).length).toBe(2);
  });
});

import { describe, expect, it } from 'vitest';
import { handsRaised, type Vec3 } from '../src/tracking/gestures';
import { mulberry32, synthHand, toImageSpace } from '../src/tracking/synth';
import * as THREE from 'three';
import { rayFromNdc } from '../src/game/aim';
import { starHoldPoint, starRadius } from '../src/game/spells/star';
import { HandsMidpoint, palmScale, STAR_HOLD_LINE, STAR_RAISE_LINE, StarRelease, TwoHandPush, type StarStep } from '../src/tracking/twoHands';

const ASPECT = 4 / 3;
const DT = 1000 / 30;

/** An open hand in the picture: palm length `size` (image units), centred on (cx, cy). */
function hand(cx: number, cy: number, size: number, seed = 1, left = false): Vec3[] {
  const w = synthHand('open', { seed, maxRotation: 0.1, noise: 0.004, scale: 1 });
  const world = left ? w.map((p) => ({ x: -p.x, y: p.y, z: p.z })) : w;
  // toImageSpace gives a square picture's units; squeeze x as a 4:3 picture would.
  return toImageSpace(world, 0, 0, size).map((p) => ({ x: cx + p.x / ASPECT, y: cy + p.y, z: p.z }));
}
const palmX = (lm: Vec3[]) => [0, 5, 9, 13, 17].reduce((a, i) => a + lm[i].x, 0) / 5;
const sized = (lm: Vec3[]) => ({ x: palmX(lm), size: palmScale(lm, ASPECT) });

interface Frame {
  a: Vec3[] | null;
  b: Vec3[] | null;
}
/** Runs a sequence through the detector the way the game does; returns the times (ms) it fired at. */
function runPush(frames: Frame[], push = new TwoHandPush()) {
  const fired: number[] = [];
  frames.forEach((f, i) => {
    const hands = [f.a, f.b].filter((h): h is Vec3[] => !!h).map(sized);
    if (push.update(hands, i * DT)) fired.push(Math.round(i * DT));
  });
  return fired;
}
/** `n` frames; `at(k)` gives where each hand is and how big, k from 0 to 1. */
function sequence(n: number, at: (k: number, i: number) => { ax: number; ay: number; as: number; bx: number; by: number; bs: number }, seed0 = 1): Frame[] {
  return Array.from({ length: n }, (_, i) => {
    const p = at(n > 1 ? i / (n - 1) : 0, i);
    return { a: hand(p.ax, p.ay, p.as, seed0 + i), b: hand(p.bx, p.by, p.bs, seed0 + 500 + i, true) };
  });
}
const still = (n: number, size = 0.13, y = 0.26, seed0 = 1) => sequence(n, () => ({ ax: 0.66, ay: y, as: size, bx: 0.34, by: y, bs: size }), seed0);

describe('palmScale', () => {
  it('is the palm length for a hand held flat to the camera', () => {
    expect(palmScale(hand(0.5, 0.5, 0.15), ASPECT)).toBeCloseTo(0.15, 2);
  });

  it('does not shrink much when the hand tips forward (the length foreshortens, the width does not)', () => {
    const flat = hand(0.5, 0.5, 0.15);
    // Tipped 50 degrees about the knuckle line: every y distance from the wrist shrinks to 64%.
    const tipped = flat.map((p) => ({ x: p.x, y: flat[0].y + (p.y - flat[0].y) * Math.cos((50 * Math.PI) / 180), z: p.z }));
    const length = Math.hypot((tipped[9].x - tipped[0].x) * ASPECT, tipped[9].y - tipped[0].y);
    expect(length / 0.15).toBeLessThan(0.7);
    expect(palmScale(tipped, ASPECT) / palmScale(flat, ASPECT)).toBeGreaterThan(0.9);
  });
});

describe('HandsMidpoint', () => {
  it('sits half way between the two palms, not on either hand', () => {
    const mid = new HandsMidpoint();
    let m = null;
    for (let i = 0; i < 30; i++) m = mid.update({ x: 0.7, y: 0.6 }, { x: -0.1, y: 0.8 }, i * DT, DT / 1000);
    expect(m!.x).toBeCloseTo(0.3, 3);
    expect(m!.y).toBeCloseTo(0.7, 3);
  });

  it('follows both hands as they move', () => {
    const mid = new HandsMidpoint();
    let m = null;
    for (let i = 0; i < 60; i++) {
      const shift = Math.min(1, i / 20) * 0.6;
      m = mid.update({ x: 0.3 - shift, y: 0.7 }, { x: -0.3 - shift, y: 0.7 }, i * DT, DT / 1000);
    }
    expect(m!.x).toBeCloseTo(-0.6, 1);
  });

  it('smooths jitter: it moves less than the raw midpoint does', () => {
    const mid = new HandsMidpoint();
    const rnd = mulberry32(7);
    let rawTravel = 0, travel = 0, lastRaw = 0, last = 0;
    for (let i = 0; i < 120; i++) {
      const a = { x: 0.4 + (rnd() - 0.5) * 0.06, y: 0.7 + (rnd() - 0.5) * 0.06 };
      const b = { x: -0.4 + (rnd() - 0.5) * 0.06, y: 0.7 + (rnd() - 0.5) * 0.06 };
      const m = mid.update(a, b, i * DT, DT / 1000)!;
      const raw = (a.x + b.x) / 2;
      if (i > 0) {
        rawTravel += Math.abs(raw - lastRaw);
        travel += Math.abs(m.x - last);
      }
      lastRaw = raw;
      last = m.x;
      expect(Math.abs(m.x)).toBeLessThan(0.03);
    }
    expect(travel).toBeLessThan(rawTravel * 0.35);
  });

  it('holds the last point when one hand drops out, and does not jump onto the other', () => {
    const mid = new HandsMidpoint(900);
    let t = 0;
    for (let i = 0; i < 20; i++, t += DT) mid.update({ x: 0.5, y: 0.7 }, { x: -0.5, y: 0.7 }, t, DT / 1000);
    for (let i = 0; i < 12; i++, t += DT) {
      const m = mid.update({ x: 0.5, y: 0.7 }, null, t, DT / 1000); // 400 ms with one hand
      expect(m!.x).toBeCloseTo(0, 3);
      expect(mid.held).toBe(true);
    }
    // The hand comes back a little to one side: the point glides, it does not snap.
    const back = mid.update({ x: 0.5, y: 0.7 }, { x: -0.3, y: 0.7 }, t, DT / 1000)!;
    expect(mid.held).toBe(false);
    expect(Math.abs(back.x)).toBeLessThan(0.06);
  });

  it('gives up after the hold time, then starts afresh on the next pair', () => {
    const mid = new HandsMidpoint(900);
    let t = 0;
    for (let i = 0; i < 10; i++, t += DT) mid.update({ x: 0.5, y: 0.7 }, { x: -0.5, y: 0.7 }, t, DT / 1000);
    let m = null;
    for (let i = 0; i < 40; i++, t += DT) m = mid.update(null, { x: -0.5, y: 0.7 }, t, DT / 1000); // 1.3 s
    expect(m).toBeNull();
    m = mid.update({ x: 0.9, y: 0.1 }, { x: 0.5, y: 0.1 }, t, DT / 1000);
    expect(m!.x).toBeCloseTo(0.7, 6);
  });
});

describe('TwoHandPush', () => {
  it('fires once when both hands are pushed toward the camera (they grow 50% in a quarter second)', () => {
    const push = sequence(8, (k) => ({ ax: 0.66, ay: 0.26, as: 0.13 * (1 + 0.5 * k), bx: 0.34, by: 0.26, bs: 0.13 * (1 + 0.5 * k) }), 100);
    const fired = runPush([...still(30), ...push, ...still(15, 0.195, 0.26, 300)]);
    expect(fired.length).toBe(1);
    expect(fired[0]).toBeGreaterThan(30 * DT);
    expect(fired[0]).toBeLessThan(40 * DT);
  });

  it('fires on a push that also brings the hands down in the picture, as a push from overhead does', () => {
    const push = sequence(9, (k) => ({ ax: 0.68, ay: 0.26 + 0.3 * k, as: 0.13 * (1 + 0.6 * k), bx: 0.32, by: 0.26 + 0.3 * k, bs: 0.12 * (1 + 0.6 * k) }), 100);
    expect(runPush([...still(30), ...push]).length).toBe(1);
  });

  it('fires at 60 detections a second as well as at 30', () => {
    const push = new TwoHandPush();
    let fired = 0;
    for (let i = 0; i < 90; i++) {
      const k = Math.min(1, Math.max(0, (i - 60) / 15)); // 250 ms
      const s = 0.13 * (1 + 0.5 * k);
      if (push.update([sized(hand(0.66, 0.26, s, i)), sized(hand(0.34, 0.26, s, i + 500, true))], i * (1000 / 60))) fired++;
    }
    expect(fired).toBe(1);
  });

  it('does not fire when the hands are lowered, even if they drift 10% bigger on the way', () => {
    const lower = sequence(15, (k) => ({ ax: 0.66, ay: 0.26 + 0.45 * k, as: 0.13 * (1 + 0.1 * k), bx: 0.34, by: 0.26 + 0.45 * k, bs: 0.13 * (1 + 0.1 * k) }), 100);
    expect(runPush([...still(30), ...lower, ...still(20, 0.143, 0.71, 300)])).toEqual([]);
  });

  it('does not fire on a quick drop of the hands with no change of size', () => {
    const drop = sequence(5, (k) => ({ ax: 0.66, ay: 0.26 + 0.5 * k, as: 0.13, bx: 0.34, by: 0.26 + 0.5 * k, bs: 0.13 }), 100);
    expect(runPush([...still(30), ...drop, ...still(20, 0.13, 0.76, 300)])).toEqual([]);
  });

  it('does not fire on landmark jitter (6% size noise on both hands for 10 s)', () => {
    const rnd = mulberry32(42);
    const frames = sequence(300, () => ({ ax: 0.66 + (rnd() - 0.5) * 0.02, ay: 0.26 + (rnd() - 0.5) * 0.02, as: 0.13 * (1 + (rnd() - 0.5) * 0.12), bx: 0.34 + (rnd() - 0.5) * 0.02, by: 0.26 + (rnd() - 0.5) * 0.02, bs: 0.13 * (1 + (rnd() - 0.5) * 0.12) }));
    expect(runPush(frames)).toEqual([]);
  });

  it('does not fire on one wild frame', () => {
    const frames = still(60);
    frames[40] = { a: hand(0.66, 0.26, 0.2, 9), b: hand(0.34, 0.26, 0.2, 10, true) };
    expect(runPush(frames)).toEqual([]);
  });

  it('does not fire when only one hand is pushed', () => {
    const one = sequence(8, (k) => ({ ax: 0.66, ay: 0.26, as: 0.13 * (1 + 0.6 * k), bx: 0.34, by: 0.26, bs: 0.13 }), 100);
    expect(runPush([...still(30), ...one])).toEqual([]);
  });

  it('does not fire on a slow lean toward the camera (30% over a second)', () => {
    const lean = sequence(30, (k) => ({ ax: 0.66, ay: 0.26, as: 0.13 * (1 + 0.3 * k), bx: 0.34, by: 0.26, bs: 0.13 * (1 + 0.3 * k) }), 100);
    expect(runPush([...still(30), ...lean])).toEqual([]);
  });

  it('does not fire when one hand is lost for a moment and the tracker swaps the two (unequal sizes)', () => {
    // The right hand is a third bigger in the picture than the left.
    const pair = (i: number): Frame => ({ a: hand(0.66, 0.26, 0.16, i), b: hand(0.34, 0.26, 0.12, i + 500, true) });
    const frames: Frame[] = [];
    for (let i = 0; i < 30; i++) frames.push(pair(i));
    // The big hand drops out: the small one is now the only (first) hand.
    for (let i = 30; i < 34; i++) frames.push({ a: hand(0.34, 0.26, 0.12, i + 500, true), b: null });
    // Both back, in the other order: the first hand is now the small one.
    for (let i = 34; i < 70; i++) frames.push({ a: pair(i).b, b: pair(i).a });
    expect(runPush(frames)).toEqual([]);
  });

  it('fires on a push during which the tracker drops a hand for two frames', () => {
    const push = sequence(9, (k) => ({ ax: 0.66, ay: 0.26 + 0.2 * k, as: 0.13 * (1 + 0.6 * k), bx: 0.34, by: 0.26 + 0.2 * k, bs: 0.13 * (1 + 0.6 * k) }), 100);
    push[3].b = null;
    push[4].b = null;
    expect(runPush([...still(30), ...push, ...still(6, 0.208, 0.46, 300)]).length).toBe(1);
  });

  it('does not fire when both hands are lost for a while and come back nearer the camera', () => {
    const frames: Frame[] = [...still(30)];
    for (let i = 0; i < 12; i++) frames.push({ a: null, b: null }); // 400 ms
    frames.push(...still(30, 0.19, 0.26, 300));
    expect(runPush(frames)).toEqual([]);
  });

  it('starts again after a gap in the frames instead of comparing across it', () => {
    const push = new TwoHandPush();
    let fired = false;
    let t = 0;
    for (let i = 0; i < 20; i++, t += DT) fired ||= push.update([{ x: 0.66, size: 0.13 }, { x: 0.34, size: 0.13 }], t);
    t += 400; // a stall: no detections for 400 ms
    for (let i = 0; i < 3; i++, t += DT) fired ||= push.update([{ x: 0.66, size: 0.19 }, { x: 0.34, size: 0.19 }], t);
    expect(fired).toBe(false);
  });
});

describe('StarRelease', () => {
  /** Plays hand heights and pushes through the rules with a 4 s charge; returns each step. */
  function play(frames: { y: number | null; y2?: number | null; pushed?: boolean }[], chargeTime = 4) {
    const rel = new StarRelease();
    let charging = false, charge = 0;
    const steps: StarStep[] = [];
    frames.forEach((f, i) => {
      const y2 = f.y2 === undefined ? f.y : f.y2;
      const a = f.y === null ? null : hand(0.66, f.y, 0.13, i);
      const b = y2 === null ? null : hand(0.34, y2, 0.13, i + 500, true);
      const both = !!a && !!b;
      const raised = both && handsRaised(a!, b, charging ? STAR_HOLD_LINE : STAR_RAISE_LINE);
      const step = rel.update({ charging, charge, both, raised, pushed: !!f.pushed, now: i * DT });
      steps.push(step);
      if (step === 'start') charging = true;
      if (step === 'throw' || step === 'cancel') {
        charging = false;
        charge = 0;
      }
      if (charging) charge = Math.min(1, charge + DT / 1000 / chargeTime);
    });
    return steps;
  }
  const rep = <T,>(n: number, v: T) => Array.from({ length: n }, () => ({ ...v }));

  it('raising both hands starts the charge; hands held low do not', () => {
    expect(play(rep(10, { y: 0.62 })).every((s) => s === 'idle')).toBe(true);
    const steps = play([...rep(5, { y: 0.62 }), ...rep(10, { y: 0.26 })]);
    expect(steps[5]).toBe('start');
    expect(steps.slice(6).every((s) => s === 'hold')).toBe(true);
  });

  it('a push throws it once it has gathered for long enough', () => {
    const steps = play([...rep(45, { y: 0.26 }), { y: 0.3, pushed: true }, ...rep(5, { y: 0.5 })]);
    expect(steps[45]).toBe('throw');
    expect(steps.filter((s) => s === 'throw').length).toBe(1);
  });

  it('a push in the first moments is ignored: no throw, and the charge goes on', () => {
    const steps = play([...rep(10, { y: 0.26 }), { y: 0.26, pushed: true }, ...rep(10, { y: 0.26 })]);
    expect(steps).not.toContain('throw');
    expect(steps).not.toContain('cancel');
    expect(steps[steps.length - 1]).toBe('hold');
  });

  it('lowering the hands never throws: the light scatters after the grace time', () => {
    const steps = play([...rep(60, { y: 0.26 }), ...rep(45, { y: 0.75 })]);
    expect(steps).not.toContain('throw');
    const cancel = steps.indexOf('cancel');
    // 900 ms of grace after the last frame with the hands up (frame 59) is 27 frames at 30 a second.
    expect(cancel).toBeGreaterThanOrEqual(59 + 27);
    expect(cancel).toBeLessThanOrEqual(59 + 29);
  });

  it('a push that brings the hands down still throws inside the grace time', () => {
    const steps = play([...rep(60, { y: 0.26 }), ...rep(6, { y: 0.7 }), { y: 0.72, pushed: true }]);
    expect(steps[steps.length - 1]).toBe('throw');
  });

  it('hands a little lower than the start line keep the charge (the hold line is lower)', () => {
    const steps = play([...rep(20, { y: 0.26 }), ...rep(90, { y: 0.48 })]);
    expect(steps).not.toContain('cancel');
  });

  it('one hand lost for a moment keeps the charge and does not throw', () => {
    const steps = play([...rep(40, { y: 0.26 }), ...rep(12, { y: 0.26, y2: null }), ...rep(20, { y: 0.26 })]);
    expect(steps).not.toContain('throw');
    expect(steps).not.toContain('cancel');
  });

  it('a push reported while a hand is missing does not throw', () => {
    const steps = play([...rep(40, { y: 0.26 }), { y: 0.26, y2: null, pushed: true }, ...rep(5, { y: 0.26 })]);
    expect(steps).not.toContain('throw');
  });

  it('one hand gone for longer than the grace time scatters the light', () => {
    const steps = play([...rep(40, { y: 0.26 }), ...rep(30, { y: 0.26, y2: null })]);
    expect(steps).toContain('cancel');
    expect(steps).not.toContain('throw');
  });
});

describe('TwoHandPush at a slow tracker', () => {
  it('still fires at 12 detections a second', () => {
    const push = new TwoHandPush();
    let fired = 0;
    for (let i = 0; i < 40; i++) {
      const k = Math.min(1, Math.max(0, (i - 30) / 3)); // 250 ms
      const s = 0.13 * (1 + 0.5 * k);
      if (push.update([{ x: 0.66, size: s }, { x: 0.34, size: s }], i * (1000 / 12))) fired++;
    }
    expect(fired).toBe(1);
  });
});

describe('where the Spirit Bomb hangs (starHoldPoint)', () => {
  const FOV = 60, ASPECT_SCREEN = 16 / 9;
  const view = { yaw: 0.4, pitch: 0.05 };
  const ray = (x: number, y: number) => {
    const d = rayFromNdc(x, y, FOV, ASPECT_SCREEN, view);
    return new THREE.Vector3(d.x, d.y, d.z);
  };
  const player = new THREE.Vector3(10, 2, -5);
  const eye = new THREE.Vector3(10, 3.7, -5);
  /** Where a world point shows on screen (NDC) in a view tipped up by `lift`. */
  function onScreen(p: THREE.Vector3, lift: number) {
    const f = ray(0, 0);
    const right = new THREE.Vector3(-f.z, 0, f.x).normalize();
    const fwd = f.clone().applyAxisAngle(right, lift);
    const up = new THREE.Vector3().crossVectors(right, fwd);
    const rel = p.clone().sub(eye);
    const t = Math.tan((FOV * Math.PI) / 360);
    return { x: rel.dot(right) / rel.dot(fwd) / (t * ASPECT_SCREEN), y: rel.dot(up) / rel.dot(fwd) / t };
  }
  const hold = (mid: { x: number; y: number } | null, aimNdc: [number, number], level: number) =>
    starHoldPoint({ player, eye, aimDir: ray(...aimNdc), mid, rayDir: (n) => ray(n.x, n.y), radius: starRadius(level), tip: 0.36 * Math.min(1, level * 3) });

  it('the helper agrees with the aim ray', () => {
    const s = onScreen(eye.clone().addScaledVector(ray(0.3, -0.2), 25), 0);
    expect(s.x).toBeCloseTo(0.3, 5);
    expect(s.y).toBeCloseTo(-0.2, 5);
  });

  it('webcam: it is centred between the hands, wherever the aiming hand points', () => {
    for (const level of [0.1, 0.5, 1]) {
      const lift = 0.36 * Math.min(1, level * 3);
      // The hands are at x 0 and 0.76 on screen; the aim follows the hand at 0.76.
      const onHand = onScreen(hold(null, [0.76, 0.5], level), lift);
      const between = onScreen(hold({ x: 0.38, y: 0.2 }, [0.76, 0.5], level), lift);
      expect(between.x).toBeCloseTo(0.38, 2);
      expect(Math.abs(onHand.x - 0.38)).toBeGreaterThan(0.2); // what the owner saw: over one hand
    }
  });

  it('webcam: it does not move when only the aim moves', () => {
    const a = hold({ x: -0.3, y: 0.1 }, [0.9, 0.9], 0.5), b = hold({ x: -0.3, y: 0.1 }, [-0.9, -0.5], 0.5);
    expect(a.distanceTo(b)).toBeLessThan(1e-9);
  });

  it('webcam: it is drawn a little above the hands, and follows them up and down', () => {
    const level = 0.3, lift = 0.36 * Math.min(1, level * 3);
    const low = onScreen(hold({ x: 0.2, y: 0.0 }, [0, 0], level), lift);
    const mid = onScreen(hold({ x: 0.2, y: 0.3 }, [0, 0], level), lift);
    expect(low.y).toBeGreaterThan(0.0 + 0.2);
    expect(mid.y).toBeGreaterThan(0.3 + 0.2);
    expect(mid.y).toBeGreaterThan(low.y + 0.2);
  });

  it('webcam: hands at the very top of the picture do not put it out of sight', () => {
    const level = 0.3, lift = 0.36 * Math.min(1, level * 3);
    const top = onScreen(hold({ x: 0.2, y: 1.15 }, [0, 0], level), lift);
    expect(top.y).toBeLessThan(0.8);
    expect(top.y).toBeGreaterThan(0.4);
  });

  it('mouse (no hands): it hangs ahead along the aim, as before', () => {
    for (const level of [0, 0.5, 1]) {
      const aim = ray(0, 0);
      const flat = new THREE.Vector3(aim.x, 0, aim.z).normalize();
      const want = player.clone().addScaledVector(flat, 30).add(new THREE.Vector3(0, 17 + starRadius(level) * 0.75, 0));
      expect(hold(null, [0, 0], level).distanceTo(want)).toBeLessThan(1e-9);
    }
  });
});

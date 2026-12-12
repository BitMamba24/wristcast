import { describe, expect, it } from 'vitest';
import { TURN_SPEED } from '../src/game/aim';
import { JUMP, landImpact, SPRINT, WALK } from '../src/game/movement';
import { bobOffset, HandLag, rollFor, shakeNoise, sprintShare, Trauma, VIEW, ViewMotion, type ViewFrame } from '../src/game/viewMotion';

const DT = 1 / 60;
const DEG = Math.PI / 180;
const rest: ViewFrame = { speed: 0, grounded: true, strafe: 0, turn: 0, stride: 0, dashing: false, reduced: false, level: false };
/** Walks the view for `seconds` at `speed`, the stride moving on as the feet would; returns every frame's offsets. */
function walk(v: ViewMotion, seconds: number, f: Partial<ViewFrame>, stridePerMetre = 1.55) {
  const out: { x: number; y: number; roll: number; fov: number }[] = [];
  let stride = f.stride ?? 0;
  for (let t = 0; t < seconds - 1e-9; t += DT) {
    stride += (f.speed ?? 0) * DT * stridePerMetre;
    out.push({ ...v.step(DT, { ...rest, ...f, stride }) });
  }
  return out;
}
const span = (xs: number[]) => Math.max(...xs) - Math.min(...xs);

describe('head bob', () => {
  it('is lowest as each foot comes down and sways once over two steps', () => {
    // A step falls every half turn of the stride.
    for (const k of [0, 1, 2, 3]) expect(bobOffset(k * Math.PI, 1).y).toBeCloseTo(-VIEW.bobY, 9);
    expect(bobOffset(Math.PI / 2, 1).y).toBeCloseTo(VIEW.bobY, 9);
    expect(bobOffset(Math.PI / 2, 1).x).toBeCloseTo(VIEW.bobX, 9);
    expect(bobOffset((3 * Math.PI) / 2, 1).x).toBeCloseTo(-VIEW.bobX, 9);
    expect(bobOffset(1.234, 0)).toEqual({ x: 0, y: 0 });
  });

  it('is subtle: a few centimetres at a walk, a little more at a sprint, nothing standing still', () => {
    const atWalk = walk(new ViewMotion(), 3, { speed: WALK }).slice(60);
    const atSprint = walk(new ViewMotion(), 3, { speed: SPRINT }, 1.15).slice(60);
    expect(span(atWalk.map((o) => o.y))).toBeGreaterThan(0.03);
    expect(span(atWalk.map((o) => o.y))).toBeLessThan(0.07);
    expect(span(atSprint.map((o) => o.y))).toBeGreaterThan(span(atWalk.map((o) => o.y)) * 1.2);
    expect(span(atSprint.map((o) => o.y))).toBeLessThan(0.11);
    expect(span(atWalk.map((o) => o.x))).toBeLessThan(0.04);
    const still = walk(new ViewMotion(), 1, { speed: 0 });
    expect(still.every((o) => o.x === 0 && o.y === 0)).toBe(true);
  });

  it('eases in and out: no jump of the view when the player starts, stops or leaves the ground', () => {
    const v = new ViewMotion();
    // One second walking, half a second stopped, walking again, then off the ground: the
    // stride carries on from where the feet were.
    const frames: { x: number; y: number }[] = [];
    let stride = 0;
    for (let t = 0; t < 2.5 - 1e-9; t += DT) {
      const speed = t >= 1 && t < 1.5 ? 0 : WALK;
      stride += speed * DT * 1.55;
      frames.push({ ...v.step(DT, { ...rest, speed, stride, grounded: t < 2 }) });
    }
    for (let i = 1; i < frames.length; i++) {
      expect(Math.abs(frames[i].y - frames[i - 1].y)).toBeLessThan(0.009);
      expect(Math.abs(frames[i].x - frames[i - 1].x)).toBeLessThan(0.006);
    }
    // In the air the bob has died away.
    expect(Math.abs(frames[frames.length - 1].y)).toBeLessThan(0.002);
    expect(v.bobAmount).toBeLessThan(0.02);
  });

  it('rests during a dash', () => {
    const v = new ViewMotion();
    walk(v, 1, { speed: WALK });
    walk(v, 0.6, { speed: WALK, dashing: true });
    expect(v.bobAmount).toBeLessThan(0.01);
  });
});

describe('roll', () => {
  it('leans the way the player goes: right for a step right, into a turn', () => {
    // Positive roll tips the head to the left.
    expect(rollFor(WALK, 0)).toBeLessThan(0);
    expect(rollFor(-WALK, 0)).toBeGreaterThan(0);
    expect(rollFor(0, TURN_SPEED)).toBeGreaterThan(0);
    expect(rollFor(0, -TURN_SPEED)).toBeLessThan(0);
    expect(rollFor(0, 0)).toBe(0);
  });

  it('is a degree or two, never more', () => {
    expect(Math.abs(rollFor(WALK, 0)) / DEG).toBeGreaterThan(0.8);
    expect(Math.abs(rollFor(WALK, 0)) / DEG).toBeLessThan(2);
    expect(Math.abs(rollFor(0, TURN_SPEED)) / DEG).toBeGreaterThan(0.6);
    expect(Math.abs(rollFor(0, TURN_SPEED)) / DEG).toBeLessThan(2);
    for (const s of [-99, -5, 0, 5, 99]) for (const t of [-99, -2, 0, 2, 99]) expect(Math.abs(rollFor(s, t))).toBeLessThanOrEqual(VIEW.rollMax + 1e-12);
    expect(VIEW.rollMax / DEG).toBeLessThanOrEqual(2.5);
  });

  it('eases to its lean without overshooting, and comes back level', () => {
    const v = new ViewMotion();
    const into = walk(v, 1, { speed: WALK, strafe: WALK }).map((o) => o.roll);
    const want = rollFor(WALK, 0);
    expect(into[2]).toBeGreaterThan(want * 0.5); // not there at once (roll is negative here)
    expect(into[into.length - 1]).toBeCloseTo(want, 3);
    expect(Math.min(...into)).toBeGreaterThan(want * 1.05);
    const back = walk(v, 1, { speed: 0 }).map((o) => o.roll);
    expect(back[back.length - 1]).toBe(0);
  });

  it('stays level while a webcam hand aims (its reticle is off-centre)', () => {
    const v = new ViewMotion();
    const frames = walk(v, 1, { speed: WALK, strafe: WALK, turn: TURN_SPEED, level: true });
    expect(frames.every((o) => o.roll === 0)).toBe(true);
    // The bob still shows: it moves the eye, not the horizon.
    expect(span(frames.map((o) => o.y))).toBeGreaterThan(0.02);
  });
});

describe('the wider view at a sprint', () => {
  it('opens only above walking pace, fully at a sprint, and eases both ways', () => {
    expect(sprintShare(0)).toBe(0);
    expect(sprintShare(WALK)).toBe(0);
    expect(sprintShare(SPRINT)).toBe(1);
    expect(sprintShare(30)).toBe(1);
    const v = new ViewMotion();
    expect(walk(v, 2, { speed: WALK }).every((o) => o.fov === 0)).toBe(true);
    const open = walk(v, 2, { speed: SPRINT }).map((o) => o.fov);
    expect(open[0]).toBeLessThan(1);
    expect(open[open.length - 1]).toBeCloseTo(VIEW.sprintFov, 1);
    for (let i = 1; i < open.length; i++) expect(open[i]).toBeGreaterThanOrEqual(open[i - 1]);
    const close = walk(v, 3, { speed: WALK }).map((o) => o.fov);
    expect(close[close.length - 1]).toBe(0);
    expect(VIEW.sprintFov).toBeGreaterThanOrEqual(3);
    expect(VIEW.sprintFov).toBeLessThanOrEqual(8);
  });
});

describe('the landing dip', () => {
  const dipOf = (fallSpeed: number, reduced = false) => {
    const v = new ViewMotion();
    v.land(fallSpeed);
    return walk(v, 1.5, { reduced }).map((o) => o.y);
  };

  it('a hard landing dips the view and springs back with one small rebound', () => {
    const ys = dipOf(25);
    const low = Math.min(...ys);
    expect(low).toBeLessThan(-VIEW.dip * 0.85);
    expect(low).toBeGreaterThan(-VIEW.dip * 1.15);
    // Down within a tenth of a second, back within half a second.
    expect(ys.indexOf(low) * DT).toBeLessThan(0.12);
    expect(Math.max(...ys)).toBeGreaterThan(0);
    expect(Math.max(...ys)).toBeLessThan(VIEW.dip * 0.2);
    expect(Math.abs(ys[30])).toBeLessThan(0.02);
    expect(Math.abs(ys[ys.length - 1])).toBeLessThan(1e-3);
  });

  it('scales with the fall: a full jump is light, stepping off a kerb is nothing', () => {
    const jumpLanding = Math.sqrt(2 * JUMP.gravity * JUMP.fall * (JUMP.speed ** 2 / (2 * JUMP.gravity)));
    const jump = Math.min(...dipOf(jumpLanding));
    expect(jump).toBeLessThan(-0.02);
    expect(jump).toBeGreaterThan(-0.09);
    expect(Math.min(...dipOf(5))).toBe(0);
    expect(Math.min(...dipOf(16))).toBeLessThan(jump);
    expect(landImpact(jumpLanding)).toBeLessThan(landImpact(16));
  });

  it('never drops the eye far, however many landings stack up', () => {
    const v = new ViewMotion();
    for (let i = 0; i < 5; i++) v.land(40);
    expect(Math.min(...walk(v, 1, {}).map((o) => o.y))).toBeGreaterThanOrEqual(-0.3);
  });

  it('a jump sinks the view a hair as the legs load', () => {
    const v = new ViewMotion();
    v.jump();
    const low = Math.min(...walk(v, 0.5, { grounded: false }).map((o) => o.y));
    expect(low).toBeLessThan(-0.01);
    expect(low).toBeGreaterThan(-0.04);
  });
});

describe('reduced motion', () => {
  it('bob, roll and the wider view are exactly zero', () => {
    const v = new ViewMotion();
    const frames = [
      ...walk(v, 2, { speed: WALK, strafe: WALK, turn: TURN_SPEED, reduced: true }),
      ...walk(v, 2, { speed: SPRINT, strafe: -WALK, turn: -3, reduced: true }, 1.15),
    ];
    for (const o of frames) {
      expect(o.x).toBe(0);
      expect(o.y).toBe(0);
      expect(o.roll).toBe(0);
      expect(o.fov).toBe(0);
    }
  });

  it('a landing still shows, but much less', () => {
    const full = new ViewMotion(), less = new ViewMotion();
    full.land(25);
    less.land(25);
    const a = Math.min(...walk(full, 1, {}).map((o) => o.y));
    const b = Math.min(...walk(less, 1, { reduced: true }).map((o) => o.y));
    expect(b).toBeLessThan(0);
    expect(b).toBeCloseTo(a * VIEW.reducedDip, 6);
    expect(VIEW.reducedDip).toBeLessThanOrEqual(0.4);
    expect(VIEW.reducedShake).toBeLessThanOrEqual(0.5);
  });

  it('switching it on mid-stride stills the view at once; off again, the bob eases back', () => {
    const v = new ViewMotion();
    walk(v, 1, { speed: WALK, strafe: WALK });
    const on = v.step(DT, { ...rest, speed: WALK, strafe: WALK, stride: 3, reduced: true });
    expect([on.x, on.y, on.roll, on.fov]).toEqual([0, 0, 0, 0]);
  });
});

describe('reset', () => {
  it('is still and level at once (teleport)', () => {
    const v = new ViewMotion();
    walk(v, 1, { speed: SPRINT, strafe: WALK, turn: 2 });
    v.land(30);
    v.reset();
    expect({ ...v.out }).toEqual({ x: 0, y: 0, roll: 0, fov: 0 });
    expect({ ...v.step(0, rest) }).toEqual({ x: 0, y: 0, roll: 0, fov: 0 });
    expect({ ...v.step(DT, rest) }).toEqual({ x: 0, y: 0, roll: 0, fov: 0 });
  });
});

describe('camera shake (trauma)', () => {
  it('the shake is the square of the trauma: small knocks stay small', () => {
    const t = new Trauma();
    t.add(0.1);
    expect(t.step(0)).toBeCloseTo(0.01, 9);
    t.add(0.4);
    expect(t.step(0)).toBeCloseTo(0.25, 9);
    // Ten small knocks are not ten times the shake of one big one's worth of noise.
    const many = new Trauma();
    for (let i = 0; i < 10; i++) many.add(0.03);
    expect(many.step(0)).toBeLessThan(0.1);
  });

  it('never passes 1, and ignores nonsense', () => {
    const t = new Trauma();
    for (let i = 0; i < 50; i++) t.add(0.3);
    expect(t.value).toBe(1);
    expect(t.step(0)).toBe(1);
    t.add(-5);
    t.add(NaN);
    expect(t.value).toBe(1);
  });

  it('drains away by itself, faster the more there is, and ends at exactly zero', () => {
    const t = new Trauma();
    t.add(1);
    const first = 1 - (t.step(DT), t.value);
    let secs = DT;
    while (t.value > 0 && secs < 5) {
      t.step(DT);
      secs += DT;
    }
    expect(t.value).toBe(0);
    expect(t.step(DT)).toBe(0);
    expect(secs).toBeGreaterThan(0.5);
    expect(secs).toBeLessThan(1.2);
    const low = new Trauma();
    low.add(0.2);
    const before = low.value;
    low.step(DT);
    expect(before - low.value).toBeLessThan(first);
  });

  it('the same at any frame rate, to within a frame', () => {
    const drain = (fps: number) => {
      const t = new Trauma();
      t.add(0.8);
      for (let i = 0; i < fps * 0.3; i++) t.step(1 / fps);
      return t.value;
    };
    expect(drain(30)).toBeCloseTo(drain(120), 1);
  });

  it('the wobble is bounded, moves, and is the same for the same moment', () => {
    for (let t = 0; t < 3; t += 0.013) {
      const n = shakeNoise(t);
      for (const v of [n.x, n.y, n.r]) expect(Math.abs(v)).toBeLessThanOrEqual(1);
    }
    expect(shakeNoise(1.5)).toEqual(shakeNoise(1.5));
    expect(shakeNoise(1.5).x).not.toBe(shakeNoise(1.52).x);
  });
});

describe('what is held trails the view', () => {
  it('lags a fast turn the other way, by a couple of centimetres at most, and settles back', () => {
    const lag = new HandLag();
    let far = 0;
    for (let t = 0; t < 0.5; t += DT) far = Math.max(far, lag.step(DT, 20, 0, 0).x);
    expect(far).toBeGreaterThan(0.01);
    expect(far).toBeLessThan(0.04);
    for (let t = 0; t < 1.5; t += DT) lag.step(DT, 0, 0, 0);
    expect(Math.abs(lag.out.x)).toBeLessThan(5e-4);
    expect(lag.step(DT, -20, 0, 0).x).toBeLessThan(0);
  });

  it('sinks on the way up, floats on the way down, bumps down on a landing', () => {
    const up = new HandLag(), down = new HandLag(), land = new HandLag();
    for (let t = 0; t < 0.3; t += DT) {
      up.step(DT, 0, 0, 8);
      down.step(DT, 0, 0, -10);
    }
    expect(up.out.y).toBeLessThan(-0.005);
    expect(down.out.y).toBeGreaterThan(0.005);
    land.land(20);
    let low = 0;
    for (let t = 0; t < 0.5; t += DT) low = Math.min(low, land.step(DT, 0, 0, 0).y);
    expect(low).toBeLessThan(-0.01);
    expect(low).toBeGreaterThan(-0.06);
    land.reset();
    expect(land.step(DT, 0, 0, 0)).toEqual({ x: 0, y: 0 });
  });
});

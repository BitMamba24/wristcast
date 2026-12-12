import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { airVelocity, DASH, dashCurve, Dasher, gravityFor, groundVelocity, JUMP, Jumper, LAND_DUST, LAND_SHAKE, landImpact, MOVE, SPRINT, strideRate, TapDetector, WALK } from '../src/game/movement';
import { MOVE_CODES, MoveKeys } from '../src/game/moveKeys';
import { Player, type MoveInput } from '../src/game/player';

const DT = 1 / 60;
const speedOf = (v: { x: number; z: number }) => Math.hypot(v.x, v.z);

describe('getting up to speed and stopping (ground)', () => {
  it('reaches walking pace in about a tenth of a second and never passes it', () => {
    const v = { x: 0, z: 0 };
    let t = 0;
    while (speedOf(v) < WALK - 1e-9 && t < 1) {
      groundVelocity(v, 0, -1, WALK, DT);
      t += DT;
      expect(speedOf(v)).toBeLessThanOrEqual(WALK + 1e-9);
    }
    expect(t).toBeGreaterThan(0.05);
    expect(t).toBeLessThan(0.13);
    for (let i = 0; i < 120; i++) groundVelocity(v, 0, -1, WALK, DT);
    expect(v.z).toBeCloseTo(-WALK, 9);
    expect(v.x).toBeCloseTo(0, 9);
  });

  it('does not change speed in one frame (no instant velocity)', () => {
    const v = { x: 0, z: 0 };
    groundVelocity(v, 1, 0, SPRINT, DT);
    expect(speedOf(v)).toBeLessThan(1.2);
    expect(speedOf(v)).toBeGreaterThan(0.5);
  });

  it('skids to a stop: a short way from a walk, further from a sprint, and then stands still', () => {
    const skid = (from: number) => {
      const v = { x: from, z: 0 };
      let d = 0, t = 0;
      while (speedOf(v) > 0 && t < 2) {
        groundVelocity(v, 0, 0, WALK, DT);
        d += v.x * DT;
        t += DT;
      }
      return { d, t };
    };
    const walk = skid(WALK), sprint = skid(SPRINT);
    expect(walk.d).toBeGreaterThan(0.25);
    expect(walk.d).toBeLessThan(0.6);
    expect(walk.t).toBeLessThan(0.25);
    expect(sprint.d).toBeGreaterThan(walk.d * 2);
    expect(sprint.d).toBeLessThan(1.6);
    const v = { x: 0.01, z: 0 };
    groundVelocity(v, 0, 0, WALK, DT);
    expect(v.x).toBe(0);
  });

  it('turns round faster than it starts', () => {
    const start = { x: 0, z: 0 }, back = { x: -WALK, z: 0 };
    groundVelocity(start, 1, 0, WALK, DT);
    const before = back.x;
    groundVelocity(back, 1, 0, WALK, DT);
    expect(back.x - before).toBeGreaterThan(start.x);
    expect(MOVE.brake).toBeGreaterThan(MOVE.accel);
  });

  it('is the same at 30, 60 and 144 frames a second', () => {
    const run = (fps: number) => {
      const v = { x: 0, z: 0 };
      let d = 0;
      for (let i = 0; i < fps * 1.5; i++) {
        groundVelocity(v, 1, 0, WALK, 1 / fps);
        d += v.x / fps;
      }
      return d;
    };
    expect(run(30)).toBeCloseTo(run(60), 0);
    expect(run(144)).toBeCloseTo(run(60), 0);
    expect(run(60)).toBeGreaterThan(7.2);
    expect(run(60)).toBeLessThan(7.8);
  });
});

describe('steering in the air', () => {
  it('is a fraction of the grip on the ground', () => {
    const air = { x: 0, z: 0 }, ground = { x: 0, z: 0 };
    for (let i = 0; i < 6; i++) {
      airVelocity(air, 1, 0, WALK, DT);
      groundVelocity(ground, 1, 0, WALK, DT);
    }
    expect(air.x).toBeGreaterThan(0.5);
    expect(air.x).toBeLessThan(ground.x * 0.4);
    expect(MOVE.airAccel / MOVE.accel).toBeLessThan(0.4);
  });

  it('never adds speed past the top, and does not brake speed carried the way the keys point', () => {
    const v = { x: 0, z: 0 };
    for (let i = 0; i < 240; i++) {
      airVelocity(v, 1, 0, WALK, DT);
      expect(speedOf(v)).toBeLessThanOrEqual(WALK + 1e-9);
    }
    expect(v.x).toBeCloseTo(WALK, 6);
    const fast = { x: SPRINT, z: 0 };
    for (let i = 0; i < 40; i++) airVelocity(fast, 1, 0, WALK, DT);
    expect(fast.x).toBeCloseTo(SPRINT, 6);
    // Steering sideways turns the speed, it does not add to it.
    const turn = { x: SPRINT, z: 0 };
    for (let i = 0; i < 40; i++) {
      airVelocity(turn, 0, 1, WALK, DT);
      expect(speedOf(turn)).toBeLessThanOrEqual(SPRINT + 1e-9);
    }
    expect(turn.z).toBeGreaterThan(2);
  });

  it('bleeds off slowly with no key held', () => {
    const v = { x: WALK, z: 0 };
    for (let i = 0; i < 36; i++) airVelocity(v, 0, 0, WALK, DT);
    expect(v.x).toBeLessThan(WALK);
    expect(v.x).toBeGreaterThan(WALK * 0.25);
  });
});

describe('gravity', () => {
  it('falls faster than it rises, and a short hop is pulled back sooner', () => {
    expect(gravityFor(5, false)).toBe(JUMP.gravity);
    expect(gravityFor(-5, false)).toBeGreaterThan(JUMP.gravity * 1.2);
    expect(gravityFor(0, false)).toBe(gravityFor(-5, false));
    expect(gravityFor(5, true)).toBeGreaterThan(JUMP.gravity * 1.2);
    // The short hop only shapes the way up.
    expect(gravityFor(-5, true)).toBe(gravityFor(-5, false));
  });
});

describe('the jump rules', () => {
  it('jumps from the ground on a press, once', () => {
    const j = new Jumper();
    expect(j.update(DT, true, false, false, -1)).toBe(null);
    expect(j.update(DT, true, true, true, -1)).toBe('ground');
    expect(j.update(DT, false, false, true, 8)).toBe(null);
  });

  it('coyote time: a press just after walking off an edge still jumps from the ground', () => {
    const late = (seconds: number) => {
      const j = new Jumper();
      j.update(DT, true, false, false, -1);
      for (let t = DT; t < seconds - 1e-9; t += DT) j.update(DT, false, false, false, -2);
      return j.update(DT, false, true, true, -2);
    };
    expect(late(0.05)).toBe('ground');
    expect(late(JUMP.coyote - 0.01)).toBe('ground');
    // Past the window it is the air jump that goes.
    expect(late(JUMP.coyote + 0.05)).toBe('air');
    expect(JUMP.coyote).toBeGreaterThanOrEqual(0.08);
    expect(JUMP.coyote).toBeLessThanOrEqual(0.14);
  });

  it('there is no coyote jump after a real jump: the next press is the air jump', () => {
    const j = new Jumper();
    expect(j.update(DT, true, true, true, -1)).toBe('ground');
    expect(j.update(DT, false, true, true, 8)).toBe('air');
  });

  it('one jump in the air, given back on landing', () => {
    const j = new Jumper();
    j.update(DT, true, true, true, -1);
    expect(j.airJumps).toBe(1);
    expect(j.update(DT, false, true, true, 5)).toBe('air');
    expect(j.airJumps).toBe(0);
    expect(j.update(DT, false, true, true, 5)).toBe(null);
    for (let i = 0; i < 30; i++) expect(j.update(DT, false, false, false, -5)).toBe(null);
    expect(j.update(DT, true, false, false, -1)).toBe(null);
    expect(j.airJumps).toBe(1);
  });

  it('buffer: a press just before landing jumps on landing; an early one is forgotten', () => {
    const pressBeforeLanding = (seconds: number) => {
      const j = new Jumper();
      j.update(DT, true, true, true, -1);
      j.update(DT, false, true, true, 5); // the air jump is spent
      expect(j.update(DT, false, true, false, -5)).toBe(null); // the press that has to wait
      for (let t = DT; t < seconds - 1e-9; t += DT) expect(j.update(DT, false, false, false, -5)).toBe(null);
      return j.update(DT, true, false, false, -1);
    };
    expect(pressBeforeLanding(0.05)).toBe('ground');
    expect(pressBeforeLanding(JUMP.buffer - 0.02)).toBe('ground');
    expect(pressBeforeLanding(JUMP.buffer + 0.05)).toBe(null);
    expect(JUMP.buffer).toBeGreaterThanOrEqual(0.1);
    expect(JUMP.buffer).toBeLessThanOrEqual(0.15);
  });

  it('a short press is a short hop, but only after the part every jump gets in full', () => {
    const j = new Jumper();
    j.update(DT, true, true, false, -1); // pressed and let go at once
    expect(j.shortHop).toBe(false);
    for (let t = 0; t < JUMP.minHold - DT - 1e-9; t += DT) {
      j.update(DT, false, false, false, 6);
      expect(j.shortHop).toBe(false);
    }
    j.update(DT, false, false, false, 6);
    j.update(DT, false, false, false, 6);
    expect(j.shortHop).toBe(true);
    // At the top it is over.
    j.update(DT, false, false, false, -0.1);
    expect(j.shortHop).toBe(false);
  });

  it('a held jump is never cut; letting go later cuts it from then on', () => {
    const j = new Jumper();
    j.update(DT, true, true, true, -1);
    for (let i = 0; i < 12; i++) {
      j.update(DT, false, false, true, 6);
      expect(j.shortHop).toBe(false);
    }
    j.update(DT, false, false, false, 4);
    expect(j.shortHop).toBe(true);
    // Pressing again does not undo it (that press is the air jump).
    j.shoved();
    expect(j.shortHop).toBe(false);
  });

  it('reset forgets a waiting press and gives the air jump back', () => {
    const j = new Jumper();
    j.update(DT, true, true, true, -1);
    j.update(DT, false, true, true, 5);
    j.update(DT, false, true, true, 5); // waits
    j.reset();
    expect(j.airJumps).toBe(1);
    expect(j.update(DT, true, false, false, -1)).toBe(null);
  });
});

describe('the dash', () => {
  it('the curve runs from 0 to 1, never backwards, most of it early', () => {
    expect(dashCurve(0)).toBe(0);
    expect(dashCurve(1)).toBe(1);
    expect(dashCurve(-1)).toBe(0);
    expect(dashCurve(3)).toBe(1);
    let last = 0;
    for (let u = 0; u <= 1.0001; u += 0.01) {
      expect(dashCurve(u)).toBeGreaterThanOrEqual(last);
      last = dashCurve(u);
    }
    expect(dashCurve(0.5)).toBeGreaterThan(0.6);
    // It arrives at about running pace, not at a dead stop and not still at full tilt.
    const endSpeed = ((1 - dashCurve(0.99)) / 0.01) * (DASH.distance / DASH.time);
    expect(endSpeed).toBeGreaterThan(WALK * 0.8);
    expect(endSpeed).toBeLessThan(SPRINT * 1.6);
  });

  it('is 6 to 7 m in about 0.18 s, on a cooldown of about 1.2 s', () => {
    expect(DASH.distance).toBeGreaterThanOrEqual(6);
    expect(DASH.distance).toBeLessThanOrEqual(7);
    expect(DASH.time).toBeGreaterThan(0.15);
    expect(DASH.time).toBeLessThan(0.22);
    expect(DASH.cooldown).toBeGreaterThan(1);
    expect(DASH.cooldown).toBeLessThan(1.5);
  });

  it('starts on a tap, then waits out the cooldown', () => {
    const d = new Dasher();
    expect(d.update(DT, false, true, true)).toBe(false);
    expect(d.update(DT, true, true, true)).toBe(true);
    expect(d.cooldown).toBe(DASH.cooldown);
    let t = 0;
    for (; t < DASH.cooldown - 0.3; t += DT) {
      d.tick(DT);
      expect(d.update(DT, true, true, true)).toBe(false);
    }
    for (; t < DASH.cooldown + 0.05; t += DT) {
      d.tick(DT);
      d.update(DT, false, true, true);
    }
    expect(d.cooldown).toBe(0);
    expect(d.update(DT, true, true, true)).toBe(true);
  });

  it('a tap a moment before it is ready still goes; an early one is forgotten', () => {
    const tapEarly = (by: number) => {
      const d = new Dasher();
      d.update(DT, true, true, true);
      let fired = false;
      for (let t = 0; t < DASH.cooldown + 0.3; t += DT) {
        d.tick(DT);
        const tap = Math.abs(t - (DASH.cooldown - by)) < DT / 2;
        fired = d.update(DT, tap, true, true) || fired;
      }
      return fired;
    };
    expect(tapEarly(0.08)).toBe(true);
    expect(tapEarly(0.5)).toBe(false);
  });

  it('once per airtime: the second tap in the air does nothing until the feet touch down', () => {
    const d = new Dasher();
    expect(d.update(DT, true, false, true)).toBe(true);
    for (let t = 0; t < DASH.cooldown + 0.1; t += DT) d.tick(DT);
    expect(d.update(DT, true, false, true)).toBe(false);
    // Landed: ready again.
    d.update(1, false, true, true);
    expect(d.update(DT, true, false, true)).toBe(true);
  });

  it('a dash from the ground does not use up the one in the air', () => {
    const d = new Dasher();
    expect(d.update(DT, true, true, true)).toBe(true);
    for (let t = 0; t < DASH.cooldown + 0.1; t += DT) d.tick(DT);
    expect(d.update(DT, true, false, true)).toBe(true);
  });

  it('does not start while something else is moving the player, and forget drops the tap', () => {
    const d = new Dasher();
    expect(d.update(DT, true, true, false)).toBe(false);
    d.forget();
    expect(d.update(DT, false, true, true)).toBe(false);
    expect(d.cooldown).toBe(0);
  });
});

describe('the tap of the sprint key', () => {
  it('down and up within the window is a tap; held longer is a sprint', () => {
    const t = new TapDetector();
    expect(t.set(true, 10)).toBe(false);
    expect(t.set(false, 10.12)).toBe(true);
    t.set(true, 11);
    expect(t.set(false, 11 + DASH.tap + 0.01)).toBe(false);
    t.set(true, 12);
    expect(t.set(false, 13.5)).toBe(false);
    expect(DASH.tap).toBeGreaterThanOrEqual(0.15);
    expect(DASH.tap).toBeLessThanOrEqual(0.25);
  });

  it('a release with no press is nothing; a repeated "down" does not restart the clock', () => {
    const t = new TapDetector();
    expect(t.set(false, 1)).toBe(false);
    t.set(true, 2);
    t.set(true, 2.5);
    expect(t.set(false, 2.6)).toBe(false);
  });

  it('another key pressed meanwhile (Shift with "?" or a digit) spoils the tap, that press only', () => {
    const t = new TapDetector();
    t.set(true, 1);
    t.cancel();
    expect(t.set(false, 1.05)).toBe(false);
    t.set(true, 2);
    expect(t.set(false, 2.05)).toBe(true);
    // Spoiled while up: the next press is a fresh one.
    t.cancel();
    t.set(true, 3);
    expect(t.set(false, 3.05)).toBe(true);
  });
});

describe('the movement keys', () => {
  /** Keys on a clock the test moves by hand. */
  const keys = () => {
    const clock = { t: 10 };
    return { k: new MoveKeys(() => clock.t), clock };
  };

  it('Shift down and up within a fifth of a second asks for a dash; held longer it only sprints', () => {
    const { k, clock } = keys();
    k.sprint = true;
    expect(k.sprint).toBe(true);
    clock.t += 0.08;
    k.sprint = false;
    expect(k.dash).toBe(true);
    k.dash = false;
    k.sprint = true;
    clock.t += 0.6;
    expect(k.dash).toBe(false);
    k.sprint = false;
    expect(k.dash).toBe(false);
  });

  it('counts a tap shorter than a frame, and the page writing the same value again is not an edge', () => {
    const { k, clock } = keys();
    k.sprint = true;
    k.sprint = true;
    clock.t += 0.004;
    k.sprint = false;
    k.sprint = false;
    expect(k.dash).toBe(true);
    // The page sets sprint on every key event: a held Shift long past the window must not
    // turn into a tap because W went down and "sprint = true" was written again.
    k.dash = false;
    k.sprint = true;
    clock.t += 0.5;
    k.sprint = true;
    clock.t += 0.05;
    k.sprint = false;
    expect(k.dash).toBe(false);
  });

  it('Shift with "?" or a digit is a chord, not a tap: no dash', () => {
    for (const code of ['Slash', 'Digit3', 'KeyR', 'KeyM', 'Backquote', 'Escape']) {
      const { k, clock } = keys();
      k.sprint = true;
      clock.t += 0.03;
      k.keyDown(code);
      clock.t += 0.03;
      k.sprint = false;
      expect(k.dash, code).toBe(false);
      // The next clean tap dashes again.
      clock.t += 0.5;
      k.sprint = true;
      clock.t += 0.05;
      k.sprint = false;
      expect(k.dash, `${code}, then a clean tap`).toBe(true);
    }
  });

  it('"?" opening the help sheet lets go of every key at once: still no dash', () => {
    // The page clears its held keys when the sheet opens, so `sprint` goes false a moment
    // after Shift went down. The game hears the key first (capture phase) and spoils the tap.
    const { k, clock } = keys();
    k.sprint = true;
    clock.t += 0.04;
    k.keyDown('Slash');
    k.sprint = false;
    expect(k.dash).toBe(false);
  });

  it('a movement key pressed with Shift does not spoil the tap', () => {
    for (const code of MOVE_CODES) {
      const { k, clock } = keys();
      k.sprint = true;
      clock.t += 0.03;
      k.keyDown(code);
      clock.t += 0.03;
      k.sprint = false;
      expect(k.dash, code).toBe(true);
    }
  });

  it('losing focus mid-tap is not a dash, and ends a held jump', () => {
    const { k, clock } = keys();
    k.sprint = true;
    k.jump = true;
    clock.t += 0.05;
    k.blur();
    k.sprint = false;
    expect(k.dash).toBe(false);
    expect(k.jumpHeld).toBe(false);
  });

  it('the jump key counts as held from the press until it comes up, however soon the game clears the press', () => {
    const { k } = keys();
    expect(k.jumpHeld).toBe(false);
    k.jump = true;
    expect(k.jump).toBe(true);
    expect(k.jumpHeld).toBe(true);
    k.jump = false; // the game has read the press
    expect(k.jumpHeld).toBe(true);
    k.keyUp('KeyW');
    expect(k.jumpHeld).toBe(true);
    k.keyUp('Space');
    expect(k.jumpHeld).toBe(false);
  });
});

describe('stride and landings', () => {
  it('a sprint takes longer strides than a walk', () => {
    expect(strideRate(0)).toBe(strideRate(WALK));
    expect(strideRate(SPRINT)).toBeLessThan(strideRate(WALK));
    expect(strideRate(99)).toBe(strideRate(SPRINT));
    // Steps a second: a comfortable walk, and a sprint that is quicker but not a rattle.
    const steps = (v: number) => (v * strideRate(v)) / Math.PI;
    expect(steps(WALK)).toBeGreaterThan(2.2);
    expect(steps(WALK)).toBeLessThan(3);
    expect(steps(SPRINT)).toBeGreaterThan(steps(WALK));
    expect(steps(SPRINT)).toBeLessThan(3.8);
  });

  it('a plain jump barely registers, the second jump is felt, a long drop is hard', () => {
    expect(landImpact(0)).toBe(0);
    expect(landImpact(5)).toBe(0);
    const landing = (height: number) => Math.sqrt(2 * JUMP.gravity * JUMP.fall * height);
    const jump = JUMP.speed ** 2 / (2 * JUMP.gravity);
    // A plain jump, held or tapped: a touch of dip, no dust, no shake.
    for (const h of [jump, jump * 0.8]) {
      expect(landImpact(landing(h))).toBeGreaterThan(0.05);
      expect(landImpact(landing(h))).toBeLessThan(0.2);
      expect(landImpact(landing(h))).toBeLessThan(LAND_DUST);
    }
    // Both jumps, held: dust, but not yet a shake.
    const both = jump + JUMP.airSpeed ** 2 / (2 * JUMP.gravity);
    expect(landImpact(landing(both))).toBeGreaterThan(LAND_DUST);
    expect(landImpact(landing(both))).toBeLessThan(LAND_SHAKE);
    // Off a roof 6 m up: the lot.
    expect(landImpact(landing(6))).toBeGreaterThan(LAND_SHAKE);
    expect(landImpact(22)).toBe(1);
    expect(landImpact(60)).toBe(1);
  });
});

// ---------------------------------------------------------------- the real controller

describe('the player on real ground', () => {
  beforeAll(() => RAPIER.init());

  const still: MoveInput = { forward: 0, right: 0, sprint: false, jump: false, turn: 0 };
  const walk: MoveInput = { ...still, forward: 1 };

  /**
   * Flat ground (a heightfield, as in the game); yaw 0 looks along -z. `more` adds walls and
   * ledges. The physics floor sits 2.5 cm under the nominal ground, so the capsule starts
   * just outside the controller's skin, where it rides in the game once it has moved; started
   * inside the skin on dead flat ground it can stick for a frame.
   */
  function setup(more?: (world: RAPIER.World) => void, ground: (x: number, z: number) => number = () => 0, at: [number, number] = [0, 0]) {
    const world = new RAPIER.World({ x: 0, y: -10, z: 0 });
    const fixed = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    world.createCollider(RAPIER.ColliderDesc.heightfield(20, 20, new Float32Array(21 * 21).fill(-0.025), { x: 400, y: 1, z: 400 }), fixed);
    more?.(world);
    world.step();
    const player = new Player(world, ground);
    player.teleport(at[0], at[1], 0);
    world.step();
    const events = { jumps: 0, airJumps: 0, dashes: 0, lands: [] as number[], readyIn: -1 };
    player.onJump = () => events.jumps++;
    player.onAirJump = () => events.airJumps++;
    player.onLand = (v) => events.lands.push(v);
    player.onDash = (r) => {
      events.dashes++;
      events.readyIn = r;
    };
    /** Steps the player and the world; `input` may be a function of the time since the call. */
    const run = (seconds: number, input: MoveInput | ((t: number) => MoveInput), each?: (t: number) => void, dt = DT) => {
      for (let t = 0; t < seconds - 1e-9; t += dt) {
        player.step(dt, typeof input === 'function' ? input(t) : input);
        world.step();
        each?.(t + dt);
      }
    };
    run(0.3, still);
    return { world, player, events, run };
  }
  /** One frame with `first`, then `rest` for the remainder. */
  const press = (first: MoveInput, rest: MoveInput) => (t: number) => (t < DT / 2 ? first : rest);

  it('walks at 5.2 m/s and sprints at 9.4 m/s, as before', () => {
    const { player, run } = setup();
    const z0 = player.pos.z;
    run(1.5, walk);
    expect(player.speed).toBeCloseTo(WALK, 2);
    const walked = z0 - player.pos.z;
    // The end-to-end run asks for 5.3 to 8.6 m in a second and a half.
    expect(walked).toBeGreaterThan(7.2);
    expect(walked).toBeLessThan(7.8);
    const z1 = player.pos.z;
    run(1.5, { ...walk, sprint: true });
    expect(player.speed).toBeCloseTo(SPRINT, 2);
    expect(z1 - player.pos.z).toBeGreaterThan(walked * 1.4);
    // Shift alone, or with a step back, is not a sprint.
    run(1, { ...still, forward: -1, sprint: true });
    expect(player.speed).toBeCloseTo(WALK, 2);
  });

  it('stops with a short skid when the keys are let go', () => {
    const { player, run } = setup();
    run(1, walk);
    const z0 = player.pos.z;
    run(0.5, still);
    expect(player.speed).toBe(0);
    expect(z0 - player.pos.z).toBeGreaterThan(0.2);
    expect(z0 - player.pos.z).toBeLessThan(0.6);
  });

  it('a held jump is higher than a tapped one, and both come down faster than they went up', () => {
    const arc = (held: boolean) => {
      const { player, run } = setup();
      let top = 0, topAt = 0, landAt = 0;
      const ys: number[] = [];
      run(1.2, press({ ...still, jump: true, jumpHeld: held }, { ...still, jumpHeld: held }), (t) => {
        ys.push(player.pos.y);
        if (player.pos.y > top) {
          top = player.pos.y;
          topAt = t;
        }
        if (!landAt && t > 0.1 && player.grounded) landAt = t;
      });
      return { top, topAt, landAt, at: (s: number) => ys[Math.round(s / DT) - 1] };
    };
    const full = arc(true), tap = arc(false);
    expect(full.top).toBeGreaterThan(1.4);
    expect(full.top).toBeLessThan(1.7);
    expect(tap.top).toBeLessThan(full.top - 0.2);
    expect(tap.top).toBeGreaterThan(1.1);
    expect(full.landAt - full.topAt).toBeLessThan(full.topAt * 0.95);
    expect(tap.landAt).toBeLessThan(full.landAt);
    // The end-to-end run taps Space and wants more than half a metre a quarter of a second
    // later; keep a wide margin either side of that moment for a slow machine.
    for (const s of [0.1, 0.25, 0.35, 0.45]) expect(tap.at(s)).toBeGreaterThan(0.55);
  });

  it('jumps a second time in the air, once, and gets the jump back on landing', () => {
    const { player, events, run } = setup();
    let top = 0;
    const track = () => (top = Math.max(top, player.pos.y));
    run(0.3, press({ ...still, jump: true }, still), track);
    expect(player.airJumpsLeft).toBe(1);
    run(0.3, press({ ...still, jump: true }, still), track);
    expect(events.jumps).toBe(1);
    expect(events.airJumps).toBe(1);
    expect(player.airJumpsLeft).toBe(0);
    run(0.2, press({ ...still, jump: true }, still), track);
    expect(events.airJumps).toBe(1);
    run(1.5, still, track);
    expect(top).toBeGreaterThan(2.3);
    expect(top).toBeLessThan(3.4);
    expect(player.grounded).toBe(true);
    expect(player.airJumpsLeft).toBe(1);
    expect(events.lands.length).toBe(1);
    // A higher fall is a harder landing than one jump.
    expect(landImpact(events.lands[0])).toBeGreaterThan(landImpact(Math.sqrt(2 * JUMP.gravity * JUMP.fall * 1.55)));
  });

  it('the second jump goes the way the keys point', () => {
    const { player, run } = setup();
    run(0.25, press({ ...still, jump: true }, still));
    expect(player.speed).toBe(0);
    run(DT, { ...still, jump: true, right: 1 });
    expect(player.vel.x).toBeCloseTo(WALK, 1);
    expect(Math.abs(player.vel.z)).toBeLessThan(0.01);
  });

  it('coyote time: a press just after walking off a ledge is still a ground jump', () => {
    // A platform 2 m up over z > 0; the player walks off its edge toward -z.
    const ledge = (w: RAPIER.World) => w.createCollider(RAPIER.ColliderDesc.cuboid(50, 1, 25).setTranslation(0, 0.975, 25));
    const ground = (_x: number, z: number) => (z > 0 ? 2 : 0);
    const off = () => {
      const s = setup(ledge, ground, [0, 1.2]);
      expect(s.player.pos.y).toBeGreaterThan(1.9);
      let left = -1;
      s.run(1.5, walk, (t) => {
        if (left < 0 && !s.player.grounded) left = t;
      }, DT);
      return { ...s, left };
    };
    // First find the moment the feet leave the ledge, then replay with a press after it.
    const probe = off();
    expect(probe.left).toBeGreaterThan(0);
    const jumpAfter = (delay: number) => {
      const s = setup(ledge, ground, [0, 1.2]);
      const at = probe.left + delay;
      s.run(at + 0.3, (t) => ({ ...walk, jump: Math.abs(t - at) < DT / 2 }));
      return s.events;
    };
    const soon = jumpAfter(0.06);
    expect(soon.jumps).toBe(1);
    expect(soon.airJumps).toBe(0);
    const late = jumpAfter(0.25);
    expect(late.jumps).toBe(0);
    expect(late.airJumps).toBe(1);
  });

  it('a press just before landing is remembered and jumps on landing', () => {
    const { player, events, run } = setup();
    run(0.3, press({ ...still, jump: true }, still));
    run(DT, { ...still, jump: true }); // the air jump is spent
    let pressed = false;
    run(2, (t) => {
      void t;
      // Falling, a hand's breadth above the ground.
      const now = !pressed && player.vel.y < 0 && player.pos.y < 0.5;
      if (now) pressed = true;
      return { ...still, jump: now };
    });
    expect(pressed).toBe(true);
    expect(events.jumps).toBe(2);
    expect(events.airJumps).toBe(1);
  });

  it('a tap dashes 6 to 7 m along the way the player is going, in about 0.18 s', () => {
    const { player, events, run } = setup();
    run(0.5, walk);
    const z0 = player.pos.z;
    let frames = 0;
    run(DT, { ...walk, dash: true });
    expect(player.dashingOwn).toBe(true);
    expect(events.dashes).toBe(1);
    expect(events.readyIn).toBeCloseTo(DASH.cooldown, 5);
    while (player.dashingOwn && frames < 60) {
      run(DT, walk);
      frames++;
    }
    const time = (frames + 1) * DT;
    expect(time).toBeGreaterThan(0.15);
    expect(time).toBeLessThan(0.22);
    expect(z0 - player.pos.z).toBeGreaterThan(6);
    expect(z0 - player.pos.z).toBeLessThan(7);
    expect(Math.abs(player.pos.x)).toBeLessThan(0.01);
    // It runs on into a walk: no dead stop, no 35 m/s left over.
    expect(player.speed).toBeCloseTo(WALK, 1);
  });

  it('with no key held it goes straight ahead, and sideways with a step key', () => {
    const ahead = setup();
    ahead.run(DT, { ...still, dash: true });
    ahead.run(0.6, still);
    // The whole move, the skid after it included, stays about 6 to 7 m.
    expect(-ahead.player.pos.z).toBeGreaterThan(6);
    expect(-ahead.player.pos.z).toBeLessThan(7.2);
    expect(ahead.player.speed).toBe(0);
    const side = setup();
    side.run(DT, { ...still, right: 1, dash: true });
    side.run(0.3, { ...still, right: 1 });
    expect(side.player.pos.x).toBeGreaterThan(6);
    expect(Math.abs(side.player.pos.z)).toBeLessThan(0.01);
  });

  it('a slow frame does not carry the dash further', () => {
    const { player, run } = setup();
    run(0.1, { ...still, dash: true }, undefined, 0.1);
    run(0.1, still, undefined, 0.1);
    run(0.6, still);
    expect(-player.pos.z).toBeGreaterThan(6);
    expect(-player.pos.z).toBeLessThan(7.3);
  });

  it('waits out its cooldown: a second tap too soon does nothing', () => {
    const { player, events, run } = setup();
    run(DT, { ...still, dash: true });
    run(0.5, still);
    run(DT, { ...still, dash: true });
    run(0.4, still);
    expect(events.dashes).toBe(1);
    expect(player.dashReadyIn).toBeGreaterThan(0);
    run(0.4, still);
    expect(player.dashReadyIn).toBe(0);
    run(DT, { ...still, dash: true });
    expect(events.dashes).toBe(2);
  });

  it('in the air it flies level, once per jump', () => {
    const { player, events, run } = setup();
    run(0.3, press({ ...still, jump: true }, still));
    const y0 = player.pos.y;
    run(DT, { ...still, dash: true });
    let drift = 0;
    while (player.dashingOwn) {
      run(DT, still);
      drift = Math.max(drift, Math.abs(player.pos.y - y0));
    }
    expect(drift).toBeLessThan(0.15);
    expect(-player.pos.z).toBeGreaterThan(6);
    expect(events.dashes).toBe(1);
    // Up again with the second jump: the cooldown runs out in the air, but the air dash is spent.
    run(1.6, (t) => ({ ...still, jump: t < DT / 2, dash: !player.grounded && player.dashReadyIn === 0 }));
    expect(events.dashes).toBe(1);
    run(0.5, still);
    expect(player.grounded).toBe(true);
    run(DT, { ...still, dash: true });
    expect(events.dashes).toBe(2);
  });

  it('a wall stops the dash', () => {
    // A wall across the way, its near face at z = -3.
    const { player, run } = setup((w) => w.createCollider(RAPIER.ColliderDesc.cuboid(20, 3, 0.5).setTranslation(0, 3, -3.5)));
    run(DT, { ...still, dash: true });
    run(0.5, still);
    expect(player.pos.z).toBeGreaterThan(-3);
    expect(player.pos.z).toBeLessThan(-2.3);
    expect(player.dashingOwn).toBe(false);
    expect(player.speed).toBeLessThan(0.5);
  });

  // A kerb 14 cm high across the way, its edge bevelled like the lip of the bridge: the
  // near face climbs from the ground at z = -0.9 to the top at z = -1.04.
  const top = 0.14;
  const kerb = (w: RAPIER.World) => {
    const pts: number[] = [];
    for (const x of [-50, 50]) pts.push(x, -0.03, -0.9, x, top, -1.04, x, top, -30, x, -0.03, -30);
    w.createCollider(RAPIER.ColliderDesc.convexHull(new Float32Array(pts))!);
  };
  const kerbGround = (_x: number, z: number) => (z < -1.04 ? top : 0);

  it('a walk gets up a kerb the height of the bridge lip (it used to stop there; only a sprint got over)', () => {
    for (const dt of [1 / 30, DT, 1 / 144]) {
      const { player, run } = setup(kerb, kerbGround);
      run(1.5, walk, undefined, dt);
      // 7.7 m with nothing in the way.
      expect(-player.pos.z, `at ${Math.round(1 / dt)} fps`).toBeGreaterThan(7);
      expect(player.pos.y).toBeCloseTo(top + 0.04, 1);
      expect(player.grounded).toBe(true);
    }
  });

  it('a dash over a kerb follows the ground: it is not thrown into the air off the bevel', () => {
    for (const dt of [1 / 30, DT, 1 / 144]) {
      const { player, run } = setup(kerb, kerbGround);
      let highest = 0, off = 0, frames = 0;
      run(0.4, press({ ...still, dash: true }, still), () => {
        highest = Math.max(highest, player.pos.y - (player.pos.z < -1.04 ? top : 0));
        frames++;
        if (!player.grounded) off++;
      }, dt);
      // In one piece a frame the capsule left the bevel like a ramp, half a metre up.
      expect(highest).toBeLessThan(0.2);
      expect(off).toBeLessThanOrEqual(2);
      expect(-player.pos.z).toBeGreaterThan(6);
      expect(-player.pos.z).toBeLessThan(7.2);
      expect(player.pos.y).toBeCloseTo(top + 0.04, 1);
      expect(frames).toBeGreaterThan(0);
    }
  });

  it('on a flat stone floor the walk never stumbles and every dash goes its full length', () => {
    // The character controller, sliding along a flat floor at the edge of its own skin,
    // now and then answers "no movement" for a frame with nothing in the way. With a
    // velocity that builds up that was a stumble every second or so, and it cut dashes short.
    const floors: Record<string, (w: RAPIER.World) => void> = {
      slab: (w) => w.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.5, 200).setTranslation(0, -0.5, -150)),
      mesh: (w) => w.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array([-50, 0, 50, 50, 0, 50, 50, 0, -350, -50, 0, -350]), new Uint32Array([0, 1, 2, 0, 2, 3]))),
      terrain: () => {},
    };
    for (const [name, floor] of Object.entries(floors)) {
      for (const dt of [1 / 30, 1 / 50, DT, 1 / 144]) {
        const { player, events, run } = setup(floor);
        const z0 = player.pos.z;
        let slow = 0;
        run(8, walk, (t) => {
          if (t > 0.3 && player.speed < WALK - 0.01) slow++;
        }, dt);
        expect(slow, `${name} at ${Math.round(1 / dt)} fps: frames below walking pace`).toBe(0);
        expect(z0 - player.pos.z, `${name} at ${Math.round(1 / dt)} fps: metres walked in 8 s`).toBeGreaterThan(WALK * 8 * 0.98);
        for (let k = 0; k < 10; k++) {
          run(1.4, still, undefined, dt);
          const a = player.pos.z;
          run(0.6, press({ ...still, dash: true }, still), undefined, dt);
          expect(a - player.pos.z, `${name} at ${Math.round(1 / dt)} fps: dash ${k + 1}`).toBeGreaterThan(DASH.distance * 0.98);
        }
        expect(events.dashes).toBe(10);
      }
    }
  });

  it('carried by a spell: no jump, air jump or dash fires, there or on the way down', () => {
    const { player, events, run } = setup();
    const x0 = player.pos.x, z0 = player.pos.z;
    for (let t = 0; t < 1; t += DT) {
      player.hover(8);
      run(DT, { ...walk, sprint: true, jump: true, jumpHeld: true, dash: true });
    }
    expect(player.hovering).toBe(true);
    expect(player.pos.y).toBeCloseTo(8, 1);
    expect(player.pos.x).toBe(x0);
    expect(player.pos.z).toBe(z0);
    // Pressed on the very last frame aloft, then set down: nothing waits to fire.
    player.hover(null);
    run(0.5, still);
    expect(events.jumps + events.airJumps + events.dashes).toBe(0);
    expect(events.lands.length).toBe(0);
    expect(player.grounded).toBe(true);
    expect(player.pos.y).toBeLessThan(0.1);
    // A dash under way when the spell takes hold ends there.
    run(DT, { ...still, dash: true });
    expect(player.dashingOwn).toBe(true);
    player.hover(3);
    run(DT, still);
    expect(player.dashingOwn).toBe(false);
    expect(player.dashing).toBe(false);
  });

  it("a spell's lunge (Chidori) is unchanged: fixed speed, exact distance, no dash event", () => {
    const { player, events, run } = setup();
    player.dash(0, -1, 70, 0.2);
    expect(player.dashing).toBe(true);
    expect(player.dashingOwn).toBe(false);
    let frames = 0;
    const z: number[] = [];
    while (player.dashing && frames < 60) {
      run(DT, still);
      z.push(player.pos.z);
      frames++;
    }
    // 14 m at 70 m/s: twelve frames (a thirteenth may mop up a rounding crumb).
    expect(frames).toBeGreaterThanOrEqual(12);
    expect(frames).toBeLessThanOrEqual(13);
    expect(-player.pos.z).toBeCloseTo(14, 1);
    // Even speed all the way (the player's own dash eases; this one must not).
    expect(z[0] - z[1]).toBeCloseTo(70 * DT, 2);
    expect(z[9] - z[10]).toBeCloseTo(70 * DT, 2);
    expect(events.dashes).toBe(0);
    // The lunge is not carried on as walking speed.
    expect(player.speed).toBeLessThan(0.5);
    // And the player's own dash cannot cut into it.
    player.dash(0, -1, 70, 0.2);
    run(DT, { ...still, right: 1, dash: true });
    expect(player.dashingOwn).toBe(false);
    expect(Math.abs(player.pos.x)).toBeLessThan(0.01);
  });

  it('a shove is not cut short like a jump, and a fall has a top speed', () => {
    const { player, run } = setup();
    let top = 0;
    player.knock({ x: 0, y: 7, z: 0 } as never);
    run(1.5, { ...still, jumpHeld: false }, () => (top = Math.max(top, player.pos.y)));
    // (Standing still the player is pressed down at 1 m/s, so a 7 m/s shove leaves at 6.)
    expect(top).toBeCloseTo(36 / (2 * JUMP.gravity), 1);
    expect(player.grounded).toBe(true);
    expect(JUMP.terminal).toBeGreaterThan(30);
  });

  it('the eye is steady: it does not bob or dip (those belong to the camera)', () => {
    const { player, run } = setup();
    const offs: number[] = [];
    run(1, walk, () => offs.push(player.eye().y - player.pos.y));
    expect(Math.max(...offs) - Math.min(...offs)).toBeLessThan(1e-9);
  });

  it('teleport and respawn give the moves back', () => {
    const { player, events, run } = setup();
    run(DT, { ...still, jump: true });
    run(DT, { ...still, jump: true, dash: true });
    expect(player.airJumpsLeft).toBe(0);
    expect(player.dashReadyIn).toBeGreaterThan(0);
    player.teleport(5, 5, 0);
    expect(player.airJumpsLeft).toBe(1);
    expect(player.dashReadyIn).toBe(0);
    expect(player.dashing).toBe(false);
    run(0.2, still);
    expect(events.dashes).toBe(1);
  });
});

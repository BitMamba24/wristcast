import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { Levitation } from '../src/game/levitate';
import { Player, type MoveInput } from '../src/game/player';
import { blastFalloff } from '../src/game/spells/explosion';
import { starArea, starViewTip } from '../src/game/spells/star';

const DT = 1 / 60;
/** Runs the machine for `seconds`; returns every height on the way. */
function run(lev: Levitation, seconds: number, hold: boolean) {
  const out: number[] = [];
  for (let t = 0; t < seconds - 1e-9; t += DT) out.push(lev.update(DT, hold));
  return out;
}

describe('Levitation', () => {
  it('starts on the ground and stays there while nothing holds it', () => {
    const lev = new Levitation();
    expect(run(lev, 2, false).every((h) => h === 0)).toBe(true);
    expect(lev.state).toBe('ground');
    expect(lev.active).toBe(false);
  });

  it('rises smoothly while the charge is held: never down, never a jump', () => {
    const lev = new Levitation(16, 3.6, 1.5, 0);
    const hs = run(lev, 3.6, true);
    for (let i = 1; i < hs.length; i++) {
      expect(hs[i]).toBeGreaterThanOrEqual(hs[i - 1]);
      expect(hs[i] - hs[i - 1]).toBeLessThan(0.12); // under 7.2 m/s at 60 frames a second
    }
    expect(hs[5]).toBeLessThan(0.05); // it eases in
    expect(lev.state).toBe('aloft');
  });

  it('caps at the top, between 12 and 20 m, however long the charge is held', () => {
    const lev = new Levitation();
    const hs = run(lev, 30, true);
    const max = Math.max(...hs);
    expect(lev.top).toBeGreaterThanOrEqual(12);
    expect(lev.top).toBeLessThanOrEqual(20);
    expect(max).toBeLessThanOrEqual(lev.top + lev.bob + 1e-9);
    expect(hs[hs.length - 1]).toBeGreaterThan(lev.top - lev.bob - 1e-9);
    expect(lev.share).toBe(1);
  });

  it('bobs a little at the top', () => {
    const lev = new Levitation();
    run(lev, 5, true);
    const hs = run(lev, 6, true);
    expect(Math.max(...hs) - Math.min(...hs)).toBeGreaterThan(lev.bob);
    expect(Math.max(...hs) - Math.min(...hs)).toBeLessThanOrEqual(lev.bob * 2 + 1e-9);
  });

  it('stays up while the hold goes on (the sphere in flight, the blast), then comes down in 1.5 s', () => {
    const lev = new Levitation();
    run(lev, 4, true); // the charge
    run(lev, 2.4 + 0.9, true); // flight and blast
    expect(lev.state).toBe('aloft');
    const down = run(lev, 1.5 + 2 * DT, false);
    expect(lev.state).toBe('ground');
    expect(lev.active).toBe(false);
    expect(down[down.length - 1]).toBe(0);
    // Still well up after a second, so the descent is not a drop; it eases out at the bottom.
    expect(down[Math.round(0.75 / DT)]).toBeGreaterThan(5);
    const last = down.slice(-4);
    for (let i = 1; i < last.length; i++) expect(last[i - 1] - last[i]).toBeLessThan(0.05);
  });

  it('comes down from where it is when the charge is let go part way up', () => {
    const lev = new Levitation(16, 3.6, 1.5, 0);
    const up = run(lev, 1.2, true);
    const h0 = up[up.length - 1];
    expect(h0).toBeGreaterThan(1);
    expect(h0).toBeLessThan(8);
    const down = run(lev, 1.5, false);
    expect(down[0]).toBeLessThanOrEqual(h0);
    expect(down[down.length - 1]).toBe(0);
    expect(lev.state).toBe('ground');
  });

  it('goes up again from where it is when a new charge starts during the descent', () => {
    const lev = new Levitation(16, 3.6, 1.5, 0);
    run(lev, 5, true);
    const down = run(lev, 0.7, false);
    const h0 = down[down.length - 1];
    expect(lev.state).toBe('descending');
    const up = run(lev, 0.2, true);
    expect(up[0]).toBeGreaterThanOrEqual(h0);
    expect(up[0] - h0).toBeLessThan(0.2);
  });

  it('reset puts it on the ground at once', () => {
    const lev = new Levitation();
    run(lev, 5, true);
    lev.reset();
    expect(lev.height).toBe(0);
    expect(lev.active).toBe(false);
  });
});

describe('the player carried by the Spirit Bomb', () => {
  beforeAll(async () => {
    await RAPIER.init();
  });
  const still: MoveInput = { forward: 0, right: 0, sprint: false, jump: false, turn: 0 };
  const walk: MoveInput = { ...still, forward: 1 };
  function setup() {
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
    // Flat ground with its top at y = 3.
    world.createCollider(RAPIER.ColliderDesc.cuboid(500, 1, 500).setTranslation(0, 2, 0));
    world.step();
    const player = new Player(world, () => 3);
    world.step();
    for (let i = 0; i < 30; i++) player.step(DT, still);
    return player;
  }

  it('rises with the charge and caps; walking, jumping and gravity are suspended', () => {
    const player = setup();
    const lev = new Levitation();
    const x0 = player.pos.x, z0 = player.pos.z, y0 = player.pos.y, walked0 = player.walked;
    for (let t = 0; t < 6; t += DT) {
      player.hover(lev.update(DT, true));
      player.step(DT, { ...walk, jump: true, sprint: true });
    }
    expect(player.hovering).toBe(true);
    expect(player.pos.y - y0).toBeGreaterThan(lev.top - lev.bob - 0.01);
    expect(player.pos.y - y0).toBeLessThan(lev.top + lev.bob + 0.01);
    expect(player.pos.x).toBe(x0);
    expect(player.pos.z).toBe(z0);
    expect(player.walked).toBe(walked0);
  });

  it('the keys still turn the view while aloft', () => {
    const player = setup();
    player.hover(10);
    const yaw0 = player.view.yaw;
    for (let i = 0; i < 30; i++) player.step(DT, { ...still, turn: 1 });
    expect(player.view.yaw).toBeGreaterThan(yaw0 + 0.3);
  });

  it('floats back down, lands without a fall (no thump, no damage), and control returns', () => {
    const player = setup();
    const lev = new Levitation();
    let landings = 0, hurts = 0;
    player.onLand = () => landings++;
    player.onHurt = () => hurts++;
    const y0 = player.pos.y, z0 = player.pos.z;
    for (let t = 0; t < 5; t += DT) {
      player.hover(lev.update(DT, true));
      player.step(DT, still);
    }
    let prev = player.pos.y;
    while (lev.active) {
      const h = lev.update(DT, false);
      player.hover(lev.active ? h : null);
      player.step(DT, still);
      expect(prev - player.pos.y).toBeLessThan(0.4); // never a drop
      prev = player.pos.y;
    }
    for (let i = 0; i < 30; i++) player.step(DT, still);
    expect(player.hovering).toBe(false);
    expect(player.grounded).toBe(true);
    expect(Math.abs(player.pos.y - y0)).toBeLessThan(0.05);
    expect(landings).toBe(0);
    expect(hurts).toBe(0);
    expect(player.hp).toBe(player.maxHp);
    // Control is back: W walks.
    for (let i = 0; i < 60; i++) player.step(DT, walk);
    expect(Math.abs(player.pos.z - z0)).toBeGreaterThan(3);
  });

  it('dying or being moved (respawn, R) ends the carry', () => {
    const player = setup();
    player.hover(12);
    player.step(DT, still);
    player.hurt(1000);
    expect(player.dead).toBe(true);
    expect(player.hovering).toBe(false);
    player.respawn();
    player.hover(12);
    player.teleport(0, 0);
    expect(player.hovering).toBe(false);
    expect(player.pos.y).toBeCloseTo(3.02, 5);
  });
});

describe('Spirit Bomb: area and view', () => {
  it('the circle and the blast cover 15 to 25 m, wider with more charge', () => {
    expect(starArea(0)).toBeGreaterThanOrEqual(15);
    expect(starArea(1)).toBeLessThanOrEqual(25);
    expect(starArea(1)).toBeGreaterThan(starArea(0.5));
    expect(starArea(0.5)).toBeGreaterThan(starArea(0));
    expect(starArea(7)).toBe(starArea(1));
  });

  it('damage reaches the whole radius (30% at the edge) and nothing beyond it', () => {
    const R = starArea(1);
    expect(blastFalloff(0, R)).toBe(1);
    expect(blastFalloff(R / 2, R)).toBeCloseTo(0.65, 6);
    expect(blastFalloff(R, R)).toBeCloseTo(0.3, 6);
    expect(blastFalloff(R + 0.01, R)).toBe(0);
    expect(blastFalloff(-2, R)).toBe(1); // inside a big monster's own radius
    // Full charge: 300 at the centre, so 90 at the very edge: more than a fireball's 45 anywhere in it.
    expect(300 * blastFalloff(R, R)).toBeGreaterThan(45);
  });

  it('the view tips up at first to show the sphere, and down once aloft to show the ground', () => {
    expect(starViewTip(0, 0)).toBe(0);
    expect(starViewTip(0.5, 0)).toBeGreaterThan(0.3);
    expect(starViewTip(1, 1)).toBeLessThan(-0.1);
    expect(starViewTip(1, 1)).toBeGreaterThan(-0.4);
    expect(starViewTip(1, 0.5)).toBeGreaterThan(starViewTip(1, 1));
  });
});

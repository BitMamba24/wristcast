import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { SUN_DIR } from '../src/game/environment';
import { aimsAtSun, Sunfall } from '../src/game/spells/sunfall';
import { blast } from '../src/game/spells/explosion';
import type { Aim, SpellContext, SpellTarget } from '../src/game/spells/types';

vi.mock('../src/game/spells/explosion', () => ({ blast: vi.fn() }));

beforeAll(async () => { await RAPIER.init(); });
const worlds: RAPIER.World[] = [];
afterEach(() => {
  for (const w of worlds.splice(0)) w.free();
  vi.clearAllMocks();
});

function valley() {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 });
  worlds.push(world);
  const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.02, 700);
  camera.position.set(0, 3, 0);
  camera.updateMatrixWorld();
  const aim: Aim = {
    eye: camera.position.clone(), origin: new THREE.Vector3(.2, 2.8, -.6),
    dir: SUN_DIR.clone(), point: camera.position.clone().addScaledVector(SUN_DIR,150), ground: new THREE.Vector3(),
  };
  const hum = { stop: vi.fn(), setPos: vi.fn() };
  const stopGrab = vi.fn();
  const ctx = {
    camera, scene: new THREE.Scene(), aim, palms: [new THREE.Vector3(.2,-.18,-.6)], time: 0,
    destructibles: { world }, monsters: [] as SpellTarget[], groundHeight: () => 0, setSunTaken: vi.fn(),
    light: vi.fn(), vol: { emit: vi.fn() }, stats: { sunsTaken: 0, sunsThrown: 0, sunbursts: 0 },
    sfx: { sunfallGrab: vi.fn(() => stopGrab), sunfallHold: vi.fn(() => hum), sunfallThrow: vi.fn(), sunfallImpact: vi.fn() },
  };
  const game = ctx as unknown as SpellContext;
  const spell = new Sunfall();
  spell.warmUp(game);
  spell.reset(game);
  const advance = (n: number) => {
    for (let i=0;i<n;i++) { ctx.time+=1/60; spell.update(game,1/60); }
  };
  const take = () => {
    expect(spell.cast(game, aim)).toBe(true);
    advance(72);
    expect(spell.phase).toBe('held');
  };
  const pointForward = () => {
    aim.dir.set(0,0,-1);
    aim.point.copy(aim.eye).addScaledVector(aim.dir,80);
  };
  return { ctx, game, world, spell, advance, aim, take, pointForward, hum, stopGrab };
}

describe('Sunfall', () => {
  it('only takes the sun inside its aiming cone and cannot throw until it reaches the hand', () => {
    const {ctx,game,spell,advance,aim}=valley();
    expect(aimsAtSun(new THREE.Vector3())).toBe(false);
    expect(aimsAtSun(SUN_DIR.clone().multiplyScalar(5))).toBe(true);
    aim.dir.negate();
    expect(spell.cast(game,aim)).toBe(false);
    expect(ctx.sfx.sunfallGrab).not.toHaveBeenCalled();
    aim.dir.negate();
    expect(spell.cast(game,aim)).toBe(true);
    expect(spell.cast(game,aim)).toBe(false);
    const from = spell.position.clone().sub(aim.eye).normalize();
    expect(from.dot(SUN_DIR)).toBeCloseTo(1);
    advance(35);
    const dark = ctx.setSunTaken.mock.lastCall![0];
    expect(dark).toBeGreaterThan(0);
    expect(dark).toBeLessThan(1);
    advance(40);
    expect(spell.phase).toBe('held');
    expect(ctx.sfx.sunfallHold).toHaveBeenCalledOnce();
    expect(ctx.setSunTaken).toHaveBeenLastCalledWith(1);
    const palm = spell.position.clone();
    ctx.palms[0].x -= .18;
    advance(1000);
    expect(spell.position.x - palm.x).toBeCloseTo(-.18);
    expect(spell.position.y).toBeCloseTo(palm.y);
    expect(spell.phase).toBe('held');
    expect(ctx.stats).toEqual({sunsTaken:1,sunsThrown:0,sunbursts:0});
  });

  it('a swept throw strikes the first wall, before a giant behind it, and restores daylight', () => {
    const {ctx,game,world,spell,advance,aim,take,pointForward,hum}=valley();
    world.createCollider(RAPIER.ColliderDesc.cuboid(3,3,.12).setTranslation(0,3,-15));
    world.step();
    ctx.monsters.push({pos:new THREE.Vector3(0,3,-23),radius:2,alive:true,damage:vi.fn(),push:vi.fn()});
    take();pointForward();
    expect(spell.cast(game,aim)).toBe(true);
    expect(hum.stop).toHaveBeenCalledOnce();
    spell.cancelHeld(game);
    advance(25);
    expect(spell.phase).toBe('afterglow');
    expect(spell.position.z).toBeCloseTo(-14.88,2);
    expect(blast).toHaveBeenCalledOnce();
    expect(ctx.sfx.sunfallImpact).toHaveBeenCalledOnce();
    advance(230);
    expect(ctx.setSunTaken).toHaveBeenLastCalledWith(0);
    expect(spell.phase).toBe('idle');
    expect(spell.cooldownLeft()).toBeGreaterThan(0);
    expect(ctx.stats).toEqual({sunsTaken:1,sunsThrown:1,sunbursts:1});
  });

  it('airbursts at finite range, handles shots into the ground, and respects a nearer giant', () => {
    const {ctx,game,spell,advance,aim,take,pointForward}=valley();
    for (const target of ['sky','ground','giant']) {
      spell.reset(game);
      aim.dir.copy(SUN_DIR);
      take();
      if(target==='ground')aim.dir.set(0,-1,0);
      if(target==='giant'){
        pointForward();
        ctx.monsters.push({pos:new THREE.Vector3(0,3,-12),radius:2,alive:true,damage:vi.fn(),push:vi.fn()});
      }
      aim.point.copy(aim.eye).addScaledVector(aim.dir,150);
      const hand=spell.position.clone();
      spell.cast(game,aim);
      advance(174);
      expect(spell.phase).toBe('afterglow');
      if(target==='sky')expect(hand.distanceTo(spell.position)).toBeCloseTo(150);
      if(target==='ground')expect(spell.position.y).toBeLessThanOrEqual(0);
      if(target==='giant')expect(spell.position.z).toBeGreaterThan(-12);
    }
    expect(blast).toHaveBeenCalledTimes(3);
  });

  it('returns daylight and stops its voices on cancellation or reset, without a delayed explosion',()=>{
    const {ctx,game,spell,advance,aim,take,hum,stopGrab,pointForward}=valley();
    spell.cast(game,aim);
    advance(12);
    spell.cancelHeld(game);
    expect(stopGrab).toHaveBeenCalledOnce();
    expect(ctx.setSunTaken).toHaveBeenLastCalledWith(0);
    take();
    spell.cancelHeld(game);
    expect(hum.stop).toHaveBeenCalledOnce();
    expect(ctx.setSunTaken).toHaveBeenLastCalledWith(0);
    take();pointForward();
    spell.cast(game,aim);
    spell.reset(game);
    advance(600);
    expect(blast).not.toHaveBeenCalled();
    expect(ctx.scene.children.every(o=>!o.visible)).toBe(true);
    expect(spell.cooldownLeft()).toBe(0);
  });
});

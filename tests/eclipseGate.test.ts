import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { EclipseGate } from '../src/game/spells/eclipseGate';
import type { Aim, SpellContext } from '../src/game/spells/types';

const target = (x: number) => ({
  pos: new THREE.Vector3(x, 4, 0), radius: 1, alive: true, push: vi.fn(), damage: vi.fn(),
});

function encounter() {
  const close = target(3), edge = target(42), outside = target(90);
  const piece = {
    id: 1, dieAt: Infinity, mesh: { position: new THREE.Vector3(2, 1, -3) },
    body: { linvel: () => new THREE.Vector3(), mass: () => 2, applyImpulse: vi.fn(), setLinvel: vi.fn() },
  };
  const chargeStop = vi.fn();
  const sfx = { eclipseOpen: vi.fn(), eclipseFall: vi.fn(), eclipseCharge: vi.fn(() => chargeStop) };
  const ctx = {
    scene: new THREE.Scene(), time: 0, stats: { eclipses: 0 }, monsters: [close, edge, outside],
    sfx, mood: vi.fn(), viewLift: vi.fn(), groundHeight: () => 0,
    destructibles: { pieces: new Map([[piece.id, piece]]), makeDynamic: vi.fn() },
    debris: { spawn: vi.fn(), forEach: vi.fn() }, smash: vi.fn(), grass: { burn: vi.fn() },
    vol: { emit: vi.fn() }, impact: vi.fn(), addShake: vi.fn(),
  };
  const aim: Aim = {
    ground: new THREE.Vector3(), dir: new THREE.Vector3(0, -0.07, -1).normalize(),
    eye: new THREE.Vector3(0, 2, 30), origin: new THREE.Vector3(0, 1.6, 30), point: new THREE.Vector3(),
  };
  const spell = new EclipseGate();
  const environment = ctx as unknown as SpellContext;
  spell.warmUp(environment);
  spell.reset();
  const advance = (n: number) => {
    for (let i = 0; i < n; i++) spell.update(environment, 1 / 60);
  };
  return { close, edge, outside, piece, ctx, environment, aim, spell, advance, chargeStop };
}

describe('Eclipse Gate', () => {
  it('suspends nearby matter, drops it once and damages targets only as the wave reaches them', () => {
    const { close, edge, outside, piece, ctx, environment, aim, spell, advance } = encounter();
    spell.cast(environment, aim, 1);
    spell.cast(environment, aim, 1);
    expect(ctx.stats.eclipses).toBe(1);
    advance(180);
    expect(piece.body.applyImpulse).toHaveBeenCalled();
    expect(close.push).toHaveBeenCalled();
    expect(outside.push).not.toHaveBeenCalled();
    expect(piece.body.setLinvel).not.toHaveBeenCalled();
    advance(15);
    expect(piece.body.setLinvel).toHaveBeenCalledTimes(1);
    expect(ctx.sfx.eclipseFall).toHaveBeenCalledTimes(1);
    expect(close.damage).toHaveBeenCalledTimes(1);
    expect(edge.damage).not.toHaveBeenCalled();
    advance(110);
    expect(edge.damage).toHaveBeenCalledTimes(1);
    // A monster entering already-cleared ground in the afterglow gets no late damage.
    outside.pos.x = 2;
    advance(200);
    expect(outside.damage).not.toHaveBeenCalled();
    expect(close.damage).toHaveBeenCalledTimes(1);
    expect(ctx.scene.children.every(child => !child.visible)).toBe(true);
  });

  it('cancels a held eclipse and clears a running eclipse before any delayed impact', () => {
    const { ctx, environment, aim, spell, advance, chargeStop } = encounter();
    spell.charging(environment, aim, 0.3);
    spell.charging(environment, aim, 0.9);
    expect(ctx.sfx.eclipseCharge).toHaveBeenCalledTimes(1);
    spell.chargeCancel();
    expect(chargeStop).toHaveBeenCalledTimes(1);
    expect(ctx.scene.children.every(child => !child.visible)).toBe(true);

    spell.cast(environment, aim, 1);
    advance(100);
    spell.reset();
    advance(350);
    expect(ctx.sfx.eclipseFall).not.toHaveBeenCalled();
    expect(spell.cooldownLeft()).toBe(0);
    spell.cast(environment, aim, 0);
    expect(ctx.stats.eclipses).toBe(2);
  });
});

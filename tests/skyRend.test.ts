import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Destructibles } from '../src/game/destructibles';
import { boxPoints } from '../src/game/hull';
import { SkyRend } from '../src/game/spells/skyRend';
import type { SpellContext } from '../src/game/spells/types';

describe('Sky Rend', () => {
  it('only shears the marked plane, once, and cancels a pending cut on reset', async () => {
    await RAPIER.init();
    const world = new Destructibles();
    world.initPhysics();
    try {
      const addWall = (z: number) => {
        const id = world.addBuilding('Wall');
        world.addStatic(boxPoints(5, 5, 1, 0, 2.5, z), '#fff', '#555', id);
        return id;
      };
      const near = addWall(-24), far = addWall(-48);
      const target = { alive: true, radius: 2, pos: new THREE.Vector3(0, 3, -23), damage: vi.fn() };
      const cut = vi.fn();
      const quiet = () => {};
      const ctx = {
        destructibles: world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), stats: { skyrends: 0 },
        groundHeight: () => 0, impact: quiet, light: quiet, smash: quiet, fovKick: quiet, addShake: quiet,
        bolts: { add: quiet }, fx: { sparks: { emit: quiet }, dust: { emit: quiet } }, grass: { burn: quiet },
        sfx: { skyRendCall: quiet, skyRendCut: cut }, monsters: [target],
      } as unknown as SpellContext;
      const aim = { origin: new THREE.Vector3(1, 2, 0), eye: new THREE.Vector3(0, 2.5, 0),
        dir: new THREE.Vector3(0, 0, -1), point: new THREE.Vector3(0, 2.5, -24), ground: new THREE.Vector3(0, 0, -24) };
      const spell = new SkyRend();
      spell.cast(ctx, aim);
      spell.update(ctx, 0.60);
      expect(world.pieces.size).toBe(2);
      spell.reset();
      spell.update(ctx, 2);
      expect(cut).not.toHaveBeenCalled();
      expect(ctx.scene.children[0].visible).toBe(false);
      spell.cast(ctx, aim);
      spell.update(ctx, 0.76);
      spell.cast(ctx, aim);
      spell.update(ctx, 3);
      expect(cut).toHaveBeenCalledTimes(1);
      expect(target.damage).toHaveBeenCalledTimes(1);
      expect(ctx.stats.skyrends).toBe(2);
      const halves = [...world.pieces.values()].filter(p => p.building === near);
      expect(halves).toHaveLength(2);
      expect(halves.every(p => p.cuts.length === 1 && p.dynamic)).toBe(true);
      expect(halves[0].body.linvel().y * halves[1].body.linvel().y).toBeLessThan(0);
      expect(world.buildings[far].active).toBe(false);
      expect(ctx.scene.children[0].visible).toBe(false);
    } finally { world.world.free(); }
  });
});

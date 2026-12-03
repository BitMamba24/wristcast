import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { Destructibles } from '../src/game/destructibles';
import { boxPoints } from '../src/game/hull';
import { SkyRend } from '../src/game/spells/skyRend';
import type { SpellContext, SpellTarget } from '../src/game/spells/types';

function encounter(world: Destructibles, camera: THREE.PerspectiveCamera, monsters: Partial<SpellTarget>[], cut = vi.fn()) {
  const quiet = () => {};
  return {
    destructibles: world, scene: new THREE.Scene(), camera, stats: { skyrends: 0 },
    groundHeight: () => 0, impact: quiet, light: quiet, smash: quiet, fovKick: quiet, addShake: quiet,
    bolts: { add: quiet }, fx: { sparks: { emit: quiet }, dust: { emit: quiet } }, grass: { burn: quiet },
    sfx: { skyRendCall: quiet, skyRendCut: cut }, monsters,
  } as unknown as SpellContext;
}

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
      const ctx = encounter(world, new THREE.PerspectiveCamera(), [target], cut);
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

  const strokes = [
    ['right', 1, 0], ['left', -1, 0], ['up', 0, 1], ['down', 0, -1],
    ['up-right', 1, 1], ['down-left', -1, -1], ['up-left', -1, 1], ['down-right', 1, -1],
  ] as const;
  describe.each([16 / 9, 375 / 812])('at display aspect %f', aspect => {
    it.each(strokes)('draws and physically cuts along a %s swipe', async (_, dx, dy) => {
      await RAPIER.init();
      const world = new Destructibles();
      world.initPhysics();
      try {
        const point = new THREE.Vector3(1, 0.65, -22);
        const building = world.addBuilding('Tilted view of a wall');
        world.addStatic(boxPoints(7, 7, 2, point.x, point.y, point.z), '#fff', '#555', building);
        const camera = new THREE.PerspectiveCamera(67, aspect, 0.1, 250);
        camera.position.set(6, 8, 3);
        camera.lookAt(2.4, 1.8, -24);
        camera.rotateZ(0.13);
        camera.updateMatrixWorld();
        // Define the intended motion in screen pixels and convert it to NDC.
        const center = point.clone().project(camera);
        const target = new THREE.Vector2(center.x, center.y);
        const step = new THREE.Vector2(dx / aspect, dy).multiplyScalar(0.20);
        const start = target.clone().addScaledVector(step, -0.75);
        const end = target.clone().addScaledVector(step, 1.25);
        const ctx = encounter(world, camera, []);
        const spell = new SkyRend();
        spell.cast(ctx, { eye: camera.position.clone(), origin: camera.position.clone(),
          dir: point.clone().sub(camera.position).normalize(), point, ground: point.clone().setY(0),
          skyRendStroke: { start, end } });
        const stroke = end.clone().sub(start).normalize();
        const screen = (worldPoint: THREE.Vector3) => {
          const ndc = worldPoint.clone().project(camera);
          return new THREE.Vector2(ndc.x, ndc.y);
        };
        // The shader draws from local negative X to positive X.
        const rift = ctx.scene.children[0];
        const from = screen(rift.localToWorld(new THREE.Vector3(-3, 0, 0)));
        const to = screen(rift.localToWorld(new THREE.Vector3(3, 0, 0)));
        expect(Math.abs(from.clone().sub(start).cross(stroke))).toBeLessThan(1e-6);
        expect(to.sub(from).normalize().dot(stroke)).toBeCloseTo(1, 6);
        spell.update(ctx, 0.76);
        const halves = [...world.pieces.values()];
        expect(halves).toHaveLength(2);
        for (const half of halves) {
          expect(half.cuts).toHaveLength(1);
          // Both actual Rapier hulls have a cap. Project its vertices back onto the player's stroke.
          const cap = half.local.filter(v => Math.abs(half.cuts[0].distanceToPoint(v)) < 1e-4);
          expect(cap.length).toBeGreaterThanOrEqual(3);
          for (const v of cap) {
            const onScreen = screen(half.mesh.localToWorld(v.clone()));
            expect(Math.abs(onScreen.sub(start).cross(stroke))).toBeLessThan(1e-5);
          }
          const normal = half.cuts[0].normal.clone().applyQuaternion(half.mesh.quaternion);
          const velocity = half.body.linvel();
          const separating = normal.dot(new THREE.Vector3(velocity.x, velocity.y, velocity.z));
          expect(separating * half.cuts[0].distanceToPoint(new THREE.Vector3())).toBeGreaterThan(0);
        }
      } finally { world.world.free(); }
    });
  });
});

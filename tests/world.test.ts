import { beforeAll, describe, expect, it } from 'vitest';
import RAPIER from '@dimforge/rapier3d-compat';
import { buildWorld, GRID, heightAt, LAKE, rapierHeights, RIVER, SITES, SPAWN, WATER_LEVEL, WORLD_SIZE } from '../src/game/world/heightmap';

describe('world heightmap', () => {
  const w = buildWorld();

  it('samples the grid exactly at grid points and close to the exact height between them', () => {
    expect(w.height(-320, -320)).toBeCloseTo(w.heights[0], 5);
    for (const [x, z] of [[0, 24], [37.3, -81.1], [-150.5, 60.2], [200, -200]]) expect(Math.abs(w.height(x, z) - heightAt(x, z))).toBeLessThan(0.6);
  });

  it('keeps building pads flat', () => {
    for (const s of SITES) {
      for (let a = 0; a < 6; a++) {
        const r = s.r * 0.8;
        const x = s.x + Math.cos(a) * r, z = s.z + Math.sin(a) * r;
        // The river cuts through the edge of the village pad; skip points in the river bed.
        if (Math.abs(z - 10) < 9 && s.kind === 'village') continue;
        expect(Math.abs(w.height(x, z) - s.y), `${s.name} at ${x.toFixed(0)},${z.toFixed(0)}`).toBeLessThan(0.02);
      }
    }
  });

  it('has a river bed and a lake below the water level, and dry land at the spawn', () => {
    for (const [x, z] of RIVER.slice(2, -1)) expect(w.height(x, z)).toBeLessThan(WATER_LEVEL);
    expect(w.height(LAKE.x, LAKE.z)).toBeLessThan(WATER_LEVEL - 1);
    expect(w.height(SPAWN.x, SPAWN.z)).toBeGreaterThan(WATER_LEVEL + 0.1);
  });

  it('has real hills, and grass that stays out of water and off paths', () => {
    let max = -Infinity;
    for (const h of w.heights) max = Math.max(max, h);
    expect(max).toBeGreaterThan(20);
    expect(w.sample(w.grass, RIVER[5][0], RIVER[5][1])).toBeLessThan(0.05);
    expect(w.sample(w.grass, 1, 6)).toBeLessThan(0.3);
    expect(w.sample(w.grass, -30, 40)).toBeGreaterThan(0.8);
  });
});

describe('physics heightfield', () => {
  beforeAll(() => RAPIER.init());

  it('matches the heightmap at asymmetric points (row/column order and scale)', () => {
    const w = buildWorld();
    const world = new RAPIER.World({ x: 0, y: -10, z: 0 });
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.fixed());
    world.createCollider(RAPIER.ColliderDesc.heightfield(GRID - 1, GRID - 1, rapierHeights(w), { x: WORLD_SIZE, y: 1, z: WORLD_SIZE }), body);
    world.step();
    let seed = 5;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let i = 0; i < 24; i++) {
      const x = (rnd() * 2 - 1) * 300, z = (rnd() * 2 - 1) * 300;
      const hit = world.castRay(new RAPIER.Ray({ x, y: 200, z }, { x: 0, y: -1, z: 0 }), 400, true);
      expect(hit, `ray at ${x},${z}`).not.toBeNull();
      // Triangles vs bilinear patches differ a little inside a cell.
      expect(Math.abs(200 - hit!.timeOfImpact - w.height(x, z)), `${x.toFixed(1)},${z.toFixed(1)}`).toBeLessThan(0.35);
    }
  });
});

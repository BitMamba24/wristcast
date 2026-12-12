import { describe, expect, it } from 'vitest';
import { ShadeMap, SHADE_SIZE, type Ground } from '../src/game/world/shadeMap';
import { groundBand, toonBand } from '../src/game/toon';

const flat: Ground = { height: () => 0, normal: () => [0, 1, 0] };
// The sun in the west, 45 degrees up: a shadow is as long as its caster is tall, and lies to the east.
const sun = { x: -Math.SQRT1_2, y: Math.SQRT1_2, z: 0 };
const tree = (x: number, z: number) => ({ x, z, r: 3, h: 6, foot: 2, standing: true });

describe('baked shade', () => {
  it('lays the shadow of a tree on the side away from the sun', () => {
    const m = new ShadeMap(640, sun, flat);
    m.setCasters([tree(0, 0)]);
    expect(m.at(6, 0).shadow).toBeGreaterThan(0.9); // under the crown's shadow
    expect(m.at(-8, 0).shadow).toBe(0); // toward the sun: none
    expect(m.at(6, 12).shadow).toBe(0); // well off to the side: none
    expect(m.at(2.5, 0).shadow).toBeGreaterThan(0.3); // the trunk's line joins foot and crown
  });

  it('darkens the ground at the foot, and only there', () => {
    const m = new ShadeMap(640, sun, flat);
    m.setCasters([{ x: 40, z: -20, r: 1.2, h: 0, foot: 2, standing: true }]);
    expect(m.at(40, -20).contact).toBeGreaterThan(0.8);
    expect(m.at(44, -20).contact).toBe(0);
    expect(m.at(42, -20).shadow).toBe(0); // a low stone throws no sun shadow
  });

  it('takes the shadow away when the tree falls and brings it back when it stands again', () => {
    const m = new ShadeMap(640, sun, flat);
    m.setCasters([tree(0, 0), tree(100, 100)]);
    m.dirty = false;
    m.setStanding(0, false);
    expect(m.dirty).toBe(false); // nothing drawn until the next update
    m.update(0.016);
    expect(m.dirty).toBe(true);
    expect(m.at(6, 0).shadow).toBe(0);
    expect(m.at(0, 0).contact).toBe(0);
    expect(m.at(106, 100).shadow).toBeGreaterThan(0.9); // the other tree keeps its shadow
    m.setStanding(0, true);
    m.update(0.1); // too soon after the last draw
    expect(m.at(6, 0).shadow).toBe(0);
    m.update(0.4);
    expect(m.at(6, 0).shadow).toBeGreaterThan(0.9);
  });

  it('keeps the shadow of a neighbour that overlaps a felled tree', () => {
    const m = new ShadeMap(640, sun, flat);
    m.setCasters([tree(0, 0), tree(3, 0)]);
    m.setStanding(0, false);
    m.update(1);
    expect(m.at(9, 0).shadow).toBeGreaterThan(0.9);
  });

  it('follows the ground: a shadow that falls down a slope lands further away', () => {
    // Ground that drops toward the east, away from the sun.
    const slope: Ground = { height: (x) => -0.5 * x, normal: () => [0.447, 0.894, 0] };
    const m = new ShadeMap(640, sun, slope);
    m.setCasters([tree(0, 0)]);
    expect(m.at(12, 0).shadow).toBeGreaterThan(0.9); // 6 m of height reaches 12 m here, not 6
  });

  it('shades slopes that face away from the sun and leaves flat ground alone', () => {
    const hill: Ground = {
      height: () => 0,
      // West of the middle the ground faces the sun, east of it it faces away.
      normal: (x) => (x < 0 ? [-0.6, 0.8, 0] : [0.8, 0.6, 0]),
    };
    expect(new ShadeMap(640, sun, flat, toonBand).at(10, 10).slope).toBe(0);
    const m = new ShadeMap(640, sun, hill, toonBand);
    expect(m.at(-50, 0).slope).toBe(0);
    expect(m.at(50, 0).slope).toBeGreaterThan(0.9); // cos is negative there: no direct sun at all
  });

  it('covers the whole world with one byte per channel', () => {
    const m = new ShadeMap(640, sun, flat);
    expect(m.data.length).toBe(SHADE_SIZE * SHADE_SIZE * 4);
    expect(() => m.at(-10000, 10000)).not.toThrow();
  });
});

describe('toon band', () => {
  it('has three steps: shade, half light, full light', () => {
    expect(toonBand(-0.5)).toBe(0);
    expect(toonBand(0.2)).toBeCloseTo(0.58, 5);
    expect(toonBand(0.9)).toBeCloseTo(1, 5);
  });

  it('shades the ground off slowly, between the same ends', () => {
    expect(groundBand(-0.5)).toBe(0);
    expect(groundBand(0.9)).toBeCloseTo(1, 5);
    // A slope that leans a little from the sun keeps most of its light: no hard edge near flat land.
    expect(groundBand(0.44)).toBeGreaterThan(0.9);
    expect(groundBand(0.3)).toBeGreaterThan(toonBand(0.3));
    for (let c = 0.1; c < 0.9; c += 0.05) expect(groundBand(c + 0.05)).toBeGreaterThanOrEqual(groundBand(c));
  });
});

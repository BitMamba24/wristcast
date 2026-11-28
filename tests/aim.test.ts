import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AimSmoother, anglesToward, applyLook, edgeTurn, forward, handAimNdc, handScreenNdc, imageToNdc, marchHeight, PITCH_LIMIT, rayFromNdc } from '../src/game/aim';
import { synthHand, toImageSpace } from '../src/tracking/synth';

const len = (v: { x: number; y: number; z: number }) => Math.hypot(v.x, v.y, v.z);

describe('aim ray', () => {
  it('goes straight ahead through the middle of the screen, for any view', () => {
    for (const view of [{ yaw: 0, pitch: 0 }, { yaw: 1.1, pitch: 0.3 }, { yaw: -2.4, pitch: -0.7 }]) {
      const r = rayFromNdc(0, 0, 62, 1.6, view);
      const f = forward(view);
      expect(r.x).toBeCloseTo(f.x, 6);
      expect(r.y).toBeCloseTo(f.y, 6);
      expect(r.z).toBeCloseTo(f.z, 6);
      expect(len(r)).toBeCloseTo(1, 6);
    }
    expect(forward({ yaw: 0, pitch: 0 })).toEqual({ x: -0, y: 0, z: -1 });
  });

  it('matches three.js unprojection across the screen', () => {
    const cam = new THREE.PerspectiveCamera(62, 1.6, 0.03, 1000);
    cam.rotation.order = 'YXZ';
    for (const view of [{ yaw: 0.4, pitch: 0.2 }, { yaw: -1.9, pitch: -0.5 }, { yaw: 3, pitch: 1.1 }]) {
      cam.position.set(12, 4, -7);
      cam.rotation.set(view.pitch, view.yaw, 0);
      cam.updateMatrixWorld();
      cam.updateProjectionMatrix();
      for (const [x, y] of [[0.7, 0.3], [-0.9, -0.8], [0.2, 0.95], [-0.5, 0]]) {
        const want = new THREE.Vector3(x, y, 0.5).unproject(cam).sub(cam.position).normalize();
        const got = rayFromNdc(x, y, 62, 1.6, view);
        expect(got.x).toBeCloseTo(want.x, 5);
        expect(got.y).toBeCloseTo(want.y, 5);
        expect(got.z).toBeCloseTo(want.z, 5);
      }
    }
  });

  it('aims right of centre when the reticle is right of centre, and up when it is up', () => {
    const view = { yaw: 0, pitch: 0 };
    expect(rayFromNdc(0.6, 0, 62, 1.6, view).x).toBeGreaterThan(0.3);
    expect(rayFromNdc(-0.6, 0, 62, 1.6, view).x).toBeLessThan(-0.3);
    expect(rayFromNdc(0, 0.6, 62, 1.6, view).y).toBeGreaterThan(0.2);
    // Looking east (yaw -90 degrees): screen-right is now south (+z).
    expect(rayFromNdc(0.6, 0, 62, 1.6, { yaw: -Math.PI / 2, pitch: 0 }).z).toBeGreaterThan(0.3);
  });

  it('anglesToward and forward are inverses', () => {
    const from = { x: 3, y: 1.6, z: 9 };
    for (const to of [{ x: 20, y: 6, z: -30 }, { x: -14, y: 0, z: 12 }, { x: 3.5, y: 30, z: 9.5 }]) {
      const f = forward(anglesToward(from, to));
      const d = { x: to.x - from.x, y: to.y - from.y, z: to.z - from.z };
      const l = len(d);
      expect(f.x).toBeCloseTo(d.x / l, 6);
      expect(f.y).toBeCloseTo(d.y / l, 6);
      expect(f.z).toBeCloseTo(d.z / l, 6);
    }
  });
});

describe('mouse look', () => {
  it('turns right when the mouse moves right and clamps the pitch', () => {
    const v = applyLook({ yaw: 0, pitch: 0 }, 100, 0);
    expect(v.yaw).toBeLessThan(0);
    expect(forward(v).x).toBeGreaterThan(0);
    expect(applyLook({ yaw: 0, pitch: 0 }, 0, -50).pitch).toBeGreaterThan(0);
    expect(applyLook({ yaw: 0, pitch: 0 }, 0, -100000).pitch).toBe(PITCH_LIMIT);
    expect(applyLook({ yaw: 0, pitch: 0 }, 0, 100000).pitch).toBe(-PITCH_LIMIT);
  });

  it('keeps yaw wrapped', () => {
    let v = { yaw: 0, pitch: 0 };
    for (let i = 0; i < 200; i++) v = applyLook(v, 400, 0);
    expect(Math.abs(v.yaw)).toBeLessThanOrEqual(Math.PI + 1e-9);
  });
});

describe('edge turning', () => {
  it('does nothing inside the dead zone', () => {
    for (const [x, y] of [[0, 0], [0.45, -0.4], [-0.5, 0.5]]) {
      const t = edgeTurn(x, y);
      expect(t.yaw).toBe(0);
      expect(t.pitch).toBe(0);
    }
  });

  it('turns toward the edge the hand is at, faster the further out it is', () => {
    expect(edgeTurn(0.9, 0).yaw).toBeLessThan(0); // reticle right -> turn right (yaw falls)
    expect(edgeTurn(-0.9, 0).yaw).toBeGreaterThan(0);
    expect(edgeTurn(0, 0.9).pitch).toBeGreaterThan(0);
    expect(Math.abs(edgeTurn(0.95, 0).yaw)).toBeGreaterThan(Math.abs(edgeTurn(0.7, 0).yaw));
    expect(Math.abs(edgeTurn(5, 0).yaw)).toBeCloseTo(1.7, 6); // capped
  });
});

describe('hand aim', () => {
  it('mirrors the webcam picture: a hand on the image left lands on the screen right', () => {
    expect(imageToNdc(0.2, 0.5).x).toBeGreaterThan(0);
    expect(imageToNdc(0.8, 0.5).x).toBeLessThan(0);
    expect(imageToNdc(0.5, 0.2).y).toBeGreaterThan(imageToNdc(0.5, 0.8).y);
  });

  // cx, cy place the wrist; the palm centre is about half a palm above it.
  const at = (cx: number, cy: number, pose: 'open' | 'fist' = 'open') => handAimNdc(toImageSpace(synthHand(pose, { seed: 2, maxRotation: 0, noise: 0, scale: 1 }), cx, cy, 0.18));

  it('a hand in the middle of the webcam picture aims at the middle of the screen and turns nothing', () => {
    const mid = at(0.5, 0.6);
    expect(Math.abs(mid.x)).toBeLessThan(0.1);
    expect(Math.abs(mid.y)).toBeLessThan(0.15);
    const turn = edgeTurn(mid.x, mid.y);
    expect(turn.yaw).toBe(0);
    expect(turn.pitch).toBe(0);
  });

  it('moves the reticle with the hand, mirrored, and reaches the whole screen', () => {
    const mid = at(0.5, 0.6);
    expect(at(0.3, 0.6).x).toBeGreaterThan(mid.x + 0.4); // image left -> screen right
    expect(at(0.7, 0.6).x).toBeLessThan(mid.x - 0.4);
    expect(at(0.5, 0.4).y).toBeGreaterThan(mid.y + 0.4);
    // A low hand, still inside the picture, aims at the ground a few metres ahead...
    const low = at(0.5, 0.82);
    expect(low.y).toBeLessThan(-0.4);
    const ray = rayFromNdc(low.x, low.y, 62, 1.6, { yaw: 0, pitch: 0 });
    expect((1.62 / -ray.y) * Math.hypot(ray.x, ray.z)).toBeLessThan(9);
    // ...and the far corners are reachable.
    expect(at(0.18, 0.3).x).toBeGreaterThan(0.9);
    expect(at(0.18, 0.3).y).toBeGreaterThan(0.9);
    expect(at(0.82, 0.95).y).toBeLessThan(-0.9);
  });

  it('turns and tilts the view only when the hand is well off centre, both ways', () => {
    expect(edgeTurn(at(0.4, 0.6).x, at(0.4, 0.6).y).yaw).toBe(0);
    expect(edgeTurn(at(0.2, 0.6).x, 0).yaw).toBeLessThan(0);
    expect(edgeTurn(0, at(0.5, 0.3).y).pitch).toBeGreaterThan(0);
    expect(edgeTurn(0, at(0.5, 0.95).y).pitch).toBeLessThan(0);
  });

  it('draws the hand below the reticle and keeps it on screen', () => {
    expect(handScreenNdc({ x: 0.2, y: 0.1 })).toEqual({ x: 0.2, y: 0.1 - 0.4 });
    expect(handScreenNdc({ x: 0, y: -1 }).y).toBeGreaterThan(-1);
  });

  it('does not jump when the hand closes into a fist (charging must not move the aim)', () => {
    const open = at(0.5, 0.6, 'open');
    const fist = at(0.5, 0.6, 'fist');
    expect(Math.hypot(open.x - fist.x, open.y - fist.y)).toBeLessThan(0.02);
  });

  it('smooths jitter but follows a real move quickly', () => {
    const s = new AimSmoother();
    s.update(0, 0, 1 / 60);
    // Jitter of +-0.01 around 0: the output moves much less than the input.
    let maxOut = 0;
    for (let i = 0; i < 60; i++) {
      s.update(i % 2 ? 0.01 : -0.01, 0, 1 / 60);
      maxOut = Math.max(maxOut, Math.abs(s.x));
    }
    expect(maxOut).toBeLessThan(0.004);
    // A jump of 0.8 is mostly covered within a quarter of a second.
    for (let i = 0; i < 15; i++) s.update(0.8, 0.4, 1 / 60);
    expect(s.x).toBeGreaterThan(0.7);
    expect(s.y).toBeGreaterThan(0.35);
  });
});

describe('terrain ray march', () => {
  it('finds where a ray meets the ground', () => {
    const flat = () => 2;
    const t = marchHeight({ x: 0, y: 12, z: 0 }, { x: 0.6, y: -0.8, z: 0 }, flat);
    expect(t).not.toBeNull();
    expect(12 - 0.8 * t!).toBeCloseTo(2, 2);
    expect(marchHeight({ x: 0, y: 12, z: 0 }, { x: 0, y: 1, z: 0 }, flat)).toBeNull();
    // A hill in the way is hit before the flat ground behind it.
    const hill = (x: number) => (x > 10 && x < 20 ? 30 : 0);
    const h = marchHeight({ x: 0, y: 5, z: 0 }, { x: 1, y: 0, z: 0 }, hill)!;
    expect(h).toBeGreaterThan(9.4);
    expect(h).toBeLessThan(10.6);
  });
});

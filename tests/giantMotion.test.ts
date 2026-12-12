import { describe, expect, it } from 'vitest';
import { AI_CONFIG, THROWN_AT } from '../src/game/monsterAI';
import { DEATH_LOCK, RISE_TIME, STANCE, STEP_LENGTH, SWING_AT, damageStage, deathGlow, flinchStrength, footPath, getUp, legAngles, rageOf, riseSink, slamPose, slamRecover, throwPlan, tumble } from '../src/game/giantMotion';
import { HIP_Y, SHIN, THIGH, keepRig, takeRig } from '../src/game/giantBody';

const cfg = AI_CONFIG.golem;

describe('the giant walks: feet that do not slide', () => {
  const stride = STANCE * 2 * STEP_LENGTH;

  it('a planted foot goes back exactly as fast as the body goes forward', () => {
    // One cycle is two footfalls: the body covers 2 * STEP_LENGTH in it.
    const perCycle = 2 * STEP_LENGTH;
    for (let p = 0.02; p < STANCE - 0.02; p += 0.05) {
      const a = footPath(p, stride, 1), b = footPath(p + 0.01, stride, 1);
      expect(a.planted && b.planted).toBe(true);
      expect(a.up).toBe(0);
      expect(a.fwd - b.fwd).toBeCloseTo(perCycle * 0.01, 6);
    }
  });

  it('the foot leaves the ground where it stopped and lands where the next stance starts', () => {
    const eps = 1e-6;
    expect(footPath(STANCE - eps, stride, 1).fwd).toBeCloseTo(footPath(STANCE + eps, stride, 1).fwd, 3);
    expect(footPath(1 - eps, stride, 1).fwd).toBeCloseTo(footPath(0, stride, 1).fwd, 3);
    expect(footPath(STANCE + eps, stride, 1).up).toBeCloseTo(0, 3);
    expect(footPath(1 - eps, stride, 1).up).toBeCloseTo(0, 3);
  });

  it('is lifted in the swing, never higher than asked, and one foot always stands', () => {
    let top = 0;
    for (let p = 0; p < 1; p += 0.01) {
      const l = footPath(p, stride, 0.24, { fwd: 0, up: 0, planted: true, swing: 0 });
      const lUp = l.up, lPlanted = l.planted;
      const r = footPath(p + 0.5, stride, 0.24);
      expect(lPlanted || r.planted).toBe(true);
      expect(lUp).toBeGreaterThanOrEqual(0);
      top = Math.max(top, lUp);
    }
    expect(top).toBeGreaterThan(0.2);
    expect(top).toBeLessThanOrEqual(0.24);
    // Both feet are down while the weight changes over: the pause in each step.
    expect(footPath(0.02, stride, 1).planted && footPath(0.52, stride, 1).planted).toBe(true);
  });

  it('there is a footfall every STEP_LENGTH metres', () => {
    expect(STEP_LENGTH).toBe(2);
    // The left foot lands at whole cycles, the right half a cycle later: two per cycle.
    expect(footPath(0, stride, 1).planted).toBe(true);
    expect(footPath(0.5 + 0.5, stride, 1).planted).toBe(true);
  });

  it('the leg reaches where the foot is (two-bone IK)', () => {
    for (const [fwd, down] of [[0, 1.05], [0.3, 0.95], [-0.35, 0.9], [0.1, 0.6], [-0.2, 1.0]]) {
      const a = legAngles(fwd, down, THIGH, SHIN);
      const x = THIGH * Math.sin(a.thigh) + SHIN * Math.sin(a.thigh - a.knee);
      const y = THIGH * Math.cos(a.thigh) + SHIN * Math.cos(a.thigh - a.knee);
      expect(x).toBeCloseTo(fwd, 4);
      expect(y).toBeCloseTo(down, 4);
      expect(a.knee).toBeGreaterThanOrEqual(0);
    }
    // Out of reach: a straight leg toward the target, and no NaN.
    const far = legAngles(0.5, 3, THIGH, SHIN);
    expect(far.knee).toBeLessThan(0.12);
    expect(Number.isFinite(far.thigh)).toBe(true);
    // The feet reach the ground from the hip joint when it stands.
    expect(THIGH + SHIN).toBeLessThan(HIP_Y);
  });
});

describe('the slam: a tell the player can read', () => {
  it('starts from rest and lands the fists on the frame the hit is resolved', () => {
    const start = slamPose(0, cfg.windup);
    expect(start.raise + start.swing + start.coil).toBe(0);
    const end = slamPose(cfg.windup, cfg.windup);
    expect(end.swing).toBe(1);
    expect(end.raise).toBe(1);
  });

  it('the arms are overhead for most of the wind-up before they come down', () => {
    let upFor = 0;
    for (let t = 0; t < cfg.windup; t += 0.01) {
      const p = slamPose(t, cfg.windup);
      if (p.raise > 0.5 && p.swing === 0) upFor += 0.01;
    }
    // Over half a second of raised arms: time to see it and step out.
    expect(upFor).toBeGreaterThan(0.55);
  });

  it('the downswing is short, late and only ever goes down', () => {
    expect(slamPose(cfg.windup * SWING_AT - 0.01, cfg.windup).swing).toBe(0);
    expect(cfg.windup * (1 - SWING_AT)).toBeGreaterThan(0.15);
    expect(cfg.windup * (1 - SWING_AT)).toBeLessThan(0.35);
    let last = 0;
    for (let t = 0; t <= cfg.windup; t += 0.01) {
      const s = slamPose(t, cfg.windup).swing;
      expect(s).toBeGreaterThanOrEqual(last);
      last = s;
    }
  });

  it('the fists stay in the ground, then it straightens before it walks again', () => {
    expect(slamRecover(0, cfg.recover)).toBe(1);
    expect(slamRecover(0.3, cfg.recover)).toBe(1);
    expect(slamRecover(cfg.recover * 0.8, cfg.recover)).toBe(0);
    let last = 1;
    for (let t = 0; t <= cfg.recover; t += 0.05) {
      const v = slamRecover(t, cfg.recover);
      expect(v).toBeLessThanOrEqual(last);
      last = v;
    }
  });
});

describe('hits it answers', () => {
  it('a burn ticking every frame does not rock it; a fireball does; a meteor does more', () => {
    expect(flinchStrength(0.5)).toBe(0);
    expect(flinchStrength(3.9, 5)).toBe(0);
    const fireball = flinchStrength(48, 4), meteor = flinchStrength(124, 15);
    expect(fireball).toBeGreaterThan(0.2);
    expect(meteor).toBeGreaterThan(fireball + 0.3);
    expect(flinchStrength(5000, 500)).toBe(1);
  });

  it('pieces break off at three quarters, half and a quarter of its health', () => {
    expect(damageStage(1)).toBe(0);
    expect(damageStage(0.76)).toBe(0);
    expect(damageStage(0.75)).toBe(1);
    expect(damageStage(0.5)).toBe(2);
    expect(damageStage(0.25)).toBe(3);
    expect(damageStage(0)).toBe(3);
  });

  it('its light grows hotter as its health falls, and only then', () => {
    expect(rageOf(1)).toBe(0);
    expect(rageOf(0.05)).toBeCloseTo(1, 1);
    let last = 0;
    for (let f = 1; f >= 0; f -= 0.05) {
      const r = rageOf(f);
      expect(r).toBeGreaterThanOrEqual(last);
      expect(r).toBeLessThanOrEqual(1);
      last = r;
    }
  });

  it('a great blast throws it: the harder, the higher the arc and the longer it lies', () => {
    const soft = throwPlan(THROWN_AT, THROWN_AT), hard = throwPlan(THROWN_AT * 4, THROWN_AT);
    expect(hard.lie).toBeGreaterThan(soft.lie);
    expect(hard.arc).toBeGreaterThan(soft.arc);
    // It is always down long enough to be seen, and never out of the fight for long.
    expect(soft.lie + soft.getUp).toBeGreaterThan(1.5);
    expect(throwPlan(1e3, THROWN_AT).lie + hard.getUp).toBeLessThan(3);
    expect(tumble(0)).toBe(0);
    expect(tumble(1)).toBe(1);
    expect(getUp(0)).toBe(1);
    expect(getUp(1)).toBeCloseTo(0);
    let last = 1;
    for (let u = 0; u <= 1; u += 0.05) {
      expect(getUp(u)).toBeLessThanOrEqual(last + 1e-9);
      last = getUp(u);
    }
  });
});

describe('rising and dying', () => {
  it('comes out of the ground in two heaves with a hang between', () => {
    expect(riseSink(0)).toBe(1);
    expect(riseSink(RISE_TIME)).toBeCloseTo(0);
    let last = 1;
    for (let t = 0; t <= RISE_TIME; t += 0.05) {
      expect(riseSink(t)).toBeLessThanOrEqual(last + 1e-9);
      last = riseSink(t);
    }
    // The hang: it does not move between the heaves.
    expect(riseSink(RISE_TIME * 0.43)).toBeCloseTo(riseSink(RISE_TIME * 0.49), 5);
    // Short enough that it is clear of the ground long before it can reach the player (105 m at 1.5 m/s).
    expect(RISE_TIME).toBeLessThan(6);
  });

  it('the dead body stands locked for about a second, the light running away at the end', () => {
    expect(DEATH_LOCK).toBeGreaterThan(0.8);
    expect(DEATH_LOCK).toBeLessThan(1.6);
    expect(deathGlow(0)).toBe(0);
    expect(deathGlow(DEATH_LOCK)).toBe(1);
    expect(deathGlow(DEATH_LOCK / 2)).toBeLessThan(0.3);
  });
});

describe('the body', () => {
  it('is one mesh for each moving part, plus the pieces that break off', () => {
    const rig = takeRig();
    let meshes = 0, shells = 0;
    rig.group.traverse((o) => {
      const m = o as { isMesh?: boolean; userData: { outline?: boolean } };
      if (!m.isMesh) return;
      if (m.userData.outline) shells++;
      else meshes++;
    });
    expect(Object.keys(rig.parts).length).toBe(14);
    expect(meshes).toBe(14 + rig.shed.length);
    expect(shells).toBe(meshes);
    // One material for the body and one for its ink: one shader program each.
    expect(rig.mats.length).toBe(2);
    keepRig(rig);
  });

  it('has something to lose at each damage stage', () => {
    const rig = takeRig();
    for (const stage of [1, 2, 3]) expect(rig.shed.some((s) => s.stage === stage)).toBe(true);
    for (const s of rig.shed) expect(s.anchors.length).toBeGreaterThan(0);
    keepRig(rig);
  });

  it('always has twenty and more small stones to throw off at the killing blow, even stripped of its pieces', () => {
    const rig = takeRig();
    const small = rig.anchors.filter((a) => a.size <= 0.32).length;
    expect(small).toBeGreaterThanOrEqual(26);
    // And enough left for the body to come apart after.
    expect(rig.anchors.length - 26).toBeGreaterThanOrEqual(20);
    keepRig(rig);
  });

  it('a rig handed back is handed out again, whole', () => {
    const rig = takeRig();
    rig.shed[0].mesh.visible = false;
    rig.u.uBurn.value = 0.7;
    rig.u.uDeath.value = 1;
    rig.parts.head.rotation.x = 1;
    keepRig(rig);
    const again = takeRig();
    expect(again).toBe(rig);
    expect(again.shed[0].mesh.visible).toBe(true);
    expect(again.u.uBurn.value).toBe(0);
    expect(again.u.uDeath.value).toBe(0);
    expect(again.parts.head.rotation.x).toBe(0);
    keepRig(again);
  });
});

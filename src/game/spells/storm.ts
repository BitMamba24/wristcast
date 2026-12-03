// Chidori: lightning gathers round the hand while the spell is held ready. Casting
// throws the caster forward along the aim, a few strides in a blink, and the charge goes
// off in the first monster in the way: one heavy hit, with arcs jumping to whatever stands
// near. Short range, high damage.

import * as THREE from 'three';
import { spellRibbons } from './ribbons';
import type { Aim, Spell, SpellContext, SpellTarget } from './types';
import type { LoopHandle } from '../audio';

/** Furthest the dash carries (m). */
export const DASH_RANGE = 16;
const DASH_SPEED = 70;
const COOLDOWN = 0.6;
const GOLD = '#ffd36a';

export interface DashPlan {
  /** Metres to travel along the ground. */
  distance: number;
  /** Index of the monster struck, or -1. */
  target: number;
}

/**
 * Where a dash along `dir` from `eye` ends. It stops short of the first monster within
 * reach of the line (so the strike lands in front of the caster), or short of whatever the
 * aim ray hits, and never goes further than DASH_RANGE or backwards.
 */
export function planDash(eye: THREE.Vector3, dir: THREE.Vector3, obstacle: number, monsters: { pos: THREE.Vector3; radius: number; alive: boolean }[]): DashPlan {
  let target = -1;
  let best = Infinity;
  for (let i = 0; i < monsters.length; i++) {
    const m = monsters[i];
    if (!m.alive) continue;
    const rel = m.pos.clone().sub(eye);
    const along = rel.dot(dir);
    // A giant can have its front within dash reach while its centre is several
    // metres beyond it. Keep the existing small-target reach.
    if (along < 0 || along > best || along > DASH_RANGE + Math.max(2.5, m.radius)) continue;
    if (rel.addScaledVector(dir, -along).length() > m.radius + 1.0) continue;
    best = along;
    target = i;
  }
  const flat = Math.hypot(dir.x, dir.z);
  const stop = target >= 0 ? best - monsters[target].radius * 1.5 - 3 : Math.min(DASH_RANGE, obstacle - 1.5);
  return { distance: Math.max(0, Math.min(DASH_RANGE, stop)) * flat, target };
}

interface Pending {
  t: number;
  target: SpellTarget | null;
  from: THREE.Vector3;
  dir: THREE.Vector3;
  distance: number;
}

// The bright hooked edge and its shorter echo share a strike plane. The tips trail
// behind the centre in depth so the cut still reads when the hand aims off-axis.
function lightningCut() {
  return spellRibbons(2, 48, '#ffbe3d', (strand, u) => {
    const x = (u - 0.5) * (strand ? 1.65 : 2);
    const bow = 0.31 * (1 - 4 * (u - 0.5) ** 2) - strand * 0.11;
    const width = (strand ? 0.018 : 0.095) * Math.sin(Math.PI * u) ** 0.75;
    const z = 0.2 * x * x;
    return [[x, bow - width, z], [x, bow + width, z]];
  });
}

export class StormEdge implements Spell {
  readonly id = 'storm';
  readonly name = 'Chidori';
  readonly color = GOLD;
  readonly color2 = '#fff6d8';
  readonly gesture = 'threeSide';
  readonly style = 'instant';
  readonly hint = { hand: 'Push your palm toward the screen to dash and strike', mouse: 'Click to dash and strike', ready: 'Open your hand' };
  private crackle: LoopHandle | null = null;
  private heldFrame = -10;
  private arc = 0;
  private cool = 0;
  private pending: Pending | null = null;
  private glow = 0;
  private after = 0;
  private afterAt = new THREE.Vector3();
  private cut: ReturnType<typeof lightningCut> | null = null;
  private cutAge = 0;
  private cutRadius = 1;

  warmUp(ctx: SpellContext) {
    if (!this.cut) {
      this.cut = lightningCut();
      ctx.scene.add(this.cut);
    }
    return [];
  }

  cooldownLeft() {
    return this.cool;
  }

  /** Lightning worrying at the staff while the spell is the selected one. */
  held(ctx: SpellContext, aim: Aim, dt: number) {
    this.heldFrame = ctx.frameNo;
    if (!this.crackle) this.crackle = ctx.sfx.stormCrackle();
    this.arc -= dt;
    if (this.arc <= 0) {
      this.arc = 0.05 + Math.random() * 0.09;
      const rnd = () => (Math.random() - 0.5) * 2;
      const a = aim.origin.clone().add(new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(0.03));
      const b = aim.origin.clone().add(new THREE.Vector3(rnd(), rnd() * 0.8 + 0.2, rnd()).multiplyScalar(0.16 + Math.random() * 0.14));
      ctx.bolts.add(a, b, { width: 0.004, jag: 0.3, branches: 1, life: 0.09, color: GOLD, intensity: 1.5 });
      this.glow = 1;
    }
    // The light flickers with the arcs.
    this.glow = Math.max(0, this.glow - dt * 9);
    ctx.light(aim.origin, GOLD, 1 + 4 * this.glow, 8);
  }

  cast(ctx: SpellContext, aim: Aim) {
    const flat = new THREE.Vector3(aim.dir.x, 0, aim.dir.z);
    if (flat.lengthSq() < 1e-6) return;
    const plan = planDash(aim.eye, aim.dir, aim.eye.distanceTo(aim.point), ctx.monsters);
    const target = plan.target >= 0 ? ctx.monsters[plan.target] : null;
    const time = Math.max(0.06, plan.distance / DASH_SPEED);
    if (plan.distance > 0.5) ctx.player.dash(flat.x, flat.z, DASH_SPEED, plan.distance / DASH_SPEED);
    this.pending = { t: time, target, from: aim.origin.clone(), dir: aim.dir.clone(), distance: plan.distance };
    this.cool = COOLDOWN;
    // The world stretches: the view widens and blurs toward where the caster is going.
    ctx.fovKick(1);
    ctx.post.punch(0.6, 0.5, 0.5);
    ctx.post.kick(0.4);
    ctx.addShake(0.3);
    ctx.sfx.stormStrike();
    ctx.stats.storms++;
  }

  update(ctx: SpellContext, dt: number) {
    this.cool = Math.max(0, this.cool - dt);
    if (this.crackle && ctx.frameNo - this.heldFrame > 2) {
      this.crackle.stop(0.12);
      this.crackle = null;
    }
    if (this.after > 0) {
      this.after -= dt;
      ctx.mood('spark', Math.min(1, this.after / 0.35), this.afterAt);
    }
    if (this.cut?.visible) {
      this.cutAge += dt;
      const t = Math.min(1, this.cutAge / 0.38);
      this.cut.scale.setScalar(this.cutRadius * (0.25 + 0.75 * (1 - (1 - t) ** 3)));
      this.cut.material.uniforms.uFade.value = 1 - t * t;
      this.cut.material.uniforms.uTime.value = this.cutAge;
      if (t >= 1) this.cut.visible = false;
    }
    const p = this.pending;
    if (!p) return;
    p.t -= dt;
    // Sparks peel off the caster during the dash.
    ctx.light(ctx.aim.origin, GOLD, 9, 20);
    if (p.t > 0) return;
    this.pending = null;
    this.strike(ctx, p);
  }

  private strike(ctx: SpellContext, p: Pending) {
    const rnd = () => (Math.random() - 0.5) * 2;
    const hand = ctx.aim.origin.clone();
    const t = p.target && p.target.alive ? p.target : null;
    const at = t
      ? t.pos.clone().addScaledVector(hand.clone().sub(t.pos).normalize(), t.radius)
      : hand.clone().addScaledVector(ctx.aim.dir, 2.2);
    if (!t) at.y = Math.max(at.y - 0.6, ctx.groundHeight(at.x, at.z) + 0.2);
    ctx.sfx.stormContact(at);
    if (!this.cut) this.warmUp(ctx);
    const cut = this.cut!;
    // Set the plane once in world space. A solid target can occlude its far edge.
    cut.position.copy(at).addScaledVector(p.dir, -0.15);
    cut.quaternion.copy(ctx.camera.quaternion);
    cut.rotateZ(-0.3);
    this.cutAge = 0;
    this.cutRadius = t ? Math.max(2.2, t.radius * 1.8) : 1.6;
    cut.scale.setScalar(this.cutRadius * 0.25);
    cut.material.uniforms.uFade.value = 1;
    cut.visible = true;
    // The main discharge: several thick bolts from the hand into the target.
    // Drawn from the target back to the hand: a bolt tapers toward its far end, and the thin end
    // belongs next to the eye.
    for (let i = 0; i < 4; i++) ctx.bolts.add(at.clone().add(new THREE.Vector3(rnd(), rnd(), rnd()).multiplyScalar(t ? t.radius * 0.5 : 0.3)), hand, { width: 0.035 + Math.random() * 0.03, jag: 0.22, branches: 3, life: 0.3 + Math.random() * 0.15, color: GOLD, intensity: 2.2 });
    // A burst of arcs out of the point of impact.
    for (let i = 0; i < 9; i++) {
      const d = new THREE.Vector3(rnd(), Math.abs(rnd()) * 0.8, rnd()).normalize().multiplyScalar(2.5 + Math.random() * 3.5);
      ctx.bolts.add(at, at.clone().add(d), { width: 0.03, jag: 0.26, branches: 2, life: 0.22 + Math.random() * 0.2, color: GOLD, intensity: 1.8 });
    }
    if (t) {
      t.damage(170, 'arcane', hand, 12);
      // It jumps to up to four more standing near, weaker each time.
      let jumps = 0;
      for (const m of ctx.monsters) {
        if (m === t || !m.alive || jumps >= 4) continue;
        if (m.pos.distanceTo(at) > 8) continue;
        jumps++;
        ctx.bolts.add(at, m.pos, { width: 0.07, jag: 0.2, branches: 2, life: 0.32, color: GOLD, intensity: 2.2 });
        m.damage(48 - jumps * 6, 'arcane', at, 5);
        ctx.fx.sparks.emit({ count: 14, pos: m.pos, spread: m.radius, color: '#ffffff', color2: GOLD, intensity: 3.5, size: 0.08, life: 0.5, speed: 6, gravity: 6 });
      }
    } else {
      // Nothing to hit: it earths itself and jolts loose whatever wall is in reach.
      ctx.smash(at, 2.8, 8);
      const d = ctx.destructibles;
      const touched = new Set<number>();
      for (const piece of [...d.pieces.values()]) {
        if (piece.dieAt < Infinity || piece.mesh.position.distanceTo(at) > 2.6 + piece.radius) continue;
        touched.add(piece.building);
        d.makeDynamic(piece);
        const k = 7 * piece.body.mass();
        piece.body.applyImpulse({ x: p.dir.x * k, y: 0.5 * k, z: p.dir.z * k }, true);
      }
      for (const b of touched) d.activateBuilding(b);
    }
    ctx.fx.sparks.emit({ count: 60, pos: at, spread: 0.5, color: '#ffffff', color2: GOLD, intensity: 4, size: 0.09, life: 0.7, speed: 12, gravity: 9, drag: 1 });
    ctx.vol.emit({ count: 4, pos: at, spread: 0.8, speed: 3, size: 0.9, grow: 1.2, life: 1.1, heat: 0, drag: 2, buoyancy: 1, fadeAt: 0.25, color: '#6a6660' });
    ctx.flash.color.set(GOLD);
    ctx.flash.position.copy(at).y += 1;
    // The strike is at arm's length: a light this close must be modest or it bleaches the view.
    ctx.flash.intensity = 9;
    ctx.flash.distance = 26;
    this.after = 0.7;
    this.afterAt.copy(at);
    ctx.impact(at, 0.3, [1, 0.85, 0.45]);
    ctx.addShake(0.55);
  }

  reset() {
    this.pending = null;
    if (this.cut) this.cut.visible = false;
    this.cool = 0;
    this.after = 0;
    this.crackle?.stop(0.1);
    this.crackle = null;
  }
}

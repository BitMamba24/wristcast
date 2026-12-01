// A fiery blast, shared by Fireball, Meteor and the Singularity collapse: effects, building
// fracture and impulses, monster damage and knockback, debris, and burnt grass.

import * as THREE from 'three';
import { Flashball, Shockwave, Starburst } from '../effects';
import { PALETTE } from '../volume';
import type { SpellContext } from './types';

export interface BlastOptions {
  radius?: number;
  /** Damage at the centre; falls off to 30% at the edge. */
  damage?: number;
  /** Impulse scale on pieces and monsters. */
  force?: number;
  /** Radius of grass burnt (0 = none). */
  burn?: number;
  /** Scale of sparks, sound and the shared light (1 = fireball). */
  scale?: number;
  /** Radius of the ball of fire in metres. Looks only: damage and physics use `radius`. */
  visual?: number;
  /** Seconds the smoke column keeps rising afterwards. */
  linger?: number;
  /** Rock chunks thrown out. */
  ejecta?: number;
  kind?: 'fire' | 'arcane';
  /** False when the caller plays its own impact sound. */
  sound?: boolean;
  /** False leaves out the drawn star of the hit. */
  star?: boolean;
  /** Radius (m) of a smooth white-hot ball at the first instant, before the fire shows (0 = none). */
  ball?: number;
}

/**
 * Share of a blast's damage (and knockback) dealt at `dist` metres from its centre: all of
 * it at the centre, 30% at the edge, none beyond `radius`.
 */
export function blastFalloff(dist: number, radius: number) {
  if (dist > radius) return 0;
  return 1 - 0.7 * Math.max(0, dist / radius);
}

const shockwaves: (Shockwave | Starburst | Flashball)[] = [];

/** Adds a drawn effect that updates and removes itself (a ring, a ball of light). */
export function addDrawn(ctx: SpellContext, fx: Shockwave | Starburst | Flashball) {
  shockwaves.push(fx);
  ctx.scene.add(fx.mesh);
}

/** What a blast leaves behind: light on the ground, a warm sky, a column of smoke. */
interface Afterglow {
  at: THREE.Vector3;
  size: number;
  t: number;
  linger: number;
  arcane: boolean;
  carry: number;
}
const afterglows: Afterglow[] = [];
const tmpV = new THREE.Vector3();

export interface FireburstOptions {
  arcane?: boolean;
  /** Colour ramp of the fire (default: fire, or arcane when `arcane` is set). */
  palette?: number;
  /** Colour the puffs cool to. */
  smoke?: string;
  /** Seconds of smoke column afterwards (0 = none). */
  linger?: number;
}

/**
 * A solid ball of fire of radius `size` metres that swells, rolls upward and cools to
 * smoke, with a skirt of dust racing along the ground. Looks only.
 */
export function fireburst(ctx: SpellContext, at: THREE.Vector3, size: number, o: FireburstOptions = {}) {
  const vol = ctx.vol;
  const arcane = !!o.arcane;
  const palette = o.palette ?? (arcane ? PALETTE.arcane : PALETTE.fire);
  const smoke = o.smoke ?? (arcane ? '#3a2d58' : '#6b635c');
  const hot = 1.5;
  const burn = 0.75 + size * 0.11;
  const life = 2.4 + size * 0.36;
  // The ball itself: thrown outward, slowed hard, then lifted by its own heat.
  vol.emit({ count: 10 + size * 5.2, pos: at, spread: size * 0.5, spreadY: size * 0.35, speed: size * 2.3, vel: tmpV.set(0, size * 0.7, 0), size: size * 0.33, grow: 0.85, life, heat: hot, cool: hot / burn, drag: 2.5, buoyancy: 1.2 + size * 0.22, fadeAt: 0.45, color: smoke, palette });
  // A hotter heart that outlasts the shell.
  vol.emit({ count: 4 + size * 1.2, pos: tmpV.set(at.x, at.y + size * 0.25, at.z), spread: size * 0.4, speed: size * 0.8, vel: new THREE.Vector3(0, size * 0.9, 0), size: size * 0.4, grow: 0.5, life: life * 0.8, heat: hot * 1.15, cool: hot / (burn * 1.5), drag: 2.2, buoyancy: 1.6 + size * 0.25, fadeAt: 0.5, color: smoke, palette });
  if (size > 6) {
    // Big ones throw a stem straight up that mushrooms over.
    for (let i = 0; i < 7; i++) {
      const k = i / 6;
      vol.emit({ count: 2, pos: tmpV.set(at.x, at.y + size * 0.3 * k, at.z), spread: size * 0.35, vel: new THREE.Vector3(0, size * (1.4 + k * 2.2), 0), speed: size * 0.35, size: size * (0.3 + 0.12 * k), grow: 1.0, life: life * 1.15, heat: hot * 1.1, cool: hot / (burn * (1.2 + k * 0.5)), drag: 1.5, buoyancy: 0.8, fadeAt: 0.5, color: smoke, palette });
    }
  }
  // The skirt along the ground.
  const gy = ctx.groundHeight(at.x, at.z);
  if (at.y - gy < size) {
    const ring = Math.round((10 + size * 1.6) * Math.max(0.4, vol.budget));
    const off = Math.random() * 6.28;
    for (let i = 0; i < ring; i++) {
      const a = off + (i / ring) * Math.PI * 2;
      const sp = size * (2.1 + Math.random() * 0.9);
      vol.emit({ count: 1 / Math.max(0.4, vol.budget), pos: tmpV.set(at.x + Math.cos(a) * size * 0.3, gy + size * 0.1, at.z + Math.sin(a) * size * 0.3), vel: new THREE.Vector3(Math.cos(a) * sp, size * 0.12, Math.sin(a) * sp), size: size * 0.2, grow: 1.1, life: 1.6 + size * 0.2, heat: arcane ? 0.55 : 0.42, cool: 0.5, drag: 2.3, buoyancy: 0.5, fadeAt: 0.3, color: arcane ? '#4a3a6a' : '#9a8873', palette });
    }
  }
  afterglows.push({ at: at.clone(), size, t: 0, linger: o.linger ?? 0, arcane, carry: 0 });
}

export function warmBlast(): THREE.Object3D[] {
  return [new Shockwave(new THREE.Vector3(0, 1, 0)).mesh, new Flashball(new THREE.Vector3(0, 1, 0), 1).mesh];
}

export function blast(ctx: SpellContext, at: THREE.Vector3, o: BlastOptions = {}) {
  const radius = o.radius ?? 6.5;
  const scale = o.scale ?? 1;
  const force = o.force ?? 16;
  const arcane = o.kind === 'arcane';
  ctx.stats.explosions++;
  if (o.sound !== false) ctx.sfx.explosion(at, scale);
  const visual = o.visual ?? 4.6 * scale;
  ctx.addShake(0.3 + visual * 0.055, at, 36 + visual * 13);
  ctx.flash.color.set(arcane ? '#b08cff' : '#ffaa55');
  ctx.flash.position.copy(at).add(new THREE.Vector3(0, 1 + visual * 0.2, 0));
  ctx.flash.intensity = 34 * scale;
  ctx.flash.distance = 14 + visual * 5;
  ctx.impact(at, visual / 13, arcane ? [0.5, 0.3, 1] : [1, 0.55, 0.2]);
  const { sparks } = ctx.fx;
  const n = Math.min(2.2, scale);
  if (arcane) sparks.emit({ count: 90 * n, pos: at, spread: 0.6, color: '#ffffff', color2: '#9a6bff', intensity: 3, size: 0.12, life: 1.5, speed: 16 * scale, gravity: 4, drag: 0.8 });
  else {
    sparks.emit({ count: 50 * n, pos: at, spread: 0.6, color: '#ffe08a', color2: '#ff6a1a', intensity: 1.8, size: 0.3, life: 0.4, speed: 10 * scale, drag: 4 });
    sparks.emit({ count: 70 * n, pos: at, spread: 0.5, color: '#ffcf6b', color2: '#ff3d00', intensity: 3, size: 0.1, life: 1.8 + visual * 0.08, speed: 9 + visual * 1.6, gravity: 9, drag: 0.6 });
  }
  fireburst(ctx, at, visual, { arcane, linger: o.linger ?? (arcane ? 0 : 1.5 + visual * 0.5) });
  const gy = ctx.groundHeight(at.x, at.z);
  const sw = new Shockwave(new THREE.Vector3(at.x, Math.max(at.y - 0.5, gy), at.z), Math.max(radius * 1.5, visual * 2.4), arcane ? new THREE.Color(1.4, 0.8, 2.6) : undefined);
  shockwaves.push(sw);
  ctx.scene.add(sw.mesh);
  // The drawn flash of the hit, and a scatter of star-shaped sparks.
  if (o.star !== false) addDrawn(ctx, new Starburst(new THREE.Vector3(at.x, at.y + visual * 0.25, at.z), visual * 1.5, arcane ? new THREE.Color(1.1, 0.6, 1.9) : new THREE.Color(1.7, 0.85, 0.25), 0.13 + visual * 0.006));
  if (o.ball) addDrawn(ctx, arcane ? new Flashball(new THREE.Vector3(at.x, at.y, at.z), o.ball, new THREE.Color(1.45, 1.35, 1.6), new THREE.Color(0.75, 0.4, 1.5), 0.4) : new Flashball(new THREE.Vector3(at.x, at.y + o.ball * 0.3, at.z), o.ball));
  ctx.fx.ice.emit({ count: 10 * n, pos: at, spread: visual * 0.2, color: '#ffffff', color2: arcane ? '#c9a8ff' : '#ffd27a', intensity: 2.2, size: 0.35 + visual * 0.05, life: 0.45, speed: 9 + visual * 2.2, drag: 3.2 });

  // Buildings: fracture what is close, throw everything in range.
  const d = ctx.destructibles;
  const near = [...d.pieces.values()].filter((p) => p.dieAt === Infinity && p.mesh.position.distanceTo(at) < radius + p.radius);
  const touched = new Set<number>();
  for (const p of near) {
    if (!d.pieces.has(p.id)) continue;
    const dist = p.mesh.position.distanceTo(at);
    touched.add(p.building);
    let parts = [p];
    if (dist < radius * 0.4 + p.radius * 0.5 && p.radius > 0.35) {
      const rnd = () => Math.random() * 2 - 1;
      const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(new THREE.Vector3(rnd(), rnd(), rnd()).normalize(), p.mesh.position.clone().lerp(at, 0.3));
      const split = d.slicePiece(p, plane, { forceDynamic: true, separate: 1 });
      if (split.length) parts = split;
      else if (!d.pieces.has(p.id)) parts = [];
    }
    for (const q of parts) {
      d.makeDynamic(q);
      const dir = q.mesh.position.clone().sub(at);
      const dd = Math.max(0.5, dir.length());
      dir.normalize();
      dir.y += 0.6;
      const k = force * q.body.mass() * Math.max(0, 1 - dd / (radius + q.radius));
      q.body.applyImpulse({ x: dir.x * k, y: dir.y * k, z: dir.z * k }, true);
      const m3 = q.body.mass() * 3;
      q.body.applyTorqueImpulse({ x: (Math.random() - 0.5) * m3, y: (Math.random() - 0.5) * m3, z: (Math.random() - 0.5) * m3 }, true);
    }
  }
  for (const b of touched) d.activateBuilding(b);
  // Trees in the blast come down.
  ctx.smash(at, radius * 0.72, force);

  // Monsters.
  const dmg = o.damage ?? 45;
  for (const m of ctx.monsters) {
    if (!m.alive) continue;
    const dist = m.pos.distanceTo(at) - m.radius;
    const fall = blastFalloff(dist, radius);
    if (fall <= 0) continue;
    m.damage(dmg * fall, arcane ? 'arcane' : 'fire', at, force * 0.55 * fall);
  }
  // Loose rubble gets thrown too.
  ctx.debris.forEach((pos, mass) => {
    const dir = pos.clone().sub(at);
    const dist = dir.length();
    if (dist > radius) return null;
    dir.normalize();
    dir.y += 0.7;
    return dir.multiplyScalar(force * 0.7 * mass * (1 - dist / radius));
  });
  for (let i = 0; i < (o.ejecta ?? 0); i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = 4 + Math.random() * 9 * scale;
    ctx.debris.spawn(
      new THREE.Vector3(at.x + Math.cos(a) * 0.8, Math.max(gy, at.y) + 0.4, at.z + Math.sin(a) * 0.8),
      new THREE.Vector3(Math.cos(a) * sp, 5 + Math.random() * 9 * scale, Math.sin(a) * sp),
      0.18 + Math.random() * 0.3,
      Math.random() < 0.5 ? '#5d5248' : '#3a322c',
      5 + Math.random() * 3,
    );
  }
  if (o.burn !== 0 && !arcane && at.y - gy < radius) ctx.grass.burn(at.x, at.z, o.burn ?? radius * 0.8);
  // The player is not immune to their own fire.
  const pd = ctx.player.pos.distanceTo(at);
  if (pd < radius * 0.55) ctx.player.hurt(dmg * 0.25 * (1 - pd / (radius * 0.55)), at);
}

export function updateBlasts(ctx: SpellContext, dt: number) {
  for (let i = afterglows.length - 1; i >= 0; i--) {
    const g = afterglows[i];
    g.t += dt;
    // Firelight on the ground and a warm (or violet) sky that fade as the ball cools.
    const glow = Math.max(0, 1 - g.t / (1.2 + g.size * 0.2));
    if (glow > 0) {
      tmpV.set(g.at.x, g.at.y + g.size * (0.4 + g.t * 0.25), g.at.z);
      ctx.light(tmpV, g.arcane ? '#a070ff' : '#ff8a35', glow * glow * (18 + g.size * 7), 16 + g.size * 6);
      if (!g.arcane) ctx.mood('fire', glow * Math.min(1, g.size / 7), g.at);
    }
    // The column: dark smoke keeps climbing out of the crater, glowing at the root at first.
    if (g.t < g.linger) {
      const k = 1 - g.t / g.linger;
      g.carry += dt * (1.2 + g.size * 0.36) * (0.4 + 0.6 * k);
      while (g.carry >= 1) {
        g.carry -= 1;
        const a = Math.random() * 6.28, r = Math.random() * g.size * 0.3;
        tmpV.set(g.at.x + Math.cos(a) * r, g.at.y + g.size * 0.1, g.at.z + Math.sin(a) * r);
        ctx.vol.emit({ pos: tmpV, size: g.size * (0.16 + 0.1 * Math.random()), grow: 1.9, life: 4.5 + g.size * 0.45, heat: 0.75 * k * k, cool: 0.5, vel: new THREE.Vector3(0.9, 2.2 + g.size * 0.42, 0.4), speed: 0.6, drag: 0.22, buoyancy: 0.25, fadeAt: 0.4, color: '#665e58' });
      }
    }
    if (glow <= 0 && g.t >= g.linger) afterglows.splice(i, 1);
  }
  for (let i = shockwaves.length - 1; i >= 0; i--) {
    const sw = shockwaves[i];
    if (!sw.update(dt)) {
      ctx.scene.remove(sw.mesh);
      sw.dispose();
      shockwaves.splice(i, 1);
    }
  }
}

export function clearBlasts(ctx: SpellContext) {
  for (const sw of shockwaves) {
    ctx.scene.remove(sw.mesh);
    sw.dispose();
  }
  shockwaves.length = 0;
  afterglows.length = 0;
}

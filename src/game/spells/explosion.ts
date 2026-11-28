// A fiery blast, shared by Fireball, Meteor and the Singularity collapse: effects, building
// fracture and impulses, monster damage and knockback, debris, and burnt grass.

import * as THREE from 'three';
import { Shockwave } from '../effects';
import type { SpellContext } from './types';

export interface BlastOptions {
  radius?: number;
  /** Damage at the centre; falls off to 30% at the edge. */
  damage?: number;
  /** Impulse scale on pieces and monsters. */
  force?: number;
  /** Radius of grass burnt (0 = none). */
  burn?: number;
  /** Visual scale (1 = fireball). */
  scale?: number;
  /** Rock chunks thrown out. */
  ejecta?: number;
  kind?: 'fire' | 'arcane';
  /** False when the caller plays its own impact sound. */
  sound?: boolean;
}

const shockwaves: Shockwave[] = [];

export function warmBlast(): THREE.Object3D[] {
  return [new Shockwave(new THREE.Vector3(0, 1, 0)).mesh];
}

export function blast(ctx: SpellContext, at: THREE.Vector3, o: BlastOptions = {}) {
  const radius = o.radius ?? 6.5;
  const scale = o.scale ?? 1;
  const force = o.force ?? 16;
  const arcane = o.kind === 'arcane';
  ctx.stats.explosions++;
  if (o.sound !== false) ctx.sfx.explosion(at, scale);
  ctx.addShake(0.55 * Math.min(1.6, scale));
  ctx.flash.color.set(arcane ? '#b08cff' : '#ffaa55');
  ctx.flash.position.copy(at).add(new THREE.Vector3(0, 1, 0));
  ctx.flash.intensity = 30 * scale;
  ctx.flash.distance = 30 * scale;
  ctx.post.kick(0.4);
  if (arcane) ctx.post.flashColor(0.04, 0.02, 0.08);
  else ctx.post.flashColor(0.07, 0.04, 0.01);
  const { flames, sparks, smoke, dust } = ctx.fx;
  const n = Math.min(2.2, scale);
  if (arcane) {
    flames.emit({ count: 26 * n, pos: at, spread: 1.2 * scale, color: '#d9c2ff', color2: '#7a4dff', endColor: '#1a0a3a', intensity: 1.5, size: 1.5 * scale, life: 0.6, speed: 7 * scale, drag: 3.5, grow: 1.4 });
    sparks.emit({ count: 90 * n, pos: at, spread: 0.6, color: '#ffffff', color2: '#9a6bff', intensity: 3, size: 0.12, life: 1.5, speed: 16 * scale, gravity: 4, drag: 0.8 });
  } else {
    flames.emit({ count: 30 * n, pos: at, spread: 1.2 * scale, color: '#ffc867', color2: '#ff7a22', endColor: '#5a1204', intensity: scale > 1.5 ? 0.8 : 1.15, size: 1.5 * scale, life: 0.65, speed: 6.5 * scale, drag: 3.5, grow: 1.4 });
    sparks.emit({ count: 50 * n, pos: at, spread: 0.6, color: '#ffe08a', color2: '#ff6a1a', intensity: 1.8, size: 0.3, life: 0.4, speed: 10 * scale, drag: 4 });
    sparks.emit({ count: 70 * n, pos: at, spread: 0.5, color: '#ffcf6b', color2: '#ff3d00', intensity: 3, size: 0.1, life: 1.8, speed: 13 * scale, gravity: 9, drag: 0.6 });
  }
  smoke.emit({ count: 20 * n, pos: at.clone().add(new THREE.Vector3(0, 0.6, 0)), spread: 1.6 * scale, color: '#3a332e', color2: '#6d645b', size: 2.4 * scale, life: 3.2, speed: 2.2 * scale, gravity: -0.9, drag: 1.4, grow: 2.6 });
  dust.emit({ count: 20 * n, pos: at, spread: 2.2 * scale, color: '#9a8c7c', color2: '#c4b59c', size: 1.8 * scale, life: 2.0, speed: 3.5 * scale, gravity: 1.5, drag: 1.8, grow: 1.8 });
  const gy = ctx.groundHeight(at.x, at.z);
  const sw = new Shockwave(new THREE.Vector3(at.x, Math.max(at.y - 0.5, gy), at.z), radius * 1.5, arcane ? new THREE.Color(1.4, 0.8, 2.6) : undefined);
  shockwaves.push(sw);
  ctx.scene.add(sw.mesh);

  // Buildings: fracture what is close, throw everything in range.
  const d = ctx.destructibles;
  const near = [...d.pieces.values()].filter((p) => p.dieAt === Infinity && p.mesh.position.distanceTo(at) < radius + p.radius);
  const touched = new Set<number>();
  for (const p of near) {
    if (!d.pieces.has(p.id)) continue;
    const dist = p.mesh.position.distanceTo(at);
    if (p.frozen) {
      ctx.shatterPiece(p, at);
      continue;
    }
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

  // Monsters.
  const dmg = o.damage ?? 45;
  for (const m of ctx.monsters) {
    if (!m.alive) continue;
    const dist = m.pos.distanceTo(at) - m.radius;
    if (dist > radius) continue;
    const fall = 1 - 0.7 * Math.max(0, dist / radius);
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
}

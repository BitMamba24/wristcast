// Cleave: draw a line across the view, let go, and everything on the plane through the eye
// and that line is cut: building pieces are sliced in two, monsters are slashed. A crescent
// of light flies out along the cut.

import * as THREE from 'three';
import { CutTrail } from '../effects';
import type { Spell, SpellContext } from './types';

const COLOR = '#c9a8ff';
const RANGE = 60;

/** A crescent of light on the cut plane that sweeps away from the eye. */
class SlashWave {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private age = 1;
  constructor() {
    const N = 28;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array((N + 1) * 6), 3).setUsage(THREE.DynamicDrawUsage));
    const uv = new Float32Array((N + 1) * 4);
    const idx: number[] = [];
    for (let i = 0; i <= N; i++) {
      uv.set([i / N, 0, i / N, 1], i * 4);
      if (i < N) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
    }
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
      uniforms: { uFade: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform float uFade; varying vec2 vUv;
        void main() {
          float ends = smoothstep(0.0, 0.18, vUv.x) * smoothstep(1.0, 0.82, vUv.x);
          float edge = pow(vUv.y, 3.0);
          vec3 col = mix(vec3(0.9, 0.5, 2.2), vec3(3.2, 2.9, 4.0), edge);
          gl_FragColor = vec4(col, (edge * 0.9 + vUv.y * 0.12) * ends * uFade);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
    this.mesh.visible = false;
  }
  fire(eye: THREE.Vector3, dA: THREE.Vector3, dB: THREE.Vector3) {
    const pos = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const N = pos.count / 2 - 1;
    const q = new THREE.Quaternion().setFromUnitVectors(dA, dB);
    const qi = new THREE.Quaternion();
    const d = new THREE.Vector3();
    for (let i = 0; i <= N; i++) {
      // A little wider than the stroke, so the crescent has tapered horns.
      const t = -0.15 + (i / N) * 1.3;
      qi.identity().slerp(q, t);
      d.copy(dA).applyQuaternion(qi);
      pos.setXYZ(i * 2, d.x * 0.9, d.y * 0.9, d.z * 0.9);
      pos.setXYZ(i * 2 + 1, d.x, d.y, d.z);
    }
    pos.needsUpdate = true;
    this.mesh.position.copy(eye);
    this.age = 0;
    this.mesh.visible = true;
  }
  update(dt: number) {
    if (!this.mesh.visible) return;
    this.age += dt;
    const t = this.age / 0.5;
    this.mesh.scale.setScalar(2 + RANGE * (1 - Math.pow(1 - Math.min(1, t), 2)));
    this.mat.uniforms.uFade.value = Math.max(0, 1 - t) * Math.min(1, t * 12);
    if (t >= 1) this.mesh.visible = false;
  }
  hide() {
    this.mesh.visible = false;
  }
}

export class Cleave implements Spell {
  readonly id = 'cleave';
  readonly name = 'Cleave';
  readonly color = COLOR;
  readonly color2 = '#ffffff';
  readonly gesture = 'point';
  readonly style = 'stroke';
  readonly hint = { hand: 'Pinch and drag to mark a cut', mouse: 'Hold and drag to mark a cut, let go to slice', ready: 'Point to draw the blade' };
  private trail = new CutTrail();
  private wave = new SlashWave();
  private ndc: THREE.Vector2[] = [];
  private world: THREE.Vector3[] = [];
  private added = false;
  stroking = false;

  private attach(ctx: SpellContext) {
    if (this.added) return;
    this.added = true;
    ctx.scene.add(this.trail.group, this.wave.mesh);
  }

  warmUp(ctx: SpellContext) {
    this.attach(ctx);
    this.trail.setPoints([new THREE.Vector3(0, 3, 15), new THREE.Vector3(1, 3, 15)]);
    this.wave.fire(new THREE.Vector3(), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0.2, 0, -1).normalize());
    return [];
  }

  private worldAt(ctx: SpellContext, ndc: THREE.Vector2) {
    return ctx.camera.position.clone().addScaledVector(ctx.rayDir(ndc), 5);
  }

  strokeBegin(ctx: SpellContext, ndc: THREE.Vector2) {
    this.attach(ctx);
    this.stroking = true;
    this.ndc = [ndc.clone()];
    this.world = [this.worldAt(ctx, ndc)];
    ctx.sfx.blade();
  }

  strokeMove(ctx: SpellContext, ndc: THREE.Vector2) {
    if (!this.stroking) return;
    const last = this.ndc[this.ndc.length - 1];
    if (last.distanceTo(ndc) < 0.012) return;
    this.ndc.push(ndc.clone());
    this.world.push(this.worldAt(ctx, ndc));
    if (this.ndc.length > 80) {
      this.ndc.splice(1, 1);
      this.world.splice(1, 1);
    }
    this.trail.setPoints(this.world);
    if (Math.random() < 0.7) ctx.fx.sparks.emit({ count: 2, pos: this.world[this.world.length - 1], spread: 0.03, color: '#ffffff', color2: COLOR, intensity: 3, size: 0.05, life: 0.35, speed: 0.4 });
  }

  strokeCancel() {
    this.stroking = false;
    this.trail.hide();
  }

  /** Returns true when the stroke was long enough to cut. */
  strokeEnd(ctx: SpellContext) {
    if (!this.stroking) return false;
    this.stroking = false;
    this.trail.release();
    if (this.ndc.length < 2) return false;
    const a = this.ndc[0];
    const b = this.ndc[this.ndc.length - 1];
    if (a.distanceTo(b) < 0.06) return false;
    this.cut(ctx, a, b);
    return true;
  }

  /** Slices every piece and monster crossed by the plane through the eye and the stroke ends. */
  cut(ctx: SpellContext, a: THREE.Vector2, b: THREE.Vector2): number {
    this.attach(ctx);
    ctx.stats.cuts++;
    const d = ctx.destructibles;
    const cam = ctx.camera.position.clone();
    const dA = ctx.rayDir(a);
    const dB = ctx.rayDir(b);
    const n = new THREE.Vector3().crossVectors(dA, dB);
    if (n.lengthSq() < 1e-8) return 0;
    n.normalize();
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(n, cam);
    const u = dA.clone();
    const w = new THREE.Vector3().crossVectors(n, u);
    const angB = Math.atan2(dB.dot(w), dB.dot(u)) + 0.04;
    /** True when a sphere sits on the plane, inside the stroke's angle and in range. */
    const crosses = (c: THREE.Vector3, radius: number, range: number) => {
      if (Math.abs(plane.distanceToPoint(c)) > radius) return false;
      const rel = c.clone().sub(cam);
      const proj = rel.addScaledVector(n, -rel.dot(n));
      const len = proj.length();
      if (len > range || len < 0.5) return false;
      const ang = Math.atan2(proj.dot(w), proj.dot(u));
      const half = Math.asin(Math.min(1, radius / len));
      return !(ang + half < -0.04 || ang - half > angB);
    };
    this.wave.fire(cam, dA, dB);
    ctx.sfx.slash();
    const hit = [...d.pieces.values()].filter((p) => p.dieAt === Infinity && crosses(p.mesh.position, p.radius, 160));
    let count = 0;
    const touched = new Set<number>();
    const { sparks, dust } = ctx.fx;
    for (const p of hit) {
      if (p.frozen) {
        ctx.shatterPiece(p, p.mesh.position.clone().addScaledVector(n, 0.5));
        count++;
        continue;
      }
      const parts = d.slicePiece(p, plane, { separate: 0.9 });
      if (parts.length) {
        count++;
        touched.add(p.building);
        const c = parts[0].mesh.position.clone().lerp(parts[1]?.mesh.position ?? parts[0].mesh.position, 0.5);
        sparks.emit({ count: 16, pos: c, spread: p.radius, color: '#ffffff', color2: COLOR, intensity: 4, size: 0.14, life: 0.55, speed: 3.5, gravity: 4 });
        sparks.emit({ count: 8, pos: c, spread: p.radius * 0.6, color: '#ffe6b0', color2: '#ffb36b', intensity: 3, size: 0.06, life: 0.8, speed: 5, gravity: 9, drag: 0.8 });
        dust.emit({ count: 5, pos: c, spread: p.radius, color: '#d8ccb4', color2: '#b9ab92', size: 1.2, life: 1.8, speed: 0.8, grow: 2 });
      }
    }
    for (const b2 of touched) d.activateBuilding(b2);
    if (touched.size) splitApart(ctx, plane, touched);
    let slashed = 0;
    for (const m of ctx.monsters) {
      if (!m.alive || !crosses(m.pos, m.radius, RANGE)) continue;
      slashed++;
      m.damage(38, 'cut', cam, 4);
      sparks.emit({ count: 22, pos: m.pos, spread: m.radius, color: '#ffffff', color2: COLOR, intensity: 4, size: 0.14, life: 0.5, speed: 5, gravity: 4 });
    }
    if (count || slashed) {
      ctx.sfx.crack(Math.min(2, (count + slashed) / 4), hit[0]?.mesh.position ?? null);
      ctx.addShake(0.15);
      ctx.post.kick(0.15);
    }
    ctx.stats.slices += count;
    return count;
  }

  update(_ctx: SpellContext, dt: number) {
    this.trail.update(dt);
    this.wave.update(dt);
  }

  reset() {
    this.strokeCancel();
    this.wave.hide();
  }
}

/**
 * Makes a cut read clearly: on a slanted cut everything above the plane slides down the
 * slope; on a steep cut the two sides lean apart.
 */
function splitApart(ctx: SpellContext, plane: THREE.Plane, buildings: Set<number>) {
  const nUp = plane.normal.y >= 0 ? plane.normal.clone() : plane.normal.clone().negate();
  const flatness = nUp.y; // 1 = horizontal cut, 0 = vertical cut
  const down = new THREE.Vector3(0, -1, 0);
  const downhill = down.clone().addScaledVector(nUp, -down.dot(nUp));
  if (downhill.lengthSq() > 1e-6) downhill.normalize();
  const pl = new THREE.Plane(nUp, plane.normal.y >= 0 ? plane.constant : -plane.constant);
  const up = new THREE.Vector3(0, 1, 0);
  for (const p of ctx.destructibles.pieces.values()) {
    if (!buildings.has(p.building) || p.frozen || !p.dynamic) continue;
    const side = pl.distanceToPoint(p.mesh.position);
    const v = p.body.linvel();
    if (flatness > 0.3) {
      if (side <= 0) continue;
      const k = 1.4 + 3.2 * Math.sqrt(1 - flatness * flatness);
      p.body.setLinvel({ x: v.x + downhill.x * k, y: v.y + downhill.y * k, z: v.z + downhill.z * k }, true);
    } else {
      const s = Math.sign(side) || 1;
      const n = pl.normal.clone().multiplyScalar(s);
      p.body.setLinvel({ x: v.x + n.x * 1.1, y: v.y, z: v.z + n.z * 1.1 }, true);
      const axis = new THREE.Vector3().crossVectors(up, n).multiplyScalar(-0.6 * Math.min(1, p.mesh.position.y / 6));
      const w = p.body.angvel();
      p.body.setAngvel({ x: w.x - axis.x, y: w.y, z: w.z - axis.z }, true);
    }
  }
}

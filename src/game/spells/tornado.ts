// Fire Tornado: a whirling column of flame that wanders across the field for a few seconds,
// hunting the nearest monster. It burns the grass under it, lifts rubble and loose building
// pieces into its spin, and throws light monsters into the air.

import * as THREE from 'three';
import type { Aim, Spell, SpellContext } from './types';
import type { LoopHandle } from '../audio';
import { runeCircleMaterial } from '../runes';
import { groundNormal } from './meteor';

/** Height the physics reaches: lift on building pieces and monsters stops here. */
const HEIGHT = 15;
/** Height of the column you see: it climbs toward the clouds. Looks only. */
const VIS_H = 48;
const VIS_BASE = 2.1;
const VIS_TOP = 10.5;
const LIFE = 10;

/** Radius of the visible funnel at height y (m). */
export function funnelRadius(y: number) {
  const k = Math.min(1, Math.max(0, y / VIS_H));
  return VIS_BASE + (VIS_TOP - VIS_BASE) * Math.pow(k, 1.55);
}

const FUNNEL_VERT = /* glsl */ `
  uniform float uTime; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  void main() {
    vUv = uv;
    vec3 p = position;
    // The column snakes: each height swings on its own phase, more the higher it goes.
    float k = p.y / ${VIS_H.toFixed(1)};
    p.x += sin(p.y * 0.17 + uTime * 2.3) * 3.4 * k;
    p.z += cos(p.y * 0.14 + uTime * 1.9) * 3.4 * k;
    vec4 mv = modelViewMatrix * vec4(p, 1.0);
    vN = normalize(normalMatrix * normal);
    vV = normalize(-mv.xyz);
    gl_Position = projectionMatrix * mv;
  }`;
const NOISE = /* glsl */ `
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }`;
// The wall of the funnel: solid spiral bands of fire with ragged edges and gaps between
// them, yellow down the middle of each band, dark red at its rim, sooty toward the top.
const BANDS_FRAG = /* glsl */ `
  uniform float uTime, uFade; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  ${NOISE}
  void main() {
    float a = vUv.x * 6.2831853;
    float y = vUv.y;
    // Sampled on a circle, so the seam does not show.
    vec2 q = vec2(cos(a + uTime * 1.6), sin(a + uTime * 1.6));
    float n1 = n(q * 2.1 + vec2(0.0, y * 11.0 - uTime * 2.2));
    float n2 = n(q * 5.5 + vec2(7.0, y * 30.0 - uTime * 4.5));
    float arms = 3.0;
    float band = fract((a + uTime * 4.6) / 6.2831853 * arms - y * 5.0 + (n1 - 0.5) * 0.28);
    float gap = mix(0.28, 0.4, y) + (1.0 - uFade) * 0.6;
    float c = (band - gap) / (1.0 - gap) - (n2 - 0.5) * 0.16;
    float ends = smoothstep(0.0, 0.03, y) * smoothstep(1.0, 0.82, y);
    if (c < 0.0 || c > 1.0 || n2 > ends * 1.4) discard;
    float t = sin(c * 3.14159);
    float heat = t * (0.92 - y * 0.45) + (n1 - 0.5) * 0.35;
    vec3 col = vec3(0.42, 0.05, 0.02);
    col = mix(col, vec3(1.15, 0.26, 0.03), smoothstep(0.28, 0.34, heat));
    col = mix(col, vec3(1.4, 0.62, 0.08), smoothstep(0.55, 0.61, heat));
    col = mix(col, vec3(1.75, 1.2, 0.38), smoothstep(0.9, 0.96, heat));
    // The far wall, seen through the gaps, sits back in shadow; the top chars to smoke.
    float facing = dot(normalize(vN), normalize(vV));
    col *= facing > 0.0 ? 1.0 : 0.42;
    col = mix(col, vec3(0.2, 0.17, 0.16) * (0.6 + 0.6 * t), smoothstep(0.62, 0.98, y));
    gl_FragColor = vec4(col, 1.0);
  }`;
// The bright heart inside the wall.
const CORE_FRAG = /* glsl */ `
  uniform float uTime, uFade; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
  ${NOISE}
  void main() {
    float a = vUv.x * 6.2831853;
    float y = vUv.y;
    float spin = a + uTime * 9.0 - y * 16.0;
    vec2 q = vec2(cos(spin), sin(spin));
    float f = n(q * 2.2 + vec2(0.0, y * 14.0 - uTime * 3.4)) * 0.6 + n(q * 5.0 + vec2(3.0, y * 34.0 - uTime * 6.0)) * 0.4;
    float streak = smoothstep(0.35, 0.8, f);
    float edge = smoothstep(0.0, 0.04, y) * smoothstep(0.9, 0.45, y);
    vec3 col = mix(vec3(1.3, 0.3, 0.04), vec3(1.9, 0.9, 0.2), streak);
    float alpha = (streak * 0.8 + 0.1) * edge * uFade * 0.16;
    gl_FragColor = vec4(col * alpha, alpha);
  }`;

interface Twister {
  active: boolean;
  t: number;
  pos: THREE.Vector3;
  heading: THREE.Vector2;
  group: THREE.Group;
  mats: THREE.ShaderMaterial[];
  rune: THREE.Mesh;
  wind: LoopHandle | null;
  fire: LoopHandle | null;
  /** Emission carry-overs: fire, cap smoke, dust, rubble. */
  carry: [number, number, number, number];
}

function funnelGeometry(scale: number) {
  const g = new THREE.CylinderGeometry(1, 1, VIS_H, 40, 44, true);
  g.translate(0, VIS_H / 2, 0);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    const r = funnelRadius(p.getY(i)) * scale;
    p.setXYZ(i, p.getX(i) * r, p.getY(i), p.getZ(i) * r);
  }
  g.computeVertexNormals();
  return g;
}

export class Tornado implements Spell {
  readonly id = 'tornado';
  readonly name = 'Fire Tornado';
  readonly color = '#ff5a1a';
  readonly color2 = '#ffd27a';
  readonly gesture = 'side';
  readonly style = 'instant';
  readonly hint = { hand: 'Push your palm toward the screen', mouse: 'Click to loose a fire tornado', ready: 'Open your hand' };
  private twisters: Twister[] = [];

  areaRadius() {
    return 4.2;
  }

  private make(): Twister {
    const group = new THREE.Group();
    const mats: THREE.ShaderMaterial[] = [];
    const uniforms = () => ({ uTime: { value: 0 }, uFade: { value: 1 } });
    const bands = new THREE.ShaderMaterial({ side: THREE.DoubleSide, fog: false, uniforms: uniforms(), vertexShader: FUNNEL_VERT, fragmentShader: BANDS_FRAG });
    const core = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false, uniforms: uniforms(), vertexShader: FUNNEL_VERT, fragmentShader: CORE_FRAG });
    for (const [mat, scale] of [[bands, 1], [core, 0.55]] as const) {
      const m = new THREE.Mesh(funnelGeometry(scale), mat);
      m.frustumCulled = false;
      m.renderOrder = mat === core ? 8 : 3;
      // Cut-out bands: the AO pass would draw them as a solid tube.
      m.userData.noAO = true;
      group.add(m);
      mats.push(mat);
    }
    group.visible = false;
    // The circle it rises from, drawn on the ground first and carried along under it.
    const rune = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), runeCircleMaterial(new THREE.Color(2.2, 0.7, 0.14), 23, 5));
    rune.renderOrder = 4;
    rune.visible = false;
    (rune.material as THREE.ShaderMaterial).polygonOffset = true;
    (rune.material as THREE.ShaderMaterial).polygonOffsetFactor = -4;
    return { active: false, t: 0, pos: new THREE.Vector3(), heading: new THREE.Vector2(), group, mats, rune, wind: null, fire: null, carry: [0, 0, 0, 0] };
  }

  warmUp(ctx: SpellContext) {
    while (this.twisters.length < 2) {
      const t = this.make();
      ctx.scene.add(t.group, t.rune);
      this.twisters.push(t);
    }
    this.twisters[0].group.visible = true;
    this.twisters[0].rune.visible = true;
    return [];
  }

  cast(ctx: SpellContext, aim: Aim) {
    if (!this.twisters.length) this.warmUp(ctx);
    const t = this.twisters.find((x) => !x.active) ?? this.twisters[0];
    if (t.active) this.end(t);
    t.active = true;
    t.t = 0;
    // Never right on top of the caster.
    const to = aim.ground.clone();
    const dx = to.x - ctx.player.pos.x, dz = to.z - ctx.player.pos.z;
    const dl = Math.hypot(dx, dz);
    if (dl < 7) to.set(ctx.player.pos.x + aim.dir.x * 7, 0, ctx.player.pos.z + aim.dir.z * 7);
    else if (dl > 70) to.set(ctx.player.pos.x + (dx / dl) * 70, 0, ctx.player.pos.z + (dz / dl) * 70);
    t.pos.set(to.x, ctx.groundHeight(to.x, to.z), to.z);
    t.heading.set(aim.dir.x, aim.dir.z).normalize();
    t.group.position.copy(t.pos);
    t.group.visible = true;
    t.rune.visible = true;
    t.carry = [0, 0, 0, 0];
    t.wind = ctx.sfx.tornadoLoop(t.pos);
    t.fire = ctx.sfx.fireLoop(t.pos, 0.9);
    ctx.stats.tornadoes++;
  }

  update(ctx: SpellContext, dt: number) {
    const d = ctx.destructibles;
    const { sparks } = ctx.fx;
    const vol = ctx.vol;
    const tmp = new THREE.Vector3();
    for (const t of this.twisters) {
      if (!t.active) continue;
      t.t += dt;
      const grow = Math.min(1, t.t / 1.1);
      const fade = Math.min(1, (LIFE - t.t) / 1.6);
      const k = grow * Math.max(0, fade);
      // Wander: steer toward the nearest monster, with a weave.
      let best: THREE.Vector3 | null = null;
      let bd = 34;
      for (const m of ctx.monsters) {
        if (!m.alive) continue;
        const dd = Math.hypot(m.pos.x - t.pos.x, m.pos.z - t.pos.z);
        if (dd < bd) {
          bd = dd;
          best = m.pos;
        }
      }
      const want = new THREE.Vector2();
      if (best) want.set(best.x - t.pos.x, best.z - t.pos.z).normalize();
      else want.copy(t.heading);
      t.heading.lerp(want, Math.min(1, dt * 1.6)).normalize();
      const weave = Math.sin(t.t * 1.7) * 0.8;
      const speed = best ? 4.4 : 3;
      t.pos.x += (t.heading.x - t.heading.y * weave) * speed * dt;
      t.pos.z += (t.heading.y + t.heading.x * weave) * speed * dt;
      t.pos.y = ctx.groundHeight(t.pos.x, t.pos.z);
      t.group.position.copy(t.pos);
      // It screws up out of the circle: thin and low at first, then full height.
      t.group.scale.set(0.35 + 0.65 * k, Math.max(0.02, k * (2 - k)), 0.35 + 0.65 * k);
      const ru = (t.rune.material as THREE.ShaderMaterial).uniforms;
      t.rune.position.set(t.pos.x, t.pos.y + 0.3, t.pos.z);
      t.rune.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), groundNormal(ctx, t.pos.x, t.pos.z));
      t.rune.scale.setScalar(6.5);
      ru.uReveal.value = Math.min(1, t.t / 0.6);
      ru.uSpin.value = t.t * 2.4;
      ru.uFade.value = Math.max(0, fade);
      for (const m of t.mats) {
        m.uniforms.uTime.value = t.t;
        m.uniforms.uFade.value = Math.max(0, fade) * grow;
      }
      t.wind?.setPos(t.pos);
      t.fire?.setPos(t.pos);
      // The world answers: a storm sky, wind across the screen, firelight on the ground.
      ctx.mood('tornado', k, t.pos);
      tmp.set(t.pos.x, t.pos.y + 5, t.pos.z);
      ctx.light(tmp, '#ff8a3a', 34 * k, 60);
      ctx.grass.burn(t.pos.x, t.pos.z, 2.8 * k + 0.4);
      const top = VIS_H * k * (2 - k);

      // Solid fire carried round and up the wall, a dark cap of smoke where it meets the
      // sky, and a skirt of dust at the foot. All of it turns with the column.
      t.carry[0] += dt * 18 * k;
      for (; t.carry[0] >= 1; t.carry[0]--) {
        const y = 1 + Math.random() * top * 0.78;
        const r = funnelRadius(y) * (0.92 + Math.random() * 0.25) * (0.35 + 0.65 * k);
        const a = Math.random() * Math.PI * 2;
        tmp.set(t.pos.x + Math.cos(a) * r, t.pos.y + y, t.pos.z + Math.sin(a) * r);
        vol.emit({ pos: tmp, vel: new THREE.Vector3(0, 9 + Math.random() * 5, 0), size: 1.0 + y * 0.075, grow: 0.7, life: 1.7, heat: 1.05 - y / VIS_H * 0.35, cool: 0.55, drag: 0.1, fadeAt: 0.4, color: '#3b3431', anchor: t.pos, swirl: 4.4 - (y / VIS_H) * 2.6 });
      }
      t.carry[1] += dt * 7 * k;
      for (; t.carry[1] >= 1; t.carry[1]--) {
        const a = Math.random() * Math.PI * 2, r = VIS_TOP * (0.5 + Math.random() * 1.1);
        tmp.set(t.pos.x + Math.cos(a) * r, t.pos.y + top * (0.86 + Math.random() * 0.16), t.pos.z + Math.sin(a) * r);
        vol.emit({ pos: tmp, vel: new THREE.Vector3(Math.cos(a) * 2.5, 1.2, Math.sin(a) * 2.5), size: 5.5 + Math.random() * 3, grow: 0.9, life: 5.5, heat: 0.3, cool: 0.3, drag: 0.2, fadeAt: 0.35, color: '#6a6360', anchor: t.pos, swirl: 0.9 });
      }
      t.carry[2] += dt * 9 * k;
      for (; t.carry[2] >= 1; t.carry[2]--) {
        const a = Math.random() * Math.PI * 2, r = 2 + Math.random() * 4;
        tmp.set(t.pos.x + Math.cos(a) * r, t.pos.y + 0.6, t.pos.z + Math.sin(a) * r);
        vol.emit({ pos: tmp, vel: new THREE.Vector3(0, 2.5, 0), size: 1.5, grow: 1.2, life: 1.5, heat: 0.4, cool: 0.5, drag: 0.3, fadeAt: 0.3, color: '#7a6a5a', anchor: t.pos, swirl: 3.6 });
      }
      // It tears stones out of the ground and carries them up.
      t.carry[3] += dt * 3.5 * k;
      for (; t.carry[3] >= 1; t.carry[3]--) {
        const a = Math.random() * Math.PI * 2, r = 1.5 + Math.random() * 2.5;
        ctx.debris.spawn(tmp.set(t.pos.x + Math.cos(a) * r, t.pos.y + 0.5, t.pos.z + Math.sin(a) * r), new THREE.Vector3(-Math.sin(a) * 9, 9, Math.cos(a) * 9), 0.2 + Math.random() * 0.34, Math.random() < 0.5 ? '#4a4038' : '#2c2622', 5 + Math.random() * 3);
      }
      sparks.emit({ count: 4, pos: new THREE.Vector3(t.pos.x, t.pos.y + 1 + Math.random() * top * 0.6, t.pos.z), spread: 5, color: '#ffcf6b', color2: '#ff3d00', intensity: 3.5, size: 0.14, life: 1.6, speed: 9, gravity: 2, drag: 0.8 });

      // Loose things are swept round and up; standing walls near the foot are torn free.
      const touched = new Set<number>();
      for (const p of d.pieces.values()) {
        if (p.dieAt < Infinity) continue;
        const dx = p.mesh.position.x - t.pos.x, dz = p.mesh.position.z - t.pos.z;
        const dist = Math.hypot(dx, dz);
        const h = p.mesh.position.y - t.pos.y;
        if (dist > 6.5 + p.radius || h > HEIGHT || h < -2) continue;
        if (p.frozen) {
          ctx.shatterPiece(p, t.pos);
          break;
        }
        if (!p.dynamic) {
          if (dist < 3.6 + p.radius) {
            touched.add(p.building);
            d.makeDynamic(p);
          } else continue;
        }
        const f = (1 - dist / (6.5 + p.radius)) * k * dt * p.body.mass();
        const ix = dist > 0.01 ? dx / dist : 0, iz = dist > 0.01 ? dz / dist : 0;
        // Tangential spin, a pull toward the axis, and lift that weakens with height.
        p.body.applyImpulse({ x: (-iz * 34 - ix * 16) * f, y: (30 - h * 1.6) * f, z: (ix * 34 - iz * 16) * f }, true);
      }
      for (const b of touched) d.activateBuilding(b);
      ctx.debris.forEach((pos, mass) => {
        const dx = pos.x - t.pos.x, dz = pos.z - t.pos.z;
        const dist = Math.hypot(dx, dz);
        const h = pos.y - t.pos.y;
        // Rubble rides the visible column, well above where walls and monsters are let go.
        const rr = funnelRadius(Math.max(0, h)) + 4;
        if (dist > rr + 3 || h > VIS_H * 0.8) return null;
        const f = k * dt * mass;
        const ix = dist > 0.01 ? dx / dist : 0, iz = dist > 0.01 ? dz / dist : 0;
        // Round and up; pulled in when outside the wall, let out when inside it.
        const pull = (dist - (rr - 4)) * 5;
        return new THREE.Vector3((-iz * 30 - ix * pull) * f, Math.max(8, 34 - h * 0.6) * f, (ix * 30 - iz * pull) * f);
      });
      for (const m of ctx.monsters) {
        if (!m.alive) continue;
        const dx = m.pos.x - t.pos.x, dz = m.pos.z - t.pos.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 5 + m.radius) continue;
        const f = (1 - dist / (5 + m.radius)) * k;
        m.damage(34 * f * dt + 6 * dt, 'fire');
        const ix = dist > 0.01 ? dx / dist : 0, iz = dist > 0.01 ? dz / dist : 0;
        m.push(new THREE.Vector3((-iz * 20 - ix * 14) * f * dt, 26 * f * dt, (ix * 20 - iz * 14) * f * dt));
      }
      const pd = Math.hypot(ctx.player.pos.x - t.pos.x, ctx.player.pos.z - t.pos.z);
      if (pd < 2.6) ctx.player.hurt(14 * dt, t.pos);
      ctx.addShake(dt * 1.0 * k, t.pos, 75);
      if (t.t >= LIFE) this.end(t);
    }
  }

  private end(t: Twister) {
    t.active = false;
    t.group.visible = false;
    t.rune.visible = false;
    t.wind?.stop(0.8);
    t.fire?.stop(0.8);
    t.wind = t.fire = null;
  }

  reset() {
    for (const t of this.twisters) this.end(t);
  }
}

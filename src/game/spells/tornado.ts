// Fire Tornado: circles are written in the air, lightning comes down through them, and a
// grey funnel drops from a turning deck of cloud. It draws fire up into itself and wanders
// across the field for a few seconds, hunting the nearest monster. It burns the grass under it, lifts rubble and loose building
// pieces into its spin, and throws light monsters into the air.

import * as THREE from 'three';
import type { Aim, Spell, SpellContext } from './types';
import type { LoopHandle } from '../audio';
import { runeCircleMaterial } from '../runes';
import { groundNormal } from './meteor';
import { spellRibbons } from './ribbons';

/** Height the physics reaches: lift on building pieces and monsters stops here. */
const HEIGHT = 15;
/** Height of the column you see: it climbs toward the clouds. Looks only. */
const VIS_H = 48;
const VIS_BASE = 2.1;
const VIS_TOP = 10.5;
const LIFE = 10;
/** Seconds from the cast to the stroke of lightning that brings it down. */
const GATHER = 0.6;
/** Radius of the deck of cloud over it (m). */
const CLOUD = 85;
/** The circles in the air: height as a share of the column. */
const RING_H = [0.15, 0.33, 0.54];
const TEAL = new THREE.Color(0.3, 0.72, 0.85);
const WHITE = new THREE.Color(0.85, 0.92, 1.05);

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
  uniform float uTime, uFade, uFire; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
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
    // Above the fire it has drawn up it is still storm: slate in three flat tones.
    float tone = t * 0.8 + (n1 - 0.5) * 0.7 + (facing > 0.0 ? 0.12 : -0.2);
    vec3 storm = mix(vec3(0.08, 0.1, 0.17), vec3(0.27, 0.32, 0.43), smoothstep(0.3, 0.36, tone));
    storm = mix(storm, vec3(0.66, 0.7, 0.75), smoothstep(0.68, 0.74, tone));
    float line = uFire * 1.25;
    float burn = 1.0 - smoothstep(line - 0.22, line + 0.02, y + (n1 - 0.5) * 0.3);
    gl_FragColor = vec4(mix(storm, col, burn), 1.0);
  }`;
// The bright heart inside the wall.
const CORE_FRAG = /* glsl */ `
  uniform float uTime, uFade, uFire; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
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
    float alpha = (streak * 0.8 + 0.1) * edge * uFade * 0.16 * uFire * (1.0 - smoothstep(uFire * 1.1 - 0.2, uFire * 1.1, y));
    gl_FragColor = vec4(col * alpha, alpha);
  }`;

// The lid of cloud over the whirlwind. Drawn as a pinwheel: the quad is unrolled into
// (turns, distance) and sliced into curved blades, each blade a flat tone picked by a hash,
// with their edges frayed by noise. The middle is solid, the rim breaks up into separate
// rags. Fire below warms the middle; lightning lights the palest blades.
const CLOUD_FRAG = /* glsl */ `
  uniform float uTime, uOn, uFire, uFlash, uGrown; varying vec2 vUv;
  ${NOISE}
  void main() {
    vec2 p = vUv * 2.0 - 1.0;
    float d = length(p);
    if (d >= 1.0) discard;
    const float BLADES = 7.0;
    float fray = n(p * 6.0 + vec2(uTime * 0.07, 0.0));
    // Each blade trails back as it goes out, and the wheel turns slowly.
    float turns = atan(p.y, p.x) / 6.2831853 + sqrt(d) * 0.9 - uTime * 0.045;
    float lane = turns * BLADES + (fray - 0.5) * 0.9;
    float id = floor(lane);
    float across = abs(fract(lane) - 0.5) * 2.0;          // 0 down the middle of a blade, 1 at its edge
    float pick = h(vec2(mod(id, BLADES), 3.7));
    // Flat tones only: a dark, a middle and a pale slate.
    vec3 col = pick < 0.4 ? vec3(0.11, 0.13, 0.21) : pick < 0.78 ? vec3(0.25, 0.29, 0.4) : vec3(0.47, 0.51, 0.6);
    col *= across > 0.82 ? 0.8 : 1.0;                      // a darker seam between blades
    // How far the lid has spread, and the rags at its rim.
    float reach = mix(0.25, 0.97, uGrown);
    float rag = n(vec2(lane * 1.7, d * 9.0 - uTime * 0.2));
    float solid = step(d + (rag - 0.5) * 0.34 * smoothstep(0.3, 1.0, d / reach), reach);
    if (solid < 0.5) discard;
    // It comes and goes as a screen of dots thinning out, not as a fade: it stays solid.
    if (uOn < 0.999 && h(floor(gl_FragCoord.xy)) > uOn) discard;
    float core = 1.0 - smoothstep(0.05, 0.45, d);
    col += vec3(1.15, 0.4, 0.08) * uFire * core * (0.4 + 0.6 * fray);
    col += vec3(0.4, 0.46, 0.7) * uFlash * step(0.78, pick) * (1.0 - d);
    gl_FragColor = vec4(col, 1.0);
  }`;

interface Twister {
  active: boolean;
  t: number;
  pos: THREE.Vector3;
  heading: THREE.Vector2;
  group: THREE.Group;
  inflow: ReturnType<typeof spellRibbons>;
  mats: THREE.ShaderMaterial[];
  rune: THREE.Mesh;
  circles: THREE.Mesh[];
  cloud: THREE.Mesh;
  struck: boolean;
  /** Lightning in the cloud, 0..1, and seconds to the next one. */
  flash: number;
  nextFlash: number;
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
    const uniforms = () => ({ uTime: { value: 0 }, uFade: { value: 1 }, uFire: { value: 0 } });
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
    // Long gusts skim the field, wrap into the foot, and climb the column.
    const inflow = spellRibbons(3, 48, '#afcad4', (strand, t) => {
      const close = 1 - t;
      const radius = 2.8 + (9.5 + strand * 1.8) * close * close;
      const angle = strand * Math.PI * 2 / 3 + t * (4.4 + t * 1.3);
      const y = 0.65 + t * t * (6 + strand * 0.9);
      const width = Math.sin(t * Math.PI) * (0.65 + 0.24 * strand);
      return [
        [Math.cos(angle) * radius, y, Math.sin(angle) * radius],
        [Math.cos(angle) * (radius + width), y + width * (0.4 + t), Math.sin(angle) * (radius + width)],
      ];
    });
    group.add(inflow);
    group.visible = false;
    // The circle it rises from, drawn on the ground first and carried along under it.
    const rune = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), runeCircleMaterial(new THREE.Color(2.2, 0.7, 0.14), 23, 5));
    rune.renderOrder = 4;
    rune.visible = false;
    (rune.material as THREE.ShaderMaterial).polygonOffset = true;
    (rune.material as THREE.ShaderMaterial).polygonOffsetFactor = -4;
    const quad = new THREE.PlaneGeometry(2, 2);
    const circles = RING_H.map((_, i) => {
      const m = new THREE.Mesh(quad, runeCircleMaterial(TEAL.clone(), 31 + i * 13, 9));
      (m.material as THREE.ShaderMaterial).uniforms.uGlow.value = 0.25;
      m.rotation.x = -Math.PI / 2;
      m.renderOrder = 9;
      m.frustumCulled = false;
      m.visible = false;
      return m;
    });
    const cloud = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      side: THREE.DoubleSide, fog: false,
      uniforms: { uTime: { value: 0 }, uOn: { value: 0 }, uFire: { value: 0 }, uFlash: { value: 0 }, uGrown: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: CLOUD_FRAG,
    }));
    cloud.rotation.x = -Math.PI / 2;
    cloud.scale.setScalar(CLOUD);
    cloud.renderOrder = 2;
    cloud.frustumCulled = false;
    cloud.visible = false;
    cloud.userData.noAO = true;
    return { active: false, t: 0, pos: new THREE.Vector3(), heading: new THREE.Vector2(), group, mats, inflow, rune, circles, cloud, struck: false, flash: 0, nextFlash: 0, wind: null, fire: null, carry: [0, 0, 0, 0] };
  }

  warmUp(ctx: SpellContext) {
    while (this.twisters.length < 2) {
      const t = this.make();
      ctx.scene.add(t.group, t.rune, t.cloud, ...t.circles);
      this.twisters.push(t);
    }
    for (const o of [this.twisters[0].group, this.twisters[0].rune, this.twisters[0].cloud, ...this.twisters[0].circles]) o.visible = true;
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
    t.group.visible = false;
    t.rune.visible = true;
    t.cloud.visible = true;
    t.struck = false;
    t.flash = 0;
    t.nextFlash = 1.5;
    t.carry = [0, 0, 0, 0];
    ctx.sfx.tornadoCall(t.pos);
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
      // Since the lightning: before it there is only the gathering.
      const tl = t.t - GATHER;
      const grow = THREE.MathUtils.clamp(tl / 1.1, 0, 1);
      const fade = Math.min(1, (LIFE + GATHER - t.t) / 1.6);
      const k = grow * Math.max(0, fade);
      // The fire it draws up: none at first, then climbing the column.
      const fireK = THREE.MathUtils.clamp((tl - 1.7) / 2.8, 0, 1) * Math.max(0, fade);
      if (!t.struck && tl >= 0) this.strike(ctx, t);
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
        m.uniforms.uFire.value = fireK;
      }
      t.inflow.rotation.y = -tl * 1.55;
      const gust = t.inflow.material.uniforms;
      gust.uTime.value = tl;
      gust.uFade.value = k * (0.59 + 0.12 * Math.sin(tl * 1.8));
      (gust.uColor.value as THREE.Color).setRGB(0.44 + fireK * 0.58, 0.63 - fireK * 0.20, 0.76 - fireK * 0.58);
      t.wind?.setPos(t.pos);
      t.fire?.setPos(t.pos);
      t.wind?.setGain(k, 0.15);
      t.wind?.set?.('fire', fireK, 0.2);
      t.fire?.setGain(0.9 * fireK, 0.2);
      // The circles: written one after another in teal, then white and flung wide by the stroke.
      const since = Math.max(0, tl);
      t.circles.forEach((c, i) => {
        const u = (c.material as THREE.ShaderMaterial).uniforms;
        const h = RING_H[i] * VIS_H;
        const gone = Math.min(1, since / 0.8);
        c.position.set(t.pos.x, t.pos.y + h, t.pos.z);
        c.scale.setScalar((funnelRadius(h) * 1.5 + 2.5) * (1 + 0.7 * gone));
        u.uReveal.value = t.struck ? 1 : THREE.MathUtils.clamp((t.t - i * 0.12) / 0.34, 0, 1);
        u.uSpin.value = t.t * (i % 2 ? -1.2 : 0.9 + 0.3 * i);
        u.uFade.value = t.struck ? (1 - gone) * (1 - gone) : 0.7;
        (u.uColor.value as THREE.Color).copy(t.struck ? WHITE : TEAL);
        c.visible = u.uFade.value > 0.003;
      });
      // The deck of cloud, and lightning in it now and then.
      t.flash = Math.max(0, t.flash - dt * 5);
      t.nextFlash -= dt;
      if (t.struck && t.nextFlash <= 0 && fade >= 1) {
        t.nextFlash = 1.2 + Math.random() * 2.8;
        t.flash = 0.6 + 0.4 * Math.random();
        ctx.sfx.tornadoThunder(tmp.set(t.pos.x, t.pos.y + VIS_H, t.pos.z), t.flash);
      }
      const cu = (t.cloud.material as THREE.ShaderMaterial).uniforms;
      t.cloud.position.set(t.pos.x, t.pos.y + VIS_H * 0.97, t.pos.z);
      cu.uTime.value = t.t;
      cu.uOn.value = Math.min(1, t.t * 3) * Math.max(0, fade);
      cu.uGrown.value = Math.min(1, 0.35 + t.t * 0.55);
      cu.uFire.value = fireK;
      cu.uFlash.value = t.flash;
      // The world answers: a storm sky, wind across the screen, firelight on the ground.
      ctx.mood('tornado', Math.max(k, Math.min(1, t.t / GATHER) * 0.5 * Math.max(0, fade)), t.pos);
      tmp.set(t.pos.x, t.pos.y + 5, t.pos.z);
      if (fireK > 0.02) ctx.light(tmp, '#ff8a3a', 34 * k * fireK, 60);
      if (fireK > 0.1) ctx.grass.burn(t.pos.x, t.pos.z, 2.8 * k * fireK + 0.4);
      const top = VIS_H * k * (2 - k);

      // Solid fire carried round and up the wall, a dark cap of smoke where it meets the
      // sky, and a skirt of dust at the foot. All of it turns with the column.
      t.carry[0] += dt * 18 * k;
      for (; t.carry[0] >= 1; t.carry[0]--) {
        const y = 1 + Math.random() * top * 0.78;
        const r = funnelRadius(y) * (0.92 + Math.random() * 0.25) * (0.35 + 0.65 * k);
        const a = Math.random() * Math.PI * 2;
        tmp.set(t.pos.x + Math.cos(a) * r, t.pos.y + y, t.pos.z + Math.sin(a) * r);
        // Fire below the line it has climbed to; above it, rags of grey cloud torn round with the wall.
        const burning = y / VIS_H < fireK * 1.2 - 0.1;
        if (burning) vol.emit({ pos: tmp, vel: new THREE.Vector3(0, 9 + Math.random() * 5, 0), size: 1.0 + y * 0.075, grow: 0.7, life: 1.7, heat: 1.05 - y / VIS_H * 0.35, cool: 0.55, drag: 0.1, fadeAt: 0.4, color: '#3b3431', anchor: t.pos, swirl: 4.4 - (y / VIS_H) * 2.6 });
        else if (Math.random() < 0.6) vol.emit({ pos: tmp, vel: new THREE.Vector3(0, 6 + Math.random() * 4, 0), size: 1.3 + y * 0.09, grow: 0.8, life: 1.6, heat: 0, drag: 0.1, fadeAt: 0.35, color: Math.random() < 0.5 ? '#7c8496' : '#a9afbb', anchor: t.pos, swirl: 4.4 - (y / VIS_H) * 2.6 });
      }
      t.carry[1] += dt * 7 * k;
      for (; t.carry[1] >= 1; t.carry[1]--) {
        const a = Math.random() * Math.PI * 2, r = VIS_TOP * (0.5 + Math.random() * 1.1);
        tmp.set(t.pos.x + Math.cos(a) * r, t.pos.y + top * (0.86 + Math.random() * 0.16), t.pos.z + Math.sin(a) * r);
        vol.emit({ pos: tmp, vel: new THREE.Vector3(Math.cos(a) * 2.5, 1.2, Math.sin(a) * 2.5), size: 5.5 + Math.random() * 3, grow: 0.9, life: 5.5, heat: 0.3 * fireK, cool: 0.3, drag: 0.2, fadeAt: 0.35, color: '#6a6360', anchor: t.pos, swirl: 0.9 });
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
      if (Math.random() < fireK) sparks.emit({ count: 4, pos: new THREE.Vector3(t.pos.x, t.pos.y + 1 + Math.random() * top * 0.6, t.pos.z), spread: 5, color: '#ffcf6b', color2: '#ff3d00', intensity: 3.5, size: 0.14, life: 1.6, speed: 9, gravity: 2, drag: 0.8 });

      // Loose things are swept round and up; standing walls near the foot are torn free.
      if (ctx.frameNo % 6 === 0) ctx.smash(t.pos, 4.2, 9);
      const touched = new Set<number>();
      for (const p of d.pieces.values()) {
        if (p.dieAt < Infinity) continue;
        const dx = p.mesh.position.x - t.pos.x, dz = p.mesh.position.z - t.pos.z;
        const dist = Math.hypot(dx, dz);
        const h = p.mesh.position.y - t.pos.y;
        if (dist > 6.5 + p.radius || h > HEIGHT || h < -2) continue;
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
      if (pd < 2.6 && k > 0.3) ctx.player.hurt(14 * dt, t.pos);
      ctx.addShake(dt * 1.0 * k, t.pos, 75);
      if (t.t >= LIFE + GATHER) this.end(t);
    }
  }

  /** The stroke that brings it down: lightning through the circles, a flash, and the funnel starts to drop. */
  private strike(ctx: SpellContext, t: Twister) {
    t.struck = true;
    t.group.visible = true;
    t.flash = 0.9;
    t.wind = ctx.sfx.tornadoLoop(t.pos);
    t.fire = ctx.sfx.fireLoop(t.pos, 0);
    const top = new THREE.Vector3(t.pos.x + (Math.random() - 0.5) * 6, t.pos.y + VIS_H * 0.95, t.pos.z + (Math.random() - 0.5) * 6);
    const foot = new THREE.Vector3(t.pos.x, t.pos.y + 0.2, t.pos.z);
    // Two strokes down the same path, the second a breath after the first.
    ctx.bolts.add(top, foot, { width: 0.5, jag: 0.09, branches: 3, life: 0.12, color: '#cfe0ff', intensity: 2.6 });
    ctx.bolts.add(top, foot, { width: 0.32, jag: 0.11, branches: 2, life: 0.3, color: '#e8f0ff', intensity: 2.2 });
    ctx.post.flashColor(0.2, 0.23, 0.3);
    ctx.addShake(0.75, t.pos, 80);
    ctx.flash.color.set('#bcd0ff');
    ctx.flash.position.set(t.pos.x, t.pos.y + 9, t.pos.z);
    ctx.flash.intensity = 60;
    ctx.flash.distance = 80;
    ctx.fx.sparks.emit({ count: 90, pos: foot, spread: 1.2, color: '#ffffff', color2: '#9cc4ff', intensity: 3.5, size: 0.14, life: 0.9, speed: 16, gravity: 6, drag: 1.2 });
    const n = 22;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ctx.vol.emit({ pos: new THREE.Vector3(t.pos.x + Math.cos(a) * 1.5, t.pos.y + 0.8, t.pos.z + Math.sin(a) * 1.5), vel: new THREE.Vector3(Math.cos(a) * 13, 1.5, Math.sin(a) * 13), size: 1.5, grow: 1.2, life: 1.3, heat: 0, drag: 2.4, fadeAt: 0.3, color: '#9a8f80' });
    }
  }

  private end(t: Twister) {
    t.active = false;
    t.group.visible = false;
    t.rune.visible = false;
    t.cloud.visible = false;
    for (const c of t.circles) c.visible = false;
    t.wind?.stop(0.8);
    t.fire?.stop(0.8);
    t.wind = t.fire = null;
  }

  reset() {
    for (const t of this.twisters) this.end(t);
  }
}

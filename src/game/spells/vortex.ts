// Rasengan: wind wound into a ball. Hold to wind it up in the hand (it grows, and its
// rings spin faster), let go to throw it. It drills straight through monsters, throwing each
// one aside, and bursts into a gale against the first wall or the ground.

import * as THREE from 'three';
import { glowTexture } from '../effects';
import { spellRibbons } from './ribbons';
import { bandGeometry } from '../runes';
import type { Aim, Spell, SpellContext, SpellTarget } from './types';
import type { LoopHandle } from '../audio';
import { aftermath } from './aftermath';
import { flashball, starburst } from './explosion';
import { pressureWave } from '../shockpass';

const WIND = new THREE.Color(0.56, 1.24, 1.05);
const STAR_WIND = new THREE.Color(0.7, 1.7, 1.45);
const BALL_HEART = new THREE.Color(0.8, 1.5, 1.3);
const BALL_RIM = new THREE.Color(0.25, 1.1, 0.92);
/** Seconds the air keeps turning where an orb burst. */
const WHIRL = 1.7;
const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();

const SPEED = 34;
const RANGE = 95;

/** Radius of the thrown orb (m) for a charge of 0..1. */
export function orbRadius(power: number) {
  return 0.7 + 0.9 * Math.min(1, Math.max(0, power));
}

/** Outer radius of the widest ring, in orb radii. */
const RING_REACH = 1.56;
const tmpUp = new THREE.Vector3();

/**
 * How far above the palm centre an orb of radius `r` (m) floats: it sits just clear of the palm (a
 * centimetre under the lowest point its rings can reach), so it grows upward, never into the hand.
 */
export function hoverHeight(r: number) {
  return 0.01 + Math.max(0, r) * RING_REACH;
}

/** Damage to each monster it passes through. */
export function orbDamage(power: number) {
  return 38 + 34 * Math.min(1, Math.max(0, power));
}

const SPHERE_FRAG = /* glsl */ `
  uniform float uTime, uFade; varying vec3 vN; varying vec3 vV; varying vec3 vP;
  float h(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
  void main() {
    // Streaks of air racing round the ball, tilted bands at two speeds.
    float a = atan(vP.z, vP.x);
    vec2 q = vec2(cos(a + uTime * 9.0 + vP.y * 3.0), sin(a + uTime * 9.0 + vP.y * 3.0));
    float s = n(q * 2.5 + vec2(0.0, vP.y * 9.0)) * 0.6 + n(vec2(cos(a - uTime * 14.0), sin(a - uTime * 14.0)) * 5.0 + vP.y * 16.0) * 0.4;
    float streak = smoothstep(0.42, 0.75, s);
    float rim = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 2.2);
    vec3 col = mix(vec3(0.06, 0.26, 0.24), vec3(0.26, 0.74, 0.64), streak) + vec3(0.12, 0.4, 0.34) * rim;
    // A white-hot heart seen through the middle of the ball.
    col += vec3(0.4, 0.62, 0.56) * pow(1.0 - rim, 6.0) * (0.75 + 0.25 * streak);
    gl_FragColor = vec4(col, (0.72 + streak * 0.28) * uFade);
  }`;
const RING_FRAG = /* glsl */ `
  uniform float uTime, uFade; varying vec2 vUv;
  float h(float x) { return fract(sin(x * 91.7) * 4375.85); }
  void main() {
    float a = vUv.x * 6.2831853 + uTime * 16.0;
    // Dashes of wind chasing each other round the ring.
    float dash = smoothstep(0.35, 0.9, sin(a * 3.0) * 0.5 + 0.5) * (0.6 + 0.4 * h(floor(a * 1.5)));
    float across = smoothstep(0.0, 0.3, vUv.y) * smoothstep(1.0, 0.5, vUv.y);
    gl_FragColor = vec4(vec3(0.34, 0.66, 0.58) * dash * across, dash * across * uFade * 0.7);
  }`;

let auraTex: THREE.Texture | null = null;
/** A ring of soft light with thin rays, drawn once. */
function auraTexture() {
  if (auraTex) return auraTex;
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(128, 128, 20, 128, 128, 128);
  grd.addColorStop(0, 'rgba(255,255,255,0.0)');
  grd.addColorStop(0.3, 'rgba(255,255,255,0.34)');
  grd.addColorStop(0.55, 'rgba(255,255,255,0.12)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 256);
  g.globalCompositeOperation = 'lighter';
  let s = 7;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * Math.PI * 2 + rnd() * 0.05, r0 = 44 + rnd() * 10, r1 = 70 + rnd() * 52;
    const lg = g.createLinearGradient(128 + Math.cos(a) * r0, 128 + Math.sin(a) * r0, 128 + Math.cos(a) * r1, 128 + Math.sin(a) * r1);
    lg.addColorStop(0, `rgba(255,255,255,${0.18 + rnd() * 0.3})`);
    lg.addColorStop(1, 'rgba(255,255,255,0)');
    g.strokeStyle = lg;
    g.lineWidth = 0.8 + rnd() * 1.2;
    g.beginPath();
    g.moveTo(128 + Math.cos(a) * r0, 128 + Math.sin(a) * r0);
    g.lineTo(128 + Math.cos(a) * r1, 128 + Math.sin(a) * r1);
    g.stroke();
  }
  auraTex = new THREE.CanvasTexture(c);
  return auraTex;
}

interface OrbMesh {
  group: THREE.Group;
  rings: THREE.Mesh[];
  mats: THREE.ShaderMaterial[];
}

function makeOrb(): OrbMesh {
  const group = new THREE.Group();
  const mats: THREE.ShaderMaterial[] = [];
  const mat = (fragmentShader: string, vertexShader: string, solid = false) => {
    // The ball itself is drawn solid, so it reads against a bright sky; the rings glow over it.
    const m = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: solid ? THREE.FrontSide : THREE.DoubleSide, blending: solid ? THREE.NormalBlending : THREE.AdditiveBlending, fog: false, uniforms: { uTime: { value: 0 }, uFade: { value: 1 } }, vertexShader, fragmentShader });
    mats.push(m);
    return m;
  };
  const sphere = new THREE.Mesh(
    new THREE.SphereGeometry(1, 28, 18),
    mat(SPHERE_FRAG, /* glsl */ `varying vec3 vN; varying vec3 vV; varying vec3 vP; void main() { vP = position; vN = normalize(normalMatrix * normal); vec4 mv = modelViewMatrix * vec4(position, 1.0); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`, true),
  );
  group.add(sphere);
  const rings: THREE.Mesh[] = [];
  for (const [r, tx, tz] of [[1.12, 0.5, 0.2], [1.26, -0.9, 0.5], [1.4, 0.2, -1.1]] as const) {
    const ring = new THREE.Mesh(bandGeometry(r, r + 0.16, 48), mat(RING_FRAG, /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`));
    ring.rotation.set(tx, 0, tz);
    rings.push(ring);
    group.add(ring);
  }
  // A soft aura with fine rays behind the ball, turning slowly.
  const aura = new THREE.Sprite(new THREE.SpriteMaterial({ map: auraTexture(), color: new THREE.Color(0.3, 0.62, 0.54), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true, opacity: 0.7 }));
  aura.scale.setScalar(4.4);
  const heart = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(0.22, 0.4, 0.35), blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true, opacity: 0.55 }));
  heart.scale.setScalar(1.0);
  group.add(aura, heart);
  group.userData.aura = aura;
  group.traverse((o) => {
    o.frustumCulled = false;
    o.renderOrder = 9;
  });
  group.visible = false;
  return { group, rings, mats };
}

// Two scrolls of air unwind from the moving orb. Their taper shows its travel direction.
function windWake() {
  return spellRibbons(2, 64, '#4ddfc1', (strand, u) => {
    const angle = strand * Math.PI + u * Math.PI * 3.4;
    const radius = 0.62 + 0.76 * Math.sin(Math.PI * u);
    const width = 0.21 * Math.sin(Math.PI * u);
    const z = -0.3 - u * 4.8;
    const edge = (r: number): [number, number, number] => [r * Math.cos(angle), r * Math.sin(angle), z];
    return [edge(radius - width), edge(radius + width)];
  });
}

// What an orb leaves where it bursts: three bands of air wound into a small twister.
// The bands stand on edge, so they read from eye height.
function galeCoil() {
  const coil = spellRibbons(3, 40, '#4ddfc1', (strand, u) => {
    const angle = strand * Math.PI * 2 / 3 + u * Math.PI * 2.2;
    const radius = 0.3 + 0.8 * u;
    const y = 0.15 + u * 1.5;
    const w = 0.13 * Math.sin(Math.PI * u) + 0.01;
    return [[Math.cos(angle) * radius, y - w, Math.sin(angle) * radius], [Math.cos(angle) * radius, y + w, Math.sin(angle) * radius]];
  });
  coil.visible = false;
  coil.frustumCulled = false;
  coil.userData.fxPool = true;
  return coil;
}

interface Flying {
  orb: OrbMesh;
  wake: ReturnType<typeof windWake>;
  active: boolean;
  vel: THREE.Vector3;
  power: number;
  traveled: number;
  age: number;
  hit: Set<SpellTarget>;
  sound: LoopHandle | null;
  trail: number;
}

export class VortexOrb implements Spell {
  readonly id = 'vortex';
  readonly name = 'Rasengan';
  readonly color = '#8ff0d8';
  readonly color2 = '#f2fff9';
  readonly gesture = 'twoSide';
  readonly style = 'charge';
  readonly chargeTime = 1.1;
  readonly hint = { hand: 'Make a fist to wind it up, open to throw', mouse: 'Hold to wind up the orb, let go to throw it', ready: 'Make a fist to wind up the orb' };
  private handOrb: OrbMesh | null = null;
  private pool: Flying[] = [];
  private hum: LoopHandle | null = null;
  private raycaster = new THREE.Raycaster();
  private time = 0;
  /** Where orbs burst a moment ago: the air there still turns. Fixed slots, reused. */
  private whirls = [0, 1, 2, 3].map(() => ({ at: new THREE.Vector3(), R: 1, t: WHIRL, coil: galeCoil() }));

  warmUp(ctx: SpellContext) {
    if (!this.handOrb) {
      this.handOrb = makeOrb();
      ctx.scene.add(this.handOrb.group);
      for (let i = 0; i < 4; i++) {
        const orb = makeOrb();
        const wake = windWake();
        orb.group.add(wake);
        ctx.scene.add(orb.group);
        this.pool.push({ orb, wake, active: false, vel: new THREE.Vector3(), power: 1, traveled: 0, age: 0, hit: new Set(), sound: null, trail: 0 });
      }
      for (const w of this.whirls) ctx.scene.add(w.coil);
    }
    this.handOrb.group.visible = true;
    return [];
  }

  private spin(orb: OrbMesh, dt: number, speed: number, fade: number) {
    for (const m of orb.mats) {
      m.uniforms.uTime.value = this.time;
      m.uniforms.uFade.value = fade;
    }
    orb.rings[0].rotation.y += dt * 7 * speed;
    orb.rings[1].rotation.y -= dt * 9 * speed;
    orb.rings[2].rotation.x += dt * 6 * speed;
    ((orb.group.userData.aura as THREE.Sprite).material as THREE.SpriteMaterial).rotation += dt * 0.6 * speed;
  }

  charging(ctx: SpellContext, aim: Aim, level: number, dt: number) {
    if (!this.handOrb) this.warmUp(ctx);
    const orb = this.handOrb!;
    orb.group.visible = true;
    // It floats above the open palm with a gap under it, and grows upward as it winds up:
    // the bottom of its widest ring stays clear of the fingers.
    // Fully wound it is wider than the palm under it.
    const r = 0.03 + 0.05 * level;
    if (ctx.palms.length) orb.group.position.copy(ctx.palms[0]).add(tmpUp.set(0, hoverHeight(r), 0)).applyMatrix4(ctx.camera.matrixWorld);
    else orb.group.position.copy(aim.origin).addScaledVector(aim.dir, 0.12);
    orb.group.scale.setScalar(r);
    this.spin(orb, dt, 1 + level * 2, 0.5 + 0.5 * level);
    if (!this.hum) this.hum = ctx.sfx.vortexHold();
    this.hum.setRate(0.85 + level * 0.6, 0.05);
    ctx.light(aim.origin, '#8ff0d8', 0.6 + 1.6 * level, 7);
    // Air is drawn in off the ground around the caster.
    if (Math.random() < 0.5 + level) {
      const a = Math.random() * Math.PI * 2, r = 0.25 + Math.random() * 0.2;
      const p = aim.origin.clone().add(new THREE.Vector3(Math.cos(a) * r, (Math.random() - 0.5) * 0.3, Math.sin(a) * r));
      ctx.fx.sparks.emit({ count: 1, pos: p, spread: 0.01, vel: aim.origin.clone().sub(p).multiplyScalar(3.2).add(new THREE.Vector3(-Math.sin(a), 0, Math.cos(a)).multiplyScalar(0.8)), color: '#eafff8', color2: '#8ff0d8', intensity: 2.6, size: 0.012, life: 0.3, speed: 0, drag: 0 });
    }
  }

  chargeCancel() {
    if (this.handOrb) this.handOrb.group.visible = false;
    this.hum?.stop(0.15);
    this.hum = null;
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (!this.handOrb) this.warmUp(ctx);
    // It leaves from where it was floating.
    const from = this.handOrb!.group.visible ? this.handOrb!.group.position.clone() : aim.origin.clone();
    this.chargeCancel();
    const f = this.pool.find((x) => !x.active) ?? this.pool[0];
    if (f.active) this.burst(ctx, f, f.orb.group.position.clone());
    const dir = aim.point.clone().sub(from);
    if (dir.lengthSq() < 4) dir.copy(aim.dir);
    f.active = true;
    f.vel.copy(dir.normalize()).multiplyScalar(SPEED);
    f.power = power;
    f.traveled = 0;
    f.age = 0;
    f.trail = 0;
    f.hit.clear();
    f.orb.group.position.copy(from);
    f.orb.group.quaternion.setFromUnitVectors(tmpUp.set(0, 0, 1), dir);
    f.orb.group.scale.setScalar(0.1);
    f.orb.group.visible = true;
    f.sound = ctx.sfx.vortexThrow(aim.origin);
    ctx.stats.vortexes++;
    // The throw shows at the palm: a small star and a puff of torn air, behind the orb.
    starburst(ctx, tmpA.copy(from).addScaledVector(dir, 0.5), 0.3 + 0.2 * power, STAR_WIND, 0.11, 7);
    ctx.fx.sparks.emit({ count: 10 + 8 * power, pos: from, spread: 0.05, vel: tmpB.copy(dir).multiplyScalar(4), speed: 2.5, color: '#f2fff9', color2: '#8ff0d8', intensity: 3, size: 0.02, life: 0.25, drag: 4 });
  }

  update(ctx: SpellContext, dt: number) {
    this.time += dt;
    const tmp = new THREE.Vector3();
    for (const f of this.pool) {
      if (!f.active) continue;
      f.age += dt;
      const R = orbRadius(f.power);
      const pos = f.orb.group.position;
      const step = f.vel.clone().multiplyScalar(dt);
      const len = step.length();
      const dir = step.clone().divideScalar(len || 1);
      // It grows to full size in the first tenth of a second out of the hand.
      f.orb.group.scale.setScalar(R * 0.62 * Math.min(1, 0.15 + f.age * 8));
      f.wake.rotation.z = f.age * 14;
      // Let the tail grow after the orb leaves the hand, clear of the eye.
      f.wake.scale.z = Math.min(1, f.traveled / (R * 5));
      f.wake.material.uniforms.uTime.value = f.age;
      this.spin(f.orb, dt, 2.4, 1);
      // Walls stop it.
      this.raycaster.set(pos, dir);
      this.raycaster.far = len + R * 0.5;
      const hits = this.raycaster.intersectObjects(ctx.destructibles.meshes(), false);
      let end: THREE.Vector3 | null = hits.length ? hits[0].point.clone() : null;
      // Monsters do not: it goes through, and each one is hit once and thrown aside.
      for (const m of ctx.monsters) {
        if (!m.alive || f.hit.has(m)) continue;
        const rel = m.pos.clone().sub(pos);
        const along = THREE.MathUtils.clamp(rel.dot(dir), 0, len);
        if (rel.addScaledVector(dir, -along).length() > m.radius + R) continue;
        f.hit.add(m);
        m.damage(orbDamage(f.power), 'arcane', pos, 9 + 9 * f.power);
        // Off the line of flight and up, as if screwed aside.
        const side = tmp.set(-dir.z, 0, dir.x).multiplyScalar(rel.dot(tmp) >= 0 ? 6 : -6);
        m.push(new THREE.Vector3(dir.x * 7 + side.x, 6 + 4 * f.power, dir.z * 7 + side.z));
        ctx.sfx.vortexHit(m.pos);
        ctx.addShake(0.18, m.pos, 40);
        ctx.vol.emit({ count: 5, pos: m.pos, spread: m.radius, speed: 6, size: 0.6 + m.radius * 0.4, grow: 1.2, life: 0.9, heat: 0, drag: 2.5, fadeAt: 0.2, color: '#93aaa2' });
        ctx.fx.sparks.emit({ count: 22, pos: m.pos, spread: m.radius, color: '#ffffff', color2: '#8ff0d8', intensity: 3, size: 0.1, life: 0.6, speed: 9, drag: 2 });
        // A drawn star where it drills through, and air thrown off sideways.
        starburst(ctx, m.pos, 1.6 + m.radius * 1.2, STAR_WIND, 0.13, 7);
        aftermath.spray(ctx, m.pos, tmpA.copy(side).multiplyScalar(1.6).setY(5), 5, 10, WIND, 0.45, 0.07, 9);
      }
      pos.add(step);
      f.traveled += len;
      f.sound?.setPos(pos);
      const gy = ctx.groundHeight(pos.x, pos.z);
      if (!end && pos.y < gy + R * 0.4) end = new THREE.Vector3(pos.x, gy, pos.z);
      // A wake of torn air, and grass dust when it flies low.
      f.trail += len;
      while (f.trail >= 2.4) {
        f.trail -= 2.4;
        ctx.vol.emit({ pos, spread: R * 0.8, vel: dir.clone().multiplyScalar(-4), size: R * 0.3, grow: 1.0, life: 0.55, heat: 0, drag: 1.5, fadeAt: 0.1, color: '#93aaa2' });
        if (pos.y - gy < R + 2.5) ctx.vol.emit({ pos: tmp.set(pos.x, gy + 0.3, pos.z), spread: R, speed: 3, size: 0.6, grow: 1.4, life: 0.9, heat: 0, drag: 2, fadeAt: 0.2, color: '#a39a7c' });
      }
      ctx.fx.sparks.emit({ count: 2, pos, spread: R * 1.6, vel: dir.clone().multiplyScalar(-6), color: '#f2fff9', color2: '#8ff0d8', intensity: 3, size: 0.07, life: 0.35, speed: 2 });
      // Streaks of air torn off its rim: they show where it went after it is small in the distance.
      const sa = f.age * 31;
      aftermath.spray(ctx, tmpA.set(-dir.z, 0, dir.x).multiplyScalar(Math.cos(sa) * R).add(pos).setY(pos.y + Math.sin(sa) * R), tmpB.copy(dir).multiplyScalar(-9), 2.5, 1.4, WIND, 0.34, 0.05 + R * 0.03, 0);
      ctx.light(pos, '#8ff0d8', 12, 20);
      if (end || f.traveled > RANGE) this.burst(ctx, f, end ?? pos.clone(), !!end);
    }
    // The air keeps turning where an orb burst: streaks wind in round the spot and lift.
    for (const w of this.whirls) {
      if (w.t >= WHIRL) continue;
      w.t += dt;
      const k = Math.min(1, w.t / WHIRL);
      // The twister: it widens and climbs as it unwinds, and thins out.
      const wide = w.R * (0.45 + 0.75 * k);
      w.coil.visible = k < 1;
      w.coil.position.copy(w.at);
      w.coil.scale.set(wide, w.R * (0.7 + 1.5 * k), wide);
      w.coil.rotation.y -= dt * 15 * (1 - 0.55 * k);
      w.coil.material.uniforms.uFade.value = Math.min(1, k * 14) * Math.pow(1 - k, 1.3);
      w.coil.material.uniforms.uTime.value = w.t;
      const rr = w.R * (1 - 0.6 * k);
      for (let i = 0; i < 2; i++) {
        const a = w.t * 8 + i * Math.PI + Math.random() * 0.8;
        tmpA.set(w.at.x + Math.cos(a) * rr, w.at.y + 0.3 + Math.random() * (1 + 2.5 * k), w.at.z + Math.sin(a) * rr);
        const sp = (9 + w.R) * (1 - 0.5 * k);
        aftermath.spray(ctx, tmpA, tmpB.set(-Math.sin(a) * sp - Math.cos(a) * 2, 1.5 + 3 * k, Math.cos(a) * sp - Math.sin(a) * 2), 0.6, 1.5, WIND, 0.45, 0.1, -1);
      }
      if (Math.random() < 0.5 * (1 - k)) {
        const a = Math.random() * Math.PI * 2;
        ctx.fx.dust.emit({ count: 1, pos: tmpA.set(w.at.x + Math.cos(a) * rr, w.at.y + 0.3, w.at.z + Math.sin(a) * rr), spread: 0.3, vel: tmpB.set(-Math.sin(a) * 5, 1.2, Math.cos(a) * 5), speed: 0.5, color: '#b9c4b4', size: 0.8, life: 0.8, drag: 1.8, grow: 1.6 });
      }
    }
  }

  /** The gale it ends in. */
  private burst(ctx: SpellContext, f: Flying, at: THREE.Vector3, solid = true) {
    f.active = false;
    f.orb.group.visible = false;
    f.sound?.stop(0.2);
    f.sound = null;
    const R = 4 + 2.5 * f.power;
    ctx.sfx.vortexBurst(at);
    ctx.fx.sparks.emit({ count: 70, pos: at, spread: 0.6, color: '#ffffff', color2: '#8ff0d8', intensity: 3, size: 0.11, life: 0.8, speed: 14, drag: 2.2 });
    // A ring of thrown air and dust, not fire.
    const n = 14;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2;
      ctx.vol.emit({ pos: at, spread: 0.6, vel: new THREE.Vector3(Math.cos(a) * R * 2.4, 1.5 + Math.random() * 3, Math.sin(a) * R * 2.4), size: R * 0.2, grow: 1.4, life: 1.3, heat: 0, drag: 2.4, fadeAt: 0.2, color: i % 2 ? '#9db3ab' : '#a8a085' });
    }
    // The hit: a ball of pale air with a drawn star in it, and streaks thrown wide.
    flashball(ctx, at, R * (solid ? 0.62 : 0.4), BALL_HEART, BALL_RIM, 0.3);
    starburst(ctx, at, R * 1.25, STAR_WIND, 0.16, 11);
    aftermath.streaks(ctx, at, R * 0.7, 20, WIND, 1.1);
    pressureWave(ctx.post, at, R * 2.2, solid ? 0.8 : 0.45, 0.42);
    if (!solid) return;
    aftermath.ring(ctx, at, R * 1.6, WIND, 0.45);
    // What it leaves: the ground wound open in a spiral, and the air still turning over it.
    aftermath.scorch(ctx, at, R * 0.62, 12, WIND, true);
    // The grass over it is torn short (a half burn chars nothing and starts no fire), so the gouge shows.
    ctx.grass.burn(at.x, at.z, R * 0.55, 0.5);
    aftermath.dust(ctx, at, R * 0.8);
    let w = this.whirls[0];
    for (const x of this.whirls) if (x.t > w.t) w = x;
    w.at.copy(at).setY(ctx.groundHeight(at.x, at.z));
    w.R = R * 0.75;
    w.t = 0;
    ctx.impact(at, 0.3, [0.5, 1, 0.9]);
    ctx.addShake(0.4, at, 50);
    // Walls near the burst are shoved loose; rubble and monsters are blown outward.
    ctx.smash(at, R * 0.8, 14);
    const d = ctx.destructibles;
    const touched = new Set<number>();
    for (const p of [...d.pieces.values()]) {
      if (p.dieAt < Infinity) continue;
      const rel = p.mesh.position.clone().sub(at);
      const dist = rel.length();
      if (dist > R + p.radius) continue;
      touched.add(p.building);
      d.makeDynamic(p);
      rel.divideScalar(dist || 1);
      const k = 11 * p.body.mass() * (1 - dist / (R + p.radius));
      p.body.applyImpulse({ x: rel.x * k, y: (rel.y + 0.5) * k, z: rel.z * k }, true);
    }
    for (const b of touched) d.activateBuilding(b);
    for (const m of ctx.monsters) {
      if (!m.alive) continue;
      const dist = m.pos.distanceTo(at) - m.radius;
      if (dist > R) continue;
      m.damage(22 * (1 - 0.6 * Math.max(0, dist / R)), 'arcane', at, 9);
    }
    ctx.debris.forEach((pos, mass) => {
      const rel = pos.clone().sub(at);
      const dist = rel.length();
      if (dist > R) return null;
      rel.normalize();
      rel.y += 0.6;
      return rel.multiplyScalar(12 * mass * (1 - dist / R));
    });
  }

  reset(_ctx: SpellContext) {
    this.chargeCancel();
    for (const w of this.whirls) {
      w.t = WHIRL;
      w.coil.visible = false;
    }
    for (const f of this.pool) {
      f.active = false;
      f.orb.group.visible = false;
      f.sound?.stop(0.1);
      f.sound = null;
    }
  }
}

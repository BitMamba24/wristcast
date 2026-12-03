// Meteor: mark a spot, and rune circles write themselves in the sky above it, one over the
// other, wide and narrow by turns, with a thread of light down through them. A second and a half later the meteor falls through them and the
// ground erupts: buildings break, monsters are thrown, and the grass burns in a wide ring.

import * as THREE from 'three';
import { glowTexture } from '../effects';
import { spellRibbons } from './ribbons';
import { runeCircleMaterial } from '../runes';
import { blast } from './explosion';
import type { Aim, Spell, SpellContext } from './types';

const CALL = 1.55;
const FALL = 0.5;
const SLOTS = 3;
/** Radius of the ball of fire (m), before the charge bonus. */
const VISUAL = 13;
/** Distance of each sky circle from the target along the fall path, and its radius. */
const RINGS: [number, number][] = [[41, 6], [30, 13.5], [20, 8], [11, 11]];
/** The circles are written in orange and burn pale as the call completes. */
const WRITTEN = new THREE.Color(1.0, 0.34, 0.08);
const PALE = new THREE.Color(1.05, 0.92, 0.8);

interface Strike {
  active: boolean;
  t: number;
  power: number;
  target: THREE.Vector3;
  from: THREE.Vector3;
  dir: THREE.Vector3;
  circles: THREE.Mesh[];
  ground: THREE.Mesh;
  rock: THREE.Group;
  plume: ReturnType<typeof spellRibbons>;
  fissures: ReturnType<typeof makeFissures>;
  fissureAge: number;
  beam: THREE.Mesh;
  passed: number;
  fell: boolean;
}

// Flat plates over a molten core. Erode some edges more deeply so fire shows through the seams.
function meteorCrust() {
  const geo = new THREE.IcosahedronGeometry(2.4, 1);
  const pos = geo.getAttribute('position');
  const colors: number[] = [];
  const center = new THREE.Vector3();
  const vertex = new THREE.Vector3();
  const cinder = new THREE.Color();
  for (let i = 0; i < pos.count; i += 3) {
    center.set(0, 0, 0);
    for (let j = 0; j < 3; j++) center.add(vertex.fromBufferAttribute(pos, i + j));
    center.divideScalar(3);
    const grain = 0.5 + 0.5 * Math.sin(center.x * 17 + center.z * 9);
    cinder.setRGB(0.10 + grain * 0.24, 0.024 + grain * 0.052, 0.02 + grain * 0.018);
    for (let j = 0; j < 3; j++) {
      vertex.fromBufferAttribute(pos, i + j).lerp(center, 0.08 + grain * 0.15);
      pos.setXYZ(i + j, vertex.x, vertex.y, vertex.z);
      colors.push(cinder.r, cinder.g, cinder.b);
    }
  }
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  return new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, fog: false }));
}

// A single terrain-following patch. Each split grows out of a main crack, then cools from its tip inward.
function makeFissures() {
  const geo = new THREE.PlaneGeometry(2, 2, 16, 16);
  geo.rotateX(-Math.PI / 2);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2,
    uniforms: { uAge: { value: 0 } },
    vertexShader: `varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: `varying vec2 vUv;
      uniform float uAge;
      float kink(float x) { return abs(fract(x) * 2.0 - 1.0); }
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float sector = (atan(p.y, p.x) + 3.141593) * (9.0 / 6.283186);
        float id = floor(sector);
        float seed = fract(sin(id * 75.31 + 1.4) * 2719.31);
        float edge = 0.7 + seed * 0.26;
        float progress = r / edge;
        if (progress >= 1.0 || progress > uAge * 2.8) discard;
        float bend = 0.14 * kink(r * 4.0 + seed) + 0.09 * kink(r * 9.0 + seed * 6.0);
        float x = fract(sector) - 0.38 - bend;
        float width = mix(0.055, 0.012, progress);
        float main = abs(x) * max(0.4, r);
        float branchStart = 0.36 + seed * 0.19;
        float fork = r > branchStart ? abs(x + (r - branchStart) * 0.83) * r : 1.0;
        float d = min(main, fork * 1.6) / width;
        if (d >= 1.0) discard;
        float heat = 1.0 - smoothstep(2.5, 10.0, uAge + progress * 2.0);
        vec3 rock = vec3(0.075, 0.023, 0.018);
        vec3 lava = mix(vec3(0.76, 0.12, 0.018), vec3(2.0, 0.95, 0.14), heat);
        vec3 col = mix(rock, lava, (1.0 - smoothstep(0.17, 0.59, d)) * heat);
        gl_FragColor = vec4(col, (1.0 - smoothstep(0.8, 1.0, d)) * (1.0 - smoothstep(9.0, 12.0, uAge)));
      }`,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.userData.noAO = true;
  mesh.renderOrder = 5;
  mesh.frustumCulled = false;
  mesh.visible = false;
  return mesh;
}

export class Meteor implements Spell {
  readonly id = 'meteor';
  readonly name = 'Meteor';
  readonly color = '#ff7a2a';
  readonly color2 = '#ffe6a0';
  readonly gesture = 'rock';
  readonly style = 'charge';
  readonly chargeTime = 1.2;
  readonly hint = { hand: 'Make a fist to charge, open to call it down', mouse: 'Hold to charge, let go to call the meteor', ready: 'Make a fist to charge a meteor' };
  private strikes: Strike[] = [];

  areaRadius(power: number) {
    return 8 + 4 * power;
  }

  private make(): Strike {
    const quad = new THREE.PlaneGeometry(2, 2);
    const circles = RINGS.map(([, r], i) => {
      const m = new THREE.Mesh(quad, runeCircleMaterial(WRITTEN.clone(), 11 + i * 17, [6, 4, 8, 5][i]));
      (m.material as THREE.ShaderMaterial).uniforms.uGlow.value = 0.25;
      m.scale.setScalar(r);
      m.renderOrder = 9;
      m.frustumCulled = false;
      m.visible = false;
      return m;
    });
    const ground = new THREE.Mesh(quad, runeCircleMaterial(new THREE.Color(1.6, 0.48, 0.1), 5, 8));
    ground.renderOrder = 4;
    ground.visible = false;
    (ground.material as THREE.ShaderMaterial).polygonOffset = true;
    (ground.material as THREE.ShaderMaterial).polygonOffsetFactor = -4;
    // The falling rock. Each tongue of plasma trails upward behind the spinning crust.
    const rock = new THREE.Group();
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(2.05, 2), new THREE.MeshBasicMaterial({ color: new THREE.Color(7, 3.2, 1.0), fog: false }));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: new THREE.Color(4, 1.5, 0.4), blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    glow.scale.setScalar(7.5);
    glow.material.opacity = 0.38;
    const plume = spellRibbons(5, 28, '#ff7628', (strand, t) => {
      const angle = strand * Math.PI * 2 / 5 + t * (1.5 + strand * 0.15);
      const radius = 1.65 + 1.6 * Math.sin(t * Math.PI) - t * 1.25;
      const halfWidth = 0.48 * (1 - t) + 0.04 * Math.sin(t * Math.PI * 5);
      const y = -1.3 + (10 + (strand % 3) * 3.2) * t;
      return [
        [Math.cos(angle - halfWidth) * radius, y, Math.sin(angle - halfWidth) * radius],
        [Math.cos(angle + halfWidth) * radius, y, Math.sin(angle + halfWidth) * radius],
      ];
    });
    rock.add(core, meteorCrust(), glow, plume);
    rock.visible = false;
    // A thread of light down the fall line: faint while the circles are written, white as the rock comes.
    const beamGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
    beamGeo.translate(0, 0.5, 0);
    beamGeo.rotateX(Math.PI / 2);
    const beam = new THREE.Mesh(beamGeo, new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, fog: false,
      uniforms: { uFade: { value: 0 }, uTime: { value: 0 }, uHot: { value: 0 } },
      vertexShader: /* glsl */ `varying vec2 vUv; varying vec3 vN; varying vec3 vV; void main() { vUv = uv; vec4 mv = modelViewMatrix * vec4(position, 1.0); vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `uniform float uFade, uTime, uHot; varying vec2 vUv; varying vec3 vN; varying vec3 vV;
        void main() {
          float face = pow(abs(dot(normalize(vN), normalize(vV))), 1.2);
          float run = 0.75 + 0.25 * sin(vUv.y * 60.0 + uTime * 14.0);
          float ends = smoothstep(0.0, 0.04, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
          gl_FragColor = vec4(mix(vec3(1.5, 0.5, 0.12), vec3(1.7, 1.55, 1.3), uHot), face * run * ends * uFade);
        }`,
    }));
    beam.renderOrder = 8;
    beam.frustumCulled = false;
    beam.visible = false;
    return { beam, plume, fissures: makeFissures(), fissureAge: Infinity, active: false, t: 0, power: 1, target: new THREE.Vector3(), from: new THREE.Vector3(), dir: new THREE.Vector3(), circles, ground, rock, passed: 0, fell: false };
  }

  warmUp(ctx: SpellContext) {
    while (this.strikes.length < SLOTS) {
      const s = this.make();
      ctx.scene.add(...s.circles, s.ground, s.rock, s.beam, s.fissures);
      this.strikes.push(s);
    }
    const s = this.strikes[0];
    for (const o of [...s.circles, s.ground, s.rock, s.beam, s.fissures]) o.visible = true;
    return [];
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (!this.strikes.length) this.warmUp(ctx);
    const s = this.strikes.find((x) => !x.active) ?? this.strikes[0];
    s.active = true;
    s.t = 0;
    s.power = power;
    s.passed = 0;
    s.fell = false;
    s.target.copy(aim.ground);
    // It comes in steeply from the side the sun is on, so its light reads against the sky.
    s.from.set(s.target.x, s.target.y + 74, s.target.z);
    s.dir.copy(s.target).sub(s.from).normalize();
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.dir);
    s.circles.forEach((c, i) => {
      c.position.copy(s.target).addScaledVector(s.dir, -RINGS[i][0]);
      c.quaternion.copy(q);
      c.scale.setScalar(RINGS[i][1] * (0.85 + 0.15 * power));
      c.visible = true;
      const u = (c.material as THREE.ShaderMaterial).uniforms;
      u.uReveal.value = 0;
      u.uFade.value = 1;
    });
    const R = this.areaRadius(power);
    s.ground.position.copy(s.target).y += 0.3;
    const n = groundNormal(ctx, s.target.x, s.target.z);
    s.ground.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    s.ground.scale.setScalar(R);
    s.ground.visible = true;
    (s.ground.material as THREE.ShaderMaterial).uniforms.uReveal.value = 0;
    (s.ground.material as THREE.ShaderMaterial).uniforms.uFade.value = 1;
    s.rock.visible = false;
    s.beam.position.copy(s.target);
    s.beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), s.dir.clone().negate());
    s.beam.visible = true;
    ctx.sfx.meteorCall(s.target, CALL);
    ctx.stats.meteors++;
  }

  update(ctx: SpellContext, dt: number) {
    const { sparks } = ctx.fx;
    const tmp = new THREE.Vector3();
    for (const s of this.strikes) {
      if (s.fissures.visible) {
        s.fissureAge += dt;
        s.fissures.material.uniforms.uAge.value = s.fissureAge;
        s.fissures.visible = s.fissureAge < 12;
      }
      if (!s.active) continue;
      s.t += dt;
      const call = Math.min(1, s.t / CALL);
      const R0 = this.areaRadius(s.power);
      // The build-up: the sky turns, the ground hums, light gathers on the mark.
      const after = s.fell ? Math.max(0, 1 - (s.t - CALL - FALL) / 2.2) : 1;
      ctx.mood('meteor', (0.25 + 0.75 * call * call) * after, s.target);
      if (!s.fell) {
        ctx.addShake(dt * (0.15 + 0.75 * call * call), s.target, 90);
        tmp.copy(s.target).y += 2.5;
        ctx.light(tmp, '#ff7a35', 6 + 22 * call * call, 26 + R0 * 1.5);
        const bu = (s.beam.material as THREE.ShaderMaterial).uniforms;
        const falling = s.t >= CALL;
        bu.uFade.value = falling ? 1 : 0.35 * call * call;
        bu.uHot.value = falling ? 1 : 0.4 * call;
        bu.uTime.value = s.t;
        const w = falling ? 0.55 : 0.2;
        s.beam.scale.set(w, w, RINGS[0][0] + 6);
        // Embers lift off the marked ground, faster as the call completes.
        if (Math.random() < 0.3 + call) {
          const a = Math.random() * Math.PI * 2, r = R0 * Math.sqrt(Math.random());
          tmp.set(s.target.x + Math.cos(a) * r, s.target.y + 0.3, s.target.z + Math.sin(a) * r);
          sparks.emit({ count: 2, pos: tmp, spread: 0.3, vel: new THREE.Vector3(0, 3 + call * 9, 0), color: '#ffd27a', color2: '#ff5a1a', intensity: 3.5, size: 0.16, life: 1.3, speed: 0.5, gravity: -2 });
        }
      } else {
        const bu = (s.beam.material as THREE.ShaderMaterial).uniforms;
        bu.uFade.value = Math.max(0, bu.uFade.value - dt * 5);
        if (bu.uFade.value <= 0) s.beam.visible = false;
      }
      s.circles.forEach((c, i) => {
        const u = (c.material as THREE.ShaderMaterial).uniforms;
        // The circles open one after another, from the top down.
        u.uReveal.value = THREE.MathUtils.clamp((s.t - i * 0.22) / 0.75, 0, 1);
        u.uSpin.value = s.t * (i % 2 ? -0.5 : 0.4);
        // Pale in the last third of the call, and white-hot once the rock has gone through.
        (u.uColor.value as THREE.Color).copy(WRITTEN).lerp(PALE, s.passed > i ? 1 : 0.7 * THREE.MathUtils.clamp((call - 0.65) / 0.35, 0, 1));
      });
      const gu = (s.ground.material as THREE.ShaderMaterial).uniforms;
      gu.uReveal.value = call;
      gu.uSpin.value = s.t * 0.6;
      // Sparks drift down from the lowest circle while it charges.
      if (!s.fell && Math.random() < 0.6) {
        const c = s.circles[RINGS.length - 1];
        const a = Math.random() * Math.PI * 2, r = RINGS[RINGS.length - 1][1] * Math.sqrt(Math.random());
        const p = new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r, 0).applyQuaternion(c.quaternion).add(c.position);
        sparks.emit({ count: 1, pos: p, spread: 0.2, color: '#ffd27a', color2: '#ff5a1a', intensity: 3.5, size: 0.14, life: 1.2, speed: 0.4, gravity: 3 });
      }
      if (s.t >= CALL && !s.fell) {
        const f = Math.min(1, (s.t - CALL) / FALL);
        if (!s.rock.visible) {
          s.rock.visible = true;
          ctx.sfx.meteorFall(s.target, FALL);
        }
        const dist = s.from.distanceTo(s.target);
        s.rock.position.copy(s.from).addScaledVector(s.dir, dist * f * f);
        s.rock.rotation.y = f * 3.8;
        s.plume.scale.y = 0.25 + 0.75 * f;
        s.plume.material.uniforms.uTime.value = s.t;
        const left = dist * (1 - f * f);
        // Each circle flares and bursts as the rock punches through it.
        s.circles.forEach((c, i) => {
          if (left < RINGS[i][0] && s.passed <= i) {
            s.passed = i + 1;
            sparks.emit({ count: 40, pos: c.position, spread: RINGS[i][1] * 0.8, color: '#fff0c0', color2: '#ff7a22', intensity: 4, size: 0.2, life: 0.8, speed: 9, drag: 2 });
          }
          if (s.passed > i) {
            const u = (c.material as THREE.ShaderMaterial).uniforms;
            u.uFade.value = Math.max(0, u.uFade.value - dt * 4.5);
            c.scale.multiplyScalar(1 + dt * 2.2);
          }
        });
        const back = s.dir.clone().multiplyScalar(-14);
        // A solid tail of fire that cools to a smoke trail hanging in the sky.
        const wake = tmp.copy(s.rock.position).addScaledVector(s.dir, -2.8);
        ctx.vol.emit({ count: 3, pos: wake, spread: 2.2, vel: back, speed: 2, size: 2.3, grow: 0.9, life: 2.6, heat: 1.5, cool: 1.5, drag: 1.6, fadeAt: 0.4, color: '#665e58' });
        sparks.emit({ count: 6, pos: s.rock.position, spread: 1.4, vel: back, color: '#ffcf6b', color2: '#ff3d00', intensity: 4, size: 0.2, life: 1.0, speed: 4, gravity: 3 });
        ctx.flash.color.set('#ffaa55');
        ctx.flash.position.copy(s.rock.position);
        ctx.flash.intensity = 60;
        ctx.flash.distance = 70;
        if (f >= 1) this.impact(ctx, s);
      }
      if (s.fell) {
        // After the impact: everything fades.
        let any = false;
        for (const c of [...s.circles, s.ground]) {
          const u = (c.material as THREE.ShaderMaterial).uniforms;
          u.uFade.value = Math.max(0, u.uFade.value - dt * 2.5);
          if (u.uFade.value > 0) any = true;
          else c.visible = false;
        }
        if (!any) {
          s.active = false;
          s.beam.visible = false;
        }
      }
    }
  }

  private impact(ctx: SpellContext, s: Strike) {
    s.fell = true;
    s.rock.visible = false;
    const R = this.areaRadius(s.power);
    const at = s.target.clone();
    at.y += 0.6;
    // The ball of fire is far bigger than the ground it hurts: about half the screen from 45 m.
    blast(ctx, at, { radius: R, damage: 130, force: 28, burn: R * 1.15, scale: 2.1, ejecta: 16, sound: false, star: false, ball: VISUAL * 0.95, visual: VISUAL + 3 * s.power, linger: 13 });
    ctx.sfx.meteorImpact(at);
    const patch = s.fissures;
    const size = R * 1.65;
    patch.position.copy(s.target);
    patch.scale.set(size, 1, size);
    const vertices = patch.geometry.getAttribute('position');
    for (let i = 0; i < vertices.count; i++) {
      const x = s.target.x + vertices.getX(i) * size;
      const z = s.target.z + vertices.getZ(i) * size;
      vertices.setY(i, ctx.groundHeight(x, z) - s.target.y + 0.12);
    }
    vertices.needsUpdate = true;
    patch.material.uniforms.uAge.value = 0;
    patch.visible = true;
    s.fissureAge = 0;
    // Embers that hang in the air long after.
    ctx.fx.sparks.emit({ count: 140, pos: at, spread: 2.5, color: '#ffd27a', color2: '#ff3d00', intensity: 3.5, size: 0.16, life: 3.4, speed: 30, gravity: 7, drag: 0.7 });
  }

  reset() {
    for (const s of this.strikes) {
      s.active = false;
      for (const o of [...s.circles, s.ground, s.rock, s.beam, s.fissures]) o.visible = false;
    }
  }
}

function groundNormal(ctx: SpellContext, x: number, z: number) {
  const e = 1.5;
  const n = new THREE.Vector3(ctx.groundHeight(x - e, z) - ctx.groundHeight(x + e, z), 2 * e, ctx.groundHeight(x, z - e) - ctx.groundHeight(x, z + e));
  return n.normalize();
}
export { groundNormal };

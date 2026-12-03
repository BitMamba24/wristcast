// A moving moon eclipses the sun inside a tilted brass orrery. Under totality, pieces
// of the valley rise in place. Gravity returns when a shaft of sunlight hits the ground.
import * as THREE from 'three';
import { bandGeometry, runeBandMaterial } from '../runes';
import type { Piece } from '../destructibles';
import type { Aim, Spell, SpellContext, SpellTarget } from './types';

const FALL = 2.65;
const IMPACT = 3.10;
const WAVE = 1.65;
const END = IMPACT + WAVE + 1.8;
const saturate = (v: number) => THREE.MathUtils.clamp(v, 0, 1);
const vertex = 'varying vec2 vUv; void main(){ vUv=uv; gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0); }';

// The corona has long magnetic streamers with fine strands nested inside each lobe.
// A bright bead escapes through the gap just before the moon covers the photosphere.
const sunFragment = /* glsl */ `
  varying vec2 vUv;
  uniform float uTime, uCover, uFade;
  void main() {
    vec2 p = (vUv - 0.5) * 2.6;
    float radius = length(p);
    float angle = atan(p.y, p.x + 0.00001);
    float sun = 1.0 - smoothstep(0.555, 0.565, radius);
    vec2 lunar = p - vec2((1.0-uCover)*1.13, (1.0-uCover)*0.20);
    float lm = length(lunar);
    float moon = 1.0 - smoothstep(0.552, 0.563, lm);
    float flow = angle + 0.38*radius + 0.025*sin(uTime*0.9 + radius*7.0);
    float lobes = 0.5 + 0.5*sin(flow*7.0 + 1.8*sin(flow*3.0 - uTime*0.18));
    float ribs = 0.5 + 0.5*cos(flow*111.0 + 3.0*sin(flow*11.0 + radius*9.0));
    float d = max(0.0, radius-0.557);
    float plume = exp(-d * (9.0-6.0*lobes)) * (0.25 + 0.75*lobes*lobes) * (0.33+0.67*ribs*ribs);
    plume *= 1.0-smoothstep(0.93,1.29,radius);
    float rim = exp(-abs(radius-0.562)*118.0);
    float grain = 0.5+0.5*sin(radius*38.0+2.3*sin(angle*5.0)+uTime*0.9);
    vec3 surface = mix(vec3(2.4,0.65,0.07),vec3(3.2,2.1,0.53),0.38+0.62*grain);
    vec3 fire = mix(vec3(1.05,0.26,0.035),vec3(2.9,1.85,0.68),min(1.0,rim+plume));
    vec3 color = mix(fire,surface,sun);
    float alpha = max(sun, min(1.0,plume*1.35 + rim));
    // The part of the advancing moon outside the sun is nearly transparent.
    float eclipse = moon * max(sun,plume*0.28);
    color = mix(color, vec3(0.014,0.016,0.035) + 0.03*grain, eclipse);
    alpha = max(alpha,eclipse);
    color += vec3(2.7,1.85,0.78)*rim*(0.24+0.72*uCover);
    float bead = exp(-length(p-vec2(-0.551,-0.10))*13.0) * smoothstep(0.7,0.94,uCover);
    color += vec3(2.4,1.8,1.1)*bead;
    gl_FragColor = vec4(color,alpha*uFade);
    if(gl_FragColor.a<0.015) discard;
  }`;

// Raise the shock front above the grass and rooftops. The points already follow the terrain.
const groundVertex = /* glsl */ `
  varying vec2 vUv;
  uniform float uAge;
  void main() {
    vUv = uv;
    float r = length((uv - 0.5) * 2.0);
    float front = 0.98 * (1.0 - pow(1.0 - uAge, 2.0));
    float crest = 1.0 - smoothstep(0.0, 0.14, abs(front - r));
    vec3 displaced = position;
    displaced.y += 4.8 * crest * smoothstep(0.0, 0.13, uAge) * (1.0 - uAge * 0.4);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(displaced, 1.0);
  }`;

const groundFragment = /* glsl */ `
  varying vec2 vUv;
  uniform float uAge, uFade;
  void main(){
    vec2 p=(vUv-0.5)*2.0;
    float r=length(p);
    float a=atan(p.y,p.x+0.0001);
    float front=0.98*(1.0-pow(1.0-min(1.0,uAge),2.0));
    float d=front-r+0.006*sin(a*22.0+uAge*8.0);
    float crest=exp(-abs(d)*112.0);
    float brass=exp(-abs(d-0.052)*42.0);
    float dusk=exp(-abs(d-0.16)*13.0);
    float streak=pow(0.5+0.5*cos(a*40.0+3.0*sin(a*9.0+r*4.0)),3.0);
    float wake=dusk*(0.22+0.65*streak);
    float alpha = max(crest,max(brass*0.75,wake));
    vec3 col=mix(vec3(0.11,0.045,0.19),vec3(1.85,0.65,0.11),brass);
    col=mix(col,vec3(3.1,2.15,0.84),crest);
    gl_FragColor=vec4(col,alpha*uFade);
    if(gl_FragColor.a<0.012) discard;
  }`;

function gateFace() {
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.6), new THREE.ShaderMaterial({
    vertexShader: vertex, fragmentShader: sunFragment, transparent: true, depthWrite: false,
    uniforms: { uTime: { value: 0 }, uCover: { value: 0 }, uFade: { value: 0 } },
  }));
  mesh.renderOrder = 5;
  return mesh;
}

function dial(radius: number, marks: number, color: THREE.Color) {
  const ring = new THREE.Mesh(bandGeometry(radius, radius + 0.075, 112), runeBandMaterial(color, marks, marks * 3));
  ring.renderOrder = 6;
  return ring;
}

function shaft() {
  // A hollow, fluted shaft, pale at its core and edged in amber. The bright leading
  // edge takes time to reach the ground. Around the rest of the shaft there is air.
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 1, 1, 48, 1, true), new THREE.ShaderMaterial({
    vertexShader: vertex, transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    blending: THREE.AdditiveBlending, uniforms: { uFall: { value: 0 }, uTime: { value: 0 }, uFade: { value: 0 } },
    fragmentShader: `varying vec2 vUv; uniform float uFall, uTime, uFade;
      void main(){
        float rib=pow(0.5+0.5*cos(vUv.x*75.398+vUv.y*5.0+uTime),7.0);
        float fine=pow(0.5+0.5*cos(vUv.x*219.91-vUv.y*2.7),19.0);
        float down=1.0-vUv.y;
        float hit=smoothstep(down-0.02,down+0.02,uFall);
        float tip=exp(-abs(down-uFall)*24.0);
        float alpha=(0.07+0.53*rib+0.38*fine)*hit;
        gl_FragColor=vec4(mix(vec3(0.91,0.28,0.045),vec3(2.15,1.52,0.75),rib+tip*0.45),uFade*alpha);
      }`,
  }));
  mesh.renderOrder = 7;
  return mesh;
}

export class EclipseGate implements Spell {
  readonly id = 'eclipse';
  readonly name = 'Eclipse Gate';
  readonly gesture = 'three';
  readonly color = '#ffcb65';
  readonly color2 = '#6951b5';
  readonly style = 'charge';
  readonly chargeTime = 2.4;
  readonly hint = {
    hand: 'Close your fist to align the eclipse, open to release',
    mouse: 'Hold to align the eclipse, release to lift the valley',
    ready: 'Close your fist to align the eclipse',
  };

  private readonly sky = new THREE.Group();
  private readonly face = gateFace();
  private readonly outer = dial(0.97, 36, new THREE.Color(1.25, 0.8, 0.29));
  private readonly inner = dial(0.80, 24, new THREE.Color(0.45, 0.83, 1.05));
  private readonly column = shaft();
  private readonly wave = new THREE.Mesh(new THREE.PlaneGeometry(2, 2, 60, 60), new THREE.ShaderMaterial({
    vertexShader: groundVertex, fragmentShader: groundFragment, transparent: true, depthWrite: false,
    side: THREE.DoubleSide, forceSinglePass: true, uniforms: { uAge: { value: 0 }, uFade: { value: 0 } },
  }));
  private readonly target = new THREE.Vector3();
  private readonly temp = new THREE.Vector3();
  private readonly lifted: { piece: Piece; startY: number }[] = [];
  private readonly hit = new Set<SpellTarget>();
  private age = -1;
  private power = 0;
  private releaseTip = 0;
  private cool = 0;
  private stopCharge: ((fade?: number) => void) | null = null;

  constructor() {
    this.sky.add(this.face, this.outer, this.inner);
    this.wave.geometry.rotateX(-Math.PI / 2);
    this.wave.renderOrder = 6;
    this.wave.frustumCulled = false;
  }

  warmUp(ctx: SpellContext) {
    ctx.scene.add(this.sky, this.column, this.wave);
    this.sky.visible = this.column.visible = this.wave.visible = true;
    return [];
  }

  areaRadius(power: number) { return 31 + 16 * power; }
  cooldownLeft() { return this.cool; }

  private aimGate(aim: Aim) {
    this.target.copy(aim.ground);
    const heading = this.temp.copy(aim.dir).setY(0).normalize();
    const distance = Math.max(36, Math.hypot(this.target.x - aim.eye.x, this.target.z - aim.eye.z));
    this.sky.position.copy(aim.eye).addScaledVector(heading, distance);
    this.sky.position.y = Math.max(this.target.y + 9, aim.eye.y + distance * 0.44);
    this.sky.lookAt(aim.eye);
    return distance;
  }

  private drawDial(time: number, cover: number, fade: number) {
    this.face.material.uniforms.uTime.value = time;
    this.face.material.uniforms.uCover.value = cover;
    this.face.material.uniforms.uFade.value = fade;
    this.outer.rotation.set(1.14 + Math.sin(time * 0.4) * 0.22, time * 0.15, -0.34);
    this.inner.rotation.set(0.36, -time * 0.27, 0.94);
    this.outer.material.uniforms.uGlow.value = 1.65 * fade;
    this.inner.material.uniforms.uGlow.value = 1.5 * fade;
  }

  charging(ctx: SpellContext, aim: Aim, level: number) {
    if (this.cool > 0) return;
    if (!this.stopCharge) this.stopCharge = ctx.sfx.eclipseCharge();
    const distance = this.aimGate(aim);
    this.sky.visible = true;
    this.sky.scale.setScalar(distance * (0.12 + 0.38 * level));
    this.drawDial(ctx.time, 0.13 + level * 0.78, Math.min(1, level * 5 + 0.1));
    ctx.mood('eclipse', level * 0.67, this.sky.position);
    ctx.viewLift(THREE.MathUtils.clamp(-Math.asin(aim.dir.y) + 0.16, 0, 1.25) * level);
  }

  chargeCancel() {
    this.stopCharge?.(0.15);
    this.stopCharge = null;
    if (this.age < 0) this.sky.visible = false;
  }

  cast(ctx: SpellContext, aim: Aim, power: number) {
    if (this.cool > 0) return;
    this.chargeCancel();
    const distance = this.aimGate(aim);
    this.power = power;
    this.releaseTip = THREE.MathUtils.clamp(-Math.asin(aim.dir.y) + 0.16, 0, 1.25);
    this.sky.scale.setScalar(distance * (0.32 + 0.18 * power));
    this.sky.visible = true;
    this.age = 0;
    this.cool = 18;
    this.hit.clear();
    ctx.sfx.eclipseOpen(this.target);
    ctx.stats.eclipses++;

    const radius = this.areaRadius(power);
    this.wave.position.copy(this.target);
    this.wave.scale.set(radius, 1, radius);
    const vertices = this.wave.geometry.attributes.position;
    for (let i = 0; i < vertices.count; i++) {
      const x = this.target.x + vertices.getX(i) * radius;
      const z = this.target.z + vertices.getZ(i) * radius;
      vertices.setY(i, ctx.groundHeight(x, z) - this.target.y + 0.26);
    }
    vertices.needsUpdate = true;

    const axis = this.temp.copy(this.sky.position).sub(this.target);
    const height = axis.length();
    this.column.position.copy(this.target).addScaledVector(axis, 0.5);
    this.column.scale.set(radius * 0.34, height, radius * 0.34);
    this.column.quaternion.setFromUnitVectors(THREE.Object3D.DEFAULT_UP, axis.normalize());

    // Choose the closest hulls once. No global scene scan while an eclipse is running.
    const d = ctx.destructibles;
    this.lifted.length = 0;
    const distanceSq = (p: Piece) => p.mesh.position.distanceToSquared(this.target);
    const eligible = Array.from(d.pieces.values()).filter(p => distanceSq(p) < radius * radius && p.dieAt === Infinity);
    // Roof timbers and high blocks have a clear path upward. Foundation stones are pinned by the building above.
    const liftOrder = (p: Piece) => {
      const dx = p.mesh.position.x - this.target.x, dz = p.mesh.position.z - this.target.z;
      return dx * dx + dz * dz - 4 * (p.mesh.position.y - this.target.y);
    };
    eligible.sort((a, b) => liftOrder(a) - liftOrder(b));
    for (const p of eligible.slice(0, 40)) {
      d.makeDynamic(p);
      this.lifted.push({ piece: p, startY: p.mesh.position.y });
    }
    // Even in an empty field, stones rise out of the dirt under the shadow.
    for (let i = 0; i < 38; i++) {
      const angle = i * 2.39996, r = radius * Math.sqrt((i + 1) / 42);
      const x = this.target.x + Math.cos(angle) * r, z = this.target.z + Math.sin(angle) * r;
      ctx.debris.spawn(new THREE.Vector3(x, ctx.groundHeight(x, z) + 0.35, z), new THREE.Vector3(0, 4 + i % 5, 0), 0.34 + (i % 5) * 0.15, i % 2 ? '#715f50' : '#443c4a', 8);
    }
  }

  private suspend(ctx: SpellContext, dt: number) {
    const radius = this.areaRadius(this.power);
    const lift = THREE.MathUtils.smoothstep(this.age, 0, 1.7);
    this.lifted.forEach(({ piece: p, startY }, index) => {
      if (!ctx.destructibles.pieces.has(p.id)) return;
      const pos = p.mesh.position, speed = p.body.linvel();
      const altitude = startY + 2.0 + lift * (13 + index % 8);
      const dy = THREE.MathUtils.clamp((altitude - pos.y) * 6 - speed.y * 3, -18, 35);
      const massDt = p.body.mass() * dt;
      this.temp.set(-(pos.z - this.target.z) * 0.13, 14 + dy, (pos.x - this.target.x) * 0.13).multiplyScalar(massDt);
      p.body.applyImpulse(this.temp, true);
    });
    ctx.debris.forEach((pos, mass) => {
      if (pos.distanceToSquared(this.target) > radius * radius || pos.y > this.target.y + 20) return null;
      return this.temp.set(0, 17 + 3 * lift, 0).multiplyScalar(dt * mass);
    });
    for (const m of ctx.monsters) {
      if (m.alive && m.pos.distanceToSquared(this.target) < radius * radius && m.pos.y < this.target.y + 14) {
        m.push(this.temp.set(0, 385 * dt, 0));
      }
    }
  }

  private land(ctx: SpellContext) {
    const radius = this.areaRadius(this.power);
    ctx.sfx.eclipseFall(this.target);
    ctx.impact(this.target, 1.5, [1, 0.76, 0.37]);
    ctx.addShake(0.85, this.target, 210);
    ctx.smash(this.target, radius * 0.67, 24);
    ctx.grass.burn(this.target.x, this.target.z, radius * 0.76, 0.75);
    for (const { piece: p } of this.lifted) {
      if (!ctx.destructibles.pieces.has(p.id)) continue;
      const dx = p.mesh.position.x - this.target.x, dz = p.mesh.position.z - this.target.z;
      const h = Math.hypot(dx, dz) || 1;
      p.body.setLinvel(this.temp.set(dx / h * 15, -35, dz / h * 15), true);
    }
    ctx.debris.forEach((p, mass) => {
      const dx = p.x - this.target.x, dz = p.z - this.target.z, h = Math.hypot(dx, dz);
      if (h > radius || Math.abs(p.y - this.target.y) > 32) return null;
      return this.temp.set(dx / (h || 1) * 8, -32, dz / (h || 1) * 8).multiplyScalar(mass);
    });
    this.lifted.length = 0;
    this.wave.visible = true;
    ctx.vol.emit({ count: 25, pos: this.target, spread: 4, size: 2.1, life: 1.7, speed: 11, buoyancy: 4, grow: 1.2, color: '#b69678' });
  }

  update(ctx: SpellContext, dt: number) {
    this.cool = Math.max(0, this.cool - dt);
    if (this.age < 0) return;
    const before = this.age;
    this.age += dt;
    const t = this.age;
    const falling = saturate((t - FALL) / (IMPACT - FALL));
    const after = Math.max(0, t - IMPACT);
    const fade = 1 - THREE.MathUtils.smoothstep(after, 0.05, 0.85);
    this.sky.visible = fade > 0;
    this.sky.scale.x = this.sky.scale.y * (1 - 0.98 * falling * falling);
    this.drawDial(ctx.time, Math.min(1, 0.9 + t * 0.23), fade);
    ctx.mood('eclipse', 1 - THREE.MathUtils.smoothstep(after, 0.0, 1.7), this.sky.position);

    ctx.viewLift(this.releaseTip * (1 - THREE.MathUtils.smoothstep(t, FALL, IMPACT + 0.75)));

    if (before < IMPACT && t >= IMPACT) this.land(ctx);
    if (t < IMPACT) this.suspend(ctx, dt);
    this.column.visible = falling > 0 && fade > 0;
    this.column.material.uniforms.uFall.value = falling;
    this.column.material.uniforms.uTime.value = t;
    this.column.material.uniforms.uFade.value = fade;
    if (t >= IMPACT) {
      const progress = saturate(after / WAVE);
      const radius = this.areaRadius(this.power);
      const reach = radius * (1 - (1 - progress) ** 2);
      this.wave.material.uniforms.uAge.value = progress;
      this.wave.material.uniforms.uFade.value = 1 - THREE.MathUtils.smoothstep(after, WAVE - 0.1, END - IMPACT);
      const previousProgress = saturate((before - IMPACT) / WAVE);
      const oldReach = radius * (1 - (1 - previousProgress) ** 2);
      for (const m of ctx.monsters) {
        const d = Math.hypot(m.pos.x - this.target.x, m.pos.z - this.target.z);
        if (!m.alive || this.hit.has(m) || d > reach + m.radius || d < oldReach - m.radius || previousProgress >= 1) continue;
        m.damage((360 + 240 * this.power) * (1 - 0.55 * saturate(d / radius)), 'arcane', this.target, 26);
        this.hit.add(m);
      }
    }
    if (t >= END) {
      this.age = -1;
      this.hit.clear();
      this.sky.visible = this.column.visible = this.wave.visible = false;
    }
  }

  reset() {
    this.age = -1;
    this.cool = 0;
    this.chargeCancel();
    this.lifted.length = 0;
    this.hit.clear();
    this.sky.visible = this.column.visible = this.wave.visible = false;
  }
}

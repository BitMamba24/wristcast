// Take the daylight out of the sky, carry its source, then throw it through the valley.
import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { SUN_DIR } from '../environment';
import type { LoopHandle } from '../audio';
import { blast } from './explosion';
import { spellRibbons } from './ribbons';
import type { Aim, Spell, SpellContext } from './types';

const PULL = 1.15;
const RECOVERY = 3.2;
const SPEED = 53;
const RANGE = 150;
const GRAB_COS = Math.cos(8 * Math.PI / 180);
type Phase = 'idle' | 'pulling' | 'held' | 'flying' | 'afterglow';

export function aimsAtSun(direction: THREE.Vector3) {
  return direction.dot(SUN_DIR) > GRAB_COS * direction.length();
}

// Marbled convection cells, a cooler limb and thin ivory plasma channels.
// Geometry-local coordinates keep the surface attached to the rotating sun.
function photosphere() {
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 } },
    vertexShader: `varying vec3 vLocal, vNormal, vView;
      void main(){
        vLocal=position; vNormal=normalMatrix*normal;
        vec4 mv=modelViewMatrix*vec4(position,1.0); vView=-mv.xyz;
        gl_Position=projectionMatrix*mv;
      }`,
    fragmentShader: `varying vec3 vLocal, vNormal, vView; uniform float uTime;
      void main(){
        vec3 p=normalize(vLocal);
        float t=uTime*0.65;
        vec3 curl=sin(p.yzx*4.3+cos(p.zxy*3.1+t*0.6)+t);
        vec3 plasma=p*5.7+curl*1.6;
        float cells=sin(plasma.x+cos(plasma.y))*sin(plasma.y+sin(plasma.z-t))*cos(plasma.z+t*0.5);
        float fine=sin(plasma.x*3.6+cos(plasma.z*2.7+t))*sin(plasma.y*3.1-t*0.8);
        float seams=1.0-smoothstep(0.018,0.12,abs(cells+fine*0.19));
        float hot=smoothstep(-0.74,0.68,cells+fine*0.23);
        float face=max(0.0,dot(normalize(vNormal),normalize(vView)));
        vec3 surface=mix(vec3(0.55,0.040,0.006),vec3(2.35,1.17,0.16),hot)*(0.72+0.28*face);
        surface+=seams*vec3(1.40,0.93,0.42);
        surface+=pow(1.0-face,5.0)*vec3(1.7,0.63,0.10);
        gl_FragColor=vec4(surface,1.0);
      }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(1, 44, 32), mat);
}

function prominences() {
  // Five unequal magnetic loops erupt through the surface and close back into it.
  return spellRibbons(5, 48, '#ff762b', (strand, u) => {
    const arc = Math.sin(Math.PI * u);
    const az = strand * 2.40 + u * (1.45 + strand * 0.075);
    const lat = (strand % 3 - 1) * 0.43 + arc * (0.32 - strand * 0.13);
    const r = 0.91 + arc * (0.30 + (strand % 3) * 0.14);
    const point = (s: number): [number, number, number] => [s * Math.cos(lat) * Math.cos(az), s * Math.sin(lat), s * Math.cos(lat) * Math.sin(az)];
    return [point(r - 0.068 * arc), point(r)];
  });
}

function corona() {
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    uniforms: { uTime: { value: 0 } },
    vertexShader: `varying vec2 vP; void main(){vP=position.xy;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`,
    fragmentShader: `varying vec2 vP; uniform float uTime;
      void main(){
        float r=length(vP), a=atan(vP.y,vP.x+0.00001);
        float d=max(r-0.965,0.0);
        float lobes=0.5+0.5*sin(a*7.0+1.25*sin(a*3.0+uTime*0.7)+d*4.0);
        float fibers=0.5+0.5*cos(a*79.0 + 2.2*sin(a*8.0-uTime+d*6.0));
        float glow=exp(-d*(9.5-lobes*6.0))*(0.30+0.70*lobes*fibers);
        float alpha=glow*smoothstep(0.92,1.04,r)*(1.0-smoothstep(1.40,1.87,r));
        gl_FragColor=vec4(vec3(2.4,0.83,0.18),alpha);
      }`,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(3.8, 3.8), mat);
  mesh.renderOrder = 9;
  return mesh;
}

function solarShock() {
  // A thin pressure shell. Most of it is clear, so falling walls remain visible through it.
  const mat = new THREE.ShaderMaterial({
    transparent: true, side: THREE.DoubleSide, forceSinglePass: true, depthWrite: false,
    uniforms: { uAge: { value: 0 } },
    vertexShader: `varying vec3 vNormal, vView, vP; void main(){
      vP=position; vNormal=normalMatrix*normal; vec4 mv=modelViewMatrix*vec4(position,1.0);
      vView=-mv.xyz; gl_Position=projectionMatrix*mv;
    }`,
    fragmentShader: `varying vec3 vNormal,vView,vP; uniform float uAge; void main(){
      float rim=1.0-abs(dot(normalize(vNormal),normalize(vView)));
      float scallop=0.025*sin(atan(vP.z,vP.x+0.00001)*19.0+uAge*8.0);
      float band=exp(-20.0*abs(vP.y-0.05-uAge*0.44+scallop));
      float a=pow(rim,4.0)*0.82+band*0.72;
      gl_FragColor=vec4(mix(vec3(1.7,0.40,0.04),vec3(2.1,1.70,0.9),rim),a*(1.0-uAge));
    }`,
  });
  return new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), mat);
}

export class Sunfall implements Spell {
  readonly id = 'sunfall';
  readonly name = 'Sunfall';
  readonly color = '#ffae42';
  readonly color2 = '#fff4af';
  readonly style = 'instant';
  readonly gesture = 'down';
  readonly hint = {
    hand: 'Point at the sun and close your fist to take it; push an open palm to throw',
    mouse: 'Aim at the sun and click to take it. Aim again and click to throw',
    ready: 'Aim at the sun',
  };
  phase: Phase = 'idle';

  private readonly orb = new THREE.Group();
  private readonly surface = photosphere();
  private readonly loops = prominences();
  private readonly halo = corona();
  private readonly shell = solarShock();
  private readonly from = new THREE.Vector3();
  private readonly palm = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private readonly relative = new THREE.Vector3();
  private elapsed = 0;
  private traveled = 0;
  private cool = 0;
  private trail = 0;
  private stopGrab: ((fade?: number) => void) | null = null;
  private hum: LoopHandle | null = null;

  constructor() {
    this.orb.add(this.surface, this.loops, this.halo);
    this.orb.visible = this.shell.visible = false;
  }

  get position() { return this.orb.position; }
  cooldownLeft() { return this.cool; }

  warmUp(ctx: SpellContext) {
    ctx.scene.add(this.orb, this.shell);
    this.orb.visible = this.shell.visible = true;
    return [];
  }

  private palmPosition(ctx: SpellContext) {
    const p = this.palm;
    if (ctx.palms.length) p.copy(ctx.palms[0]);
    else p.set(0.25, -0.22, -0.67);
    const depth = Math.max(0.28, -p.z);
    const h = Math.tan(ctx.camera.fov * Math.PI / 360) * depth;
    // Leave room to aim past the corona on a narrow phone screen.
    const r = Math.min(THREE.MathUtils.clamp(depth * 0.146, 0.048, 0.145), h * ctx.camera.aspect * 0.27);
    const edgeX = Math.max(0, h * ctx.camera.aspect - r), edgeY = Math.max(0, h - r);
    p.x = THREE.MathUtils.clamp(p.x, -edgeX, edgeX);
    p.y = THREE.MathUtils.clamp(p.y + r * 1.45, -edgeY, edgeY);
    p.applyMatrix4(ctx.camera.matrixWorld);
    return r;
  }

  cast(ctx: SpellContext, aim: Aim): boolean {
    if (this.phase === 'held') {
      this.direction.subVectors(aim.point, this.position).normalize();
      if (this.direction.dot(aim.dir) <= 0) this.direction.copy(aim.dir);
      this.hum?.stop(0.12);
      this.hum = null;
      this.phase = 'flying';
      this.elapsed = this.traveled = this.trail = 0;
      ctx.sfx.sunfallThrow(this.position);
      ctx.stats.sunsThrown++;
      return true;
    }
    if (this.phase !== 'idle' || this.cool > 0 || !aimsAtSun(aim.dir)) return false;
    this.from.copy(aim.eye).addScaledVector(SUN_DIR, 135);
    this.position.copy(this.from);
    this.orb.scale.setScalar(4.5);
    this.orb.visible = true;
    this.phase = 'pulling';
    this.elapsed = 0;
    this.stopGrab = ctx.sfx.sunfallGrab(aim.origin);
    ctx.stats.sunsTaken++;
    return true;
  }

  private detonate(ctx: SpellContext) {
    this.orb.visible = false;
    this.shell.visible = true;
    this.shell.position.copy(this.position);
    this.shell.scale.setScalar(1.0);
    this.shell.material.uniforms.uAge.value = 0;
    this.phase = 'afterglow';
    this.elapsed = 0;
    this.cool = 18;
    ctx.stats.sunbursts++;
    ctx.sfx.sunfallImpact(this.position);
    blast(ctx, this.position, { radius: 38, damage: 650, force: 39, burn: 41, scale: 2.8, visual: 18, linger: 11, ejecta: 35, ball: 13, sound: false });
  }

  private fly(ctx: SpellContext, dt: number) {
    const step = Math.min(SPEED * dt, RANGE - this.traveled);
    const p = this.position;
    const ray = new RAPIER.Ray(p, this.direction);
    // The player is kinematic. Rubble, walls, trees and terrain can all stop the throw.
    const hit = ctx.destructibles.world.castRay(ray, step, true, RAPIER.QueryFilterFlags.EXCLUDE_SENSORS | RAPIER.QueryFilterFlags.EXCLUDE_KINEMATIC);
    let distance = hit?.timeOfImpact ?? step;
    let stop = !!hit;
    for (const monster of ctx.monsters) {
      if (!monster.alive) continue;
      const rel = this.relative.subVectors(monster.pos, p);
      const along = rel.dot(this.direction);
      const r = monster.radius + Math.min(1.1, this.traveled * 0.075);
      const disc = r * r - (rel.lengthSq() - along * along);
      if (disc < 0 || along + Math.sqrt(disc) < 0) continue;
      const entry = Math.max(0, along - Math.sqrt(disc));
      if (entry <= distance) { distance = entry; stop = true; }
    }
    p.addScaledVector(this.direction, distance);
    this.traveled += distance;
    const r = 0.12 + 2.8 * (1 - Math.exp(-this.traveled / 12));
    this.orb.scale.setScalar(r);
    ctx.light(p, '#ffb040', 48, 39);
    this.trail += distance;
    if (this.trail >= 1.4) {
      const count = Math.floor(this.trail / 1.4);
      this.trail -= count * 1.4;
      ctx.vol.emit({ count, pos: p, spread: r * 0.34, size: r * 0.65, grow: 0.55, life: 0.72, heat: 1.30, cool: 1.7, color: '#743d26' });
    }
    if (stop || this.traveled >= RANGE || p.y <= ctx.groundHeight(p.x, p.z)) this.detonate(ctx);
  }

  update(ctx: SpellContext, dt: number) {
    this.cool = Math.max(0, this.cool - dt);
    if (this.phase === 'idle' || dt <= 0) return;
    this.elapsed += dt;
    if (this.phase === 'afterglow') {
      const k = Math.min(1, this.elapsed / RECOVERY);
      const wave = Math.min(1, this.elapsed / 1.35);
      ctx.setSunTaken(1 - THREE.MathUtils.smoothstep(k, 0.09, 1));
      this.shell.scale.setScalar(2 + 47 * (1 - (1 - wave) ** 2));
      this.shell.material.uniforms.uAge.value = wave;
      this.shell.visible = wave < 1;
      if (k === 1) this.phase = 'idle';
      return;
    }

    if (this.phase === 'flying') {
      this.fly(ctx, dt);
    } else {
      const radius = this.palmPosition(ctx);
      if (this.phase === 'pulling') {
        const k = Math.min(1, this.elapsed / PULL);
        // Exponential depth makes the sun grow in the view all the way from horizon to fingers.
        const far = Math.expm1((1 - k) * 6) / Math.expm1(6);
        this.position.lerpVectors(this.palm, this.from, far);
        this.orb.scale.setScalar(radius + (4.5 - radius) * far);
        ctx.setSunTaken(THREE.MathUtils.smoothstep(k, 0, 0.84));
        if (k === 1) {
          this.phase = 'held';
          this.stopGrab?.(0.15);
          this.stopGrab = null;
          this.hum = ctx.sfx.sunfallHold(this.position);
        }
      } else {
        this.position.copy(this.palm);
        this.orb.scale.setScalar(radius);
        this.hum?.setPos(this.position);
      }
      ctx.light(this.position, '#ffac48', 7.5, 24);
    }
    this.surface.material.uniforms.uTime.value = ctx.time;
    this.surface.rotation.set(0.12 * ctx.time, 0.27 * ctx.time, 0.14);
    this.loops.rotation.set(0.23, ctx.time * 0.34, -0.37);
    this.loops.material.uniforms.uTime.value = ctx.time;
    this.halo.quaternion.copy(ctx.camera.quaternion);
    this.halo.material.uniforms.uTime.value = ctx.time;
  }

  cancelHeld(ctx: SpellContext) {
    if (this.phase === 'pulling' || this.phase === 'held') this.reset(ctx);
  }

  reset(ctx: SpellContext) {
    this.stopGrab?.(0.12);
    this.hum?.stop(0.15);
    this.stopGrab = this.hum = null;
    this.phase = 'idle';
    this.cool = 0;
    this.orb.visible = this.shell.visible = false;
    ctx.setSunTaken(0);
  }
}

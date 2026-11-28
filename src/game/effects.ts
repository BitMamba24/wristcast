// Particles, the glowing cut trail, fireballs and the frost wave visuals.

import * as THREE from 'three';

let glowTex: THREE.Texture | null = null;
export function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.25, 'rgba(255,255,255,0.7)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 64, 64);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

export interface EmitOptions {
  count: number;
  pos: THREE.Vector3;
  spread?: number;
  vel?: THREE.Vector3;
  speed?: number;
  color: THREE.ColorRepresentation;
  color2?: THREE.ColorRepresentation;
  size?: number;
  life?: number;
  gravity?: number;
  drag?: number;
}

export class Particles {
  readonly points: THREE.Points;
  private pos: Float32Array;
  private vel: Float32Array;
  private col: Float32Array;
  private size: Float32Array;
  private baseSize: Float32Array;
  private alpha: Float32Array;
  private life: Float32Array;
  private maxLife: Float32Array;
  private grav: Float32Array;
  private drag: Float32Array;
  private cursor = 0;
  private material: THREE.ShaderMaterial;
  alive = 0;

  constructor(private capacity: number, additive: boolean) {
    const geo = new THREE.BufferGeometry();
    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.col = new Float32Array(capacity * 3);
    this.size = new Float32Array(capacity);
    this.baseSize = new Float32Array(capacity);
    this.alpha = new Float32Array(capacity);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.grav = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aColor', new THREE.BufferAttribute(this.col, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aSize', new THREE.BufferAttribute(this.size, 1).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.material = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: additive ? THREE.AdditiveBlending : THREE.NormalBlending,
      uniforms: { uScale: { value: 500 }, uMap: { value: glowTexture() } },
      vertexShader: /* glsl */ `
        attribute vec3 aColor; attribute float aSize; attribute float aAlpha;
        uniform float uScale;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          vColor = aColor; vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize * uScale / max(-mv.z, 0.1);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap;
        varying vec3 vColor; varying float vAlpha;
        void main() {
          float a = texture2D(uMap, gl_PointCoord).a * vAlpha;
          if (a < 0.01) discard;
          gl_FragColor = vec4(vColor, a);
        }`,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
  }

  setScale(viewportHeight: number, fov: number) {
    this.material.uniforms.uScale.value = viewportHeight / (2 * Math.tan(THREE.MathUtils.degToRad(fov) / 2));
  }

  emit(o: EmitOptions) {
    const c1 = new THREE.Color(o.color);
    const c2 = new THREE.Color(o.color2 ?? o.color);
    const tmp = new THREE.Color();
    for (let n = 0; n < o.count; n++) {
      const i = this.cursor;
      this.cursor = (this.cursor + 1) % this.capacity;
      const sp = o.spread ?? 0.2;
      this.pos[i * 3] = o.pos.x + (Math.random() - 0.5) * sp;
      this.pos[i * 3 + 1] = o.pos.y + (Math.random() - 0.5) * sp;
      this.pos[i * 3 + 2] = o.pos.z + (Math.random() - 0.5) * sp;
      // random direction on a sphere
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      const speed = (o.speed ?? 2) * (0.4 + Math.random() * 0.8);
      this.vel[i * 3] = r * Math.cos(th) * speed + (o.vel?.x ?? 0);
      this.vel[i * 3 + 1] = u * speed + (o.vel?.y ?? 0);
      this.vel[i * 3 + 2] = r * Math.sin(th) * speed + (o.vel?.z ?? 0);
      tmp.copy(c1).lerp(c2, Math.random());
      this.col.set([tmp.r, tmp.g, tmp.b], i * 3);
      const life = (o.life ?? 0.8) * (0.6 + Math.random() * 0.8);
      this.life[i] = life;
      this.maxLife[i] = life;
      this.baseSize[i] = (o.size ?? 0.3) * (0.6 + Math.random() * 0.8);
      this.grav[i] = o.gravity ?? 0;
      this.drag[i] = o.drag ?? 1.5;
    }
  }

  update(dt: number) {
    let alive = 0;
    for (let i = 0; i < this.capacity; i++) {
      if (this.life[i] <= 0) {
        if (this.alpha[i] !== 0) {
          this.alpha[i] = 0;
          this.size[i] = 0;
        }
        continue;
      }
      alive++;
      this.life[i] -= dt;
      const k = Math.max(0, 1 - this.drag[i] * dt);
      this.vel[i * 3] *= k;
      this.vel[i * 3 + 1] = this.vel[i * 3 + 1] * k - this.grav[i] * dt;
      this.vel[i * 3 + 2] *= k;
      this.pos[i * 3] += this.vel[i * 3] * dt;
      this.pos[i * 3 + 1] += this.vel[i * 3 + 1] * dt;
      this.pos[i * 3 + 2] += this.vel[i * 3 + 2] * dt;
      const t = Math.max(0, this.life[i] / this.maxLife[i]);
      this.alpha[i] = Math.min(1, t * 1.6);
      this.size[i] = this.baseSize[i] * (0.5 + 0.5 * t);
    }
    this.alive = alive;
    const g = this.points.geometry;
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aColor') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
  }

  clear() {
    this.life.fill(0);
  }
}

/** The glowing line drawn while pinching. */
export class CutTrail {
  readonly group = new THREE.Group();
  private core: THREE.Mesh;
  private glow: THREE.Mesh;
  private fade = 0;
  private coreMat: THREE.MeshBasicMaterial;
  private glowMat: THREE.MeshBasicMaterial;

  constructor() {
    this.coreMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    this.glowMat = new THREE.MeshBasicMaterial({ color: '#b48cff', transparent: true, opacity: 0.45, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    this.core = new THREE.Mesh(new THREE.BufferGeometry(), this.coreMat);
    this.glow = new THREE.Mesh(new THREE.BufferGeometry(), this.glowMat);
    this.core.renderOrder = 20;
    this.glow.renderOrder = 19;
    this.group.add(this.glow, this.core);
    this.group.visible = false;
  }

  setPoints(points: THREE.Vector3[]) {
    if (points.length < 2) {
      this.group.visible = false;
      return;
    }
    const pts = points.length === 2 ? [points[0], points[0].clone().lerp(points[1], 0.5), points[1]] : points;
    const curve = new THREE.CatmullRomCurve3(pts);
    const segs = Math.min(96, pts.length * 3);
    this.core.geometry.dispose();
    this.glow.geometry.dispose();
    this.core.geometry = new THREE.TubeGeometry(curve, segs, 0.025, 6, false);
    this.glow.geometry = new THREE.TubeGeometry(curve, segs, 0.09, 8, false);
    this.group.visible = true;
    this.fade = 0;
    this.coreMat.opacity = 1;
    this.glowMat.opacity = 0.45;
  }

  release() {
    this.fade = 0.35;
  }

  hide() {
    this.group.visible = false;
    this.fade = 0;
  }

  update(dt: number) {
    if (this.fade > 0) {
      this.fade -= dt;
      const t = Math.max(0, this.fade / 0.35);
      this.coreMat.opacity = t;
      this.glowMat.opacity = 0.45 * t;
      if (this.fade <= 0) this.group.visible = false;
    }
  }
}

export interface Fireball {
  mesh: THREE.Group;
  vel: THREE.Vector3;
  age: number;
  traveled: number;
}

export function makeFireballMesh() {
  const g = new THREE.Group();
  const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.32, 1), new THREE.MeshBasicMaterial({ color: '#fff3c4', fog: false }));
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#ff8a3d', blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow.scale.setScalar(2.4);
  const glow2 = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#ffcf6b', blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
  glow2.scale.setScalar(1.2);
  g.add(core, glow, glow2);
  return g;
}

export class FrostWave {
  mesh: THREE.Mesh;
  age = 0;
  constructor(public origin: THREE.Vector3, public dir: THREE.Vector3, public range: number, public angle: number) {
    const geo = new THREE.RingGeometry(0.75, 1, 48, 1);
    const mat = new THREE.MeshBasicMaterial({ color: '#a9e4ff', transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, fog: false });
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dir);
    this.mesh.renderOrder = 6;
  }
  /** Returns the current front distance; the wave dies when it passes its range. */
  update(dt: number): number {
    this.age += dt;
    const d = this.age * 38;
    this.mesh.position.copy(this.origin).addScaledVector(this.dir, d);
    const r = Math.max(0.3, Math.tan(this.angle) * d);
    this.mesh.scale.setScalar(r);
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = 0.7 * Math.max(0, 1 - d / this.range);
    return d;
  }
}

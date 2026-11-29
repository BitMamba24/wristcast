// Ice that stays: faceted crystal spikes that punch up out of the ground where frost lands,
// stand for a few seconds, then sink away. One instanced mesh, a fixed pool, no lights.

import * as THREE from 'three';

interface Shard {
  life: number;
  age: number;
  height: number;
  width: number;
  delay: number;
}

const VERT = /* glsl */ `
  attribute vec2 iK;   // fresh glow, seed
  uniform float uFogDensity;
  varying vec3 vN;
  varying vec3 vV;
  varying float vY;
  varying vec2 vK;
  varying float vFog;
  void main() {
    vY = position.y;
    vK = iK;
    vec4 mv = modelViewMatrix * instanceMatrix * vec4(position, 1.0);
    vN = normalize(normalMatrix * mat3(instanceMatrix) * normal);
    vV = normalize(-mv.xyz);
    float fd = uFogDensity * length(mv.xyz);
    vFog = 1.0 - exp(-fd * fd);
    gl_Position = projectionMatrix * mv;
  }`;

const FRAG = /* glsl */ `
  uniform vec3 uSunV;
  uniform vec3 uFogColor;
  varying vec3 vN;
  varying vec3 vV;
  varying float vY;
  varying vec2 vK;
  varying float vFog;
  void main() {
    vec3 N = normalize(vN);
    float ndl = dot(N, uSunV) * 0.5 + 0.5;
    float band = smoothstep(0.36, 0.4, ndl) * 0.5 + smoothstep(0.66, 0.7, ndl) * 0.5;
    vec3 deep = vec3(0.10, 0.34, 0.66), mid = vec3(0.36, 0.68, 0.98), lit = vec3(0.86, 0.97, 1.08);
    vec3 col = mix(deep, mid, smoothstep(0.0, 0.5, band));
    col = mix(col, lit, smoothstep(0.5, 1.0, band));
    // Lighter toward the tip, a cold inner glow while fresh, and a hard bright rim.
    col = mix(col * 0.8, col * 1.12, vY);
    float rim = pow(1.0 - max(dot(N, normalize(vV)), 0.0), 3.0);
    col += vec3(0.7, 0.95, 1.2) * step(0.62, rim) * 0.55;
    col += vec3(0.35, 0.8, 1.5) * vK.x * (0.35 + 0.65 * vY);
    col = mix(col, uFogColor, vFog);
    gl_FragColor = vec4(col, 1.0);
  }`;

export class IceShards {
  readonly mesh: THREE.InstancedMesh;
  budget = 1;
  active = 0;
  private shards: Shard[] = [];
  private base: THREE.Matrix4[] = [];
  private cursor = 0;
  private k: THREE.InstancedBufferAttribute;
  private mat: THREE.ShaderMaterial;
  private m = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private s = new THREE.Vector3();
  private p = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private dir = new THREE.Vector3();

  constructor(private cap = 320) {
    // A six-sided crystal: narrow foot, shoulder, long taper to a point.
    const lathe = new THREE.LatheGeometry([new THREE.Vector2(0.3, 0), new THREE.Vector2(0.5, 0.22), new THREE.Vector2(0.38, 0.7), new THREE.Vector2(0.001, 1)], 6);
    const geo = lathe.toNonIndexed();
    geo.computeVertexNormals();
    lathe.dispose();
    this.k = new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('iK', this.k);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uSunV: { value: new THREE.Vector3(0, 1, 0) }, uFogColor: { value: new THREE.Color('#e6dccb') }, uFogDensity: { value: 0.0033 } },
      vertexShader: VERT,
      fragmentShader: FRAG,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.count = cap;
    const zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < cap; i++) {
      this.shards.push({ life: 0, age: 0, height: 0, width: 0, delay: 0 });
      this.base.push(new THREE.Matrix4());
      this.mesh.setMatrixAt(i, zero);
    }
  }

  /** One spike with its foot at `pos`, leaning along `lean` (need not be unit). */
  spawn(pos: THREE.Vector3, lean: THREE.Vector3, height: number, life = 5, delay = 0) {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.cap;
    const s = this.shards[i];
    s.life = life * (0.8 + Math.random() * 0.4);
    s.age = 0;
    s.delay = delay;
    s.height = height;
    s.width = height * (0.2 + Math.random() * 0.12);
    this.dir.copy(lean).normalize();
    this.q.setFromUnitVectors(this.up, this.dir);
    this.q.multiply(new THREE.Quaternion().setFromAxisAngle(this.up, Math.random() * Math.PI));
    this.base[i].compose(pos, this.q, this.s.set(1, 1, 1));
    this.k.setXY(i, 1, Math.random());
  }

  /** A cluster: tall in the middle, shorter and leaning outward at the edge. */
  cluster(pos: THREE.Vector3, count: number, radius: number, height: number, life = 5) {
    const want = count * this.budget;
    const n = Math.floor(want) + (Math.random() < want - Math.floor(want) ? 1 : 0);
    for (let j = 0; j < n; j++) {
      const a = Math.random() * Math.PI * 2, r = Math.sqrt(Math.random()) * radius;
      const k = radius > 0 ? r / radius : 0;
      this.p.set(pos.x + Math.cos(a) * r, pos.y - 0.15, pos.z + Math.sin(a) * r);
      this.dir.set(Math.cos(a) * (0.15 + k * 0.6), 1, Math.sin(a) * (0.15 + k * 0.6));
      this.spawn(this.p, this.dir, height * (1.1 - 0.6 * k) * (0.6 + Math.random() * 0.6), life, Math.random() * 0.12);
    }
  }

  update(dt: number, camera: THREE.Camera, sunDir: THREE.Vector3, fog: THREE.FogExp2 | null) {
    let n = 0;
    for (let i = 0; i < this.cap; i++) {
      const s = this.shards[i];
      if (s.life <= 0) continue;
      if (s.delay > 0) {
        s.delay -= dt;
        continue;
      }
      s.age += dt;
      if (s.age >= s.life) {
        s.life = 0;
        this.m.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.m);
        continue;
      }
      n++;
      // Shoots up past its height and settles; sinks back at the end.
      const g = Math.min(1, s.age / 0.2);
      const rise = g < 1 ? g * (2.2 - 1.2 * g) * (1 + 0.18 * Math.sin(g * Math.PI)) : 1;
      const out = Math.min(1, (s.life - s.age) / 0.7);
      const h = s.height * rise * out;
      const w = s.width * Math.min(1, g * 1.5) * (0.35 + 0.65 * out);
      this.m.copy(this.base[i]).scale(this.s.set(w, h, w));
      this.mesh.setMatrixAt(i, this.m);
      this.k.setX(i, Math.max(0, 1 - s.age / 0.9));
    }
    const was = this.active;
    this.active = n;
    this.mesh.visible = n > 0;
    if (n > 0 || was > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.k.needsUpdate = true;
    }
    const u = this.mat.uniforms;
    u.uSunV.value.copy(sunDir).transformDirection(camera.matrixWorldInverse);
    if (fog) {
      u.uFogColor.value.copy(fog.color);
      u.uFogDensity.value = fog.density;
    }
  }

  clear() {
    this.m.makeScale(0, 0, 0);
    for (let i = 0; i < this.cap; i++) {
      this.shards[i].life = 0;
      this.mesh.setMatrixAt(i, this.m);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.active = 0;
    this.mesh.visible = false;
  }
}

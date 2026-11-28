// Static scenery: painted sky with sun and clouds, warm sun with soft shadows, height fog,
// rolling meadow with instanced wind-blown grass and flowers, leaf-card trees, rocks, a
// river with an animated water shader, distant mountains and floating pollen.
// Everything here is generated in code except the rock texture (Poly Haven, CC0).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FOOTPRINTS } from './village';
import { bakeSurface, LAYER, makeSurfaceMaterial } from './materials';
import { glowTexture } from './effects';
import type { QualitySettings } from './quality';

export const RIVER: [number, number][] = [
  [-110, 16], [-60, 11], [-30, 13], [-8, 11.5], [12, 9], [35, 11], [65, 8], [110, 10],
];
const RIVER_HALF = 2.6;
/** Where the sun is (unit vector toward it): high left, a little behind the camera. */
export const SUN_DIR = new THREE.Vector3(-0.7, 0.58, 0.41).normalize();
const CAMERA_XZ = new THREE.Vector2(0, 24);

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}
export function riverDistance(x: number, z: number) {
  let d = Infinity;
  for (let i = 0; i < RIVER.length - 1; i++) d = Math.min(d, segDist(x, z, RIVER[i][0], RIVER[i][1], RIVER[i + 1][0], RIVER[i + 1][1]));
  return d;
}

function hash(x: number, z: number) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function groundHeight(x: number, z: number) {
  const r = Math.hypot(x * 0.8, z + 8);
  let h = smooth(42, 90, r) * (6 + noise(x * 0.04, z * 0.04) * 14);
  h += (noise(x * 0.12, z * 0.12) - 0.5) * 0.25 * smooth(6, 30, r);
  const rd = riverDistance(x, z);
  h -= (1 - smooth(RIVER_HALF - 0.6, RIVER_HALF + 2.2, rd)) * 0.75;
  return h;
}

function blocked(x: number, z: number, pad = 0) {
  if (riverDistance(x, z) < RIVER_HALF + 0.8 + pad) return true;
  for (const [fx, fz, fr] of FOOTPRINTS) if (Math.hypot(x - fx, z - fz) < fr + pad) return true;
  return false;
}

export interface Environment {
  sun: THREE.DirectionalLight;
  update(t: number, camera: THREE.Camera): void;
  setQuality(s: QualitySettings): void;
  /** Grass blades currently drawn (for tests and the HUD). */
  grassCount(): number;
}

// ------------------------------------------------------------------ shared GLSL

const NOISE_GLSL = /* glsl */ `
  float wHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  float wNoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(wHash(i), wHash(i + vec2(1, 0)), u.x), mix(wHash(i + vec2(0, 1)), wHash(i + vec2(1, 1)), u.x), u.y);
  }
  float wFbm(vec2 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 5; i++) { s += a * wNoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
    return s;
  }
  float wFbm3(vec2 p) {
    float s = 0.0, a = 0.5;
    for (int i = 0; i < 3; i++) { s += a * wNoise(p); p = p * 2.07 + 11.3; a *= 0.5; }
    return s;
  }`;

/** Wind uniforms shared by grass, flowers and trees. */
const wind = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector2(0.85, 0.5).normalize() },
  uCamPos: { value: new THREE.Vector3() },
  uSunV: { value: new THREE.Vector3() },
  uFade: { value: new THREE.Vector2(62, 92) },
};

export function buildEnvironment(scene: THREE.Scene): Environment {
  const zenith = new THREE.Color('#3b78cf');
  const horizon = new THREE.Color('#f1dcc1');
  const fogColor = new THREE.Color('#e6dccb');
  const sunColor = new THREE.Color('#ffd7a8');
  scene.fog = new THREE.FogExp2(fogColor, 0.0046);
  scene.background = horizon;

  // ---------------------------------------------------------------- sky dome
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(450, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        zenith: { value: zenith },
        horizon: { value: horizon },
        sunColor: { value: sunColor },
        sunDir: { value: SUN_DIR },
        uTime: wind.uTime,
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 zenith, horizon, sunColor, sunDir;
        uniform float uTime;
        varying vec3 vDir;
        ${NOISE_GLSL}
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          vec3 col = mix(horizon, zenith, pow(smoothstep(-0.03, 0.55, h), 0.75));
          col = mix(col, horizon * 0.85, smoothstep(0.0, -0.25, h));
          float sd = max(dot(d, sunDir), 0.0);
          col += sunColor * (pow(sd, 6.0) * 0.28 + pow(sd, 48.0) * 0.5) ;
          col += sunColor * pow(sd, 3.0) * 0.22 * (1.0 - smoothstep(0.0, 0.35, h));
          col += sunColor * smoothstep(0.99955, 0.9998, sd) * 30.0; // sun disc, blooms
          // Painted clouds: two fbm layers projected on a dome, lit from the sun side.
          if (h > 0.0) {
            vec2 uv = d.xz / (h + 0.12) * 0.75 + vec2(uTime * 0.004, uTime * 0.0015);
            float n = wFbm(uv * 1.4);
            float cov = smoothstep(0.5, 0.78, n) * smoothstep(0.02, 0.22, h);
            float n2 = wFbm(uv * 1.4 + sunDir.xz * 0.09);
            float lit = clamp((n - n2) * 5.0 + 0.55, 0.0, 1.0);
            vec3 shadowCol = mix(zenith, horizon, 0.55) * 0.85 + vec3(0.08, 0.06, 0.1);
            vec3 cloud = mix(shadowCol, vec3(1.25, 1.17, 1.06), lit);
            cloud += sunColor * pow(sd, 5.0) * 0.8 * (1.0 - cov);
            col = mix(col, cloud, cov * 0.95);
          }
          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // ---------------------------------------------------------------- lights
  const hemi = new THREE.HemisphereLight('#bcd6ff', '#5d7438', 1.05);
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(sunColor, 3.3);
  const target = new THREE.Vector3(0, 0, -11);
  sun.position.copy(SUN_DIR).multiplyScalar(90).add(target);
  sun.target.position.copy(target);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  // Tight box around the village; grass does not cast, so the foreground needs no shadow.
  sc.left = -31; sc.right = 31; sc.top = 26; sc.bottom = -24; sc.near = 40; sc.far = 150;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.035;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  // ---------------------------------------------------------------- ground
  const size = 460;
  const seg = 200;
  const gGeo = new THREE.PlaneGeometry(size, size, seg, seg);
  gGeo.rotateX(-Math.PI / 2);
  const gp = gGeo.getAttribute('position') as THREE.BufferAttribute;
  const gc = new Float32Array(gp.count * 3);
  const grassA = new THREE.Color('#4d7d2a');
  const grassB = new THREE.Color('#6a9634');
  const dry = new THREE.Color('#9a9a4a');
  const sand = new THREE.Color('#c8b383');
  const dirt = new THREE.Color('#8b7353');
  const hill = new THREE.Color('#6f8f45');
  const col = new THREE.Color();
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i), z = gp.getZ(i);
    const h = groundHeight(x, z);
    gp.setY(i, h);
    col.copy(grassA).lerp(grassB, noise(x * 0.07, z * 0.07));
    col.lerp(dry, smooth(0.62, 0.9, noise(x * 0.025 + 7, z * 0.025)) * 0.45);
    col.lerp(hill, smooth(2, 14, h));
    let foot = 0;
    for (const [fx, fz, fr] of FOOTPRINTS) foot = Math.max(foot, 1 - smooth(fr - 1.5, fr + 1.2, Math.hypot(x - fx, z - fz)));
    col.lerp(dirt, foot * 0.7);
    col.lerp(sand, 1 - smooth(RIVER_HALF, RIVER_HALF + 1.4, riverDistance(x, z)));
    gc.set([col.r, col.g, col.b], i * 3);
  }
  gGeo.setAttribute('color', new THREE.BufferAttribute(gc, 3));
  gGeo.computeVertexNormals();
  const groundMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  groundMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGW;\n${NOISE_GLSL}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        float gn = wFbm3(vGW.xz * 0.9) * 0.6 + wNoise(vGW.xz * 6.0) * 0.4;
        diffuseColor.rgb *= 0.82 + gn * 0.36;`);
  };
  const ground = new THREE.Mesh(gGeo, groundMat);
  ground.receiveShadow = true;
  scene.add(ground);

  // ---------------------------------------------------------------- river
  const water = makeWater(zenith, horizon, sunColor);
  scene.add(water.mesh);

  // ---------------------------------------------------------------- grass + flowers
  const grass = makeGrass();
  scene.add(grass);
  const flowers = makeFlowers();
  scene.add(flowers);

  // ---------------------------------------------------------------- trees and rocks
  const trees = makeTrees();
  for (const t of trees) scene.add(t);
  scene.add(makeRocks());

  // ---------------------------------------------------------------- mountains
  scene.add(makeMountains());

  // ---------------------------------------------------------------- pollen in the light
  const pollen = makePollen();
  scene.add(pollen.points);

  const grassMax = grass.count;
  const flowerMax = flowers.count;
  let grassShare = 1;

  return {
    sun,
    update(t: number, camera: THREE.Camera) {
      wind.uTime.value = t;
      wind.uCamPos.value.copy(camera.position);
      wind.uSunV.value.copy(SUN_DIR).transformDirection(camera.matrixWorldInverse);
      water.uniforms.uTime.value = t;
      pollen.update(t);
    },
    setQuality(s: QualitySettings) {
      grassShare = s.grass;
      grass.count = Math.floor(grassMax * s.grass);
      flowers.count = Math.floor(flowerMax * s.flowers);
      // Fewer blades: fade them out a little closer, so the density reads the same.
      wind.uFade.value.set(s.grass >= 1 ? 62 : s.grass > 0.4 ? 52 : 40, s.grass >= 1 ? 92 : s.grass > 0.4 ? 78 : 62);
      if (sun.shadow.mapSize.x !== s.shadowMap) {
        sun.shadow.mapSize.set(s.shadowMap, s.shadowMap);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      sun.shadow.radius = s.shadowRadius;
      pollen.points.visible = s.particles >= 0.8;
    },
    grassCount: () => Math.floor(grassMax * grassShare),
  };
}

// ------------------------------------------------------------------ grass

function bladeGeometry(segments: number) {
  const pos: number[] = [];
  const t: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const v = i / segments;
    const w = 0.5 * Math.pow(1 - v, 0.85) * 0.07 + (i === segments ? 0 : 0.004);
    const z = v * v * 0.22; // arc forward
    if (i < segments) {
      pos.push(-w, v, z, w, v, z);
      t.push(v, v);
      nrm.push(-0.3, 1, 0.5, 0.3, 1, 0.5);
    } else {
      pos.push(0, v, z);
      t.push(v);
      nrm.push(0, 1, 0.5);
    }
  }
  for (let i = 0; i < segments - 1; i++) {
    const a = i * 2;
    idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
  }
  const last = (segments - 1) * 2;
  idx.push(last, last + 1, last + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(t, 1));
  g.setIndex(idx);
  g.computeBoundingSphere();
  return g;
}

/** Vertex wind + distance fade for instanced foliage (grass and flowers). */
function foliageMaterial(kind: 'grass' | 'flower') {
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.82, metalness: 0, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wind);
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime; uniform vec2 uWind; uniform vec3 uCamPos; uniform vec2 uFade;
        attribute float aT; varying float vT; varying float vGust;
        ${NOISE_GLSL}`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = vec3(position);
        vT = aT; vGust = 0.0;
        #ifdef USE_INSTANCING
          vec3 ip = instanceMatrix[3].xyz;
          float dist = distance(ip.xz, uCamPos.xz);
          transformed *= smoothstep(uFade.y, uFade.x, dist);
          // Rolling gusts (noise that travels with the wind) plus a small flutter.
          float g = wNoise(ip.xz * 0.07 - uWind * uTime * 0.55);
          float flutter = sin(uTime * 3.1 + ip.x * 1.7 + ip.z * 1.3) * 0.18 + sin(uTime * 5.3 + ip.z * 2.1) * 0.07;
          float bend = (g * g * 1.25 + 0.18 + flutter) * aT * aT * 0.42;
          vGust = g;
          vec3 lw = inverse(mat3(instanceMatrix)) * vec3(uWind.x, 0.0, uWind.y) * bend;
          transformed += lw;
          transformed.y -= bend * bend * 0.9 * aT / max(length(instanceMatrix[1].xyz), 0.01);
        #endif`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunV; varying float vT; varying float vGust;`,
      )
      .replace(
        '#include <color_fragment>',
        kind === 'grass'
          ? `#include <color_fragment>
            // Root in shade, tips sunlit and yellower; gusts brighten the field like real grass.
            vec3 tipTint = vec3(1.06, 1.05, 0.8);
            diffuseColor.rgb *= mix(vec3(0.34, 0.42, 0.3), tipTint, smoothstep(0.0, 1.0, vT));
            diffuseColor.rgb *= 0.92 + vGust * 0.22;`
          : `#include <color_fragment>
            diffuseColor.rgb = vT < 0.97 ? vec3(0.2, 0.36, 0.1) * (0.5 + vT * 0.6) : diffuseColor.rgb;`,
      )
      .replace(
        '#include <normal_fragment_begin>',
        `#include <normal_fragment_begin>
        // Soft, mostly-up normals: the field reads as a lit mass rather than flat cards.
        vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
        normal = normalize(mix(normal * (gl_FrontFacing ? 1.0 : -1.0), upV, 0.55));`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // Translucency: tips glow warm when the sun is behind them, plus a little scatter.
        float back = pow(max(dot(-normalize(vViewPosition), uSunV), 0.0), 3.0);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.85, 0.5) * vT * (0.06 + back * 0.9);`,
      );
  };
  m.customProgramCacheKey = () => `foliage-${kind}`;
  return m;
}

function makeGrass() {
  const MAX = 170000;
  const geo = bladeGeometry(4);
  const mesh = new THREE.InstancedMesh(geo, foliageMaterial('grass'), MAX);
  const arr = mesh.instanceMatrix.array as Float32Array;
  const colors = new Float32Array(MAX * 3);
  const tint = new THREE.Color();
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let n = 0;
  let guard = 0;
  while (n < MAX && guard++ < MAX * 4) {
    // Polar around the camera: dense in the foreground, thinner far away. The fan covers
    // the view plus the turn range.
    const r = 1.4 + 108 * Math.pow(rnd(), 1.9);
    const th = (rnd() * 2 - 1) * 1.75;
    const x = CAMERA_XZ.x + Math.sin(th) * r;
    const z = CAMERA_XZ.y - Math.cos(th) * r;
    if (blocked(x, z, -0.4)) continue;
    const y = groundHeight(x, z) - 0.03;
    const a = rnd() * Math.PI * 2;
    // Far blades are wider and a bit taller so the field stays full with fewer of them.
    const far = 1 + Math.min(r, 70) / 28;
    let h = 0.38 + rnd() * 0.5;
    if (r < 4.5) h *= 0.55 + r * 0.1;
    if (rnd() < 0.06) h *= 1.6; // a few tall stalks break up the silhouette
    const w = (0.8 + rnd() * 0.6) * far;
    const c = Math.cos(a), s = Math.sin(a);
    const o = n * 16;
    arr[o] = c * w; arr[o + 1] = 0; arr[o + 2] = -s * w; arr[o + 3] = 0;
    arr[o + 4] = 0; arr[o + 5] = h; arr[o + 6] = 0; arr[o + 7] = 0;
    arr[o + 8] = s * w; arr[o + 9] = 0; arr[o + 10] = c * w; arr[o + 11] = 0;
    arr[o + 12] = x; arr[o + 13] = y; arr[o + 14] = z; arr[o + 15] = 1;
    // Colour: patches from world noise, per-blade jitter.
    const patch = noise(x * 0.09 + 3, z * 0.09);
    tint.setHSL(0.21 + patch * 0.07 + (rnd() - 0.5) * 0.03, 0.55 + rnd() * 0.15, 0.36 + rnd() * 0.12 + (patch - 0.5) * 0.08);
    colors.set([tint.r, tint.g, tint.b], n * 3);
    n++;
  }
  mesh.count = n;
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.userData.noAO = true; // AO would re-render 170k blades for little gain
  return mesh;
}

function flowerGeometry() {
  // Stem (two crossed thin quads) and a five-petal head; aT = 1 marks petals.
  const parts: THREE.BufferGeometry[] = [];
  const stemH = 0.42;
  for (const r of [0, Math.PI / 2]) {
    const q = new THREE.PlaneGeometry(0.018, stemH, 1, 3);
    q.translate(0, stemH / 2, 0);
    q.rotateY(r);
    const p = q.getAttribute('position');
    q.setAttribute('aT', new THREE.Float32BufferAttribute(Array.from({ length: p.count }, (_, i) => Math.min(0.9, p.getY(i) / stemH)), 1));
    q.deleteAttribute('uv');
    parts.push(q);
  }
  const head = new THREE.CircleGeometry(0.075, 10);
  const hp = head.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < hp.count; i++) {
    const x = hp.getX(i), y = hp.getY(i);
    const a = Math.atan2(y, x);
    const k = 0.6 + 0.4 * Math.abs(Math.cos(a * 2.5)); // petal lobes
    hp.setXY(i, x * k, y * k);
  }
  head.rotateX(-Math.PI / 2 + 0.35);
  head.translate(0, stemH, 0.02);
  head.setAttribute('aT', new THREE.Float32BufferAttribute(new Array(hp.count).fill(1), 1));
  head.deleteAttribute('uv');
  parts.push(head);
  return mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
}

function makeFlowers() {
  const MAX = 6000;
  const mesh = new THREE.InstancedMesh(flowerGeometry(), foliageMaterial('flower'), MAX);
  const palette = ['#ffffff', '#ffe066', '#ff9fc4', '#b892ff', '#ff7b5c', '#fff4d6', '#8fc8ff'].map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let n = 0;
  let guard = 0;
  while (n < MAX && guard++ < 20000) {
    const r = 6 + 58 * Math.pow(rnd(), 1.15);
    const th = (rnd() * 2 - 1) * 1.7;
    const cx = Math.sin(th) * r, cz = CAMERA_XZ.y - Math.cos(th) * r;
    const color = palette[Math.floor(rnd() * palette.length)];
    const cluster = 6 + Math.floor(rnd() * 14);
    for (let i = 0; i < cluster && n < MAX; i++) {
      const x = cx + (rnd() - 0.5) * 3.5;
      const z = cz + (rnd() - 0.5) * 3.5;
      if (blocked(x, z) || z > 22.5) continue;
      const k = (0.7 + rnd() * 0.6) * (1 + r / 45);
      m.compose(p.set(x, groundHeight(x, z) - 0.02, z), q.setFromAxisAngle(up, rnd() * 6.28), s.set(k, k * (0.8 + rnd() * 0.5), k));
      mesh.setMatrixAt(n, m);
      mesh.setColorAt(n, color);
      n++;
    }
  }
  mesh.count = n;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.userData.noAO = true;
  return mesh;
}

// ------------------------------------------------------------------ trees

function leafTexture(kind: 'broad' | 'needle') {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const g = c.getContext('2d')!;
  let seed = kind === 'broad' ? 11 : 29;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < (kind === 'broad' ? 46 : 70); i++) {
    const x = 30 + rnd() * 196, y = 30 + rnd() * 196;
    const dx = x - 128, dy = y - 128;
    if (dx * dx + dy * dy > 112 * 112) continue;
    g.save();
    g.translate(x, y);
    g.rotate(rnd() * Math.PI * 2);
    const l = 0.72 + rnd() * 0.5;
    g.fillStyle = `rgb(${Math.round(150 * l)},${Math.round(205 * l)},${Math.round(110 * l)})`;
    g.beginPath();
    if (kind === 'broad') g.ellipse(0, 0, 9 + rnd() * 6, 20 + rnd() * 8, 0, 0, Math.PI * 2);
    else g.ellipse(0, 0, 2.2, 22 + rnd() * 10, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(40,70,30,0.35)';
    g.lineWidth = 1.2;
    g.stroke();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

interface TreeKind {
  trunk: THREE.BufferGeometry;
  leaves: THREE.BufferGeometry;
}

function buildTree(kind: 'oak' | 'birch' | 'pine', seed: number): TreeKind {
  let s = seed;
  const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const bark = new THREE.Color(kind === 'birch' ? '#d9d2c3' : '#6b4a31');
  const trunkParts: THREE.BufferGeometry[] = [];
  const height = kind === 'pine' ? 6.8 : kind === 'birch' ? 6.2 : 4.6;
  const trunk = new THREE.CylinderGeometry(kind === 'pine' ? 0.14 : 0.17, kind === 'pine' ? 0.3 : 0.34, height, 7, 4);
  trunk.translate(0, height / 2, 0);
  const tp = trunk.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < tp.count; i++) {
    const y = tp.getY(i);
    tp.setX(i, tp.getX(i) + Math.sin(y * 0.9 + seed) * 0.08 * (y / height));
  }
  trunkParts.push(trunk);
  if (kind !== 'pine') {
    for (let b = 0; b < 4; b++) {
      const len = 1.2 + rnd();
      const br = new THREE.CylinderGeometry(0.05, 0.1, len, 5);
      br.translate(0, len / 2, 0);
      br.rotateZ(0.7 + rnd() * 0.4);
      br.rotateY(rnd() * Math.PI * 2);
      br.translate(0, height * (0.55 + rnd() * 0.25), 0);
      trunkParts.push(br);
    }
  }
  const tg = mergeGeometries(trunkParts.map((g) => {
    g.deleteAttribute('uv');
    return g.index ? g.toNonIndexed() : g;
  }));
  const tc = new Float32Array(tg.getAttribute('position').count * 3);
  for (let i = 0; i < tc.length; i += 3) tc.set([bark.r, bark.g, bark.b], i);
  tg.setAttribute('color', new THREE.BufferAttribute(tc, 3));
  tg.computeVertexNormals();

  // Leaf clusters: cards around cluster centres, normals pointing out of the canopy so
  // the crown shades like one soft volume.
  const clusters: [THREE.Vector3, number][] = [];
  if (kind === 'oak') {
    clusters.push([new THREE.Vector3(0, height + 0.6, 0), 1.9]);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + rnd();
      clusters.push([new THREE.Vector3(Math.cos(a) * 1.5, height - 0.2 + rnd() * 1.4, Math.sin(a) * 1.5), 1.2 + rnd() * 0.5]);
    }
  } else if (kind === 'birch') {
    for (let i = 0; i < 7; i++) {
      const a = rnd() * Math.PI * 2;
      clusters.push([new THREE.Vector3(Math.cos(a) * 0.8, height * 0.55 + i * 0.5, Math.sin(a) * 0.8), 0.9 + rnd() * 0.4]);
    }
  } else {
    for (let i = 0; i < 7; i++) {
      const y = 1.6 + i * 0.85;
      const r = 2.1 * (1 - i / 7.5);
      for (let k = 0; k < 4; k++) {
        const a = (k / 4) * Math.PI * 2 + i;
        clusters.push([new THREE.Vector3(Math.cos(a) * r * 0.55, y, Math.sin(a) * r * 0.55), r * 0.55 + 0.25]);
      }
    }
    clusters.push([new THREE.Vector3(0, height + 0.3, 0), 0.5]);
  }
  const canopy = clusters.reduce((acc, [c]) => acc.add(c), new THREE.Vector3()).divideScalar(clusters.length);
  const pos: number[] = [];
  const nrm: number[] = [];
  const uv: number[] = [];
  const colr: number[] = [];
  const cardColor = new THREE.Color();
  for (const [c, r] of clusters) {
    const cards = Math.round(10 + r * 9);
    for (let k = 0; k < cards; k++) {
      const dir = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
      const center = c.clone().addScaledVector(dir, r * Math.cbrt(rnd()) * 0.85);
      const sz = (kind === 'pine' ? 1.0 : 1.25) * (0.75 + rnd() * 0.5);
      const qn = new THREE.Quaternion().setFromEuler(new THREE.Euler(rnd() * 6.28, rnd() * 6.28, rnd() * 6.28));
      const ax = new THREE.Vector3(1, 0, 0).applyQuaternion(qn).multiplyScalar(sz / 2);
      const ay = new THREE.Vector3(0, 1, 0).applyQuaternion(qn).multiplyScalar(sz / 2);
      const corners = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];
      const shade = 0.7 + 0.3 * Math.max(0, (center.y - canopy.y) / 2.5 + 0.5) + (rnd() - 0.5) * 0.15;
      cardColor.setHSL(kind === 'pine' ? 0.36 : kind === 'birch' ? 0.22 : 0.27, kind === 'pine' ? 0.45 : 0.55, 0.42 * shade);
      for (const [u, v] of corners) {
        const p = center.clone().addScaledVector(ax, u).addScaledVector(ay, v);
        pos.push(p.x, p.y, p.z);
        const n = p.clone().sub(canopy).normalize().lerp(new THREE.Vector3(0, 1, 0), 0.2).normalize();
        nrm.push(n.x, n.y, n.z);
        uv.push((u + 1) / 2, (v + 1) / 2);
        colr.push(cardColor.r, cardColor.g, cardColor.b);
      }
    }
  }
  const lg = new THREE.BufferGeometry();
  lg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  lg.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  lg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  lg.setAttribute('color', new THREE.Float32BufferAttribute(colr, 3));
  return { trunk: tg, leaves: lg };
}

function treeWind(m: THREE.MeshStandardMaterial, leaves: boolean) {
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wind);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime; uniform vec2 uWind;')
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = vec3(position);
        #ifdef USE_INSTANCING
          vec3 ip = instanceMatrix[3].xyz;
          float sway = (sin(uTime * 1.1 + ip.x * 0.37) * 0.6 + sin(uTime * 1.9 + ip.z * 0.5) * 0.4) * 0.012 * position.y * position.y;
          transformed.xz += uWind * sway;
          ${leaves ? 'transformed += normal * sin(uTime * 4.0 + dot(position, vec3(3.1, 2.3, 1.7))) * 0.035;' : ''}
        #endif`,
      );
    if (leaves) {
      sh.fragmentShader = sh.fragmentShader.replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        totalEmissiveRadiance += diffuseColor.rgb * 0.08;`,
      );
    }
  };
  m.customProgramCacheKey = () => (leaves ? 'tree-leaves' : 'tree-trunk');
}

function makeTrees(): THREE.Object3D[] {
  const kinds = (['oak', 'birch', 'pine'] as const).map((k, i) => buildTree(k, 101 + i * 37));
  const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  treeWind(trunkMat, false);
  const leafMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: leafTexture('broad'), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75 });
  treeWind(leafMat, true);
  const pineMat = leafMat.clone();
  pineMat.map = leafTexture('needle');
  treeWind(pineMat, true);
  pineMat.customProgramCacheKey = () => 'tree-leaves';

  const spots: [number, number, number, number][] = [];
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let tries = 0;
  while (spots.length < 90 && tries++ < 6000) {
    const x = (rnd() * 2 - 1) * 85;
    const z = 20 - rnd() * 90;
    // Keep the view to the village open: no trees in a wedge in front of the camera.
    const inView = Math.abs(x) < 26 && z > -27 && z < 22;
    if (inView && (Math.abs(x) < 14 || rnd() > 0.1)) continue;
    if (blocked(x, z, 2.4)) continue;
    if (spots.some(([sx, sz]) => Math.hypot(sx - x, sz - z) < 3.4)) continue;
    if (Math.hypot(x, z - 24) < 10) continue;
    spots.push([x, z, 0.85 + rnd() * 0.6, Math.floor(rnd() * 3)]);
  }
  const out: THREE.Object3D[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  kinds.forEach((k, ki) => {
    const mine = spots.filter((sp) => sp[3] === ki);
    const trunks = new THREE.InstancedMesh(k.trunk, trunkMat, mine.length);
    const leaves = new THREE.InstancedMesh(k.leaves, ki === 2 ? pineMat : leafMat, mine.length);
    mine.forEach(([x, z, sc], i) => {
      m.compose(p.set(x, groundHeight(x, z) - 0.15, z), q.setFromAxisAngle(up, rnd() * 6.28), s.setScalar(sc));
      trunks.setMatrixAt(i, m);
      leaves.setMatrixAt(i, m);
    });
    for (const t of [trunks, leaves]) {
      t.castShadow = true;
      t.receiveShadow = true;
      t.frustumCulled = false;
      out.push(t);
    }
  });
  return out;
}

// ------------------------------------------------------------------ rocks

function makeRocks() {
  const geos: THREE.BufferGeometry[] = [];
  let seed = 41;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const spots: [number, number, number][] = [];
  // Along the river banks, plus a few boulders in the meadow.
  for (let i = 0; i < 40; i++) {
    const t = rnd();
    const seg = Math.floor(t * (RIVER.length - 1));
    const f = t * (RIVER.length - 1) - seg;
    const [ax, az] = RIVER[seg];
    const [bx, bz] = RIVER[seg + 1];
    const x = ax + (bx - ax) * f;
    const z = az + (bz - az) * f + (rnd() < 0.5 ? -1 : 1) * (RIVER_HALF + 0.3 + rnd() * 1.2);
    if (Math.abs(x) > 60) continue;
    spots.push([x, z, 0.25 + rnd() * 0.45]);
  }
  for (let i = 0; i < 26; i++) {
    const x = (rnd() * 2 - 1) * 55;
    const z = 20 - rnd() * 60;
    if (blocked(x, z, 1)) continue;
    spots.push([x, z, 0.4 + rnd() * 1.1]);
  }
  const grey = new THREE.Color('#b9b5aa');
  for (const [x, z, r] of spots) {
    const g = new THREE.IcosahedronGeometry(1, 1);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    const k = rnd() * 10;
    for (let i = 0; i < gp.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(gp, i);
      const d = 0.75 + noise(v.x * 1.7 + k, v.z * 1.7 + v.y) * 0.5;
      v.multiplyScalar(d);
      gp.setXYZ(i, v.x * 1.25, v.y * 0.62, v.z);
    }
    g.rotateY(rnd() * 6.28);
    g.scale(r, r, r);
    g.translate(x, groundHeight(x, z) + r * 0.12, z);
    const ng = g.index ? g.toNonIndexed() : g;
    ng.computeVertexNormals();
    ng.deleteAttribute('uv');
    const c = grey.clone().offsetHSL(0, 0, (rnd() - 0.5) * 0.12);
    bakeSurface(ng, new THREE.Matrix4(), () => ({ layer: LAYER.moss, color: c }));
    geos.push(ng);
  }
  const mesh = new THREE.Mesh(mergeGeometries(geos), makeSurfaceMaterial(false));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

// ------------------------------------------------------------------ mountains

function makeMountains() {
  const geos: THREE.BufferGeometry[] = [];
  let seed = 17;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const rock = new THREE.Color('#4f5d7a');
  const rock2 = new THREE.Color('#6c7388');
  const snow = new THREE.Color('#f3f5fa');
  for (let i = 0; i < 30; i++) {
    const a = (i / 30) * Math.PI * 2 + rnd() * 0.2;
    if (Math.sin(a) > 0.55) continue; // nothing directly behind the camera
    const r = 200 + rnd() * 50;
    const h = 40 + rnd() * 55;
    const g = new THREE.ConeGeometry(30 + rnd() * 28, h, 28, 10);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    const k = rnd() * 50;
    const cols = new Float32Array(gp.count * 3);
    const c = new THREE.Color();
    for (let j = 0; j < gp.count; j++) {
      const v = new THREE.Vector3().fromBufferAttribute(gp, j);
      const t = (v.y + h / 2) / h;
      const ang = Math.atan2(v.z, v.x);
      const ridge = 0.7 + noise(Math.cos(ang) * 3 + k, Math.sin(ang) * 3 + t * 4) * 0.6;
      v.x *= ridge;
      v.z *= ridge;
      v.y += (noise(v.x * 0.08 + k, v.z * 0.08) - 0.5) * h * 0.12 * (1 - t);
      gp.setXYZ(j, v.x, v.y, v.z);
      c.copy(rock).lerp(rock2, noise(v.x * 0.1, v.y * 0.1));
      const snowLine = 0.68 + (noise(ang * 4 + k, 1) - 0.5) * 0.18;
      c.lerp(snow, smooth(snowLine, snowLine + 0.06, t));
      cols.set([c.r, c.g, c.b], j * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.deleteAttribute('uv');
    g.translate(Math.cos(a) * r, h / 2 - 3, Math.sin(a) * r - 10);
    g.computeVertexNormals();
    geos.push(g);
  }
  return new THREE.Mesh(mergeGeometries(geos), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true }));
}

// ------------------------------------------------------------------ water

function makeWater(zenith: THREE.Color, horizon: THREE.Color, sunColor: THREE.Color) {
  const curve = new THREE.CatmullRomCurve3(RIVER.map(([x, z]) => new THREE.Vector3(x, -0.26, z)));
  const steps = 260;
  const across = 6;
  const rPos: number[] = [];
  const rUv: number[] = [];
  const idx: number[] = [];
  const len = curve.getLength();
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize().multiplyScalar(RIVER_HALF + 0.55);
    for (let j = 0; j <= across; j++) {
      const v = j / across;
      rPos.push(p.x + side.x * (v * 2 - 1), p.y, p.z + side.z * (v * 2 - 1));
      rUv.push(t * len, v);
    }
    if (i < steps) {
      for (let j = 0; j < across; j++) {
        const a = i * (across + 1) + j;
        const b = a + across + 1;
        idx.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
  geo.setIndex(idx);
  const uniforms = {
    ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
    uTime: { value: 0 },
    sunDir: { value: SUN_DIR },
    sunColor: { value: sunColor },
    zenith: { value: zenith },
    horizon: { value: horizon },
    deep: { value: new THREE.Color('#1d5f72') },
    shallow: { value: new THREE.Color('#4fa3a0') },
  };
  const mat = new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    transparent: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      varying vec3 vW; varying vec2 vUv2;
      #include <fog_pars_vertex>
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0);
        vW = w.xyz; vUv2 = uv;
        vec4 mvPosition = viewMatrix * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uTime; uniform vec3 sunDir, sunColor, zenith, horizon, deep, shallow;
      varying vec3 vW; varying vec2 vUv2;
      #include <fog_pars_fragment>
      ${NOISE_GLSL}
      float waves(vec2 p) {
        vec2 flow = vec2(uTime * 0.9, 0.0);
        return wFbm3(p * 0.8 - flow) * 0.6 + wFbm3(p * 2.6 - flow * 1.7 + 4.0) * 0.25;
      }
      void main() {
        // Flow runs along the river: use the ribbon's (length, across) coordinates.
        vec2 p = vec2(vUv2.x, vUv2.y * 6.0);
        float e = 0.06;
        float hx = waves(p + vec2(e, 0.0)) - waves(p - vec2(e, 0.0));
        float hz = waves(p + vec2(0.0, e)) - waves(p - vec2(0.0, e));
        vec3 n = normalize(vec3(-hx * 3.2, 1.0, -hz * 3.2));
        vec3 V = normalize(cameraPosition - vW);
        float fres = 0.03 + 0.97 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
        vec3 R = reflect(-V, n);
        vec3 sky = mix(horizon, zenith, smoothstep(0.0, 0.5, R.y));
        float spec = pow(max(dot(R, sunDir), 0.0), 350.0) * 14.0 + pow(max(dot(R, sunDir), 0.0), 40.0) * 0.25;
        float acr = abs(vUv2.y - 0.5) * 2.0;
        vec3 body = mix(deep, shallow, smoothstep(0.2, 1.0, acr));
        body *= 0.55 + 0.45 * max(sunDir.y, 0.0) + (waves(p * 0.7) - 0.4) * 0.25;
        vec3 col = mix(body, sky, fres * 0.85) + sunColor * spec;
        // Shoreline foam: broken bands near both banks.
        float fn = wFbm3(vec2(vUv2.x * 1.4 - uTime * 0.7, vUv2.y * 8.0));
        float foam = smoothstep(0.7, 0.95, acr + (fn - 0.5) * 0.35) * (0.6 + 0.4 * sin(vUv2.x * 2.0 - uTime * 2.0));
        col = mix(col, vec3(0.95, 0.97, 0.98), clamp(foam, 0.0, 1.0) * 0.8);
        float alpha = mix(0.93, 0.7, smoothstep(0.85, 1.0, acr));
        gl_FragColor = vec4(col, alpha);
        #include <fog_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.renderOrder = 1;
  return { mesh, uniforms };
}

// ------------------------------------------------------------------ pollen

function makePollen() {
  const N = 380;
  const pos = new Float32Array(N * 3);
  const base = new Float32Array(N * 3);
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < N; i++) {
    base.set([(rnd() * 2 - 1) * 26, 0.4 + rnd() * 5, 22 - rnd() * 34], i * 3);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.PointsMaterial({
    map: glowTexture(),
    color: new THREE.Color(1.6, 1.35, 0.9),
    size: 0.07,
    transparent: true,
    opacity: 0.55,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    sizeAttenuation: true,
  });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  return {
    points,
    update(t: number) {
      for (let i = 0; i < N; i++) {
        const k = i * 3;
        pos[k] = base[k] + Math.sin(t * 0.3 + i) * 0.8;
        pos[k + 1] = base[k + 1] + Math.sin(t * 0.5 + i * 1.7) * 0.35;
        pos[k + 2] = base[k + 2] + Math.cos(t * 0.27 + i * 0.7) * 0.8;
      }
      (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    },
  };
}

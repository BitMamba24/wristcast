// The open world's scenery: painted sky with sun and clouds, warm sun whose shadows follow
// the player, height fog, chunked terrain with level of detail, wind-blown grass and
// flowers that follow the camera (and burn, freeze and regrow), forests, rocks, a river
// and a lake, distant mountains and floating pollen.
// Everything here is generated in code except the rock texture (Poly Haven, CC0).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { bakeSurface, LAYER, makeSurfaceMaterial } from './materials';
import { glowTexture } from './effects';
import type { QualitySettings } from './quality';
import { buildWorld, CELL, GRID, HALF, LAKE, lakeDistance, noise, RIVER, RIVER_HALF, riverDistance, SITES, smooth, SPAWN, WATER_LEVEL, WORLD_SIZE, type World } from './world/heightmap';
import { GrassState, STATE_SIZE } from './world/grassState';

/** Where the sun is (unit vector toward it): high left, a little behind the start view. */
export const SUN_DIR = new THREE.Vector3(-0.7, 0.58, 0.41).normalize();

export interface Obstacle {
  x: number;
  y: number;
  z: number;
  r: number;
  h: number;
  kind: 'tree' | 'rock';
}

export interface Environment {
  sun: THREE.DirectionalLight;
  world: World;
  grassState: GrassState;
  /** Tree trunks and big rocks, for physics. */
  obstacles: Obstacle[];
  /** `focus` is where shadows should be sharpest (a point just ahead of the player). */
  update(t: number, dt: number, camera: THREE.Camera, focus: THREE.Vector3): void;
  setQuality(s: QualitySettings): void;
  /** Spell weather: pulls the sky, the fog and the daylight toward `tint` (amount 0..1). */
  setStorm(amount: number, r: number, g: number, b: number): void;
  /** Grass blades currently drawn (for tests and the HUD). */
  grassCount(): number;
  /** Terrain chunks per level of detail right now (for tests). */
  lodCounts(): number[];
  treeCount: number;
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

/** Uniforms shared by the ground, grass, flowers and trees. */
const wind = {
  uTime: { value: 0 },
  uWind: { value: new THREE.Vector2(0.85, 0.5).normalize() },
  uCamPos: { value: new THREE.Vector3() },
  uSunV: { value: new THREE.Vector3() },
  uHeightTex: { value: null as THREE.Texture | null },
  uMaskTex: { value: null as THREE.Texture | null },
  uStateTex: { value: null as THREE.Texture | null },
  /** World xz -> height/mask texture uv: uv = xz * x + y. */
  uGridUv: { value: new THREE.Vector2(1 / (CELL * GRID), (HALF / CELL + 0.5) / GRID) },
  uWorldSize: { value: WORLD_SIZE },
};

const CHUNK = 64;
const CHUNKS = WORLD_SIZE / CHUNK;
const LOD_STEPS = [1, 2, 4];
const TREE_CHUNK = 128;

export function buildEnvironment(scene: THREE.Scene, renderer: THREE.WebGLRenderer): Environment {
  const world = buildWorld();
  const zenith = new THREE.Color('#3b78cf');
  const horizon = new THREE.Color('#f1dcc1');
  const fogColor = new THREE.Color('#e6dccb');
  const sunColor = new THREE.Color('#ffd7a8');
  scene.fog = new THREE.FogExp2(fogColor, 0.0033);
  scene.background = horizon;

  // ---------------------------------------------------------------- data textures
  const floatLinear = renderer.extensions.has('OES_texture_float_linear');
  const heightData = floatLinear ? world.heights : new Uint16Array(world.heights.length).map((_, i) => THREE.DataUtils.toHalfFloat(world.heights[i]));
  const heightTex = new THREE.DataTexture(heightData, GRID, GRID, THREE.RedFormat, floatLinear ? THREE.FloatType : THREE.HalfFloatType);
  heightTex.magFilter = heightTex.minFilter = THREE.LinearFilter;
  heightTex.needsUpdate = true;
  const maskData = new Uint8Array(GRID * GRID * 4);
  for (let i = 0; i < GRID * GRID; i++) maskData.set([world.grass[i] * 255, world.path[i] * 255, world.forest[i] * 255, world.shore[i] * 255], i * 4);
  const maskTex = new THREE.DataTexture(maskData, GRID, GRID, THREE.RGBAFormat);
  maskTex.magFilter = maskTex.minFilter = THREE.LinearFilter;
  maskTex.needsUpdate = true;
  const grassState = new GrassState(WORLD_SIZE);
  const stateTex = new THREE.DataTexture(grassState.data, STATE_SIZE, STATE_SIZE, THREE.RGBAFormat);
  stateTex.magFilter = stateTex.minFilter = THREE.LinearFilter;
  stateTex.needsUpdate = true;
  wind.uHeightTex.value = heightTex;
  wind.uMaskTex.value = maskTex;
  wind.uStateTex.value = stateTex;

  // ---------------------------------------------------------------- sky dome
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(900, 48, 24),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: { zenith: { value: zenith }, horizon: { value: horizon }, sunColor: { value: sunColor }, sunDir: { value: SUN_DIR }, uTime: wind.uTime, uStorm: { value: 0 }, uStormTint: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 zenith, horizon, sunColor, sunDir;
        uniform float uTime, uStorm;
        uniform vec3 uStormTint;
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
          // Spell weather: the whole sky sinks toward one brooding colour, clouds and all.
          float lum = dot(min(col, vec3(1.6)), vec3(0.2126, 0.7152, 0.0722));
          col = mix(col, uStormTint * (0.25 + lum * 0.95), uStorm);
          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // ---------------------------------------------------------------- lights
  const hemi = new THREE.HemisphereLight('#bcd6ff', '#5d7438', 1.05);
  const hemiSky = hemi.color.clone();
  const fogBase = fogColor.clone();
  const sunBase = sunColor.clone();
  const stormColor = new THREE.Color();
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(sunColor, 3.3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  // The shadow box follows the player (see update); grass does not cast.
  const SHADOW_HALF = 46;
  sc.left = -SHADOW_HALF; sc.right = SHADOW_HALF; sc.top = SHADOW_HALF; sc.bottom = -SHADOW_HALF; sc.near = 20; sc.far = 260;
  sun.shadow.bias = -0.0004;
  sun.shadow.normalBias = 0.05;
  sun.shadow.radius = 3;
  scene.add(sun, sun.target);

  // ---------------------------------------------------------------- terrain
  const terrain = makeTerrain(world);
  scene.add(terrain.group);

  // ---------------------------------------------------------------- water
  const water = makeWater(zenith, horizon, sunColor);
  scene.add(water.river, water.lake);

  // ---------------------------------------------------------------- grass + flowers
  const near = makeGrass(120000, 48, 1, 7);
  const far = makeGrass(110000, 170, 2.9, 23);
  const flowers = makeFlowers();
  scene.add(near.mesh, far.mesh, flowers.mesh);

  // ---------------------------------------------------------------- trees and rocks
  const obstacles: Obstacle[] = [];
  const trees = makeTrees(world, obstacles);
  scene.add(trees.group);
  scene.add(makeRocks(world, obstacles));
  scene.add(makeMountains(new THREE.Color('#cfd6e6')));

  // ---------------------------------------------------------------- pollen in the light
  const pollen = makePollen();
  scene.add(pollen.points);

  let grassShare = 1;
  const fwd = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  return {
    sun,
    world,
    setStorm(amount: number, r: number, g: number, b: number) {
      const k = THREE.MathUtils.clamp(amount, 0, 1);
      const su = (sky.material as THREE.ShaderMaterial).uniforms;
      su.uStorm.value = k;
      su.uStormTint.value.setRGB(r, g, b);
      stormColor.setRGB(r, g, b);
      (scene.fog as THREE.FogExp2).color.copy(fogBase).lerp(stormColor.clone().multiplyScalar(0.8), k * 0.8);
      sun.color.copy(sunBase).lerp(stormColor, k * 0.55);
      sun.intensity = 3.3 * (1 - 0.42 * k);
      hemi.color.copy(hemiSky).lerp(stormColor, k * 0.6);
      hemi.intensity = 1.05 * (1 - 0.25 * k);
    },
    grassState,
    obstacles,
    treeCount: trees.count,
    update(t: number, dt: number, camera: THREE.Camera, focus: THREE.Vector3) {
      wind.uTime.value = t;
      wind.uCamPos.value.copy(camera.position);
      wind.uSunV.value.copy(SUN_DIR).transformDirection(camera.matrixWorldInverse);
      water.uniforms.uTime.value = t;
      sky.position.copy(camera.position);
      // Grass tiles sit ahead of the camera: blades behind the player are wasted.
      camera.getWorldDirection(fwd);
      fwd.y = 0;
      if (fwd.lengthSq() > 1e-4) fwd.normalize();
      for (const g of [near, far, flowers]) g.center.value.set(camera.position.x + fwd.x * g.tile * 0.3, camera.position.z + fwd.z * g.tile * 0.3);
      pollen.update(t, camera.position);
      grassState.update(dt);
      if (grassState.dirty) {
        grassState.dirty = false;
        stateTex.needsUpdate = true;
      }
      // Shadows: snap the box to a coarse grid so it moves in steps, not every frame.
      tmp.set(Math.round(focus.x / 4) * 4, Math.round(focus.y / 4) * 4, Math.round(focus.z / 4) * 4);
      if (!tmp.equals(sun.target.position) || sun.position.lengthSq() === 0) {
        sun.target.position.copy(tmp);
        sun.position.copy(SUN_DIR).multiplyScalar(130).add(tmp);
        sun.target.updateMatrixWorld();
      }
      terrain.update(camera.position);
      trees.update(camera.position);
    },
    setQuality(s: QualitySettings) {
      grassShare = s.grass;
      near.mesh.count = Math.floor(near.max * s.grass);
      far.mesh.count = Math.floor(far.max * s.grass);
      flowers.mesh.count = Math.floor(flowers.max * s.flowers);
      // Fewer blades: fade them out a little closer, so the density reads the same.
      const k = s.grass >= 1 ? 1 : s.grass > 0.4 ? 0.88 : 0.72;
      far.fade.value.set(64 * k, 82 * k);
      if (sun.shadow.mapSize.x !== s.shadowMap) {
        sun.shadow.mapSize.set(s.shadowMap, s.shadowMap);
        sun.shadow.map?.dispose();
        sun.shadow.map = null;
      }
      sun.shadow.radius = s.shadowRadius;
      pollen.points.visible = s.particles >= 0.8;
      terrain.lodBias = s.grass >= 1 ? 1 : s.grass > 0.4 ? 0.85 : 0.65;
      trees.lodBias = terrain.lodBias;
    },
    grassCount: () => Math.floor(near.max * grassShare) + Math.floor(far.max * grassShare),
    lodCounts: () => terrain.lodCounts(),
  };
}

// ------------------------------------------------------------------ terrain

function makeTerrain(world: World) {
  const n = GRID;
  // Colour and normal per grid point, shared by every level of detail (so no seams).
  const colors = new Float32Array(n * n * 3);
  const normals = new Float32Array(n * n * 3);
  const grassA = new THREE.Color('#4d7d2a'), grassB = new THREE.Color('#6a9634'), dry = new THREE.Color('#9a9a4a');
  const sand = new THREE.Color('#c8b383'), dirt = new THREE.Color('#8b7353'), hill = new THREE.Color('#6f8f45');
  const forestC = new THREE.Color('#3f5a27'), rock = new THREE.Color('#8a8474'), mud = new THREE.Color('#5d5a48');
  const col = new THREE.Color();
  const H = world.heights;
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix;
      const x = ix * CELL - HALF, z = iz * CELL - HALF;
      const h = H[i];
      const hx = H[iz * n + Math.min(n - 1, ix + 1)] - H[iz * n + Math.max(0, ix - 1)];
      const hz = H[Math.min(n - 1, iz + 1) * n + ix] - H[Math.max(0, iz - 1) * n + ix];
      const l = Math.hypot(hx, 2 * CELL, hz);
      normals.set([-hx / l, (2 * CELL) / l, -hz / l], i * 3);
      col.copy(grassA).lerp(grassB, noise(x * 0.07, z * 0.07));
      col.lerp(dry, smooth(0.62, 0.9, noise(x * 0.025 + 7, z * 0.025)) * 0.45);
      col.lerp(hill, smooth(2, 16, h) * 0.8);
      col.lerp(forestC, world.forest[i] * 0.7);
      col.lerp(rock, smooth(0.86, 0.7, (2 * CELL) / l) * 0.9 + smooth(34, 52, h) * 0.6);
      col.lerp(dirt, world.path[i] * 0.8);
      col.lerp(sand, world.shore[i]);
      col.lerp(mud, smooth(WATER_LEVEL, WATER_LEVEL - 1.2, h) * 0.8);
      colors.set([col.r, col.g, col.b], i * 3);
    }
  }

  const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 1, metalness: 0 });
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wind);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGW;')
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGW; uniform sampler2D uStateTex; uniform float uWorldSize; uniform float uTime;\n${NOISE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float gn = wFbm3(vGW.xz * 0.9) * 0.6 + wNoise(vGW.xz * 6.0) * 0.4;
        diffuseColor.rgb *= 0.82 + gn * 0.36;
        // Spell marks: scorched earth, frost, lush regrowth.
        vec4 gst = texture2D(uStateTex, vGW.xz / uWorldSize + 0.5);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.07, 0.06, 0.055) * (0.6 + gn), gst.r * 0.92);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.9, 1.0) * (0.8 + gn * 0.3), gst.g * 0.75);
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.8, 1.2, 0.65), gst.b * 0.6);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // Embers in fresh burns: crawling orange veins, bright enough to bloom.
        float ember = smoothstep(0.55, 0.8, wNoise(vGW.xz * 2.3 + uTime * 0.15) * (0.6 + 0.4 * wNoise(vGW.xz * 9.0)));
        totalEmissiveRadiance += vec3(1.9, 0.5, 0.07) * gst.a * (ember * 1.2 + 0.06);`,
      );
  };
  material.customProgramCacheKey = () => 'terrain';

  const group = new THREE.Group();
  const SKIRT = 2.5;
  const build = (cx: number, cz: number, step: number) => {
    const cells = CHUNK / CELL; // grid cells per chunk side
    const m = cells / step; // quads per side
    const side = m + 3; // vertices per side, with a skirt ring
    const pos = new Float32Array(side * side * 3);
    const nor = new Float32Array(side * side * 3);
    const colr = new Float32Array(side * side * 3);
    const gx0 = cx * cells, gz0 = cz * cells;
    for (let j = 0; j < side; j++) {
      for (let i = 0; i < side; i++) {
        const qi = Math.min(m, Math.max(0, i - 1)), qj = Math.min(m, Math.max(0, j - 1));
        const skirt = i === 0 || j === 0 || i === side - 1 || j === side - 1;
        const gi = (gz0 + qj * step) * n + gx0 + qi * step;
        const o = (j * side + i) * 3;
        pos[o] = (gx0 + qi * step) * CELL - HALF;
        pos[o + 1] = H[gi] - (skirt ? SKIRT : 0);
        pos[o + 2] = (gz0 + qj * step) * CELL - HALF;
        nor.set(normals.subarray(gi * 3, gi * 3 + 3), o);
        colr.set(colors.subarray(gi * 3, gi * 3 + 3), o);
      }
    }
    const idx = new Uint16Array((side - 1) * (side - 1) * 6);
    let k = 0;
    for (let j = 0; j < side - 1; j++) {
      for (let i = 0; i < side - 1; i++) {
        const a = j * side + i, b = a + 1, c = a + side, d = c + 1;
        idx.set([a, c, b, b, c, d], k);
        k += 6;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.BufferAttribute(colr, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  };
  interface Chunk {
    mesh: THREE.Mesh;
    geos: (THREE.BufferGeometry | null)[];
    cx: number;
    cz: number;
    x: number;
    z: number;
    lod: number;
  }
  const chunks: Chunk[] = [];
  for (let cz = 0; cz < CHUNKS; cz++) {
    for (let cx = 0; cx < CHUNKS; cx++) {
      // The coarsest level always exists; finer ones are built the first time they are needed.
      const geos: (THREE.BufferGeometry | null)[] = [null, null, build(cx, cz, LOD_STEPS[2])];
      const mesh = new THREE.Mesh(geos[2]!, material);
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      group.add(mesh);
      chunks.push({ mesh, geos, cx, cz, x: (cx + 0.5) * CHUNK - HALF, z: (cz + 0.5) * CHUNK - HALF, lod: 2 });
    }
  }
  const api = {
    group,
    lodBias: 1,
    update(cam: THREE.Vector3) {
      let built = 0;
      for (const c of chunks) {
        // Distance to the chunk's edge, not its centre.
        const d = Math.hypot(Math.max(0, Math.abs(cam.x - c.x) - CHUNK / 2), Math.max(0, Math.abs(cam.z - c.z) - CHUNK / 2));
        const want = d < 70 * api.lodBias ? 0 : d < 190 * api.lodBias ? 1 : 2;
        if (want === c.lod) continue;
        if (!c.geos[want]) {
          // Spread geometry builds over frames (a far jump would otherwise hitch).
          if (built >= 2) continue;
          c.geos[want] = build(c.cx, c.cz, LOD_STEPS[want]);
          built++;
        }
        c.lod = want;
        c.mesh.geometry = c.geos[want]!;
      }
    },
    lodCounts() {
      const out = [0, 0, 0];
      for (const c of chunks) out[c.lod]++;
      return out;
    },
  };
  return api;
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

/**
 * Wind-blown instanced foliage that follows the camera. Each instance has a fixed place in
 * a square tile; the vertex shader wraps the tile around a point ahead of the camera, sets
 * the blade on the terrain (height texture), thins it by the grass mask, and applies the
 * spell state (burnt blades shrivel and blacken, frozen ones stiffen and whiten, regrown
 * ones stand taller and greener).
 */
function foliageMaterial(kind: 'grass' | 'flower', tile: number, center: { value: THREE.Vector2 }, fade: { value: THREE.Vector2 }, fadeIn: { value: THREE.Vector2 }) {
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.82, metalness: 0, side: THREE.DoubleSide });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wind, { uCenter: center, uFade: fade, uFadeIn: fadeIn, uTile: { value: tile } });
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime, uTile, uWorldSize; uniform vec2 uWind, uCenter, uFade, uFadeIn, uGridUv; uniform vec3 uCamPos;
        uniform sampler2D uHeightTex, uMaskTex, uStateTex;
        attribute float aT; varying float vT; varying float vGust; varying vec4 vState; varying float vPatch;
        ${NOISE_GLSL}`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = vec3(position);
        vT = aT; vGust = 0.0; vState = vec4(0.0); vPatch = 0.5;
        #ifdef USE_INSTANCING
          vec3 ip = instanceMatrix[3].xyz;
          vec2 wxz = uCenter + mod(ip.xz - uCenter + uTile * 0.5, uTile) - uTile * 0.5;
          vec2 guv = wxz * uGridUv.x + uGridUv.y;
          float gh = texture2D(uHeightTex, guv).r;
          vec4 mk = texture2D(uMaskTex, guv);
          vec4 st = texture2D(uStateTex, wxz / uWorldSize + 0.5);
          vState = st;
          vPatch = wNoise(wxz * 0.09 + 3.0);
          float dist = distance(wxz, uCamPos.xz);
          float keep = smoothstep(uFade.y, uFade.x, dist) * smoothstep(uFadeIn.x, uFadeIn.y, dist);
          keep *= step(wHash(ip.xz * 1.7), mk.r * 1.05 - 0.02);
          ${kind === 'flower' ? 'keep *= smoothstep(0.52, 0.6, wNoise(wxz * 0.045 + 9.0)) * (1.0 - st.r) * (1.0 - st.g * 0.6);' : ''}
          transformed *= keep;
          // Burnt grass shrivels to stubble; regrown grass stands taller.
          transformed.y *= (1.0 - st.r * 0.8) * (1.0 + st.b * 0.65);
          transformed = mat3(instanceMatrix) * transformed;
          // Rolling gusts (noise that travels with the wind) plus a small flutter.
          float g = wNoise(wxz * 0.07 - uWind * uTime * 0.55);
          float flutter = sin(uTime * 3.1 + wxz.x * 1.7 + wxz.y * 1.3) * 0.18 + sin(uTime * 5.3 + wxz.y * 2.1) * 0.07;
          float bend = (g * g * 1.25 + 0.18 + flutter) * aT * aT * 0.42 * (1.0 - st.g * 0.85) * (1.0 - st.r * 0.7) * length(instanceMatrix[1].xyz);
          vGust = g * (1.0 - st.g);
          transformed.xz += uWind * bend;
          transformed.y -= bend * bend * 0.9 * aT;
          transformed += vec3(wxz.x, gh - 0.03, wxz.y);
        #endif`,
      )
      .replace('#include <project_vertex>', 'vec4 mvPosition = viewMatrix * vec4(transformed, 1.0);\ngl_Position = projectionMatrix * mvPosition;')
      .replace('#include <worldpos_vertex>', 'vec4 worldPosition = vec4(transformed, 1.0);');
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunV; uniform float uTime; varying float vT; varying float vGust; varying vec4 vState; varying float vPatch;`,
      )
      .replace(
        '#include <color_fragment>',
        (kind === 'grass'
          ? `#include <color_fragment>
            // Patches of lighter and darker green across the meadow.
            diffuseColor.rgb *= mix(vec3(0.82, 0.9, 0.78), vec3(1.12, 1.08, 0.86), vPatch);
            // Root in shade, tips sunlit and yellower; gusts brighten the field like real grass.
            vec3 tipTint = vec3(1.06, 1.05, 0.8);
            diffuseColor.rgb *= mix(vec3(0.34, 0.42, 0.3), tipTint, smoothstep(0.0, 1.0, vT));
            diffuseColor.rgb *= 0.92 + vGust * 0.22;`
          : `#include <color_fragment>
            diffuseColor.rgb = vT < 0.97 ? vec3(0.2, 0.36, 0.1) * (0.5 + vT * 0.6) : diffuseColor.rgb;`) +
          `
          diffuseColor.rgb *= mix(vec3(1.0), vec3(0.5, 1.22, 0.42), vState.b * 0.85);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.04, 0.035), vState.r * 0.95);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.62, 0.8, 0.95), vec3(0.95, 0.98, 1.0), vT), vState.g * 0.88);`,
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
        totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.85, 0.5) * vT * (0.06 + back * 0.9);
        // Burning stubble glows at the tips while the embers last; frost glints.
        totalEmissiveRadiance += vec3(1.7, 0.45, 0.06) * vState.a * vState.r * (0.25 + 0.75 * vT);
        totalEmissiveRadiance += vec3(0.35, 0.6, 0.9) * vState.g * pow(vT, 3.0) * 0.5;`,
      );
  };
  m.customProgramCacheKey = () => `foliage2-${kind}`;
  return m;
}

function makeGrass(max: number, tile: number, widen: number, seed0: number) {
  const center = { value: new THREE.Vector2() };
  // Near layer: dense, fades out before the tile edge. Far layer: wide blades that fade in
  // where the near layer thins out.
  const isNear = widen === 1;
  const fade = { value: isNear ? new THREE.Vector2(15, 21.5) : new THREE.Vector2(64, 82) };
  const fadeIn = { value: isNear ? new THREE.Vector2(-2, -1) : new THREE.Vector2(11, 20) };
  const mesh = new THREE.InstancedMesh(bladeGeometry(isNear ? 4 : 3), foliageMaterial('grass', tile, center, fade, fadeIn), max);
  const arr = mesh.instanceMatrix.array as Float32Array;
  const colors = new Float32Array(max * 3);
  const tint = new THREE.Color();
  let seed = seed0;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let n = 0; n < max; n++) {
    const x = rnd() * tile, z = rnd() * tile;
    const a = rnd() * Math.PI * 2;
    let h = (0.38 + rnd() * 0.5) * (isNear ? 1 : 1.25);
    if (rnd() < 0.06) h *= 1.6; // a few tall stalks break up the silhouette
    const w = (0.8 + rnd() * 0.6) * widen;
    const c = Math.cos(a), s = Math.sin(a);
    const o = n * 16;
    arr[o] = c * w; arr[o + 1] = 0; arr[o + 2] = -s * w; arr[o + 3] = 0;
    arr[o + 4] = 0; arr[o + 5] = h; arr[o + 6] = 0; arr[o + 7] = 0;
    arr[o + 8] = s * w; arr[o + 9] = 0; arr[o + 10] = c * w; arr[o + 11] = 0;
    arr[o + 12] = x; arr[o + 13] = 0; arr[o + 14] = z; arr[o + 15] = 1;
    tint.setHSL(0.235 + (rnd() - 0.5) * 0.05, 0.55 + rnd() * 0.15, 0.36 + rnd() * 0.12);
    colors.set([tint.r, tint.g, tint.b], n * 3);
  }
  mesh.instanceColor = new THREE.InstancedBufferAttribute(colors, 3);
  mesh.instanceMatrix.needsUpdate = true;
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.userData.noAO = true; // AO would re-render every blade for little gain
  return { mesh, max, tile, center, fade };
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
  const MAX = 9000;
  const tile = 96;
  const center = { value: new THREE.Vector2() };
  const fade = { value: new THREE.Vector2(38, 46) };
  const mesh = new THREE.InstancedMesh(flowerGeometry(), foliageMaterial('flower', tile, center, fade, { value: new THREE.Vector2(2.5, 5) }), MAX);
  const palette = ['#ffffff', '#ffe066', '#ff9fc4', '#b892ff', '#ff7b5c', '#fff4d6', '#8fc8ff'].map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let n = 0;
  while (n < MAX) {
    // Clusters of one colour.
    const cx = rnd() * tile, cz = rnd() * tile;
    const color = palette[Math.floor(rnd() * palette.length)];
    const cluster = 6 + Math.floor(rnd() * 14);
    for (let i = 0; i < cluster && n < MAX; i++) {
      const k = 0.7 + rnd() * 0.5;
      m.compose(p.set((cx + (rnd() - 0.5) * 3.5 + tile) % tile, 0, (cz + (rnd() - 0.5) * 3.5 + tile) % tile), q.setFromAxisAngle(up, rnd() * 6.28), s.set(k, k * (0.8 + rnd() * 0.5), k));
      mesh.setMatrixAt(n, m);
      mesh.setColorAt(n, color);
      n++;
    }
  }
  mesh.frustumCulled = false;
  mesh.receiveShadow = true;
  mesh.userData.noAO = true;
  return { mesh, max: MAX, tile, center, fade };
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

function buildTree(kind: 'oak' | 'birch' | 'pine', seed: number, lod: boolean): TreeKind {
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
    const cards = Math.round((10 + r * 9) * (lod ? 0.3 : 1));
    for (let k = 0; k < cards; k++) {
      const dir = new THREE.Vector3(rnd() * 2 - 1, rnd() * 2 - 1, rnd() * 2 - 1).normalize();
      const center = c.clone().addScaledVector(dir, r * Math.cbrt(rnd()) * 0.85);
      const sz = (kind === 'pine' ? 1.0 : 1.25) * (0.75 + rnd() * 0.5) * (lod ? 1.9 : 1);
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

function blockedForTree(world: World, x: number, z: number) {
  if (riverDistance(x, z) < RIVER_HALF + 3 || lakeDistance(x, z) < 3) return true;
  if (world.sample(world.path, x, z) > 0.15) return true;
  for (const s of SITES) if (Math.hypot(x - s.x, z - s.z) < s.r + 3) return true;
  // Keep the first view (spawn looking at the village) open.
  if (Math.abs(x - SPAWN.x) < 16 && z > -30 && z < SPAWN.z + 12) return true;
  return world.height(x, z) > 40 || Math.max(Math.abs(x), Math.abs(z)) > HALF - 6;
}

function makeTrees(world: World, obstacles: Obstacle[]) {
  const kinds = (['oak', 'birch', 'pine'] as const).map((k, i) => ({ hi: buildTree(k, 101 + i * 37, false), lo: buildTree(k, 101 + i * 37, true) }));
  const trunkMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95 });
  treeWind(trunkMat, false);
  const leafMat = new THREE.MeshStandardMaterial({ vertexColors: true, map: leafTexture('broad'), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.75 });
  treeWind(leafMat, true);
  const pineMat = leafMat.clone();
  pineMat.map = leafTexture('needle');
  treeWind(pineMat, true);
  pineMat.customProgramCacheKey = () => 'tree-leaves';

  // Jittered grid: dense where the forest mask is high, a few lone trees in the meadows.
  let seed = 5;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const spots: { x: number; z: number; y: number; sc: number; kind: number; rot: number }[] = [];
  const STEP = 7.5;
  for (let gz = -HALF + 6; gz < HALF - 6; gz += STEP) {
    for (let gx = -HALF + 6; gx < HALF - 6; gx += STEP) {
      const x = gx + rnd() * STEP * 0.8, z = gz + rnd() * STEP * 0.8;
      const pick = rnd(), sc = 0.85 + rnd() * 0.7, rot = rnd() * 6.28, kr = rnd();
      const f = world.sample(world.forest, x, z);
      if (pick > f * 0.9 + 0.025) continue;
      if (blockedForTree(world, x, z)) continue;
      const y = world.height(x, z);
      // Pines up the hills, birch and oak lower down.
      const kind = y > 16 ? (kr < 0.8 ? 2 : 1) : kr < 0.45 ? 0 : kr < 0.75 ? 1 : 2;
      spots.push({ x, z, y: y - 0.15, sc, kind, rot });
      obstacles.push({ x, y, z, r: 0.3 * sc, h: 5 * sc, kind: 'tree' });
    }
  }
  const group = new THREE.Group();
  interface TreeChunk {
    x: number;
    z: number;
    hi: THREE.Object3D[];
    lo: THREE.Object3D[];
  }
  const chunks: TreeChunk[] = [];
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const per = WORLD_SIZE / TREE_CHUNK;
  for (let cz = 0; cz < per; cz++) {
    for (let cx = 0; cx < per; cx++) {
      const x0 = cx * TREE_CHUNK - HALF, z0 = cz * TREE_CHUNK - HALF;
      const chunk: TreeChunk = { x: x0 + TREE_CHUNK / 2, z: z0 + TREE_CHUNK / 2, hi: [], lo: [] };
      kinds.forEach((k, ki) => {
        const mine = spots.filter((sp) => sp.kind === ki && sp.x >= x0 && sp.x < x0 + TREE_CHUNK && sp.z >= z0 && sp.z < z0 + TREE_CHUNK);
        if (!mine.length) return;
        for (const lod of ['hi', 'lo'] as const) {
          const trunks = new THREE.InstancedMesh(k[lod].trunk, trunkMat, mine.length);
          const leaves = new THREE.InstancedMesh(k[lod].leaves, ki === 2 ? pineMat : leafMat, mine.length);
          mine.forEach((sp, i) => {
            m.compose(p.set(sp.x, sp.y, sp.z), q.setFromAxisAngle(up, sp.rot), s.setScalar(sp.sc));
            trunks.setMatrixAt(i, m);
            leaves.setMatrixAt(i, m);
          });
          for (const t of [trunks, leaves]) {
            t.castShadow = lod === 'hi';
            t.receiveShadow = true;
            t.computeBoundingSphere();
            t.visible = lod === 'lo';
            group.add(t);
            chunk[lod].push(t);
          }
        }
      });
      if (chunk.hi.length) chunks.push(chunk);
    }
  }
  const api = {
    group,
    count: spots.length,
    lodBias: 1,
    update(cam: THREE.Vector3) {
      for (const c of chunks) {
        const d = Math.hypot(Math.max(0, Math.abs(cam.x - c.x) - TREE_CHUNK / 2), Math.max(0, Math.abs(cam.z - c.z) - TREE_CHUNK / 2));
        const hi = d < 90 * api.lodBias;
        const gone = d > 330 * api.lodBias;
        for (const o of c.hi) o.visible = hi;
        for (const o of c.lo) o.visible = !hi && !gone;
      }
    },
  };
  return api;
}

// ------------------------------------------------------------------ rocks

function makeRocks(world: World, obstacles: Obstacle[]) {
  const geos: THREE.BufferGeometry[] = [];
  let seed = 41;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const spots: [number, number, number][] = [];
  // Along the river banks, plus boulders across the meadows and hills.
  for (let i = 0; i < 90; i++) {
    const t = rnd();
    const seg = Math.floor(t * (RIVER.length - 1));
    const f = t * (RIVER.length - 1) - seg;
    const [ax, az] = RIVER[seg];
    const [bx, bz] = RIVER[seg + 1];
    const x = ax + (bx - ax) * f;
    const z = az + (bz - az) * f + (rnd() < 0.5 ? -1 : 1) * (RIVER_HALF + 0.3 + rnd() * 1.2);
    if (Math.abs(x) > HALF - 10) continue;
    spots.push([x, z, 0.25 + rnd() * 0.45]);
  }
  for (let i = 0; i < 420; i++) {
    const x = (rnd() * 2 - 1) * (HALF - 12), z = (rnd() * 2 - 1) * (HALF - 12);
    const r = 0.4 + rnd() * rnd() * 2.2;
    if (blockedForTree(world, x, z)) continue;
    // More stone up in the hills.
    if (rnd() > 0.25 + smooth(4, 24, world.height(x, z)) * 0.75) continue;
    spots.push([x, z, r]);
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
    const y = world.height(x, z);
    g.translate(x, y + r * 0.12, z);
    const ng = g.index ? g.toNonIndexed() : g;
    ng.computeVertexNormals();
    ng.deleteAttribute('uv');
    const c = grey.clone().offsetHSL(0, 0, (rnd() - 0.5) * 0.12);
    bakeSurface(ng, new THREE.Matrix4(), () => ({ layer: LAYER.moss, color: c }));
    geos.push(ng);
    if (r > 0.7) obstacles.push({ x, y: y + r * 0.1, z, r: r * 0.85, h: r * 0.6, kind: 'rock' });
  }
  const mesh = new THREE.Mesh(mergeGeometries(geos), makeSurfaceMaterial(false));
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.frustumCulled = false;
  return mesh;
}

// ------------------------------------------------------------------ mountains

/** A ring of peaks beyond the edge of the world, already tinted by distance haze. */
function makeMountains(haze: THREE.Color) {
  const geos: THREE.BufferGeometry[] = [];
  let seed = 17;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const rock = new THREE.Color('#4f5d7a');
  const rock2 = new THREE.Color('#6c7388');
  const snow = new THREE.Color('#f3f5fa');
  const N = 44;
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2 + rnd() * 0.12;
    const r = 470 + rnd() * 110;
    const h = 95 + rnd() * 130;
    const g = new THREE.ConeGeometry(70 + rnd() * 60, h, 28, 10);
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
      v.y += (noise(v.x * 0.04 + k, v.z * 0.04) - 0.5) * h * 0.12 * (1 - t);
      gp.setXYZ(j, v.x, v.y, v.z);
      c.copy(rock).lerp(rock2, noise(v.x * 0.05, v.y * 0.05));
      const snowLine = 0.62 + (noise(ang * 4 + k, 1) - 0.5) * 0.18;
      c.lerp(snow, smooth(snowLine, snowLine + 0.06, t));
      // Haze: thick at the foot, thinner toward the peaks.
      c.lerp(haze, 0.62 - 0.4 * smooth(0.1, 0.9, t));
      cols.set([c.r, c.g, c.b], j * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.deleteAttribute('uv');
    g.translate(Math.cos(a) * r, h / 2 + 4, Math.sin(a) * r);
    g.computeVertexNormals();
    geos.push(g);
  }
  const mesh = new THREE.Mesh(mergeGeometries(geos), new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, flatShading: true, fog: false }));
  mesh.frustumCulled = false;
  return mesh;
}

// ------------------------------------------------------------------ water

function makeWater(zenith: THREE.Color, horizon: THREE.Color, sunColor: THREE.Color) {
  // River: a ribbon along the course. uv = (metres along, 0..1 across).
  const curve = new THREE.CatmullRomCurve3(RIVER.map(([x, z]) => new THREE.Vector3(x, WATER_LEVEL, z)));
  const steps = 520;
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
  const riverGeo = new THREE.BufferGeometry();
  riverGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  riverGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
  riverGeo.setIndex(idx);
  // Lake: a fan out to the shoreline. uv.y runs 0.5 (middle) to 1 (shore), like half a river.
  const lPos: number[] = [LAKE.x, WATER_LEVEL + 0.02, LAKE.z];
  const lUv: number[] = [0, 0.5];
  const lIdx: number[] = [];
  const SEG = 96, RINGS = 6;
  for (let s = 0; s <= SEG; s++) {
    const a = (s / SEG) * Math.PI * 2;
    // Find the shore along this ray (where lakeDistance crosses +1.5 m).
    let lo = 0, hi = LAKE.r * 1.6;
    for (let k = 0; k < 18; k++) {
      const mid = (lo + hi) / 2;
      if (lakeDistance(LAKE.x + Math.cos(a) * mid, LAKE.z + Math.sin(a) * mid) < 1.5) lo = mid;
      else hi = mid;
    }
    for (let r = 1; r <= RINGS; r++) {
      const f = Math.pow(r / RINGS, 0.7);
      lPos.push(LAKE.x + Math.cos(a) * lo * f, WATER_LEVEL + 0.02, LAKE.z + Math.sin(a) * lo * f);
      lUv.push(a * LAKE.r, 0.5 + 0.5 * f);
    }
    if (s < SEG) {
      const a0 = 1 + s * RINGS, b0 = a0 + RINGS;
      lIdx.push(0, b0, a0);
      for (let r = 0; r < RINGS - 1; r++) lIdx.push(a0 + r, b0 + r, a0 + r + 1, a0 + r + 1, b0 + r, b0 + r + 1);
    }
  }
  const lakeGeo = new THREE.BufferGeometry();
  lakeGeo.setAttribute('position', new THREE.Float32BufferAttribute(lPos, 3));
  lakeGeo.setAttribute('uv', new THREE.Float32BufferAttribute(lUv, 2));
  lakeGeo.setIndex(lIdx);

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
  const mat = (flow: number) =>
    new THREE.ShaderMaterial({
      uniforms: { ...uniforms, uFlow: { value: flow } },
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
        uniform float uTime, uFlow; uniform vec3 sunDir, sunColor, zenith, horizon, deep, shallow;
        varying vec3 vW; varying vec2 vUv2;
        #include <fog_pars_fragment>
        ${NOISE_GLSL}
        float waves(vec2 p) {
          vec2 flow = vec2(uTime * uFlow, uTime * (0.9 - uFlow) * 0.25);
          return wFbm3(p * 0.8 - flow) * 0.6 + wFbm3(p * 2.6 - flow * 1.7 + 4.0) * 0.25;
        }
        void main() {
          // The river flows along the ribbon (length, across); the lake only ripples.
          vec2 p = uFlow > 0.5 ? vec2(vUv2.x, vUv2.y * 6.0) : vW.xz * 0.9;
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
          vec3 body = mix(deep, shallow, smoothstep(uFlow > 0.5 ? 0.2 : 0.55, 1.0, acr));
          body *= 0.55 + 0.45 * max(sunDir.y, 0.0) + (waves(p * 0.7) - 0.4) * 0.25;
          vec3 col = mix(body, sky, fres * 0.85) + sunColor * spec;
          // Shoreline foam: broken bands near the banks.
          float fn = wFbm3(vec2(vUv2.x * 1.4 - uTime * 0.7 * uFlow, vUv2.y * 8.0) + (uFlow > 0.5 ? vec2(0.0) : vW.xz * 0.3));
          float edge = uFlow > 0.5 ? acr : 1.0 - (1.0 - acr) * 9.0;
          float foam = smoothstep(0.7, 0.95, edge + (fn - 0.5) * 0.35) * (0.6 + 0.4 * sin(vUv2.x * 2.0 - uTime * 2.0));
          col = mix(col, vec3(0.95, 0.97, 0.98), clamp(foam, 0.0, 1.0) * 0.8);
          float alpha = mix(0.93, 0.7, smoothstep(0.85, 1.0, edge));
          gl_FragColor = vec4(col, alpha);
          #include <fog_fragment>
        }`,
    });
  const river = new THREE.Mesh(riverGeo, mat(0.9));
  const lake = new THREE.Mesh(lakeGeo, mat(0.1));
  river.renderOrder = 1;
  lake.renderOrder = 2;
  river.frustumCulled = lake.frustumCulled = false;
  return { river, lake, uniforms };
}

// ------------------------------------------------------------------ pollen

function makePollen() {
  const N = 380;
  const BOX = 44;
  const pos = new Float32Array(N * 3);
  const base = new Float32Array(N * 3);
  let seed = 9;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < N; i++) base.set([rnd() * BOX, 0.4 + rnd() * 5, rnd() * BOX], i * 3);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
  const mat = new THREE.PointsMaterial({ map: glowTexture(), color: new THREE.Color(1.6, 1.35, 0.9), size: 0.07, transparent: true, opacity: 0.55, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true });
  const points = new THREE.Points(geo, mat);
  points.frustumCulled = false;
  const wrap = (v: number, c: number) => c + ((((v - c + BOX / 2) % BOX) + BOX) % BOX) - BOX / 2;
  return {
    points,
    /** The motes live in a box that wraps around the camera, so there are always some near. */
    update(t: number, cam: THREE.Vector3) {
      for (let i = 0; i < N; i++) {
        const k = i * 3;
        pos[k] = wrap(base[k] + Math.sin(t * 0.3 + i) * 0.8, cam.x);
        pos[k + 1] = cam.y - 1.6 + base[k + 1] + Math.sin(t * 0.5 + i * 1.7) * 0.35;
        pos[k + 2] = wrap(base[k + 2] + Math.cos(t * 0.27 + i * 0.7) * 0.8, cam.z);
      }
      (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    },
  };
}

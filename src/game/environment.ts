// The open world's scenery: painted sky with sun and clouds, warm sun whose shadows follow
// the player, height fog, chunked terrain with level of detail, wind-blown grass and
// flowers that follow the camera (and burn, freeze and regrow), forests, rocks, a river
// and a lake, distant mountains and floating pollen.
// Everything here is generated in code except the rock texture (Poly Haven, CC0).

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeHills, makeRocks, makeTrees, TREE_KINDS, type Obstacle, type TreeSpot } from './scenery';
import { sharedUniforms } from './materials';
import { glowTexture } from './effects';
import type { QualitySettings } from './quality';
import { buildWorld, CELL, GRID, HALF, LAKE, lakeDistance, noise, RIVER, RIVER_HALF, smooth, WATER_LEVEL, WORLD_SIZE, type World } from './world/heightmap';
import { GrassState, STATE_SIZE } from './world/grassState';
import { ShadeMap, SHADE_SIZE, type ShadeCaster } from './world/shadeMap';
import { cloudAt, SHADE_GLSL, shadeUniforms } from './shade';
import { groundBand } from './toon';
import { SUN_DIR } from './sun';
import { makeCarvings } from './carvings';

export { SUN_DIR };

export type { Obstacle, TreeSpot };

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
  /** 0 draws the normal sun. At 1 the sun is in the caster's hand. */
  setSunTaken(amount: number): void;
  /** Grass blades currently drawn (for tests and the HUD). */
  grassCount(): number;
  /** Terrain chunks per level of detail right now (for tests). */
  lodCounts(): number[];
  treeCount: number;
  /** Every tree and bush: where it is, and whether it still stands. */
  trees: TreeSpot[];
  /** Knocks a tree down (hides it). False when it was already down. */
  fellTree(i: number): boolean;
  /** Stands every tree up again. */
  restoreTrees(): void;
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
  uDaylight: sharedUniforms.uDaylight,
  uHeightTex: { value: null as THREE.Texture | null },
  uMaskTex: { value: null as THREE.Texture | null },
  uStateTex: { value: null as THREE.Texture | null },
  /** World xz -> height/mask texture uv: uv = xz * x + y. */
  uGridUv: { value: new THREE.Vector2(1 / (CELL * GRID), (HALF / CELL + 0.5) / GRID) },
  uWorldSize: { value: WORLD_SIZE },
  ...shadeUniforms,
};

/** Big soft patches across the meadow: dry and yellow here, lush and blue-green there. Needs NOISE_GLSL. */
const MEADOW_GLSL = /* glsl */ `
  vec3 meadowTint(vec2 xz) {
    float n = wNoise(xz * 0.021 + 11.0);
    vec3 tint = mix(vec3(1.0), vec3(1.16, 1.06, 0.72), smoothstep(0.56, 0.86, n));
    return mix(tint, vec3(0.82, 0.96, 0.9), smoothstep(0.44, 0.16, n) * 0.85);
  }`;

/**
 * Light levels: a warm sun, and a cooler, weaker sky light, so what the sun does not reach
 * sits clearly in blue shade (about a third of the sunlit level on flat ground).
 */
const SUN = 2.5;
const HEMI = 1.0;
/** How dark the shadow of a drifting cloud is, and how fast the clouds cross the valley (m/s). */
const CLOUD_SHADE = 0.36;
const CLOUD_SPEED = 3.2;
const CHUNK = 64;
const CHUNKS = WORLD_SIZE / CHUNK;
const LOD_STEPS = [1, 2, 4];

/**
 * The crown of each kind of tree, at scale 1, as the baked shade sees it: radius, height of
 * its middle, half its height, and the radius of the dark patch at the foot. Same order as TREE_KINDS.
 */
const CROWNS = [
  { r: 3.0, h: 5.0, tall: 2.3, foot: 2.4 }, // oak
  { r: 1.8, h: 4.4, tall: 3.2, foot: 1.9 }, // pine
  { r: 2.5, h: 3.8, tall: 1.8, foot: 2.0 }, // blossom
  { r: 1.3, h: 5.4, tall: 2.6, foot: 1.3 }, // birch
  { r: 1.25, h: 0.6, tall: 0.7, foot: 1.6 }, // bush
];

export function buildEnvironment(scene: THREE.Scene, renderer: THREE.WebGLRenderer): Environment {
  const world = buildWorld();
  // A painted summer sky: deep but not electric overhead, pale and hazy at the horizon.
  const zenith = new THREE.Color('#2a6fd0');
  const horizon = new THREE.Color('#b7d9f2');
  const fogColor = new THREE.Color('#bcdaf0');
  const dayZenith = zenith.clone(), dayHorizon = horizon.clone();
  const nightZenith = new THREE.Color('#10142d'), nightHorizon = new THREE.Color('#374267');
  wind.uDaylight.value = 1;
  const sunColor = new THREE.Color('#ffe7c2');
  scene.fog = new THREE.FogExp2(fogColor, 0.0024);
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
      uniforms: { zenith: { value: zenith }, horizon: { value: horizon }, sunColor: { value: sunColor }, sunDir: { value: SUN_DIR }, uTime: wind.uTime, uDaylight: wind.uDaylight, uStorm: { value: 0 }, uStormTint: { value: new THREE.Color(1, 1, 1) } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 zenith, horizon, sunColor, sunDir;
        uniform float uTime, uStorm, uDaylight;
        uniform vec3 uStormTint;
        varying vec3 vDir;
        ${NOISE_GLSL}
        float sunSide;
        // A drawn cumulus bank: rows of round puffs on a flat base, shaded in three flat tones.
        // sp = (azimuth, elevation). Returns (cover, light).
        vec2 cumulus(vec2 sp, float cells, float baseEl, float size, float seed, float drift) {
          if (sp.y < baseEl - size * 0.4 || sp.y > baseEl + size * 1.5) return vec2(0.0);
          float cw = 6.28318 / cells;
          float az = sp.x + drift;
          float fi = az / cw;
          float cover = 0.0, light = 0.0;
          for (int k = -1; k <= 1; k++) {
            float id = floor(fi) + float(k);
            float idw = mod(id, cells);
            if (wHash(vec2(idw, seed)) < 0.22) continue;
            float cx = (id + 0.3 + 0.4 * wHash(vec2(idw, seed + 1.0))) * cw;
            float cy = baseEl + (wHash(vec2(idw, seed + 2.0)) - 0.5) * size * 0.5;
            float sc = size * (0.75 + 0.6 * wHash(vec2(idw, seed + 3.0)));
            vec2 q = vec2((az - cx) * cos(sp.y), sp.y - cy) / sc;
            if (abs(q.x) > 1.5 || q.y > 1.4 || q.y < -0.1) continue;
            float wob = (wNoise(q * 7.0 + idw) - 0.5) * 0.1 + (wNoise(q * 17.0 + idw) - 0.5) * 0.04;
            float cc = 0.0, ll = 0.0;
            for (int j = 0; j < 8; j++) {
              float fj = float(j);
              float mid = 1.0 - abs(fj - 3.5) / 4.2;
              float pr = 0.16 + 0.34 * wHash(vec2(idw + fj * 3.3, seed + 5.0)) * mid + 0.1 * mid;
              vec2 pc = vec2((fj - 3.5) * 0.27 + (wHash(vec2(idw + fj * 7.1, seed + 4.0)) - 0.5) * 0.16, pr * (0.8 + 0.9 * mid * wHash(vec2(idw + fj, seed + 6.0))));
              vec2 e = (q - pc) / pr;
              float a = 1.0 - smoothstep(0.84, 1.0, length(e) + wob);
              if (a > 0.0) {
                float l = e.y * 0.16 + e.x * sunSide * 0.24 + 0.28 + q.y * 0.7;
                ll = mix(ll, max(ll, l), a);
                cc = max(cc, a);
              }
            }
            cc *= smoothstep(-0.05, 0.06, q.y + wob * 0.3);
            if (cc > cover) { cover = cc; light = ll; }
          }
          return vec2(cover, light);
        }
        void paint(inout vec3 col, vec2 c, vec3 tint, float far) {
          if (c.x <= 0.0) return;
          // Three tones: a cool violet-grey underside, a soft middle, warm cream where the sun lands.
          vec3 shade = mix(vec3(0.55, 0.62, 0.82), col, far);
          vec3 mid = mix(vec3(0.8, 0.84, 0.93), col, far * 0.8);
          vec3 lit = mix(vec3(0.98, 0.9, 0.82), col, far * 0.5);
          vec3 cc = mix(shade, mid, smoothstep(0.3, 0.42, c.y));
          cc = mix(cc, lit, smoothstep(0.52, 0.66, c.y));
          col = mix(col, cc * tint, c.x);
        }
        void main() {
          vec3 d = normalize(vDir);
          float h = d.y;
          // A strong, clear blue: deep overhead, pale and bright at the horizon.
          vec3 col = mix(horizon, zenith, pow(smoothstep(-0.02, 0.7, h), 0.55));
          float sd = max(dot(d, sunDir), 0.0);
          // The band of haze that lies on the horizon: paler than the sky, warm on the sun's side.
          float toSun = max(dot(d.xz, sunDir.xz) / max(length(d.xz) * length(sunDir.xz), 1e-4), 0.0);
          toSun *= toSun * toSun;
          toSun *= toSun;
          vec3 haze = mix(horizon, dot(horizon, vec3(0.2126, 0.7152, 0.0722)) * vec3(1.42, 1.16, 0.8), toSun * 0.5 * uDaylight);
          col = mix(col, haze, exp(-max(h, 0.0) * 9.0) * 0.65);
          col = mix(col, horizon * 0.95, smoothstep(0.0, -0.2, h));
          col += uDaylight * sunColor * (pow(sd, 10.0) * 0.08 + pow(sd, 48.0) * 0.4);
          // Hand the bright disc to the moving mesh before it visibly leaves this point.
          float disc = smoothstep(0.90, 1.0, uDaylight);
          col += disc * sunColor * smoothstep(0.9993, 0.9997, sd) * 9.0;
          // Place stars on the celestial sphere. The cloud banks are painted in front of them.
          if (uDaylight < 0.99 && h > 0.035) {
            vec2 field = d.xz / (1.0 + h) * 132.0;
            vec2 cell = floor(field);
            float mag = wHash(cell);
            vec2 offset = vec2(wHash(cell + 17.0), wHash(cell + 83.0)) * 0.66 + 0.17;
            float radius = length(fract(field) - offset);
            float star = 1.0 - smoothstep(0.025, 0.095 + mag * 0.045, radius);
            col += vec3(0.53, 0.64, 0.91) * star * smoothstep(0.83, 1.0, mag)
                 * smoothstep(0.035, 0.25, h) * (1.0 - uDaylight);
          }
          if (h > -0.02) {
            vec2 sp = vec2(atan(d.z, d.x), asin(clamp(h, -1.0, 1.0)));
            float sunAz = atan(sunDir.z, sunDir.x);
            sunSide = sin(sunAz - sp.x);
            // Thin high streaks, then three ranks of cumulus: far and small on the horizon, huge overhead.
            vec2 uv = d.xz / (h + 0.25);
            float wisp = smoothstep(0.55, 0.85, wFbm(uv * vec2(0.5, 1.6) + uTime * 0.003)) * smoothstep(0.12, 0.5, h);
            vec3 cloudTint = mix(vec3(0.021, 0.028, 0.067), vec3(1.0), uDaylight);
            col = mix(col, cloudTint, wisp * 0.22);
            paint(col, cumulus(sp, 17.0, 0.04, 0.06, 3.0, uTime * 0.0012), cloudTint, 0.45);
            paint(col, cumulus(sp, 11.0, 0.15, 0.11, 11.0, uTime * 0.002), cloudTint, 0.15);
            paint(col, cumulus(sp, 8.0, 0.33, 0.17, 23.0, uTime * 0.003), cloudTint, 0.0);
          }
          // Spell weather: the whole sky sinks toward one brooding colour, clouds and all.
          float lum = dot(min(col, vec3(1.6)), vec3(0.2126, 0.7152, 0.0722));
          col = mix(col, uStormTint * (mix(0.025, 0.25, uDaylight) + lum * 0.95), uStorm);
          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  sky.renderOrder = -10;
  sky.frustumCulled = false;
  scene.add(sky);

  // ---------------------------------------------------------------- lights
  const hemi = new THREE.HemisphereLight('#b3c8ff', '#6f8f52', HEMI);
  const hemiSky = hemi.color.clone(), hemiGround = hemi.groundColor.clone();
  const nightFill = new THREE.Color('#99ace7'), nightGround = new THREE.Color('#5b5270');
  const fogBase = fogColor.clone();
  const sunBase = sunColor.clone();
  const stormColor = new THREE.Color();
  scene.add(hemi);
  const sun = new THREE.DirectionalLight(sunColor, SUN);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  // The shadow box follows the player (see update); grass does not cast. Its size, and with
  // it the softness of the shadow edge, comes from the quality tier (setQuality).
  let shadowHalf = 52, placeBox = true;
  sc.near = 20; sc.far = 300;
  sun.shadow.bias = -0.0004;
  scene.add(sun, sun.target);
  // The box moves in whole texels along its own axes, so shadow edges do not crawl as it follows the player.
  const lightX = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), SUN_DIR).normalize();
  const lightY = new THREE.Vector3().crossVectors(SUN_DIR, lightX).normalize();

  // ---------------------------------------------------------------- terrain
  const terrain = makeTerrain(world);
  scene.add(terrain.group);

  // ---------------------------------------------------------------- water
  const water = makeWater(zenith, horizon, sunColor, sky.material.uniforms.uStorm, sky.material.uniforms.uStormTint);
  scene.add(water.river, water.lake);

  // ---------------------------------------------------------------- grass + flowers
  const near = makeGrass(120000, 48, 1, 7);
  const far = makeGrass(110000, 170, 2.9, 23);
  const flowers = makeFlowers();
  scene.add(near.mesh, far.mesh, flowers.mesh);

  // ---------------------------------------------------------------- trees and rocks
  const obstacles: Obstacle[] = [];
  const trees = makeTrees(world, obstacles, wind);
  scene.add(trees.group);
  const rocks = makeRocks(world, obstacles);
  scene.add(rocks.group);
  // The faces carved into the cliff behind the village.
  scene.add(makeCarvings((x, z) => world.height(x, z)));

  // ---------------------------------------------------------------- baked shade
  // Tree shadows, contact shade and slope light for the whole valley (see world/shadeMap.ts).
  // Casters are the trees, in the order of `trees.spots`, then the stones.
  const shade = new ShadeMap(WORLD_SIZE, SUN_DIR, world, groundBand);
  const casters: ShadeCaster[] = trees.spots.map((sp) => {
    const c = CROWNS[sp.kind];
    return { x: sp.x, z: sp.z, r: c.r * sp.sc, h: c.h * sp.sc, tall: c.tall * sp.sc, foot: c.foot * sp.sc, standing: sp.alive };
  });
  for (const st of rocks.stones) casters.push({ x: st.x, z: st.z, r: st.r * 0.9, h: st.r > 1.2 ? st.r * 0.45 : 0, tall: st.r * 0.5, foot: st.r * 1.7, standing: true });
  shade.setCasters(casters);
  const shadeTex = new THREE.DataTexture(shade.data, SHADE_SIZE, SHADE_SIZE, THREE.RGBAFormat);
  // No mipmaps: the shade is soft already, and the map is uploaded again when trees fall.
  shadeTex.magFilter = shadeTex.minFilter = THREE.LinearFilter;
  shadeTex.needsUpdate = true;
  shade.dirty = false;
  const BUSH = TREE_KINDS.indexOf('bush');
  let bushes = true;
  shadeUniforms.uShadeTex.value = shadeTex;
  shadeUniforms.uShade.value.x = 1 / WORLD_SIZE;
  const hills = makeHills(SUN_DIR);
  scene.add(hills.group);

  // ---------------------------------------------------------------- pollen in the light
  const pollen = makePollen();
  scene.add(pollen.points);
  const butterflies = makeButterflies();
  scene.add(butterflies.mesh);

  // The day starts with the village in the sun: slide the clouds along until the start is clear.
  let cloudStart = 0;
  const clear = (off: number) => [[0, 24], [0, 0], [24, -12], [-24, 8], [0, 52], [-30, 40]].every(([x, z]) => cloudAt(x + off, z) < 0.47);
  while (cloudStart < 800 && !clear(cloudStart)) cloudStart += 25;

  let grassShare = 1;
  const fwd = new THREE.Vector3();
  const tmp = new THREE.Vector3();

  let storm = 0, taken = 0;
  const fogTint = new THREE.Color();
  function lightValley() {
    const daylight = 1 - taken;
    const fog = scene.fog as THREE.FogExp2;
    fog.color.copy(fogBase).lerp(fogTint.copy(stormColor).multiplyScalar(0.8), storm * 0.8).lerp(nightHorizon, taken);
    sun.color.copy(sunBase).lerp(stormColor, storm * 0.55);
    sun.intensity = SUN * (1 - 0.42 * storm) * daylight;
    // Under spell weather the whole sky is one cloud: no separate cloud shadows then.
    shadeUniforms.uCloud.value.z = CLOUD_SHADE * (1 - storm) * daylight;
    hemi.color.copy(hemiSky).lerp(stormColor, storm * 0.6).lerp(nightFill, taken);
    hemi.groundColor.copy(hemiGround).lerp(nightGround, taken);
    hemi.intensity = HEMI * (1 - 0.25 * storm) * (1 - 0.76 * taken);
  }

  return {
    sun,
    world,
    setStorm(amount, r, g, b) {
      storm = THREE.MathUtils.clamp(amount, 0, 1);
      const su = sky.material.uniforms;
      su.uStorm.value = storm;
      su.uStormTint.value.setRGB(r, g, b);
      stormColor.setRGB(r, g, b);
      hills.setStorm(storm, stormColor);
      lightValley();
    },
    setSunTaken(amount) {
      const t = THREE.MathUtils.clamp(amount, 0, 1);
      if (t === taken) return;
      taken = t;
      wind.uDaylight.value = 1 - t;
      zenith.copy(dayZenith).lerp(nightZenith, t);
      horizon.copy(dayHorizon).lerp(nightHorizon, t);
      hills.setSunTaken(t);
      pollen.points.material.opacity = 0.55 * (1 - t);
      lightValley();
    },
    grassState,
    obstacles,
    treeCount: trees.count,
    trees: trees.spots,
    fellTree: (i: number) => {
      const fell = trees.fell(i);
      if (fell) shade.setStanding(i, false);
      return fell;
    },
    restoreTrees: () => {
      trees.restore();
      for (let i = 0; i < trees.spots.length; i++) shade.setStanding(i, bushes || trees.spots[i].kind !== BUSH);
    },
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
      shade.update(dt);
      if (shade.dirty) {
        shade.dirty = false;
        shadeTex.needsUpdate = true;
      }
      // Cloud shadows drift with the wind.
      shadeUniforms.uCloud.value.x = cloudStart - wind.uWind.value.x * t * CLOUD_SPEED;
      shadeUniforms.uCloud.value.y = -wind.uWind.value.y * t * CLOUD_SPEED;
      // Shadows: the box follows the focus in steps of 64 texels across the light and 4 m along it.
      const step = (shadowHalf * 2 * 64) / sun.shadow.mapSize.x;
      tmp.set(0, 0, 0)
        .addScaledVector(lightX, Math.round(focus.dot(lightX) / step) * step)
        .addScaledVector(lightY, Math.round(focus.dot(lightY) / step) * step)
        .addScaledVector(SUN_DIR, Math.round(focus.dot(SUN_DIR) / 4) * 4);
      if (placeBox || tmp.distanceToSquared(sun.target.position) > 1e-6) {
        placeBox = false;
        sun.target.position.copy(tmp);
        sun.position.copy(SUN_DIR).multiplyScalar(150).add(tmp);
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
      // The box: wider on the higher tiers, where the map has the texels for it.
      shadowHalf = s.shadowHalf;
      const sc = sun.shadow.camera;
      sc.left = -shadowHalf; sc.right = shadowHalf; sc.top = shadowHalf; sc.bottom = -shadowHalf;
      sc.updateProjectionMatrix();
      // Two texels of push along the normal: enough against acne under a low sun, on any map size.
      sun.shadow.normalBias = (4 * shadowHalf) / s.shadowMap;
      placeBox = true;
      pollen.points.visible = s.particles >= 0.8;
      // Left visible at any count, so its shader is compiled at warm-up on every tier.
      butterflies.mesh.count = Math.round(butterflies.max * THREE.MathUtils.clamp((s.particles - 0.5) * 2, 0, 1));
      terrain.lodBias = s.grass >= 1 ? 1 : s.grass > 0.4 ? 0.85 : 0.65;
      trees.lodBias = terrain.lodBias * (0.6 + 0.4 * s.scenery);
      trees.bushes = s.scenery > 0.6;
      // Bushes that are not drawn throw no shade either.
      if (bushes !== trees.bushes) {
        bushes = trees.bushes;
        for (let i = 0; i < trees.spots.length; i++) if (trees.spots[i].kind === BUSH && trees.spots[i].alive) shade.setStanding(i, bushes);
      }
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
  // Greens of a real meadow in summer light (the grass blades are tinted to match, see makeGrass).
  const grassA = new THREE.Color('#3f9a2e'), grassB = new THREE.Color('#5aae38'), dry = new THREE.Color('#8fb243');
  const sand = new THREE.Color('#d6c38e'), dirt = new THREE.Color('#c0935a'), hill = new THREE.Color('#57a245');
  const forestC = new THREE.Color('#2a6c36'), rock = new THREE.Color('#959aa1'), mud = new THREE.Color('#5f5f4c');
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
      col.lerp(dry, smooth(0.62, 0.9, noise(x * 0.025 + 7, z * 0.025)) * 0.3);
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
  material.defines = { TOON_GROUND: '' };
  material.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wind);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGW; varying vec4 vAir;\n${NOISE_GLSL}\n${MEADOW_GLSL}\n${SHADE_GLSL}`)
      // The broad things (meadow patches, cloud shadow) are worked out per vertex: they change over tens of metres.
      .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvGW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvAir = vec4(meadowTint(vGW.xz), cloudShade(vGW.xz));');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vGW; varying vec4 vAir; uniform sampler2D uStateTex, uMaskTex; uniform vec2 uGridUv; uniform float uWorldSize; uniform float uTime;\n${NOISE_GLSL}\n${SHADE_GLSL}`)
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        float gn = wFbm3(vGW.xz * 0.9) * 0.6 + wNoise(vGW.xz * 6.0) * 0.4;
        diffuseColor.rgb *= 0.9 + gn * 0.2;
        // The same dry and lush patches as the grass that grows here; trodden paths are mottled.
        vec4 gmask = texture2D(uMaskTex, vGW.xz * uGridUv.x + uGridUv.y);
        diffuseColor.rgb *= mix(vec3(1.0), vAir.rgb, gmask.r);
        diffuseColor.rgb *= 1.0 - gmask.g * 0.22 * smoothstep(0.3, 0.75, wNoise(vGW.xz * 0.9 + 20.0));
        // The ground is darker right under trees, bushes and stones.
        vec3 gsh = groundShade(vGW.xz);
        diffuseColor.rgb *= 1.0 - gsh.g * uShade.z;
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
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        // Drifting cloud shadows and the baked shadows of the trees take the sun away.
        float sunK = vAir.a * (1.0 - gsh.r * uShade.y);
        reflectedLight.directDiffuse *= sunK;
        reflectedLight.directSpecular *= sunK;
        // Sky light on the ground leans blue-green, so shadows read as shapes against the warm sunlit grass.
        reflectedLight.indirectDiffuse *= mix(vec3(1.0), vec3(0.8, 1.0, 1.14), gmask.r);`,
      );
  };
  material.customProgramCacheKey = () => 'terrain4';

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
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
  m.defines = { NO_TOON: '' };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, wind, { uCenter: center, uFade: fade, uFadeIn: fadeIn, uTile: { value: tile } });
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime, uTile, uWorldSize; uniform vec2 uWind, uCenter, uFade, uFadeIn, uGridUv; uniform vec3 uCamPos;
        uniform sampler2D uHeightTex, uMaskTex, uStateTex;
        attribute float aT; varying float vT; varying float vGust; varying vec4 vState; varying float vPatch; varying vec2 vShade; varying vec3 vMeadow;
        ${NOISE_GLSL}
        ${MEADOW_GLSL}
        ${SHADE_GLSL}`,
      )
      .replace(
        '#include <begin_vertex>',
        `vec3 transformed = vec3(position);
        vT = aT; vGust = 0.0; vState = vec4(0.0); vPatch = 0.5; vShade = vec2(1.0); vMeadow = vec3(1.0);
        #ifdef USE_INSTANCING
          vec3 ip = instanceMatrix[3].xyz;
          vec2 wxz = uCenter + mod(ip.xz - uCenter + uTile * 0.5, uTile) - uTile * 0.5;
          vec2 guv = wxz * uGridUv.x + uGridUv.y;
          float gh = texture2D(uHeightTex, guv).r;
          vec4 mk = texture2D(uMaskTex, guv);
          vec4 st = texture2D(uStateTex, wxz / uWorldSize + 0.5);
          vState = st;
          vPatch = wNoise(wxz * 0.09 + 3.0);
          vMeadow = meadowTint(wxz);
          // Sun that reaches this blade past clouds, tree shadows and the slope it grows on; and the shade at a tree's foot.
          vec3 gsh = groundShade(wxz);
          vShade = vec2(cloudShade(wxz) * (1.0 - gsh.r * uShade.y) * (1.0 - gsh.b * uShade.w), 1.0 - gsh.g * uShade.z);
          float dist = distance(wxz, uCamPos.xz);
          float keep = smoothstep(uFade.y, uFade.x, dist) * smoothstep(uFadeIn.x, uFadeIn.y, dist);
          keep *= step(wHash(ip.xz * 1.7), mk.r * 1.05 - 0.02);
          ${kind === 'flower' ? '// Flowers gather in drifts with ragged edges, and leave whole stretches of meadow plain.\n          keep *= smoothstep(0.4, 0.56, wNoise(wxz * 0.045 + 9.0) * 0.7 + wNoise(wxz * 0.19 + 2.0) * 0.3) * (1.0 - st.r) * (1.0 - st.g * 0.6);' : ''}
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
        uniform vec3 uSunV; uniform float uTime, uDaylight; varying float vT; varying float vGust; varying vec4 vState; varying float vPatch; varying vec2 vShade; varying vec3 vMeadow;`,
      )
      .replace(
        '#include <color_fragment>',
        (kind === 'grass'
          ? `#include <color_fragment>
            // Patches of lighter and darker green across the meadow.
            diffuseColor.rgb *= mix(vec3(0.86, 0.93, 0.86), vec3(1.05, 1.08, 0.84), vPatch) * vMeadow;
            // Roots in deep blue-green shade, the tips light and a little yellow.
            diffuseColor.rgb *= mix(vec3(0.2, 0.34, 0.3), vec3(1.0, 1.1, 0.76), smoothstep(0.0, 1.0, vT));
            diffuseColor.rgb *= 1.0 + smoothstep(0.8, 1.0, vT) * 0.16;
            // Gusts roll a band of lighter grass across the field as the blades lean over.
            diffuseColor.rgb *= 0.92 + smoothstep(0.3, 0.8, vGust) * 0.26 * (0.35 + 0.65 * vT);`
          : `#include <color_fragment>
            diffuseColor.rgb = vT < 0.97 ? vec3(0.16, 0.42, 0.12) * (0.5 + vT * 0.6) : vT < 0.995 ? vec3(1.0, 0.8, 0.12) : diffuseColor.rgb * 1.08;`) +
          `
          diffuseColor.rgb *= vShade.y;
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
        // Burning stubble glows at the tips while the embers last; frost glints.
        totalEmissiveRadiance += vec3(1.7, 0.45, 0.06) * vState.a * vState.r * (0.25 + 0.75 * vT);
        totalEmissiveRadiance += vec3(0.35, 0.6, 0.9) * vState.g * pow(vT, 3.0) * 0.5;`,
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
        reflectedLight.directDiffuse *= vShade.x;
        // Sky light leans blue-green: grass in shadow goes deep and cool, lit grass stays warm.
        reflectedLight.indirectDiffuse *= vec3(0.8, 1.0, 1.14);
        // How much sun the blade really gets, cast shadows included: the light that shines
        // through it follows, so grass in shadow does not glow.
        float sunlit = 0.0;
        #if NUM_DIR_LIGHTS > 0
          sunlit = clamp(dot(reflectedLight.directDiffuse, vec3(1.0)) / max(dot(diffuseColor.rgb * directionalLights[0].color, vec3(1.0)) * RECIPROCAL_PI * 0.45, 1e-5), 0.0, 1.0);
        #endif
        // Translucency: tips glow warm when the sun is behind them, plus a little scatter.
        float back = pow(max(dot(-normalize(vViewPosition), uSunV), 0.0), 3.0);
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.9, 1.0, 0.55) * vT * (0.06 + back * 0.4) * sunlit;`,
      );
  };
  m.customProgramCacheKey = () => `foliage5-${kind}`;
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
    tint.setHSL(0.295 + (rnd() - 0.5) * 0.06, 0.62 + rnd() * 0.14, 0.335 + rnd() * 0.09);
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
  const head = new THREE.CircleGeometry(0.115, 20);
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
  // A yellow heart (aT just under 1 marks it for the shader).
  const heart = new THREE.CircleGeometry(0.034, 8);
  heart.rotateX(-Math.PI / 2 + 0.35);
  heart.translate(0, stemH + 0.006, 0.022);
  heart.setAttribute('aT', new THREE.Float32BufferAttribute(new Array(heart.getAttribute('position').count).fill(0.985), 1));
  heart.deleteAttribute('uv');
  parts.push(heart);
  return mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
}

function makeFlowers() {
  const MAX = 30000;
  const tile = 96;
  const center = { value: new THREE.Vector2() };
  const fade = { value: new THREE.Vector2(46, 58) };
  const mesh = new THREE.InstancedMesh(flowerGeometry(), foliageMaterial('flower', tile, center, fade, { value: new THREE.Vector2(2.5, 5) }), MAX);
  // Whole drifts of one colour (blue, pink, white, yellow), with a few strays mixed in.
  // Cornflowers, poppies, daisies, buttercups.
  const palette = ['#4f73e6', '#e5503c', '#f6f2e6', '#f2cd3c', '#ee92c2', '#7b96ea'].map((c) => new THREE.Color(c));
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  let seed = 3;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  let n = 0;
  while (n < MAX) {
    const cx = rnd() * tile, cz = rnd() * tile;
    // The colour of the drift here: tiles of a periodic noise, so it wraps with the tile.
    const zone = Math.floor((Math.sin((cx / tile) * Math.PI * 2 * 2 + 1.3) + Math.cos((cz / tile) * Math.PI * 2 * 3 + 0.4) + Math.sin(((cx + cz) / tile) * Math.PI * 2) + 3) * 1.33) % 4;
    const stray = rnd() < 0.18;
    const color = palette[stray ? Math.floor(rnd() * palette.length) : zone];
    const cluster = 6 + Math.floor(rnd() * 14);
    for (let i = 0; i < cluster && n < MAX; i++) {
      const k = 0.75 + rnd() * 0.55;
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

// ------------------------------------------------------------------ water

function makeWater(zenith: THREE.Color, horizon: THREE.Color, sunColor: THREE.Color, uStorm: { value: number }, uStormTint: { value: THREE.Color }) {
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
    uDaylight: wind.uDaylight,
    uTime: { value: 0 },
    sunDir: { value: SUN_DIR },
    sunColor: { value: sunColor },
    zenith: { value: zenith },
    horizon: { value: horizon },
    deep: { value: new THREE.Color('#175a8c') },
    shallow: { value: new THREE.Color('#58aeb0') },
    uStorm,
    uStormTint,
    ...shadeUniforms,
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
        uniform float uTime, uFlow, uDaylight, uStorm; uniform vec3 sunDir, sunColor, zenith, horizon, deep, shallow, uStormTint;
        varying vec3 vW; varying vec2 vUv2;
        #include <fog_pars_fragment>
        ${NOISE_GLSL}
        ${SHADE_GLSL}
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
          vec3 n = normalize(vec3(-hx * 2.4, 1.0, -hz * 2.4));
          vec3 V = normalize(cameraPosition - vW);
          float fres = 0.03 + 0.97 * pow(1.0 - max(dot(n, V), 0.0), 5.0);
          vec3 R = reflect(-V, n);
          vec3 sky = mix(horizon, zenith, smoothstep(0.0, 0.5, R.y));
          // The water mirrors the sky the spells have made, not the one that was there before.
          sky = mix(sky, uStormTint * (mix(0.025, 0.25, uDaylight) + dot(sky, vec3(0.2126, 0.7152, 0.0722)) * 0.95), uStorm);
          float sunK = uDaylight * (1.0 - 0.8 * uStorm) * cloudShade(vW.xz);
          float toSun = max(dot(R, sunDir), 0.0);
          float spec = pow(toSun, 350.0) * 14.0 + pow(toSun, 40.0) * 0.18;
          // Glitter: the sun breaks into sparks on the ripples along its path.
          float spark = smoothstep(0.7, 0.86, wNoise(p * 7.0 - vec2(uTime * uFlow * 2.0, uTime * 0.6)) * wNoise(p * 3.1 + uTime * 0.4) * 2.0);
          spec += pow(toSun, 14.0) * spark * 2.2;
          float acr = abs(vUv2.y - 0.5) * 2.0;
          // Depth: dark blue in the middle, green and clear toward the banks.
          vec3 body = mix(deep, shallow, smoothstep(uFlow > 0.5 ? 0.15 : 0.5, 1.0, acr));
          body *= 0.5 + 0.5 * max(sunDir.y, 0.0) * mix(0.55, 1.0, sunK) + (waves(p * 0.7) - 0.4) * 0.2;
          body *= mix(vec3(0.024, 0.039, 0.080), vec3(1.0), uDaylight);
          body = mix(body, body * uStormTint * 1.4, uStorm * 0.7);
          vec3 col = mix(body, sky, fres * 0.8) + sunColor * (sunK * spec);
          // Shoreline foam: broken bands near the banks.
          float fn = wFbm3(vec2(vUv2.x * 1.4 - uTime * 0.7 * uFlow, vUv2.y * 8.0) + (uFlow > 0.5 ? vec2(0.0) : vW.xz * 0.3));
          float edge = uFlow > 0.5 ? acr : 1.0 - (1.0 - acr) * 9.0;
          float foam = smoothstep(0.72, 0.98, edge + (fn - 0.5) * 0.42) * (0.6 + 0.4 * sin(vUv2.x * 2.0 - uTime * 2.0));
          vec3 foamColor = mix(vec3(0.08, 0.1, 0.16), vec3(0.86, 0.9, 0.9) * mix(0.72, 1.0, sunK), uDaylight) * mix(1.0, 0.45, uStorm);
          col = mix(col, foamColor, clamp(foam, 0.0, 1.0) * 0.6);
          // Clear at the very edge: the bank shows through instead of ending in a line.
          float alpha = mix(0.92, 0.35, smoothstep(0.8, 1.0, edge));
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

// ------------------------------------------------------------------ butterflies

/**
 * A few butterflies over the meadow near the player. One instanced mesh; each one's looping
 * path, its height over the ground and its wing beat are worked out in the vertex shader from
 * a seed, so nothing is updated per frame but the shared time and camera uniforms.
 */
function makeButterflies() {
  const MAX = 26;
  const BOX = 56;
  // Two wings hinged on the body line: x is the distance from the body, z runs along it.
  const pos: number[] = [];
  for (const side of [-1, 1]) {
    const a = [0, 0, -0.03], b = [0, 0, 0.035], c = [side * 0.12, 0, 0.1], d = [side * 0.12, 0, -0.08];
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  const seeds = new Float32Array(MAX * 4);
  let seed = 77;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let i = 0; i < MAX; i++) seeds.set([rnd() * BOX, rnd() * BOX, rnd() * 6.283, Math.floor(rnd() * 4)], i * 4);
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seeds, 4));
  const material = new THREE.ShaderMaterial({
    uniforms: { ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog), uTime: wind.uTime, uCamPos: wind.uCamPos, uHeightTex: wind.uHeightTex, uGridUv: wind.uGridUv, uDaylight: wind.uDaylight, uBox: { value: BOX } },
    fog: true,
    side: THREE.DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec4 aSeed;
      uniform float uTime, uBox; uniform vec3 uCamPos; uniform sampler2D uHeightTex; uniform vec2 uGridUv;
      varying vec3 vTone;
      #include <fog_pars_vertex>
      void main() {
        float ph = aSeed.z, t = uTime;
        // A lazy looping path, and the way it is heading.
        vec2 path = vec2(sin(t * 0.31 + ph) * 3.2 + sin(t * 0.83 + ph * 2.3) * 1.1, cos(t * 0.27 + ph * 1.7) * 3.2 + cos(t * 0.71 + ph * 3.1) * 1.1);
        vec2 vel = vec2(cos(t * 0.31 + ph) * 0.99 + cos(t * 0.83 + ph * 2.3) * 0.91, -sin(t * 0.27 + ph * 1.7) * 0.86 - sin(t * 0.71 + ph * 3.1) * 0.78);
        vec2 home = aSeed.xy + path;
        // The flock lives in a box that wraps round the camera, like the pollen.
        vec2 wxz = uCamPos.xz + mod(home - uCamPos.xz + uBox * 0.5, uBox) - uBox * 0.5;
        float gh = texture2D(uHeightTex, wxz * uGridUv.x + uGridUv.y).r;
        vec3 at = vec3(wxz.x, gh + 0.75 + 0.45 * sin(t * 1.1 + ph * 5.0) + 0.2 * sin(t * 2.7 + ph), wxz.y);
        vec2 f = normalize(vel + 1e-4);
        float flap = sin(t * (15.0 + 5.0 * fract(ph * 7.3)) + ph * 40.0) * 1.0 + 0.3;
        vec3 wing = vec3(position.x * cos(flap), abs(position.x) * sin(flap), position.z);
        // None over water, and none popping at the edge of the box.
        float keep = step(${(WATER_LEVEL + 0.35).toFixed(2)}, gh) * smoothstep(uBox * 0.5, uBox * 0.4, distance(wxz, uCamPos.xz));
        vec3 world = at + (vec3(-f.y, 0.0, f.x) * wing.x + vec3(0.0, wing.y, 0.0) + vec3(f.x, 0.0, f.y) * wing.z) * keep;
        vec3 tone = aSeed.w < 0.5 ? vec3(0.95, 0.93, 0.84) : aSeed.w < 1.5 ? vec3(0.96, 0.78, 0.2) : aSeed.w < 2.5 ? vec3(0.36, 0.5, 0.92) : vec3(0.93, 0.46, 0.16);
        // Dark wing tips.
        vTone = tone * mix(1.0, 0.25, smoothstep(0.075, 0.12, abs(position.x)));
        vec4 mvPosition = viewMatrix * vec4(world, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform float uDaylight;
      varying vec3 vTone;
      #include <fog_pars_fragment>
      void main() {
        gl_FragColor = vec4(vTone * mix(0.12, 0.85, uDaylight), 1.0);
        #include <fog_fragment>
      }`,
  });
  const mesh = new THREE.InstancedMesh(geo, material, MAX);
  mesh.frustumCulled = false;
  mesh.userData.noAO = true;
  return { mesh, max: MAX };
}

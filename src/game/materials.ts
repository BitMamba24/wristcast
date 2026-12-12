// Shared materials: the textured building/rock shader, texture arrays and height fog.
//
// Buildings are convex hulls with flat faces, so every face gets an exact planar UV
// projection along its own normal. UVs and tangents are computed in "rest space" (where
// the piece sat in the intact building) and baked per vertex, so the texture stays put
// when a piece is cut, tumbles or shatters. One material, one draw state for every piece;
// the texture layer comes from a vertex attribute.

import * as THREE from 'three';
import { cloudsOver, FRAG_WORLD_GLSL } from './shade';
import { SUN_DIR } from './sun';

/** Texture array layers (order of the packed strips, see scripts/assets/pack-textures.sh). */
export const LAYER = { plaster: 0, stone: 1, roof: 2, wood: 3, broken: 4, moss: 5, glass: 6 } as const;
export type Layer = (typeof LAYER)[keyof typeof LAYER];
/** World metres per texture repeat, per layer. */
const LAYER_SCALE = [2.2, 2.6, 1.6, 1.6, 1.4, 2.4, 1, 1];
// Roof tiles are the smoothest thing on a house: they catch the sun (the shader caps the shine).
const LAYER_ROUGH = [0.92, 0.86, 0.64, 0.8, 0.95, 0.9, 0.25, 0.9];
const LAYERS = 6;
const SIZE = 512;

const fallback = (srgb: boolean, rgba: [number, number, number, number]) => {
  const data = new Uint8Array(4 * LAYERS);
  for (let i = 0; i < LAYERS; i++) data.set(rgba, i * 4);
  const t = new THREE.DataArrayTexture(data, 1, 1, LAYERS);
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.needsUpdate = true;
  return t;
};

export const sharedUniforms = {
  uDaylight: { value: 1 },
  uAlb: { value: fallback(true, [255, 255, 255, 255]) as THREE.DataArrayTexture },
  uNor: { value: fallback(false, [128, 128, 255, 255]) as THREE.DataArrayTexture },
  uLum: { value: new Array(8).fill(1) as number[] },
  uTexOn: { value: 0 },
  uTime: { value: 0 },
};

let loading: Promise<void> | null = null;
/** Loads the packed texture strips once. The game renders with flat tints until then. */
export function loadMaterialTextures(base: string, anisotropy = 4): Promise<void> {
  if (loading) return loading;
  loading = (async () => {
    const [alb, nor] = await Promise.all([strip(`${base}assets/materials-albedo.webp`), strip(`${base}assets/materials-normal.webp`)]);
    // Average luminance per layer (sRGB -> linear), so tinting keeps the authored colours.
    const lum: number[] = new Array(8).fill(1);
    for (let l = 0; l < LAYERS; l++) {
      let sum = 0;
      let n = 0;
      const off = l * SIZE * SIZE * 4;
      for (let i = 0; i < SIZE * SIZE; i += 97) {
        const k = off + i * 4;
        const lin = (c: number) => Math.pow(c / 255, 2.2);
        sum += 0.2126 * lin(alb[k]) + 0.7152 * lin(alb[k + 1]) + 0.0722 * lin(alb[k + 2]);
        n++;
      }
      lum[l] = Math.max(0.02, sum / n);
    }
    const mk = (data: Uint8ClampedArray, srgb: boolean) => {
      const t = new THREE.DataArrayTexture(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), SIZE, SIZE, LAYERS);
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = anisotropy;
      if (srgb) t.colorSpace = THREE.SRGBColorSpace;
      t.needsUpdate = true;
      return t;
    };
    sharedUniforms.uAlb.value = mk(alb, true);
    sharedUniforms.uNor.value = mk(nor, false);
    sharedUniforms.uLum.value = lum;
    sharedUniforms.uTexOn.value = 1;
  })();
  return loading;
}

async function strip(url: string): Promise<Uint8ClampedArray> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`texture ${url}: HTTP ${res.status}`);
  const bmp = await createImageBitmap(await res.blob());
  const c = document.createElement('canvas');
  c.width = bmp.width;
  c.height = bmp.height;
  const g = c.getContext('2d', { willReadFrequently: true })!;
  // The strip is laid out top to bottom: layer i is rows [i*512, (i+1)*512). Canvas row 0 is
  // the image top, but texture row 0 is v = 0 (bottom), so flip each layer in place; else
  // roof tiles overlap upward and normal-map green points the wrong way.
  for (let l = 0; l * SIZE < c.height; l++) {
    g.save();
    g.translate(0, (l + 1) * SIZE);
    g.scale(1, -1);
    g.drawImage(bmp, 0, l * SIZE, c.width, SIZE, 0, 0, c.width, SIZE);
    g.restore();
  }
  bmp.close();
  return g.getImageData(0, 0, c.width, c.height).data;
}

// ------------------------------------------------------------------ per-vertex baking

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _n = new THREE.Vector3();
const _nr = new THREE.Vector3();
const _t = new THREE.Vector3();
const _bt = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();
const _qi = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _pos = new THREE.Vector3();

/**
 * Bakes planar UVs, tangents, the texture layer and a tint colour into a non-indexed,
 * flat-faced geometry. `rest` maps geometry-local points to rest space. `faceLayer`
 * picks the layer and colour per face (for cut faces on fractured pieces).
 */
export function bakeSurface(
  geometry: THREE.BufferGeometry,
  rest: THREE.Matrix4,
  faceStyle: (localA: THREE.Vector3, localB: THREE.Vector3, localC: THREE.Vector3, localN: THREE.Vector3, face: number) => { layer: number; color: THREE.Color },
) {
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute;
  const n = pos.count;
  const uv = new Float32Array(n * 2);
  const tan = new Float32Array(n * 3);
  const layer = new Float32Array(n);
  const color = new Float32Array(n * 3);
  rest.decompose(_pos, _q, _s);
  _qi.copy(_q).invert();
  for (let i = 0; i < n; i += 3) {
    _a.fromBufferAttribute(pos, i);
    _b.fromBufferAttribute(pos, i + 1);
    _c.fromBufferAttribute(pos, i + 2);
    _n.subVectors(_c, _b).cross(_t.subVectors(_a, _b)).normalize();
    const style = faceStyle(_a, _b, _c, _n, i / 3);
    const L = style.layer;
    const k = 1 / LAYER_SCALE[L];
    _nr.copy(_n).applyQuaternion(_q);
    if (Math.abs(_nr.y) < 0.97) _t.crossVectors(_up, _nr).normalize();
    else _t.set(1, 0, 0);
    _bt.crossVectors(_nr, _t);
    // Local-space tangent: what the shader rotates with the piece.
    const tl = _t.clone().applyQuaternion(_qi);
    for (let v = 0; v < 3; v++) {
      _p.fromBufferAttribute(pos, i + v).applyMatrix4(rest);
      uv[(i + v) * 2] = _p.dot(_t) * k;
      uv[(i + v) * 2 + 1] = _p.dot(_bt) * k;
      tan.set([tl.x, tl.y, tl.z], (i + v) * 3);
      layer[i + v] = L;
      color.set([style.color.r, style.color.g, style.color.b], (i + v) * 3);
    }
  }
  geometry.setAttribute('aUv', new THREE.BufferAttribute(uv, 2));
  geometry.setAttribute('aTan', new THREE.BufferAttribute(tan, 3));
  geometry.setAttribute('aLayer', new THREE.BufferAttribute(layer, 1));
  geometry.setAttribute('color', new THREE.BufferAttribute(color, 3));
}

// ------------------------------------------------------------------ the surface shader

export function makeSurfaceMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, sharedUniforms);
    sh.vertexShader = sh.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec2 aUv; attribute vec3 aTan; attribute float aLayer;
        varying vec2 vAUv; varying vec3 vTanV; varying float vLayer;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vAUv = aUv; vLayer = aLayer; vTanV = normalize(normalMatrix * aTan);`,
      );
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        precision highp sampler2DArray;
        uniform sampler2DArray uAlb; uniform sampler2DArray uNor;
        uniform float uLum[8]; uniform float uTexOn; uniform float uTime, uDaylight;
        varying vec2 vAUv; varying vec3 vTanV; varying float vLayer;
        float surfHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float surfNoise(vec2 p) {
          vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(surfHash(i), surfHash(i + vec2(1.0, 0.0)), f.x), mix(surfHash(i + vec2(0.0, 1.0)), surfHash(i + vec2(1.0, 1.0)), f.x), f.y);
        }
        const float ROUGH[8] = float[8](${LAYER_ROUGH.map((r) => r.toFixed(2)).join(',')});`,
      )
      .replace(
        '#include <map_fragment>',
        `int li = int(vLayer + 0.5);
        bool textured = li < ${LAYERS};
        vec4 texel = textured ? texture(uAlb, vec3(vAUv, float(li))) : vec4(1.0);
        float texLum = dot(texel.rgb, vec3(0.2126, 0.7152, 0.0722));
        if (textured && uTexOn > 0.5) {
          float avg = uLum[li];
          // Keep the authored tint: use mostly the texture's luminance, a little of its hue.
          // Painted, not photographed: the texture only breaks the flat colour up a little.
          vec3 detail = mix(vec3(texLum), texel.rgb, 0.2) / avg;
          diffuseColor.rgb *= clamp(mix(vec3(1.0), detail, 0.34), 0.0, 1.6);
        }
        if (li != ${LAYER.glass}) {
          // Weather on the walls: soft lighter and darker blotches, small stains, and a drift
          // between warm and cool from house to house, so no two are quite the same colour.
          // The blotches ride on the surface (its own uv), so they stay put on a piece that flies off.
          float blot = surfNoise(vAUv * 1.3 + vLayer * 7.0);
          float streak = surfNoise(vAUv * 4.7 + 13.0);
          diffuseColor.rgb *= (0.9 + 0.16 * blot) * (1.0 - 0.12 * smoothstep(0.55, 0.9, streak));
          vec3 gw = ${FRAG_WORLD_GLSL};
          diffuseColor.rgb *= mix(vec3(1.04, 1.0, 0.94), vec3(0.95, 0.99, 1.05), surfNoise(gw.xz * 0.11 + 5.0));
        }`,
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = clamp(ROUGH[li] + (0.5 - texLum) * 0.25, 0.04, 1.0);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `if (textured && uTexOn > 0.5) {
          vec3 mapN = texture(uNor, vec3(vAUv, float(li))).xyz * 2.0 - 1.0;
          mapN.xy *= 0.3;
          vec3 T = normalize(vTanV - normal * dot(normal, vTanV));
          vec3 B = cross(normal, T);
          normal = normalize(mat3(T, B, normal) * mapN);
        }`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
        // A little self-light, on the cool side: walls in shade keep their colour but read as shade.
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.13, 0.14, 0.18) * uDaylight;
        if (li == ${LAYER.glass}) {
          // Warm window glow with a slow candle flicker; bright enough to bloom.
          float flick = 0.85 + 0.15 * sin(uTime * 5.0 + surfHash(floor(vAUv * 0.5)) * 30.0) * sin(uTime * 2.3 + vAUv.x * 3.0);
          // Brighter toward the middle of the pane, like light from inside.
          float glow = 0.75 + 0.25 * sin(vAUv.y * 4.0 + 1.0);
          totalEmissiveRadiance += vec3(1.0, 0.5, 0.17) * 2.3 * flick * glow;
        }
        `,
      );
    cloudsOver(sh);
    // A low sun glances off roofs and wet stone: let it shine, never burn out to white.
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      if (li != ${LAYER.glass}) reflectedLight.directSpecular = min(reflectedLight.directSpecular, vec3(0.3));`,
    );
  };
  m.customProgramCacheKey = () => 'surface3';
  return m;
}



// ------------------------------------------------------------------ height fog

let fogPatched = false;
/**
 * The air of the valley, for every fogged material: three's exponential fog with height
 * falloff (thicker in the valley, thin up high), plus aerial perspective. Long before the far
 * fog takes over, the air in between tints things blue, and warm when you look toward the sun.
 * Built from the fog colour alone, so spell weather and nightfall carry over by themselves.
 */
export function patchHeightFog() {
  if (fogPatched) return;
  fogPatched = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  C.fog_pars_vertex = `#ifdef USE_FOG
    varying float vFogDepth; varying float vFogY; varying float vFogSun;
  #endif`;
  C.fog_vertex = `#ifdef USE_FOG
    vFogDepth = - mvPosition.z;
    // World height without a matrix inverse: mvPosition is view space, so rotate it back.
    // world = R^T (mv - t), so world.y = column 1 of R dotted with (mv - t).
    vFogY = dot(mvPosition.xyz - viewMatrix[3].xyz, viewMatrix[1].xyz);
    // How nearly the line of sight points at the sun (1 = straight at it).
    vFogSun = dot(normalize(mvPosition.xyz), (viewMatrix * vec4(${SUN_DIR.x.toFixed(4)}, ${SUN_DIR.y.toFixed(4)}, ${SUN_DIR.z.toFixed(4)}, 0.0)).xyz);
  #endif`;
  C.fog_pars_fragment = `#ifdef USE_FOG
    uniform vec3 fogColor; varying float vFogDepth; varying float vFogY; varying float vFogSun;
    #ifdef FOG_EXP2
      uniform float fogDensity;
    #else
      uniform float fogNear; uniform float fogFar;
    #endif
  #endif`;
  C.fog_fragment = `#ifdef USE_FOG
    #ifdef FOG_EXP2
      float fogFactor = 1.0 - exp( - fogDensity * fogDensity * vFogDepth * vFogDepth );
      float fogAir = 1.0 - exp( - fogDensity * 2.0 * vFogDepth );
    #else
      float fogFactor = smoothstep( fogNear, fogFar, vFogDepth );
      float fogAir = fogFactor;
    #endif
    float fogLow = exp(-max(vFogY, 0.0) * 0.03);
    fogFactor *= mix(0.45, 1.0, fogLow);
    float fogSun = max(vFogSun, 0.0);
    fogSun *= fogSun * fogSun;
    fogSun *= fogSun;
    // Golden toward the sun: as bright as the fog, but its own colour (blue haze plus warm light would only make grey).
    float fogLum = dot(fogColor, vec3(0.2126, 0.7152, 0.0722));
    vec3 fogGold = fogLum * vec3(1.42, 1.16, 0.8);
    // No gold once the fog has gone dark: the sun is taken, or spell weather hides it.
    fogSun *= smoothstep(0.2, 0.55, fogLum);
    vec3 fogAirColor = mix(fogColor * vec3(0.6, 0.8, 1.08), fogGold, fogSun * 0.4);
    gl_FragColor.rgb = mix( gl_FragColor.rgb, fogAirColor, fogAir * mix(0.16, 0.34, fogLow) );
    gl_FragColor.rgb = mix( gl_FragColor.rgb, mix(fogColor, fogGold, fogSun * 0.3), fogFactor );
  #endif`;
}

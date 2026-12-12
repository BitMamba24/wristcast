// Shade from above, shared by every material in the valley: cloud shadows that drift with
// the wind, and the baked map of tree shadows, contact shade and slope light (see
// world/shadeMap.ts). One GLSL function and one set of uniforms, so the ground, the grass,
// the trees and the houses all darken under the same cloud at the same moment.

import * as THREE from 'three';

/** Metres per repeat of the cloud pattern: wider than the world, so it never shows twice. */
const CLOUD_TILE = 800;

const hash = (x: number, y: number, p: number, k: number) => {
  const s = Math.sin((((x % p) + p) % p) * 127.1 + (((y % p) + p) % p) * 311.7 + k * 74.7) * 43758.5453;
  return s - Math.floor(s);
};
const noise = (x: number, y: number, p: number, k: number) => {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy);
  const a = hash(ix, iy, p, k), b = hash(ix + 1, iy, p, k), c = hash(ix, iy + 1, p, k), d = hash(ix + 1, iy + 1, p, k);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
};
/** Soft blobs that wrap at the edges: three octaves of value noise on a periodic lattice. u, v in repeats. */
const cloudField = (u: number, v: number) => noise(u * 5, v * 5, 5, 1) * 0.55 + noise(u * 11, v * 11, 11, 2) * 0.3 + noise(u * 23, v * 23, 23, 3) * 0.15;

/** How much cloud stands over a point on the ground before any drift (0..1; its shadow starts near 0.5). */
export function cloudAt(x: number, z: number) {
  return cloudField(x / CLOUD_TILE, z / CLOUD_TILE);
}

function cloudTexture() {
  const N = 256;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const b = Math.round(255 * Math.max(0, Math.min(1, cloudField(x / N, y / N))));
      data.set([b, b, b, 255], (y * N + x) * 4);
    }
  }
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Stands in for the baked map until the scenery has drawn it: no shade anywhere. */
function noShade() {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  t.needsUpdate = true;
  return t;
}

export const shadeUniforms = {
  uCloudTex: { value: cloudTexture() as THREE.Texture },
  /** xy: how far the clouds have drifted (m), z: how dark their shadow is (0..1), w: 1 / metres per repeat. */
  uCloud: { value: new THREE.Vector4(0, 0, 0, 1 / CLOUD_TILE) },
  uShadeTex: { value: noShade() as THREE.Texture },
  /** x: 1 / world size, y: tree shadow strength, z: contact shade strength, w: slope shade strength. */
  uShade: { value: new THREE.Vector4(1 / 640, 0.86, 0.5, 1) },
};

/** Declarations for a vertex or fragment shader. */
export const SHADE_GLSL = /* glsl */ `
  uniform sampler2D uCloudTex, uShadeTex;
  uniform vec4 uCloud, uShade;
  /** Share of the sun that gets past the clouds over a point on the ground. */
  float cloudShade(vec2 xz) {
    return 1.0 - uCloud.z * smoothstep(0.5, 0.66, texture2D(uCloudTex, (xz + uCloud.xy) * uCloud.w).r);
  }
  /** The baked map at a point: tree shadow, contact shade, slope shade (each 0 = none). */
  vec3 groundShade(vec2 xz) {
    return texture2D(uShadeTex, xz * uShade.x + 0.5).rgb;
  }`;

/** World position of the fragment in a lit material, without a varying of its own. */
export const FRAG_WORLD_GLSL = '(cameraPosition + (vec4(-vViewPosition, 0.0) * viewMatrix).xyz)';

type Shader = { uniforms: Record<string, THREE.IUniform>; vertexShader: string; fragmentShader: string };

/**
 * Lets the clouds dim the direct light of a lit (standard) material. Call from its
 * `onBeforeCompile`, after its own edits. Things that stand on the ground need no more;
 * the ground and the grass also read the baked map, in their own shaders.
 */
export function cloudsOver(sh: Shader) {
  Object.assign(sh.uniforms, shadeUniforms);
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', `#include <common>\n${SHADE_GLSL}`)
    .replace(
      '#include <lights_fragment_end>',
      `#include <lights_fragment_end>
      {
        float cloudK = cloudShade(${FRAG_WORLD_GLSL}.xz);
        reflectedLight.directDiffuse *= cloudK;
        reflectedLight.directSpecular *= cloudK;
      }`,
    );
}

// The bare earth Almighty Push leaves: a sheet laid over the terrain, cut to the circle in
// its shader and uncovered as the front passes. It takes sunlight and shadow like the ground
// it lies on, and after a while the ground takes it back. The terrain mesh, the physics
// ground and the height textures are never touched.

import * as THREE from 'three';
import { WATER_LEVEL } from '../world/heightmap';

/** Metres between its points (the near terrain's own spacing) and points per side: it covers the widest push. */
const CELL = 2;
const SIDE = 125;
/** Metres it lies above the ground: over the stubble the scoured grass leaves. */
const LIFT = 0.45;
/** Seconds it stays whole, and seconds it takes to go. */
export const SCAR_LIFE = 40;
export const SCAR_FADE = 14;

const smooth = (k: number) => {
  const c = Math.min(1, Math.max(0, k));
  return c * c * (3 - 2 * c);
};

export class Scar {
  readonly mesh: THREE.Mesh;
  private uniforms = { uPushAt: { value: new THREE.Vector3(0, 0, 1) }, uPushFront: { value: 0 }, uPushFade: { value: 0 } };
  private heights = new Float32Array(SIDE * SIDE);
  /** Seconds since it was laid; below zero when it is not there. */
  age = -1;

  constructor() {
    const uniforms = this.uniforms;
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 1, metalness: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uniforms);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aGround;\nvarying vec3 vPushW;\nvarying float vPushG;')
        // A hair nearer the eye, by a share of the distance: the same place on screen, but in
        // front of the terrain, whose far chunks are drawn with a coarser mesh than this sheet.
        .replace('#include <project_vertex>', '#include <project_vertex>\nmvPosition.xyz *= 0.996;\ngl_Position = projectionMatrix * mvPosition;')
        .replace('#include <worldpos_vertex>', '#include <worldpos_vertex>\nvPushW = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvPushG = aGround;');
      sh.fragmentShader = sh.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `#include <common>
          varying vec3 vPushW; varying float vPushG; uniform vec3 uPushAt; uniform float uPushFront, uPushFade;
          float ph(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float pn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
            return mix(mix(ph(i), ph(i + vec2(1, 0)), f.x), mix(ph(i + vec2(0, 1)), ph(i + vec2(1, 1)), f.x), f.y); }`,
        )
        .replace(
          '#include <color_fragment>',
          /* glsl */ `#include <color_fragment>
          vec2 pq = vPushW.xz - uPushAt.xy + vec2(1e-3);
          float pa = atan(pq.y, pq.x);
          // A ragged edge: lobes round the rim, and a finer tear on top of them.
          float pr = length(pq) / uPushAt.z + (pn(vec2(pa * 5.0, 2.0)) - 0.5) * 0.05 + (pn(vPushW.xz * 0.17) - 0.5) * 0.035;
          if (pr > min(uPushFront, 1.0)) discard;
          // The river and the lake keep their water: the sheet ends at the waterline.
          if (vPushG < ${(WATER_LEVEL + 0.03).toFixed(3)}) discard;
          // Going: it breaks up into grains as the ground takes it back.
          if (uPushFade < 1.0 && pn(vPushW.xz * 0.9) * 0.7 + ph(floor(vPushW.xz * 3.0)) * 0.3 > uPushFade) discard;
          // Raw soil: two browns in clods, paler scrapes pointing outward, a darker heaped rim.
          float clod = pn(vPushW.xz * 0.11) * 0.6 + pn(vPushW.xz * 0.47) * 0.4;
          vec3 soil = mix(vec3(0.2, 0.125, 0.072), vec3(0.33, 0.225, 0.14), smoothstep(0.4, 0.46, clod));
          float scrape = pn(vec2(pa * 46.0, pr * 5.0)) * pn(vec2(pa * 13.0 + 5.0, pr * 2.0));
          soil = mix(soil, vec3(0.43, 0.32, 0.215), smoothstep(0.36, 0.42, scrape) * smoothstep(0.06, 0.3, pr));
          soil *= 0.9 + 0.2 * pn(vPushW.xz * 1.9);
          soil = mix(soil, vec3(0.13, 0.085, 0.055), smoothstep(0.84, 0.93, pr) * 0.75);
          diffuseColor.rgb = soil;`,
        );
    };
    mat.customProgramCacheKey = () => 'push-scar';
    const geo = new THREE.PlaneGeometry(1, 1, SIDE - 1, SIDE - 1);
    geo.rotateX(-Math.PI / 2);
    // The true height of the ground under each point (the shader cuts the sheet where that is under water).
    geo.setAttribute('aGround', new THREE.BufferAttribute(this.heights, 1).setUsage(THREE.DynamicDrawUsage));
    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.userData.noAO = true;
  }

  /** Lays the sheet over the ground round `(cx, cz)`, covered: `uncover` shows it as the front passes. */
  lay(ground: (x: number, z: number) => number, cx: number, cz: number, radius: number) {
    const pos = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const h = this.heights;
    // On the terrain's own lattice, and on the even points of its coarser one.
    const half = ((SIDE - 1) / 2) * CELL;
    const x0 = Math.round(cx / (CELL * 2)) * CELL * 2 - half, z0 = Math.round(cz / (CELL * 2)) * CELL * 2 - half;
    for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) h[j * SIDE + i] = ground(x0 + i * CELL, z0 + j * CELL);
    for (let j = 0; j < SIDE; j++) {
      for (let i = 0; i < SIDE; i++) {
        const x = x0 + i * CELL, z = z0 + j * CELL;
        const g = h[j * SIDE + i];
        // Far chunks of the terrain skip every other point: where that mesh runs above the
        // true ground, the sheet goes over it too.
        const oi = i & 1, oj = j & 1;
        let far = g;
        if (oi && oj) far = (h[(j - 1) * SIDE + i - 1] + h[(j - 1) * SIDE + i + 1] + h[(j + 1) * SIDE + i - 1] + h[(j + 1) * SIDE + i + 1]) / 4;
        else if (oi) far = (h[j * SIDE + i - 1] + h[j * SIDE + i + 1]) / 2;
        else if (oj) far = (h[(j - 1) * SIDE + i] + h[(j + 1) * SIDE + i]) / 2;
        const d = Math.hypot(x - cx, z - cz) / radius;
        // Heaped a little at the rim, down to nothing past it, and down to the ground itself
        // at the waterline, so no lip of it hangs over the bank.
        const up = (LIFT + 0.45 * smooth((d - 0.8) / 0.12)) * (1 - smooth((d - 0.98) / 0.07)) * smooth((g - WATER_LEVEL) / 0.2);
        pos.setXYZ(j * SIDE + i, x, Math.max(g, far) + up, z);
      }
    }
    pos.needsUpdate = true;
    this.mesh.geometry.getAttribute('aGround').needsUpdate = true;
    this.mesh.geometry.computeVertexNormals();
    this.uniforms.uPushAt.value.set(cx, cz, radius);
    this.uniforms.uPushFront.value = 0;
    this.uniforms.uPushFade.value = 1;
    this.mesh.visible = true;
    this.age = 0;
  }

  /** How far out the earth is bare, as a share of the radius (above 1: all of it, ragged edge and all). */
  uncover(share: number) {
    this.uniforms.uPushFront.value = share;
  }

  update(dt: number) {
    if (this.age < 0) return;
    this.age += dt;
    this.uniforms.uPushFade.value = 1 - smooth((this.age - SCAR_LIFE) / SCAR_FADE);
    if (this.age > SCAR_LIFE + SCAR_FADE) this.hide();
  }

  hide() {
    this.age = -1;
    this.mesh.visible = false;
  }
}

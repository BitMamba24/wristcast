// The giant's body: a top-heavy colossus of layered stone plates over a dark core, with
// moss on whatever faces up, a broken stone arch and small trees on its shoulders, roots
// hanging from it, and light in its eyes, its chest and the cracks of its stone.
//
// Everything is built in code. The stones of each moving part are merged into one mesh
// (one draw, one ink shell, one shadow draw), all on one material: the tint, the moss, the
// cracks and the glow of each stone ride on vertex attributes. Pieces that break off as its
// health falls are meshes of their own. Geometry is built once and shared; whole rigs are
// kept and handed out again, so a new giant costs no shader compile and no garbage.

import * as THREE from 'three';
import { mergeGeometries, mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { sharedUniforms } from './materials';
import { addOutline, outlineMaterial } from './toon';

// ------------------------------------------------------------------ proportions (model units)

/** Hip joints above the sole, and out from the middle. */
export const HIP_Y = 1.26;
export const HIP_X = 0.56;
/** Hip to knee, knee to ankle, ankle above the sole. */
export const THIGH = 0.6;
export const SHIN = 0.52;
export const ANKLE = 0.14;
/** The body is drawn deep enough under the ground to hide all of it when it rises (model units). */
export const BURIED = 4.3;
/** The core of light in its chest, above the chest joint. */
const CORE_Y = 0.3;

// ------------------------------------------------------------------ the material

export interface GiantUniforms {
  /** 1 on a hit, fading: the rim and the cracks light up on the side that was struck. */
  uFlash: { value: number };
  uDissolve: { value: number };
  /** 0..1: how far the cracks have spread and widened (damage). */
  uCrack: { value: number };
  /** 0..1: how much of the moss and growth fire has eaten. */
  uBurn: { value: number };
  /** 0..1: the edge of the burn still glows. */
  uEmber: { value: number };
  /** 0..1: the light breaking out of it as it dies. */
  uDeath: { value: number };
  /** Colour of its light: green when calm, hot when it is nearly dead. */
  uGlow: { value: THREE.Color };
  uRune: { value: number };
  uEye: { value: number };
  uCore: { value: number };
  /** Running phase of the pulse (it quickens with rage, so it is summed, not time times a rate). */
  uPhase: { value: number };
  /** World direction the last hit came from. */
  uHitDir: { value: THREE.Vector3 };
}

export function giantUniforms(): GiantUniforms {
  return {
    uFlash: { value: 0 }, uDissolve: { value: 0 }, uCrack: { value: 0 }, uBurn: { value: 0 }, uEmber: { value: 0 }, uDeath: { value: 0 },
    uGlow: { value: new THREE.Color(0.25, 1.5, 1.05) }, uRune: { value: 1 }, uEye: { value: 1 }, uCore: { value: 1 }, uPhase: { value: 0 },
    uHitDir: { value: new THREE.Vector3(0, 0, 1) },
  };
}

// Growth (leaves) shrivels toward where it is rooted as the fire takes it, clump by clump.
const SHRIVEL_PARS = /* glsl */ `
  attribute vec3 aLook; attribute vec3 aCen; uniform float uBurn;
  float gHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }`;
const SHRIVEL = /* glsl */ `
  if (aLook.z > 0.5 && aLook.z < 1.5) {
    float gone = smoothstep(0.12, 0.5, uBurn * 1.35 - gHash(floor(aCen * 40.0)) * 0.55);
    transformed = mix(transformed, aCen, gone * 0.8);
  }`;

/**
 * Painted stone in flat bands (the bands come from the game's lighting patch), with moss
 * on what faces up, cracks of light that spread with damage, fire eating the moss, and the
 * parts that are light themselves (eyes, core, runes).
 * Vertex colour is the tint; `aLook` is (moss, cracks, kind): kind 0 stone, 1 leaf, 2 wood,
 * 3 rune, 4 eye, 5 core.
 */
function giantMaterial(u: GiantUniforms) {
  const m = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, metalness: 0, vertexColors: true });
  const own = { uDaylight: sharedUniforms.uDaylight };
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u, own);
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>\n${SHRIVEL_PARS}\nvarying vec3 vObj; varying vec3 vWN; varying vec3 vLook;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvObj = position; vWN = normalize(mat3(modelMatrix) * normal); vLook = aLook;\n${SHRIVEL}`);
    sh.fragmentShader = sh.fragmentShader
      .replace(
        '#include <common>',
        /* glsl */ `#include <common>
        uniform float uFlash, uDissolve, uCrack, uBurn, uEmber, uDeath, uRune, uEye, uCore, uPhase, uDaylight;
        uniform vec3 uGlow, uHitDir;
        varying vec3 vObj; varying vec3 vWN; varying vec3 vLook;
        float mHash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
        float mNoise(vec3 p) {
          vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(mix(mHash(i), mHash(i + vec3(1,0,0)), f.x), mix(mHash(i + vec3(0,1,0)), mHash(i + vec3(1,1,0)), f.x), f.y),
                     mix(mix(mHash(i + vec3(0,0,1)), mHash(i + vec3(1,0,1)), f.x), mix(mHash(i + vec3(0,1,1)), mHash(i + vec3(1,1,1)), f.x), f.y), f.z);
        }
        float gVein = 0.0; float gEmber = 0.0; float gGlow = 0.0; float gDn = 1.0;`,
      )
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        if (uDissolve > 0.001) {
          gDn = mNoise(vObj * 4.2) * 0.7 + mNoise(vObj * 11.0) * 0.3;
          if (gDn < uDissolve) discard;
        }
        float kind = vLook.z;
        float isStone = 1.0 - step(0.5, kind);
        float isSoft = step(0.5, kind) * (1.0 - step(2.5, kind));
        gGlow = step(2.5, kind);
        // Painted stone: broad soft patches and faint beds, as layered rock has. No speckle.
        float blot = smoothstep(0.35, 0.65, mNoise(vObj * 2.2));
        float wide = mNoise(vObj * 1.3 + 2.0);
        diffuseColor.rgb *= 0.86 + 0.24 * blot;
        diffuseColor.rgb *= 1.0 - 0.11 * isStone * smoothstep(0.4, 0.48, abs(fract(vObj.y * 2.7 + wide * 1.1) - 0.5));
        // Moss on everything that faces up, with a ragged edge.
        float fine = mNoise(vObj * 9.0);
        float mossN = mNoise(vObj * 3.1) * 0.65 + fine * 0.35;
        float moss = smoothstep(0.3, 0.38, vWN.y + (mossN - 0.5) * 1.1) * vLook.x * isStone;
        // Fire eats the moss and the growth from a ragged front, and leaves it charred.
        float front = -1.0, burnt = 0.0;
        if (uBurn > 0.001) {
          front = uBurn * 1.25 - (mNoise(vObj * 1.9 + 11.0) * 0.7 + mossN * 0.3);
          burnt = smoothstep(-0.03, 0.03, front);
        }
        vec3 mossCol = mix(vec3(0.12, 0.4, 0.11), vec3(0.4, 0.7, 0.17), blot);
        vec3 charCol = vec3(0.075, 0.06, 0.055);
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(mossCol, charCol, burnt), moss);
        diffuseColor.rgb = mix(diffuseColor.rgb, charCol * (0.8 + 0.6 * blot), isSoft * burnt * 0.92);
        gEmber = (1.0 - smoothstep(0.0, 0.07, abs(front))) * uEmber * max(moss, isSoft);
        // Cracks in the bare stone: few and thin when it is whole, wide and everywhere when it is not.
        float line = abs(mNoise(vObj * 2.6 + 7.0) + (fine - 0.5) * 0.2 - 0.5);
        float cw = mix(0.008, 0.024, uCrack) + 0.035 * uDeath;
        float cracked = smoothstep(mix(0.6, 0.1, uCrack), mix(0.72, 0.28, uCrack), wide) * vLook.y * isStone * (1.0 - moss * (1.0 - burnt));
        gVein = smoothstep(cw, cw * 0.3, line) * cracked;
        diffuseColor.rgb *= 1.0 - 0.6 * smoothstep(cw * 3.2, cw, line) * cracked;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.015), gGlow);`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        /* glsl */ `#include <emissivemap_fragment>
        // A little self-light, so a giant with the sun behind it is not a black shape.
        totalEmissiveRadiance += diffuseColor.rgb * 0.16 * uDaylight;
        vec3 hot = mix(uGlow, vec3(2.3, 2.0, 1.5), uDeath);
        float pulse = 0.78 + 0.22 * sin(uPhase + vObj.y * 3.0);
        totalEmissiveRadiance += hot * gVein * pulse * (0.7 + 0.5 * uCrack + 1.5 * uDeath);
        // Far away the eyes and the core are a few pixels: they burn harder there, so they are what is seen first.
        float farK = 1.0 + 1.5 * smoothstep(30.0, 110.0, length(vViewPosition));
        float part = kind < 3.5 ? uRune * pulse : (kind < 4.5 ? uEye : uCore) * farK;
        totalEmissiveRadiance += hot * vColor.rgb * part * gGlow;
        totalEmissiveRadiance += vec3(2.4, 0.75, 0.12) * gEmber;
        // A hit lights the cracks and the grazing facets on the side it came from. The broad faces keep their shading.
        float grazing = 1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
        float facing = 0.3 + 0.7 * smoothstep(-0.35, 0.55, dot(vWN, uHitDir));
        totalEmissiveRadiance += vec3(1.1, 0.81, 0.42) * uFlash * facing * (0.10 + 0.65 * smoothstep(0.55, 0.95, grazing) + 1.1 * gVein);
        if (uDissolve > 0.001) totalEmissiveRadiance += vec3(0.7, 3.2, 1.4) * smoothstep(uDissolve + 0.1, uDissolve, gDn);`,
      )
      // Its lights carry through the haze: the eyes are what is seen first from across the valley.
      .replace('#include <fog_fragment>', `vec3 gPreFog = gl_FragColor.rgb;\n#include <fog_fragment>\ngl_FragColor.rgb = mix(gl_FragColor.rgb, gPreFog, 0.65 * max(gGlow, gVein));`);
  };
  m.customProgramCacheKey = () => 'giant1';
  return m;
}

// ------------------------------------------------------------------ shapes

const cache = new Map<string, THREE.BufferGeometry>();
function cached(key: string, make: () => THREE.BufferGeometry): THREE.BufferGeometry {
  let g = cache.get(key);
  if (!g) cache.set(key, (g = make()));
  return g;
}

/** Welds a shape and gives it soft normals: every stone is rounded, none comes apart under the ink shell. */
function finish(g: THREE.BufferGeometry) {
  g.deleteAttribute('uv');
  g.deleteAttribute('normal');
  const w = mergeVertices(g, 1e-4);
  w.computeVertexNormals();
  return w;
}

/** Big soft lumps on a unit shape. */
function lump(x: number, y: number, z: number, seed: number) {
  const a = Math.sin(x * 2.1 + seed * 1.7) * Math.cos(y * 1.9 + seed) + Math.sin(z * 2.3 - seed * 0.6) * Math.cos(x * 1.3 + y * 1.1);
  const b = Math.sin(x * 4.7 + y * 3.9 + seed * 2.3) * Math.sin(z * 4.3 - seed);
  return 1 + 0.07 * a + 0.03 * b;
}

/** A river-worn boulder. */
function boulder(seed: number, detail = 2) {
  return cached(`b${seed},${detail}`, () => {
    const g = new THREE.IcosahedronGeometry(1, detail);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      const x = gp.getX(i), y = gp.getY(i), z = gp.getZ(i);
      const k = lump(x, y, z, seed);
      gp.setXYZ(i, x * k, y * k, z * k);
    }
    return finish(g);
  });
}

/**
 * A plate or block of stone: a box pushed toward a rounded shape (`round` 2 is a ball, 8
 * nearly a brick), lumpy, and narrower toward the top by `taper` (0.8 makes a tooth).
 */
function slab(seed: number, round = 4, seg = 3, taper = 0) {
  return cached(`s${seed},${round},${seg},${taper}`, () => {
    const g = new THREE.BoxGeometry(2, 2, 2, seg, seg, seg);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      const x = gp.getX(i), y = gp.getY(i), z = gp.getZ(i);
      const l = Math.pow(Math.abs(x) ** round + Math.abs(y) ** round + Math.abs(z) ** round, 1 / round);
      const qx = x / l, qy = y / l, qz = z / l;
      const k = lump(qx, qy, qz, seed);
      const t = 1 - taper * (qy + 1) * 0.5;
      gp.setXYZ(i, qx * k * t, qy * k, qz * k * t);
    }
    return finish(g);
  });
}

/** A root or vine hanging from its top end at the origin, wandering as it goes down. Unit length. */
function root(seed: number) {
  return cached(`r${seed}`, () => {
    const g = new THREE.CylinderGeometry(1, 0.25, 1, 5, 5, true);
    g.translate(0, -0.5, 0);
    const gp = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < gp.count; i++) {
      const y = gp.getY(i);
      const t = -y;
      gp.setX(i, gp.getX(i) * 0.05 + Math.sin(t * 3.1 + seed) * 0.12 * t);
      gp.setZ(i, gp.getZ(i) * 0.05 + Math.cos(t * 2.3 + seed * 1.7) * 0.1 * t);
    }
    return finish(g);
  });
}

/** A clump of round leaves, like the bushes of the valley. */
function tuft() {
  return cached('tuft', () => {
    const parts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 4; i++) {
      const a = i * 1.7;
      const p = new THREE.IcosahedronGeometry(i === 0 ? 0.2 : 0.14, 1);
      p.translate(i === 0 ? 0 : Math.cos(a) * 0.14, i === 0 ? 0.12 : 0.07, i === 0 ? 0 : Math.sin(a) * 0.14);
      parts.push(p);
    }
    const g = mergeGeometries(parts)!;
    for (const p of parts) p.dispose();
    return finish(g);
  });
}
const cone = () => cached('cone', () => finish(new THREE.ConeGeometry(1, 1, 7, 1).translate(0, 0.5, 0)));
const trunk = () => cached('trunk', () => finish(new THREE.CylinderGeometry(0.7, 1, 1, 6, 1).translate(0, 0.5, 0)));
const leafBall = () => cached('leaf', () => finish(new THREE.IcosahedronGeometry(1, 1)));
const stroke = () => cached('stroke', () => finish(new THREE.BoxGeometry(1, 1, 1)));
const lens = () => cached('lens', () => finish(new THREE.IcosahedronGeometry(1, 2)));

// ------------------------------------------------------------------ putting stones together

type V3 = [number, number, number];
const col = (hex: string) => new THREE.Color(hex);
// Darker and cooler than the cottages and the ruins, so it reads as one heavy thing against the meadow.
const DARK = col('#55565f');
const STONE = col('#8d8a85');
const PALE = col('#b9b2a2');
const WARM = col('#c6bda8');
const PIT = col('#0b0f12');
const TOOTH = col('#ded6c2');
const LEAF = col('#4aa838');
const LEAF2 = col('#35903a');
const PINE = col('#27805a');
const BARK = col('#6b4a31');
const ROOT = col('#5d4a34');
const LIGHT = col('#ffffff');

export interface RubbleAnchor {
  x: number;
  y: number;
  z: number;
  /** Radius of the chunk it becomes (model units). */
  size: number;
  color: THREE.Color;
}

interface Look {
  /** Half-sizes. */
  s: V3 | number;
  c: THREE.Color;
  r?: V3;
  moss?: number;
  veins?: number;
  /** 0 stone, 1 leaf, 2 wood, 3 rune, 4 eye, 5 core. */
  kind?: number;
  /** Becomes a chunk of rubble this big when the giant falls apart. */
  rubble?: number;
  /** Where growth is rooted (it shrivels to this point). */
  cen?: V3;
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3();

/** Collects the stones of one moving part and merges them into one geometry. */
class Sculpt {
  private geos: THREE.BufferGeometry[] = [];
  readonly anchors: RubbleAnchor[] = [];
  /** A frame the next stones are placed in (for runes laid on a tilted plate). */
  private frame: THREE.Matrix4 | null = null;

  add(geo: THREE.BufferGeometry, at: V3, o: Look) {
    const s = typeof o.s === 'number' ? ([o.s, o.s, o.s] as V3) : o.s;
    _e.set(o.r?.[0] ?? 0, o.r?.[1] ?? 0, o.r?.[2] ?? 0);
    _m.compose(_p.set(at[0], at[1], at[2]), _q.setFromEuler(_e), _s.set(s[0], s[1], s[2]));
    if (this.frame) _m.premultiply(this.frame);
    const g = geo.clone();
    g.applyMatrix4(_m);
    const n = g.getAttribute('position').count;
    const color = new Float32Array(n * 3);
    const look = new Float32Array(n * 3);
    const cen = new Float32Array(n * 3);
    const kind = o.kind ?? 0;
    _p.set(o.cen?.[0] ?? at[0], o.cen?.[1] ?? at[1], o.cen?.[2] ?? at[2]);
    if (this.frame) _p.applyMatrix4(this.frame);
    for (let i = 0; i < n; i++) {
      color.set([o.c.r, o.c.g, o.c.b], i * 3);
      look.set([o.moss ?? 0, o.veins ?? 0, kind], i * 3);
      cen.set([_p.x, _p.y, _p.z], i * 3);
    }
    g.setAttribute('color', new THREE.BufferAttribute(color, 3));
    g.setAttribute('aLook', new THREE.BufferAttribute(look, 3));
    g.setAttribute('aCen', new THREE.BufferAttribute(cen, 3));
    this.geos.push(g);
    if (o.rubble) {
      _p.set(at[0], at[1], at[2]);
      if (this.frame) _p.applyMatrix4(this.frame);
      this.anchors.push({ x: _p.x, y: _p.y, z: _p.z, size: o.rubble, color: kind === 1 ? LEAF2 : o.c });
    }
    return this;
  }

  /** Places what `fn` adds in a frame at `at`, turned by `r`. */
  within(at: V3, r: V3, fn: () => void) {
    const before = this.frame;
    const f = new THREE.Matrix4().compose(new THREE.Vector3(...at), new THREE.Quaternion().setFromEuler(new THREE.Euler(...r)), new THREE.Vector3(1, 1, 1));
    this.frame = before ? before.clone().multiply(f) : f;
    fn();
    this.frame = before;
  }

  build() {
    const g = mergeGeometries(this.geos)!;
    for (const x of this.geos) x.dispose();
    this.geos.length = 0;
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  }
}

/** A hanging root. */
function hang(S: Sculpt, seed: number, at: V3, len: number, thick = 1) {
  S.add(root(seed), at, { s: [thick, len, thick], c: ROOT, kind: 2 });
}
/** A clump of leaves rooted at `at`. */
function bush(S: Sculpt, at: V3, k: number, turn = 0, c = LEAF) {
  S.add(tuft(), at, { s: k, r: [0, turn, 0], c, kind: 1, cen: at });
}
/** A small pine: a trunk and three tiers. */
function pine(S: Sculpt, at: V3, h: number, lean: V3 = [0, 0, 0]) {
  S.within(at, lean, () => {
    S.add(trunk(), [0, 0, 0], { s: [0.045 * h, 0.5 * h, 0.045 * h], c: BARK, kind: 2 });
    const tiers: [number, number, number][] = [[0.22, 0.3, 0.46], [0.42, 0.24, 0.4], [0.62, 0.17, 0.38]];
    for (const [y, r, hh] of tiers) S.add(cone(), [0, y * h, 0], { s: [r * h, hh * h, r * h], c: PINE, kind: 1, cen: [0, y * h, 0] });
  });
}
/** A small round tree: a trunk and three leafy lumps. */
function roundTree(S: Sculpt, at: V3, h: number, lean: V3 = [0, 0, 0]) {
  S.within(at, lean, () => {
    S.add(trunk(), [0, 0, 0], { s: [0.05 * h, 0.6 * h, 0.05 * h], c: BARK, kind: 2 });
    S.add(leafBall(), [0, 0.78 * h, 0], { s: [0.3 * h, 0.26 * h, 0.3 * h], c: LEAF, kind: 1, cen: [0, 0.55 * h, 0] });
    S.add(leafBall(), [0.2 * h, 0.62 * h, 0.06 * h], { s: 0.2 * h, c: LEAF2, kind: 1, cen: [0, 0.55 * h, 0] });
    S.add(leafBall(), [-0.17 * h, 0.66 * h, -0.1 * h], { s: 0.19 * h, c: LEAF2, kind: 1, cen: [0, 0.55 * h, 0] });
  });
}

// Runes: a few strokes each, drawn in a unit square. Made up for this game.
const GLYPHS: [number, number, number, number][][] = [
  [[-0.3, -0.5, -0.3, 0.5], [-0.3, 0.5, 0.3, 0.1], [0.3, 0.1, -0.3, -0.1]],
  [[0, -0.5, 0, 0.5], [0, 0.2, 0.35, 0.5], [0, 0.2, -0.35, 0.5]],
  [[-0.3, 0.5, 0.3, -0.5], [0.3, 0.5, -0.3, -0.5]],
  [[-0.3, -0.5, 0, 0.5], [0, 0.5, 0.3, -0.5], [-0.17, -0.05, 0.17, -0.05]],
  [[-0.25, 0.5, -0.25, -0.5], [-0.25, -0.5, 0.3, -0.2], [0.3, -0.2, -0.25, 0.1]],
  [[0, 0.5, -0.3, 0], [-0.3, 0, 0, -0.5], [0, -0.5, 0.3, 0], [0.3, 0, 0, 0.5]],
];
/** A rune cut into a face: `at` and `r` place the face, the strokes lie in its x-y plane. */
function rune(S: Sculpt, glyph: number, at: V3, r: V3, size: number, bright = 1) {
  const c = LIGHT.clone().multiplyScalar(bright);
  S.within(at, r, () => {
    for (const [x0, y0, x1, y1] of GLYPHS[glyph % GLYPHS.length]) {
      const len = Math.hypot(x1 - x0, y1 - y0) * size;
      S.add(stroke(), [((x0 + x1) / 2) * size, ((y0 + y1) / 2) * size, 0], { s: [len + size * 0.1, size * 0.11, size * 0.09], r: [0, 0, Math.atan2(y1 - y0, x1 - x0)], c, kind: 3 });
    }
  });
}

// ------------------------------------------------------------------ the body, part by part

export type BoneName = 'hips' | 'chest' | 'head' | 'jaw' | 'armL' | 'armR' | 'foreL' | 'foreR' | 'legL' | 'legR' | 'shinL' | 'shinR' | 'footL' | 'footR';

interface PartGeo {
  geo: THREE.BufferGeometry;
  anchors: RubbleAnchor[];
}
interface ShedGeo extends PartGeo {
  bone: BoneName;
  /** Breaks off when the damage stage reaches this (1: under 75% health, 2: under 50%, 3: under 25%). */
  stage: number;
}

interface GiantGeo {
  bones: Record<BoneName, PartGeo>;
  shed: ShedGeo[];
}

function part(build: (S: Sculpt) => void): PartGeo {
  const S = new Sculpt();
  build(S);
  return { geo: S.build(), anchors: S.anchors };
}

let giantGeo: GiantGeo | null = null;
function buildGeometry(): GiantGeo {
  if (giantGeo) return giantGeo;
  const bones = {} as Record<BoneName, PartGeo>;
  const shed: ShedGeo[] = [];

  // Hips: a dark pelvis under a narrow waist, with plates hung round it like a belt.
  bones.hips = part((S) => {
    S.add(boulder(5), [0, 0.02, 0], { s: [0.84, 0.4, 0.6], c: DARK, moss: 0.3, veins: 1, rubble: 0.5 });
    S.add(slab(6, 3), [0, 0.32, 0.02], { s: [0.62, 0.32, 0.5], c: DARK, moss: 0.1, veins: 1, rubble: 0.4 });
    S.add(slab(8, 5), [0, -0.12, 0.54], { s: [0.32, 0.36, 0.1], r: [-0.14, 0, 0], c: PALE, moss: 0.4, veins: 0.4, rubble: 0.3 });
    S.add(slab(9, 5), [-0.76, 0.04, 0.04], { s: [0.17, 0.3, 0.38], r: [0, 0, 0.12], c: STONE, moss: 0.6, veins: 0.5, rubble: 0.3 });
    S.add(slab(10, 5), [0.76, 0.04, 0.04], { s: [0.17, 0.3, 0.38], r: [0, 0, -0.12], c: STONE, moss: 0.6, veins: 0.5, rubble: 0.3 });
    S.add(slab(12, 5), [0, -0.06, -0.52], { s: [0.38, 0.32, 0.12], r: [0.16, 0, 0], c: STONE, moss: 0.8, veins: 0.4, rubble: 0.3 });
    rune(S, 5, [0, -0.1, 0.655], [-0.14, 0, 0], 0.26);
    hang(S, 1, [-0.3, -0.36, 0.5], 0.42);
    hang(S, 2, [0.33, -0.38, 0.48], 0.58);
    hang(S, 3, [0.08, -0.3, -0.58], 0.5);
    hang(S, 4, [-0.7, -0.2, 0.2], 0.36);
  });

  // Chest: a barrel of dark stone leaning forward, plated in paler rock, a mossy hump behind
  // and yokes of stone that rise higher than the head. The core shows between the chest plates.
  bones.chest = part((S) => {
    S.add(boulder(3, 3), [0, 0.52, 0], { s: [1.06, 0.72, 0.8], r: [0.15, 0, 0], c: DARK, moss: 0.2, veins: 1, rubble: 0.62 });
    S.add(boulder(7, 3), [0, 0.98, -0.38], { s: [1.02, 0.52, 0.68], r: [-0.3, 0, 0], c: STONE, moss: 1, veins: 0.3, rubble: 0.6 });
    for (const sd of [-1, 1]) {
      // Yokes.
      S.add(boulder(9 + sd), [sd * 0.8, 1.02, -0.04], { s: [0.58, 0.42, 0.58], c: STONE, moss: 1, veins: 0.3, rubble: 0.5 });
      // Chest plates, turned outward, with a gap between them.
      S.add(slab(20 + sd, 4.5), [sd * 0.52, 0.78, 0.6], { s: [0.44, 0.3, 0.16], r: [0.1, sd * 0.38, sd * 0.1], c: PALE, moss: 0.35, veins: 0.6, rubble: 0.4 });
      // Belly plates.
      S.add(slab(24 + sd, 5), [sd * 0.5, 0.1, 0.6], { s: [0.22, 0.24, 0.13], r: [-0.06, sd * 0.36, sd * -0.12], c: STONE, moss: 0.2, veins: 0.6, rubble: 0.3 });
      // Side plates over the ribs.
      S.add(slab(27 + sd, 5), [sd * 0.98, 0.4, 0.16], { s: [0.15, 0.34, 0.44], r: [0, 0, sd * -0.14], c: STONE, moss: 0.4, veins: 0.5, rubble: 0.3 });
      hang(S, 6 + sd, [sd * 0.78, 0.32, 0.5], 0.5);
      hang(S, 9 + sd, [sd * 0.42, 0.72, -1.0], 0.62);
    }
    S.add(slab(30, 5), [0, -0.12, 0.62], { s: [0.3, 0.11, 0.12], c: STONE, moss: 0.2, veins: 0.6 });
    // Collar under the chin.
    S.add(slab(31, 4), [0, 1.04, 0.5], { s: [0.5, 0.12, 0.2], r: [-0.5, 0, 0], c: PALE, moss: 0.6, veins: 0.3, rubble: 0.3 });
    // Neck.
    S.add(slab(36, 3, 2), [0, 1.1, 0.2], { s: [0.3, 0.2, 0.3], c: DARK, veins: 0.6 });
    // Plates down the back, each lapped over the next.
    S.add(slab(32, 5), [0, 0.92, -0.9], { s: [0.54, 0.3, 0.14], r: [-0.25, 0, 0], c: STONE, moss: 0.9, veins: 0.3, rubble: 0.4 });
    S.add(slab(33, 5), [0, 0.5, -0.84], { s: [0.46, 0.28, 0.13], r: [0.06, 0, 0], c: PALE, moss: 0.7, veins: 0.4, rubble: 0.35 });
    S.add(slab(34, 5), [0, 0.12, -0.7], { s: [0.4, 0.24, 0.12], r: [0.3, 0, 0], c: STONE, moss: 0.6, veins: 0.4, rubble: 0.3 });
    // The core: a ball of light deep in the chest, ringed with small stones.
    S.add(slab(40, 3, 2), [0, CORE_Y, 0.62], { s: [0.4, 0.4, 0.12], c: PIT });
    S.add(lens(), [0, CORE_Y, 0.7], { s: [0.25, 0.25, 0.13], c: LIGHT, kind: 5 });
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + 0.3;
      S.add(boulder(41 + i, 1), [Math.cos(a) * 0.32, CORE_Y + Math.sin(a) * 0.32, 0.74], { s: [0.1, 0.1, 0.09], c: i % 2 ? DARK : STONE, veins: 0.5 });
    }
    // Moss clumps on the hump and the yokes.
    bush(S, [-0.34, 1.44, -0.5], 1.3, 0.4);
    bush(S, [0.32, 1.47, -0.56], 1.5, 2.1, LEAF2);
    bush(S, [0, 1.4, -0.84], 1.1, 4);
    bush(S, [0.3, 1.38, 0.2], 0.8, 1.2);
    bush(S, [-0.5, 1.36, 0.22], 0.7, 3.3, LEAF2);
    rune(S, 0, [-0.52, 0.8, 0.77], [0.1, -0.38, -0.1], 0.2, 0.9);
    rune(S, 3, [0.52, 0.8, 0.77], [0.1, 0.38, 0.1], 0.2, 0.9);
  });

  // Three bars of stone caged over the core: the last thing to break (under a quarter health).
  shed.push({ bone: 'chest', stage: 3, ...part((S) => {
    for (const x of [-0.14, 0, 0.14]) S.add(slab(60 + Math.round(x * 10), 5, 2), [x, CORE_Y + Math.abs(x) * 0.2, 0.85], { s: [0.04, 0.36 - Math.abs(x) * 0.5, 0.05], r: [0.06, 0, x * 0.8], c: PALE, moss: 0.2, veins: 0.3, rubble: 0.22 });
  }) });

  // The ridge of standing stones along its back (under half health).
  shed.push({ bone: 'chest', stage: 2, ...part((S) => {
    S.add(slab(70, 3, 2, 0.75), [0, 1.62, -0.56], { s: [0.16, 0.34, 0.12], r: [-0.35, 0, 0.05], c: DARK, moss: 0.5, veins: 0.6, rubble: 0.3 });
    S.add(slab(71, 3, 2, 0.75), [-0.36, 1.5, -0.62], { s: [0.13, 0.26, 0.1], r: [-0.4, 0, 0.3], c: STONE, moss: 0.5, veins: 0.6, rubble: 0.26 });
    S.add(slab(72, 3, 2, 0.75), [0.34, 1.52, -0.66], { s: [0.13, 0.28, 0.1], r: [-0.42, 0, -0.28], c: STONE, moss: 0.5, veins: 0.6, rubble: 0.26 });
    S.add(slab(73, 3, 2, 0.75), [0, 1.24, -1.02], { s: [0.14, 0.26, 0.11], r: [-0.8, 0, 0], c: DARK, moss: 0.5, veins: 0.6, rubble: 0.26 });
    S.add(slab(74, 3, 2, 0.75), [0, 0.76, -1.06], { s: [0.12, 0.2, 0.1], r: [-1.1, 0, 0], c: STONE, moss: 0.4, veins: 0.6, rubble: 0.22 });
  }) });

  // A broken arch of the old stone circles on its left shoulder: the first thing to fall (under three quarters).
  shed.push({ bone: 'chest', stage: 1, ...part((S) => {
    S.within([-0.9, 1.36, -0.1], [0.05, 0.35, 0.08], () => {
      S.add(slab(80, 7, 2), [-0.24, 0.38, 0], { s: [0.11, 0.4, 0.1], c: WARM, moss: 0.7, veins: 0.2, rubble: 0.3 });
      S.add(slab(81, 7, 2), [0.24, 0.36, 0], { s: [0.11, 0.38, 0.1], r: [0, 0, -0.04], c: WARM, moss: 0.7, veins: 0.2, rubble: 0.3 });
      S.add(slab(82, 7, 2), [0.02, 0.83, 0], { s: [0.42, 0.085, 0.13], r: [0, 0, 0.05], c: PALE, moss: 0.9, veins: 0.2, rubble: 0.3 });
      // A fallen stone leaning on the standing ones.
      S.add(slab(83, 7, 2), [-0.5, 0.2, 0.14], { s: [0.09, 0.26, 0.09], r: [0.2, 0, 0.55], c: WARM, moss: 0.8, veins: 0.2, rubble: 0.24 });
      bush(S, [0.02, 0.9, 0], 0.7, 1);
      hang(S, 21, [0.3, 0.76, 0.1], 0.4, 0.8);
      rune(S, 2, [-0.24, 0.42, 0.105], [0, 0, 0], 0.13, 0.8);
      rune(S, 4, [0.24, 0.4, 0.105], [0, 0, 0], 0.13, 0.8);
    });
  }) });

  // Small trees rooted in the moss of its right shoulder (under half health).
  shed.push({ bone: 'chest', stage: 2, ...part((S) => {
    pine(S, [0.92, 1.36, -0.16], 1.0, [0.06, 0, -0.08]);
    pine(S, [0.62, 1.38, -0.42], 0.62, [-0.1, 0, 0.05]);
    roundTree(S, [1.12, 1.3, 0.16], 0.6, [0.1, 0, -0.2]);
    bush(S, [0.74, 1.38, 0.1], 0.9, 2.2);
    // What is left of them goes down as leaves and splinters.
    S.anchors.push({ x: 0.92, y: 1.7, z: -0.16, size: 0.2, color: PINE }, { x: 0.62, y: 1.6, z: -0.42, size: 0.16, color: PINE }, { x: 1.12, y: 1.6, z: 0.16, size: 0.18, color: LEAF2 });
  }) });

  // Head: a wedge of pale stone sunk between the shoulders, a heavy brow angled down to the
  // middle, two slits of light in deep sockets.
  bones.head = part((S) => {
    S.add(slab(11, 3), [0, 0.14, 0.02], { s: [0.44, 0.34, 0.46], c: PALE, moss: 0.8, veins: 0.4, rubble: 0.4 });
    S.add(slab(14, 4), [0, 0.2, -0.36], { s: [0.38, 0.28, 0.22], c: STONE, moss: 1, veins: 0.2, rubble: 0.3 });
    for (const sd of [-1, 1]) {
      S.add(slab(13 + sd, 4), [sd * 0.22, 0.3, 0.32], { s: [0.27, 0.105, 0.24], r: [0.34, 0, sd * 0.3], c: STONE, moss: 0.5, veins: 0.3, rubble: 0.24 });
      S.add(slab(16 + sd, 4, 2), [sd * 0.2, 0.125, 0.4], { s: [0.17, 0.1, 0.08], c: PIT });
      S.add(lens(), [sd * 0.2, 0.12, 0.462], { s: [0.125, 0.048, 0.032], r: [0, 0, sd * 0.32], c: LIGHT, kind: 4 });
      S.add(slab(18 + sd, 4), [sd * 0.31, -0.03, 0.3], { s: [0.15, 0.14, 0.2], c: STONE, moss: 0.2, veins: 0.4, rubble: 0.2 });
    }
    S.add(slab(19, 4, 2), [0, 0.09, 0.47], { s: [0.07, 0.15, 0.08], c: STONE, veins: 0.3 });
    S.add(slab(22, 5, 2), [0, -0.09, 0.42], { s: [0.27, 0.055, 0.1], c: DARK, veins: 0.3 });
    // Upper teeth.
    for (const x of [-0.15, -0.05, 0.05, 0.15]) S.add(slab(90, 3, 2, 0.8), [x, -0.165, 0.47], { s: [0.035, 0.05, 0.035], r: [Math.PI, 0, 0], c: TOOTH });
    // The light in its throat, seen when the jaw drops.
    S.add(lens(), [0, -0.2, 0.26], { s: [0.2, 0.07, 0.15], c: col('#b8b8b8'), kind: 4 });
    bush(S, [0.06, 0.48, -0.14], 1.0, 0.7);
    bush(S, [-0.22, 0.44, -0.28], 0.75, 2.6, LEAF2);
    rune(S, 1, [0, 0.33, 0.505], [-0.3, 0, 0], 0.13);
  });
  bones.jaw = part((S) => {
    S.add(slab(15, 4), [0, -0.13, 0.2], { s: [0.34, 0.11, 0.3], c: STONE, moss: 0.1, veins: 0.4, rubble: 0.26 });
    S.add(slab(23, 4, 2), [0, -0.2, 0.37], { s: [0.2, 0.09, 0.12], c: DARK, veins: 0.4 });
    for (const x of [-0.2, -0.07, 0.07, 0.2]) S.add(slab(91, 3, 2, 0.8), [x, 0.0, 0.44], { s: [0.038, 0.07, 0.038], c: TOOTH });
    for (const sd of [-1, 1]) S.add(slab(92, 3, 2, 0.8), [sd * 0.29, 0.05, 0.36], { s: [0.055, 0.15, 0.055], r: [0, 0, sd * -0.16], c: TOOTH });
    hang(S, 11, [-0.22, -0.24, 0.2], 0.3, 0.7);
    hang(S, 13, [0.24, -0.24, 0.16], 0.36, 0.7);
  });

  // Horns of standing stone, one long, one broken short (under a quarter health).
  shed.push({ bone: 'head', stage: 3, ...part((S) => {
    S.add(slab(93, 3, 2, 0.7), [0.42, 0.5, -0.06], { s: [0.11, 0.36, 0.11], r: [-0.3, 0, -0.55], c: DARK, moss: 0.4, veins: 0.5, rubble: 0.24 });
    S.add(slab(94, 3, 2, 0.35), [-0.42, 0.42, -0.06], { s: [0.12, 0.2, 0.12], r: [-0.3, 0, 0.55], c: DARK, moss: 0.4, veins: 0.5, rubble: 0.2 });
  }) });

  for (const sd of [-1, 1]) {
    const L = sd < 0;
    // Upper arm: a great round shoulder under a tilted plate with a spur, a dark arm below.
    bones[L ? 'armL' : 'armR'] = part((S) => {
      S.add(slab(17 + sd, 2.7, 4), [sd * 0.1, 0.04, 0], { s: [0.5, 0.46, 0.5], r: [0, 0, sd * -0.2], c: STONE, moss: 1, veins: 0.4, rubble: 0.56 });
      S.add(slab(35 + sd, 4), [sd * 0.34, 0.3, 0], { s: [0.4, 0.15, 0.46], r: [0, 0, sd * -0.45], c: PALE, moss: 0.9, veins: 0.3, rubble: 0.36 });
      S.add(slab(38 + sd, 3, 2, 0.75), [sd * 0.66, 0.36, 0], { s: [0.1, 0.24, 0.1], r: [0, 0, sd * -1.0], c: DARK, moss: 0.3, veins: 0.4, rubble: 0.2 });
      S.add(slab(19 + sd, 3.5), [sd * 0.16, -0.52, 0], { s: [0.29, 0.46, 0.31], c: DARK, moss: 0.2, veins: 1, rubble: 0.42 });
      S.add(boulder(50 + sd), [sd * 0.2, -0.98, -0.02], { s: [0.27, 0.24, 0.27], c: STONE, moss: 0.3, veins: 0.5, rubble: 0.26 });
      hang(S, 14 + sd, [sd * 0.38, -0.2, 0.2], 0.55);
      hang(S, 17 + sd, [sd * 0.3, -0.3, -0.24], 0.4, 0.8);
      bush(S, [sd * 0.2, 0.5, -0.12], 1.0, sd);
    });
    // Forearm and fist: bigger than the upper arm, banded with rune-cut plates.
    bones[L ? 'foreL' : 'foreR'] = part((S) => {
      S.add(slab(23 + sd, 3.5, 3, 0.25), [0, -0.42, 0], { s: [0.38, 0.5, 0.4], c: STONE, moss: 0.3, veins: 0.6, rubble: 0.48 });
      S.add(slab(43 + sd, 5), [0, -0.38, 0.33], { s: [0.27, 0.3, 0.1], c: PALE, moss: 0.2, veins: 0.3, rubble: 0.3 });
      S.add(slab(46 + sd, 5), [sd * 0.33, -0.4, 0], { s: [0.1, 0.3, 0.27], c: PALE, moss: 0.3, veins: 0.3, rubble: 0.3 });
      S.add(slab(29 + sd, 2.8, 4), [0, -1.02, 0.05], { s: [0.47, 0.4, 0.5], c: STONE, moss: 0.5, veins: 0.6, rubble: 0.56 });
      for (let k = 0; k < 4; k++) S.add(slab(51 + k, 4, 2), [(k - 1.5) * 0.22, -1.26, 0.4], { s: [0.105, 0.14, 0.15], c: DARK, veins: 0.4, rubble: k % 2 ? 0.16 : 0 });
      S.add(slab(55, 4, 2), [sd * -0.44, -0.98, 0.28], { s: [0.13, 0.2, 0.16], c: DARK, veins: 0.4 });
      rune(S, L ? 4 : 2, [0, -0.26, 0.435], [0, 0, 0], 0.15);
      rune(S, L ? 1 : 0, [0, -0.5, 0.435], [0, 0, 0], 0.15);
      hang(S, 20 + sd, [sd * 0.2, -0.1, -0.3], 0.5, 0.8);
    });
    // Legs: short and thick. Thigh, shin, and a broad foot that stays flat on the ground.
    bones[L ? 'legL' : 'legR'] = part((S) => {
      S.add(boulder(31 + sd), [0, -0.3, 0.02], { s: [0.4, 0.42, 0.42], c: DARK, moss: 0.2, veins: 0.9, rubble: 0.46 });
      S.add(slab(56 + sd, 5), [sd * 0.05, -0.26, 0.35], { s: [0.27, 0.27, 0.1], r: [-0.1, 0, 0], c: STONE, moss: 0.4, veins: 0.4, rubble: 0.3 });
      S.add(slab(59 + sd, 5), [sd * 0.37, -0.2, 0], { s: [0.11, 0.3, 0.3], c: STONE, moss: 0.5, veins: 0.4, rubble: 0.26 });
    });
    bones[L ? 'shinL' : 'shinR'] = part((S) => {
      S.add(boulder(62 + sd), [0, 0, 0.2], { s: [0.21, 0.2, 0.17], c: PALE, moss: 0.3, veins: 0.3, rubble: 0.2 });
      S.add(slab(37 + sd, 3.5, 3, 0.2), [0, -0.27, 0], { s: [0.33, 0.33, 0.36], c: STONE, moss: 0.5, veins: 0.5, rubble: 0.44 });
      S.add(slab(65 + sd, 5), [0, -0.25, 0.31], { s: [0.24, 0.24, 0.09], c: PALE, moss: 0.3, veins: 0.3, rubble: 0.26 });
      hang(S, 23 + sd, [sd * 0.3, -0.05, -0.2], 0.34, 0.7);
    });
    bones[L ? 'footL' : 'footR'] = part((S) => {
      S.add(slab(41 + sd, 3.5), [0, 0.0, 0.14], { s: [0.42, 0.14, 0.6], c: STONE, moss: 0.9, veins: 0.4, rubble: 0.44 });
      for (let k = 0; k < 3; k++) S.add(boulder(68 + k, 1), [(k - 1) * 0.27, -0.03, 0.74], { s: [0.14, 0.11, 0.17], c: DARK, veins: 0.3 });
      S.add(slab(75 + sd, 4, 2), [0, 0.02, -0.42], { s: [0.26, 0.12, 0.16], c: DARK, veins: 0.3 });
    });
  }

  giantGeo = { bones, shed };
  return giantGeo;
}

// ------------------------------------------------------------------ the rig

export interface ShedPiece {
  mesh: THREE.Mesh;
  bone: THREE.Object3D;
  stage: number;
  anchors: RubbleAnchor[];
}
export interface BoneAnchor extends RubbleAnchor {
  bone: THREE.Object3D;
}

export interface Rig {
  /** At the feet, turned by the yaw. */
  group: THREE.Group;
  /** Turns the whole body about the hips (the tumble of a throw); also carries the sink of the rise. */
  tilt: THREE.Group;
  mats: THREE.Material[];
  u: GiantUniforms;
  /** Named pivots the animation moves. */
  parts: Record<BoneName, THREE.Object3D>;
  /** Pieces that break off as its health falls. */
  shed: ShedPiece[];
  /** Where the body's stones are, for when it falls apart. */
  anchors: BoneAnchor[];
}

function buildRig(): Rig {
  const geo = buildGeometry();
  const u = giantUniforms();
  const mat = giantMaterial(u);
  // The ink shell shrivels the growth the same way the body does.
  const ink = outlineMaterial({ width: 0.0026, min: 3, far: 400, uniforms: { uBurn: u.uBurn }, pars: SHRIVEL_PARS, displace: SHRIVEL });
  const group = new THREE.Group();
  const tilt = new THREE.Group();
  tilt.position.y = HIP_Y;
  const inner = new THREE.Group();
  inner.position.y = -HIP_Y;
  group.add(tilt);
  tilt.add(inner);
  const parts = {} as Record<BoneName, THREE.Object3D>;
  const anchors: BoneAnchor[] = [];
  const bone = (name: BoneName, parent: THREE.Object3D, x: number, y: number, z: number) => {
    const b = new THREE.Group();
    b.position.set(x, y, z);
    parent.add(b);
    const g = geo.bones[name];
    const m = new THREE.Mesh(g.geo, mat);
    m.castShadow = m.receiveShadow = true;
    addOutline(m, ink);
    b.add(m);
    for (const a of g.anchors) anchors.push({ ...a, bone: b });
    parts[name] = b;
    return b;
  };
  const hips = bone('hips', inner, 0, HIP_Y, 0);
  const chest = bone('chest', hips, 0, 0.5, 0);
  const head = bone('head', chest, 0, 1.12, 0.46);
  bone('jaw', head, 0, -0.12, 0.06);
  for (const sd of [-1, 1]) {
    const L = sd < 0;
    const arm = bone(L ? 'armL' : 'armR', chest, sd * 1.3, 0.8, 0.02);
    bone(L ? 'foreL' : 'foreR', arm, sd * 0.2, -1.02, 0.04);
    const leg = bone(L ? 'legL' : 'legR', inner, sd * HIP_X, HIP_Y, 0);
    const shin = bone(L ? 'shinL' : 'shinR', leg, 0, -THIGH, 0);
    bone(L ? 'footL' : 'footR', shin, 0, -SHIN, 0);
  }
  const shed: ShedPiece[] = geo.shed.map((s) => {
    const m = new THREE.Mesh(s.geo, mat);
    m.castShadow = m.receiveShadow = true;
    addOutline(m, ink);
    parts[s.bone].add(m);
    return { mesh: m, bone: parts[s.bone], stage: s.stage, anchors: s.anchors };
  });
  return { group, tilt, mats: [mat, ink], u, parts, shed, anchors };
}

const spare: Rig[] = [];

/** A rig in its whole, unhurt state: a kept one if there is one, else a new one. */
export function takeRig(): Rig {
  const rig = spare.pop() ?? buildRig();
  const u = rig.u;
  u.uFlash.value = u.uDissolve.value = u.uCrack.value = u.uBurn.value = u.uEmber.value = u.uDeath.value = u.uPhase.value = 0;
  u.uRune.value = u.uEye.value = u.uCore.value = 1;
  u.uGlow.value.setRGB(0.25, 1.5, 1.05);
  for (const s of rig.shed) s.mesh.visible = true;
  for (const b of Object.values(rig.parts)) {
    b.rotation.set(0, 0, 0);
    b.scale.setScalar(1);
  }
  rig.tilt.position.set(0, HIP_Y, 0);
  rig.tilt.quaternion.identity();
  rig.group.visible = true;
  rig.group.position.set(0, 0, 0);
  rig.group.rotation.set(0, 0, 0);
  return rig;
}

/** Hands a rig back when its giant is gone. Its materials and programs stay alive for the next one. */
export function keepRig(rig: Rig) {
  rig.group.removeFromParent();
  if (!spare.includes(rig)) spare.push(rig);
}

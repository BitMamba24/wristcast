// The drawn look: sunlight falls in a few flat bands instead of a smooth gradient, and solid
// things get an ink line round them.
//
// Bands: one patch to three's shared lighting chunk, so every lit material in the game
// (ground, buildings, trees, the giant, hands, staff) is banded the same way at no cost.
// A material opts out with `defines.NO_TOON` (grass does: a field of blades reads better soft).
//
// Ink: an "inverted hull". The same geometry is drawn again, back faces only, pushed out
// along its normals and painted dark. The push grows with distance, so the line keeps
// about the same width on screen, and fades out far away where it would only shimmer.

import * as THREE from 'three';

/** The two light steps: the cosine range each rises over, and the level of the first (half light). */
const BAND = { low: [0, 0.07], high: [0.4, 0.48], half: 0.58 };
const step = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
/** Light on a surface from the cosine of its angle to the sun: shade, half light, full light. */
export function toonBand(cos: number) {
  return step(BAND.low[0], BAND.low[1], cos) * BAND.half + step(BAND.high[0], BAND.high[1], cos) * (1 - BAND.half);
}
/**
 * The ground takes the second step slowly (material define TOON_GROUND). With the sun low,
 * flat land sits close to that step: a hard edge there would drop every gentle slope that
 * leans away from the sun into half light. Rolling land shades off smoothly instead.
 */
const GROUND_HIGH = [0.18, 0.5];
export function groundBand(cos: number) {
  return step(BAND.low[0], BAND.low[1], cos) * BAND.half + step(GROUND_HIGH[0], GROUND_HIGH[1], cos) * (1 - BAND.half);
}

let patched = false;
export function patchToon() {
  if (patched) return;
  patched = true;
  const C = THREE.ShaderChunk as unknown as Record<string, string>;
  const from = 'vec3 irradiance = dotNL * directLight.color;';
  if (!C.lights_physical_pars_fragment.includes(from)) {
    console.warn('toon: the lighting chunk changed; bands are off');
    return;
  }
  C.lights_physical_pars_fragment = C.lights_physical_pars_fragment.replace(
    from,
    `#ifndef NO_TOON
      // Shade, half light, full light: two soft-edged steps (the second one wide on the ground).
      #ifdef TOON_GROUND
        dotNL = smoothstep( ${BAND.low[0].toFixed(3)}, ${BAND.low[1].toFixed(3)}, dotNL ) * ${BAND.half.toFixed(3)} + smoothstep( ${GROUND_HIGH[0].toFixed(3)}, ${GROUND_HIGH[1].toFixed(3)}, dotNL ) * ${(1 - BAND.half).toFixed(3)};
      #else
        dotNL = smoothstep( ${BAND.low[0].toFixed(3)}, ${BAND.low[1].toFixed(3)}, dotNL ) * ${BAND.half.toFixed(3)} + smoothstep( ${BAND.high[0].toFixed(3)}, ${BAND.high[1].toFixed(3)}, dotNL ) * ${(1 - BAND.half).toFixed(3)};
      #endif
    #endif
    ${from}`,
  );
  softShadows(C);
}

/**
 * A wide, soft shadow edge that does not shade the surface it lies on. three compares every
 * tap of the soft edge against one depth, so a wall the low sun only grazes ends up in its
 * own shadow (and with banded light such a wall is meant to be clearly lit). Here each tap
 * follows the slope of the surface instead, worked out from how the shadow coordinate
 * changes from pixel to pixel.
 */
function softShadows(C: Record<string, string>) {
  const src = C.shadowmap_pars_fragment;
  const start = src.indexOf('float getShadow( sampler2DShadow shadowMap');
  const tail = 'return mix( 1.0, shadow, shadowIntensity );';
  const end = start < 0 ? -1 : src.indexOf(tail, start);
  if (end < 0 || !src.includes('vogelDiskSample')) {
    console.warn('toon: the shadow chunk changed; soft shadows use the stock filter');
    return;
  }
  const taps = [0, 1, 2, 3, 4].map((i) => `tapShadow( shadowMap, shadowCoord.xyz, vogelDiskSample( ${i}, 5, phi ) * radius, slope )`).join(' + ');
  C.shadowmap_pars_fragment =
    src.slice(0, start) +
    /* glsl */ `float tapShadow( sampler2DShadow shadowMap, vec3 at, vec2 off, vec2 slope ) {
			return texture( shadowMap, vec3( at.xy + off, at.z + clamp( dot( off, slope ), -0.004, 0.004 ) ) );
		}

		float getShadow( sampler2DShadow shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {

			float shadow = 1.0;

			shadowCoord.xyz /= shadowCoord.w;
			shadowCoord.z += shadowBias;

			// Depth of the surface per step across the shadow map.
			vec3 sdx = dFdx( shadowCoord.xyz ), sdy = dFdy( shadowCoord.xyz );
			float det = sdx.x * sdy.y - sdx.y * sdy.x;
			vec2 slope = abs( det ) > 1e-14 ? vec2( sdy.y * sdx.z - sdx.y * sdy.z, sdx.x * sdy.z - sdy.x * sdx.z ) / det : vec2( 0.0 );

			bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
			bool frustumTest = inFrustum && shadowCoord.z <= 1.0;

			if ( frustumTest ) {

				float radius = shadowRadius / shadowMapSize.x;
				float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;
				shadow = ( ${taps} ) * 0.2;

			}

			` +
    src.slice(end);
}

export const INK = new THREE.Color('#1c1626');

/** Shared by every outline: 0 switches the ink off (quality tiers), 1 is full width. */
export const inkUniforms = {
  uInkScale: { value: 1 },
  uInk: { value: INK },
};

export interface OutlineOptions {
  /** Line width as a share of the distance (about pixels / 1000 at 900 px tall). */
  width?: number;
  /** The line never gets thinner than this many metres up close... */
  min?: number;
  /** ...and stops growing at this distance, then fades to nothing by `far`. */
  far?: number;
  /** Extra uniforms and GLSL: declarations, and code run on `transformed` before the push. */
  uniforms?: Record<string, THREE.IUniform>;
  pars?: string;
  displace?: string;
  /** Use the `aOutN` attribute (smoothed normals) instead of the shading normals. */
  smooth?: boolean;
  color?: THREE.Color;
}

export function outlineMaterial(o: OutlineOptions = {}): THREE.ShaderMaterial {
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    fog: true,
    defines: o.smooth ? { USE_OUTN: '' } : {},
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uInkScale: inkUniforms.uInkScale,
      uInk: { value: o.color ?? INK },
      uWidth: { value: o.width ?? 0.0022 },
      uMin: { value: o.min ?? 0.6 },
      uFar: { value: o.far ?? 150 },
      ...(o.uniforms ?? {}),
    },
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      #include <fog_pars_vertex>
      uniform float uWidth, uMin, uFar, uInkScale;
      #ifdef USE_OUTN
        attribute vec3 aOutN;
      #endif
      ${o.pars ?? ''}
      void main() {
        #include <beginnormal_vertex>
        #ifdef USE_OUTN
          objectNormal = aOutN;
        #endif
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <defaultnormal_vertex>
        #ifdef FLIP_SIDED
          transformedNormal = -transformedNormal; // three flips normals for back faces; the push is outward
        #endif
        #include <begin_vertex>
        ${o.displace ?? ''}
        #include <skinning_vertex>
        #include <project_vertex>
        float d = -mvPosition.z;
        float w = uWidth * clamp(d, uMin, uFar * 0.5) * (1.0 - smoothstep(uFar * 0.5, uFar, d)) * uInkScale;
        mvPosition.xyz += normalize(transformedNormal) * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uInk;
      #include <fog_pars_fragment>
      void main() {
        gl_FragColor = vec4(uInk, 1.0);
        #include <fog_fragment>
      }`,
  });
  return m;
}

/**
 * Adds `aOutN`: normals averaged over every vertex at the same place, so the hull of a
 * flat-shaded (split-vertex) mesh does not come apart at its edges.
 */
export function addSmoothNormals(g: THREE.BufferGeometry, eps = 1e-3) {
  const pos = g.getAttribute('position') as THREE.BufferAttribute;
  const nor = g.getAttribute('normal') as THREE.BufferAttribute;
  const acc = new Map<string, [number, number, number]>();
  const keys: string[] = new Array(pos.count);
  const k = 1 / eps;
  for (let i = 0; i < pos.count; i++) {
    const key = `${Math.round(pos.getX(i) * k)},${Math.round(pos.getY(i) * k)},${Math.round(pos.getZ(i) * k)}`;
    keys[i] = key;
    const a = acc.get(key);
    if (a) {
      a[0] += nor.getX(i);
      a[1] += nor.getY(i);
      a[2] += nor.getZ(i);
    } else acc.set(key, [nor.getX(i), nor.getY(i), nor.getZ(i)]);
  }
  const out = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) {
    const a = acc.get(keys[i])!;
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    out.set([a[0] / l, a[1] / l, a[2] / l], i * 3);
  }
  g.setAttribute('aOutN', new THREE.BufferAttribute(out, 3));
  return g;
}

/**
 * The ink shell of a mesh, added as its child so it follows it. Instanced meshes share
 * their instance matrices with the shell.
 */
const worldShells = new Set<THREE.Object3D>();
let worldInk = true;
/** Ink round the world's shapes (trees, rocks, buildings) costs a second pass over them: a quality tier can drop it. */
export function setWorldInk(on: boolean) {
  worldInk = on;
  for (const s of worldShells) s.visible = on;
}
export function dropOutline(shell: THREE.Object3D) {
  worldShells.delete(shell);
}

export function addOutline<T extends THREE.Mesh>(src: T, mat: THREE.ShaderMaterial, world = false): THREE.Mesh {
  let shell: THREE.Mesh;
  const inst = src as unknown as THREE.InstancedMesh;
  const skin = src as unknown as THREE.SkinnedMesh;
  if (inst.isInstancedMesh) {
    const s = new THREE.InstancedMesh(src.geometry, mat, inst.count);
    s.instanceMatrix = inst.instanceMatrix;
    s.count = inst.count;
    s.boundingSphere = inst.boundingSphere;
    shell = s;
  } else if (skin.isSkinnedMesh) {
    const s = new THREE.SkinnedMesh(src.geometry, mat);
    s.bind(skin.skeleton, skin.bindMatrix);
    shell = s;
  } else shell = new THREE.Mesh(src.geometry, mat);
  shell.castShadow = false;
  shell.receiveShadow = false;
  shell.frustumCulled = src.frustumCulled;
  shell.userData.noAO = true;
  shell.userData.outline = true;
  if (world) {
    worldShells.add(shell);
    shell.visible = worldInk;
  }
  src.add(shell);
  return shell;
}

/**
 * A charge aura: the shape drawn again as a flickering shell of light that licks upward,
 * like flame round a hand or a staff. `uniforms.uAura` (0..1) fades it in; at 0 nothing shows.
 */
export function auraMaterial(uniforms: { uAura: { value: number }; uColor: { value: THREE.Color }; uTime: { value: number } }, base = 0.012, flick = 0.034): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: { ...uniforms, uBase: { value: base }, uFlick: { value: flick } },
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      uniform float uAura, uTime, uBase, uFlick;
      varying float vFl;
      void main() {
        #include <beginnormal_vertex>
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        #include <defaultnormal_vertex>
        #ifdef FLIP_SIDED
          transformedNormal = -transformedNormal;
        #endif
        #include <begin_vertex>
        #include <skinning_vertex>
        #include <project_vertex>
        // Tongues of flame: two waves running up the shape at different speeds.
        float fl = (sin(position.y * 41.0 - uTime * 11.0 + position.x * 23.0) * 0.5 + 0.5) * (sin(position.x * 33.0 + position.z * 29.0 + uTime * 7.3) * 0.5 + 0.5);
        fl = pow(fl, 0.7);
        vFl = fl;
        float d = clamp(-mvPosition.z, 0.25, 3.0);
        mvPosition.xyz += normalize(transformedNormal) * uAura * (uBase + uFlick * fl) * d;
        mvPosition.y += uAura * fl * uFlick * 1.2 * d;
        gl_Position = projectionMatrix * mvPosition;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uAura; varying float vFl;
      void main() {
        if (uAura < 0.003) discard;
        gl_FragColor = vec4(uColor * (0.9 + vFl * 1.3), uAura * (0.25 + 0.75 * vFl));
      }`,
  });
}

/** Adds an aura shell to a mesh (same sharing rules as addOutline). */
export function addAura<T extends THREE.Mesh>(src: T, mat: THREE.ShaderMaterial): THREE.Mesh {
  const skin = src as unknown as THREE.SkinnedMesh;
  let shell: THREE.Mesh;
  if (skin.isSkinnedMesh) {
    const s = new THREE.SkinnedMesh(src.geometry, mat);
    s.bind(skin.skeleton, skin.bindMatrix);
    shell = s;
  } else shell = new THREE.Mesh(src.geometry, mat);
  shell.frustumCulled = false;
  shell.renderOrder = 31;
  shell.userData.noAO = true;
  shell.userData.outline = true;
  src.add(shell);
  return shell;
}

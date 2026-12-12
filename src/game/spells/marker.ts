// The ring on the ground that shows where an area spell will land. Only the look: the
// game owns the mesh (a band from 0.72 of the radius out to the radius, draped on the
// terrain, uv.x round it and uv.y across it) and feeds the same four uniforms as before.
//
// What it says at a glance: a firm rim over a band of turning teeth, four brackets that
// turn the other way, and the charge written round the ring as a solid bright arc that
// closes; full, the whole ring beats. Broad shapes only, so it reads through tall grass.

import * as THREE from 'three';

/** Share of the ring (0..1) lit by a charge of 0..1: it starts a little way in, so a tap shows something. */
export function markerArc(charge: number) {
  const c = Math.min(1, Math.max(0, charge));
  return c <= 0 ? 0 : 0.06 + 0.94 * c;
}

/** How far toward the eye the ring is drawn at most (m): enough to clear the blades of grass in front of it. */
export const MARKER_PULL = 1.8;

export function markerMaterial() {
  return new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, fog: false,
    polygonOffset: true, polygonOffsetFactor: -6,
    uniforms: { uColor: { value: new THREE.Color() }, uTime: { value: 0 }, uFade: { value: 0 }, uCharge: { value: 0 } },
    vertexShader: /* glsl */ `varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        // Drawn as if a little nearer along the line of sight than it is: the same place on
        // the screen, but in front of the grass it lies in. Walls, hills and bushes still hide it.
        // Less so close by: under the caster's feet the grass is left in front of it.
        float far = length(mv.xyz);
        mv.xyz *= 1.0 - min(${MARKER_PULL.toFixed(2)}, far * 0.1) / max(0.001, far);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uTime, uFade, uCharge; varying vec2 vUv;
      void main() {
        float y = vUv.y;
        // Broad shapes only: the ring is seen low across tall grass, where a fine line is lost.
        // A firm outer line, and inside it a band of teeth that turns slowly.
        float edge = smoothstep(0.86, 0.91, y) * smoothstep(1.0, 0.975, y);
        float body = smoothstep(0.52, 0.66, y) * smoothstep(0.9, 0.84, y);
        float teeth = step(0.42, fract(vUv.x * 24.0 - uTime * 0.4));
        // Four brackets across the whole band, turning the other way.
        float q = abs(fract((vUv.x + uTime * 0.02) * 4.0) - 0.5);
        float bracket = smoothstep(0.045, 0.03, q) * smoothstep(0.0, 0.15, y);
        // The charge, written round the ring from one point both ways until the arc closes:
        // the lit part is solid and hot, the rest stays a dim dashed line.
        float lit = 0.06 + 0.94 * uCharge;
        float arc = smoothstep(lit + 0.01, lit - 0.01, abs(vUv.x - 0.5) * 2.0) * step(0.001, uCharge);
        float full = step(0.995, uCharge);
        float beat = 1.0 + full * 0.14 * sin(uTime * 14.0);
        // The ground inside the ring gets a faint wash that fades toward the middle.
        float wash = smoothstep(0.0, 1.0, y) * 0.08;
        float ink = edge + body * mix(0.5 * teeth, 0.7, arc) + bracket * 0.6;
        float a = (min(1.0, ink) * mix(0.55, 0.85, arc) + wash) * uFade;
        gl_FragColor = vec4(uColor * (1.2 + arc * uCharge * 1.0) * beat, a);
      }`,
  });
}

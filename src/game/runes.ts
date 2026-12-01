// Procedural rune art, drawn entirely in fragment shaders: a band of glyphs for the staff's
// ring, and the great circles that open in the sky before a meteor falls. The glyphs are
// made up (random strokes picked by a hash), not taken from any real or fictional script.

import * as THREE from 'three';

const GLYPH_GLSL = /* glsl */ `
  float rHash(float n) { return fract(sin(n * 91.345) * 47453.5453); }
  float sdSeg(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a, ba = b - a;
    return length(pa - ba * clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0));
  }
  // One glyph in a unit cell (p in 0..1): a spine plus strokes switched on by the hash.
  float glyph(vec2 p, float id, float w) {
    float d = 1.0;
    float h = rHash(id);
    d = min(d, sdSeg(p, vec2(0.5, 0.14), vec2(0.5, 0.86)));
    if (fract(h * 2.0) > 0.5) d = min(d, sdSeg(p, vec2(0.24, 0.86), vec2(0.76, 0.86)));
    if (fract(h * 4.0) > 0.5) d = min(d, sdSeg(p, vec2(0.5, 0.5), vec2(0.8, 0.26)));
    if (fract(h * 8.0) > 0.5) d = min(d, sdSeg(p, vec2(0.5, 0.56), vec2(0.2, 0.3)));
    if (fract(h * 16.0) > 0.5) d = min(d, sdSeg(p, vec2(0.26, 0.14), vec2(0.5, 0.14)));
    if (fract(h * 32.0) > 0.45) d = min(d, abs(length(p - vec2(0.5, 0.64)) - 0.17));
    if (fract(h * 64.0) > 0.6) d = min(d, sdSeg(p, vec2(0.74, 0.5), vec2(0.74, 0.86)));
    if (fract(h * 128.0) > 0.7) d = min(d, length(p - vec2(0.24, 0.5)) - 0.02);
    return smoothstep(w, w * 0.35, d);
  }
  // A ring of glyphs: r is 0..1 across the band, a the angle in radians.
  float glyphBand(float r, float a, float count, float seed, float w) {
    if (r < 0.0 || r > 1.0) return 0.0;
    float u = a / 6.2831853 * count;
    float id = floor(u);
    return glyph(vec2(fract(u) * 1.25 - 0.125, r), id + seed, w);
  }
  float ringLine(float rr, float at, float w) { return smoothstep(w, w * 0.3, abs(rr - at)); }`;

/** A flat band of glyphs between two thin lines (uv.x = around, uv.y = across). */
export function runeBandMaterial(color: THREE.Color, glyphs = 18, seed = 3) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: { uColor: { value: color }, uGlow: { value: 1 }, uSeed: { value: seed }, uCount: { value: glyphs } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uGlow, uSeed, uCount; varying vec2 vUv;
      ${GLYPH_GLSL}
      void main() {
        float a = vUv.x * 6.2831853;
        float g = glyphBand((vUv.y - 0.2) / 0.6, a, uCount, uSeed, 0.085);
        float lines = ringLine(vUv.y, 0.06, 0.05) + ringLine(vUv.y, 0.94, 0.05);
        float v = g + lines * 0.8;
        gl_FragColor = vec4(uColor * uGlow * (0.6 + g * 0.8), v);
      }`,
  });
}

/** A band (ring strip) geometry with uv.x around and uv.y across, lying in the XZ plane. */
export function bandGeometry(inner: number, outer: number, segments = 64) {
  const pos: number[] = [];
  const uv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pos.push(Math.cos(a) * inner, 0, Math.sin(a) * inner, Math.cos(a) * outer, 0, Math.sin(a) * outer);
    uv.push(i / segments, 0, i / segments, 1);
    if (i < segments) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  return g;
}

/**
 * A whole magic circle on a quad: double rim, two glyph bands, a star polygon, spokes and a
 * centre sigil. `uReveal` draws it in (0..1); `uSpin` turns the bands against each other.
 */
export function runeCircleMaterial(color: THREE.Color, seed = 1, points = 6) {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    fog: false,
    uniforms: { uColor: { value: color }, uReveal: { value: 1 }, uSpin: { value: 0 }, uFade: { value: 1 }, uSeed: { value: seed }, uPoints: { value: points }, uGlow: { value: 1 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uReveal, uSpin, uFade, uSeed, uPoints, uGlow; varying vec2 vUv;
      ${GLYPH_GLSL}
      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;
        float a = atan(p.y, p.x);
        float v = 0.0;
        // Rims.
        v += ringLine(r, 0.985, 0.012) + ringLine(r, 0.94, 0.006) + ringLine(r, 0.74, 0.007) + ringLine(r, 0.70, 0.004);
        v += ringLine(r, 0.36, 0.006) + ringLine(r, 0.2, 0.005);
        // Glyph bands turning against each other.
        v += glyphBand((r - 0.77) / 0.15, a + uSpin, 28.0, uSeed, 0.09);
        v += glyphBand((r - 0.39) / 0.14, a - uSpin * 1.7 + 1.0, 14.0, uSeed + 40.0, 0.1);
        // Star polygon between the bands: fold the angle and draw one chord.
        float n = uPoints;
        float seg = 6.2831853 / n;
        float af = mod(a - uSpin * 0.5 + seg * 0.5, seg) - seg * 0.5;
        vec2 q = vec2(cos(af), sin(af)) * r;
        float chord = cos(seg) * 0.7;  // chord of a {n/2} star inscribed at r = 0.7
        v += smoothstep(0.012, 0.004, abs(q.x - chord)) * step(r, 0.705) * step(0.36, r);
        float af2 = mod(a + uSpin * 0.5, seg) - seg * 0.5;
        vec2 q2 = vec2(cos(af2), sin(af2)) * r;
        v += smoothstep(0.01, 0.003, abs(q2.x - cos(seg * 0.5) * 0.7)) * step(r, 0.705) * step(0.36, r) * 0.6;
        // Spokes and small circles at the star's points.
        v += smoothstep(0.012, 0.004, abs(af) * r) * step(0.2, r) * step(r, 0.36);
        v += ringLine(length(q - vec2(0.84, 0.0)), 0.045, 0.006) * 0.9;
        // Centre sigil.
        v += glyph(p * 2.9 + 0.5, uSeed + 7.0, 0.07) * step(r, 0.19);
        // Draw-in: sweeps around, from the rim inward.
        float sweep = smoothstep(0.0, 0.08, uReveal * 1.25 - (a + 3.14159) / 6.2831853 * 0.6 - (1.0 - r) * 0.4);
        float glow = exp(-abs(r - 0.96) * 14.0) * 0.25 + 0.03 * smoothstep(1.0, 0.0, r);
        float alpha = (min(v, 1.6) * sweep + glow * uReveal * uGlow) * uFade;
        gl_FragColor = vec4(uColor * (0.8 + v * 0.5), alpha);
      }`,
  });
}

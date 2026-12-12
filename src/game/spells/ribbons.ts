// Fixed strips for spell effects. Bake all strands of a shape into one draw call.
// Each sample supplies its two edges in the effect's local coordinates; the shader tapers
// the strand and draws its core.
import * as THREE from 'three';

type Point = readonly [number, number, number];

export function spellRibbons(
  strands: number,
  steps: number,
  color: string,
  edges: (strand: number, along: number) => readonly [Point, Point],
) {
  const pos: number[] = [];
  const uv: number[] = [];
  const indices: number[] = [];
  for (let strand = 0; strand < strands; strand++) {
    for (let step = 0; step <= steps; step++) {
      const along = step / steps;
      const [inner, outer] = edges(strand, along);
      const i = pos.length / 3;
      pos.push(...inner, ...outer);
      uv.push(along, 0, along, 1);
      if (step < steps) indices.push(i, i + 1, i + 2, i + 2, i + 1, i + 3);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
    uniforms: { uColor: { value: new THREE.Color(color) }, uFade: { value: 1 }, uTime: { value: 0 } },
    vertexShader: `varying vec2 vUV;
      void main() { vUV = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    // A strand thins to a point at both ends (longer at the tail) and carries a soft hot
    // core a little toward its leading edge, inside a flat body with a darker rim: drawn,
    // not a sticker with one bright side. The core is the spell's own colour, heated; never white.
    fragmentShader: `uniform vec3 uColor; uniform float uFade, uTime; varying vec2 vUV;
      void main() {
        float x = vUV.x;
        float taper = smoothstep(0.0, 0.16, x) * smoothstep(0.0, 0.34, 1.0 - x);
        float d = abs(vUV.y - 0.56) / (0.44 * (0.22 + 0.78 * taper));
        float body = 1.0 - smoothstep(0.72, 1.0, d);
        float core = exp(-d * d * 7.0);
        float glint = pow(0.5 + 0.5 * cos(x * 17.0 - uTime * 10.0), 6.0);
        vec3 hot = mix(uColor * 2.1, vec3(1.7, 1.5, 1.12), 0.42);
        vec3 col = mix(uColor * 0.42, uColor * 1.5, smoothstep(0.95, 0.5, d));
        col = mix(col, hot, core * (0.72 + 0.28 * glint));
        float alpha = body * smoothstep(0.0, 0.04, min(x, 1.0 - x));
        gl_FragColor = vec4(col, uFade * alpha);
      }`,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.renderOrder = 10;
  return mesh;
}

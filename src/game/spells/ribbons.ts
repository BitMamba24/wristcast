// Fixed strips for spell effects. Bake all strands of a shape into one draw call.
// Each sample supplies its two edges in the effect's local coordinates.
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
    fragmentShader: `uniform vec3 uColor; uniform float uFade, uTime; varying vec2 vUV;
      void main() {
        float core = smoothstep(0.52, 0.8, vUV.y);
        float glint = pow(0.5 + 0.5 * cos(vUV.x * 17.0 - uTime * 10.0), 6.0);
        vec3 col = mix(uColor * 0.32, uColor * 1.55, smoothstep(0.1, 0.55, vUV.y));
        col = mix(col, vec3(1.7, 1.66, 1.55), core * (0.65 + 0.35 * glint));
        float alpha = smoothstep(0.0, 0.12, vUV.y) * smoothstep(0.0, 0.05, min(vUV.x, 1.0 - vUV.x));
        gl_FragColor = vec4(col, uFade * alpha);
      }`,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.renderOrder = 10;
  return mesh;
}

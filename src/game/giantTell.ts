// The warning under a slam: the patch of ground the fists will hit, drawn in the giant's own
// light while it winds up. A ring fills from the middle outward and reaches the rim on the
// frame the hit lands, so the player can read both where and when. One pooled mesh, laid
// over the terrain like the player's own aim marker.

import * as THREE from 'three';

const RINGS = 6;
const SEG = 48;

export class SlamTell {
  readonly mesh: THREE.Mesh;
  private mat: THREE.ShaderMaterial;
  private show = 0;

  constructor() {
    const n = (RINGS + 1) * (SEG + 1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3).setUsage(THREE.DynamicDrawUsage));
    const unit = new Float32Array(n * 2);
    const idx: number[] = [];
    for (let j = 0; j <= RINGS; j++) {
      for (let i = 0; i <= SEG; i++) {
        const a = (i / SEG) * Math.PI * 2;
        const k = j * (SEG + 1) + i;
        unit.set([(Math.cos(a) * j) / RINGS, (Math.sin(a) * j) / RINGS], k * 2);
        if (j < RINGS && i < SEG) idx.push(k, k + SEG + 1, k + 1, k + 1, k + SEG + 1, k + SEG + 2);
      }
    }
    geo.setAttribute('aUnit', new THREE.BufferAttribute(unit, 2));
    geo.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      polygonOffset: true, polygonOffsetFactor: -6,
      uniforms: { uColor: { value: new THREE.Color(1, 1, 1) }, uT: { value: 0 }, uFade: { value: 0 }, uFeet: { value: new THREE.Vector2() }, uReach: { value: 1 }, uTime: { value: 0 } },
      vertexShader: /* glsl */ `attribute vec2 aUnit; varying vec2 vP; void main() { vP = aUnit; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor; uniform float uT, uFade, uReach, uTime; uniform vec2 uFeet; varying vec2 vP;
        void main() {
          float r = length(vP);
          // Only the ground the hit can reach: inside the blast and inside the giant's own reach.
          float edge = max(r - 1.0, length(vP - uFeet) - uReach);
          if (edge > 0.0) discard;
          float rim = smoothstep(-0.05, -0.02, edge);
          float a = atan(vP.y, vP.x);
          float ticks = step(0.5, fract(a * 3.8197 - uTime * 0.25)) * smoothstep(-0.16, -0.13, edge) * (1.0 - smoothstep(-0.09, -0.07, edge));
          // The fill grows from the middle and meets the rim as the fists land.
          float fill = 1.0 - smoothstep(uT - 0.02, uT, r);
          float front = smoothstep(uT - 0.06, uT - 0.02, r) * fill;
          float last = smoothstep(0.8, 1.0, uT);
          vec3 col = uColor * (0.9 + 0.5 * rim + 0.9 * front) + vec3(1.0, 0.9, 0.7) * last * (0.25 + 0.5 * rim);
          float alpha = (rim * 0.85 + ticks * 0.5 + fill * (0.2 + 0.2 * last) + front * 0.55) * uFade;
          gl_FragColor = vec4(col, alpha);
        }`,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 5;
    this.mesh.visible = false;
  }

  /**
   * `at`: where the fists will land (null hides it). `feet`: the giant. `radius`: reach of the
   * blast; `reach`: how far from the giant the hit counts. `t`: 0..1 through the wind-up.
   */
  update(dt: number, time: number, at: THREE.Vector3 | null, feet: THREE.Vector3, radius: number, reach: number, t: number, color: THREE.Color, height: (x: number, z: number) => number) {
    this.show += ((at ? 1 : 0) - this.show) * Math.min(1, dt * (at ? 14 : 12));
    this.mesh.visible = this.show > 0.02;
    const u = this.mat.uniforms;
    u.uFade.value = this.show;
    u.uTime.value = time;
    if (!at) return;
    const pos = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const unit = this.mesh.geometry.getAttribute('aUnit') as THREE.BufferAttribute;
    for (let k = 0; k < pos.count; k++) {
      const x = at.x + unit.getX(k) * radius, z = at.z + unit.getY(k) * radius;
      pos.setXYZ(k, x, height(x, z) + 0.3, z);
    }
    pos.needsUpdate = true;
    (u.uColor.value as THREE.Color).copy(color);
    u.uT.value = t;
    (u.uFeet.value as THREE.Vector2).set((feet.x - at.x) / radius, (feet.z - at.z) / radius);
    u.uReach.value = reach / radius;
  }

  hide() {
    this.show = 0;
    this.mesh.visible = false;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mat.dispose();
  }
}

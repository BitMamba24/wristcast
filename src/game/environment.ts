// Static scenery: sky, lights, rolling meadow with a river, instanced grass and flowers,
// trees, distant mountains and clouds. Everything is generated in code.

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { FOOTPRINTS } from './village';

export const RIVER: [number, number][] = [
  [-110, 16], [-60, 11], [-30, 13], [-8, 11.5], [12, 9], [35, 11], [65, 8], [110, 10],
];
const RIVER_HALF = 2.6;

function segDist(px: number, pz: number, ax: number, az: number, bx: number, bz: number) {
  const dx = bx - ax, dz = bz - az;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / (dx * dx + dz * dz)));
  return Math.hypot(px - (ax + t * dx), pz - (az + t * dz));
}
export function riverDistance(x: number, z: number) {
  let d = Infinity;
  for (let i = 0; i < RIVER.length - 1; i++) d = Math.min(d, segDist(x, z, RIVER[i][0], RIVER[i][1], RIVER[i + 1][0], RIVER[i + 1][1]));
  return d;
}

function hash(x: number, z: number) {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x: number, z: number) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function groundHeight(x: number, z: number) {
  const r = Math.hypot(x * 0.8, z + 8);
  let h = smooth(42, 90, r) * (6 + noise(x * 0.04, z * 0.04) * 14);
  h += (noise(x * 0.12, z * 0.12) - 0.5) * 0.25 * smooth(6, 30, r);
  const rd = riverDistance(x, z);
  h -= (1 - smooth(RIVER_HALF - 0.6, RIVER_HALF + 2.2, rd)) * 0.75;
  return h;
}

function blocked(x: number, z: number, pad = 0) {
  if (riverDistance(x, z) < RIVER_HALF + 0.8 + pad) return true;
  for (const [fx, fz, fr] of FOOTPRINTS) if (Math.hypot(x - fx, z - fz) < fr + pad) return true;
  return false;
}

export interface Environment {
  update(t: number): void;
  sun: THREE.DirectionalLight;
}

export function buildEnvironment(scene: THREE.Scene): Environment {
  const horizon = new THREE.Color('#f3dcc0');
  scene.fog = new THREE.Fog(horizon, 70, 400);
  scene.background = horizon;

  // Sky dome
  const sunDir = new THREE.Vector3(-0.55, 0.62, 0.55).normalize();
  const sky = new THREE.Mesh(
    new THREE.SphereGeometry(450, 32, 16),
    new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        top: { value: new THREE.Color('#4f8fd8') },
        mid: { value: new THREE.Color('#9cc6ee') },
        bottom: { value: horizon },
        sunDir: { value: sunDir },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = gl_Position.w;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 top; uniform vec3 mid; uniform vec3 bottom; uniform vec3 sunDir;
        varying vec3 vDir;
        void main() {
          float h = vDir.y;
          vec3 col = mix(bottom, mid, smoothstep(-0.02, 0.18, h));
          col = mix(col, top, smoothstep(0.18, 0.75, h));
          float s = max(dot(normalize(vDir), sunDir), 0.0);
          col += vec3(1.0, 0.85, 0.6) * pow(s, 18.0) * 0.35 + vec3(1.0, 0.95, 0.85) * pow(s, 900.0) * 1.5;
          gl_FragColor = vec4(col, 1.0);
        }`,
    }),
  );
  sky.renderOrder = -10;
  scene.add(sky);

  // Lights
  scene.add(new THREE.HemisphereLight('#cfe3ff', '#6f8a4c', 1.15));
  const sun = new THREE.DirectionalLight('#fff0d8', 2.3);
  sun.position.copy(sunDir).multiplyScalar(80).add(new THREE.Vector3(0, 0, -8));
  sun.target.position.set(0, 0, -8);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -40; sc.right = 40; sc.top = 40; sc.bottom = -40; sc.near = 10; sc.far = 200;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.04;
  scene.add(sun, sun.target);

  // Ground
  const size = 420;
  const seg = 160;
  const gGeo = new THREE.PlaneGeometry(size, size, seg, seg);
  gGeo.rotateX(-Math.PI / 2);
  const gp = gGeo.getAttribute('position') as THREE.BufferAttribute;
  const gc = new Float32Array(gp.count * 3);
  const grassA = new THREE.Color('#7fb24a');
  const grassB = new THREE.Color('#5d9a3c');
  const sand = new THREE.Color('#cdbb8a');
  const hill = new THREE.Color('#8aa35a');
  const col = new THREE.Color();
  for (let i = 0; i < gp.count; i++) {
    const x = gp.getX(i), z = gp.getZ(i);
    const h = groundHeight(x, z);
    gp.setY(i, h);
    col.copy(grassA).lerp(grassB, noise(x * 0.08, z * 0.08));
    col.lerp(hill, smooth(2, 12, h));
    col.lerp(sand, 1 - smooth(RIVER_HALF, RIVER_HALF + 1.6, riverDistance(x, z)));
    gc.set([col.r, col.g, col.b], i * 3);
  }
  gGeo.setAttribute('color', new THREE.BufferAttribute(gc, 3));
  gGeo.computeVertexNormals();
  const ground = new THREE.Mesh(gGeo, new THREE.MeshLambertMaterial({ vertexColors: true }));
  ground.receiveShadow = true;
  scene.add(ground);

  // River ribbon with an animated ripple texture
  const curve = new THREE.CatmullRomCurve3(RIVER.map(([x, z]) => new THREE.Vector3(x, -0.28, z)));
  const steps = 200;
  const rPos: number[] = [];
  const rUv: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const p = curve.getPointAt(t);
    const tan = curve.getTangentAt(t);
    const side = new THREE.Vector3(-tan.z, 0, tan.x).normalize().multiplyScalar(RIVER_HALF + 0.4);
    rPos.push(p.x + side.x, p.y, p.z + side.z, p.x - side.x, p.y, p.z - side.z);
    rUv.push(t * 60, 0, t * 60, 1);
    if (i < steps) {
      const a = i * 2;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  const rGeo = new THREE.BufferGeometry();
  rGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  rGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUv, 2));
  rGeo.setIndex(idx);
  rGeo.computeVertexNormals();
  const waterTex = rippleTexture();
  const water = new THREE.Mesh(
    rGeo,
    new THREE.MeshPhongMaterial({ color: '#4aa3d6', emissive: '#16507a', emissiveIntensity: 0.35, specular: '#ffffff', shininess: 80, map: waterTex, transparent: true, opacity: 0.92 }),
  );
  water.receiveShadow = true;
  scene.add(water);

  // Grass blades (instanced, wind in the vertex shader)
  const uniforms = { uTime: { value: 0 } };
  const blade = new THREE.BufferGeometry();
  const bh = 0.42;
  const bw = 0.055;
  blade.setAttribute('position', new THREE.Float32BufferAttribute([-bw, 0, 0, bw, 0, 0, -bw * 0.6, bh * 0.5, 0, bw * 0.6, bh * 0.5, 0, 0, bh, 0], 3));
  blade.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3));
  const dark = new THREE.Color('#3f7a2a');
  const light = new THREE.Color('#b6dc6a');
  const bc: number[] = [];
  [0, 0, 0.5, 0.5, 1].forEach((t) => {
    const c = dark.clone().lerp(light, t);
    bc.push(c.r, c.g, c.b);
  });
  blade.setAttribute('color', new THREE.Float32BufferAttribute(bc, 3));
  blade.setIndex([0, 1, 2, 2, 1, 3, 2, 3, 4]);
  const grassMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  const windChunk = /* glsl */ `
    #include <begin_vertex>
    #ifdef USE_INSTANCING
      vec2 ip = instanceMatrix[3].xz;
      float hgt = position.y;
      float w = sin(uTime * 1.6 + ip.x * 0.3 + ip.y * 0.17) + 0.45 * sin(uTime * 2.7 + ip.x * 0.9 - ip.y * 0.4);
      transformed.x += w * 0.5 * hgt * hgt;
      transformed.z += w * 0.25 * hgt * hgt;
    #endif`;
  grassMat.onBeforeCompile = (sh) => {
    sh.uniforms.uTime = uniforms.uTime;
    sh.vertexShader = 'uniform float uTime;\n' + sh.vertexShader.replace('#include <begin_vertex>', windChunk);
  };
  const GRASS = 26000;
  const grass = new THREE.InstancedMesh(blade, grassMat, GRASS);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const s = new THREE.Vector3();
  const p = new THREE.Vector3();
  const up = new THREE.Vector3(0, 1, 0);
  const tint = new THREE.Color();
  let placed = 0;
  let seed = 1;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  while (placed < GRASS) {
    // Denser near the camera, sparser far away.
    const x = (rnd() * 2 - 1) * 70;
    const z = 26 - Math.pow(rnd(), 1.4) * 80;
    if (blocked(x, z) || z > 20) continue;
    p.set(x, groundHeight(x, z) - 0.02, z);
    q.setFromAxisAngle(up, rnd() * Math.PI);
    const k = 0.6 + rnd() * 0.9;
    s.set(k, k * (0.7 + rnd() * 0.7), k);
    m.compose(p, q, s);
    grass.setMatrixAt(placed, m);
    tint.setHSL(0.24 + rnd() * 0.06, 0.45, 0.42 + rnd() * 0.2);
    grass.setColorAt(placed, tint);
    placed++;
  }
  grass.frustumCulled = false;
  scene.add(grass);

  // Flowers
  const FLOWERS = 1800;
  const petal = new THREE.IcosahedronGeometry(0.06, 0);
  petal.translate(0, 0.3, 0);
  const flowers = new THREE.InstancedMesh(petal, new THREE.MeshLambertMaterial({ emissive: '#222', flatShading: true }), FLOWERS);
  const palette = ['#ffffff', '#ffe066', '#ff9fc4', '#b892ff', '#ff7b5c', '#fff4d6'].map((c) => new THREE.Color(c));
  placed = 0;
  while (placed < FLOWERS) {
    // Clustered patches
    const cx = (rnd() * 2 - 1) * 55;
    const cz = 24 - rnd() * 70;
    const patch = palette[Math.floor(rnd() * palette.length)];
    for (let i = 0; i < 12 && placed < FLOWERS; i++) {
      const x = cx + (rnd() - 0.5) * 4;
      const z = cz + (rnd() - 0.5) * 4;
      if (blocked(x, z) || z > 17) continue;
      m.compose(p.set(x, groundHeight(x, z), z), q.identity(), s.setScalar(0.7 + rnd() * 0.6));
      flowers.setMatrixAt(placed, m);
      flowers.setColorAt(placed, patch);
      placed++;
    }
  }
  scene.add(flowers);

  // Trees: two merged, vertex-colored types, instanced
  const pine = treeGeometry('pine');
  const round = treeGeometry('round');
  const treeMat = new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true });
  const spots: [number, number, number][] = [];
  let tries = 0;
  while (spots.length < 70 && tries++ < 4000) {
    const x = (rnd() * 2 - 1) * 75;
    const z = 20 - rnd() * 75;
    // Keep the view to the village open: no trees in a wedge in front of the camera.
    const inView = Math.abs(x) < 26 && z > -26 && z < 22;
    if (inView && rnd() > 0.12) continue;
    if (blocked(x, z, 2.2)) continue;
    if (spots.some(([sx, sz]) => Math.hypot(sx - x, sz - z) < 3.2)) continue;
    if (Math.hypot(x, z - 26) < 9) continue;
    spots.push([x, z, 0.8 + rnd() * 0.7]);
  }
  const pines = new THREE.InstancedMesh(pine, treeMat, spots.length);
  const rounds = new THREE.InstancedMesh(round, treeMat, spots.length);
  let np = 0, nr = 0;
  for (const [x, z, k] of spots) {
    m.compose(p.set(x, groundHeight(x, z) - 0.1, z), q.setFromAxisAngle(up, rnd() * 6), s.setScalar(k));
    if (rnd() < 0.5) pines.setMatrixAt(np++, m);
    else rounds.setMatrixAt(nr++, m);
  }
  pines.count = np;
  rounds.count = nr;
  for (const t of [pines, rounds]) {
    t.castShadow = true;
    t.receiveShadow = true;
    scene.add(t);
  }

  // Distant mountains
  const mGeos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 26; i++) {
    const a = (i / 26) * Math.PI * 2 + rnd() * 0.2;
    if (Math.sin(a) > 0.55) continue; // nothing directly behind the camera
    const r = 200 + rnd() * 40;
    const h = 35 + rnd() * 45;
    const g = new THREE.ConeGeometry(28 + rnd() * 25, h, 6, 1);
    g.translate(Math.cos(a) * r, h / 2 - 2, Math.sin(a) * r - 10);
    mGeos.push(g.toNonIndexed());
  }
  const mountains = new THREE.Mesh(mergeGeometries(mGeos), new THREE.MeshLambertMaterial({ color: '#7f97bd', flatShading: true }));
  scene.add(mountains);

  // Clouds
  const clouds = new THREE.Group();
  const cloudMat = new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#c9d8ee', emissiveIntensity: 0.35, flatShading: true });
  for (let i = 0; i < 11; i++) {
    const parts: THREE.BufferGeometry[] = [];
    const n = 4 + Math.floor(rnd() * 3);
    for (let k = 0; k < n; k++) {
      const g = new THREE.IcosahedronGeometry(3 + rnd() * 3, 0);
      g.scale(1.4, 0.7, 1);
      g.translate(k * 4 - n * 2 + rnd() * 2, rnd() * 1.5, rnd() * 3);
      parts.push(g);
    }
    const c = new THREE.Mesh(mergeGeometries(parts), cloudMat);
    c.position.set((rnd() * 2 - 1) * 160, 45 + rnd() * 30, -60 - rnd() * 120);
    c.userData.speed = 0.6 + rnd() * 0.8;
    clouds.add(c);
  }
  scene.add(clouds);

  return {
    sun,
    update(t: number) {
      uniforms.uTime.value = t;
      waterTex.offset.x = -t * 0.35;
      for (const c of clouds.children) {
        c.position.x += c.userData.speed * 0.016;
        if (c.position.x > 190) c.position.x = -190;
      }
    },
  };
}

function rippleTexture() {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#9fd3f0';
  g.fillRect(0, 0, 128, 64);
  g.strokeStyle = 'rgba(255,255,255,0.75)';
  g.lineWidth = 2;
  for (let i = 0; i < 9; i++) {
    const y = 6 + i * 6.5;
    g.beginPath();
    const off = (i * 37) % 128;
    for (let x = 0; x <= 40; x += 4) g.lineTo((off + x) % 128, y + Math.sin(x * 0.3) * 1.5);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function colorize(g: THREE.BufferGeometry, color: string, vary = 0.05) {
  const geo = g.index ? g.toNonIndexed() : g;
  const pos = geo.getAttribute('position');
  const arr = new Float32Array(pos.count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i += 3) {
    c.set(color).offsetHSL(0, 0, (Math.random() - 0.5) * vary);
    for (let k = 0; k < 3; k++) arr.set([c.r, c.g, c.b], (i + k) * 3);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  geo.deleteAttribute('uv');
  return geo;
}

function treeGeometry(kind: 'pine' | 'round') {
  const parts: THREE.BufferGeometry[] = [];
  const trunk = new THREE.CylinderGeometry(0.18, 0.28, 2, 6);
  trunk.translate(0, 1, 0);
  parts.push(colorize(trunk, '#7a5233'));
  if (kind === 'pine') {
    const layers = [
      [2.2, 2.6, 2.2],
      [1.7, 2.2, 3.6],
      [1.1, 1.8, 4.9],
    ];
    for (const [r, h, y] of layers) {
      const c = new THREE.ConeGeometry(r, h, 7);
      c.translate(0, y, 0);
      parts.push(colorize(c, '#3f7d46', 0.08));
    }
  } else {
    const a = new THREE.IcosahedronGeometry(1.9, 0);
    a.translate(0, 3.4, 0);
    const b = new THREE.IcosahedronGeometry(1.3, 0);
    b.translate(0.9, 4.4, 0.3);
    parts.push(colorize(a, '#6da544', 0.1), colorize(b, '#7fb84e', 0.1));
  }
  const merged = mergeGeometries(parts);
  merged.computeVertexNormals();
  return merged;
}

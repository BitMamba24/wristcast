// The caster as others would see them: a figure in a long black cloak with red clouds on it,
// shown only while Almighty Push holds the view high above and behind them. On foot the game
// is first person and the figure is hidden.
//
// Built from a handful of simple shapes in the game's drawn look (banded light, ink line).
// The cloak is one lathe whose vertices are moved every frame: it hangs and sways while the
// caster rises, and billows out at the release. Arms go from the sides to thrown wide as the
// charge builds. The figure faces local -Z, the way the camera looks at yaw 0.

import * as THREE from 'three';
import { addOutline, outlineMaterial } from './toon';

/** Cloak profile from the hem (first) to the collar (last): [height, radius] in metres. */
const PROFILE: [number, number][] = [
  [0.12, 0.36], [0.32, 0.32], [0.58, 0.27], [0.85, 0.245], [1.08, 0.245], [1.26, 0.27], [1.38, 0.3], [1.47, 0.28], [1.54, 0.2], [1.59, 0.13],
];
const AROUND = 36;
const CLOTH = '#15131b';
const RED = '#c42a2f';
const EDGE = '#f1ece2';
const SKIN = '#e9c7a6';
/** Slate hair: from above the head has to read against the dark collar, and not burn white under the charge light. */
const HAIR = '#757083';
/** Shoulder joints (x is the side), and the sleeve length. */
const SHOULDER = new THREE.Vector3(0.28, 1.42, 0);
const SLEEVE = 0.66;

export interface CasterPose {
  /** Feet position and facing (the player's yaw). */
  pos: THREE.Vector3;
  yaw: number;
  /** 0..1 how far the arms are raised (the charge). */
  raise: number;
  /** 0..1 the push leaving: arms thrown out, cloak blown open. Decays by itself after a pulse. */
  burst: number;
  time: number;
}

/** One cloud emblem: a row of round puffs with a flat base, red with a pale rim and a pale curl inside. */
function cloud(g: CanvasRenderingContext2D, x: number, y: number, s: number, flip: boolean) {
  const puffs: [number, number, number][] = [
    [-0.62, 0.12, 0.3], [-0.25, -0.12, 0.42], [0.22, -0.2, 0.48], [0.62, 0.05, 0.34],
  ];
  const path = () => {
    g.beginPath();
    for (const [px, py, pr] of puffs) {
      g.moveTo(x + (flip ? -px : px) * s + pr * s, y + py * s);
      g.arc(x + (flip ? -px : px) * s, y + py * s, pr * s, 0, Math.PI * 2);
    }
    g.rect(x - 0.9 * s, y + 0.0 * s, 1.8 * s, 0.4 * s);
  };
  g.save();
  // Base edge: rounded ends of the bottom bar.
  g.fillStyle = EDGE;
  g.strokeStyle = EDGE;
  g.lineWidth = s * 0.16;
  g.lineJoin = 'round';
  path();
  g.stroke();
  g.fill();
  g.fillStyle = RED;
  path();
  g.fill();
  // Two curls inside, in the pale of the rim.
  g.strokeStyle = EDGE;
  g.lineWidth = s * 0.06;
  g.lineCap = 'round';
  for (const [cx, cy, r] of [[-0.25, -0.05, 0.2], [0.24, -0.12, 0.24]] as const) {
    g.beginPath();
    g.arc(x + (flip ? -cx : cx) * s, y + cy * s, r * s, Math.PI * 0.9, Math.PI * 2.1);
    g.stroke();
  }
  g.restore();
}

function cloakTexture(): THREE.Texture {
  const W = 1024, H = 512;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = CLOTH;
  g.fillRect(0, 0, W, H);
  // A faint fold every few degrees, so the black reads as cloth from close up.
  for (let i = 0; i < 18; i++) {
    const x = (i / 18) * W;
    const gr = g.createLinearGradient(x, 0, x + W / 18, 0);
    gr.addColorStop(0, 'rgba(255,255,255,0)');
    gr.addColorStop(0.5, 'rgba(255,255,255,0.035)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(x, 0, W / 18, H);
  }
  // u = 0.5 is the middle of the back, v = 1 (top of the canvas) the collar.
  const at = (u: number, v: number, s: number, flip = false) => cloud(g, u * W, (1 - v) * H, s * H, flip);
  at(0.5, 0.76, 0.15);
  at(0.36, 0.44, 0.13, true);
  at(0.64, 0.38, 0.135);
  at(0.5, 0.13, 0.12, true);
  at(0.22, 0.66, 0.12, true);
  at(0.79, 0.7, 0.12);
  at(0.17, 0.22, 0.115);
  at(0.84, 0.18, 0.12, true);
  at(0.04, 0.48, 0.11);
  at(0.96, 0.44, 0.11, true);
  // A pale seam at the hem.
  g.fillStyle = '#2a2633';
  g.fillRect(0, H - 6, W, 6);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function sleeveTexture(): THREE.Texture {
  const W = 256, H = 256;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = CLOTH;
  g.fillRect(0, 0, W, H);
  cloud(g, W * 0.5, H * 0.42, H * 0.17, false);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const ease = (k: number) => {
  const c = Math.min(1, Math.max(0, k));
  return c * c * (3 - 2 * c);
};

export class Caster {
  readonly group = new THREE.Group();
  private cloak: THREE.Mesh;
  private cloakGeo: THREE.LatheGeometry;
  private rest: Float32Array;
  private arms: THREE.Group[] = [];
  private legs: THREE.Group[] = [];
  private head = new THREE.Group();
  private hair: THREE.Mesh[] = [];
  private burstK = 0;
  private lastBurst = 0;
  private ink = outlineMaterial({ width: 0.0028, min: 0.9, far: 120 });

  constructor() {
    const cloth = new THREE.MeshStandardMaterial({ map: cloakTexture(), roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    const sleeveMat = new THREE.MeshStandardMaterial({ map: sleeveTexture(), roughness: 0.9, metalness: 0 });
    const dark = new THREE.MeshStandardMaterial({ color: CLOTH, roughness: 0.9, metalness: 0 });
    const lining = new THREE.MeshStandardMaterial({ color: '#7d1c22', roughness: 0.85, metalness: 0, side: THREE.BackSide });
    const skin = new THREE.MeshStandardMaterial({ color: SKIN, roughness: 0.75, metalness: 0 });
    const hairMat = new THREE.MeshStandardMaterial({ color: HAIR, roughness: 0.7, metalness: 0, flatShading: true });

    // The cloak: back of the figure at u = 0.5 (local +Z), so the clouds face the camera behind.
    this.cloakGeo = new THREE.LatheGeometry(PROFILE.map(([y, r]) => new THREE.Vector2(r, y)), AROUND, -Math.PI, Math.PI * 2);
    this.rest = (this.cloakGeo.getAttribute('position').array as Float32Array).slice();
    this.cloak = new THREE.Mesh(this.cloakGeo, cloth);
    this.cloak.castShadow = true;
    this.cloak.frustumCulled = false;
    addOutline(this.cloak, this.ink);
    this.group.add(this.cloak);

    // The high collar, open at the front, red inside.
    const collarGeo = new THREE.CylinderGeometry(0.2, 0.15, 0.3, 24, 1, true, Math.PI * 0.18, Math.PI * 1.64);
    collarGeo.translate(0, 1.66, 0);
    const collar = new THREE.Mesh(collarGeo, new THREE.MeshStandardMaterial({ color: CLOTH, roughness: 0.9, side: THREE.FrontSide }));
    const collarIn = new THREE.Mesh(collarGeo, lining);
    addOutline(collar, this.ink);
    this.group.add(collar, collarIn);

    // Head and hair: short slate hair swept back in a few blunt spikes.
    const headMesh = new THREE.Mesh(new THREE.SphereGeometry(0.115, 18, 14), skin);
    headMesh.scale.set(1, 1.12, 1.02);
    addOutline(headMesh, this.ink);
    this.head.add(headMesh);
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.125, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.58), hairMat);
    cap.position.set(0, 0.02, 0.012);
    cap.rotation.x = 0.2;
    addOutline(cap, this.ink);
    this.head.add(cap);
    const spikes: [number, number, number, number][] = [
      [0, 0.1, 0.08, -0.5], [-0.07, 0.07, 0.08, -0.8], [0.07, 0.07, 0.08, -0.8], [-0.1, 0.0, 0.07, -1.25], [0.1, 0.0, 0.07, -1.25], [0, 0.03, 0.12, -1.0], [-0.05, -0.04, 0.11, -1.5], [0.05, -0.04, 0.11, -1.5],
    ];
    for (const [x, y, z, tilt] of spikes) {
      const s = new THREE.Mesh(new THREE.ConeGeometry(0.045, 0.16, 5), hairMat);
      s.position.set(x, y + 0.03, z);
      s.rotation.set(tilt, 0, -x * 6);
      addOutline(s, this.ink);
      this.head.add(s);
      this.hair.push(s);
    }
    this.head.position.set(0, 1.73, 0);
    this.group.add(this.head);

    // Arms: a wide sleeve each, a hand out of the cuff. The group's origin is the shoulder;
    // the sleeve hangs down its -Y.
    for (const side of [1, -1]) {
      const arm = new THREE.Group();
      arm.position.set(SHOULDER.x * side, SHOULDER.y, SHOULDER.z);
      const sg = new THREE.CylinderGeometry(0.075, 0.125, SLEEVE, 12, 1, false);
      sg.translate(0, -SLEEVE / 2, 0);
      const sleeve = new THREE.Mesh(sg, sleeveMat);
      sleeve.castShadow = true;
      addOutline(sleeve, this.ink);
      arm.add(sleeve);
      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.055, 12, 10), skin);
      hand.scale.set(0.8, 1.35, 0.5);
      hand.position.set(0, -SLEEVE - 0.06, 0);
      addOutline(hand, this.ink);
      arm.add(hand);
      // Four fingers spread a little, as if pushing the air away.
      for (let f = 0; f < 4; f++) {
        const fg = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.06, 2, 6), skin);
        fg.position.set((f - 1.5) * 0.022, -SLEEVE - 0.15, 0);
        fg.rotation.z = (f - 1.5) * 0.18;
        arm.add(fg);
      }
      this.group.add(arm);
      this.arms.push(arm);
    }

    // Legs below the hem: dark trousers, pale wraps at the shins, sandals.
    for (const side of [1, -1]) {
      const leg = new THREE.Group();
      leg.position.set(0.1 * side, 0.55, 0);
      const lg = new THREE.CylinderGeometry(0.065, 0.05, 0.5, 10);
      lg.translate(0, -0.25, 0);
      const shin = new THREE.Mesh(lg, dark);
      leg.add(shin);
      const wrap = new THREE.Mesh(new THREE.CylinderGeometry(0.056, 0.052, 0.14, 10), new THREE.MeshStandardMaterial({ color: '#d9d4c8', roughness: 0.9 }));
      wrap.position.y = -0.4;
      leg.add(wrap);
      const foot = new THREE.Mesh(new THREE.BoxGeometry(0.09, 0.05, 0.22), skin);
      foot.position.set(0, -0.52, -0.05);
      addOutline(foot, this.ink);
      leg.add(foot);
      this.group.add(leg);
      this.legs.push(leg);
    }

    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !o.userData.outline) o.userData.noAO = true;
    });
    this.group.rotation.order = 'YXZ';
    this.group.visible = false;
  }

  /** Show or hide; hidden means nothing of it is drawn (and nothing is updated). */
  set visible(on: boolean) {
    this.group.visible = on;
  }
  get visible() {
    return this.group.visible;
  }

  private shadowsOn = true;
  set shadows(on: boolean) {
    if (on === this.shadowsOn) return;
    this.shadowsOn = on;
    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && !o.userData.outline) o.castShadow = on;
    });
  }

  /** The chest, in world space: where the camera's boom is centred. */
  chest(out: THREE.Vector3) {
    return this.group.localToWorld(out.set(0, 1.2, 0));
  }

  /** Call every frame, shown or not: a release while hidden must not kick the cloak on the next rise. */
  update(dt: number, p: CasterPose) {
    // A burst is a pulse: it kicks to 1 when the push leaves and falls away over about a second.
    if (p.burst > this.lastBurst + 0.5) this.burstK = this.group.visible ? 1 : 0;
    this.lastBurst = p.burst;
    this.burstK = Math.max(0, this.burstK - dt * 0.9);
    if (!this.group.visible) return;
    this.group.position.copy(p.pos);
    this.group.rotation.y = p.yaw;
    const b = this.burstK * this.burstK;
    const r = ease(p.raise);
    const t = p.time;

    // The body leans back a little as the arms rise, and further at the release.
    // (Order YXZ: the yaw turns the figure, then it tips back about its own side axis.)
    this.group.rotation.x = 0.08 * r + 0.12 * b;

    // Arms: from hanging at the sides to thrown wide and up (the right higher than the left).
    const sway = Math.sin(t * 1.3) * 0.05;
    const right = THREE.MathUtils.lerp(0.22, Math.PI / 2 + 0.95, r) - b * 0.25 + sway;
    const left = THREE.MathUtils.lerp(0.22, Math.PI / 2 + 0.3, r) + b * 0.1 - sway;
    this.arms[0].rotation.set(-0.35 * r, 0, right);
    this.arms[1].rotation.set(-0.2 * r, 0, -left);

    // Legs hang loose in the air, one a little behind the other, swaying slowly.
    this.legs[0].rotation.set(0.12 + Math.sin(t * 0.9) * 0.06 + 0.2 * b, 0, 0.04);
    this.legs[1].rotation.set(-0.08 + Math.sin(t * 0.9 + 1.7) * 0.06 + 0.25 * b, 0, -0.04);

    // The head tips down to watch the valley.
    this.head.rotation.set(0.35 * r + 0.1, 0, 0);
    for (let i = 0; i < this.hair.length; i++) this.hair[i].rotation.z = -this.hair[i].position.x * 6 + Math.sin(t * 4 + i) * 0.04 * (1 + 3 * b);

    // The cloak: each ring of vertices moved from its rest place. The lower it is, the more it
    // moves: a slow sway with the bob, a ripple running round the hem, and at the release a
    // billow outward and up.
    const pos = this.cloakGeo.getAttribute('position') as THREE.BufferAttribute;
    const arr = pos.array as Float32Array;
    const rest = this.rest;
    const top = PROFILE[PROFILE.length - 1][0];
    for (let i = 0; i < pos.count; i++) {
      const x0 = rest[i * 3], y0 = rest[i * 3 + 1], z0 = rest[i * 3 + 2];
      const free = Math.pow(Math.max(0, 1 - y0 / 1.3), 1.6);
      const a = Math.atan2(x0, z0);
      const ripple = Math.sin(a * 3 + t * 2.6) * 0.5 + Math.sin(a * 5 - t * 3.4) * 0.3;
      const out = 1 + free * (0.08 * ripple * (0.4 + r) + 0.65 * b + 0.1 * r);
      arr[i * 3] = x0 * out + free * Math.sin(t * 0.8) * 0.04;
      // Aloft, the hem is swept back and a little up, as if the air were rising past it.
      arr[i * 3 + 2] = z0 * out + free * (0.24 * r + 0.2 * b);
      arr[i * 3 + 1] = Math.min(top, y0 + free * (0.1 * r + 0.18 * b + 0.04 * ripple * r));
    }
    pos.needsUpdate = true;
    this.cloakGeo.computeVertexNormals();
  }
}

// The player's first-person hand: a skinned, rigged hand mesh (WebXR generic hand, MIT)
// posed from the 21 tracked landmarks every camera frame and smoothed every render frame.
// It lives in camera space, so it always sits in front of the view.
//
// Gameplay (gestures, pinch point, palm point) keeps using the landmark joints, so the
// rig is purely visual. Until the model loads (or if it fails) a simple sphere-and-stick
// hand stands in.

import * as THREE from 'three';
import { addAura, addOutline, auraMaterial, outlineMaterial } from './toon';

const HAND_INK = outlineMaterial({ width: 0.0034, min: 0.25, far: 60 });
import type { Vec3 } from '../tracking/gestures';
import { FingerTrail, glowTexture } from './effects';
import { imageToNdc } from './aim';
import { Arm } from './arm';
import { BONE_NAMES, boneIndex, isRightHand, makeSolution, solveHand, type BindPose } from './handRig';

const BONES: [number, number, number][] = [
  [0, 1, 0.016], [1, 2, 0.014], [2, 3, 0.012], [3, 4, 0.011],
  [5, 6, 0.0115], [6, 7, 0.0105], [7, 8, 0.0095],
  [9, 10, 0.012], [10, 11, 0.011], [11, 12, 0.0098],
  [13, 14, 0.0112], [14, 15, 0.0102], [15, 16, 0.0092],
  [17, 18, 0.0098], [18, 19, 0.009], [19, 20, 0.0085],
  [0, 5, 0.016], [5, 9, 0.014], [9, 13, 0.014], [13, 17, 0.014], [0, 17, 0.017], [1, 5, 0.014],
];
const JOINT_R = [
  0.022, 0.017, 0.014, 0.012, 0.0115,
  0.0135, 0.0118, 0.0105, 0.0098,
  0.014, 0.0122, 0.011, 0.01,
  0.0132, 0.0115, 0.0102, 0.0094,
  0.0125, 0.0102, 0.0092, 0.0087,
];
const I_WRIST = boneIndex('wrist');
const I_MIDDLE = boneIndex('middle-finger-phalanx-proximal');
const I_INDEX_TIP = boneIndex('index-finger-tip');
const I_INDEX_DISTAL = boneIndex('index-finger-phalanx-distal');

interface Rig {
  root: THREE.Group;
  bones: THREE.Bone[];
  armatureInv: THREE.Matrix4;
  bind: BindPose;
  skin: THREE.MeshPhysicalMaterial;
}

export class Hand3D {
  readonly group = new THREE.Group();
  readonly joints: THREE.Vector3[] = Array.from({ length: 21 }, () => new THREE.Vector3());
  private fallback = new THREE.Group();
  private spheres: THREE.InstancedMesh;
  private bones: THREE.InstancedMesh;
  private blade: THREE.Group;
  private bladeLen = 0;
  private bladeTarget = 0;
  private tipGlow: THREE.Sprite;
  private palmGlow: THREE.Sprite;
  private trail = new FingerTrail();
  private opacity = 0;
  private material: THREE.MeshStandardMaterial;
  private rig: Rig | null = null;
  /** The sleeve, forearm and upper arm behind the hand. */
  readonly arm = new Arm();
  private shells: THREE.Object3D[] = [];
  /** The flame round the hand while a spell is charged: set `auraLevel` (0..1) every frame. */
  readonly aura = { uAura: { value: 0 }, uColor: { value: new THREE.Color() }, uTime: { value: 0 } };
  auraLevel = 0;
  private solution = makeSolution();
  private hasTarget = false;
  private mirror = 1;
  private chiralityVotes = 0;
  private dispPos = BONE_NAMES.map(() => new THREE.Vector3());
  private dispQuat = BONE_NAMES.map(() => new THREE.Quaternion());
  private dispScale = 1;
  private snapNext = true;
  private wasVisible = false;
  visibleTarget = false;
  spellColor = new THREE.Color('#c9a8ff');
  charge = 0;
  /** Extra glow while actively casting (pinching, blade out). */
  casting = 0;
  loadError: string | null = null;

  constructor() {
    this.material = new THREE.MeshStandardMaterial({ color: '#f2c9a5', roughness: 0.55, metalness: 0, transparent: true });
    const sphere = new THREE.SphereGeometry(1, 14, 10);
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 12, 1, true);
    this.spheres = new THREE.InstancedMesh(sphere, this.material, 21);
    this.bones = new THREE.InstancedMesh(cyl, this.material, BONES.length);
    for (const m of [this.spheres, this.bones]) {
      m.frustumCulled = false;
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    }
    this.fallback.add(this.spheres, this.bones);

    // Spell blade: a slim glowing crystal blade along the index finger.
    this.blade = new THREE.Group();
    const bladeGeo = new THREE.OctahedronGeometry(1, 0);
    bladeGeo.scale(0.016, 0.5, 0.005);
    bladeGeo.translate(0, 0.5, 0);
    const core = new THREE.Mesh(bladeGeo, new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.2, 2.5), transparent: true, opacity: 0.95, fog: false }));
    const glowGeo = new THREE.OctahedronGeometry(1, 0);
    glowGeo.scale(0.05, 0.56, 0.03);
    glowGeo.translate(0, 0.5, 0);
    const glow = new THREE.Mesh(glowGeo, new THREE.MeshBasicMaterial({ color: '#b48cff', transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.blade.add(glow, core);
    this.blade.visible = false;

    this.tipGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#c9a8ff', blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true }));
    this.tipGlow.scale.setScalar(0.05);
    this.palmGlow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: '#8fd8ff', blending: THREE.AdditiveBlending, depthWrite: false, fog: false, transparent: true, opacity: 0 }));
    this.palmGlow.scale.setScalar(0.2);

    this.group.add(this.fallback, this.blade, this.tipGlow, this.palmGlow, this.trail.mesh);
    this.group.visible = false;
    this.group.renderOrder = 30;
  }

  get rigged() {
    return this.rig !== null;
  }

  /** Loads the rigged hand model. Safe to call once; the game runs without it. */
  async load(url: string) {
    try {
      const [{ GLTFLoader }, { MeshoptDecoder }] = await Promise.all([
        import('three/addons/loaders/GLTFLoader.js'),
        import('three/addons/libs/meshopt_decoder.module.js'),
      ]);
      const loader = new GLTFLoader();
      loader.setMeshoptDecoder(MeshoptDecoder);
      const gltf = await loader.loadAsync(url);
      this.setupRig(gltf.scene);
    } catch (e) {
      this.loadError = String(e);
      console.warn('Hand model failed to load; using the simple hand', e);
    }
  }

  private setupRig(scene: THREE.Group) {
    const root = new THREE.Group();
    root.add(scene);
    root.updateMatrixWorld(true);
    const bones: THREE.Bone[] = [];
    for (const n of BONE_NAMES) {
      const b = scene.getObjectByName(n);
      if (!b) throw new Error(`hand rig: bone ${n} missing`);
      bones.push(b as THREE.Bone);
    }
    const armature = bones[0].parent!;
    const armatureInv = armature.matrixWorld.clone().invert();
    const bind: BindPose = { pos: [], quat: [] };
    for (const b of bones) {
      const p = new THREE.Vector3();
      const q = new THREE.Quaternion();
      b.matrixWorld.decompose(p, q, new THREE.Vector3());
      bind.pos.push(p);
      bind.quat.push(q);
    }
    const skin = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#e9b796'),
      roughness: 0.52,
      metalness: 0,
      sheen: 0.55,
      sheenRoughness: 0.45,
      sheenColor: new THREE.Color('#ff9e80'),
      clearcoat: 0.06,
      clearcoatRoughness: 0.6,
      alphaHash: true,
    });
    const rim = { value: new THREE.Color('#c9a8ff') };
    skin.onBeforeCompile = (sh) => {
      sh.uniforms.uRim = rim;
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform vec3 uRim;')
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          {
            vec3 V = normalize(vViewPosition);
            float ndv = clamp(dot(normal, V), 0.0, 1.0);
            float fres = pow(1.0 - ndv, 3.0);
            // Light passing through thin skin (fake subsurface) and a magic-tinted rim.
            totalEmissiveRadiance += vec3(0.55, 0.14, 0.08) * 0.22 * (1.0 - ndv * 0.6);
            totalEmissiveRadiance += uRim * fres * 0.9;
          }`,
        )
        .replace(
          '#include <opaque_fragment>',
          `{
            // Skin in full sun must stay skin: hold its brightest channel near white so red and
            // green cannot both clip (which turns a hand yellow).
            float pk = max(outgoingLight.r, max(outgoingLight.g, outgoingLight.b));
            if (pk > 0.92) outgoingLight *= (0.92 + (pk - 0.92) * 0.08) / pk;
            // And green light off the meadow must not turn it olive: pull the hue back to skin.
            float sl = dot(outgoingLight, vec3(0.3, 0.5, 0.2));
            outgoingLight = mix(outgoingLight, vec3(1.0, 0.72, 0.58) * sl * 1.5, 0.55);
          }
          #include <opaque_fragment>`,
        );
    };
    skin.userData.rim = rim;
    const skinned: THREE.SkinnedMesh[] = [];
    scene.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isMesh) {
        m.material = skin;
        m.frustumCulled = false;
        m.renderOrder = 30;
        if (m.isSkinnedMesh) skinned.push(m);
      }
    });
    // After the walk: a shell added during it would be walked too, and get a shell of its own.
    for (const m of skinned) this.shells.push(addOutline(m, HAND_INK));
    const auraMat = auraMaterial(this.aura, 0.01, 0.03);
    for (const m of skinned) addAura(m, auraMat);
    this.rig = { root, bones, armatureInv, bind, skin };
    this.group.add(root, this.arm.group);
    this.fallback.visible = false;
    this.snapNext = true;
  }

  /**
   * Places the hand. `image` = smoothed image landmarks (not mirrored); `world` = smoothed
   * world landmarks (metres). The palm centre goes where the hand is in the (mirrored)
   * webcam frame; the shape comes from the world landmarks.
   */
  setLandmarks(image: Vec3[], world: Vec3[], camera: THREE.PerspectiveCamera, aspectVideo: number, handedness = 'Right', at?: { x: number; y: number }) {
    const pc = palmCenter(image);
    // The game decides where on screen the palm goes (below the aim reticle).
    const ndc = at ?? imageToNdc(pc.x, pc.y);
    // Apparent palm size drives depth: a closer hand looks bigger and sits closer.
    const size = Math.hypot((image[9].x - image[0].x) * aspectVideo, image[9].y - image[0].y);
    const depth = THREE.MathUtils.clamp(0.62 * (0.17 / Math.max(size, 0.02)), this.depthRange[0], this.depthRange[1]);
    const th = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
    const anchor = new THREE.Vector3(ndc.x * depth * th * camera.aspect, ndc.y * depth * th, -depth);
    const wc = palmCenter(world);
    for (let i = 0; i < 21; i++) {
      const w = world[i];
      // MediaPipe (x right, y down, z away from webcam) -> player's eye frame. This is a
      // rotation (not a mirror), so a right hand stays a right hand.
      this.joints[i].set(-(w.x - wc.x), -(w.y - wc.y), w.z - wc.z).add(anchor);
    }
    this.visibleTarget = true;
    if (this.rig) {
      // Change chirality only after it holds for a few frames (the label can flicker).
      const want = this.forced !== null ? (this.forced ? 1 : -1) : isRightHand(handedness, this.joints) ? 1 : -1;
      if (want !== this.mirror) {
        if (++this.chiralityVotes > 6) {
          this.mirror = want;
          this.chiralityVotes = 0;
          this.snapNext = true;
        }
      } else this.chiralityVotes = 0;
      const m = this.mirror;
      const lm = this.joints.map((j) => new THREE.Vector3(j.x * m, j.y, j.z));
      solveHand(this.rig.bind, lm, this.solution);
      this.hasTarget = true;
    }
  }

  showBlade(on: boolean) {
    this.bladeTarget = on ? 1 : 0;
  }

  /** Camera-local midpoint between thumb tip and index tip. */
  pinchPoint(out = new THREE.Vector3()) {
    return out.copy(this.joints[4]).add(this.joints[8]).multiplyScalar(0.5);
  }

  palmPoint(out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    for (const i of [0, 5, 9, 13, 17]) out.add(this.joints[i]);
    return out.multiplyScalar(0.2);
  }

  /** Where the index fingertip is drawn (rig bone when loaded, landmark otherwise). */
  private tip(out: THREE.Vector3) {
    if (!this.rig) return out.copy(this.joints[8]);
    return out.copy(this.dispPos[I_INDEX_TIP]).multiply(this.rig.root.scale);
  }

  update(dt: number) {
    // A hand that reappears jumps to its new pose instead of sliding in from the old one.
    if (this.visibleTarget && !this.wasVisible) this.snapNext = true;
    this.wasVisible = this.visibleTarget && this.opacity > 0.02;
    const target = this.visibleTarget && !this.suppressed ? 1 : 0;
    this.opacity += (target - this.opacity) * Math.min(1, dt * 10);
    this.group.visible = this.opacity > 0.02;
    this.material.opacity = this.opacity;
    if (!this.group.visible) {
      this.trail.push(null, 0);
      return;
    }
    this.aura.uAura.value += (this.auraLevel * this.opacity - this.aura.uAura.value) * Math.min(1, dt * 9);
    this.aura.uColor.value.copy(this.spellColor);
    this.aura.uTime.value = performance.now() / 1000;
    if (this.rig) this.updateRig(dt);
    else this.updateFallback();

    // Blade along the index finger.
    this.bladeLen += (this.bladeTarget - this.bladeLen) * Math.min(1, dt * 14);
    this.blade.visible = this.bladeLen > 0.02;
    const tip = this.tip(new THREE.Vector3());
    if (this.blade.visible) {
      const base = this.rig ? this.dispPos[I_INDEX_DISTAL].clone().multiply(this.rig.root.scale) : this.joints[6].clone();
      const d = tip.clone().sub(base).normalize();
      this.blade.position.copy(tip);
      this.blade.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d);
      this.blade.scale.set(1, 0.24 * this.bladeLen, 1);
      const glowMat = (this.blade.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial;
      glowMat.color.copy(this.spellColor).multiplyScalar(1.1);
    }

    // Fingertip glow + trail in the spell colour; palm glow while charging frost.
    const live = Math.max(this.casting, this.bladeLen, this.charge);
    this.tipGlow.position.copy(tip);
    const tm = this.tipGlow.material as THREE.SpriteMaterial;
    tm.color.copy(this.spellColor).multiplyScalar(1.2 + live * 0.9);
    tm.opacity = this.tipLight ? this.opacity * (0.6 + live * 0.4) : 0;
    this.tipGlow.scale.setScalar(0.035 + live * 0.03);
    this.trail.setColor(this.spellColor, 1.6 + live * 2.5);
    this.trail.push(tip, this.tipLight ? this.opacity * (0.35 + live * 0.65) : 0);
    this.palmPoint(this.palmGlow.position);
    const pm = this.palmGlow.material as THREE.SpriteMaterial;
    pm.opacity = this.charge * this.opacity;
    pm.color.setRGB(0.9 + this.charge * 1.5, 1.6 + this.charge * 1.5, 2.2 + this.charge * 2);
    this.palmGlow.scale.setScalar(0.08 + this.charge * 0.2 + Math.sin(performance.now() * 0.02) * 0.01 * this.charge);
    if (this.rig) (this.rig.skin.userData.rim as { value: THREE.Color }).value.copy(this.spellColor).multiplyScalar(0.35 + live * 0.9);
  }

  private updateRig(dt: number) {
    const rig = this.rig!;
    rig.skin.opacity = this.opacity;
    for (const sh of this.shells) sh.visible = this.opacity > 0.85;
    if (!this.hasTarget) return;
    const sol = this.solution;
    const snap = this.snapNext;
    // Quick enough to feel attached to the real hand, slow enough to hide the camera's 30 steps a second.
    const k = snap ? 1 : 1 - Math.exp(-dt * this.follow);
    this.snapNext = false;
    this.dispScale += (sol.scale - this.dispScale) * k;
    rig.root.scale.set(this.mirror * this.dispScale, this.dispScale, this.dispScale);
    const tmpM = new THREE.Matrix4();
    const one = new THREE.Vector3(1, 1, 1);
    for (let b = 0; b < rig.bones.length; b++) {
      this.dispPos[b].lerp(sol.pos[b], k);
      this.dispQuat[b].slerp(sol.quat[b], k);
      // Rig space -> armature-local (the bones' parent).
      tmpM.compose(this.dispPos[b], this.dispQuat[b], one).premultiply(rig.armatureInv);
      tmpM.decompose(rig.bones[b].position, rig.bones[b].quaternion, rig.bones[b].scale);
    }
    // The arm: from the wrist back to an elbow and a shoulder below the view (camera space;
    // rig space is mirrored for a left hand).
    const sc = rig.root.scale;
    const wrist = _w.copy(this.dispPos[I_WRIST]).multiply(sc);
    const back = _bk.copy(this.dispPos[I_WRIST]).sub(this.dispPos[I_MIDDLE]).multiply(sc).normalize();
    if (snap) this.arm.reset();
    this.arm.update(dt, wrist, back, this.mirror > 0, this.dispScale);
    this.arm.group.visible = this.opacity > 0.5;
  }

  private updateFallback() {
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const s = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < 21; i++) {
      m.compose(this.joints[i], q.identity(), s.setScalar(JOINT_R[i]));
      this.spheres.setMatrixAt(i, m);
    }
    const dir = new THREE.Vector3();
    const mid = new THREE.Vector3();
    BONES.forEach(([a, b, r], k) => {
      dir.subVectors(this.joints[b], this.joints[a]);
      const len = dir.length();
      mid.addVectors(this.joints[a], this.joints[b]).multiplyScalar(0.5);
      q.setFromUnitVectors(up, dir.normalize());
      m.compose(mid, q, s.set(r, len, r));
      this.bones.setMatrixAt(k, m);
    });
    this.spheres.instanceMatrix.needsUpdate = true;
    this.bones.instanceMatrix.needsUpdate = true;
  }

  hide() {
    this.visibleTarget = false;
  }

  /** Fixes the hand as a right or a left one (hands that are posed, not tracked). */
  forceChirality(right: boolean | null) {
    this.forced = right;
    if (right !== null && this.mirror !== (right ? 1 : -1)) {
      this.mirror = right ? 1 : -1;
      this.snapNext = true;
    }
  }
  private forced: boolean | null = null;

  /** How near and how far the hand may come (metres from the eye); palm size picks the depth. */
  depthRange: [number, number] = [0.45, 0.95];
  /** How fast the drawn hand closes on the tracked one (1/s). */
  follow = 45;
  /** Hidden whatever the tracker says (staff spells show the staff alone). */
  suppressed = false;
  /** Turns the spell-blade fingertip light and trail on or off (off for bare-hand spells). */
  tipLight = true;
}

const _w = new THREE.Vector3();
const _bk = new THREE.Vector3();

export function palmCenter(lm: Vec3[]): Vec3 {
  const ids = [0, 5, 9, 13, 17];
  let x = 0, y = 0, z = 0;
  for (const i of ids) {
    x += lm[i].x;
    y += lm[i].y;
    z += lm[i].z;
  }
  return { x: x / 5, y: y / 5, z: z / 5 };
}

export { imageToNdc };

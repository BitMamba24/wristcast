// Bare hands for the spells that are cast without the staff. With mouse and keys nobody is
// tracking a hand, so this module makes one up: for each of those spells it gives the pose
// of one or two first-person hands as 21 landmarks each, blended between "at rest",
// "charged" and "released" from the charge level and the time since the cast. The hand
// models are then posed from these landmarks exactly as they are from a webcam hand.
// Pure math: no rendering.

import * as THREE from 'three';
import type { Vec3 } from '../tracking/gestures';
import { localHand } from '../tracking/synth';
import type { SpellId } from './spells/types';
import { chargeEase, tremble } from './anim';

export interface HandPose {
  right: boolean;
  /** MediaPipe-style world landmarks (x right, y down, z away from the viewer's camera), palm-centred. */
  world: Vec3[];
  /** Where the palm sits on screen (NDC). */
  ndc: { x: number; y: number };
  /** Apparent palm length in the picture (0..1): bigger is closer to the eye. */
  size: number;
}

interface Key {
  /** Palm position on screen for the right hand (the left mirrors it). */
  ndc: [number, number];
  size: number;
  /**
   * [pitch, yaw, roll] in degrees. Roll turns the hand about its own fingers first (0 = palm
   * away from the viewer, 180 = palm toward, 90 = the right hand's palm facing left); pitch
   * then tips the fingers forward (negative) or back; yaw turns the whole hand left or right.
   */
  rot: [number, number, number];
  /** 0 = flat open hand, 0.5 = cupped, 1 = fist. */
  curl: number;
  /** Moves both hands sideways together (NDC): a two-hand pose held off-centre. */
  shift?: number;
}

interface Script {
  hands: 1 | 2;
  /** Hands the webcam has to see, when fewer than are drawn with the mouse. */
  track?: 1;
  rest: Key;
  charged: Key;
  cast: Key;
  /**
   * Keys for the left hand when it is not simply the mirror image of the right: positions
   * are then given as they are on screen (not mirrored), rotations still as for a right hand.
   */
  left?: { rest: Key; charged: Key; cast: Key };
}

const PALM = [0, 5, 9, 13, 17];
/** The three hand shapes blended between, in the viewer's frame (fingers +y, palm facing away, -z). */
const SHAPES = (['ext', 'half', 'curl'] as const).map((f) => {
  const pts = localHand({ thumb: f === 'curl' ? 'in' : 'out', fingers: [f, f, f, f] }).map((p) => new THREE.Vector3(-p.x, p.y, -p.z));
  const c = new THREE.Vector3();
  for (const i of PALM) c.add(pts[i]);
  c.multiplyScalar(1 / PALM.length);
  return pts.map((p) => p.sub(c));
});

/** How each bare-hand spell holds its hands. */
export const HAND_SCRIPTS: Partial<Record<SpellId, Script>> = {
  // The hand reaches into the sky, then cups the stolen sun and opens on the throw.
  sunfall: {
    hands: 1,
    rest: { ndc: [0.38, -0.5], size: 0.145, rot: [-40, 4, 125], curl: 0.12 },
    charged: { ndc: [0.39, -0.55], size: 0.17, rot: [-80, -10, 178], curl: 0.29 },
    cast: { ndc: [0.10, -0.24], size: 0.12, rot: [-25, 4, 6], curl: 0.05 },
  },
  // An open palm turned up, the orb sitting in it; thrown with a push forward.
  vortex: {
    hands: 1,
    rest: { ndc: [0.42, -0.66], size: 0.17, rot: [-78, -12, 178], curl: 0.14 },
    charged: { ndc: [0.3, -0.5], size: 0.17, rot: [-82, -14, 180], curl: 0.12 },
    cast: { ndc: [0.2, -0.28], size: 0.12, rot: [-22, 0, 10], curl: 0.05 },
  },
  // A hooked hand held low with lightning in it, driven forward on the dash.
  storm: {
    hands: 1,
    rest: { ndc: [0.46, -0.6], size: 0.17, rot: [-64, 14, 40], curl: 0.55 },
    charged: { ndc: [0.46, -0.6], size: 0.17, rot: [-64, 14, 40], curl: 0.55 },
    cast: { ndc: [0.2, -0.3], size: 0.12, rot: [-82, 6, 80], curl: 0.3 },
  },
  // The two wrists pressed together, one hand above with its palm down, one below with its
  // palm up, fingers hooked and spread: a mouth that holds the light. Held at the side, then
  // driven forward with the wrists still together and the mouth opening wider.
  sunlance: {
    hands: 2,
    rest: { ndc: [0.38, -0.62], size: 0.16, rot: [-58, 6, 0], curl: 0.42 },
    charged: { ndc: [0.4, -0.3], size: 0.17, rot: [-52, 18, 0], curl: 0.5 },
    cast: { ndc: [0.02, -0.2], size: 0.125, rot: [-38, 0, 0], curl: 0.36 },
    left: {
      rest: { ndc: [0.38, -0.86], size: 0.16, rot: [-122, 6, 180], curl: 0.42 },
      charged: { ndc: [0.4, -0.58], size: 0.17, rot: [-128, 18, 180], curl: 0.5 },
      cast: { ndc: [0.02, -0.5], size: 0.125, rot: [-142, 0, 180], curl: 0.36 },
    },
  },
  // Both arms held out wide with the palms turned down, fingers pointing outward; on the
  // release they are thrown apart, out to the edges of the view. At rest the hands hang low
  // and open, palms down (that is also how they hang while the wave goes out). One tracked
  // hand is enough with the webcam: a fist gathers, an open hand lets go.
  push: {
    hands: 2,
    track: 1,
    rest: { ndc: [0.6, -0.68], size: 0.16, rot: [-80, -18, 0], curl: 0.26 },
    charged: { ndc: [0.78, -0.16], size: 0.18, rot: [-84, -46, 0], curl: 0.05 },
    cast: { ndc: [0.95, 0.1], size: 0.15, rot: [-62, -78, 0], curl: 0 },
  },
  // Both hands raised, open, under the sphere; thrown down and forward.
  star: {
    hands: 2,
    rest: { ndc: [0.44, -0.72], size: 0.16, rot: [-58, 0, 160], curl: 0.3 },
    charged: { ndc: [0.34, 0.5], size: 0.15, rot: [38, -10, 0], curl: 0.06 },
    cast: { ndc: [0.26, -0.3], size: 0.12, rot: [-62, 0, 0], curl: 0.1 },
  },
};

const DEG = Math.PI / 180;
const qa = new THREE.Quaternion();
const qb = new THREE.Quaternion();
const euler = new THREE.Euler();
const rollQ = new THREE.Quaternion();
const FINGERS = new THREE.Vector3(0, 1, 0);
const quat = (k: Key, out: THREE.Quaternion) => out.setFromEuler(euler.set(k.rot[0] * DEG, k.rot[1] * DEG, 0, 'YXZ')).multiply(rollQ.setFromAxisAngle(FINGERS, k.rot[2] * DEG));
interface Posed {
  ndc: [number, number];
  size: number;
  q: THREE.Quaternion;
  curl: number;
  shift: number;
}
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);

function blend(a: Key, b: Key, t: number): Posed {
  return { shift: lerp(a.shift ?? 0, b.shift ?? 0, t), ndc: [lerp(a.ndc[0], b.ndc[0], t), lerp(a.ndc[1], b.ndc[1], t)], size: lerp(a.size, b.size, t), q: quat(a, qa).clone().slerp(quat(b, qb), t), curl: lerp(a.curl, b.curl, t) };
}

/** The 21 points of a hand curled by `curl` (0..1), in the viewer's frame, palm-centred. */
function shape(curl: number): THREE.Vector3[] {
  const c = Math.min(1, Math.max(0, curl)) * 2;
  const i = Math.min(1, Math.floor(c));
  const t = c - i;
  return SHAPES[i].map((p, k) => p.clone().lerp(SHAPES[i + 1][k], t));
}

export interface HandState {
  /** 0..1 while the spell is being charged. */
  charge: number;
  /**
   * How far into the thrust the hands are: 0 held, 1 thrust out. Values from castCurve run
   * below 0 (the pull back before the release) and above 1 (the overshoot).
   */
  cast: number;
  /** 0..1: the hands coming up into view after the spell is picked. */
  appear: number;
  time: number;
}

/** True for the spells cast with bare hands. */
export function bareHands(id: SpellId): 0 | 1 | 2 {
  const s = HAND_SCRIPTS[id];
  return s ? s.track ?? s.hands : 0;
}

/** The hand poses for a bare-hand spell right now (one or two), or none for a staff spell. */
export function spellHandPoses(id: SpellId, s: HandState): HandPose[] {
  const script = HAND_SCRIPTS[id];
  if (!script) return [];
  const charge = chargeEase(s.charge);
  // Inside 0..1 the thrust is eased; outside it the pose runs on past its keys.
  const raw = Math.min(1.3, Math.max(-0.35, s.cast));
  const cast = raw <= 0 || raw >= 1 ? raw : smooth(raw);
  // A slow breath at rest, a tremble that grows near full charge; and the rise into view.
  const held = Math.max(0, 1 - Math.abs(cast));
  const [tx, ty] = tremble(s.charge, s.time);
  const bob = Math.sin(s.time * 1.7) * 0.012 * (1 - charge) + ty * 0.014 * held;
  const jitter = tx * 0.01 * held;
  const drop = (1 - smooth(Math.min(1, Math.max(0, s.appear)))) * -0.9;
  const out: HandPose[] = [];
  for (let h = 0; h < script.hands; h++) {
    const right = h === 0;
    // The left hand follows its own keys when it has them, or mirrors the right.
    const own = !right && script.left ? script.left : null;
    const keys = own ?? script;
    const held_ = blend(keys.rest, keys.charged, charge);
    const now = cast !== 0 ? blendPose(held_, keys.cast, cast) : held_;
    // Fingers lead and trail the hand: they tighten in the pull back and fly open past the mark.
    now.curl = Math.min(1, Math.max(0, now.curl + Math.max(0, -cast) * 0.5 - Math.max(0, cast - 1) * 0.9));
    const m = right ? 1 : -1;
    const world = shape(now.curl).map((p) => {
      const v = p.clone().applyQuaternion(now.q);
      // Viewer's frame -> MediaPipe world (x right, y down, z away); the left hand is the mirror image.
      return { x: -v.x * m, y: -v.y, z: v.z };
    });
    out.push({ right, world, ndc: { x: (own ? now.ndc[0] : now.ndc[0] * m) + now.shift + jitter * (own ? 1 : m), y: now.ndc[1] + bob + drop }, size: now.size });
  }
  return out;
}

function blendPose(a: Posed, k: Key, t: number): Posed {
  return { shift: lerp(a.shift, k.shift ?? 0, t), ndc: [lerp(a.ndc[0], k.ndc[0], t), lerp(a.ndc[1], k.ndc[1], t)] as [number, number], size: lerp(a.size, k.size, t), q: a.q.clone().slerp(quat(k, qb), t), curl: lerp(a.curl, k.curl, t) };
}

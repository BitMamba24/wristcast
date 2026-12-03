// Aiming math, kept free of rendering so it can be unit-tested: view angles, the ray
// through a screen point, turning the view when the hand nears a screen edge, and the
// mapping from the tracked hand to the aim reticle.

export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** Yaw 0 looks along -z; positive yaw turns left. Pitch is up-positive. Radians. */
export interface ViewAngles {
  yaw: number;
  pitch: number;
}

export const PITCH_LIMIT = 1.45;

export function forward(a: ViewAngles): Vec3Like {
  const c = Math.cos(a.pitch);
  return { x: -Math.sin(a.yaw) * c, y: Math.sin(a.pitch), z: -Math.cos(a.yaw) * c };
}

/**
 * Unit direction of the ray from the eye through a screen point. `ndcX`, `ndcY` run -1..1
 * (right and up positive); `fovY` is the vertical field of view in degrees.
 */
export function rayFromNdc(ndcX: number, ndcY: number, fovY: number, aspect: number, view: ViewAngles): Vec3Like {
  const t = Math.tan((fovY * Math.PI) / 360);
  // Camera space: x right, y up, looking down -z.
  let x = ndcX * t * aspect, y = ndcY * t, z = -1;
  const l = Math.hypot(x, y, z);
  x /= l; y /= l; z /= l;
  // Pitch about x, then yaw about y.
  const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
  const y1 = y * cp - z * sp, z1 = y * sp + z * cp;
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
  return { x: x * cy + z1 * sy, y: y1, z: -x * sy + z1 * cy };
}

/** View angles that look from one point at another. */
export function anglesToward(from: Vec3Like, to: Vec3Like): ViewAngles {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  return { yaw: Math.atan2(-dx, -dz), pitch: Math.atan2(dy, Math.hypot(dx, dz)) };
}

/** Mouse look: pixels moved -> new angles. Moving right turns right, moving up looks up. */
export function applyLook(view: ViewAngles, dxPx: number, dyPx: number, sensitivity = 0.0023): ViewAngles {
  return { yaw: wrapAngle(view.yaw - dxPx * sensitivity), pitch: clampPitch(view.pitch - dyPx * sensitivity) };
}

export function clampPitch(p: number) {
  return Math.max(-PITCH_LIMIT, Math.min(PITCH_LIMIT, p));
}

export function wrapAngle(a: number) {
  return a - Math.PI * 2 * Math.floor((a + Math.PI) / (Math.PI * 2));
}

/**
 * Gentle view turning while the aiming hand is near a screen edge. Returns turn rates in
 * radians per second (yaw positive = left). Nothing happens inside the dead zone; past it
 * the rate eases in, so small aiming moves near the middle never move the view.
 */
export function edgeTurn(ndcX: number, ndcY: number, dead = 0.55, maxYaw = 1.7, maxPitch = 0.9): ViewAngles {
  const ramp = (v: number) => {
    const a = Math.abs(v);
    if (a <= dead) return 0;
    const t = Math.min(1, (a - dead) / (1 - dead));
    return Math.sign(v) * t * t;
  };
  return { yaw: -ramp(ndcX) * maxYaw || 0, pitch: ramp(ndcY) * maxPitch || 0 };
}

/** Keyboard turning: a comfortable 120 degrees a second, a little faster at a sprint. */
export const TURN_SPEED = (120 * Math.PI) / 180;
export const TURN_SPRINT = 1.25;

/**
 * Eases the keyboard turn rate (rad/s, left positive) toward what the keys ask for
 * (`want` -1..1), so a turn starts and stops smoothly instead of snapping.
 */
export function easeTurn(rate: number, want: number, sprint: boolean, dt: number) {
  const target = Math.max(-1, Math.min(1, want)) * TURN_SPEED * (sprint ? TURN_SPRINT : 1);
  // About a tenth of a second to get up to speed, a little quicker to stop.
  const k = 1 - Math.exp(-Math.max(0, dt) * (target === 0 ? 16 : 11));
  const next = rate + (target - rate) * k;
  return Math.abs(next) < 2e-3 && target === 0 ? 0 : next;
}

/** How far in from the edge of the webcam picture the turning zone starts, and where it is at full speed. */
export const EDGE_ZONE = 0.25;
export const EDGE_FULL = 0.1;

/**
 * Turning the view with the hand itself (webcam play): a palm held in the outer part of the
 * webcam picture turns the view that way, slowly at the inner edge of the zone and at full
 * speed near the edge of the picture. `x`, `y` are the palm in the picture (0..1, not
 * mirrored). Returns the rates (rad/s) and `amount`, each -1..1, for the on-screen marker
 * (x positive = turning right, y positive = looking up).
 */
export function handEdgeTurn(x: number, y: number, maxYaw = 1.7, maxPitch = 0.9): ViewAngles & { amount: { x: number; y: number } } {
  const ramp = (v: number) => {
    // v: 0 at the middle of the picture, 1 at its edge.
    const a = Math.abs(v);
    const from = 1 - 2 * EDGE_ZONE, to = 1 - 2 * EDGE_FULL;
    if (a <= from) return 0;
    const t = Math.min(1, (a - from) / (to - from));
    return Math.sign(v) * t * t * (3 - 2 * t);
  };
  // The picture is a mirror: a hand at its left edge (x near 0) is at the player's right.
  const ax = ramp((0.5 - x) * 2), ay = ramp((0.5 - y) * 2);
  return { yaw: -ax * maxYaw || 0, pitch: ay * maxPitch || 0, amount: { x: ax, y: ay } };
}

/**
 * Maps a (non-mirrored) webcam image point to screen NDC: mirrored, with a little gain so
 * the player can reach the screen edges without leaving the camera frame.
 */
export function imageToNdc(x: number, y: number) {
  const gain = 1.35;
  const clamp = (v: number) => Math.max(-1.2, Math.min(1.2, v));
  return { x: clamp((1 - x - 0.5) * 2 * gain), y: clamp(-(y - 0.5) * 2 * gain + 0.15) };
}

/** Where in the webcam picture a relaxed, raised hand has its palm (image coordinates). */
export const HAND_NEUTRAL = { x: 0.5, y: 0.48 };

/**
 * Where the hand aims on screen. A palm at the neutral spot (the middle of the webcam
 * picture) aims at the middle of the screen; moving the hand moves the reticle, with enough
 * gain that every part of the screen is reachable while the hand stays in the picture. It
 * uses only the wrist and knuckles, so making a fist or pinching does not move the aim.
 * `lm` are the 21 image landmarks (not mirrored).
 */
export function handAimNdc(lm: readonly Vec3Like[], videoToScreenAspect?: number) {
  let px = 0, py = 0;
  for (const i of [0, 5, 9, 13, 17]) {
    px += lm[i].x;
    py += lm[i].y;
  }
  px /= 5;
  py /= 5;
  const clamp = (v: number) => Math.max(-1, Math.min(1, v));
  if (videoToScreenAspect !== undefined) {
    // For a drawn cut, preserve the angle in camera pixels after mirroring onto the viewport.
    const ratio = Math.sqrt(videoToScreenAspect);
    return { x: clamp((HAND_NEUTRAL.x - px) * 3.3 * ratio), y: clamp((HAND_NEUTRAL.y - py) * 3.3 / ratio) };
  }
  return { x: clamp((HAND_NEUTRAL.x - px) * 2 * 1.5), y: clamp((HAND_NEUTRAL.y - py) * 2 * 1.7) };
}

/**
 * Where the hand itself is drawn for a given aim: below the reticle, so the staff's orb
 * (at the reticle) floats over the fingertips, and never so low that the hand leaves the view.
 */
export function handScreenNdc(aim: { x: number; y: number }) {
  return { x: aim.x, y: Math.max(-0.92, aim.y - 0.4) };
}

/** Exponential smoothing that lets big, fast moves through and holds still against jitter. */
export class AimSmoother {
  x = 0;
  y = 0;
  private has = false;
  constructor(private slow = 9, private fast = 34, private fastAt = 0.25) {}
  reset() {
    this.has = false;
  }
  update(tx: number, ty: number, dt: number) {
    if (!this.has) {
      this.x = tx;
      this.y = ty;
      this.has = true;
      return this;
    }
    const d = Math.hypot(tx - this.x, ty - this.y);
    const rate = this.slow + (this.fast - this.slow) * Math.min(1, d / this.fastAt);
    const k = 1 - Math.exp(-rate * dt);
    this.x += (tx - this.x) * k;
    this.y += (ty - this.y) * k;
    return this;
  }
}

/** First hit of a ray on a height function, by marching then bisecting. Null = no hit. */
export function marchHeight(origin: Vec3Like, dir: Vec3Like, height: (x: number, z: number) => number, maxDist = 300): number | null {
  let prev = 0;
  for (let t = 0.5; t <= maxDist; t += Math.max(0.5, t * 0.04)) {
    if (origin.y + dir.y * t < height(origin.x + dir.x * t, origin.z + dir.z * t)) {
      let lo = prev, hi = t;
      for (let i = 0; i < 12; i++) {
        const mid = (lo + hi) / 2;
        if (origin.y + dir.y * mid < height(origin.x + dir.x * mid, origin.z + dir.z * mid)) hi = mid;
        else lo = mid;
      }
      return hi;
    }
    prev = t;
  }
  return null;
}

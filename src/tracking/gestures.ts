// Gesture classification for MediaPipe's 21 hand landmarks.
//
// classifyHand() is a pure function: it looks at one frame and returns a raw label
// plus the metrics it used. GestureRecognizer adds the time dimension: debounce,
// pinch hysteresis, a grace period when the hand drops out, and dwell timing.
//
// All thresholds are ratios of the palm size (wrist to middle-finger knuckle), so
// they do not depend on how far the hand is from the camera. Use world landmarks
// (metres) when available; image landmarks also work because only ratios are used.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export type GestureLabel = 'none' | 'open' | 'fist' | 'point' | 'pinch' | 'two' | 'three' | 'rock' | 'pinky' | 'side' | 'down' | 'twoSide' | 'threeSide' | 'rockSide' | 'pinkySide' | 'twoDown' | 'unknown';

export const GESTURE_NAMES: Record<GestureLabel, string> = {
  none: 'No hand',
  open: 'Open palm',
  fist: 'Fist',
  point: 'Point',
  pinch: 'Pinch',
  two: 'Two fingers',
  three: 'Three fingers',
  rock: 'Horns (index and pinky)',
  pinky: 'Pinky up',
  side: 'Open hand sideways',
  down: 'Open hand pointing down',
  twoSide: 'Two fingers turned sideways',
  threeSide: 'Three fingers turned sideways',
  rockSide: 'Horns turned sideways',
  pinkySide: 'Pinky turned sideways',
  twoDown: 'Two fingers pointing down',
  unknown: '...',
};

// Landmark indices
export const WRIST = 0;
export const THUMB = [1, 2, 3, 4] as const;
export const INDEX = [5, 6, 7, 8] as const;
export const MIDDLE = [9, 10, 11, 12] as const;
export const RING = [13, 14, 15, 16] as const;
export const PINKY = [17, 18, 19, 20] as const;
export const FINGERS = [INDEX, MIDDLE, RING, PINKY] as const;

export const PINCH_ENTER = 0.25; // thumb tip to index tip, in palm sizes
export const PINCH_EXIT = 0.4;

export interface HandMetrics {
  palm: number;
  /** thumb, index, middle, ring, pinky */
  extended: [boolean, boolean, boolean, boolean, boolean];
  /** straightness per finger: cosine between the first and the last bone direction (1 = straight). */
  straight: [number, number, number, number, number];
  /** thumb tip to index tip distance divided by palm size. */
  pinch: number;
  /** index tip to wrist distance divided by palm size. */
  indexReach: number;
  /**
   * Which way the hand points in the camera picture: angle in radians between "up" and the
   * wrist-to-middle-knuckle line (0 = fingers up, PI/2 = sideways, PI = fingers down).
   */
  tilt: number;
}

export interface Classification {
  label: GestureLabel;
  metrics: HandMetrics;
}

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const len = (a: Vec3) => Math.hypot(a.x, a.y, a.z);
export const dist = (a: Vec3, b: Vec3) => len(sub(a, b));
function cosAngle(a: Vec3, b: Vec3): number {
  const la = len(a);
  const lb = len(b);
  if (la < 1e-9 || lb < 1e-9) return 0;
  return (a.x * b.x + a.y * b.y + a.z * b.z) / (la * lb);
}

export function computeMetrics(lm: readonly Vec3[]): HandMetrics {
  const wrist = lm[WRIST];
  const palm = Math.max(dist(wrist, lm[MIDDLE[0]]), 1e-6);

  const straight: number[] = [];
  const extended: boolean[] = [];

  // Thumb: straight-ish and its tip held away from the index knuckle.
  const thumbStraight = cosAngle(sub(lm[THUMB[2]], lm[THUMB[1]]), sub(lm[THUMB[3]], lm[THUMB[2]]));
  const thumbOut = dist(lm[THUMB[3]], lm[INDEX[0]]) / palm;
  straight.push(thumbStraight);
  extended.push(thumbStraight > 0.5 && thumbOut > 0.55);

  for (const f of FINGERS) {
    const [mcp, pip, , tip] = f;
    const s = cosAngle(sub(lm[pip], lm[mcp]), sub(lm[tip], lm[pip]));
    straight.push(s);
    const reach = dist(lm[tip], wrist) > dist(lm[pip], wrist) * 1.1;
    extended.push(s > 0.55 && reach);
  }

  return {
    palm,
    extended: extended as HandMetrics['extended'],
    straight: straight as HandMetrics['straight'],
    pinch: dist(lm[THUMB[3]], lm[INDEX[3]]) / palm,
    indexReach: dist(lm[INDEX[3]], wrist) / palm,
    tilt: handTilt(lm),
  };
}

/** MediaPipe has y pointing down. A hand pointing at the camera counts as upright. */
function handTilt(lm: readonly Vec3[]): number {
  const v = sub(lm[MIDDLE[0]], lm[WRIST]);
  const flat = Math.hypot(v.x, v.y);
  if (flat < len(v) * 0.5) return 0;
  return Math.atan2(Math.abs(v.x), -v.y);
}

export const TILT_SIDE = Math.PI / 4;
export const TILT_DOWN = (Math.PI * 3) / 4;

export function labelFromMetrics(m: HandMetrics, pinchThreshold = PINCH_ENTER): GestureLabel {
  // A pinch needs the thumb and index tips together while the index still reaches out
  // from the palm; in a fist the index tip sits against the palm, much closer to the wrist.
  if (m.pinch < pinchThreshold && m.indexReach > 1.05) return 'pinch';
  const [, i, mi, r, p] = m.extended;
  const count = Number(i) + Number(mi) + Number(r) + Number(p);
  if (count === 4) return m.tilt > TILT_DOWN ? 'down' : m.tilt > TILT_SIDE ? 'side' : 'open';
  if (count === 0) return 'fist';
  if (i && count === 1) return 'point';
  // The same finger shapes turned on their side pick the second row of spells.
  const side = m.tilt > TILT_SIDE;
  if (p && count === 1) return side ? 'pinkySide' : 'pinky';
  // Two fingers pointed at the ground pick the Almighty Push.
  if (i && mi && count === 2) return m.tilt > TILT_DOWN ? 'twoDown' : side ? 'twoSide' : 'two';
  if (i && p && count === 2) return side ? 'rockSide' : 'rock';
  if (i && mi && r && !p) return side ? 'threeSide' : 'three';
  return 'unknown';
}

export function classifyHand(lm: readonly Vec3[]): Classification {
  if (lm.length !== 21) throw new Error(`expected 21 landmarks, got ${lm.length}`);
  const metrics = computeMetrics(lm);
  return { label: labelFromMetrics(metrics), metrics };
}

// ---------------------------------------------------------------------------

export interface RecognizerOptions {
  /** A new label must hold this long before it becomes the stable label. */
  confirmMs: number;
  /** Keep the last label this long after the hand disappears. */
  lostGraceMs: number;
}

export interface RecognizerState {
  label: GestureLabel;
  /** How long the stable label has been held. */
  heldMs: number;
  /** True while the hand is missing but inside the grace period. */
  lost: boolean;
  /** Present when a hand was seen this frame. */
  metrics: HandMetrics | null;
  /** True on the frame the stable label changed. */
  changed: boolean;
  previous: GestureLabel;
}

export class GestureRecognizer {
  private stable: GestureLabel = 'none';
  private stableSince = 0;
  private candidate: GestureLabel = 'none';
  private candidateSince = 0;
  private lastSeen = -Infinity;
  private lastMetrics: HandMetrics | null = null;
  readonly opts: RecognizerOptions;

  constructor(opts: Partial<RecognizerOptions> = {}) {
    this.opts = { confirmMs: 90, lostGraceMs: 300, ...opts };
  }

  reset() {
    this.stable = 'none';
    this.candidate = 'none';
    this.lastSeen = -Infinity;
    this.lastMetrics = null;
  }

  /** Feed one frame. Pass null landmarks when no hand was detected. */
  update(landmarks: readonly Vec3[] | null, now: number): RecognizerState {
    const previous = this.stable;
    let raw: GestureLabel;
    let metrics: HandMetrics | null = null;
    let lost = false;

    if (landmarks) {
      this.lastSeen = now;
      metrics = computeMetrics(landmarks);
      this.lastMetrics = metrics;
      // Pinch hysteresis: once pinching, stay pinched until the tips clearly separate.
      const threshold = this.stable === 'pinch' ? PINCH_EXIT : PINCH_ENTER;
      raw = labelFromMetrics(metrics, threshold);
      if (this.stable === 'pinch' && metrics.pinch < PINCH_EXIT) raw = 'pinch';
    } else if (now - this.lastSeen <= this.opts.lostGraceMs) {
      raw = this.stable;
      lost = true;
    } else {
      raw = 'none';
      this.lastMetrics = null;
    }

    // 'unknown' frames (transitions between poses) never replace a stable pose on their own,
    // unless they persist for a while.
    const confirm = raw === 'none' ? 0 : raw === 'unknown' ? this.opts.confirmMs * 3 : this.opts.confirmMs;

    if (raw !== this.candidate) {
      this.candidate = raw;
      this.candidateSince = now;
    }
    if (this.candidate !== this.stable && now - this.candidateSince >= confirm) {
      this.stable = this.candidate;
      this.stableSince = now;
    }

    return {
      label: this.stable,
      heldMs: now - this.stableSince,
      lost,
      metrics: metrics ?? (lost ? this.lastMetrics : null),
      changed: this.stable !== previous,
      previous,
    };
  }
}

// ---------------------------------------------------------------------------

/**
 * Detects an open palm pushed toward the screen. The webcam faces the player, so a push
 * makes the hand grow in the image. Landmark z is too noisy for this; apparent palm size
 * is steady.
 */
export class PushDetector {
  private samples: { t: number; s: number }[] = [];
  private lastFire = -Infinity;
  constructor(
    public windowMs = 220,
    public growth = 1.18,
    public cooldownMs = 600,
  ) {}

  reset() {
    this.samples = [];
  }

  /** scale = palm size in image space (aspect-corrected). Returns true when a push fires. */
  update(isOpen: boolean, scale: number, now: number): boolean {
    if (!isOpen || !(scale > 0)) {
      this.samples = [];
      return false;
    }
    this.samples.push({ t: now, s: scale });
    while (this.samples.length && now - this.samples[0].t > this.windowMs) this.samples.shift();
    if (now - this.lastFire < this.cooldownMs || this.samples.length < 3) return false;
    let min = Infinity;
    for (const p of this.samples) min = Math.min(min, p.s);
    if (scale / min >= this.growth) {
      this.lastFire = now;
      this.samples = [];
      return true;
    }
    return false;
  }
}

/** Index (0 or 1) of the hand to cast with: the one nearest the previous casting wrist. */
export function primaryHand(wrists: { x: number; y: number }[], last: { x: number; y: number } | null) {
  if (wrists.length < 2 || !last) return 0;
  const d = (w: { x: number; y: number }) => Math.hypot(w.x - last.x, w.y - last.y);
  return d(wrists[1]) < d(wrists[0]) ? 1 : 0;
}

/** True when both hands are held up in the top part of the picture (palms above `line`, image y grows downward). */
export function handsRaised(a: readonly Vec3[], b: readonly Vec3[] | undefined | null, line = 0.42) {
  if (!b || a.length < 10 || b.length < 10) return false;
  return (a[0].y + a[9].y) / 2 < line && (b[0].y + b[9].y) / 2 < line;
}

/**
 * True when the two wrists are pressed together with one hand above the other: the wrists
 * are within about a palm of each other and the palms sit one over the other (more apart
 * up-and-down than side-to-side).
 */
export function handsStacked(a: readonly Vec3[], b: readonly Vec3[] | undefined | null, aspect = 4 / 3) {
  if (!b || a.length < 10 || b.length < 10) return false;
  const size = Math.hypot((a[9].x - a[0].x) * aspect, a[9].y - a[0].y);
  if (size < 1e-4) return false;
  const wrists = Math.hypot((a[0].x - b[0].x) * aspect, a[0].y - b[0].y);
  const dx = Math.abs((a[9].x - b[9].x) * aspect), dy = Math.abs(a[9].y - b[9].y);
  return wrists < size * 1.3 && dy > size * 0.7 && dy > dx;
}

/** True when two hands are held next to each other (wrists within about a hand and a half). */
export function handsTogether(a: readonly Vec3[], b: readonly Vec3[] | undefined | null, aspect = 4 / 3) {
  if (!b || a.length < 10 || b.length < 10) return false;
  const size = Math.hypot((a[9].x - a[0].x) * aspect, a[9].y - a[0].y);
  const gap = Math.hypot((a[9].x - b[9].x) * aspect, a[9].y - b[9].y);
  return size > 1e-4 && gap < size * 2.6;
}

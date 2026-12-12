// Quality tiers. High is the full look; Low has to run on a MacBook Air.
// The choice is stored in localStorage; without a stored choice the game starts on High
// and steps down if the first seconds of play run slow.

export type Quality = 'low' | 'medium' | 'high';
export const QUALITIES: Quality[] = ['low', 'medium', 'high'];
export const QUALITY_KEY = 'wristcast.quality';

export interface QualitySettings {
  pixelRatio: number;
  msaa: number;
  shadowMap: number;
  /** Softness of the shadow edge, in texels of the map. */
  shadowRadius: number;
  /** Half the side of the square the sun's shadows cover round the player (m). */
  shadowHalf: number;
  ao: boolean;
  bloom: boolean;
  /** Share of the grass instances drawn (0..1). */
  grass: number;
  flowers: number;
  /** Extra screen-space touches: chromatic aberration, grain. */
  fancyGrade: boolean;
  /** Particle budget multiplier. */
  particles: number;
  /** Share of the solid fire and smoke puffs spawned (0..1). */
  volume: number;
  /** Ink outlines: 0 none, 1 hands, staff and giant, 2 the world too. */
  ink: number;
  /** Sun shafts in the post pass. */
  rays: boolean;
  /** Share of the trees, bushes and rocks drawn (0..1). */
  scenery: number;
  /** Pooled physics pieces for broken trees and fences. */
  shards: number;
  /** Loose rubble casts shadows (each piece is one more draw in the shadow pass). */
  rubbleShadows: boolean;
}

/**
 * `webcam`: the hand tracker is running. It shares the GPU and has to read its result back
 * every camera frame, which stalls behind whatever the game has queued. Measured on an M5 Pro
 * at 2x: High with AO at 1.3x pixels drops to about 60 fps with 50 ms hitches; without AO at
 * 1x pixels it holds 100+ fps. So with the webcam on, every tier renders at 1x without AO.
 */
export function settingsFor(q: Quality, devicePixelRatio = 1, webcam = false): QualitySettings {
  const s = baseSettings(q, devicePixelRatio);
  if (webcam) {
    s.pixelRatio = Math.min(s.pixelRatio, 1);
    s.ao = false;
    s.rays = false;
  }
  return s;
}

function baseSettings(q: Quality, devicePixelRatio: number): QualitySettings {
  const dpr = Math.max(1, devicePixelRatio);
  switch (q) {
    case 'high':
      return { pixelRatio: Math.min(dpr, 1.3), msaa: 4, shadowMap: 4096, shadowRadius: 6, shadowHalf: 56, ao: true, bloom: true, grass: 1, flowers: 1, fancyGrade: true, particles: 1, volume: 1, ink: 2, rays: true, scenery: 1, shards: 420, rubbleShadows: true };
    case 'medium':
      return { pixelRatio: Math.min(dpr, 1.25), msaa: 4, shadowMap: 2048, shadowRadius: 4, shadowHalf: 46, ao: false, bloom: true, grass: 0.55, flowers: 0.7, fancyGrade: true, particles: 0.8, volume: 0.75, ink: 2, rays: true, scenery: 0.8, shards: 280, rubbleShadows: true };
    default:
      return { pixelRatio: 1, msaa: 0, shadowMap: 1024, shadowRadius: 2.5, shadowHalf: 36, ao: false, bloom: true, grass: 0.22, flowers: 0.4, fancyGrade: false, particles: 0.5, volume: 0.45, ink: 1, rays: false, scenery: 0.55, shards: 120, rubbleShadows: false };
  }
}

export function loadQuality(): Quality | null {
  try {
    const v = localStorage.getItem(QUALITY_KEY);
    return v && (QUALITIES as string[]).includes(v) ? (v as Quality) : null;
  } catch {
    return null;
  }
}

export function saveQuality(q: Quality) {
  try {
    localStorage.setItem(QUALITY_KEY, q);
  } catch {
    /* private mode or blocked storage: the choice just lasts this session */
  }
}

/**
 * Decides whether to step down, from frame times sampled while the game is actually
 * running (not behind the start screen, not in a hidden tab). It only ever steps down,
 * because a 60 Hz display caps the rate at 60 and that must still count as fine.
 */
export class AutoQuality {
  private samples: number[] = [];
  private settleUntil = 0;
  done = false;

  constructor(private threshold = 50, private windowMs = 2500, private settleMs = 1500) {}

  /** Starts (or restarts after a quality change) a measuring window. */
  arm(now: number) {
    this.samples = [];
    this.settleUntil = now + this.settleMs;
  }

  /**
   * Feeds one frame. Returns 'down' when the window is complete and the median frame rate
   * is below the threshold, 'ok' when it is complete and fine, or null while measuring.
   */
  frame(now: number, dt: number): 'down' | 'ok' | null {
    if (this.done || now < this.settleUntil || dt <= 0 || dt > 0.25) return null;
    this.samples.push(dt);
    const span = this.samples.reduce((a, b) => a + b, 0) * 1000;
    if (span < this.windowMs) return null;
    const sorted = [...this.samples].sort((a, b) => a - b);
    const fps = 1 / sorted[Math.floor(sorted.length / 2)];
    this.samples = [];
    return fps < this.threshold ? 'down' : 'ok';
  }
}

export function lower(q: Quality): Quality | null {
  const i = QUALITIES.indexOf(q);
  return i > 0 ? QUALITIES[i - 1] : null;
}

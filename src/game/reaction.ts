// How the whole screen answers a spell: camera shake that falls off with distance, and
// colour "moods" (a warm pink sky while a meteor is called, a dark drained one under a
// singularity) that ease in and out and blend when several spells run at once.
// Pure math, no rendering: the game feeds the result to the post pass, the sky and the fog.

export type Rgb = [number, number, number];

export interface Grade {
  /** Multiplies the picture. */
  tint: Rgb;
  /** 1 = unchanged, 0 = grey. */
  saturation: number;
  /** Multiplies brightness. */
  exposure: number;
  /** 0..1: how far the sky, the fog and the sunlight are pulled toward `stormTint`. */
  storm: number;
  stormTint: Rgb;
  /** 0..1: wind streaks and shimmer across the screen. */
  haze: number;
  /** 0..1: lens pull toward a point (the singularity). */
  lens: number;
  /** 0..1: radial blur toward a point. */
  blur: number;
}

export const NEUTRAL: Grade = { tint: [1, 1, 1], saturation: 1, exposure: 1, storm: 0, stormTint: [1, 1, 1], haze: 0, lens: 0, blur: 0 };

export const MOODS = {
  /** The sky turns warm pink while the circles open, and stays so through the blast. */
  meteor: { tint: [1.14, 0.9, 0.9], saturation: 1.08, exposure: 0.96, storm: 0.7, stormTint: [1.0, 0.5, 0.52], haze: 0, lens: 0, blur: 0 },
  /** Any big fire: a short warm push. */
  fire: { tint: [1.1, 0.97, 0.86], saturation: 1.08, exposure: 1.03, storm: 0.15, stormTint: [1.0, 0.62, 0.4], haze: 0.15, lens: 0, blur: 0 },
  singularity: { tint: [0.86, 0.84, 1.04], saturation: 0.45, exposure: 0.8, storm: 0.85, stormTint: [0.2, 0.16, 0.34], haze: 0, lens: 1, blur: 0.1 },
  tornado: { tint: [1.04, 0.95, 0.88], saturation: 0.86, exposure: 0.9, storm: 0.75, stormTint: [0.42, 0.36, 0.36], haze: 1, lens: 0, blur: 0 },
  /** Sunlance: everything bleaches toward hot gold, and the air shimmers. */
  sun: { tint: [1.1, 1.02, 0.86], saturation: 1.06, exposure: 1.02, storm: 0.25, stormTint: [1.0, 0.8, 0.5], haze: 0.75, lens: 0, blur: 0.06 },
  /** Gathering Star: the sky darkens behind it and everything under it is lit a cold white. */
  star: { tint: [0.99, 1.0, 1.06], saturation: 0.86, exposure: 1.06, storm: 0.6, stormTint: [0.4, 0.4, 0.58], haze: 0, lens: 0, blur: 0 },
  /** Eclipse Gate pulls the daylight out of the valley, leaving its corona in gold. */
  eclipse: { tint: [0.83, 0.83, 1.03], saturation: 0.58, exposure: 0.79, storm: 0.95, stormTint: [0.13, 0.095, 0.24], haze: 0, lens: 0, blur: 0 },
  /** Almighty Push: the colour and the sound drain out of the valley before the wave goes. */
  push: { tint: [0.97, 0.98, 1.03], saturation: 0.3, exposure: 0.92, storm: 0.8, stormTint: [0.52, 0.53, 0.58], haze: 0, lens: 0, blur: 0.2 },
  /** Storm Edge: the instant after the strike, drained and cold. */
  spark: { tint: [1.06, 1.02, 0.9], saturation: 0.7, exposure: 1.08, storm: 0.4, stormTint: [0.5, 0.48, 0.42], haze: 0, lens: 0, blur: 0 },
} satisfies Record<string, Grade>;

export type MoodId = keyof typeof MOODS;
export const MOOD_IDS = Object.keys(MOODS) as MoodId[];

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/**
 * 1 right at the source, 0 at `reach` and beyond, smooth in between. The inner fifth of
 * the reach is full strength, so standing next to a blast always shakes hard.
 */
export function shakeFalloff(dist: number, reach: number) {
  if (!(reach > 0)) return 0;
  const t = clamp01((dist / reach - 0.2) / 0.8);
  const k = 1 - t;
  return k * k * (3 - 2 * k);
}

/** Shake to add for an event of strength `amount` (0..1) felt `dist` metres away. */
export function shakeAt(amount: number, dist: number, reach: number) {
  return Math.max(0, amount) * shakeFalloff(dist, reach);
}

/** Frame-rate independent ease of `current` toward `target` (`rate` per second). */
export function ease(current: number, target: number, dt: number, rate: number) {
  return current + (target - current) * (1 - Math.exp(-Math.max(0, rate) * Math.max(0, dt)));
}

/**
 * Blends moods by weight (each 0..1). One mood at weight 1 gives that mood exactly. When the
 * weights add up to more than 1 they are scaled to share the picture, so several spells at
 * once never push the grade past the strongest single mood. Lens and blur are not shared:
 * they take the strongest request, since each belongs to one place on screen.
 */
export function blendGrades(weights: Partial<Record<MoodId, number>>): Grade {
  let total = 0;
  for (const id of MOOD_IDS) total += clamp01(weights[id] ?? 0);
  const norm = Math.max(1, total);
  const out: Grade = { tint: [1, 1, 1], saturation: 1, exposure: 1, storm: 0, stormTint: [0, 0, 0], haze: 0, lens: 0, blur: 0 };
  let stormSum = 0;
  for (const id of MOOD_IDS) {
    const raw = clamp01(weights[id] ?? 0);
    if (raw <= 0) continue;
    const m: Grade = MOODS[id];
    const w = raw / norm;
    for (let c = 0; c < 3; c++) out.tint[c] += (m.tint[c] - 1) * w;
    out.saturation += (m.saturation - 1) * w;
    out.exposure += (m.exposure - 1) * w;
    out.storm += m.storm * w;
    out.haze += m.haze * w;
    const sw = m.storm * w;
    for (let c = 0; c < 3; c++) out.stormTint[c] += m.stormTint[c] * sw;
    stormSum += sw;
    out.lens = Math.max(out.lens, m.lens * raw);
    out.blur = Math.max(out.blur, m.blur * raw);
  }
  if (stormSum > 1e-6) for (let c = 0; c < 3; c++) out.stormTint[c] /= stormSum;
  else out.stormTint = [1, 1, 1];
  out.storm = clamp01(out.storm);
  out.haze = clamp01(out.haze);
  return out;
}

interface Slot {
  value: number;
  target: number;
  at: { x: number; y: number; z: number } | null;
}

/**
 * Spells ask for a mood every frame they want it (`set`); the mixer eases each weight up
 * quickly and lets it fall away slowly once nobody asks any more.
 */
export class MoodMixer {
  private slots = new Map<MoodId, Slot>();

  constructor(private attack = 3.2, private release = 1.3) {
    for (const id of MOOD_IDS) this.slots.set(id, { value: 0, target: 0, at: null });
  }

  /** Request a mood for this frame. `at` is where it happens (for the lens and the blur). */
  set(id: MoodId, weight: number, at?: { x: number; y: number; z: number }) {
    const s = this.slots.get(id)!;
    const w = clamp01(weight);
    if (w >= s.target) {
      s.target = w;
      if (at) s.at = { x: at.x, y: at.y, z: at.z };
    }
  }

  update(dt: number) {
    for (const s of this.slots.values()) {
      s.value = ease(s.value, s.target, dt, s.target > s.value ? this.attack : this.release);
      if (s.target === 0 && s.value < 0.002) s.value = 0;
      s.target = 0;
    }
  }

  weights() {
    const w: Partial<Record<MoodId, number>> = {};
    for (const [id, s] of this.slots) if (s.value > 0) w[id] = s.value;
    return w;
  }

  /** Sum of all live weights: 0 means the picture is back to normal. */
  total() {
    let t = 0;
    for (const s of this.slots.values()) t += s.value;
    return t;
  }

  grade() {
    return blendGrades(this.weights());
  }

  /** World position of the strongest mood that pulls the lens, or null. */
  focus(): { x: number; y: number; z: number } | null {
    let best: Slot | null = null;
    let bw = 0;
    for (const [id, s] of this.slots) {
      const m: Grade = MOODS[id];
      const w = s.value * Math.max(m.lens, m.blur);
      if (w > bw && s.at) {
        bw = w;
        best = s;
      }
    }
    return best?.at ?? null;
  }

  reset() {
    for (const s of this.slots.values()) {
      s.value = 0;
      s.target = 0;
      s.at = null;
    }
  }
}

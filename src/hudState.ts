// What the thin HUD shows, as pure state: the first-run controls, the "?" help sheet, the
// settings popover and the webcam preview, and the small sums behind its moving parts (the
// trail behind a health bar, the damage numbers, the dash pip). No DOM here, so it can be
// tested.

export const HELP_SEEN_KEY = 'wristcast.help';

export interface HudState {
  /** The controls are spelled out on the start card (first visit only). */
  firstRun: boolean;
  /** The help sheet is open over the game. */
  help: boolean;
  settings: boolean;
  /** The small webcam picture (webcam play only). */
  preview: boolean;
}

export type HudAction = 'toggleHelp' | 'toggleSettings' | 'togglePreview' | 'close' | 'enter';

export function initialHud(seenHelp: boolean): HudState {
  return { firstRun: !seenHelp, help: false, settings: false, preview: true };
}

/** One popover at a time: opening help closes settings and the other way round. */
export function hudReduce(s: HudState, a: HudAction): HudState {
  switch (a) {
    case 'toggleHelp':
      return { ...s, help: !s.help, settings: false };
    case 'toggleSettings':
      return { ...s, settings: !s.settings, help: false };
    case 'togglePreview':
      return { ...s, preview: !s.preview };
    case 'close':
      return { ...s, help: false, settings: false };
    case 'enter':
      // Play has begun: the player has now seen the controls once.
      return { ...s, firstRun: false, help: false, settings: false };
  }
}

/** True while something is open that should take the mouse and keys away from the game. */
export function hudBlocksGame(s: HudState) {
  return s.help;
}

/**
 * Tracks each spell's rest so the icon can draw a ring that empties: the longest time left
 * seen since the rest began is taken as its full length.
 */
export class CooldownRings {
  private full = new Map<string, number>();

  /** Share of the rest still to go (1 just cast, 0 ready). */
  update(id: string, left: number): number {
    if (left <= 0.05) {
      this.full.delete(id);
      return 0;
    }
    const full = Math.max(this.full.get(id) ?? 0, left);
    this.full.set(id, full);
    return Math.min(1, left / full);
  }
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));

/** Seconds shown on a resting spell: whole seconds, and nothing in the last moment. */
export function cooldownText(left: number): string {
  return left > 0.9 ? String(Math.ceil(left)) : '';
}

/**
 * The pale trail behind a health bar that shows what a hit just took. It stays where the
 * bar was for a moment, then runs down to it; a new hit while it waits starts the wait
 * again, so a flurry reads as one loss. Healing (or a new giant) takes it straight up.
 */
export class DamageTrail {
  /** Where the trail ends, as a share of the bar (0..1). */
  value: number;
  private last: number;
  private wait = 0;

  constructor(start = 1, private holdFor = 0.45, private rate = 0.7) {
    this.value = start;
    this.last = start;
  }

  /** `to` is the bar's own share (0..1). Returns the trail's share, never below it. */
  update(to: number, dt: number): number {
    to = clamp01(to);
    if (to >= this.value) {
      this.value = to;
      this.wait = 0;
    } else {
      if (to < this.last - 1e-4) this.wait = this.holdFor;
      else if (this.wait > 0) this.wait -= dt;
      // A big loss runs down faster than a small one, so neither drags.
      else this.value = Math.max(to, this.value - (this.rate + (this.value - to) * 2.2) * dt);
    }
    this.last = to;
    return this.value;
  }

  /** True while the trail still shows more than the bar does. */
  get trailing() {
    return this.value > this.last + 1e-4;
  }
}

/** How big a hit reads on screen, 0 (a scratch) to 1 (a meteor): for the size of its number. */
export function hitWeight(amount: number): number {
  return clamp01(Math.sqrt(Math.max(0, amount) / 260));
}

export interface DamageNumber {
  amount: number;
  lethal: boolean;
  x: number;
  y: number;
  /** When its first hit landed (s). */
  born: number;
  live: boolean;
}

/**
 * The floating damage numbers, as a fixed pool. A beam hurts the giant every frame: hits
 * that land within `mergeFor` seconds of a number's first hit add to that number instead of
 * taking a new one, and when every slot is in use the oldest is taken over.
 */
export class DamageNumbers {
  readonly slots: DamageNumber[];
  private newest = -1;

  constructor(size = 8, readonly life = 0.95, readonly mergeFor = 0.22) {
    this.slots = Array.from({ length: size }, () => ({ amount: 0, lethal: false, x: 0, y: 0, born: 0, live: false }));
  }

  /** Records a hit. Returns the slot to draw and whether it is a new number or a merged one. */
  add(amount: number, lethal: boolean, x: number, y: number, now: number): { slot: number; fresh: boolean } {
    const recent = this.newest >= 0 ? this.slots[this.newest] : null;
    if (recent && recent.live && now - recent.born < this.mergeFor) {
      recent.amount += amount;
      recent.lethal = recent.lethal || lethal;
      return { slot: this.newest, fresh: false };
    }
    let slot = this.slots.findIndex((s) => !s.live);
    if (slot < 0) {
      slot = 0;
      for (let i = 1; i < this.slots.length; i++) if (this.slots[i].born < this.slots[slot].born) slot = i;
    }
    const s = this.slots[slot];
    s.amount = amount;
    s.lethal = lethal;
    s.x = x;
    s.y = y;
    s.born = now;
    s.live = true;
    this.newest = slot;
    return { slot, fresh: true };
  }

  /** Ends the numbers whose time is up, calling `gone` with each slot freed. */
  expire(now: number, gone: (slot: number) => void) {
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s.live && now - s.born >= this.life) {
        s.live = false;
        gone(i);
      }
    }
  }

  get active() {
    let n = 0;
    for (const s of this.slots) if (s.live) n++;
    return n;
  }
}

/** The dash pip by the reticle: empty on a dash, full when the next one is ready. */
export class DashMeter {
  private from = 0;
  private until = 0;
  private used = false;

  /** The player dashed at `now`; the next dash is ready in `readyIn` seconds. */
  begin(readyIn: number, now: number) {
    this.used = true;
    this.from = now;
    this.until = now + Math.max(0, readyIn);
  }

  /** 0 just dashed, 1 ready. */
  fill(now: number): number {
    if (this.until <= this.from) return 1;
    return clamp01((now - this.from) / (this.until - this.from));
  }

  /** Shown from the dash until a moment after it is ready again: the screen stays clear. */
  shown(now: number, linger = 0.8): boolean {
    return this.used && now < this.until + linger;
  }
}

export function loadHelpSeen(): boolean {
  try {
    return localStorage.getItem(HELP_SEEN_KEY) === '1';
  } catch {
    return false;
  }
}
export function saveHelpSeen() {
  try {
    localStorage.setItem(HELP_SEEN_KEY, '1');
  } catch {
    /* blocked storage: the controls just show again next time */
  }
}

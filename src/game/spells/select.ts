// Which gesture (or number key) selects which spell, and the dwell timer that makes a held
// gesture switch spells. Pure logic: no rendering, unit-tested.

import type { GestureLabel } from '../../tracking/gestures';
import type { SpellId } from './types';

/** Spell bar order; number key n selects SPELL_ORDER[n - 1]. */
export const SPELL_ORDER: SpellId[] = ['cleave', 'fireball', 'freeze', 'meteor', 'singularity', 'tornado', 'growth', 'vortex', 'storm', 'sunlance', 'star'];

/** The key that picks each slot: 1-9, then 0 and minus. */
export const SPELL_KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '-'];

/** Gesture held to pick each spell. None of them is a casting pose (open, fist, pinch). */
export const SELECT_GESTURE: Record<SpellId, GestureLabel> = {
  cleave: 'point',
  fireball: 'two',
  freeze: 'three',
  meteor: 'rock',
  singularity: 'pinky',
  tornado: 'side',
  growth: 'down',
  vortex: 'twoSide',
  storm: 'threeSide',
  sunlance: 'rockSide',
  star: 'pinkySide',
};

export const DWELL_MS = 400;

export function spellForGesture(label: GestureLabel): SpellId | null {
  for (const id of SPELL_ORDER) if (SELECT_GESTURE[id] === label) return id;
  return null;
}

export function spellForKey(code: string): SpellId | null {
  const m = /^(?:Digit|Numpad)([0-9])$/.exec(code);
  if (m) return SPELL_ORDER[m[1] === '0' ? 9 : Number(m[1]) - 1] ?? null;
  return code === 'Minus' || code === 'NumpadSubtract' ? SPELL_ORDER[10] ?? null : null;
}

export interface DwellResult {
  /** Spell the held gesture points at (for the progress ring), or null. */
  target: SpellId | null;
  progress: number;
  /** Set on the one update where the dwell completes. */
  select: SpellId | null;
}

/**
 * Turns "this gesture has been held for N ms" into spell switches. A gesture selects once
 * per hold, never re-selects the current spell, and is ignored while a cast is in progress
 * (`busy`), so charging or drawing can never switch spells by accident.
 */
export class DwellSelector {
  private done = false;
  constructor(private dwellMs = DWELL_MS) {}

  update(label: GestureLabel, heldMs: number, changed: boolean, current: SpellId, busy = false, available: readonly SpellId[] = SPELL_ORDER): DwellResult {
    if (changed) this.done = false;
    const target = spellForGesture(label);
    if (!target || busy || this.done || target === current || !available.includes(target)) return { target: null, progress: 0, select: null };
    const progress = Math.min(1, heldMs / this.dwellMs);
    if (progress >= 1) {
      this.done = true;
      return { target: null, progress: 0, select: target };
    }
    return { target, progress, select: null };
  }
}

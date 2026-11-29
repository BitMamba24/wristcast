// What the thin HUD shows, as pure state: the first-run controls, the "?" help sheet, the
// settings popover and the webcam preview. No DOM here, so it can be tested.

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

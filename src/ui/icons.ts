// Spell icons. Every spell has a line icon drawn for this game (below). A painted icon
// replaces it when the build holds one: `public/assets/icons/<spell id>.webp`.

import type { SpellId } from '../game/spells';

/** Line icons, 48 x 48, drawn in currentColor. Always there, so the bar is whole without art. */
export const ICONS: Record<SpellId, string> = {
  fireball: '<circle cx="28" cy="20" r="9" fill="currentColor"/><path d="M21 26 Q12 32 6 42 Q16 38 24 30" fill="currentColor" opacity="0.65"/><path d="M24 16 Q14 18 10 28" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.5"/>',
  meteor: '<ellipse cx="24" cy="10" rx="17" ry="5" fill="none" stroke="currentColor" stroke-width="2" opacity="0.7"/><ellipse cx="24" cy="10" rx="9" ry="2.6" fill="none" stroke="currentColor" stroke-width="1.4" opacity="0.5"/><path d="M27 14 L22 30" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" opacity="0.6"/><path d="M32 16 L26 31" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" opacity="0.4"/><circle cx="21" cy="36" r="7" fill="currentColor"/>',
  singularity: '<ellipse cx="24" cy="25" rx="20" ry="7" fill="none" stroke="currentColor" stroke-width="2.6" transform="rotate(-18 24 25)"/><circle cx="24" cy="25" r="9.5" fill="#120a24" stroke="currentColor" stroke-width="2"/><path d="M5.5 31 Q24 40 43 19" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
  tornado: '<g fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M8 9 Q24 4 40 9"/><path d="M11 17 Q25 12 37 17"/><path d="M15 25 Q25 21 33 26"/><path d="M19 33 Q25 30 29 34"/><path d="M22 41 Q24 39 26 41"/></g>',
  vortex: '<circle cx="24" cy="24" r="6.5" fill="currentColor"/><g fill="none" stroke="currentColor" stroke-linecap="round"><path d="M24 11 A13 13 0 0 1 37 24" stroke-width="3"/><path d="M24 37 A13 13 0 0 1 11 24" stroke-width="3"/><path d="M40 12 A20 20 0 0 1 43 30" stroke-width="2" opacity="0.6"/><path d="M8 36 A20 20 0 0 1 5 18" stroke-width="2" opacity="0.6"/><path d="M14 7 A20 20 0 0 1 31 5" stroke-width="2" opacity="0.45"/><path d="M34 41 A20 20 0 0 1 17 43" stroke-width="2" opacity="0.45"/></g>',
  storm: '<path d="M30 4 L15 25 H24 L18 44 L35 21 H26 Z" fill="currentColor"/><g stroke="currentColor" stroke-width="2.2" stroke-linecap="round" opacity="0.55"><path d="M4 14 H13"/><path d="M3 24 H10"/><path d="M5 34 H14"/></g>',
  sunlance: '<circle cx="11" cy="24" r="7" fill="currentColor"/><path d="M18 19 H45 V29 H18 Z" fill="currentColor" opacity="0.8"/><g stroke="currentColor" stroke-width="2" stroke-linecap="round" opacity="0.55"><path d="M22 13 H44"/><path d="M22 35 H44"/><path d="M11 10 V13"/><path d="M11 35 V38"/></g>',
  sunfall: '<circle cx="24" cy="24" r="10" fill="currentColor"/><path d="M24 2v7m0 30v7M2 24h7m30 0h7M8 8l5 5m22 22 5 5M8 40l5-5m22-22 5-5" fill="none" stroke="currentColor" stroke-width="2.7" stroke-linecap="round"/>',
  skyrend: '<path d="M3 36 22 17l-2 8L45 8 26 31l2-10Z" fill="currentColor"/><path d="m8 39 12-9m12-16 8-7" fill="none" stroke="currentColor" stroke-width="1.7"/>',
  eclipse: '<circle cx="24" cy="24" r="13" fill="none" stroke="currentColor" stroke-width="2"/><path d="M31 11a13 13 0 0 1-3 25c7-8 9-16 3-25Z" fill="currentColor"/><path d="M24 3v5m0 32v5M3 24h5m32 0h5M9 9l4 4m22 22 4 4M9 39l4-4m22-22 4-4" stroke="currentColor" stroke-width="2"/>',
  push: '<circle cx="24" cy="24" r="5" fill="currentColor"/><circle cx="24" cy="24" r="11" fill="none" stroke="currentColor" stroke-width="2.4"/><circle cx="24" cy="24" r="18" fill="none" stroke="currentColor" stroke-width="1.6" opacity="0.55" stroke-dasharray="7 5"/><path d="M24 1v6M24 41v6M1 24h6M41 24h6M7.5 7.5l4.3 4.3M36.2 36.2l4.3 4.3M7.5 40.5l4.3-4.3M36.2 11.8l4.3-4.3" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  star: '<path d="M24 5 L28 20 L43 24 L28 28 L24 43 L20 28 L5 24 L20 20 Z" fill="currentColor"/><g fill="currentColor" opacity="0.65"><circle cx="9" cy="9" r="2"/><circle cx="40" cy="10" r="1.6"/><circle cx="39" cy="39" r="2"/><circle cx="8" cy="38" r="1.6"/></g>',
};

// The painted icons are found when the game is built, not asked for at run time: a file that
// is not there is never requested, so a build without art makes no failed request at all.
// To add art, put `<spell id>.webp` in `public/assets/icons/` and build again.
const PAINTED = import.meta.glob('/public/assets/icons/*.webp', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;

/** `{ fireball: '/assets/...' }` from the paths the build found. Pure, so it can be tested. */
export function paintedIndex(found: Record<string, string>): Partial<Record<string, string>> {
  const out: Partial<Record<string, string>> = {};
  for (const [path, url] of Object.entries(found)) {
    const id = /([^/]+)\.webp$/.exec(path)?.[1];
    if (id && url) out[id] = url;
  }
  return out;
}

const painted = paintedIndex(PAINTED);

/** The address of a spell's painted icon, or null when this build has none. */
export function paintedIcon(id: SpellId): string | null {
  return painted[id] ?? null;
}

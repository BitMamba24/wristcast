// Developer mode's data: which sound slots have a custom file, each slot's volume, and the
// names the player gave the spells. Everything lives in the browser only (a small key-value
// store, IndexedDB when there is one), never on a server and never in the repo. Pure logic:
// no DOM and no audio here, so it is unit-tested with an in-memory store.

import type { SpellId } from '../game/spells/types';

export interface SoundSlot {
  /** `<spell>.<layer>`, also the storage key. */
  id: string;
  spell: SpellId;
  /** What the player hears it as. */
  label: string;
}

/** Every sound a spell makes that can be swapped, in spell-bar order. */
export const SOUND_SLOTS: SoundSlot[] = [
  { id: 'fireball.cast', spell: 'fireball', label: 'Throw' },
  { id: 'fireball.impact', spell: 'fireball', label: 'Explosion' },
  { id: 'meteor.charge', spell: 'meteor', label: 'Circles open' },
  { id: 'meteor.cast', spell: 'meteor', label: 'Fall' },
  { id: 'meteor.impact', spell: 'meteor', label: 'Impact' },
  { id: 'singularity.cast', spell: 'singularity', label: 'Hum while it feeds (loop)' },
  { id: 'singularity.impact', spell: 'singularity', label: 'Collapse' },
  { id: 'tornado.cast', spell: 'tornado', label: 'Wind (loop)' },
  { id: 'vortex.charge', spell: 'vortex', label: 'Winding up (loop)' },
  { id: 'vortex.cast', spell: 'vortex', label: 'Throw' },
  { id: 'vortex.impact', spell: 'vortex', label: 'Burst' },
  { id: 'storm.charge', spell: 'storm', label: 'Crackle in the hand (loop)' },
  { id: 'storm.cast', spell: 'storm', label: 'Dash and strike' },
  { id: 'sunlance.charge', spell: 'sunlance', label: 'Gathering light' },
  { id: 'sunlance.cast', spell: 'sunlance', label: 'Beam' },
  { id: 'star.charge', spell: 'star', label: 'Gathering' },
  { id: 'star.cast', spell: 'star', label: 'Throw' },
  { id: 'star.impact', spell: 'star', label: 'Impact' },
  { id: 'skyrend.cast', spell: 'skyrend', label: 'Trace the cut' },
  { id: 'skyrend.impact', spell: 'skyrend', label: 'Split the sky' },
  { id: 'eclipse.charge', spell: 'eclipse', label: 'Wind the dial' },
  { id: 'eclipse.cast', spell: 'eclipse', label: 'Total eclipse' },
  { id: 'eclipse.impact', spell: 'eclipse', label: 'Shock wave' },
  { id: 'sunfall.grab', spell: 'sunfall', label: 'Pull the sun from the sky' },
  { id: 'sunfall.hold', spell: 'sunfall', label: 'Sun in the hand (loop)' },
  { id: 'sunfall.cast', spell: 'sunfall', label: 'Throw the sun' },
  { id: 'sunfall.impact', spell: 'sunfall', label: 'Solar blast' },
  { id: 'push.charge', spell: 'push', label: 'Rise and gather' },
  { id: 'push.cast', spell: 'push', label: 'Release' },
  { id: 'push.impact', spell: 'push', label: 'The wave crosses the valley' },
];

export const MAX_NAME = 24;
export const MAX_SOUND_BYTES = 8 * 1024 * 1024;
export const SOUND_TYPES = ['mp3', 'wav', 'm4a', 'ogg'];

/** The smallest thing the logic needs from a store. Values must survive a structured clone. */
export interface KV {
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  keys(): Promise<string[]>;
}

export class MemoryKV implements KV {
  private m = new Map<string, unknown>();
  async get(key: string) {
    return this.m.get(key);
  }
  async set(key: string, value: unknown) {
    this.m.set(key, value);
  }
  async delete(key: string) {
    this.m.delete(key);
  }
  async keys() {
    return [...this.m.keys()];
  }
}

export interface StoredSound {
  /** File name as chosen, for display. */
  name: string;
  type: string;
  bytes: ArrayBuffer;
}

/** A name fit for the spell bar: trimmed, single-spaced, no control characters, at most MAX_NAME long. */
export function cleanName(raw: string): string {
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NAME).trim();
}

/** A slot volume: 1 is as recorded, 0 silent, 2 the most; anything else falls back to 1. */
export function cleanVolume(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(2, Math.max(0, n)) : 1;
}

/** Why a file cannot be used, or null when it can. Decoding is checked separately, by the browser. */
export function soundProblem(name: string, size: number): string | null {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (!SOUND_TYPES.includes(ext)) return `Use an ${SOUND_TYPES.join(', ')} file`;
  if (size <= 0) return 'The file is empty';
  if (size > MAX_SOUND_BYTES) return `The file is over ${MAX_SOUND_BYTES / 1024 / 1024} MB`;
  return null;
}

const isSlot = (id: string) => SOUND_SLOTS.some((s) => s.id === id);

/**
 * The overrides in memory, mirrored to the store. Every store call is guarded: if storage
 * is blocked or fails, the change still applies for this session and `persistent` goes false.
 */
export class Overrides {
  readonly sounds = new Map<string, StoredSound>();
  readonly volumes = new Map<string, number>();
  readonly names = new Map<SpellId, string>();
  /** False once a store call has failed: changes then last only until the page closes. */
  persistent = true;

  constructor(private store: KV, private spells: readonly SpellId[]) {}

  private async guard<T>(run: () => Promise<T>): Promise<T | undefined> {
    try {
      return await run();
    } catch {
      this.persistent = false;
      return undefined;
    }
  }

  /** Reads everything back. Unknown or damaged entries are skipped, never thrown. */
  async load() {
    const keys = (await this.guard(() => this.store.keys())) ?? [];
    for (const key of keys) {
      const value = await this.guard(() => this.store.get(key));
      const [kind, id] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
      if (kind === 'sound' && isSlot(id)) {
        const s = value as Partial<StoredSound> | undefined;
        if (s && s.bytes instanceof ArrayBuffer && s.bytes.byteLength > 0 && typeof s.name === 'string') this.sounds.set(id, { name: s.name, type: String(s.type ?? ''), bytes: s.bytes });
      } else if (kind === 'vol' && isSlot(id)) this.volumes.set(id, cleanVolume(value));
      else if (kind === 'name' && (this.spells as readonly string[]).includes(id)) {
        const n = typeof value === 'string' ? cleanName(value) : '';
        if (n) this.names.set(id as SpellId, n);
      }
    }
  }

  /** The name to show for a spell. */
  nameOf(spell: SpellId, fallback: string) {
    return this.names.get(spell) ?? fallback;
  }

  volumeOf(slot: string) {
    return this.volumes.get(slot) ?? 1;
  }

  /** Sets (or, for an empty name, clears) a spell's name. Returns the name now in force, or null for the default. */
  async setName(spell: SpellId, raw: string): Promise<string | null> {
    const n = cleanName(raw);
    if (!n) {
      await this.resetName(spell);
      return null;
    }
    this.names.set(spell, n);
    await this.guard(() => this.store.set(`name:${spell}`, n));
    return n;
  }

  async resetName(spell: SpellId) {
    this.names.delete(spell);
    await this.guard(() => this.store.delete(`name:${spell}`));
  }

  /** Stores a custom file for a slot. Throws on an unknown slot or an unusable file. */
  async setSound(slot: string, sound: StoredSound) {
    if (!isSlot(slot)) throw new Error(`unknown sound slot ${slot}`);
    const problem = soundProblem(sound.name, sound.bytes.byteLength);
    if (problem) throw new Error(problem);
    this.sounds.set(slot, sound);
    await this.guard(() => this.store.set(`sound:${slot}`, sound));
  }

  async setVolume(slot: string, v: unknown) {
    if (!isSlot(slot)) return 1;
    const c = cleanVolume(v);
    this.volumes.set(slot, c);
    await this.guard(() => this.store.set(`vol:${slot}`, c));
    return c;
  }

  /** Back to the default sound at the default volume. */
  async resetSlot(slot: string) {
    this.sounds.delete(slot);
    this.volumes.delete(slot);
    await this.guard(() => this.store.delete(`sound:${slot}`));
    await this.guard(() => this.store.delete(`vol:${slot}`));
  }

  /** Everything back to how the game ships. */
  async resetAll() {
    for (const slot of [...new Set([...this.sounds.keys(), ...this.volumes.keys()])]) await this.resetSlot(slot);
    for (const spell of [...this.names.keys()]) await this.resetName(spell);
    // Anything else left under our prefixes (older slot ids).
    for (const key of (await this.guard(() => this.store.keys())) ?? []) if (/^(sound|vol|name):/.test(key)) await this.guard(() => this.store.delete(key));
  }
}

import { describe, expect, it } from 'vitest';
import { cleanName, cleanVolume, MAX_NAME, MAX_SOUND_BYTES, MemoryKV, Overrides, SOUND_SLOTS, soundProblem, type KV } from '../src/dev/overrides';
import { LOOP_SLOTS, SLOT_METHODS } from '../src/game/audio';
import { SPELL_ORDER } from '../src/game/spells/select';

const bytes = (n = 64) => new Uint8Array(n).fill(7).buffer;
const fresh = (store: KV = new MemoryKV()) => new Overrides(store, SPELL_ORDER);

describe('developer mode: slots', () => {
  it('every spell has at least one sound slot, with unique ids named after the spell', () => {
    for (const id of SPELL_ORDER) expect(SOUND_SLOTS.some((s) => s.spell === id), id).toBe(true);
    expect(new Set(SOUND_SLOTS.map((s) => s.id)).size).toBe(SOUND_SLOTS.length);
    for (const s of SOUND_SLOTS) expect(s.id.startsWith(`${s.spell}.`)).toBe(true);
  });

  it('every slot is wired to a sound event, and no event is wired twice', () => {
    for (const s of SOUND_SLOTS) expect(SLOT_METHODS[s.id], s.id).toBeTruthy();
    expect(Object.keys(SLOT_METHODS).sort()).toEqual(SOUND_SLOTS.map((s) => s.id).sort());
    expect(new Set(Object.values(SLOT_METHODS)).size).toBe(Object.keys(SLOT_METHODS).length);
  });
});

describe('developer mode: loop slots', () => {
  it('every slot labelled as a loop is played as one, so a custom file there keeps sounding', () => {
    const labelled = SOUND_SLOTS.filter((s) => /loop|while/i.test(s.label)).map((s) => s.id).sort();
    expect(labelled.length).toBeGreaterThan(0);
    expect([...LOOP_SLOTS].sort()).toEqual(labelled);
  });
});

describe('developer mode: names, volumes, files', () => {
  it('cleans names: trimmed, single-spaced, no control characters, capped', () => {
    expect(cleanName('  Big   Boom \n')).toBe('Big Boom');
    expect(cleanName('a\u0000b\tc')).toBe('a b c');
    expect(cleanName('x'.repeat(80)).length).toBe(MAX_NAME);
    expect(cleanName('   ')).toBe('');
  });

  it('clamps volumes to 0..2 and falls back to 1 for nonsense', () => {
    expect(cleanVolume(0.5)).toBe(0.5);
    expect(cleanVolume(9)).toBe(2);
    expect(cleanVolume(-1)).toBe(0);
    expect(cleanVolume('1.5')).toBe(1.5);
    expect(cleanVolume('loud')).toBe(1);
    expect(cleanVolume(NaN)).toBe(1);
  });

  it('accepts mp3, wav, m4a and ogg up to the size cap, and says why not otherwise', () => {
    for (const n of ['a.mp3', 'b.WAV', 'c.m4a', 'd.ogg']) expect(soundProblem(n, 1000)).toBeNull();
    expect(soundProblem('notes.txt', 1000)).toMatch(/mp3/);
    expect(soundProblem('a.wav', 0)).toMatch(/empty/);
    expect(soundProblem('a.wav', MAX_SOUND_BYTES + 1)).toMatch(/MB/);
  });
});

describe('developer mode: overrides and storage', () => {
  it('a name, a sound and a volume survive a reload (a new Overrides on the same store)', async () => {
    const store = new MemoryKV();
    const a = fresh(store);
    expect(await a.setName('fireball', '  Ember  Shot ')).toBe('Ember Shot');
    await a.setSound('fireball.cast', { name: 'pew.wav', type: 'audio/wav', bytes: bytes() });
    expect(await a.setVolume('fireball.cast', 1.4)).toBe(1.4);
    const b = fresh(store);
    await b.load();
    expect(b.nameOf('fireball', 'Fireball')).toBe('Ember Shot');
    expect(b.nameOf('meteor', 'Meteor')).toBe('Meteor');
    expect(b.sounds.get('fireball.cast')?.name).toBe('pew.wav');
    expect(b.sounds.get('fireball.cast')?.bytes.byteLength).toBe(64);
    expect(b.volumeOf('fireball.cast')).toBe(1.4);
    expect(b.volumeOf('meteor.impact')).toBe(1);
    expect(b.persistent).toBe(true);
  });

  it('an empty name puts the default back', async () => {
    const o = fresh();
    await o.setName('meteor', 'Sky Rock');
    expect(await o.setName('meteor', '   ')).toBeNull();
    expect(o.nameOf('meteor', 'Meteor')).toBe('Meteor');
  });

  it('reset of one slot leaves the others; reset all clears everything, in the store too', async () => {
    const store = new MemoryKV();
    const o = fresh(store);
    await o.setSound('fireball.cast', { name: 'a.wav', type: '', bytes: bytes() });
    await o.setSound('meteor.impact', { name: 'b.mp3', type: '', bytes: bytes() });
    await o.setVolume('meteor.impact', 0.3);
    await o.setName('star', 'Big One');
    await o.resetSlot('fireball.cast');
    expect(o.sounds.has('fireball.cast')).toBe(false);
    expect(o.sounds.has('meteor.impact')).toBe(true);
    await o.resetAll();
    expect(o.sounds.size + o.volumes.size + o.names.size).toBe(0);
    expect(await store.keys()).toEqual([]);
    const again = fresh(store);
    await again.load();
    expect(again.sounds.size + again.volumes.size + again.names.size).toBe(0);
  });

  it('refuses unknown slots and unusable files', async () => {
    const o = fresh();
    await expect(o.setSound('nope.cast', { name: 'a.wav', type: '', bytes: bytes() })).rejects.toThrow(/unknown/);
    await expect(o.setSound('fireball.cast', { name: 'a.txt', type: '', bytes: bytes() })).rejects.toThrow();
    await expect(o.setSound('fireball.cast', { name: 'a.wav', type: '', bytes: new ArrayBuffer(0) })).rejects.toThrow(/empty/);
    expect(o.sounds.size).toBe(0);
  });

  it('skips damaged or foreign entries when loading', async () => {
    const store = new MemoryKV();
    await store.set('sound:fireball.cast', { name: 'x.wav', bytes: 'not bytes' });
    await store.set('sound:gone.slot', { name: 'x.wav', type: '', bytes: bytes() });
    await store.set('name:nobody', 'Ghost');
    await store.set('name:meteor', 42);
    await store.set('vol:meteor.impact', 'loud');
    await store.set('unrelated', 1);
    const o = fresh(store);
    await o.load();
    expect(o.sounds.size).toBe(0);
    expect(o.names.size).toBe(0);
    expect(o.volumeOf('meteor.impact')).toBe(1);
  });

  it('works without storage: changes apply for the session and nothing throws', async () => {
    const broken: KV = {
      get: async () => { throw new Error('blocked'); },
      set: async () => { throw new Error('blocked'); },
      delete: async () => { throw new Error('blocked'); },
      keys: async () => { throw new Error('blocked'); },
    };
    const o = fresh(broken);
    await o.load();
    expect(await o.setName('tornado', 'Twister')).toBe('Twister');
    await o.setSound('tornado.cast', { name: 'g.ogg', type: '', bytes: bytes() });
    await o.setVolume('tornado.cast', 0.5);
    expect(o.nameOf('tornado', 'Fire Tornado')).toBe('Twister');
    expect(o.sounds.has('tornado.cast')).toBe(true);
    expect(o.persistent).toBe(false);
    await o.resetAll();
    expect(o.sounds.size).toBe(0);
  });
});

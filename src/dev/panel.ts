// Developer mode: a hidden panel (backquote key, or ?dev=1) for trying your own sounds and
// names. Per spell: a name field; per sound slot: choose or drop a file, play it, set its
// volume, reset it. Nothing here leaves the browser.

import type { Game } from '../game/game';
import type { SpellId } from '../game/spells/types';
import { MAX_NAME, Overrides, SOUND_SLOTS, SOUND_TYPES, soundProblem } from './overrides';
import { openStore } from './store';

const CSS = `
#dev { position: fixed; top: 0; right: 0; bottom: 0; width: min(430px, 100vw); z-index: 60; display: none; flex-direction: column;
  background: rgba(21, 16, 31, 0.97); border-left: 1px solid rgba(201, 162, 74, 0.55); color: #f1e9d6; font: 13px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif; pointer-events: auto; }
#dev.open { display: flex; }
#dev header { display: flex; align-items: center; gap: 8px; padding: 12px 14px; border-bottom: 1px solid rgba(255, 255, 255, 0.1); }
#dev header h2 { margin: 0; font-size: 15px; font-weight: 700; flex: 1; }
#dev .note { padding: 8px 14px; color: #b9aed0; font-size: 12px; border-bottom: 1px solid rgba(255, 255, 255, 0.08); }
#dev .list { overflow-y: auto; padding: 6px 14px 20px; flex: 1; }
#dev section { padding: 12px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.08); }
#dev .spell-row { display: flex; align-items: center; gap: 8px; margin-bottom: 8px; }
#dev .spell-row .dot { width: 10px; height: 10px; border-radius: 50%; flex: none; }
#dev .spell-row b { width: 96px; flex: none; font-size: 12px; color: #b9aed0; font-weight: 600; }
#dev input[type=text] { flex: 1; min-width: 0; background: rgba(255, 255, 255, 0.07); border: 1px solid rgba(255, 255, 255, 0.16); border-radius: 7px; color: #fff; padding: 6px 8px; font: inherit; }
#dev button { background: rgba(255, 255, 255, 0.09); border: 1px solid rgba(255, 255, 255, 0.18); border-radius: 7px; color: #fff; padding: 5px 9px; font: inherit; cursor: pointer; }
#dev button:hover { background: rgba(255, 255, 255, 0.17); }
#dev button:disabled { opacity: 0.4; cursor: default; }
#dev .slot { display: grid; grid-template-columns: 1fr auto auto auto; gap: 6px; align-items: center; padding: 6px 8px; margin-top: 4px; border-radius: 8px; border: 1px dashed transparent; }
#dev .slot.over { border-color: #f2cf7a; background: rgba(242, 207, 122, 0.08); }
#dev .slot .what { min-width: 0; }
#dev .slot .label { font-weight: 600; }
#dev .slot .file { color: #b9aed0; font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#dev .slot.custom .file { color: #f2cf7a; }
#dev .slot .file.bad { color: #ff8f8f; }
#dev .slot .vol { grid-column: 1 / -1; display: flex; align-items: center; gap: 8px; color: #b9aed0; font-size: 11.5px; }
#dev .slot .vol input { flex: 1; }
#dev input[type=file] { display: none; }
@media (max-width: 480px) { #dev .spell-row b { width: 70px; } }
`;

export interface DevState {
  open: boolean;
  persistent: boolean;
  sounds: string[];
  names: Record<string, string>;
  volumes: Record<string, number>;
  /** Slots whose stored file is decoded and in use. */
  live: string[];
}

export class DevMode {
  private overrides!: Overrides;
  private root: HTMLDivElement | null = null;
  private defaults = new Map<SpellId, string>();
  private loaded: Promise<void>;
  private decoded = false;
  isOpen = false;

  /** `onNames` runs whenever a spell's shown name changes (the spell bar redraws). */
  constructor(private game: Game, private onNames: () => void, private onOpen: () => void = () => {}) {
    for (const sp of game.spells) this.defaults.set(sp.id, sp.name);
    this.loaded = this.load();
  }

  private async load() {
    const { store, persistent } = await openStore();
    this.overrides = new Overrides(store, this.game.spells.map((s) => s.id));
    this.overrides.persistent = persistent;
    await this.overrides.load();
    this.applyNames();
    for (const [slot, v] of this.overrides.volumes) this.game.sfx.setSlotVolume(slot, v);
    // The files themselves are decoded later (decodeStored), once the sound engine is running.
  }

  /** Stored files can only be decoded once the sound engine exists (after the first key or click). */
  async decodeStored() {
    await this.loaded.catch(() => {});
    if (this.decoded || !this.overrides || !this.game.sfx.ready) return;
    this.decoded = true;
    for (const [slot, sound] of this.overrides.sounds) {
      try {
        this.game.sfx.setOverride(slot, await this.game.sfx.decode(sound.bytes));
      } catch {
        /* a stored file this browser can no longer read: the default plays */
      }
    }
    this.refresh();
  }

  private applyNames() {
    for (const sp of this.game.spells) (sp as { name: string }).name = this.overrides.nameOf(sp.id, this.defaults.get(sp.id) ?? sp.name);
    this.onNames();
  }

  state(): DevState {
    const o = this.overrides;
    return {
      open: this.isOpen,
      persistent: o?.persistent ?? false,
      sounds: o ? [...o.sounds.keys()] : [],
      names: o ? Object.fromEntries(o.names) : {},
      volumes: o ? Object.fromEntries(o.volumes) : {},
      live: SOUND_SLOTS.map((s) => s.id).filter((id) => this.game.sfx.hasOverride(id)),
    };
  }

  async toggle(open = !this.isOpen) {
    await this.loaded.catch(() => {});
    this.isOpen = open;
    if (open) {
      // The panel needs the mouse.
      if (document.pointerLockElement) document.exitPointerLock();
      this.onOpen();
      this.game.sfx.unlock();
      await this.decodeStored();
      if (!this.root) this.build();
      this.refresh();
    }
    this.root?.classList.toggle('open', open);
  }

  private build() {
    const style = document.createElement('style');
    style.textContent = CSS;
    document.head.appendChild(style);
    const root = (this.root = document.createElement('div'));
    root.id = 'dev';
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-label', 'Developer mode');
    const head = document.createElement('header');
    head.innerHTML = '<h2>Developer mode</h2>';
    const resetAll = this.button('Reset all', async () => {
      await this.overrides.resetAll();
      for (const s of SOUND_SLOTS) {
        this.game.sfx.setOverride(s.id, null);
        this.game.sfx.setSlotVolume(s.id, 1);
      }
      this.applyNames();
      this.refresh();
    });
    resetAll.id = 'dev-reset-all';
    const close = this.button('Close', () => void this.toggle(false));
    close.id = 'dev-close';
    head.append(resetAll, close);
    const note = document.createElement('div');
    note.className = 'note';
    note.id = 'dev-note';
    const list = document.createElement('div');
    list.className = 'list';
    for (const sp of this.game.spells) {
      const sec = document.createElement('section');
      sec.dataset.spell = sp.id;
      const row = document.createElement('div');
      row.className = 'spell-row';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = sp.color;
      const label = document.createElement('b');
      label.textContent = this.defaults.get(sp.id) ?? sp.id;
      const name = document.createElement('input');
      name.type = 'text';
      name.maxLength = MAX_NAME;
      name.placeholder = this.defaults.get(sp.id) ?? '';
      name.setAttribute('aria-label', `Name shown for ${label.textContent}`);
      name.dataset.name = sp.id;
      name.addEventListener('change', async () => {
        await this.overrides.setName(sp.id, name.value);
        this.applyNames();
        this.refresh();
      });
      const reset = this.button('Reset', async () => {
        await this.overrides.resetName(sp.id);
        this.applyNames();
        this.refresh();
      });
      reset.dataset.resetName = sp.id;
      row.append(dot, label, name, reset);
      sec.append(row);
      for (const slot of SOUND_SLOTS.filter((s) => s.spell === sp.id)) sec.append(this.slotRow(slot.id, slot.label));
      list.append(sec);
    }
    root.append(head, note, list);
    // Keys typed here are for the panel, not the game. Escape, or backquote outside a text
    // field, closes it.
    root.addEventListener('keydown', (e) => {
      const typing = (e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type === 'text';
      if (e.code === 'Escape' || (e.code === 'Backquote' && !typing)) {
        e.preventDefault();
        void this.toggle(false);
      }
    });
    for (const type of ['keydown', 'keyup', 'mousedown', 'mouseup', 'click', 'wheel'] as const) root.addEventListener(type, (e) => e.stopPropagation());
    document.body.appendChild(root);
  }

  private button(text: string, onClick: () => void) {
    const b = document.createElement('button');
    b.type = 'button';
    b.textContent = text;
    b.addEventListener('click', onClick);
    return b;
  }

  private slotRow(slot: string, label: string) {
    const row = document.createElement('div');
    row.className = 'slot';
    row.dataset.slot = slot;
    const what = document.createElement('div');
    what.className = 'what';
    what.innerHTML = `<div class="label"></div><div class="file"></div>`;
    (what.querySelector('.label') as HTMLElement).textContent = label;
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = SOUND_TYPES.map((t) => `.${t}`).join(',') + ',audio/*';
    input.dataset.slot = slot;
    input.addEventListener('change', () => {
      const f = input.files?.[0];
      if (f) void this.take(slot, f);
      input.value = '';
    });
    const choose = this.button('Choose file', () => input.click());
    const play = this.button('Play', () => {
      this.game.sfx.unlock();
      this.game.sfx.preview(slot);
    });
    play.dataset.play = slot;
    const reset = this.button('Reset', async () => {
      await this.overrides.resetSlot(slot);
      this.game.sfx.setOverride(slot, null);
      this.game.sfx.setSlotVolume(slot, 1);
      this.refresh();
    });
    reset.dataset.reset = slot;
    const vol = document.createElement('label');
    vol.className = 'vol';
    const range = document.createElement('input');
    range.type = 'range';
    range.min = '0';
    range.max = '2';
    range.step = '0.05';
    range.dataset.volume = slot;
    const shown = document.createElement('span');
    range.addEventListener('input', async () => {
      const v = await this.overrides.setVolume(slot, Number(range.value));
      this.game.sfx.setSlotVolume(slot, v);
      shown.textContent = `${Math.round(v * 100)}%`;
    });
    vol.append('Volume', range, shown);
    row.append(what, choose, play, reset, vol, input);
    // Drop a file on the row.
    row.addEventListener('dragover', (e) => {
      e.preventDefault();
      row.classList.add('over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', (e) => {
      e.preventDefault();
      row.classList.remove('over');
      const f = e.dataTransfer?.files?.[0];
      if (f) void this.take(slot, f);
    });
    return row;
  }

  /** A file was chosen or dropped: check it, decode it, use it, store it. */
  async take(slot: string, file: File) {
    const fileEl = this.root?.querySelector<HTMLElement>(`.slot[data-slot="${slot}"] .file`);
    const fail = (msg: string) => {
      if (fileEl) {
        fileEl.textContent = msg;
        fileEl.classList.add('bad');
      }
    };
    const problem = soundProblem(file.name, file.size);
    if (problem) return fail(problem);
    try {
      this.game.sfx.unlock();
      const bytes = await file.arrayBuffer();
      const buf = await this.game.sfx.decode(bytes);
      await this.overrides.setSound(slot, { name: file.name, type: file.type, bytes });
      this.game.sfx.setOverride(slot, buf);
      this.refresh();
    } catch {
      fail('This file could not be read as sound');
    }
  }

  private refresh() {
    const root = this.root;
    if (!root || !this.overrides) return;
    const o = this.overrides;
    (root.querySelector('#dev-note') as HTMLElement).textContent = o.persistent
      ? 'Your own sounds and names for the spells. They are kept in this browser only and are never uploaded.'
      : 'Your own sounds and names for the spells. This browser will not store them: they last until you close the page.';
    for (const sp of this.game.spells) {
      const input = root.querySelector<HTMLInputElement>(`input[data-name="${sp.id}"]`);
      if (input && document.activeElement !== input) input.value = o.names.get(sp.id) ?? '';
      const reset = root.querySelector<HTMLButtonElement>(`button[data-reset-name="${sp.id}"]`);
      if (reset) reset.disabled = !o.names.has(sp.id);
    }
    for (const s of SOUND_SLOTS) {
      const row = root.querySelector<HTMLElement>(`.slot[data-slot="${s.id}"]`);
      if (!row) continue;
      const sound = o.sounds.get(s.id);
      row.classList.toggle('custom', !!sound);
      const file = row.querySelector('.file') as HTMLElement;
      file.classList.remove('bad');
      file.textContent = sound ? sound.name : 'Default sound (drop a file here)';
      const v = o.volumeOf(s.id);
      (row.querySelector('input[type=range]') as HTMLInputElement).value = String(v);
      (row.querySelector('.vol span') as HTMLElement).textContent = `${Math.round(v * 100)}%`;
      (row.querySelector('button[data-reset]') as HTMLButtonElement).disabled = !sound && v === 1;
    }
  }
}

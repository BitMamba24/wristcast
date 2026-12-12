// The spell bar: one round medallion per spell, top left, each a painted icon in a brass
// rim. The picked one is larger and lit in its spell's colour; a ring fills while a gesture
// is held; a resting spell is wiped dark like a clock face and shows its seconds. Built from
// the spell list, so a new spell module shows up by itself.

import type { Spell, SpellId } from '../game/spells';
import { CooldownRings, cooldownText } from '../hudState';
import { ICONS, paintedIcon } from './icons';

interface Medallion {
  spell: Spell;
  el: HTMLButtonElement;
  name: HTMLElement;
  cd: HTMLElement;
  /** What was last written, so a frame with nothing new touches nothing. */
  cdShown: string;
  restShown: number;
  dwellShown: number;
  cooling: boolean;
}

/** Runs a one-shot CSS animation again from its start. */
export function replay(el: HTMLElement, cls: string) {
  el.classList.remove(cls);
  void el.offsetWidth; // the browser must see the class gone, or the animation does not restart
  el.classList.add(cls);
}

export class SpellBar {
  private items: Medallion[] = [];
  private rings = new CooldownRings();
  private active: SpellId | null = null;

  constructor(
    root: HTMLElement,
    spells: readonly Spell[],
    private keys: readonly string[],
    private title: (sp: Spell, key: string) => string,
    onPick: (id: SpellId, button: HTMLButtonElement) => void,
    /** Told when a resting spell is ready again. */
    private onReady?: (id: SpellId) => void,
  ) {
    spells.forEach((sp, i) => {
      const b = document.createElement('button');
      b.className = 'spell';
      b.dataset.spell = sp.id;
      b.style.setProperty('--c', sp.color);
      const key = keys[i] ?? '';
      b.title = title(sp, key);
      b.innerHTML =
        `<span class="ring"></span><span class="face"><svg viewBox="0 0 48 48" aria-hidden="true">${ICONS[sp.id]}</svg><span class="rest"></span></span>` +
        `<span class="key">${key}</span><span class="name"></span><span class="cd"></span>`;
      const name = b.querySelector('.name') as HTMLElement;
      name.textContent = sp.name;
      b.addEventListener('click', () => onPick(sp.id, b));
      root.appendChild(b);
      this.items.push({ spell: sp, el: b, name, cd: b.querySelector('.cd') as HTMLElement, cdShown: '', restShown: 0, dwellShown: 0, cooling: false });
      this.paint(sp.id, b);
    });
  }

  /**
   * The painted icon lies over the line icon and shows once it has loaded. If it cannot be
   * loaded it is taken out again, and the line icon under it is the icon.
   */
  private paint(id: SpellId, b: HTMLButtonElement) {
    const url = paintedIcon(id);
    if (!url) return;
    const img = new Image();
    img.alt = '';
    img.decoding = 'async';
    img.draggable = false;
    img.onload = () => b.classList.add('painted');
    img.onerror = () => img.remove();
    img.src = url;
    b.querySelector('.face')?.insertBefore(img, b.querySelector('.rest'));
  }

  /** Marks the picked spell, with a short flourish when it changes. */
  setActive(id: SpellId) {
    for (const m of this.items) m.el.classList.toggle('active', m.spell.id === id);
    if (id !== this.active) {
      const m = this.items.find((x) => x.spell.id === id);
      if (m && this.active !== null) replay(m.el, 'picked');
      this.active = id;
    }
  }

  /** The ring that fills while a spell's gesture is held (0..1), on that spell only. */
  setDwell(id: SpellId | null, progress: number) {
    for (const m of this.items) {
      const p = m.spell.id === id ? Math.round(progress * 100) / 100 : 0;
      if (p === m.dwellShown) continue;
      m.dwellShown = p;
      m.el.style.setProperty('--p', String(p));
      m.el.classList.toggle('dwelling', p > 0);
    }
  }

  /** Names can be changed in developer mode: write them again. */
  renderNames() {
    this.items.forEach((m, i) => {
      m.name.textContent = m.spell.name;
      m.el.title = this.title(m.spell, this.keys[i] ?? '');
    });
  }

  /** Every frame: the wipe and the seconds on spells that are resting. */
  frame() {
    for (const m of this.items) {
      const left = m.spell.cooldownLeft?.() ?? 0;
      const cooling = left > 0.9;
      if (cooling !== m.cooling) {
        m.cooling = cooling;
        m.el.classList.toggle('cooling', cooling);
        // Ready again: one bright blink on the rim.
        if (!cooling && m.cdShown !== '') {
          replay(m.el, 'ready');
          this.onReady?.(m.spell.id);
        }
      }
      const rest = Math.round(this.rings.update(m.spell.id, left) * 500) / 500;
      if (rest !== m.restShown) {
        // The wipe is only in the page while there is something to wipe.
        if (rest > 0 !== m.restShown > 0) m.el.classList.toggle('resting', rest > 0);
        m.restShown = rest;
        m.el.style.setProperty('--cd', String(rest));
      }
      const text = cooldownText(left);
      if (text !== m.cdShown) {
        m.cdShown = text;
        m.cd.textContent = text;
      }
    }
  }
}

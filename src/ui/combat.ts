// What a fight writes on the screen: the hit marker on the reticle, the numbers that float
// off the giant, the "Giant felled" banner, the kick of the reticle on a cast and the dash
// pip beside it. All of it rests invisible; each piece shows for a moment and goes.
//
// Nothing here waits for an animation to end (with reduced motion there is none): every
// piece is put away by the clock in `frame`.

import { DamageNumbers, DashMeter, hitWeight } from '../hudState';
import { replay } from './spellbar';

const MARK_FOR = 0.3;
const BANNER_FOR = 2.6;
/** A beam hits every frame: the marker starts over this often at most. */
const MARK_EVERY = 0.12;

export class CombatFeedback {
  private numbers = new DamageNumbers();
  private nodes: HTMLElement[] = [];
  private texts: HTMLElement[] = [];
  private dashMeter = new DashMeter();
  private markAt = -1;
  private markOn = false;
  private bannerUntil = 0;
  private bannerOn = false;
  private dashOn = false;
  private dashShown = -1;

  constructor(
    private reticle: HTMLElement,
    layer: HTMLElement,
    private banner: HTMLElement,
    private dashEl: HTMLElement,
  ) {
    // The numbers are made once and reused.
    for (let i = 0; i < this.numbers.slots.length; i++) {
      const n = document.createElement('span');
      n.className = 'num';
      const b = document.createElement('b');
      n.appendChild(b);
      layer.appendChild(n);
      this.nodes.push(n);
      this.texts.push(b);
    }
  }

  /**
   * A spell hurt the giant (heavy hits and kills only). `screen` is where its body is on
   * screen in CSS pixels, or null when it is behind the view: then only the marker shows.
   */
  hit(amount: number, lethal: boolean, screen: { x: number; y: number } | null, now: number) {
    const weight = hitWeight(amount);
    if (lethal || now - this.markAt >= MARK_EVERY) {
      this.reticle.classList.toggle('heavy', weight > 0.45 && !lethal);
      this.reticle.classList.toggle('lethal', lethal);
      replay(this.reticle, 'hit');
      this.markAt = now;
      this.markOn = true;
    }
    if (lethal) {
      replay(this.banner, 'on');
      this.bannerOn = true;
      this.bannerUntil = now + BANNER_FOR;
    }
    if (!screen) return;
    // Beside the body and a little above it, kept on the screen.
    const x = Math.min(innerWidth - 48, Math.max(48, screen.x + (Math.random() - 0.5) * 90));
    const y = Math.min(innerHeight - 90, Math.max(96, screen.y - 30 - Math.random() * 50));
    const { slot, fresh } = this.numbers.add(amount, lethal, x, y, now);
    const s = this.numbers.slots[slot];
    const node = this.nodes[slot];
    this.texts[slot].textContent = String(Math.max(1, Math.round(s.amount)));
    const w = hitWeight(s.amount);
    node.style.setProperty('--w', w.toFixed(2));
    node.classList.toggle('heavy', w > 0.45);
    node.classList.toggle('lethal', s.lethal);
    if (fresh) {
      node.style.transform = `translate3d(${s.x.toFixed(0)}px, ${s.y.toFixed(0)}px, 0)`;
      replay(node, 'on');
    }
  }

  /** The player dashed: the pip empties and fills again over `readyIn` seconds. */
  dash(readyIn: number, now: number) {
    this.dashMeter.begin(readyIn, now);
  }

  /** A spell left the hand: the reticle kicks. */
  cast() {
    replay(this.reticle, 'cast');
  }

  frame(now: number) {
    this.numbers.expire(now, (slot) => this.nodes[slot].classList.remove('on'));
    if (this.markOn && now - this.markAt >= MARK_FOR) {
      this.markOn = false;
      this.reticle.classList.remove('hit', 'heavy', 'lethal');
    }
    if (this.bannerOn && now >= this.bannerUntil) {
      this.bannerOn = false;
      this.banner.classList.remove('on');
    }
    const shown = this.dashMeter.shown(now);
    if (shown !== this.dashOn) {
      this.dashOn = shown;
      this.dashEl.classList.toggle('on', shown);
    }
    if (shown) {
      const fill = Math.round(this.dashMeter.fill(now) * 50) / 50;
      if (fill !== this.dashShown) {
        this.dashShown = fill;
        this.dashEl.style.setProperty('--d', String(fill));
        this.dashEl.classList.toggle('full', fill >= 1);
      }
    }
  }
}

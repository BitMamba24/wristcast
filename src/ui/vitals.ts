// The two health bars and the count of giants felled. The player's bar flashes on a hit
// and pulses when low; the giant's bar, top centre, leaves a pale trail where a hit took
// health and flinches when the hit was a heavy one. Written every frame, but only when a
// value has changed.

import { DamageTrail } from '../hudState';
import { replay } from './spellbar';

export interface VitalsEls {
  vitals: HTMLElement;
  hp: HTMLElement;
  hpFill: HTMLElement;
  hpTrail: HTMLElement;
  hpText: HTMLElement;
  slain: HTMLElement;
  kills: HTMLElement;
  boss: HTMLElement;
  bossBar: HTMLElement;
  bossFill: HTMLElement;
  bossTrail: HTMLElement;
  bossDist: HTMLElement;
}

interface PlayerLike { hp: number; maxHp: number; dead: boolean; kills: number }
interface GiantLike { id: number; hp: number; maxHp: number }

/** A giant's bar flinches when one hit takes at least this share of its health. */
const FLINCH_SHARE = 0.045;
/** A beam hurts every frame: the bar's flash starts over this often at most. */
const STRUCK_EVERY = 0.15;
const pct = (share: number) => `${(Math.max(0, Math.min(1, share)) * 100).toFixed(1)}%`;

export class Vitals {
  private hpTrail = new DamageTrail(1, 0.35, 0.9);
  private bossTrail = new DamageTrail(1, 0.5, 0.45);
  private hp = -1;
  private hpShare = '';
  private hpTrailShare = '';
  private low = false;
  private kills = -1;
  private giant = -1;
  private bossHp = 0;
  private bossShare = '';
  private bossTrailShare = '';
  private bossOn = false;
  private dist = -1;
  private struckAt = -1;

  constructor(private el: VitalsEls) {}

  frame(dt: number, now: number, pl: PlayerLike, giant: GiantLike | null, giantDist: number) {
    const el = this.el;
    // ---- the player
    const hp = Math.ceil(pl.hp);
    if (hp !== this.hp) {
      if (this.hp >= 0 && hp < this.hp) replay(el.vitals, 'hit');
      this.hp = hp;
      el.hpText.textContent = String(hp);
      el.hp.setAttribute('aria-valuenow', String(hp));
    }
    const share = pl.hp / pl.maxHp;
    const s = pct(share);
    if (s !== this.hpShare) el.hpFill.style.width = this.hpShare = s;
    const t = pct(this.hpTrail.update(share, dt));
    if (t !== this.hpTrailShare) el.hpTrail.style.width = this.hpTrailShare = t;
    const low = share < 0.3 && !pl.dead;
    if (low !== this.low) el.vitals.classList.toggle('low', (this.low = low));
    if (pl.kills !== this.kills) {
      if (this.kills >= 0 && pl.kills > this.kills) replay(el.slain, 'bump');
      this.kills = pl.kills;
      el.kills.textContent = String(pl.kills);
    }

    // ---- the giant
    if (!!giant !== this.bossOn) el.boss.classList.toggle('on', (this.bossOn = !!giant));
    if (!giant) {
      this.giant = -1;
      return;
    }
    const bShare = giant.hp / giant.maxHp;
    if (giant.id !== this.giant) {
      // A new giant: its bar starts where its health is, with no trail from the last one.
      this.giant = giant.id;
      this.bossTrail = new DamageTrail(bShare, 0.5, 0.45);
      this.bossHp = giant.hp;
    } else if (giant.hp < this.bossHp - 0.01) {
      const lost = (this.bossHp - giant.hp) / giant.maxHp;
      if (lost >= FLINCH_SHARE) {
        el.bossBar.classList.remove('struck');
        replay(el.bossBar, 'flinch');
        this.struckAt = now;
      } else if (now - this.struckAt >= STRUCK_EVERY) {
        el.bossBar.classList.remove('flinch');
        replay(el.bossBar, 'struck');
        this.struckAt = now;
      }
    }
    this.bossHp = giant.hp;
    const b = pct(bShare);
    if (b !== this.bossShare) el.bossFill.style.width = this.bossShare = b;
    const bt = pct(this.bossTrail.update(bShare, dt));
    if (bt !== this.bossTrailShare) el.bossTrail.style.width = this.bossTrailShare = bt;
    const d = Math.round(giantDist);
    if (d !== this.dist) {
      this.dist = d;
      el.bossDist.textContent = `${d} m`;
    }
  }
}

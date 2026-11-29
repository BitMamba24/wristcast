// The spell book: one instance of every spell, in spell-bar order.

import { Cleave } from './cleave';
import { Fireball } from './fireball';
import { Frost } from './frost';
import { Meteor } from './meteor';
import { Singularity } from './singularity';
import { Tornado } from './tornado';
import { Growth } from './growth';
import { VortexOrb } from './vortex';
import { StormEdge } from './storm';
import { Sunlance } from './sunlance';
import { GatheringStar } from './star';
import { SPELL_ORDER } from './select';
import type { Spell } from './types';

export function createSpells(): Spell[] {
  const all: Spell[] = [new Cleave(), new Fireball(), new Frost(), new Meteor(), new Singularity(), new Tornado(), new Growth(), new VortexOrb(), new StormEdge(), new Sunlance(), new GatheringStar()];
  return SPELL_ORDER.map((id) => all.find((s) => s.id === id)).filter((s): s is Spell => !!s);
}

export type { Spell, SpellId, SpellContext, Aim, CastStyle, SpellTarget } from './types';
export { SPELL_ORDER, SPELL_KEYS, SELECT_GESTURE, DwellSelector, spellForGesture, spellForKey } from './select';
export { Cleave } from './cleave';

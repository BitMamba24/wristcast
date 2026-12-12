// The spell book: one instance of every spell, in spell-bar order.

import { Fireball } from './fireball';
import { Meteor } from './meteor';
import { Singularity } from './singularity';
import { Tornado } from './tornado';
import { VortexOrb } from './vortex';
import { StormEdge } from './storm';
import { Sunlance } from './sunlance';
import { GatheringStar } from './star';
import { SkyRend } from './skyRend';
import { Sunfall } from './sunfall';
import { EclipseGate } from './eclipseGate';
import { AlmightyPush } from './push';
import { SPELL_ORDER } from './select';
import type { Spell } from './types';

export function createSpells(): Spell[] {
  const all: Spell[] = [new Fireball(), new Meteor(), new Singularity(), new Tornado(), new VortexOrb(), new StormEdge(), new Sunlance(), new GatheringStar(), new SkyRend(), new EclipseGate(), new Sunfall(), new AlmightyPush()];
  return SPELL_ORDER.map((id) => all.find((s) => s.id === id)).filter((s): s is Spell => !!s);
}

export type { Spell, SpellId, SpellContext, Aim, CastStyle, SpellTarget } from './types';
export { SPELL_ORDER, SPELL_KEYS, SELECT_GESTURE, DwellSelector, spellForGesture, spellForKey } from './select';

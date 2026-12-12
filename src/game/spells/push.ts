// Almighty Push: the caster rises high over the valley, the world goes quiet, and one
// wave of force leaves in every direction and flattens whatever stands inside it.
//
// This is the scaffold: the spell is registered, selectable and castable, and counts its
// casts. The rise, the wave, the wreckage and the look are built on top of it.
import type { Aim, Spell, SpellContext } from './types';

export class AlmightyPush implements Spell {
  readonly id = 'push' as const;
  readonly name = 'Almighty Push';
  readonly color = '#e9ecff';
  readonly color2 = '#8a8fb5';
  readonly gesture = 'twoDown' as const;
  readonly style = 'charge' as const;
  readonly chargeTime = 3.2;
  readonly hint = {
    hand: 'make a fist to rise and gather, then open your hand',
    mouse: 'hold to rise and gather, let go to release',
    ready: 'Almighty Push: make a fist to rise',
  };

  areaRadius(power: number) {
    return 60 + 60 * power;
  }

  cast(ctx: SpellContext, _aim: Aim, _power: number) {
    ctx.stats.pushes = (ctx.stats.pushes ?? 0) + 1;
    return true;
  }

  update(_ctx: SpellContext, _dt: number) {}

  reset(_ctx: SpellContext) {}
}

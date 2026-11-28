// Monster brains as a small state machine with no rendering or physics in it, so the
// transitions can be unit-tested. The game feeds it what the monster perceives each frame
// and gets back a state, a movement wish and "attack now" events.

export type MonsterKind = 'golem' | 'wisp' | 'shaman';

export type AIState = 'idle' | 'wander' | 'chase' | 'windup' | 'recover' | 'retreat' | 'stagger' | 'frozen' | 'dead';

export interface AIConfig {
  /** Sees the player inside this range (metres). */
  notice: number;
  /** Gives up when the player is this far from the monster's home. */
  leash: number;
  /** Starts an attack when the player is this close. */
  attackRange: number;
  /** Ranged monsters back away when the player comes inside this range (0 = melee). */
  keepAway: number;
  /** Seconds between seeing the attack coming and the hit. */
  windup: number;
  /** Seconds after an attack before the next one. */
  recover: number;
  /** Seconds a hit interrupts the monster (0 = cannot be staggered). */
  stagger: number;
  speed: number;
  wanderSpeed: number;
  ranged: boolean;
}

export const AI_CONFIG: Record<MonsterKind, AIConfig> = {
  golem: { notice: 30, leash: 85, attackRange: 3.4, keepAway: 0, windup: 0.75, recover: 1.5, stagger: 0, speed: 3.3, wanderSpeed: 1.1, ranged: false },
  wisp: { notice: 34, leash: 95, attackRange: 1.5, keepAway: 0, windup: 0.25, recover: 0.9, stagger: 0.35, speed: 7.2, wanderSpeed: 2.2, ranged: false },
  shaman: { notice: 40, leash: 90, attackRange: 26, keepAway: 12, windup: 0.9, recover: 1.9, stagger: 0.5, speed: 4.0, wanderSpeed: 1.2, ranged: true },
};

export interface Brain {
  state: AIState;
  /** Seconds in the current state. */
  t: number;
  /** Seconds left frozen. */
  frozen: number;
  /** State to return to after a freeze or stagger. */
  resume: AIState;
  /** Wander: seconds until a new heading, and the heading. */
  wanderT: number;
  heading: number;
  /** True once this monster has seen the player (it then tracks further than `notice`). */
  alerted: boolean;
}

export interface Percept {
  /** Distance to the player. */
  dist: number;
  /** Distance from the monster to its home. */
  homeDist: number;
  /** False while the player is dead or hidden. */
  playerAlive: boolean;
  hp: number;
  /** A hit landed since the last update (triggers a stagger). */
  hit: boolean;
  /** Uniform random 0..1, passed in so tests are deterministic. */
  rnd: number;
}

/** What the monster wants to do this frame. */
export interface Intent {
  /** 'toward' the player, 'away' from the player, 'home', 'heading' (use brain.heading) or 'none'. */
  move: 'toward' | 'away' | 'home' | 'heading' | 'none';
  speed: number;
  /** True on the one frame the attack lands or the projectile leaves. */
  attack: boolean;
  /** True while the monster should face the player. */
  facePlayer: boolean;
}

export function newBrain(heading = 0): Brain {
  return { state: 'idle', t: 0, frozen: 0, resume: 'idle', wanderT: 0, heading, alerted: false };
}

function go(b: Brain, s: AIState) {
  if (b.state !== s) {
    b.state = s;
    b.t = 0;
  }
}

export function freeze(b: Brain, seconds: number) {
  if (b.state === 'dead') return;
  if (b.state !== 'frozen') b.resume = b.state === 'windup' || b.state === 'stagger' ? 'chase' : b.state;
  b.frozen = Math.max(b.frozen, seconds);
  go(b, 'frozen');
}

/** Advances the brain by `dt` seconds. */
export function think(b: Brain, p: Percept, cfg: AIConfig, dt: number): Intent {
  const none: Intent = { move: 'none', speed: 0, attack: false, facePlayer: false };
  if (b.state === 'dead') return none;
  if (p.hp <= 0) {
    go(b, 'dead');
    return none;
  }
  b.t += dt;

  if (b.state === 'frozen') {
    b.frozen -= dt;
    if (b.frozen > 0) return none;
    b.frozen = 0;
    go(b, b.resume === 'frozen' ? 'idle' : b.resume);
    return none;
  }
  if (p.hit && cfg.stagger > 0 && b.state !== 'stagger') {
    b.resume = 'chase';
    b.alerted = true;
    go(b, 'stagger');
    return none;
  }
  if (b.state === 'stagger') {
    if (b.t >= cfg.stagger) go(b, 'chase');
    return none;
  }
  // A hit always wakes a monster, even from far away.
  if (p.hit) b.alerted = true;

  const sees = p.playerAlive && (p.dist < cfg.notice || (b.alerted && p.dist < cfg.notice * 2.2));
  const tooFar = p.homeDist > cfg.leash;

  switch (b.state) {
    case 'idle':
    case 'wander': {
      if (sees && !tooFar) {
        b.alerted = true;
        go(b, 'chase');
        return { move: 'toward', speed: cfg.speed, attack: false, facePlayer: true };
      }
      b.wanderT -= dt;
      if (b.wanderT <= 0) {
        // Stand a while, then stroll a while. Strolls bend back toward home.
        b.wanderT = 2 + p.rnd * 4;
        if (b.state === 'idle') {
          b.heading = p.rnd * Math.PI * 2;
          go(b, 'wander');
        } else go(b, 'idle');
      }
      if (b.state === 'wander') return { move: p.homeDist > 14 ? 'home' : 'heading', speed: cfg.wanderSpeed, attack: false, facePlayer: false };
      return none;
    }
    case 'chase': {
      if (!sees || tooFar) {
        b.alerted = false;
        go(b, 'wander');
        b.wanderT = 3;
        return { move: 'home', speed: cfg.wanderSpeed, attack: false, facePlayer: false };
      }
      if (cfg.ranged && p.dist < cfg.keepAway) {
        go(b, 'retreat');
        return { move: 'away', speed: cfg.speed, attack: false, facePlayer: true };
      }
      if (p.dist <= cfg.attackRange) {
        go(b, 'windup');
        return { move: 'none', speed: 0, attack: false, facePlayer: true };
      }
      return { move: 'toward', speed: cfg.speed, attack: false, facePlayer: true };
    }
    case 'retreat': {
      if (!sees) {
        go(b, 'wander');
        return none;
      }
      // Back off until there is room again (a little past the limit, so it does not flip-flop),
      // but shoot anyway if cornered for a while.
      if (p.dist > cfg.keepAway * 1.35 || b.t > 2.2) {
        go(b, p.dist <= cfg.attackRange ? 'windup' : 'chase');
        return { move: 'none', speed: 0, attack: false, facePlayer: true };
      }
      return { move: 'away', speed: cfg.speed, attack: false, facePlayer: true };
    }
    case 'windup': {
      if (!p.playerAlive) {
        go(b, 'idle');
        return none;
      }
      if (b.t >= cfg.windup) {
        go(b, 'recover');
        // Melee only lands if the player is still close; a ranged shot always leaves.
        return { move: 'none', speed: 0, attack: cfg.ranged || p.dist <= cfg.attackRange * 1.35, facePlayer: true };
      }
      return { move: 'none', speed: 0, attack: false, facePlayer: true };
    }
    case 'recover': {
      if (b.t >= cfg.recover) go(b, 'chase');
      // Ranged monsters drift away while they recover; melee ones stand.
      if (cfg.ranged && p.dist < cfg.keepAway) return { move: 'away', speed: cfg.speed * 0.7, attack: false, facePlayer: true };
      return { move: 'none', speed: 0, attack: false, facePlayer: true };
    }
  }
  return none;
}

import { describe, expect, it } from 'vitest';
import { AI_CONFIG, freeze, newBrain, think, type AIConfig, type Brain, type Percept } from '../src/game/monsterAI';

const see = (dist: number, extra: Partial<Percept> = {}): Percept => ({ dist, homeDist: 0, playerAlive: true, hp: 50, hit: false, rnd: 0.5, ...extra });
/** Runs the brain for `seconds` with a fixed percept; returns every attack frame count. */
function run(b: Brain, p: Percept, cfg: AIConfig, seconds: number, dt = 1 / 60) {
  let attacks = 0;
  const states = new Set<string>();
  for (let t = 0; t < seconds; t += dt) {
    if (think(b, p, cfg, dt).attack) attacks++;
    states.add(b.state);
  }
  return { attacks, states };
}

describe('monster AI: noticing and chasing', () => {
  it('idles and wanders while the player is far away', () => {
    const b = newBrain();
    const { states, attacks } = run(b, see(200), AI_CONFIG.golem, 30);
    expect([...states].sort()).toEqual(['idle', 'wander']);
    expect(attacks).toBe(0);
  });

  it('notices the player inside its range and chases', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.golem;
    think(b, see(cfg.notice + 5), cfg, 0.1);
    expect(b.state).not.toBe('chase');
    const intent = think(b, see(cfg.notice - 1), cfg, 0.1);
    expect(b.state).toBe('chase');
    expect(b.alerted).toBe(true);
    expect(intent.move).toBe('toward');
    expect(intent.speed).toBe(cfg.speed);
  });

  it('keeps tracking an alerted target past the notice range, then gives up', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.wisp;
    think(b, see(10), cfg, 0.1);
    think(b, see(cfg.notice * 1.5), cfg, 0.1);
    expect(b.state).toBe('chase');
    const intent = think(b, see(cfg.notice * 3), cfg, 0.1);
    expect(b.state).toBe('wander');
    expect(intent.move).toBe('home');
    expect(b.alerted).toBe(false);
  });

  it('gives up when dragged too far from home (leash)', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.golem;
    think(b, see(10), cfg, 0.1);
    think(b, see(10, { homeDist: cfg.leash + 1 }), cfg, 0.1);
    expect(b.state).toBe('wander');
  });

  it('a hit from out of sight wakes it up', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.golem; // cannot be staggered
    think(b, see(cfg.notice * 1.8, { hit: true }), cfg, 0.1);
    think(b, see(cfg.notice * 1.8), cfg, 0.1);
    expect(b.state).toBe('chase');
  });

  it('ignores a dead player', () => {
    const b = newBrain();
    think(b, see(5, { playerAlive: false }), AI_CONFIG.wisp, 0.1);
    expect(['idle', 'wander']).toContain(b.state);
  });
});

describe('monster AI: melee attack cycle', () => {
  it('winds up, hits once, recovers, and goes again', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.golem;
    think(b, see(10), cfg, 0.1);
    think(b, see(cfg.attackRange - 0.5), cfg, 0.1);
    expect(b.state).toBe('windup');
    const first = run(b, see(cfg.attackRange - 0.5), cfg, cfg.windup + 0.1);
    expect(first.attacks).toBe(1);
    expect(b.state).toBe('recover');
    const cycle = cfg.windup + cfg.recover + 0.2;
    const more = run(b, see(cfg.attackRange - 0.5), cfg, cycle * 3);
    expect(more.attacks).toBeGreaterThanOrEqual(2);
    expect(more.attacks).toBeLessThanOrEqual(4);
  });

  it('misses when the player steps out of reach during the windup', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.golem;
    think(b, see(10), cfg, 0.1);
    think(b, see(cfg.attackRange - 0.5), cfg, 0.1);
    const { attacks } = run(b, see(cfg.attackRange * 2.5), cfg, cfg.windup + 0.1);
    expect(attacks).toBe(0);
    expect(b.state).toBe('recover');
  });
});

describe('monster AI: ranged monsters keep their distance', () => {
  const cfg = AI_CONFIG.shaman;

  it('shoots from range without closing in', () => {
    const b = newBrain();
    think(b, see(cfg.attackRange - 2), cfg, 0.1);
    const i = think(b, see(cfg.attackRange - 2), cfg, 0.1);
    expect(b.state).toBe('windup');
    expect(i.move).toBe('none');
    expect(run(b, see(cfg.attackRange - 2), cfg, cfg.windup + 0.1).attacks).toBe(1);
  });

  it('approaches when out of range', () => {
    const b = newBrain();
    think(b, see(cfg.notice - 1), cfg, 0.1);
    const i = think(b, see(cfg.notice - 1), cfg, 0.1);
    expect(b.state).toBe('chase');
    expect(i.move).toBe('toward');
  });

  it('backs away when the player gets close, and stops once there is room', () => {
    const b = newBrain();
    think(b, see(20), cfg, 0.1);
    b.state = 'chase';
    const i = think(b, see(cfg.keepAway - 3), cfg, 0.1);
    expect(b.state).toBe('retreat');
    expect(i.move).toBe('away');
    think(b, see(cfg.keepAway * 1.5), cfg, 0.1);
    expect(b.state).not.toBe('retreat');
  });

  it('fights back when cornered instead of backing away for ever', () => {
    const b = newBrain();
    think(b, see(20), cfg, 0.1);
    b.state = 'chase';
    const { attacks, states } = run(b, see(cfg.keepAway - 4), cfg, 8);
    expect(states.has('retreat')).toBe(true);
    expect(attacks).toBeGreaterThanOrEqual(1);
  });

  it('a melee monster never retreats', () => {
    const b = newBrain();
    const { states } = run(b, see(1), AI_CONFIG.wisp, 5);
    expect(states.has('retreat')).toBe(false);
  });
});

describe('monster AI: hit reactions, freezing and death', () => {
  it('staggers on a hit, then chases', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.shaman;
    think(b, see(20), cfg, 0.1);
    const i = think(b, see(20, { hit: true }), cfg, 0.1);
    expect(b.state).toBe('stagger');
    expect(i.move).toBe('none');
    run(b, see(20), cfg, cfg.stagger + 0.05);
    expect(b.state).not.toBe('stagger');
  });

  it('a stagger cancels a windup (the attack never lands)', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.wisp;
    think(b, see(5), cfg, 0.05);
    think(b, see(1), cfg, 0.05);
    expect(b.state).toBe('windup');
    think(b, see(1, { hit: true }), cfg, 0.05);
    expect(b.state).toBe('stagger');
  });

  it('the golem cannot be staggered', () => {
    const b = newBrain();
    think(b, see(10), AI_CONFIG.golem, 0.1);
    think(b, see(10, { hit: true }), AI_CONFIG.golem, 0.1);
    expect(b.state).toBe('chase');
  });

  it('does nothing while frozen, then picks up where it left off', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.golem;
    think(b, see(10), cfg, 0.1);
    freeze(b, 2);
    expect(b.state).toBe('frozen');
    const frozen = run(b, see(1), cfg, 1.9);
    expect(frozen.attacks).toBe(0);
    expect([...frozen.states]).toEqual(['frozen']);
    run(b, see(10), cfg, 0.3);
    expect(b.state).toBe('chase');
  });

  it('a second freeze extends the first, and freezing mid-windup cancels the attack', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.golem;
    think(b, see(10), cfg, 0.1);
    think(b, see(2), cfg, 0.1);
    expect(b.state).toBe('windup');
    freeze(b, 1);
    freeze(b, 3);
    expect(b.frozen).toBe(3);
    const { attacks, states } = run(b, see(2), cfg, 3.05);
    expect(attacks).toBe(0);
    expect(states.has('chase')).toBe(true); // thawed and carried on
  });

  it('dies at zero health and stays dead', () => {
    const b = newBrain();
    const cfg = AI_CONFIG.wisp;
    think(b, see(5), cfg, 0.1);
    think(b, see(5, { hp: 0 }), cfg, 0.1);
    expect(b.state).toBe('dead');
    freeze(b, 5);
    const { attacks, states } = run(b, see(1), cfg, 3);
    expect(attacks).toBe(0);
    expect([...states]).toEqual(['dead']);
  });
});

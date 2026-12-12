import { describe, expect, it } from 'vitest';
import { AI_CONFIG, GIANT_SPEED, THROWN_AT, newBrain, think, thrownBy, type Brain, type Percept } from '../src/game/monsterAI';
import { footShake, GIANT_SCALE, RESPAWN_DELAY, SPAWN_DISTANCE, spawnPoint } from '../src/game/monsters';

const cfg = AI_CONFIG.golem;
const see = (o: Partial<Percept> = {}): Percept => ({ dist: 80, homeDist: 0, playerAlive: true, hp: 100, hit: false, rnd: 0.5, ...o });
const chasing = (): Brain => {
  const b = newBrain();
  b.state = 'chase';
  b.alerted = true;
  return b;
};

describe('the giant: a slow, straight chase', () => {
  it('walks clearly slower than the player (5.2 m/s walk): under a third of it', () => {
    expect(GIANT_SPEED).toBeGreaterThan(0.8);
    expect(GIANT_SPEED).toBeLessThan(5.2 / 3);
    expect(cfg.speed).toBe(GIANT_SPEED);
  });

  it('heads straight for the player from anywhere in the valley, at its one pace', () => {
    for (const dist of [15, 60, 105, 400]) {
      const i = think(chasing(), see({ dist, homeDist: dist }), cfg, 0.016);
      expect(i.move).toBe('toward');
      expect(i.speed).toBe(GIANT_SPEED);
      expect(i.facePlayer).toBe(true);
    }
  });

  it('even an idle one starts walking as soon as there is a player to walk at', () => {
    const b = newBrain();
    const i = think(b, see({ dist: 300 }), cfg, 0.016);
    expect(b.state).toBe('chase');
    expect(i.move).toBe('toward');
  });

  it('takes a long time to arrive: over a minute from where it rises', () => {
    expect(SPAWN_DISTANCE / GIANT_SPEED).toBeGreaterThan(60);
  });

  it('winds up when it arrives and hits once, hard, then needs time before the next', () => {
    const b = chasing();
    think(b, see({ dist: cfg.attackRange - 1 }), cfg, 0.016);
    expect(b.state).toBe('windup');
    let hits = 0;
    for (let t = 0; t < cfg.windup + 0.1; t += 0.05) if (think(b, see({ dist: cfg.attackRange - 1 }), cfg, 0.05).attack) hits++;
    expect(hits).toBe(1);
    expect(b.state).toBe('recover');
    for (let t = 0; t < cfg.recover - 0.2; t += 0.05) expect(think(b, see({ dist: 3 }), cfg, 0.05).attack).toBe(false);
  });

  it('a player who walks out of reach during the wind-up is not hit', () => {
    const b = chasing();
    think(b, see({ dist: cfg.attackRange - 1 }), cfg, 0.016);
    let hit = false;
    for (let t = 0; t < cfg.windup + 0.1; t += 0.05) hit = think(b, see({ dist: cfg.attackRange * 2 }), cfg, 0.05).attack || hit;
    expect(hit).toBe(false);
  });

  it('a heavy hit makes it flinch: it stops for a moment, then comes on again', () => {
    const b = chasing();
    const i = think(b, see({ hit: true }), cfg, 0.016);
    expect(b.state).toBe('stagger');
    expect(i.move).toBe('none');
    for (let t = 0; t < cfg.stagger + 0.1; t += 0.05) think(b, see(), cfg, 0.05);
    expect(b.state).toBe('chase');
    expect(think(b, see(), cfg, 0.016).move).toBe('toward');
  });

  it('thrown off its feet, it stays out of the fight until its body is back up', () => {
    const b = chasing();
    // Thrown: no heavy-hit flag needed, the body being down is enough.
    expect(think(b, see({ held: true }), cfg, 0.016).move).toBe('none');
    expect(b.state).toBe('stagger');
    // Far longer than a flinch, and it neither walks nor winds up, even with the player in reach.
    for (let t = 0; t < cfg.stagger * 4; t += 0.05) {
      const i = think(b, see({ held: true, dist: 3 }), cfg, 0.05);
      expect(b.state).toBe('stagger');
      expect(i.move).toBe('none');
      expect(i.attack).toBe(false);
    }
    // Up again: it comes on at once.
    think(b, see(), cfg, 0.05);
    expect(b.state).toBe('chase');
  });

  it('a throw interrupts a wind-up: the slam does not land', () => {
    const b = chasing();
    think(b, see({ dist: 5 }), cfg, 0.016);
    expect(b.state).toBe('windup');
    let attacked = false;
    for (let t = 0; t < cfg.windup + 1; t += 0.05) attacked = attacked || think(b, see({ dist: 5, held: true }), cfg, 0.05).attack;
    expect(attacked).toBe(false);
    expect(b.state).toBe('stagger');
  });

  it('only a blast far beyond the old spells throws it', () => {
    // The hardest knock-back of the old spells is about 26, on a mass of 12.
    expect(26 / 12).toBeLessThan(THROWN_AT * 0.6);
    // The e2e meteor (at most 15.4) must only make it flinch.
    expect(15.4 / 12).toBeLessThan(THROWN_AT / 3);
  });

  it('is thrown by one blow of that size, never by small ones piling up', () => {
    // Every knock-back and every single push the old spells give a target (meteor 26 and 15.4,
    // sunfall 21.5, star 18.7, singularity 13.2, vortex 18 and a shove of 9.2, hand blast 12).
    for (const shove of [26, 15.4, 21.5, 18.7, 13.2, 18, 9.2, 12, 9, 5]) expect(thrownBy(shove, 12)).toBe(false);
    // Per frame the pulls are tiny (singularity 102 a second, tornado 24, sunlance 46).
    expect(thrownBy(102 / 30, 12)).toBe(false);
    expect(thrownBy(THROWN_AT * 12, 12)).toBe(true);
    expect(thrownBy(200, 12)).toBe(true);
  });

  it('dies at zero health and stays dead', () => {
    const b = chasing();
    think(b, see({ hp: 0 }), cfg, 0.016);
    expect(b.state).toBe('dead');
    expect(think(b, see({ hp: 50 }), cfg, 0.016).move).toBe('none');
  });

  it('stops when the player has fallen', () => {
    const b = chasing();
    const i = think(b, see({ playerAlive: false }), cfg, 0.016);
    expect(i.move).not.toBe('toward');
  });
});

describe('the giant: size, footfalls, where it rises', () => {
  it('is several times the height of the player', () => {
    expect((3.5 * GIANT_SCALE) / 1.7).toBeGreaterThan(5);
  });

  it('footfalls shake the ground more the nearer it is, and not at all far away', () => {
    expect(footShake(200)).toBe(0);
    expect(footShake(90)).toBe(0);
    let last = 0;
    for (let d = 90; d >= 0; d -= 5) {
      const s = footShake(d);
      expect(s).toBeGreaterThanOrEqual(last);
      last = s;
    }
    expect(footShake(0)).toBeGreaterThan(0.3);
    expect(footShake(0)).toBeLessThanOrEqual(1);
  });

  it('the next one rises far from the player, inside the valley, after a pause', () => {
    expect(RESPAWN_DELAY).toBeGreaterThanOrEqual(3);
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2;
      for (const [px, pz] of [[0, 0], [280, 290], [-300, 120], [150, -305]]) {
        const p = spawnPoint(px, pz, a, 312);
        expect(Math.abs(p.x)).toBeLessThanOrEqual(312);
        expect(Math.abs(p.z)).toBeLessThanOrEqual(312);
        expect(Math.hypot(p.x - px, p.z - pz)).toBeGreaterThan(60);
      }
    }
    const q = spawnPoint(0, 0, 0, 312);
    expect(Math.hypot(q.x, q.z)).toBeCloseTo(SPAWN_DISTANCE);
  });
});

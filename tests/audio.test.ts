import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PUSH_BEAT, SLOT_METHODS, Sfx } from '../src/game/audio';
import {
  CHARGE_FULL, SURFACES, ambienceMix, chargeFromRate, dipDepth, fearAfter, fearDecay, giantFresh, giantNearness, landMix, selectRate, shimmerMix,
  softClipCurve, sprinting, stepMix, surfaceAt,
} from '../src/game/audioMix';
import { buildWorld, PATHS, RIVER } from '../src/game/world/heightmap';
// @ts-expect-error a plain .mjs script, with no types
import { SOUNDS } from '../scripts/assets/sonniss.mjs';

// ------------------------------------------------------------------ the pure decisions

describe('what a foot lands on', () => {
  it('is grass in the open meadow, path on a path, water in the river, stone above the ground', () => {
    buildWorld();
    expect(surfaceAt(-80, 20, 0, false)).toBe('grass');
    const [px, pz] = PATHS[3][1];
    expect(surfaceAt(px, pz, 0.02, false)).toBe('path');
    expect(surfaceAt(px + 1, pz, 0, false)).toBe('path');
    expect(surfaceAt(px + 6, pz + 6, 0, false)).toBe('grass');
    expect(surfaceAt(RIVER[5][0], RIVER[5][1], 0, true)).toBe('water');
    // On the hump of the bridge the feet are well over the river bed.
    expect(surfaceAt(0.6, 10.5, 1.6, false)).toBe('stone');
    // Bare earth round a house counts as path.
    expect(surfaceAt(-7, -12 + 3.5, 0, false)).toBe('path');
  });
  it('tells a sprint from a walk by how fast the steps come', () => {
    expect(sprinting(0.39, false)).toBe(false);
    expect(sprinting(0.22, false)).toBe(true);
    // The longer stride of a run (2.7 m at 9.4 m/s), a frame late.
    expect(sprinting(0.29 + 0.017, false)).toBe(true);
    expect(sprinting(0.39 - 0.017, false)).toBe(false);
    // The first step after standing still is not a sprint.
    expect(sprinting(9, false)).toBe(false);
    // In water every stride takes nearly twice as long.
    expect(sprinting(0.4, true)).toBe(true);
    expect(sprinting(0.7, true)).toBe(false);
  });
  it('alternates feet and lands a sprint heavier and lower', () => {
    expect(stepMix(0, false).side).toBe(-stepMix(1, false).side);
    const walk = stepMix(2, false), run = stepMix(2, true);
    expect(run.gain).toBeGreaterThan(walk.gain);
    expect(run.rate).toBeLessThan(walk.rate);
    expect(walk.thud).toBe(0);
    expect(run.thud).toBeGreaterThan(0);
  });
  it('lands harder the faster the fall, with a low push only on a real drop', () => {
    const hop = landMix(5), jump = landMix(10.4), drop = landMix(18);
    expect(hop.gain).toBeLessThan(jump.gain);
    expect(jump.gain).toBeLessThan(drop.gain);
    expect(drop.rate).toBeLessThan(hop.rate);
    expect(hop.sub).toBe(0);
    // A full jump is a light landing: no low push under it.
    expect(jump.sub).toBe(0);
    expect(drop.sub).toBeGreaterThan(0.5);
    expect(landMix(60).gain).toBeLessThanOrEqual(0.9);
    expect(landMix(60).hard).toBe(1);
    expect(drop.cloth).toBeGreaterThan(hop.cloth);
  });
});

describe('a charge', () => {
  it('is read back from the rate the game sets', () => {
    expect(chargeFromRate(0.75)).toBe(0);
    expect(chargeFromRate(0.75 + 0.9 * 0.5)).toBeCloseTo(0.5);
    expect(chargeFromRate(1.65)).toBeGreaterThanOrEqual(CHARGE_FULL);
    expect(chargeFromRate(3)).toBe(1);
    expect(chargeFromRate(0.75 + 0.9 * 0.9)).toBeLessThan(CHARGE_FULL);
  });
  it('shimmers louder and an octave higher as it fills', () => {
    let last = shimmerMix(0);
    expect(last.gain).toBeGreaterThan(0);
    for (let c = 0.1; c <= 1.001; c += 0.1) {
      const m = shimmerMix(c);
      expect(m.gain).toBeGreaterThan(last.gain);
      expect(m.cents).toBeGreaterThan(last.cents);
      last = m;
    }
    expect(last.gain).toBeCloseTo(1);
    expect(last.cents).toBeCloseTo(1200);
  });
});

describe('the ambience', () => {
  const calm = { water: 0, speed: 0, height: 0, burning: 0, fear: 0, dark: 0, giant: 0 };
  it('has more wind on a hill and at a sprint, and a howl only there', () => {
    const flat = ambienceMix(calm), hill = ambienceMix({ ...calm, height: 40 }), run = ambienceMix({ ...calm, speed: 9.4 }), walk = ambienceMix({ ...calm, speed: 5.2 });
    expect(hill.wind).toBeGreaterThan(flat.wind + 0.2);
    expect(run.wind).toBeGreaterThan(walk.wind);
    expect(walk.wind).toBeGreaterThan(flat.wind);
    expect(flat.howl).toBe(0);
    expect(walk.howl).toBe(0);
    expect(hill.howl).toBeGreaterThan(0.3);
    expect(run.howl).toBeGreaterThan(0.1);
    expect(hill.windRate).toBeGreaterThan(flat.windRate);
  });
  it('thins the birds after a blast, under a dark sky, over a fire and near the giant', () => {
    const full = ambienceMix(calm).birds;
    expect(full).toBeCloseTo(0.16);
    expect(ambienceMix({ ...calm, fear: 1 }).birds).toBeLessThan(full * 0.1);
    expect(ambienceMix({ ...calm, fear: 0.5 }).birds).toBeLessThan(full * 0.6);
    expect(ambienceMix({ ...calm, dark: 1 }).birds).toBeLessThan(full * 0.2);
    expect(ambienceMix({ ...calm, burning: 1 }).birds).toBeLessThan(full);
    expect(ambienceMix({ ...calm, giant: 1 }).birds).toBeLessThan(full * 0.5);
  });
  it('brings up the water by the river, the crackle over a fire, the rumble with the giant', () => {
    expect(ambienceMix(calm).water).toBe(0);
    expect(ambienceMix({ ...calm, water: 1 }).water).toBeCloseTo(0.5);
    expect(ambienceMix({ ...calm, burning: 1 }).crackle).toBeCloseTo(0.55);
    expect(ambienceMix(calm).rumble).toBe(0);
    expect(ambienceMix({ ...calm, giant: 0.5 }).rumble).toBeLessThan(ambienceMix({ ...calm, giant: 1 }).rumble);
  });
  it('steps back as a whole while a dark spell is over the valley', () => {
    expect(ambienceMix(calm).bed).toBe(1);
    expect(ambienceMix({ ...calm, dark: 1 }).bed).toBeLessThan(0.5);
    expect(ambienceMix({ ...calm, dark: 1 }).bed).toBeGreaterThan(0.2);
  });
  it('hears the giant from 80 m, in full at 14 m, and lets the ground settle once it stops', () => {
    expect(giantNearness(120)).toBe(0);
    expect(giantNearness(80)).toBe(0);
    expect(giantNearness(50)).toBeGreaterThan(0.1);
    expect(giantNearness(30)).toBeGreaterThan(giantNearness(50));
    expect(giantNearness(10)).toBe(1);
    expect(giantFresh(0.5)).toBe(1);
    expect(giantFresh(4)).toBeLessThan(1);
    expect(giantFresh(99)).toBe(0);
  });
  it('is frightened by blasts in proportion and gets over it in about half a minute', () => {
    expect(fearAfter(0, 1, 0)).toBeLessThan(fearAfter(0, 1, 1));
    expect(fearAfter(0, 1, 1)).toBeLessThan(fearAfter(0, 2.5, 1));
    expect(fearAfter(0, 3, 1)).toBe(1);
    expect(fearAfter(0.9, 3, 1)).toBe(1);
    expect(fearAfter(0.4, 0.2, 0)).toBeGreaterThanOrEqual(0.4);
    expect(fearDecay(1, 10)).toBeCloseTo(0.5);
    expect(fearDecay(1, 30)).toBeLessThan(0.15);
    expect(fearDecay(0.6, 0)).toBeCloseTo(0.6);
    expect(fearDecay(0.6, -5)).toBeCloseTo(0.6);
  });
  it('steps back for an impact, more for a big near one, never to nothing', () => {
    expect(dipDepth(0.2, 0)).toBeLessThan(0.1);
    expect(dipDepth(1, 1)).toBeGreaterThan(dipDepth(1, 0));
    expect(dipDepth(2.5, 1)).toBeGreaterThan(dipDepth(1, 1));
    expect(dipDepth(9, 1)).toBeLessThanOrEqual(0.85);
  });
});

describe('the interface and the last stage', () => {
  it('gives each place in the spell bar its own note, rising', () => {
    expect(selectRate(undefined)).toBe(1);
    const rates = Array.from({ length: 12 }, (_, i) => selectRate(i));
    for (let i = 1; i < rates.length; i++) expect(rates[i]).toBeGreaterThan(rates[i - 1]);
    expect(new Set(rates.map((r) => r.toFixed(4))).size).toBe(12);
    expect(rates[0]).toBeGreaterThan(0.6);
    expect(rates[11]).toBeLessThan(2.3);
  });
  it('bends the loudest peaks under full scale and leaves the rest alone', () => {
    const c = softClipCurve(1025);
    const at = (x: number) => c[Math.round(((x + 1) / 2) * 1024)];
    expect(at(0)).toBeCloseTo(0);
    expect(at(0.5)).toBeCloseTo(0.5, 3);
    expect(at(-0.75)).toBeCloseTo(-0.75, 3);
    expect(at(1)).toBeLessThan(0.96);
    expect(at(1)).toBeGreaterThan(0.9);
    expect(at(-1)).toBeCloseTo(-at(1));
    for (let i = 1; i < c.length; i++) expect(c[i]).toBeGreaterThanOrEqual(c[i - 1]);
  });
});

// ------------------------------------------------------------------ the engine, on a stand-in for Web Audio

/** Records every call made on it and what was set last; enough of AudioParam for the engine. */
class Param {
  value: number;
  calls: [string, ...number[]][] = [];
  constructor(v = 0) {
    this.value = v;
  }
  private log(name: string, ...a: number[]) {
    for (const v of a) if (!Number.isFinite(v)) throw new Error(`${name} got ${v}`);
    this.calls.push([name, ...a]);
    return this;
  }
  setValueAtTime(v: number, t: number) {
    this.value = v;
    return this.log('set', v, t);
  }
  linearRampToValueAtTime(v: number, t: number) {
    this.value = v;
    return this.log('linear', v, t);
  }
  exponentialRampToValueAtTime(v: number, t: number) {
    if (v <= 0) throw new RangeError('exponential ramp to a value that is not positive');
    this.value = v;
    return this.log('exp', v, t);
  }
  setTargetAtTime(v: number, t: number, c: number) {
    if (c <= 0) throw new RangeError('time constant must be positive');
    this.value = v;
    return this.log('target', v, t, c);
  }
  setValueCurveAtTime(curve: Float32Array, t: number, d: number) {
    this.value = curve[curve.length - 1];
    return this.log('curve', t, d);
  }
  cancelScheduledValues(t: number) {
    return this.log('cancel', t);
  }
}

class Node {
  outputs: Node[] = [];
  connect(n: Node) {
    this.outputs.push(n);
    return n;
  }
  disconnect() {
    this.outputs = [];
  }
}

class FakeBuffer {
  numberOfChannels: number;
  length: number;
  sampleRate: number;
  private data: Float32Array[];
  constructor(ch: number, length: number, sr: number) {
    this.numberOfChannels = ch;
    this.length = length;
    this.sampleRate = sr;
    // Channel data is made when asked for: decoded files are never read here.
    this.data = [];
  }
  get duration() {
    return this.length / this.sampleRate;
  }
  getChannelData(c: number) {
    return (this.data[c] ??= new Float32Array(this.length));
  }
}

class FakeContext {
  static made: FakeContext[] = [];
  state: 'running' | 'suspended' = 'running';
  currentTime = 10;
  sampleRate = 44100;
  destination = new Node();
  started: { name: string; when: number; node: Node }[] = [];
  private playing: { onended: (() => void) | null }[] = [];
  oscillators = 0;
  listener = Object.fromEntries(['positionX', 'positionY', 'positionZ', 'forwardX', 'forwardY', 'forwardZ', 'upX', 'upY', 'upZ'].map((k) => [k, new Param()])) as Record<string, Param>;
  constructor() {
    FakeContext.made.push(this);
  }
  resume() {
    this.state = 'running';
    return Promise.resolve();
  }
  private node<T extends object>(extra: T): Node & T {
    return Object.assign(new Node(), extra);
  }
  createGain() {
    return this.node({ gain: new Param(1) });
  }
  createBiquadFilter() {
    return this.node({ type: 'lowpass', frequency: new Param(350), Q: new Param(1), gain: new Param(0) });
  }
  createDynamicsCompressor() {
    return this.node({ threshold: new Param(), knee: new Param(), ratio: new Param(), attack: new Param(), release: new Param() });
  }
  createWaveShaper() {
    return this.node({ curve: null as Float32Array | null });
  }
  createDelay() {
    return this.node({ delayTime: new Param() });
  }
  createAnalyser() {
    return this.node({ fftSize: 2048, getFloatTimeDomainData: (_: Float32Array) => {} });
  }
  createConvolver() {
    return this.node({ buffer: null as FakeBuffer | null });
  }
  createPanner() {
    return this.node({ panningModel: '', distanceModel: '', refDistance: 1, maxDistance: 1, rolloffFactor: 1, positionX: new Param(), positionY: new Param(), positionZ: new Param() });
  }
  createBuffer(ch: number, length: number, sr: number) {
    return new FakeBuffer(ch, length, sr);
  }
  createBufferSource() {
    const src = this.node({
      buffer: null as (FakeBuffer & { label?: string }) | null,
      playbackRate: new Param(1),
      loop: false,
      onended: null as (() => void) | null,
      start: (when = 0, offset = 0) => {
        if (!(when >= 0) || !(offset >= 0)) throw new RangeError(`start(${when}, ${offset})`);
        this.started.push({ name: src.buffer?.label ?? '(made in code)', when, node: src });
        this.playing.push(src);
      },
      stop: (when = 0) => {
        if (!(when >= 0)) throw new RangeError(`stop(${when})`);
      },
    });
    return src;
  }
  createOscillator() {
    this.oscillators++;
    return this.node({ type: 'sine', frequency: new Param(440), detune: new Param(), start: (_ = 0) => {}, stop: (_ = 0) => {} });
  }
  /** Time passes: everything that was started has played out. */
  settle() {
    for (const src of this.playing.splice(0)) src.onended?.();
  }
  /** The stand-in files carry their name and length instead of sound. */
  decodeAudioData(bytes: ArrayBuffer) {
    const [name, seconds] = new TextDecoder().decode(bytes).split('|');
    const buf = new FakeBuffer(1, Math.round(Number(seconds) * this.sampleRate), this.sampleRate) as FakeBuffer & { label?: string };
    buf.label = name;
    return Promise.resolve(buf);
  }
}

const manifest = JSON.parse(readFileSync('public/audio/manifest.json', 'utf8')) as { files: Record<string, { file: string; duration: number }> };
const sonniss = { files: Object.fromEntries((SOUNDS as { name: string; loop?: boolean }[]).map((s) => [`sn_${s.name}`, { file: `sn_${s.name}.m4a`, duration: 8, loop: !!s.loop }])) };
const at = (x: number, y: number, z: number) => ({ x, y, z }) as never;
const g = globalThis as Record<string, unknown>;
const saved: Record<string, unknown> = {};

/** A page with Web Audio (or without), serving the manifest and, when asked, the Sonniss list. */
function page(o: { audio?: boolean; sonniss?: boolean; state?: 'running' | 'suspended' }) {
  FakeContext.made = [];
  const w = {
    AudioContext: o.audio === false ? undefined : class extends FakeContext {
      constructor() {
        super();
        this.state = o.state ?? 'running';
      }
    },
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 1,
  };
  g.window = w;
  g.localStorage = { getItem: () => null, setItem: () => {} };
  g.fetch = async (url: string) => {
    const json = (body: unknown) => ({ ok: true, headers: { get: () => 'application/json' }, json: async () => body, arrayBuffer: async () => new ArrayBuffer(0) });
    if (url.endsWith('audio/manifest.json')) return json(manifest);
    if (url.endsWith('audio/sonniss.json')) return o.sonniss ? json(sonniss) : { ok: false, headers: { get: () => 'text/html' } };
    const file = url.split('/').pop()!.replace(/\.m4a$/, '');
    const e = manifest.files[file] ?? sonniss.files[file];
    if (!e) return { ok: false, headers: { get: () => '' } };
    return { ok: true, headers: { get: () => 'audio/mp4' }, arrayBuffer: async () => new TextEncoder().encode(`${file}|${e.duration}`).buffer };
  };
}

async function loaded(sfx: Sfx) {
  for (let i = 0; i < 400 && !(sfx.total > 0 && sfx.loaded === sfx.total); i++) await new Promise((r) => setTimeout(r, 5));
  expect(sfx.total).toBeGreaterThan(0);
  expect(sfx.loaded).toBe(sfx.total);
}

/** Every sound the game can ask for, once, the way the game asks. Returns the names that were asked for and missing. */
function playEverything(engine: Sfx) {
  // Each call is a moment of its own: what the one before started has ended (or the voice limit would hide the rest).
  const sfx = new Proxy(engine, {
    get(target, key) {
      const v = Reflect.get(target, key, target);
      if (typeof v !== 'function') return v;
      return (...a: unknown[]) => {
        const out = (v as (...b: unknown[]) => unknown).apply(target, a);
        FakeContext.made[0]?.settle();
        return out;
      };
    },
  });
  const missing = new Set<string>();
  const inner = engine as unknown as { pick(name: string): unknown };
  const pick = inner.pick.bind(engine);
  inner.pick = (name: string) => {
    const buf = pick(name);
    if (!buf) missing.add(name);
    return buf;
  };
  const here = at(3, 2, 20), there = at(30, 4, -20);
  sfx.setListener(at(0, 1.62, 24), at(0, 0, -1));
  sfx.setAmbience(0.5, 6, 12, 0.3);
  const stops: (((fade?: number) => void) | { stop(f?: number): void })[] = [];
  const keep = (v: unknown) => {
    if (typeof v === 'function') stops.push(v as (fade?: number) => void);
    else if (v && typeof v === 'object' && 'stop' in v) stops.push(v as { stop(): void });
  };
  sfx.select();
  sfx.select(4);
  sfx.uiHover();
  sfx.uiClick();
  sfx.hitConfirm(false);
  sfx.hitConfirm(true);
  sfx.cooldownReady();
  sfx.chargeFull();
  const charge = sfx.chargeLoop();
  for (const c of [0, 0.5, 1, 1]) charge.setRate(0.75 + 0.9 * c, 0.05);
  keep(charge);
  sfx.cast(here);
  sfx.cast();
  sfx.crack(1.5, there);
  sfx.rubble(there, true, 1);
  sfx.rubble(there, false, 1);
  sfx.fireLaunch(here);
  sfx.fireBurst(there);
  keep(sfx.fireLoop(there));
  sfx.explosion(there, 1);
  sfx.explosion(there, 2.6);
  sfx.meteorCall(there, 1.55);
  sfx.meteorFall(there, 0.5);
  sfx.meteorImpact(there);
  const hum = sfx.singularityHum(there);
  hum.setGain(1.2, 0.1);
  hum.setRate(0.8, 0.1);
  hum.setPos(here);
  keep(hum);
  sfx.singularityPulse(there, 1);
  sfx.singularityShut(there, 0.4);
  sfx.singularityCollapse(there);
  sfx.tornadoCall(there);
  sfx.tornadoThunder(there, 1);
  const wind = sfx.tornadoLoop(there);
  wind.set?.('fire', 1, 0.2);
  keep(wind);
  keep(sfx.vortexHold());
  keep(sfx.vortexThrow(here));
  sfx.vortexHit(there);
  sfx.vortexBurst(there);
  keep(sfx.stormCrackle());
  sfx.stormStrike();
  sfx.stormContact(there, 0.1);
  keep(sfx.sunlanceCharge());
  keep(sfx.sunlanceBeam(here, 2));
  keep(sfx.starGather());
  sfx.starThrow(here);
  sfx.starImpact(there);
  sfx.skyRendCall(there);
  sfx.skyRendCut(there);
  keep(sfx.eclipseCharge());
  sfx.eclipseOpen(there);
  sfx.eclipseFall(there);
  keep(sfx.sunfallGrab(here));
  keep(sfx.sunfallHold(here));
  sfx.sunfallThrow(here);
  sfx.sunfallImpact(there);
  keep(sfx.pushGather());
  sfx.pushRelease(here);
  sfx.pushWave(here);
  sfx.monsterStep(there);
  sfx.monsterGrowl('golem', there);
  sfx.monsterHit('golem', there);
  sfx.monsterSlam(there);
  sfx.monsterDeath('golem', there);
  for (const s of SURFACES) {
    sfx.step(s === 'water', s);
    sfx.step(s === 'water', s, true);
  }
  sfx.step(false);
  sfx.step(true);
  sfx.dash();
  sfx.airJump();
  sfx.jump();
  for (const v of [4, 9, 20]) sfx.land(v);
  sfx.hurt();
  sfx.death();
  sfx.wave();
  sfx.setAmbience(0, 9.4, 40, 0);
  for (const slot of Object.keys(SLOT_METHODS)) sfx.preview(slot);
  sfx.setMuted(true);
  sfx.setMuted(false);
  sfx.setVolume(0.5);
  for (const s of stops) (typeof s === 'function' ? s : s.stop.bind(s))(0.1);
  sfx.calm();
  return missing;
}

describe('the sound engine', () => {
  beforeAll(() => {
    for (const k of ['window', 'localStorage', 'fetch']) saved[k] = g[k];
  });
  afterAll(() => {
    for (const k of ['window', 'localStorage', 'fetch']) g[k] = saved[k];
  });

  it('keeps every sound the game and the other spells call for', () => {
    page({ audio: false });
    const sfx = new Sfx() as unknown as Record<string, unknown>;
    for (const method of [...Object.values(SLOT_METHODS), 'select', 'chargeLoop', 'cast', 'crack', 'rubble', 'explosion', 'fireLoop', 'step', 'dash', 'airJump', 'jump', 'land', 'hurt', 'death', 'wave', 'calm', 'setAmbience', 'setListener',
      'monsterStep', 'monsterGrowl', 'monsterHit', 'monsterDeath', 'monsterSlam', 'singularityPulse', 'singularityShut', 'tornadoCall', 'tornadoThunder', 'vortexHit', 'stormContact', 'uiHover', 'uiClick', 'hitConfirm', 'cooldownReady', 'chargeFull',
      'unlock', 'preview', 'setOverride', 'setSlotVolume', 'hasOverride', 'decode', 'setMuted', 'setVolume', 'takePeak', 'play', 'playStop', 'loop']) {
      expect(typeof sfx[method], method).toBe('function');
    }
    // The spell's stillness before its flash (PUSH_STILL in spells/pushWave.ts).
    expect(PUSH_BEAT).toBeCloseTo(0.3);
  });

  it('is silent and throws nothing where there is no Web Audio', () => {
    page({ audio: false });
    const sfx = new Sfx();
    sfx.unlock('/');
    expect(sfx.ready).toBe(false);
    expect(() => playEverything(sfx)).not.toThrow();
    expect(sfx.played).toBe(0);
    expect(typeof sfx.pushGather()).toBe('function');
    expect(sfx.chargeLoop().alive).toBe(false);
  });

  it('starts nothing and throws nothing while the context is suspended', async () => {
    page({ sonniss: true, state: 'suspended' });
    const sfx = new Sfx();
    sfx.unlock('/');
    // unlock() asks a suspended context to resume only on a second call: keep it suspended here.
    FakeContext.made[0].state = 'suspended';
    await loaded(sfx);
    FakeContext.made[0].state = 'suspended';
    expect(() => {
      for (const m of ['pushRelease', 'pushWave', 'meteorImpact', 'starImpact', 'fireBurst'] as const) sfx[m](at(1, 2, 3));
      sfx.pushGather()();
      sfx.step(false);
      sfx.dash();
      sfx.airJump();
      sfx.land(12);
      sfx.select(2);
      sfx.uiHover();
      sfx.uiClick();
      sfx.hitConfirm(true);
      sfx.cooldownReady();
      sfx.cast();
    }).not.toThrow();
    // Loops may queue themselves for when the context wakes; nothing else has started.
    expect(sfx.played).toBe(0);
    expect(FakeContext.made[0].oscillators).toBe(0);
  });

  it('finds every recording it asks for, with the Sonniss files', async () => {
    page({ sonniss: true });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    expect(sfx.total).toBe(Object.keys(manifest.files).length + Object.keys(sonniss.files).length);
    const missing = playEverything(sfx);
    expect([...missing]).toEqual([]);
    expect(sfx.played).toBeGreaterThan(300);
  });

  it('asks only for Sonniss files it can do without, on a fresh checkout', async () => {
    page({ sonniss: false });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    expect(sfx.total).toBe(Object.keys(manifest.files).length);
    const missing = playEverything(sfx);
    expect([...missing].filter((n) => !n.startsWith('sn_'))).toEqual([]);
    expect(sfx.played).toBeGreaterThan(200);
  });

  it('plays the push in order: gather, a beat of silence, the blow, the wave after it, a long tail', async () => {
    page({ sonniss: true });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    const ctx = FakeContext.made[0];
    const inner = sfx as unknown as { duck: { gain: Param }; thinner: { frequency: Param }; muffle: { frequency: Param } };
    sfx.setListener(at(0, 20, 0), at(0, 0, -1));
    const t0 = ctx.currentTime;
    const first = ctx.started.length;
    const stop = sfx.pushGather();
    const gather = ctx.started.slice(first).map((s) => s.name.replace(/_\d+$/, ''));
    expect(gather).toContain('accent_push_gather');
    expect(gather).toContain('suction');
    // The world thins to almost nothing by the end of the rise, and loses its body.
    const down = inner.duck.gain.calls.filter((c) => c[0] === 'exp');
    expect(down[0][1]).toBeLessThan(0.2);
    expect(down[0][2]).toBeCloseTo(t0 + 3.2);
    expect(inner.thinner.frequency.calls.some((c) => c[0] === 'exp' && c[1] > 300)).toBe(true);
    // And comes back by itself if the spell never lets go.
    expect(inner.duck.gain.calls.some((c) => c[0] === 'linear' && c[1] === 1 && c[2] > t0 + 10)).toBe(true);

    ctx.currentTime = t0 + 3.2;
    stop();
    inner.duck.gain.calls = [];
    const second = ctx.started.length;
    sfx.pushRelease(at(0, 18, 0));
    sfx.pushWave(at(0, 18, 0));
    const now = ctx.currentTime;
    // The silence: down to nothing at once, held, back exactly when the blow lands.
    const duck = inner.duck.gain.calls;
    expect(duck.find((c) => c[0] === 'linear' && c[1] === 0)![2]).toBeLessThan(now + 0.02);
    expect(duck.filter((c) => c[0] === 'linear' && c[1] === 1).pop()![2]).toBeCloseTo(now + PUSH_BEAT);
    const after = ctx.started.slice(second);
    const when = (name: string) => after.filter((s) => s.name === name).map((s) => s.when - now);
    // Nothing sounds inside the beat; the blow and the wave start on it.
    for (const s of after) expect(s.when - now, s.name).toBeGreaterThanOrEqual(PUSH_BEAT - 1e-6);
    expect(when('accent_push_release')[0]).toBeCloseTo(PUSH_BEAT);
    expect(when('accent_push_wave')[0]).toBeGreaterThanOrEqual(PUSH_BEAT);
    expect(when('accent_push_wave')[0]).toBeLessThan(PUSH_BEAT + 0.1);
    expect(when('sn_gusts')[0]).toBeCloseTo(PUSH_BEAT);
    // Timber breaks in the first second and a half; pieces still fall seven seconds on.
    expect(when('wood_break').length || when('wood_break_1').length + when('wood_break_2').length + when('wood_break_3').length).toBe(3);
    expect(when('accent_push_tail')[0]).toBeGreaterThan(PUSH_BEAT + 2);
    expect(Math.max(...after.map((s) => s.when - now))).toBeGreaterThan(5);
    // Ears are dulled after the blow and clear in the end.
    const muffle = inner.muffle.frequency.calls.filter((c) => c[0] === 'exp');
    expect(Math.min(...muffle.map((c) => c[1]))).toBeLessThan(3000);
    // A second blow an eighth of a second behind the first, and the hills answering at 2.2 s and 3.3 s.
    expect(when('sn_dark')[0]).toBeCloseTo(PUSH_BEAT + 0.13);
    expect(when('sn_boom')[0]).toBeCloseTo(PUSH_BEAT + 2.2);
    expect(when('sn_dark')[1]).toBeCloseTo(PUSH_BEAT + 3.3);
    expect(muffle[muffle.length - 1][1]).toBe(20000);

    // Called later than the release (the spell lets the wave leave on the beat): no second wait.
    ctx.currentTime = now + 1;
    const third = ctx.started.length;
    sfx.pushWave(at(0, 18, 0));
    expect(ctx.started.slice(third).find((s) => s.name === 'accent_push_wave')!.when - ctx.currentTime).toBeLessThan(0.1);
    sfx.calm();
  });

  it('gives the world back when a gather is dropped, and leaves a running silence alone', async () => {
    page({ sonniss: false });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    const ctx = FakeContext.made[0];
    const inner = sfx as unknown as { duck: { gain: Param } };
    const stop = sfx.pushGather();
    ctx.currentTime += 1;
    inner.duck.gain.calls = [];
    stop();
    expect(inner.duck.gain.calls.some((c) => c[0] === 'target' && c[1] === 1)).toBe(true);
    // Release first, stop after (the other order): the stop must not cut the silence short.
    const again = sfx.pushGather();
    ctx.currentTime += 3.2;
    sfx.pushRelease(at(0, 2, 0));
    inner.duck.gain.calls = [];
    again();
    expect(inner.duck.gain.calls).toEqual([]);
  });

  it('follows the charge with the shimmer and rings once when it is full', async () => {
    page({ sonniss: false });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    const ctx = FakeContext.made[0];
    const charge = sfx.chargeLoop();
    expect(charge.alive).toBe(true);
    const bells = () => ctx.started.filter((s) => s.name === 'rune_chime_2').length;
    const none = bells();
    charge.setRate(0.75 + 0.9 * 0.6, 0.05);
    expect(bells()).toBe(none);
    charge.setRate(0.75 + 0.9, 0.05);
    charge.setRate(0.75 + 0.9, 0.05);
    expect(bells()).toBe(none + 1);
    charge.stop(0.1);
  });

  it('puts the plain charge hum out when the push gathers, so only the gather is heard', async () => {
    page({ sonniss: false });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    const ctx = FakeContext.made[0];
    // The game starts the hum for every charged spell, then the spell starts its gather.
    const charge = sfx.chargeLoop();
    const stop = sfx.pushGather();
    const bells = () => ctx.started.filter((s) => s.name === 'rune_chime_2').length;
    const none = bells();
    charge.setRate(0.75 + 0.9, 0.05);
    expect(bells()).toBe(none);
    stop();
    charge.stop(0.1);
    // The other order (gather first, hum after) is hushed the same way.
    const stopAgain = sfx.pushGather();
    const late = sfx.chargeLoop();
    late.setRate(0.75 + 0.9, 0.05);
    expect(bells()).toBe(none);
    stopAgain();
    late.stop(0.1);
    // The next spell's charge is whole again.
    const next = sfx.chargeLoop();
    next.setRate(0.75 + 0.9, 0.05);
    expect(bells()).toBe(none + 1);
    next.stop(0.1);
    sfx.calm();
  });

  it('knows the surface by itself, and takes one from a caller that knows better', async () => {
    page({ sonniss: false });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    const ctx = FakeContext.made[0];
    const world = buildWorld();
    const names = (run: () => void) => {
      const from = ctx.started.length;
      run();
      return ctx.started.slice(from).map((s) => s.name.replace(/_\d+$/, ''));
    };
    const stand = (x: number, z: number, lift = 0) => sfx.setListener(at(x, world.height(x, z) + lift + 1.62, z), at(0, 0, -1));
    stand(-80, 20);
    expect(names(() => sfx.step(false))).toContain('step_grass');
    expect(names(() => sfx.step(false))).not.toContain('debris_rattle');
    const [px, pz] = PATHS[3][1];
    stand(px, pz);
    expect(names(() => sfx.step(false))).toContain('debris_rattle');
    stand(0.6, 10.5, 1.5);
    expect(names(() => sfx.step(false))).toContain('rock_hit');
    stand(-80, 20);
    expect(names(() => sfx.step(true))).toContain('amb_water_loop');
    expect(names(() => sfx.step(false, 'wood'))).toContain('hit');
    expect(names(() => sfx.step(false, 'stone'))).toContain('rock_hit');
    // A landing puts both feet down and settles the robe.
    const landing = names(() => sfx.land(12));
    expect(landing).toContain('land');
    expect(landing.filter((n) => n === 'step_grass').length).toBe(2);
    expect(landing).toContain('jump');
    expect(names(() => sfx.dash())).toContain('accent_move_dash');
    expect(names(() => sfx.airJump())).toContain('accent_move_hop');
  });

  it('lets the meadow step back while a whirlwind stands, and dips from there for a blast', async () => {
    page({ sonniss: true });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    const inner = sfx as unknown as { amb: { gain: Param } };
    const last = () => inner.amb.gain.calls.filter((c) => c[0] === 'target').pop()!;
    sfx.setListener(at(0, 1.62, 24), at(0, 0, -1));
    sfx.setAmbience(0, 0, 0, 0);
    const wind = sfx.tornadoLoop(at(0, 0, -10));
    sfx.setAmbience(0, 0, 0, 0);
    const under = last()[1];
    expect(under).toBeLessThan(0.5);
    expect(under).toBeGreaterThan(0.2);
    // A blast under it pushes the bed lower still, and lets it come back to where it was, not to full.
    sfx.explosion(at(2, 1, 22), 2);
    const dip = inner.amb.gain.calls.filter((c) => c[0] === 'target').slice(-2);
    expect(dip[0][1]).toBeLessThan(under);
    expect(dip[1][1]).toBeCloseTo(under);
    wind.stop(0.1);
    sfx.setAmbience(0, 0, 0, 0);
    expect(last()[1]).toBe(1);
    sfx.calm();
  });

  it('thins the birds after a blast and lets the ground rumble as the giant comes', async () => {
    page({ sonniss: false });
    const sfx = new Sfx();
    sfx.unlock('/');
    await loaded(sfx);
    const inner = sfx as unknown as { ambient: Record<string, { setGain(g: number, t?: number): void }> };
    expect(inner.ambient).toBeTruthy();
    const levels: Record<string, number> = {};
    for (const [name, loop] of Object.entries(inner.ambient)) loop.setGain = (v: number) => (levels[name] = v);
    sfx.setListener(at(0, 1.62, 24), at(0, 0, -1));
    sfx.setAmbience(0, 0, 0, 0);
    const birds = levels.birds;
    expect(birds).toBeCloseTo(0.16);
    expect(levels.rumble).toBe(0);
    sfx.explosion(at(2, 1, 22), 2);
    sfx.setAmbience(0, 0, 0, 0);
    expect(levels.birds).toBeLessThan(birds * 0.3);
    sfx.calm();
    sfx.setAmbience(0, 0, 0, 0);
    expect(levels.birds).toBeCloseTo(birds);
    sfx.monsterStep(at(0, 0, 24 - 20));
    sfx.setAmbience(0, 0, 0, 0);
    expect(levels.rumble).toBeGreaterThan(0.2);
    expect(levels.birds).toBeLessThan(birds);
    sfx.monsterStep(at(0, 0, 24 - 200));
    sfx.setAmbience(0, 0, 0, 0);
    expect(levels.rumble).toBe(0);
  });
});

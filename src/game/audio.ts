// Sound. Recorded samples (CC0, see public/audio/CREDITS.txt) are layered per event, placed
// in 3D with HRTF panners, sent partly to a generated outdoor reverb and to one echo off
// the far hills, and limited on the master bus. Every play varies pitch and level a little
// so repeats never sound identical. Nothing is created or downloaded until the first user
// gesture (unlock), so the page is silent until the player clicks or presses a key. If a
// sample is missing or still loading, a small synthesized stand-in plays for the main
// spell sounds. The decisions (which surface, how loud the birds) are pure math in audioMix.ts.
//
//   one-shot or loop -> filters -> gain -> panner -+-> dry (or the ambience bus, which impacts dip)
//                                                  +-> reverb send, echo send
//   dry + reverb + echo -> master (volume) -> thinner -> duck -> muffle -> limiter -> soft clip -> out
//   interface sounds -> ui (volume) -> limiter: never ducked or muffled

import type * as THREE from 'three';
import { ambienceMix, chargeFromRate, CHARGE_FULL, dipDepth, EARS_UP, fearAfter, fearDecay, giantFresh, giantNearness, landMix, selectRate, shimmerMix, softClipCurve, sprinting, stepMix, surfaceAt, type Surface } from './audioMix';
import { buildWorld, WATER_LEVEL } from './world/heightmap';
import { PUSH_STILL } from './spells/pushWave';

interface ManifestEntry {
  file: string;
  duration: number;
  loop?: boolean;
  channels?: number;
}

export interface PlayOptions {
  pos?: THREE.Vector3 | null;
  /** Full-level radius of this source, in metres. */
  refDistance?: number;
  gain?: number;
  rate?: number;
  /** Random pitch spread, as a fraction (0.08 = +-8%). */
  rateVar?: number;
  delay?: number;
  /** Share sent to the reverb (0..1). */
  reverb?: number;
  /** Low-pass cutoff in Hz (muffles: under water, far away). */
  lowpass?: number;
  /** Offset into the sample, seconds. */
  offset?: number;
  /** Stop after this long, with a short fade. */
  duration?: number;
  /** High-pass cutoff in Hz. */
  highpass?: number;
  /** A resonant band: [centre Hz, Q]. Turns wind into a howl. */
  band?: [number, number];
  /** Low-shelf lift in dB under 125 Hz (weight). */
  bass?: number;
  /** Level over time: [seconds, level 0..1] points, eased between. Replaces the flat level. */
  shape?: [number, number][];
  /** Pitch glides down to rate / bend[0] over bend[1] seconds. */
  bend?: [number, number];
  /** Plays it backwards, so that it swells and ends `reverse` seconds after it starts. */
  reverse?: number;
  /** Plain left-right panning instead of HRTF: for many small far sounds at once. */
  flat?: boolean;
  /** Share sent to the echo off the far hills (0..1): only the largest sounds. */
  echo?: number;
  /** Part of the ambience: impacts make it step back for a moment. */
  ambient?: boolean;
  /** An interface sound: straight to the output, never ducked, muffled or given a room. */
  ui?: boolean;
}

export interface LoopHandle {
  setGain(g: number, time?: number): void;
  setRate(r: number, time?: number): void;
  setPos(p: THREE.Vector3): void;
  /** Layered loops: a named part's level, 0..1 (the fire in a whirlwind). */
  set?(part: string, v: number, time?: number): void;
  stop(fade?: number): void;
  readonly alive: boolean;
}

const VOLUME_KEY = 'wristcast.volume';
const MUTE_KEY = 'wristcast.muted';
const MAX_VOICES = 64;
/**
 * Almighty Push: seconds of true silence between the release and its blow. The spell
 * holds still this long after it calls `pushRelease` (its PUSH_STILL) and then lets the
 * wave leave with a flash: the two must stay equal, so the blow lands on the flash.
 */
export const PUSH_BEAT = PUSH_STILL;
const DEAD_LOOP: LoopHandle = { setGain() {}, setRate() {}, setPos() {}, stop() {}, alive: false };

/**
 * Which sound event belongs to which developer-mode slot (see src/dev/overrides.ts). A
 * custom file in a slot replaces everything that event plays; a slot volume scales it.
 */
export const SLOT_METHODS: Record<string, string> = {
  'fireball.cast': 'fireLaunch', 'fireball.impact': 'fireBurst',
  'meteor.charge': 'meteorCall', 'meteor.cast': 'meteorFall', 'meteor.impact': 'meteorImpact',
  'singularity.cast': 'singularityHum', 'singularity.impact': 'singularityCollapse',
  'tornado.cast': 'tornadoLoop',
  'vortex.charge': 'vortexHold', 'vortex.cast': 'vortexThrow', 'vortex.impact': 'vortexBurst',
  'storm.charge': 'stormCrackle', 'storm.cast': 'stormStrike',
  'sunlance.charge': 'sunlanceCharge', 'sunlance.cast': 'sunlanceBeam',
  'star.charge': 'starGather', 'star.cast': 'starThrow', 'star.impact': 'starImpact',
  'skyrend.cast': 'skyRendCall', 'skyrend.impact': 'skyRendCut',
  'sunfall.grab': 'sunfallGrab', 'sunfall.hold': 'sunfallHold',
  'sunfall.cast': 'sunfallThrow', 'sunfall.impact': 'sunfallImpact',
  'eclipse.charge': 'eclipseCharge', 'eclipse.cast': 'eclipseOpen', 'eclipse.impact': 'eclipseFall',
  'push.charge': 'pushGather', 'push.cast': 'pushRelease', 'push.impact': 'pushWave',
};

/** Slots whose sound goes on for as long as the spell does: a custom file there is looped. */
export const LOOP_SLOTS = ['singularity.cast', 'tornado.cast', 'vortex.charge', 'storm.charge', 'sunfall.hold'];

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  /** Between the master and the limiter: a gap of silence before a great blast, and the muffled ears after it. */
  private duck: GainNode | null = null;
  private muffle: BiquadFilterNode | null = null;
  /** A high-pass ahead of the duck: raised, it takes the body out of the world (the push gathering). */
  private thinner: BiquadFilterNode | null = null;
  private post: AudioNode | null = null;
  private reversed = new Map<AudioBuffer, AudioBuffer>();
  private clickBuf: AudioBuffer | null = null;
  private dry: GainNode | null = null;
  private wet: GainNode | null = null;
  /** The ambient beds go through here, so an impact can push them back for a moment. */
  private amb: GainNode | null = null;
  /** Interface sounds: after the duck and the muffle. */
  private ui: GainNode | null = null;
  /** The send into the echo off the far hills. */
  private echo: GainNode | null = null;
  /** The very last node (after the soft clip): what the player hears. */
  private out: AudioNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private manifest: Record<string, ManifestEntry> = {};
  private buffers = new Map<string, AudioBuffer>();
  private loading = new Set<string>();
  private variants = new Map<string, string[]>();
  private lastVariant = new Map<string, string>();
  private lastPlayed = new Map<string, number>();
  private voices = 0;
  private meter: AnalyserNode | null = null;
  private meterBuf = new Float32Array(512);
  /** Loudest output sample since the last takePeak() (0..1). */
  private peak = 0;
  /** How many sounds have been started. */
  played = 0;
  private base = '';
  muted = false;
  volume = 0.8;
  /** Samples decoded so far / known (for the HUD and tests). */
  loaded = 0;
  total = 0;
  private ambient: { wind: LoopHandle; howl: LoopHandle; birds: LoopHandle; water: LoopHandle; crackle: LoopHandle; rumble: LoopHandle } | null = null;
  /** 0..1: how much has just blown up nearby. Birds go quiet with it, and it fades. */
  private fear = 0;
  private fearAt = 0;
  private birdsWere = 1;
  /** Where the ambience bus rests: 1, or lower while a dark spell is over the valley. Impacts dip from here. */
  private bed = 1;
  /** Dark spells that are open now (a singularity, a storm, a taken sun), and a time until which the sky stays wrong. */
  private darkLoops = new Set<LoopHandle>();
  private darkUntil = 0;
  /** Where the giant last put a foot down, and when (seconds). */
  private giantPos: { x: number; y: number; z: number } | null = null;
  private giantAt = -99;
  private stepN = 0;
  private lastStepAt = -9;
  private earsFwd = { x: 0, z: -1 };

  // Developer mode: custom files per slot, and which slot is sounding right now.
  private custom = new Map<string, AudioBuffer>();
  private slotVolume = new Map<string, number>();
  private slot: string | null = null;
  private slotUsed = false;
  /** How many times a custom file has been started (for the tests). */
  overridePlays = 0;
  private ears: { x: number; y: number; z: number } = { x: 0, y: 0, z: 0 };

  constructor() {
    // Each spell event runs inside its slot, so one place decides custom file or default.
    const self = this as unknown as Record<string, (...a: unknown[]) => unknown>;
    for (const [slot, method] of Object.entries(SLOT_METHODS)) {
      const fn = self[method].bind(this);
      self[method] = (...a: unknown[]) => this.inSlot(slot, () => fn(...a));
    }
    try {
      const v = Number(localStorage.getItem(VOLUME_KEY));
      if (localStorage.getItem(VOLUME_KEY) !== null && v >= 0 && v <= 1) this.volume = v;
      this.muted = localStorage.getItem(MUTE_KEY) === '1';
    } catch {
      /* storage blocked: defaults */
    }
  }

  /** Call from a user gesture. Creates the audio graph and starts loading samples. */
  unlock(base = import.meta.env.BASE_URL) {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = (this.ctx = new AC());
    this.base = base;
    // master -> limiter -> out. Dry and reverb buses feed the master.
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -9;
    limiter.knee.value = 6;
    limiter.ratio.value = 14;
    limiter.attack.value = 0.002;
    limiter.release.value = 0.18;
    this.duck = ctx.createGain();
    this.muffle = ctx.createBiquadFilter();
    this.muffle.type = 'lowpass';
    this.muffle.frequency.value = 20000;
    this.muffle.Q.value = 0.5;
    this.thinner = ctx.createBiquadFilter();
    this.thinner.type = 'highpass';
    this.thinner.frequency.value = 10;
    this.thinner.Q.value = 0.5;
    // The thinner sits before the duck: a filter moved fast rings low for a moment, and a gap must stay silent.
    // Last of all a soft clip: straight until 0.8, then bent, so no peak the limiter lets through reaches full scale.
    const clip = ctx.createWaveShaper();
    clip.curve = softClipCurve();
    this.master.connect(this.thinner).connect(this.duck).connect(this.muffle).connect(limiter).connect(clip).connect(ctx.destination);
    this.post = limiter;
    this.out = clip;
    this.ui = ctx.createGain();
    this.ui.gain.value = this.muted ? 0 : this.volume;
    this.ui.connect(limiter);
    // A 40 ms click of noise: one grain of crackle.
    this.clickBuf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.04), ctx.sampleRate);
    const cd = this.clickBuf.getChannelData(0);
    for (let i = 0; i < cd.length; i++) cd[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.006));
    // A meter after the limiter: the tests read it to prove sound really comes out.
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 512;
    this.out.connect(this.meter);
    this.dry = ctx.createGain();
    this.dry.connect(this.master);
    this.amb = ctx.createGain();
    this.amb.connect(this.dry);
    // One echo for the whole valley: the largest sounds come back off the far hills (about
    // a hundred metres off, so 0.62 s there and back), darker and fainter each time.
    this.echo = ctx.createGain();
    const delay = ctx.createDelay(1.5);
    delay.delayTime.value = 0.62;
    const again = ctx.createGain();
    again.gain.value = 0.3;
    const hills = ctx.createBiquadFilter();
    hills.type = 'lowpass';
    hills.frequency.value = 1400;
    hills.Q.value = 0.5;
    this.echo.connect(delay).connect(hills).connect(again).connect(delay);
    hills.connect(this.master);
    const conv = ctx.createConvolver();
    conv.buffer = this.makeImpulse(ctx);
    this.wet = ctx.createGain();
    this.wet.gain.value = 0.55;
    this.wet.connect(conv).connect(this.master);
    const len = ctx.sampleRate * 1.5;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    void this.loadManifest();
  }

  /** An open-air space: a short diffuse wash, then two soft echoes off far hills. */
  private makeImpulse(ctx: AudioContext) {
    const sr = ctx.sampleRate;
    const len = Math.floor(sr * 2.6);
    const buf = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr;
        let env = Math.exp(-t * 3.4) * 0.9;
        for (const [at, amp] of [[0.21 + ch * 0.013, 0.5], [0.47 - ch * 0.02, 0.32], [0.83 + ch * 0.03, 0.18]]) {
          const dt = t - at;
          if (dt > 0) env += amp * Math.exp(-dt * 7);
        }
        // Air absorbs highs: the tail gets darker with time.
        const k = 0.5 * Math.exp(-t * 1.4) + 0.06;
        lp += ((Math.random() * 2 - 1) * env - lp) * k;
        d[i] = lp * 1.6;
      }
    }
    return buf;
  }

  private async loadManifest() {
    try {
      const res = await fetch(`${this.base}audio/manifest.json`);
      if (!res.ok) return;
      const json = (await res.json()) as { files: Record<string, ManifestEntry> };
      this.manifest = { ...(json.files ?? {}) };
      // Recordings that may not be passed on as files are not in the repository: a build
      // that has them lists them here (scripts/assets/sonniss.mjs). Without, plainer sound.
      try {
        const extra = await fetch(`${this.base}audio/sonniss.json`);
        if (extra.ok && (extra.headers.get('content-type') ?? '').includes('json')) Object.assign(this.manifest, ((await extra.json()) as { files: Record<string, ManifestEntry> }).files ?? {});
      } catch {
        /* none */
      }
      for (const name of Object.keys(this.manifest)) {
        const stem = name.replace(/_\d+$/, '');
        if (!this.variants.has(stem)) this.variants.set(stem, []);
        this.variants.get(stem)!.push(name);
      }
      this.total = Object.keys(this.manifest).length;
      // Everything is small; load it all in the background, a few files at a time.
      const names = Object.keys(this.manifest);
      const workers = Array.from({ length: 4 }, async () => {
        while (names.length) await this.load(names.shift()!);
      });
      await Promise.all(workers);
    } catch {
      /* no samples: the synth stand-ins still work */
    }
  }

  private async load(name: string) {
    const ctx = this.ctx;
    const e = this.manifest[name];
    if (!ctx || !e || this.buffers.has(name) || this.loading.has(name)) return;
    this.loading.add(name);
    try {
      const res = await fetch(`${this.base}audio/${e.file}`);
      if (!res.ok) return;
      const buf = await ctx.decodeAudioData(await res.arrayBuffer());
      this.buffers.set(name, buf);
      this.loaded = this.buffers.size;
      if (this.ambient === null && this.loaded === this.total) this.startAmbient();
    } catch {
      /* skip a file that will not decode */
    } finally {
      this.loading.delete(name);
    }
  }

  get ready() {
    return !!this.ctx;
  }

  /** The outermost event wins: a blast inside the meteor's impact belongs to the meteor. */
  private inSlot<T>(slot: string, run: () => T): T {
    if (this.slot) return run();
    this.slot = slot;
    this.slotUsed = false;
    try {
      return run();
    } finally {
      this.slot = null;
    }
  }

  /** The custom buffer to play now, null to skip (the slot's file is already sounding), or undefined for the default. */
  private customNow(looping: boolean): AudioBuffer | null | undefined {
    const buf = this.slot ? this.custom.get(this.slot) : undefined;
    if (!buf) return undefined;
    // In a loop slot the file belongs to the loop: the one-shots around it stay silent.
    if (this.slotUsed || LOOP_SLOTS.includes(this.slot!) !== looping) return null;
    this.slotUsed = true;
    this.overridePlays++;
    return buf;
  }

  private volumeNow() {
    return this.slot ? this.slotVolume.get(this.slot) ?? 1 : 1;
  }

  /** Decodes a sound file (mp3, wav, m4a, ogg). Rejects when the browser cannot read it. */
  async decode(bytes: ArrayBuffer): Promise<AudioBuffer> {
    const ctx = this.ctx ?? new OfflineAudioContext(1, 1, 44100);
    // decodeAudioData detaches its input: hand it a copy, the caller keeps the bytes to store.
    return ctx.decodeAudioData(bytes.slice(0));
  }

  /** Puts a custom sound in a slot, or (null) takes it out again. */
  setOverride(slot: string, buf: AudioBuffer | null) {
    if (buf) this.custom.set(slot, buf);
    else this.custom.delete(slot);
  }

  setSlotVolume(slot: string, v: number) {
    if (v === 1) this.slotVolume.delete(slot);
    else this.slotVolume.set(slot, Math.min(2, Math.max(0, v)));
  }

  hasOverride(slot: string) {
    return this.custom.has(slot);
  }

  /** Plays a slot as the game would (custom file or default), for the preview button. */
  preview(slot: string) {
    const method = SLOT_METHODS[slot];
    if (!method || !this.ctx) return false;
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    const before = this.played;
    const at = { ...this.ears } as unknown as THREE.Vector3;
    const out = (this as unknown as Record<string, (...a: unknown[]) => unknown>)[method](at, 2);
    if (slot === 'storm.cast') this.stormContact(at, 0.14);
    // Loops and held sounds are let go after a moment.
    if (out && typeof out === 'object' && 'stop' in out) setTimeout(() => (out as LoopHandle).stop(0.3), 2600);
    else if (typeof out === 'function') setTimeout(() => (out as (f?: number) => void)(0.3), 4500);
    return this.played > before || !!(out && typeof out === 'object' && 'alive' in out && out.alive);
  }

  setMuted(m: boolean) {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.03);
    if (this.ui && this.ctx) this.ui.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.03);
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    try {
      localStorage.setItem(VOLUME_KEY, String(this.volume));
    } catch {
      /* ignore */
    }
    if (this.master && this.ctx && !this.muted) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    if (this.ui && this.ctx && !this.muted) this.ui.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
  }

  takePeak() {
    const p = this.peak;
    this.peak = 0;
    return p;
  }

  /** Where the player's ears are. Call every frame. */
  setListener(pos: THREE.Vector3, fwd: THREE.Vector3) {
    const ctx = this.ctx;
    if (!ctx) return;
    if (this.meter) {
      this.meter.getFloatTimeDomainData(this.meterBuf);
      for (let i = 0; i < this.meterBuf.length; i += 4) this.peak = Math.max(this.peak, Math.abs(this.meterBuf[i]));
    }
    this.ears = { x: pos.x, y: pos.y, z: pos.z };
    const flat = Math.hypot(fwd.x, fwd.z);
    if (flat > 1e-3) this.earsFwd = { x: fwd.x / flat, z: fwd.z / flat };
    const l = ctx.listener;
    if (l.positionX) {
      const t = ctx.currentTime;
      l.positionX.setTargetAtTime(pos.x, t, 0.02);
      l.positionY.setTargetAtTime(pos.y, t, 0.02);
      l.positionZ.setTargetAtTime(pos.z, t, 0.02);
      l.forwardX.setTargetAtTime(fwd.x, t, 0.02);
      l.forwardY.setTargetAtTime(fwd.y, t, 0.02);
      l.forwardZ.setTargetAtTime(fwd.z, t, 0.02);
      l.upX.value = 0;
      l.upY.value = 1;
      l.upZ.value = 0;
    } else {
      l.setPosition(pos.x, pos.y, pos.z);
      l.setOrientation(fwd.x, fwd.y, fwd.z, 0, 1, 0);
    }
  }

  private pick(stem: string): AudioBuffer | null {
    // A full file name (with its number) asks for that take.
    if (/_\d+$/.test(stem) && this.buffers.has(stem)) return this.buffers.get(stem)!;
    const list = this.variants.get(stem);
    if (!list) return this.buffers.get(stem) ?? null;
    const ready = list.filter((n) => this.buffers.has(n));
    if (!ready.length) return null;
    // Not the same take twice in a row.
    const last = this.lastVariant.get(stem);
    const pool = ready.length > 1 ? ready.filter((n) => n !== last) : ready;
    const name = pool[Math.floor(Math.random() * pool.length)];
    this.lastVariant.set(stem, name);
    return this.buffers.get(name)!;
  }

  private panner(pos: THREE.Vector3, refDistance = 7, flat = false) {
    const p = this.ctx!.createPanner();
    p.panningModel = flat ? 'equalpower' : 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDistance;
    p.maxDistance = 400;
    p.rolloffFactor = 1.15;
    p.positionX.value = pos.x;
    p.positionY.value = pos.y;
    p.positionZ.value = pos.z;
    return p;
  }

  /** Plays one sample (a random take of `name`). Returns false when it is not available. */
  play(name: string, o: PlayOptions = {}): boolean {
    try {
      return this.start(name, o);
    } catch (e) {
      // Sound must never break the game.
      console.warn('sound failed', name, e);
      return false;
    }
  }

  private start(name: string, o: PlayOptions): boolean {
    const ctx = this.ctx;
    if (!ctx || !this.dry || !this.wet || ctx.state !== 'running') return false;
    const own = this.customNow(false);
    if (own === null) return true;
    // A custom file plays whole, as recorded: no pitch change, no trimming, no muffling.
    if (own) o = { pos: o.pos, refDistance: o.refDistance, reverb: o.reverb, gain: 0.85, rate: 1, rateVar: 0 };
    let buf = own ?? this.pick(name);
    if (!buf) return false;
    if (this.voices >= MAX_VOICES) return true;
    const t = ctx.currentTime + (o.delay ?? 0);
    const src = ctx.createBufferSource();
    const rate = (o.rate ?? 1) * (1 + (Math.random() * 2 - 1) * (o.rateVar ?? 0.06));
    if (o.reverse) {
      buf = this.backwards(buf);
      // Start late enough into the reversed take that its end (the recording's attack) lands on time.
      o = { ...o, offset: Math.max(0, buf.duration - o.reverse * rate) };
    }
    src.buffer = buf;
    src.playbackRate.value = rate;
    if (o.bend) {
      src.playbackRate.setValueAtTime(rate, t);
      src.playbackRate.exponentialRampToValueAtTime(rate / o.bend[0], t + o.bend[1]);
    }
    const g = ctx.createGain();
    const level = (o.gain ?? 1) * (own ? 1 : 0.88 + Math.random() * 0.24) * this.volumeNow();
    g.gain.value = level;
    if (o.shape) {
      g.gain.setValueAtTime(Math.max(1e-4, o.shape[0][1] * level), t);
      for (let i = 1; i < o.shape.length; i++) g.gain.exponentialRampToValueAtTime(Math.max(1e-4, o.shape[i][1] * level), t + o.shape[i][0]);
    }
    let node: AudioNode = this.filtered(src, o);
    node = node.connect(g);
    if (o.pos) node = node.connect(this.panner(o.pos, o.refDistance, o.flat));
    node.connect(o.ui && this.ui ? this.ui : o.ambient && this.amb ? this.amb : this.dry);
    const send = o.ui ? 0 : o.reverb ?? 0.25;
    if (send > 0) {
      const s = ctx.createGain();
      s.gain.value = send;
      node.connect(s).connect(this.wet);
    }
    if (o.echo && this.echo && !o.ui) {
      const e = ctx.createGain();
      e.gain.value = o.echo;
      node.connect(e).connect(this.echo);
    }
    this.voices++;
    this.played++;
    src.onended = () => this.voices--;
    this.lastStop = (fade = 0.15) => {
      try {
        const now = ctx.currentTime;
        g.gain.cancelScheduledValues(now);
        g.gain.setTargetAtTime(0, now, Math.max(0.01, fade / 3));
        src.stop(now + fade + 0.05);
      } catch {
        /* already ended */
      }
    };
    src.start(t, Math.min(o.offset ?? 0, Math.max(0, buf.duration - 0.1)));
    if (o.shape) src.stop(t + o.shape[o.shape.length - 1][0] + 0.05);
    if (o.duration) {
      g.gain.setValueAtTime(level, t + o.duration);
      g.gain.linearRampToValueAtTime(0, t + o.duration + 0.15);
      src.stop(t + o.duration + 0.2);
    }
    return true;
  }

  /** The filters a play or loop asked for, in a row after `node`. */
  private filtered(node: AudioNode, o: PlayOptions): AudioNode {
    const ctx = this.ctx!;
    const add = (type: BiquadFilterType, f: number, q = 0.5, gain = 0) => {
      const b = ctx.createBiquadFilter();
      b.type = type;
      b.frequency.value = f;
      b.Q.value = q;
      b.gain.value = gain;
      node = node.connect(b);
    };
    if (o.lowpass) add('lowpass', o.lowpass, 0.7);
    if (o.highpass) add('highpass', o.highpass);
    if (o.band) add('bandpass', o.band[0], o.band[1]);
    if (o.bass) add('lowshelf', 125, 0.5, o.bass);
    return node;
  }

  private backwards(buf: AudioBuffer): AudioBuffer {
    let r = this.reversed.get(buf);
    if (!r) {
      r = this.ctx!.createBuffer(buf.numberOfChannels, buf.length, buf.sampleRate);
      for (let c = 0; c < buf.numberOfChannels; c++) r.getChannelData(c).set(Float32Array.from(buf.getChannelData(c)).reverse());
      this.reversed.set(buf, r);
    }
    return r;
  }

  /** True when a recording (by its stem) is loaded. */
  private has(name: string) {
    return this.buffers.has(name);
  }

  /** `seconds` of silence over everything, then sound comes back at once: the held breath before a great blast. */
  private gap(seconds: number) {
    if (!this.ctx || !this.duck || (this.slot && this.custom.has(this.slot))) return;
    const t = this.ctx.currentTime;
    const g = this.duck.gain;
    g.cancelScheduledValues(t);
    // From where the level is now: a world already thinned must not jump back up first.
    g.setValueAtTime(Math.max(0, Math.min(1, g.value)), t);
    g.linearRampToValueAtTime(0, t + 0.006);
    g.setValueAtTime(0, t + seconds - 0.004);
    g.linearRampToValueAtTime(1, t + seconds);
    this.gapEnds = t + seconds;
  }

  /** When the gap now running ends (audio clock). It comes back to full level by itself. */
  private gapEnds = 0;
  private thinOff: ((fade?: number) => void) | null = null;

  /**
   * The world thins: in the last third of `seconds` everything loses its body and sinks
   * to `floor`, and stays there. Returns what puts it back. It also comes back by
   * itself ten seconds later, so a spell that never lets go cannot leave the game quiet.
   */
  private thin(seconds: number, floor = 0.12): (fade?: number) => void {
    const ctx = this.ctx;
    if (!ctx || !this.duck || !this.thinner || ctx.state !== 'running' || (this.slot && this.custom.has(this.slot))) return () => {};
    this.thinOff?.(0.02);
    const t = ctx.currentTime;
    const g = this.duck.gain, f = this.thinner.frequency;
    g.cancelScheduledValues(t);
    g.setValueAtTime(Math.max(floor, Math.min(1, g.value)), t);
    g.linearRampToValueAtTime(1, t + 0.05);
    g.setValueAtTime(1, t + seconds * 0.66);
    g.exponentialRampToValueAtTime(floor, t + seconds);
    g.setValueAtTime(floor, t + seconds + 9);
    g.linearRampToValueAtTime(1, t + seconds + 10);
    f.cancelScheduledValues(t);
    f.setValueAtTime(10, t);
    f.setValueAtTime(10, t + seconds * 0.66);
    f.exponentialRampToValueAtTime(520, t + seconds);
    f.setValueAtTime(520, t + seconds + 9);
    f.exponentialRampToValueAtTime(10, t + seconds + 10);
    let done = false;
    const off = (fade = 0.12) => {
      if (done) return;
      done = true;
      if (this.thinOff === off) this.thinOff = null;
      const now = ctx.currentTime;
      f.cancelScheduledValues(now);
      f.setTargetAtTime(10, now, Math.max(0.05, fade / 3));
      // A gap that is running ends at full level by itself: leave it its silence.
      if (now < this.gapEnds) return;
      g.cancelScheduledValues(now);
      g.setTargetAtTime(1, now, Math.max(0.005, fade / 3));
    };
    this.thinOff = off;
    return off;
  }

  /** Ears stunned: everything is muffled to `hz` after `delay`, held, then clears over `back` seconds. */
  private deafen(hz: number, delay: number, hold: number, back: number) {
    if (!this.ctx || !this.muffle || (this.slot && this.custom.has(this.slot))) return;
    const now = this.ctx.currentTime;
    // A negative delay means the ears are muffled already (a singularity was open): stay down.
    const t = delay < 0 ? now - 0.3 : now + delay;
    const f = this.muffle.frequency;
    f.cancelScheduledValues(now);
    f.setValueAtTime(Math.max(300, Math.min(20000, f.value)), now);
    if (delay >= 0) f.setValueAtTime(20000, t + 0.08);
    f.exponentialRampToValueAtTime(Math.max(300, hz), t + 0.4);
    f.setValueAtTime(Math.max(300, hz), t + 0.4 + hold);
    f.exponentialRampToValueAtTime(20000, t + 0.4 + hold + back);
  }

  /** The muffle follows `points` ([seconds from now, Hz]) and ends open: ears dulled in stages. */
  private dull(points: [number, number][]) {
    if (!this.ctx || !this.muffle || this.ctx.state !== 'running' || (this.slot && this.custom.has(this.slot))) return;
    const now = this.ctx.currentTime;
    const f = this.muffle.frequency;
    f.cancelScheduledValues(now);
    f.setValueAtTime(Math.max(300, Math.min(20000, f.value)), now);
    for (const [at, hz] of points) f.exponentialRampToValueAtTime(Math.max(300, Math.min(20000, hz)), now + at);
  }

  /** Eases the muffle toward `hz` (20000 = open): held while a singularity is open. */
  private muffleTo(hz: number, time = 0.3) {
    if (!this.ctx || !this.muffle) return;
    const f = this.muffle.frequency;
    f.cancelScheduledValues(this.ctx.currentTime);
    f.setTargetAtTime(hz, this.ctx.currentTime, time);
  }

  /** Puts the master chain back as it was (R, respawn). */
  calm() {
    this.sunHum.stop(0.06);
    for (const stop of this.spellTails.values()) stop(0.06);
    this.spellTails.clear();
    this.thinOff = null;
    this.gathering = false;
    this.gapEnds = 0;
    this.pushLands = 0;
    this.fear = 0;
    this.darkUntil = 0;
    this.darkLoops.clear();
    this.giantAt = -99;
    if (!this.ctx || !this.duck || !this.muffle) return;
    const t = this.ctx.currentTime;
    this.thinner?.frequency.cancelScheduledValues(t);
    this.thinner?.frequency.setTargetAtTime(10, t, 0.02);
    this.bed = 1;
    this.amb?.gain.cancelScheduledValues(t);
    this.amb?.gain.setTargetAtTime(1, t, 0.05);
    this.duck.gain.cancelScheduledValues(t);
    this.duck.gain.setTargetAtTime(1, t, 0.02);
    this.muffle.frequency.cancelScheduledValues(t);
    this.muffle.frequency.setTargetAtTime(20000, t, 0.1);
  }

  private lastStop: ((fade?: number) => void) | null = null;
  /** Plays one sample and returns a function that fades it out early (a charge that is dropped). */
  playStop(name: string, o: PlayOptions = {}): (fade?: number) => void {
    this.lastStop = null;
    if (!this.play(name, o)) return () => {};
    return this.lastStop ?? (() => {});
  }

  /** Same as play, but at most once per `minGap` seconds for this key (floods of small events). */
  private throttled(key: string, minGap: number, name: string, o: PlayOptions = {}) {
    const now = performance.now() / 1000;
    if (now - (this.lastPlayed.get(key) ?? -9) < minGap) return false;
    this.lastPlayed.set(key, now);
    return this.play(name, o);
  }

  /** Starts a looping sample. Two overlapping, cross-faded copies hide the loop point. */
  loop(name: string, o: PlayOptions = {}): LoopHandle {
    const ctx = this.ctx;
    const own = ctx ? this.customNow(true) : undefined;
    if (own === null) return DEAD_LOOP;
    if (own) o = { pos: o.pos, refDistance: o.refDistance, reverb: o.reverb, gain: 0.8, rate: 1 };
    const buf = own ?? (ctx ? this.pick(name) : null);
    if (!ctx || !buf || !this.dry || !this.wet) return DEAD_LOOP;
    const vol = this.volumeNow();
    const out = ctx.createGain();
    out.gain.value = 0;
    out.gain.setTargetAtTime((o.gain ?? 1) * vol, ctx.currentTime, 0.15);
    let pan: PannerNode | null = null;
    let node: AudioNode = own ? out : this.filtered(out, o);
    if (o.pos) node = node.connect((pan = this.panner(o.pos, o.refDistance)));
    node.connect(o.ambient && this.amb ? this.amb : this.dry);
    if ((o.reverb ?? 0.15) > 0) {
      const s = ctx.createGain();
      s.gain.value = o.reverb ?? 0.15;
      node.connect(s).connect(this.wet);
    }
    const sources: AudioBufferSourceNode[] = [];
    const fade = Math.min(1.2, buf.duration * 0.25);
    const period = buf.duration - fade;
    let alive = true;
    let rate = o.rate ?? 1;
    let nextAt = ctx.currentTime;
    const schedule = () => {
      if (!alive) return;
      // Keep two copies queued ahead.
      while (nextAt < ctx.currentTime + period / rate + 0.5) {
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.playbackRate.value = rate;
        const g = ctx.createGain();
        const dur = buf.duration / rate, f = fade / rate;
        g.gain.setValueAtTime(0, nextAt);
        g.gain.linearRampToValueAtTime(1, nextAt + f);
        g.gain.setValueAtTime(1, nextAt + dur - f);
        g.gain.linearRampToValueAtTime(0, nextAt + dur);
        src.connect(g).connect(out);
        src.start(nextAt);
        src.stop(nextAt + dur + 0.05);
        sources.push(src);
        src.onended = () => sources.splice(sources.indexOf(src), 1);
        nextAt += period / rate;
      }
    };
    schedule();
    const timer = window.setInterval(schedule, 400);
    return {
      get alive() {
        return alive;
      },
      setGain: (g, time = 0.1) => out.gain.setTargetAtTime(g * vol, ctx.currentTime, time),
      setRate: (r, time = 0.1) => {
        rate = r;
        for (const s of sources) s.playbackRate.setTargetAtTime(r, ctx.currentTime, time);
      },
      setPos: (p) => {
        if (!pan) return;
        pan.positionX.setTargetAtTime(p.x, ctx.currentTime, 0.05);
        pan.positionY.setTargetAtTime(p.y, ctx.currentTime, 0.05);
        pan.positionZ.setTargetAtTime(p.z, ctx.currentTime, 0.05);
      },
      stop: (f = 0.4) => {
        if (!alive) return;
        alive = false;
        window.clearInterval(timer);
        out.gain.cancelScheduledValues(ctx.currentTime);
        out.gain.setTargetAtTime(0, ctx.currentTime, f / 3);
        window.setTimeout(() => {
          for (const s of [...sources]) {
            try {
              s.stop();
            } catch {
              /* already stopped */
            }
          }
          out.disconnect();
        }, f * 1000 + 200);
      },
    };
  }

  // ------------------------------------------------------------------ ambience

  private startAmbient() {
    const bed = { ambient: true };
    this.ambient = {
      wind: this.loop('amb_wind_loop', { ...bed, gain: 0.3, reverb: 0 }),
      // The wind's voice on a hilltop and at a run: the same kind of wind, howling.
      howl: this.loop('wind_howl_loop', { ...bed, gain: 0, highpass: 220, reverb: 0.1 }),
      birds: this.loop('amb_birds_loop', { ...bed, gain: 0.16, reverb: 0.1 }),
      water: this.loop('amb_water_loop', { ...bed, gain: 0, reverb: 0.05 }),
      crackle: this.loop('fire_crackle_loop', { ...bed, gain: 0, reverb: 0.1 }),
      // The giant in the ground. Not part of the bed: a blast does not push it back.
      rumble: this.loop(this.has('sn_quake') ? 'sn_quake' : 'drone_low', { gain: 0, rate: 0.6, lowpass: 150, reverb: 0 }),
    };
  }

  /**
   * `water` 0..1: how close the river or lake is. `height` lifts the wind on hilltops.
   * `burning` 0..1: how hot the grass under the player is (crackle of a grass fire).
   * What the engine knows by itself is added: blasts nearby silence the birds for a while,
   * dark spells keep them away, and the ground rumbles as the giant comes near.
   */
  setAmbience(water: number, speed: number, height: number, burning = 0) {
    const now = performance.now() / 1000;
    this.fear = fearDecay(this.fear, now - this.fearAt);
    this.fearAt = now;
    const a = this.ambient;
    if (!a) return;
    const g = this.giantPos;
    const giant = g ? giantNearness(Math.hypot(g.x - this.ears.x, g.y - this.ears.y, g.z - this.ears.z)) * giantFresh(now - this.giantAt) : 0;
    const m = ambienceMix({ water, speed, height, burning, fear: this.fear, dark: this.dark(), giant });
    a.crackle.setGain(m.crackle, 0.4);
    a.water.setGain(m.water, 0.3);
    a.wind.setGain(m.wind, 0.5);
    a.wind.setRate(m.windRate, 0.8);
    a.howl.setGain(m.howl, 0.8);
    // Birds stop at once and take their time to come back.
    a.birds.setGain(m.birds, m.birds < this.birdsWere ? 0.25 : 2.5);
    this.birdsWere = m.birds;
    a.rumble.setGain(m.rumble, 0.6);
    // Written only when it changes, so a dip that is running is left to finish.
    if (m.bed !== this.bed && this.ctx && this.amb) {
      this.bed = m.bed;
      this.amb.gain.cancelScheduledValues(this.ctx.currentTime);
      this.amb.gain.setTargetAtTime(m.bed, this.ctx.currentTime, 0.6);
    }
  }

  /** 1 while a dark spell is open or the sky is still wrong after one, else 0. */
  private dark() {
    for (const l of this.darkLoops) if (!l.alive) this.darkLoops.delete(l);
    return this.darkLoops.size > 0 || performance.now() / 1000 < this.darkUntil ? 1 : 0;
  }

  /** A spell that darkens the valley: while this loop lives, or for `seconds`. */
  private darken<T extends LoopHandle | number>(what: T): T {
    if (typeof what === 'number') this.darkUntil = Math.max(this.darkUntil, performance.now() / 1000 + what);
    else if (what.alive) this.darkLoops.add(what);
    return what;
  }

  /**
   * Something blew up, `size` big (1 = a fireball, 2 and more = a meteor): the ambience
   * steps back to make room for it and the birds go quiet, more so when it was close.
   */
  private scare(size: number, pos?: THREE.Vector3 | null, delay = 0) {
    const near = this.near(pos), now = performance.now() / 1000;
    this.fear = fearAfter(fearDecay(this.fear, now - this.fearAt), size, near);
    this.fearAt = now;
    const depth = dipDepth(size, near);
    if (!this.ctx || !this.amb || depth < 0.03) return;
    const t = this.ctx.currentTime + delay;
    const g = this.amb.gain;
    g.cancelScheduledValues(t);
    g.setTargetAtTime((1 - depth) * this.bed, t, 0.015);
    g.setTargetAtTime(this.bed, t + 0.25 + 0.2 * size, 0.5);
  }

  /**
   * The valley answers a great blast `at` seconds from now: it is heard once more from far
   * off, and then twice from the hills, each time slower and darker.
   */
  private answer(pos: THREE.Vector3, at: number, refDistance = 60, gain = 1) {
    const sn = this.has('sn_far');
    const o = { pos, refDistance, rateVar: 0.03 };
    this.play(sn ? 'sn_far' : 'explosion_big', { ...o, delay: at + 0.6, gain: 0.5 * gain, rate: sn ? 0.8 : 0.5, lowpass: 1500, reverb: 0.2, echo: 0.6, shape: [[0, 1], [3, 0.4], [6, 0.01]] });
    this.play(sn ? 'sn_boom' : 'explosion_big', { ...o, delay: at + 2.2, gain: 0.55 * gain, rate: 0.55, lowpass: 900, reverb: 0.5, echo: 0.3 });
    this.play(sn ? 'sn_dark' : 'explosion', { ...o, delay: at + 3.3, gain: 0.45 * gain, rate: 0.55, lowpass: 600, reverb: 0.5, echo: 0.2 });
  }

  // ------------------------------------------------------------------ synthesized stand-ins

  private noise(dur: number, filter: BiquadFilterType, f0: number, f1: number, gain: number, q = 1, attack = 0.005, delay = 0, wet = true) {
    if (!this.ctx || !this.dry || !this.noiseBuf) return;
    if (this.slot && this.custom.has(this.slot)) return;
    gain *= this.volumeNow();
    if (gain <= 0) return;
    const t = this.ctx.currentTime + delay;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const f = this.ctx.createBiquadFilter();
    f.type = filter;
    f.Q.value = q;
    f.frequency.setValueAtTime(f0, t);
    f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.dry);
    if (this.wet && wet) g.connect(this.wet);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  /** A spray of crackle: `count` grains of noise scattered over `span` seconds, thickest at the start. */
  private grains(count: number, span: number, gain: number, delay = 0, lo = 900, hi = 3200) {
    const ctx = this.ctx;
    if (!ctx || !this.dry || !this.clickBuf || ctx.state !== 'running') return;
    if (this.slot && this.custom.has(this.slot)) return;
    gain *= this.volumeNow();
    for (let i = 0; i < count; i++) {
      const src = ctx.createBufferSource();
      src.buffer = this.clickBuf;
      src.playbackRate.value = 0.4 + Math.random() * 1.1;
      const f = ctx.createBiquadFilter();
      f.type = 'bandpass';
      f.frequency.value = lo + Math.random() * (hi - lo);
      f.Q.value = 1.5;
      const g = ctx.createGain();
      g.gain.value = gain * (0.3 + 0.7 * Math.random());
      src.connect(f).connect(g).connect(this.dry);
      src.start(ctx.currentTime + delay + span * Math.pow(Math.random(), 1.5));
    }
  }

  /**
   * Oscillators through one low-pass, as a held sound: a drone under a spell. `rise` > 0
   * sweeps it up over that many seconds (pitch by `cents`, filter to `toHz`, level from
   * near nothing) and then cuts it; without, it holds until stopped.
   */
  private drone(voices: [OscillatorType, number, number][], lowpass: number, gain: number, rise = 0, cents = 0, toHz = lowpass): { setGain(g: number, time?: number): void; setDetune(c: number, time?: number): void; stop(fade?: number): void } {
    const none = { setGain() {}, setDetune() {}, stop() {} };
    const ctx = this.ctx;
    if (!ctx || !this.dry || ctx.state !== 'running') return none;
    if (this.slot && this.custom.has(this.slot)) return none;
    gain *= this.volumeNow();
    const t = ctx.currentTime;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lowpass;
    f.Q.value = 1.6;
    const out = ctx.createGain();
    const oscs = voices.map(([type, hz, level]) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = hz;
      const g = ctx.createGain();
      g.gain.value = level;
      o.connect(g).connect(f);
      o.start(t);
      return o;
    });
    // The cut at the end of a rise has a gain of its own. On `out` it would sit beside the
    // curve, and the browser moves a curve that starts in the past (a slow frame) to now:
    // the cut then lands inside the curve and the browser throws.
    const end = ctx.createGain();
    f.connect(out).connect(end).connect(this.dry);
    if (this.wet) {
      const send = ctx.createGain();
      send.gain.value = 0.25;
      end.connect(send).connect(this.wet);
    }
    let done = false;
    const stop = (fade = 0.3) => {
      if (done) return;
      done = true;
      const now = ctx.currentTime;
      out.gain.cancelScheduledValues(now);
      out.gain.setTargetAtTime(0, now, Math.max(0.004, fade / 3));
      for (const o of oscs) o.stop(now + fade + 0.1);
    };
    if (rise > 0) {
      // Slow at first, then steep: the last third carries most of the climb.
      const steps = 24;
      const curve = (pow: number, a: number, b: number) => Float32Array.from({ length: steps }, (_, i) => a + (b - a) * Math.pow(i / (steps - 1), pow));
      out.gain.setValueCurveAtTime(curve(1.8, gain * 0.06, gain), t, rise);
      f.frequency.setValueCurveAtTime(curve(2, lowpass, toHz), t, rise);
      for (const o of oscs) o.detune.setValueCurveAtTime(curve(1.6, 0, cents), t, rise);
      end.gain.setTargetAtTime(0, t + rise + 0.01, 0.012);
      for (const o of oscs) o.stop(t + rise + 0.2);
      done = true;
    } else {
      out.gain.value = 0;
      out.gain.setTargetAtTime(gain, t, 0.2);
    }
    return {
      setGain: (g, time = 0.1) => !done && out.gain.setTargetAtTime(g * gain, ctx.currentTime, time),
      setDetune: (c, time = 0.1) => {
        if (!done) for (const o of oscs) o.detune.setTargetAtTime(c, ctx.currentTime, time);
      },
      stop,
    };
  }

  /** How near a place is to the ears, 0 (far) to 1 (right here). */
  private near(pos?: THREE.Vector3 | null) {
    return Math.min(1, this.dist(pos, 7) * 2.4);
  }

  /** Several loops and drones moved and stopped as one. `parts` are layers whose level is set by name. */
  private layers(loops: LoopHandle[], gains: number[], rates: number[], drones: { setGain(g: number, time?: number): void; setDetune(c: number, time?: number): void; stop(fade?: number): void }[], parts: Record<string, [LoopHandle, number][]> = {}, onStop?: () => void): LoopHandle {
    let alive = true;
    return {
      get alive() {
        return alive;
      },
      setGain: (g, t) => {
        loops.forEach((l, i) => l.setGain(gains[i] * g, t));
        for (const d of drones) d.setGain(g, t);
      },
      setRate: (r, t) => {
        loops.forEach((l, i) => l.setRate(rates[i] * r, t));
        for (const d of drones) d.setDetune(1200 * Math.log2(Math.max(0.05, r)), t);
      },
      setPos: (p) => {
        for (const l of loops) l.setPos(p);
        for (const list of Object.values(parts)) for (const [l] of list) l.setPos(p);
      },
      set: (part, v, t) => {
        for (const [l, g] of parts[part] ?? []) l.setGain(g * v, t);
      },
      stop: (f) => {
        if (!alive) return;
        alive = false;
        for (const l of loops) l.stop(f);
        for (const list of Object.values(parts)) for (const [l] of list) l.stop(f);
        for (const d of drones) d.stop(f);
        onStop?.();
      },
    };
  }

  /** A sine sweep: used for sub-bass weight under impacts, which small samples lack. */
  private tone(type: OscillatorType, f0: number, f1: number, dur: number, gain: number, delay = 0) {
    if (!this.ctx || !this.dry || this.ctx.state !== 'running') return;
    // The synthesized layers belong to the default sound: silent under a custom file.
    if (this.slot && this.custom.has(this.slot)) return;
    gain *= this.volumeNow();
    if (gain <= 0) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.dry);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private dist(pos?: THREE.Vector3 | null, ref = 7) {
    // Sub-bass layers are not panned; scale them by distance instead (`ref`: their full-level radius, as a panner's).
    if (!pos || !this.ctx) return 1;
    const l = this.ctx.listener;
    const lx = l.positionX ? l.positionX.value : 0, ly = l.positionY ? l.positionY.value : 0, lz = l.positionZ ? l.positionZ.value : 0;
    const d = Math.hypot(pos.x - lx, pos.y - ly, pos.z - lz);
    return ref / (ref + 1.15 * Math.max(0, d - ref));
  }

  // ------------------------------------------------------------------ UI and casting

  /** A short tone straight to the output: the voice of the interface. */
  private blip(type: OscillatorType, f0: number, f1: number, dur: number, gain: number, delay = 0) {
    const ctx = this.ctx;
    if (!ctx || !this.ui || ctx.state !== 'running' || gain <= 0) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.004);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.ui);
    o.start(t);
    o.stop(t + dur + 0.03);
    this.played++;
  }

  /**
   * A spell is picked: a tick, with a note of its own when the game says which place in
   * the bar it has (`index`, from 0), and a breath of air after it.
   */
  select(index?: number) {
    const rate = selectRate(index);
    if (!this.play('ui_select', { ui: true, gain: 0.42, rate, rateVar: index === undefined ? 0.05 : 0 })) this.blip('sine', 660 * rate, 990 * rate, 0.12, 0.06);
    this.blip('triangle', 1320 * rate, 1300 * rate, 0.09, 0.022, 0.012);
    this.noise(0.22, 'highpass', 5200, 7400, 0.012, 0.5, 0.05, 0.02);
  }

  /** The pointer moves onto something that can be pressed: barely there. */
  uiHover() {
    const now = performance.now() / 1000;
    if (now - (this.lastPlayed.get('uiHover') ?? -9) < 0.05) return;
    this.lastPlayed.set('uiHover', now);
    this.blip('sine', 2100, 1750, 0.04, 0.035);
  }

  /** A button is pressed. */
  uiClick() {
    this.play('ui_select', { ui: true, gain: 0.3, rate: 1.35, rateVar: 0.03 });
    this.blip('triangle', 700, 470, 0.05, 0.045);
  }

  /** A spell landed on the giant: a dry tick. A kill is lower, with two notes falling after it. */
  hitConfirm(lethal = false) {
    if (!lethal) {
      if (!this.throttled('hitConfirm', 0.08, 'hit_3', { ui: true, gain: 0.22, rate: 1.9, highpass: 700, rateVar: 0.06 })) return;
      this.blip('sine', 1500, 1150, 0.05, 0.05);
      return;
    }
    this.play('hit_1', { ui: true, gain: 0.3, rate: 1.1, rateVar: 0.03 });
    this.play('rune_chime_2', { ui: true, gain: 0.14, rate: 0.75, rateVar: 0 });
    this.blip('triangle', 880, 880, 0.1, 0.05);
    this.blip('triangle', 587.3, 587.3, 0.2, 0.05, 0.09);
    this.blip('sine', 110, 55, 0.25, 0.09);
  }

  /** A spell that was resting can be cast again: two soft notes going up. */
  cooldownReady() {
    this.play('rune_chime_2', { ui: true, gain: 0.09, rate: 1.5, rateVar: 0 });
    this.blip('sine', 784, 784, 0.08, 0.05);
    this.blip('sine', 1174.7, 1174.7, 0.14, 0.05, 0.065);
  }

  /** Puts out the plain charge hum that is playing, if any (see chargeLoop). */
  private chargeHush: (() => void) | null = null;
  /** True while Almighty Push gathers: a plain charge hum started in that time is put out as well. */
  private gathering = false;

  /** The charge is full: a small bell, once. */
  chargeFull() {
    this.play('rune_chime_2', { gain: 0.2, rate: 1.5, rateVar: 0.01, reverb: 0.5 });
    this.tone('sine', 1318.5, 1318.5, 0.3, 0.035);
    this.tone('sine', 1975.5, 1975.5, 0.22, 0.02, 0.03);
  }

  /**
   * The hum of a charging spell. The game sets its rate from the charge (0.75 + 0.9 x
   * charge): the hum climbs with it, a shimmer above it opens and rises an octave, and a
   * small bell says when the charge is full.
   */
  chargeLoop(): LoopHandle {
    this.chargeHush = null;
    const hum = this.loop('magic_charge', { gain: 0.5, reverb: 0.3 });
    if (!hum.alive) return hum;
    // Pairs of sines a few hertz apart, so that it beats.
    const shimmer = this.drone([['sine', 880, 0.5], ['sine', 886, 0.5], ['sine', 1320, 0.32], ['sine', 1327, 0.32], ['triangle', 2640, 0.08]], 7000, 0.04);
    shimmer.setGain(shimmerMix(0).gain, 0.05);
    let full = false, hushed = false;
    // A spell with a charge sound of its own (Almighty Push) puts this one out.
    this.chargeHush = () => {
      hushed = true;
      hum.setGain(0, 0.05);
      shimmer.setGain(0, 0.05);
    };
    // The game may start this hum before or after the spell starts its gather.
    if (this.gathering) this.chargeHush();
    return {
      get alive() {
        return hum.alive;
      },
      setGain: (g, t) => !hushed && hum.setGain(g, t),
      setRate: (r, t) => {
        hum.setRate(r, t);
        if (hushed) return;
        const charge = chargeFromRate(r), m = shimmerMix(charge);
        shimmer.setGain(m.gain, 0.08);
        shimmer.setDetune(m.cents, 0.08);
        if (charge >= CHARGE_FULL && !full) {
          full = true;
          this.chargeFull();
        }
      },
      setPos: () => {},
      stop: (f) => {
        hum.stop(f);
        shimmer.stop(f ?? 0.15);
      },
    };
  }

  crack(size = 1, pos?: THREE.Vector3 | null) {
    const k = Math.min(2, size);
    this.scare(0.4 * k, pos);
    const ok = this.play('rock_hit', { pos, gain: 0.6 + k * 0.25, rateVar: 0.15 });
    this.play('stone_crumble', { pos, gain: 0.45 + k * 0.3, delay: 0.05, rate: 1.05 - k * 0.1, reverb: 0.35 });
    if (k > 0.8) this.play('debris_rattle', { pos, gain: 0.3 + k * 0.2, delay: 0.25 });
    this.tone('sine', 110, 45, 0.4, 0.22 * Math.min(1, k) * this.dist(pos));
    if (!ok) this.noise(0.35 + k * 0.2, 'lowpass', 1800, 120, 0.4, 0.8);
  }

  /** Rubble settling and timber splitting while a building comes down. */
  rubble(pos: THREE.Vector3, wood: boolean, size = 1) {
    if (wood) this.throttled('wood', 0.35, Math.random() < 0.5 ? 'wood_break' : 'wood_creak', { pos, gain: 0.5 + size * 0.2, rateVar: 0.15 });
    else this.throttled('rubble', 0.16, Math.random() < 0.6 ? 'rock_hit' : 'stone_crumble', { pos, gain: 0.3 + size * 0.25, rateVar: 0.2 });
    this.throttled('rattle', 0.9, 'debris_rattle', { pos, gain: 0.25 + size * 0.15, rateVar: 0.15 });
  }

  /** Original short accents rendered by scripts/assets/spell-accents.py. The main layer owns a custom slot. */
  private accent(name: string, pos: THREE.Vector3 | null | undefined, gain: number, delay = 0) {
    if (this.slot && this.custom.has(this.slot)) return;
    this.play(`accent_${name}`, { pos, gain, delay, rateVar: 0.025, reverb: 0.22 });
  }

  fireLaunch(pos?: THREE.Vector3 | null) {
    this.accent('fireball', pos, 0.55);
    const d = this.dist(pos);
    // A burst of fire rushing away, a hiss that falls in pitch behind it, and a thump under both.
    if (this.play('sn_swoosh', { pos, gain: 1.1, rate: 1.05, reverb: 0.3, shape: [[0, 1], [0.8, 0.25], [1.7, 0.001]] })) {
      this.noise(0.65, 'bandpass', 1900, 260, 0.3 * d, 0.9, 0.03);
      this.tone('sine', 95, 42, 0.5, 0.3 * d);
      return;
    }
    const ok = this.play('fire_whoosh', { pos, gain: 0.9, reverb: 0.3 });
    this.play('magic_whoosh', { pos, gain: 0.4, rate: 0.8 });
    this.tone('sine', 90, 50, 0.35, 0.18 * d);
    if (!ok) this.noise(0.45, 'bandpass', 400, 1500, 0.3, 0.8, 0.03);
  }

  /** A fireball bursting: the body of a blast, a ball of fire taking, and crackle falling after it. */
  fireBurst(pos?: THREE.Vector3 | null) {
    if (!this.has('sn_boom')) return this.explosion(pos, 1);
    const d = this.dist(pos);
    this.scare(1, pos);
    this.play('sn_boom', { pos, gain: 0.8, rate: 1.15, reverb: 0.45, echo: 0.2, bass: 6, shape: [[0, 1], [0.8, 0.3], [2.2, 0.001]] });
    this.play('sn_fireball', { pos, gain: 0.8, rate: 1.1, reverb: 0.3, shape: [[0, 1], [1, 0.3], [3, 0.001]] });
    this.play('sn_slam', { pos, gain: 0.8, rate: 0.65, reverb: 0.3, bass: 6 });
    this.play('debris_rattle', { pos, gain: 0.4, delay: 0.3 + Math.random() * 0.15, reverb: 0.3 });
    this.noise(0.09, 'highpass', 900, 900, 0.5 * d, 0.5, 0.002);
    this.noise(1.6, 'lowpass', 2600, 160, 0.3 * d, 0.6, 0.004);
    this.tone('sine', 82, 30, 0.9, 0.7 * d);
    this.grains(20, 1.6, 0.3 * d, 0.1);
  }

  /** A burning thing in flight (fireball, tornado): a roar with crackle on top. */
  fireLoop(pos: THREE.Vector3, gain = 0.8): LoopHandle {
    const roar = this.loop('fire_loop', { pos, gain, reverb: 0.2 });
    const crackle = this.loop('fire_crackle_loop', { pos, gain: gain * 0.6, rate: 1.1, reverb: 0.15 });
    return {
      get alive() {
        return roar.alive;
      },
      setGain: (g, t) => (roar.setGain(g, t), crackle.setGain(g * 0.6, t)),
      setRate: (r, t) => (roar.setRate(r, t), crackle.setRate(r * 1.1, t)),
      setPos: (p) => (roar.setPos(p), crackle.setPos(p)),
      stop: (f) => (roar.stop(f), crackle.stop(f)),
    };
  }

  explosion(pos?: THREE.Vector3 | null, scale = 1) {
    const big = scale > 1.3;
    this.scare(scale, pos);
    const ok = this.play(big ? 'explosion_big' : 'explosion', { pos, gain: Math.min(1.5, 0.95 + scale * 0.2), rate: big ? 0.9 : 1 / Math.sqrt(Math.max(0.6, scale)), reverb: 0.55, echo: big ? 0.35 : 0.15 });
    if (big) this.play('explosion', { pos, gain: 1, rate: 0.75, reverb: 0.5 });
    // Low end first: the weight of a blast is below 120 Hz.
    this.play('explosion_sub', { pos, gain: 1.1, rate: 0.9 / Math.sqrt(Math.max(0.7, scale)), reverb: 0.25 });
    this.play('thump_deep', { pos, gain: 0.9, rate: 0.9, reverb: 0.3 });
    this.play('fire_whoosh', { pos, gain: 0.5, rate: 0.6, delay: 0.05, reverb: 0.5 });
    this.play('debris_rattle', { pos, gain: 0.5, delay: 0.3 + Math.random() * 0.15, reverb: 0.3 });
    this.play('rock_hit', { pos, gain: 0.45, delay: 0.5 + Math.random() * 0.3, rateVar: 0.2 });
    // Chest-thump under the recording.
    const d = this.dist(pos);
    this.tone('sine', 78 / Math.sqrt(scale), 28, 0.9 * Math.min(1.6, scale), 0.75 * d);
    if (!ok) this.noise(1.2, 'lowpass', 2400, 60, 0.9 * d, 0.7, 0.004);
  }

  // ------------------------------------------------------------------ the big spells

  /** One circle writing itself in the sky: a swish of air that sweeps up and settles, with a glint on it. */
  private swish(i: number, delay: number, gain: number) {
    const k = 1 + 0.14 * i;
    const len = 0.55 + 0.05 * i;
    this.noise(len, 'bandpass', 520 * k, 3600 * k, gain * (0.5 + 0.12 * i), 1.3, len * 0.5, delay);
    this.noise(len * 0.9, 'highpass', 6200, 6200, gain * 0.12, 0.5, len * 0.5, delay + 0.04);
    this.tone('sine', 50 + 4 * i, 76 + 6 * i, len * 1.2, gain * 0.2, delay);
  }

  /**
   * Rune circles forming in the sky. Over `seconds` a low drone climbs an octave and opens
   * up, the ground starts to shake, a pulse beats faster and faster, and each circle is
   * written with a swish and a bell. It is cut dead when the meteor starts to fall.
   */
  meteorCall(pos: THREE.Vector3, seconds = 1.55) {
    const d = this.dist(pos);
    this.drone([['sawtooth', 43.65, 0.5], ['sawtooth', 44.1, 0.5], ['square', 87.3, 0.18], ['sine', 43.65, 0.9]], 100, 0.34 * d, seconds, 1200, 2400);
    this.drone([['sawtooth', 98, 0.5], ['sawtooth', 98.9, 0.5], ['sawtooth', 146.8, 0.3]], 300, 0.11 * d, seconds, 2400, 3400);
    this.drone([['sine', 494, 0.6], ['sine', 740, 0.3]], 9000, 0.03 * d, seconds, 3000, 9000);
    this.noise(seconds, 'lowpass', 200, 4800, 0.22 * d, 0.7, seconds * 0.92);
    this.play('sn_quake', { pos, gain: 1.5, lowpass: 240, reverb: 0.2, rateVar: 0, shape: [[0, 0.04], [seconds, 1], [seconds + 0.45, 1], [seconds + 0.55, 0.001]] });
    // The pulse: slow, then a drum roll.
    for (let t = 0.25, n = 0; t < seconds && n < 14; n++) {
      const c = t / seconds;
      this.tone('sine', 72, 36, 0.17, (0.12 + 0.6 * c) * d, t);
      t += Math.max(0.07, 0.42 - 0.4 * c);
    }
    for (let i = 0; i < 4; i++) {
      this.swish(i, 0.02 + i * 0.22, 0.5 * d);
      this.play('rune_chime_3', { pos, gain: 0.45, delay: 0.05 + i * 0.22, rate: 0.7 + i * 0.17, rateVar: 0.01, reverb: 0.7 });
    }
    if (!this.has('sn_quake')) this.play('choir_drone', { pos, gain: 0.7, reverb: 0.8, rate: 1, rateVar: 0, duration: seconds + 0.6 });
  }

  /** The fall: a whistle dropping out of the sky, louder all the way down. */
  meteorFall(pos: THREE.Vector3, seconds = 0.5) {
    const d = this.dist(pos);
    const ctx = this.ctx;
    if (ctx && this.dry && ctx.state === 'running' && !(this.slot && this.custom.has(this.slot))) {
      const t = ctx.currentTime;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.1 * d * this.volumeNow(), t);
      g.gain.linearRampToValueAtTime(0.34 * d * this.volumeNow(), t + seconds);
      g.gain.linearRampToValueAtTime(0, t + seconds + 0.015);
      for (const [type, mul, level] of [['sine', 1, 1], ['triangle', 0.5, 0.5]] as const) {
        const o = ctx.createOscillator();
        o.type = type;
        o.frequency.setValueAtTime(4700 * mul, t);
        o.frequency.exponentialRampToValueAtTime(260 * mul, t + seconds);
        const og = ctx.createGain();
        og.gain.value = level;
        o.connect(og).connect(g);
        o.start(t);
        o.stop(t + seconds + 0.05);
      }
      g.connect(this.dry);
      if (this.wet) g.connect(this.wet);
    }
    this.noise(seconds, 'bandpass', 3000, 7500, 0.25 * d, 0.8, seconds * 0.9);
    this.play('meteor_whoosh', { pos, gain: 0.8, reverb: 0.4, rate: 1.6 });
    this.play('fire_whoosh', { pos, gain: 0.6, rate: 0.55 });
  }

  /**
   * The meteor lands. A beat of dead silence, then the blast in layers (crack, body,
   * weight, a long tail and rolls coming back from the hills) with ears muffled for a few
   * seconds, and at last what it broke coming down.
   */
  meteorImpact(pos: THREE.Vector3) {
    this.accent('meteor', pos, 1.0, 0.16);
    if (!this.has('sn_boom')) {
      this.explosion(pos, 2);
      this.play('rock_impact', { pos, gain: 1.2, rate: 0.8, reverb: 0.6 });
      this.play('stone_crumble', { pos, gain: 0.8, delay: 0.35, rate: 0.8, reverb: 0.5 });
      this.tone('sine', 46, 22, 2.2, 0.8 * this.dist(pos), 0.02);
      this.answer(pos, 0, 14);
      return;
    }
    // A meteor is always called down a long way off: its blast keeps its level twice as far as a small sound does.
    const blast = { pos, refDistance: 14 };
    const d = this.dist(pos, 14), n = this.near(pos);
    const at = 0.13;
    this.gap(at);
    this.scare(2.5, pos, at);
    this.deafen(20000 * Math.pow(0.12, Math.min(1, n * 1.1)), at, 0.8, 3.6);
    const rv = { rateVar: 0.02 };
    this.play('sn_boom', { ...blast, ...rv, delay: at, gain: 1.25, rate: 0.8, reverb: 0.5, echo: 0.5, bass: 9 });
    this.play('sn_deep', { ...blast, ...rv, delay: at, gain: 1.2, rate: 0.66, reverb: 0.3, echo: 0.4, bass: 9 });
    this.play('sn_dark', { ...blast, ...rv, delay: at, gain: 1.0, rate: 0.7, bass: 9 });
    this.play('sn_slam', { ...blast, ...rv, delay: at, gain: 1.0, rate: 0.5, reverb: 0.3, bass: 9 });
    this.play('sn_quake', { ...blast, ...rv, delay: at, gain: 1.3, rate: 0.85, lowpass: 260, shape: [[0, 1], [2, 0.8], [5, 0.4], [9, 0.06], [11.5, 0.001]] });
    this.play('sn_fireball', { ...blast, ...rv, delay: at + 0.05, gain: 0.5, reverb: 0.2, shape: [[0, 1], [1.5, 0.4], [5, 0.07], [9.5, 0.002]] });
    this.play('sn_tail', { ...blast, ...rv, delay: at + 0.06, gain: 0.6, rate: 0.78, reverb: 0.3, bass: 6, shape: [[0, 1], [2, 0.8], [5, 0.4], [9, 0.1], [12.5, 0.003]] });
    // It comes back from the hills, lower each time.
    this.play('sn_far', { pos, delay: at + 0.9, gain: 0.5, rate: 0.9, lowpass: 1500, reverb: 0.5, shape: [[0, 1], [3, 0.5], [6.5, 0.02]] });
    this.play('sn_deep', { pos, delay: at + 1.15, gain: 0.8, rate: 0.5, reverb: 0.4, bass: 6 });
    this.play('sn_boom', { pos, delay: at + 2.2, gain: 0.6, rate: 0.55, lowpass: 900, reverb: 0.5 });
    this.play('sn_dark', { pos, delay: at + 3.3, gain: 0.5, rate: 0.55, lowpass: 600, reverb: 0.5 });
    // The crack at the front of it, the roar, and the weight below what a recording holds.
    this.noise(0.11, 'highpass', 1200, 1200, 0.9 * d, 0.5, 0.002, at);
    this.noise(0.17, 'highpass', 700, 700, 0.55 * d, 0.5, 0.002, at + 0.045);
    this.noise(3.6, 'lowpass', 4200, 170, 0.45 * d, 0.6, 0.004, at);
    this.tone('sine', 86, 30, 5, 1.0 * d, at);
    this.tone('sine', 52, 24, 6.5, 0.8 * d, at + 0.01);
    this.tone('triangle', 140, 48, 0.36, 0.7 * d, at);
    this.grains(40, 8, 0.2 * n, at + 0.5, 2200, 6500);
    // What broke comes down.
    this.play('sn_bricks', { pos, delay: at + 0.42, gain: 0.8, reverb: 0.3 });
    this.play('sn_rubble', { pos, delay: at + 0.7, gain: 0.9, rate: 0.9, reverb: 0.3 });
    this.play('sn_dust', { pos, delay: at + 1.7, gain: 0.8, reverb: 0.25 });
    this.play('sn_rubble', { pos, delay: at + 2.3, gain: 0.5, rate: 0.75, reverb: 0.35 });
    // Ears ringing, when it was close.
    const ctx = this.ctx;
    if (ctx && this.post && ctx.state === 'running' && n > 0.3 && !(this.slot && this.custom.has(this.slot))) {
      const g = ctx.createGain();
      const t = ctx.currentTime + at;
      g.gain.setValueAtTime(1e-4, t);
      g.gain.exponentialRampToValueAtTime(0.016 * n * n * this.volume * (this.muted ? 0 : 1) + 1e-4, t + 0.4);
      g.gain.exponentialRampToValueAtTime(1e-4, t + 5.5);
      for (const hz of [6400, 6530]) {
        const o = ctx.createOscillator();
        o.frequency.value = hz;
        o.connect(g);
        o.start(t);
        o.stop(t + 5.6);
      }
      g.connect(this.post);
    }
  }

  /**
   * Black hole. It opens with a breath drawn in and a blow, then holds: two low tones
   * beating against each other, wind howling through narrow gaps, timber and stone under
   * strain, the ground shaking. Everything else is heard as if under water while it is
   * open. `setRate` below 1 lets the whole of it sag in pitch; `setGain` swells it.
   */
  singularityHum(pos: THREE.Vector3): LoopHandle {
    if (!this.has('sn_wind')) {
      this.play('suction', { pos, gain: 0.9, reverb: 0.4 });
      this.play('magic_whoosh_3', { pos, gain: 0.5, rate: 0.6, reverb: 0.5 });
      return this.darken(this.loop('drone_low', { pos, gain: 1.3, rate: 0.7, reverb: 0.4 }));
    }
    const d = this.dist(pos), n = this.near(pos);
    // Opening: two blows played backwards so that they swell into the moment it tears open.
    this.play('sn_slam', { pos, reverse: 0.3, rate: 0.8, gain: 0.8, rateVar: 0 });
    this.play('sn_deep', { pos, reverse: 0.3, rate: 0.6, gain: 0.7, rateVar: 0 });
    this.noise(0.55, 'bandpass', 5000, 140, 0.4 * d, 1.5, 0.04);
    this.play('sn_dark', { pos, delay: 0.3, gain: 1.1, rate: 0.55, bass: 8, shape: [[0, 1], [1.5, 0.3], [3.5, 0.001]] });
    this.play('sn_slam', { pos, delay: 0.3, gain: 1.1, rate: 0.4, bass: 8, reverb: 0.4 });
    this.play('sn_deep', { pos, delay: 0.3, gain: 0.8, rate: 0.5, bend: [1.8, 2.5], bass: 8, shape: [[0, 1], [1.2, 0.3], [2.8, 0.001]] });
    this.tone('sine', 70, 28, 1.1, 0.8 * d, 0.3);
    const specs: [string, PlayOptions][] = [
      ['drone_low', { gain: 0.9, rate: 0.7, reverb: 0.4 }],
      // Howls: wind through three narrow gaps, low; and one thin wail above them.
      ['sn_wind', { gain: 7, rate: 0.4, band: [98, 14], reverb: 0.7 }],
      ['sn_wind', { gain: 6, rate: 0.4, band: [147, 15], reverb: 0.7 }],
      ['sn_wind', { gain: 5, rate: 0.4, band: [220, 16], reverb: 0.7 }],
      ['sn_wind', { gain: 3.5, rate: 0.4, band: [587, 22], reverb: 0.9 }],
      ['sn_stress', { gain: 0.5, rate: 0.8, reverb: 0.3 }],
      ['sn_quake', { gain: 0.9, rate: 0.55, lowpass: 220, reverb: 0.2 }],
      ['sn_grind', { gain: 0.35, rate: 0.5, reverb: 0.3 }],
    ];
    const loops = specs.map(([name, o]) => this.loop(name, { pos, refDistance: 11, ...o }));
    const drone = this.drone([['sine', 29.1, 1], ['sine', 29.9, 1], ['sawtooth', 58.3, 0.4], ['sawtooth', 87.3, 0.25]], 130, 0.3 * d);
    this.muffleTo(20000 * Math.pow(0.1, Math.min(1, n * 0.9)), 0.5);
    return this.darken(this.layers(loops, specs.map(([, o]) => o.gain ?? 1), specs.map(([, o]) => o.rate ?? 1), [drone], {}, () => this.muffleTo(20000, 0.15)));
  }

  /** The beat of the open hole: something huge struck, far down. Faster as it closes. */
  singularityPulse(pos: THREE.Vector3, level = 1) {
    this.inSlot('singularity.cast', () => {
      if (!this.play('sn_slam', { pos, gain: 0.8 * level, rate: 0.3, lowpass: 260, bass: 6, rateVar: 0.03 })) this.tone('sine', 60, 30, 0.45, 0.3 * level * this.dist(pos));
    });
  }

  /** It starts to close: three blasts played backwards, swelling to end `seconds` later, where it bursts. */
  singularityShut(pos: THREE.Vector3, seconds = 0.4) {
    this.inSlot('singularity.impact', () => {
      this.play('sn_deep', { pos, reverse: seconds, rate: 0.7, gain: 1.2, rateVar: 0 });
      this.play('sn_boom', { pos, reverse: seconds, rate: 0.6, gain: 0.9, rateVar: 0 });
      this.play('sn_tail', { pos, reverse: seconds, rate: 0.8, gain: 0.8, rateVar: 0 });
      this.noise(seconds, 'highpass', 2500, 8500, 0.3 * this.dist(pos), 0.5, seconds * 0.95);
    });
  }

  /**
   * It bursts: silence for an instant, then every blast pitched far down and sliding lower
   * still, a howl that falls away for seven seconds, and two rushes of air going out past
   * the ears.
   */
  singularityCollapse(pos: THREE.Vector3) {
    this.accent('singularity', pos, 0.88, 0.15);
    if (!this.has('sn_boom')) {
      this.play('suction_2', { pos, gain: 0.9, rate: 2.2, reverb: 0.3 });
      this.play('thump_deep', { pos, gain: 1.3, rate: 0.7, delay: 0.3, reverb: 0.6 });
      this.play('explosion_sub', { pos, gain: 1.2, rate: 0.7, delay: 0.3, reverb: 0.4 });
      this.play('explosion', { pos, gain: 0.7, rate: 0.7, delay: 0.32, reverb: 0.6 });
      this.tone('sine', 150, 24, 0.9, 0.8 * this.dist(pos), 0.28);
      return;
    }
    const d = this.dist(pos);
    const at = 0.15;
    this.gap(at);
    this.scare(2.5, pos, at);
    this.darken(3);
    // Ears open again slowly: the first of it is heard through a wall.
    this.deafen(1500, -1, 0.5, 3.2);
    const rv = { rateVar: 0.02 };
    this.play('sn_boom', { pos, ...rv, delay: at, gain: 1.2, rate: 0.55, bend: [2.2, 3.5], bass: 9, reverb: 0.5, echo: 0.4, shape: [[0, 1], [1.5, 0.5], [4, 0.1], [7, 0.002]] });
    this.play('sn_deep', { pos, ...rv, delay: at, gain: 1.2, rate: 0.45, bend: [1.8, 4], bass: 9, reverb: 0.4, shape: [[0, 1], [2, 0.5], [5, 0.1], [8, 0.002]] });
    this.play('sn_dark', { pos, ...rv, delay: at, gain: 1.0, rate: 0.5, bass: 9, shape: [[0, 1], [1.5, 0.4], [4, 0.05], [7, 0.001]] });
    this.play('sn_slam', { pos, ...rv, delay: at, gain: 1.1, rate: 0.35, bass: 9, reverb: 0.4 });
    this.play('sn_tail', { pos, ...rv, delay: at + 0.05, gain: 0.7, rate: 0.6, bend: [2, 6], reverb: 0.4, shape: [[0, 1], [2, 0.7], [5, 0.2], [9, 0.003]] });
    this.play('sn_quake', { pos, ...rv, delay: at, gain: 1.2, rate: 0.7, lowpass: 240, shape: [[0, 1], [2, 0.6], [5, 0.15], [8.5, 0.002]] });
    this.play('sn_fireball', { pos, ...rv, delay: at, gain: 0.5, rate: 0.4, shape: [[0, 1], [2, 0.4], [6, 0.002]] });
    this.play('sn_stress', { pos, ...rv, delay: at + 0.1, gain: 1.0, rate: 0.3, bend: [1.6, 6], shape: [[0, 1], [3, 0.5], [7.5, 0.002]] });
    this.play('sn_deep', { pos, delay: at + 0.95, gain: 0.7, rate: 0.33, lowpass: 500, reverb: 0.4 });
    this.play('sn_boom', { pos, delay: at + 2, gain: 0.6, rate: 0.3, lowpass: 400, reverb: 0.5 });
    this.play('sn_far', { pos, delay: at + 0.9, gain: 0.5, rate: 0.7, lowpass: 1200, reverb: 0.5, shape: [[0, 1], [3, 0.4], [6.5, 0.01]] });
    // The howl that is left, falling away.
    for (const [hz, g] of [[294, 6], [392, 6], [587, 5], [784, 4]]) {
      this.play('sn_wind', { pos, delay: at, gain: g, rate: 0.5, rateVar: 0.03, band: [hz, 20], bend: [2.6, 6.8], reverb: 0.9, offset: Math.random() * 4, shape: [[0, 0.02], [0.05, 1], [3, 0.8], [6.8, 0.001]] });
    }
    this.noise(3.2, 'lowpass', 3200, 80, 0.5 * d, 0.6, 0.004, at);
    this.noise(1.15, 'bandpass', 300, 5200, 0.5 * d, 1.6, 0.03, at);
    this.noise(1.15, 'bandpass', 340, 5600, 0.35 * d, 1.6, 0.03, at + 0.06);
    this.noise(0.16, 'lowpass', 2400, 2400, 0.7 * d, 0.5, 0.002, at);
    this.tone('sine', 29.1, 21, 5, 0.9 * d, at);
    this.tone('sine', 31.4, 23, 5, 0.9 * d, at);
    this.tone('sine', 150, 24, 1.6, 0.8 * d, at);
  }

  /** One stroke of lightning with the thunder right on top of it: a whirlwind is called down. */
  private thunderStrike(pos: THREE.Vector3) {
    const d = this.dist(pos);
    for (const [at, len, hz, g] of [[0, 0.07, 2200, 1.0], [0.035, 0.1, 1200, 0.75], [0.09, 0.2, 500, 0.65]]) this.noise(len, 'highpass', hz, hz, g * d, 0.5, 0.002, at);
    this.grains(16, 0.18, 0.5 * d);
    const rv = { rateVar: 0.03 };
    this.scare(1.5, pos);
    this.play('sn_boom', { pos, ...rv, gain: 1.1, rate: 1.2, bass: 8, reverb: 0.5, echo: 0.45 });
    this.play('sn_slam', { pos, ...rv, gain: 1.0, rate: 0.7, bass: 8, reverb: 0.4 });
    this.play('sn_deep', { pos, ...rv, gain: 1.1, rate: 0.5, bass: 8, shape: [[0, 1], [2, 0.5], [6, 0.01]] });
    this.play('sn_dark', { pos, ...rv, delay: 0.02, gain: 0.8, rate: 0.8, shape: [[0, 1], [1.5, 0.3], [4, 0.001]] });
    this.play('sn_tail', { pos, ...rv, delay: 0.1, gain: 0.55, rate: 0.7, reverb: 0.5, shape: [[0, 1], [2, 0.6], [6, 0.1], [11, 0.002]] });
    this.play('sn_far', { pos, delay: 0.25, gain: 0.8, rate: 0.8, reverb: 0.6, shape: [[0, 1], [3, 0.5], [6.5, 0.01]] });
    this.play('sn_deep', { pos, delay: 0.6, gain: 0.55, rate: 0.6, lowpass: 700, reverb: 0.5 });
    this.tone('sine', 36.7, 25, 4, 0.8 * d);
    this.tone('sine', 38.9, 27, 4, 0.8 * d);
    this.tone('sine', 110, 30, 1.4, 0.8 * d, 0.3);
  }

  /** Three circles written in the air before a whirlwind comes down. */
  tornadoCall(pos: THREE.Vector3) {
    this.inSlot('tornado.cast', () => {
      this.accent('tornado', pos, 0.85);
      const d = this.dist(pos);
      for (let i = 0; i < 3; i++) this.swish(1 + 2 * i, i * 0.12, 0.45 * d);
      this.noise(0.6, 'bandpass', 300, 2600, 0.3 * d, 1.2, 0.5);
      this.play('sn_deep', { pos, reverse: 0.6, rate: 0.7, gain: 0.8, rateVar: 0 });
    });
  }

  /** Thunder inside the cloud over a whirlwind, some way off. */
  tornadoThunder(pos: THREE.Vector3, level = 1) {
    this.inSlot('tornado.cast', () => {
      if (!this.play('sn_far', { pos, gain: 0.6 * level, rate: 0.75 + 0.4 * Math.random(), lowpass: 900, reverb: 0.6, shape: [[0, 1], [1.5, 0.5], [5, 0.01]] })) this.noise(2.2, 'lowpass', 220, 60, 0.3 * level * this.dist(pos), 0.7, 0.05);
    });
  }

  /**
   * A whirlwind: a stroke of lightning, then hard gusts, wind in swells, the ground
   * shaking and a whistle through it. The part named `fire` (set 0..1) is the fire it has
   * drawn up: a rumble of flame and waves of it rushing past.
   */
  tornadoLoop(pos: THREE.Vector3): LoopHandle {
    if (!this.has('sn_gusts')) {
      this.play('fire_whoosh', { pos, gain: 0.8, rate: 0.7 });
      return this.darken(this.loop('wind_howl_loop', { pos, gain: 1.1, reverb: 0.3 }));
    }
    this.thunderStrike(pos);
    const specs: [string, PlayOptions][] = [
      ['sn_gusts', { gain: 2.1, rate: 0.7, reverb: 0.3 }],
      ['sn_wind', { gain: 1.4, rate: 0.55, reverb: 0.3 }],
      ['sn_quake', { gain: 1.25, rate: 0.7, lowpass: 200, reverb: 0.2 }],
      ['sn_whistle', { gain: 6, band: [349, 13], reverb: 0.9 }],
      ['sn_whistle', { gain: 5, band: [523, 14], reverb: 0.9 }],
      ['sn_grind', { gain: 0.4, rate: 0.9, reverb: 0.3 }],
    ];
    const loops = specs.map(([name, o]) => this.loop(name, { pos, refDistance: 11, ...o }));
    const fire: [LoopHandle, number][] = [
      [this.loop('sn_firetex', { pos, gain: 0, rate: 0.8, reverb: 0.3 }), 0.8],
      [this.loop('sn_firetex', { pos, gain: 0, rate: 0.35, lowpass: 300, reverb: 0.2 }), 0.6],
      [this.loop('sn_firewind', { pos, gain: 0, reverb: 0.3 }), 0.7],
    ];
    const floor = this.drone([['sine', 36.7, 1], ['sine', 38.9, 1]], 120, 0.22 * this.dist(pos));
    return this.darken(this.layers(loops, specs.map(([, o]) => o.gain ?? 1), specs.map(([, o]) => o.rate ?? 1), [floor], { fire }));
  }

  // ------------------------------------------------------------------ the newest four
  // Their main layers are the game owner's own recordings (see CREDITS.txt). Those files
  // are louder than the rest of the library (-11 to -16 LUFS against -18 to -21 for the
  // other one-shots, -15 to -16 against -22 for the loops), so each gain below is set to
  // land where its neighbours sit: gain = 10 ^ ((target - measured LUFS) / 20).

  /** Vortex Orb held in the hand: a tight whirl of wind. -16.3 LUFS file, target -23. */
  vortexHold(): LoopHandle {
    return this.loop('vortex_orb_loop', { gain: 0.46, reverb: 0.2 });
  }

  /** The orb leaves the hand. -13.6 LUFS file, target -19. */
  vortexThrow(pos: THREE.Vector3): LoopHandle {
    this.accent('rasengan', pos, 0.62);
    this.play('vortex_orb', { pos, gain: 0.54, reverb: 0.35, rateVar: 0.03 });
    this.play('magic_whoosh', { pos, gain: 0.35, rate: 0.8 });
    this.tone('sine', 96, 46, 0.32, 0.3 * this.dist(pos));
    return this.loop('vortex_orb_loop', { pos, gain: 0.5, rate: 1.3, reverb: 0.25 });
  }

  vortexHit(pos: THREE.Vector3) {
    this.throttled('vortexHit', 0.12, 'hit', { pos, gain: 0.6, rate: 0.75 });
    this.throttled('vortexThump', 0.12, 'thump_deep', { pos, gain: 0.45, rate: 1.4, reverb: 0.3 });
  }

  vortexBurst(pos: THREE.Vector3) {
    this.scare(1, pos);
    this.play('vortex_orb', { pos, gain: 0.5, rate: 1.45, offset: 0.9, duration: 1.5, reverb: 0.5 });
    // The body of the burst: a blast pitched up (a gale, not fire), and the weight under it.
    this.play('explosion', { pos, gain: 0.55, rate: 1.3, reverb: 0.45, echo: 0.15, lowpass: 2600 });
    this.play('explosion_sub', { pos, gain: 1.0, rate: 1.2, reverb: 0.3 });
    this.play('thump_deep', { pos, gain: 0.6, rate: 1.1, reverb: 0.3 });
    this.play('debris_rattle', { pos, gain: 0.45, delay: 0.2 });
    this.tone('sine', 110, 40, 0.5, 0.6 * this.dist(pos));
  }

  /** Storm Edge selected: lightning worrying at the hand. -15.3 LUFS file, target -31 (it never stops), its top rolled off. */
  stormCrackle(): LoopHandle {
    return this.loop('storm_edge_loop', { gain: 0.15, lowpass: 7000, reverb: 0.15 });
  }

  /** Lightning leaves the hand when the dash starts. */
  stormStrike() {
    this.accent('chidori', null, 0.45);
    this.play('storm_edge_strike', { gain: 0.35, lowpass: 8500, reverb: 0.4, rateVar: 0.03 });
    this.play('magic_whoosh', { gain: 0.4, rate: 1.4 });
    // A body under the crackle: the dash kicking off.
    this.play('thump_deep', { gain: 0.4, rate: 1.5, reverb: 0.2, duration: 0.4 });
    this.tone('sine', 120, 50, 0.3, 0.28);
  }

  /** The low hit belongs to the contact frame. A short dash reaches it earlier. */
  stormContact(pos: THREE.Vector3, delay = 0) {
    if (this.hasOverride('storm.cast')) return;
    this.inSlot('storm.cast', () => {
      this.scare(0.8, pos, delay);
      this.play('explosion_sub', { pos, gain: 0.7, rate: 1.35, delay, reverb: 0.3 });
      this.play('rock_hit', { pos, gain: 0.5, rate: 1.3, delay, reverb: 0.5 });
      this.tone('sine', 140, 45, 0.35, 0.35 * this.dist(pos), delay);
    });
  }

  /** Sunlance building: the last 2.8 s of the rise. -13.4 LUFS file, target -21. Returns its stop. */
  sunlanceCharge(): (fade?: number) => void {
    return this.playStop('sunlance_charge', { gain: 0.42, reverb: 0.3, offset: 3.4, rateVar: 0 });
  }

  /** The beam itself, for about two seconds. -11.9 LUFS file, target -18.5: level with a blast, not over it. */
  sunlanceBeam(pos: THREE.Vector3, seconds: number): LoopHandle {
    this.accent('kamehameha', pos, 0.6);
    this.play('sunlance_beam', { gain: 0.47, reverb: 0.45, duration: seconds + 0.5, rateVar: 0 });
    this.play('fire_whoosh', { pos, gain: 0.5, rate: 0.55, reverb: 0.4 });
    this.tone('sine', 62, 48, seconds, 0.3);
    return this.loop('fire_loop', { pos, gain: 0.55, rate: 1.3, reverb: 0.3 });
  }

  /** Gathering Star: light streaming in over four seconds. -16.2 LUFS file, target -18. Returns its stop. */
  starGather(): (fade?: number) => void {
    const a = this.playStop('gathering_star', { gain: 0.8, reverb: 0.6, rateVar: 0 });
    const b = this.playStop('choir_drone_2', { gain: 0.35, rate: 1.25, reverb: 0.8, rateVar: 0, duration: 4.4 });
    return (f) => (a(f), b(f));
  }

  starThrow(pos: THREE.Vector3) {
    this.play('gathering_star', { pos, gain: 0.7, rate: 0.6, reverb: 0.6 });
    this.play('meteor_whoosh', { pos, gain: 0.8, rate: 0.8, reverb: 0.4 });
  }

  starImpact(pos: THREE.Vector3) {
    this.accent('spirit_bomb', pos, 0.95, 0.34);
    this.explosion(pos, 2.6);
    this.play('explosion_big', { pos, gain: 1.2, rate: 0.7, delay: 0.08, reverb: 0.7, echo: 0.5 });
    this.play('gathering_star', { pos, gain: 0.6, rate: 1.6, reverb: 0.9 });
    this.play('stone_crumble', { pos, gain: 0.8, delay: 0.5, rate: 0.7, reverb: 0.5 });
    this.tone('sine', 40, 18, 3, 0.85 * this.dist(pos), 0.02);
    this.answer(pos, 0.08, 20);
  }

  // These long events have distinct phases. Release, interruption and world reset can
  // cut off a previous phase, including a player-supplied replacement file.
  private spellTails = new Map<string, (fade?: number) => void>();

  private score(name: string, options: PlayOptions) {
    this.spellTails.get(name)?.(0.04);
    const stop = this.playStop(`accent_${name}`, { rateVar: 0.008, ...options });
    this.spellTails.set(name, stop);
    return stop;
  }

  skyRendCall(pos: THREE.Vector3) {
    this.score('skyrend_call', { pos, gain: 0.83, refDistance: 30, reverb: 0.20 });
  }

  skyRendCut(pos: THREE.Vector3) {
    this.spellTails.get('skyrend_call')?.(0.025);
    this.scare(1.5, pos);
    this.score('skyrend_cut', { pos, gain: 1.10, refDistance: 42, reverb: 0.36, echo: 0.3 });
    // The weight of the shear, which the made accent alone is too thin to carry.
    this.play('explosion_sub', { pos, gain: 0.8, rate: 0.9, refDistance: 42, reverb: 0.25, delay: 0.1 });
    this.tone('sine', 72, 30, 0.8, 0.5 * this.dist(pos, 42), 0.1);
  }

  eclipseCharge() {
    return this.score('eclipse_charge', { gain: 0.53, reverb: 0.16 });
  }

  eclipseOpen(pos: THREE.Vector3) {
    this.darken(4);
    this.score('eclipse_open', { pos, gain: 0.89, refDistance: 56, reverb: 0.40 });
  }

  eclipseFall(pos: THREE.Vector3) {
    this.spellTails.get('eclipse_open')?.(0.045);
    this.scare(2.5, pos);
    this.darken(2.5);
    this.score('eclipse_fall', { pos, gain: 1.18, refDistance: 54, reverb: 0.32, echo: 0.35 });
    this.answer(pos, 0, 54, 0.4);
  }

  // ------------------------------------------------------------------ Almighty Push
  // Its own sounds are made in code (scripts/assets/spell-accents.py) and laid over wind,
  // stone and timber from the library. The caster is the listener: the world thins while
  // the push gathers, stops dead for a beat at the release, and comes back dulled.

  /** When the blow of the last release lands (audio clock): the wave waits for it. */
  private pushLands = 0;

  /** A place `r` metres from the ears in a random direction, `down` metres below them. */
  private around(r: number, down = 0): THREE.Vector3 {
    const a = Math.random() * Math.PI * 2;
    return { x: this.ears.x + Math.cos(a) * r, y: this.ears.y - down, z: this.ears.z + Math.sin(a) * r } as unknown as THREE.Vector3;
  }

  /**
   * The gather, while the caster rises for about three seconds: air drawn in, a pressure
   * tone that climbs, and the world thinning to almost nothing at full charge (the gather
   * with it, down to one thread). Returns what stops it and gives the world back.
   */
  pushGather(): (fade?: number) => void {
    const seconds = 3.2;
    this.gathering = true;
    this.chargeHush?.();
    this.darken(seconds + 1.5);
    const own = this.score('push_gather', { gain: 0.7, reverb: 0.12, rateVar: 0 });
    // Recorded air under the made one: a dark riser, a swell that ends at full charge, and wind rising.
    const riser = this.playStop('suction', { gain: 0.26, rate: 1.05, reverb: 0.3, rateVar: 0, lowpass: 4200 });
    const swell = this.playStop('suction_2', { gain: 0.26, rate: 0.9, reverb: 0.4, rateVar: 0, delay: seconds - 2.75 });
    const wind = this.playStop(this.has('sn_wind') ? 'sn_wind' : 'wind_howl_loop', { gain: 0.6, rate: 1.3, highpass: 380, reverb: 0.3, rateVar: 0.03, offset: Math.random() * 5, shape: [[0, 0.02], [seconds * 0.8, 1], [seconds, 0.5], [seconds + 0.25, 0.001]] });
    const back = this.thin(seconds);
    return (fade = 0.12) => {
      this.gathering = false;
      own(fade);
      riser(fade);
      swell(fade);
      wind(fade);
      back(fade);
    };
  }

  /**
   * The release, at the caster: a beat of true silence (PUSH_BEAT), then one huge dry blow
   * far below the wind and stone that follow, with a crack of pressure on its front edge.
   */
  pushRelease(pos: THREE.Vector3) {
    const ctx = this.ctx;
    const custom = !!(this.slot && this.custom.has(this.slot));
    // The gather may not have been let go: the world comes back here in any case.
    this.gathering = false;
    this.thinOff?.(0.02);
    this.spellTails.get('push_gather')?.(0.03);
    const at = custom ? 0 : PUSH_BEAT;
    this.gap(at);
    this.scare(4, pos, at);
    this.pushLands = ctx ? ctx.currentTime + at : 0;
    const d = this.dist(pos);
    const dry = { pos, refDistance: 80, reverb: 0, delay: at };
    this.score('push_release', { ...dry, gain: 1.3, rateVar: 0 });
    this.play('explosion_sub', { ...dry, gain: 1.0, rate: 0.8, rateVar: 0.02, duration: 1.1 });
    this.play('thump_deep', { ...dry, gain: 0.9, rate: 0.72, rateVar: 0.02, duration: 0.9 });
    if (this.has('sn_slam')) {
      this.play('sn_slam', { ...dry, gain: 1.1, rate: 0.45, bass: 9, rateVar: 0.02 });
      this.play('sn_deep', { ...dry, gain: 1.0, rate: 0.5, bass: 9, rateVar: 0.02, shape: [[0, 1], [0.5, 0.35], [1.2, 0.001]] });
    } else this.play('explosion', { ...dry, gain: 0.8, rate: 0.6, lowpass: 900, duration: 0.8 });
    // The crack, with no echo of its own, and the weight below what a recording holds.
    this.noise(0.05, 'highpass', 2600, 2600, 0.9 * d, 0.5, 0.001, at, false);
    this.noise(0.13, 'bandpass', 1500, 420, 0.55 * d, 0.7, 0.002, at + 0.004, false);
    this.tone('sine', 84, 26, 1.3, 1.0 * d, at);
    this.tone('sine', 55, 24, 1.6, 0.8 * d, at + 0.005);
    this.tone('triangle', 150, 46, 0.3, 0.6 * d, at);
    // A second blow an eighth of a second behind the first: the weight arriving after the crack.
    if (this.has('sn_dark')) this.play('sn_dark', { ...dry, delay: at + 0.13, gain: 0.7, rate: 0.5, bass: 6, rateVar: 0.02, shape: [[0, 1], [0.6, 0.4], [1.4, 0.001]] });
    else this.play('thump_deep', { ...dry, delay: at + 0.13, gain: 0.6, rate: 0.5, rateVar: 0.02, duration: 1 });
    this.tone('sine', 48, 22, 0.9, 0.5 * d, at + 0.13);
  }

  /**
   * The wave crossing the valley, and what it leaves: a wall of wind and grinding stone
   * that swells, passes over and drops in pitch as it goes, timber and masonry breaking a
   * long way off on every side, and then a long quiet in which pieces still come down. Ears
   * are dulled from the blow and clear slowly. Called with the release or after it: the
   * wave waits for the blow to land.
   */
  pushWave(pos: THREE.Vector3) {
    const ctx = this.ctx;
    const t = ctx ? Math.max(0, this.pushLands - ctx.currentTime) : 0;
    const sn = this.has('sn_gusts');
    const wide = { pos, refDistance: 90 };
    const pass: [number, number][] = [[0, 0.04], [0.4, 1], [1.3, 0.7], [2.5, 0.18], [4.4, 0.001]];
    // Nothing sings for a while after this.
    this.scare(4, pos, t);
    this.darken(t + 6);
    // The blow dulls the ears at once, most as the wall leaves; they clear over four seconds.
    this.dull([[t + 0.1, 20000], [t + 0.45, 3200], [t + 2.4, 2400], [t + 3.4, 2400], [t + 7.6, 20000]]);
    this.answer(pos, t, 90, 0.5);
    this.score('push_wave', { ...wide, delay: t + 0.03, gain: 1.15, reverb: 0.3, echo: 0.3, rateVar: 0 });
    if (sn) {
      this.play('sn_gusts', { ...wide, delay: t, gain: 1.5, rate: 0.78, bend: [1.7, 2.6], bass: 6, reverb: 0.35, rateVar: 0.03, offset: Math.random() * 6, shape: pass });
      this.play('sn_wind', { ...wide, delay: t, gain: 1.1, rate: 0.6, bend: [1.6, 2.4], reverb: 0.35, rateVar: 0.03, offset: Math.random() * 6, shape: [[0, 0.04], [0.5, 1], [1.7, 0.6], [3.3, 0.1], [5.2, 0.001]] });
      this.play('sn_grind', { ...wide, delay: t + 0.05, gain: 0.8, rate: 0.5, bass: 4, reverb: 0.3, rateVar: 0.03, offset: Math.random() * 5, shape: [[0, 0.04], [0.5, 1], [1.9, 0.55], [3.6, 0.001]] });
      this.play('sn_quake', { ...wide, delay: t, gain: 1.2, rate: 0.8, lowpass: 240, reverb: 0.2, rateVar: 0.02, shape: [[0, 0.1], [0.4, 1], [2, 0.5], [4, 0.1], [6, 0.001]] });
    } else {
      this.play('wind_howl_loop', { ...wide, delay: t, gain: 1.7, rate: 0.7, bend: [1.6, 2.5], bass: 6, reverb: 0.35, rateVar: 0.03, offset: Math.random() * 5, shape: pass });
      this.play('amb_wind_loop', { ...wide, delay: t, gain: 1.5, rate: 0.5, reverb: 0.3, rateVar: 0.03, offset: Math.random() * 5, shape: [[0, 0.04], [0.5, 1], [1.7, 0.6], [3.3, 0.1], [5.2, 0.001]] });
      this.play('stone_crumble_3', { ...wide, delay: t + 0.1, gain: 0.55, rate: 0.5, lowpass: 1500, reverb: 0.3, shape: [[0, 1], [1.8, 0.6], [3.6, 0.001]] });
      this.play('drone_low', { ...wide, delay: t, gain: 0.7, rate: 0.8, lowpass: 220, reverb: 0.2, rateVar: 0.02, shape: [[0, 0.1], [0.4, 1], [2, 0.5], [4, 0.08], [5.5, 0.001]] });
    }
    this.noise(2.6, 'lowpass', 3000, 140, 0.4, 0.6, 0.35, t);
    this.tone('sine', 62, 27, 2.6, 0.7, t);
    // Timber and masonry breaking in the distance, all round, as the wall reaches them.
    const far = (r: number): PlayOptions => ({ pos: this.around(r, 12), refDistance: 34, lowpass: 2800, reverb: 0.6, flat: true });
    for (const [at, r] of [[0.5, 45], [0.95, 70], [1.5, 100]]) this.play('wood_break', { ...far(r), delay: t + at + Math.random() * 0.15, gain: 0.9, rate: 0.85, rateVar: 0.12 });
    for (const at of [0.7, 1.25]) this.play('wood_creak', { ...far(55), delay: t + at + Math.random() * 0.2, gain: 0.6, rate: 0.6, rateVar: 0.1 });
    if (sn) {
      this.play('sn_bricks', { ...far(50), delay: t + 0.7, gain: 0.8 });
      this.play('sn_rubble', { ...far(75), delay: t + 1.1, gain: 0.9, rate: 0.9 });
      this.play('sn_dust', { ...far(60), delay: t + 2, gain: 0.7 });
      this.play('sn_rubble', { ...far(95), delay: t + 2.4, gain: 0.5, rate: 0.75 });
    } else {
      for (const [at, r] of [[0.75, 50], [1.3, 80]]) this.play('rock_impact', { ...far(r), delay: t + at, gain: 0.8, rate: 0.8, rateVar: 0.1 });
      for (const [at, r, take] of [[0.9, 60, 1], [1.6, 85, 2], [2.3, 100, 1]]) this.play(`stone_crumble_${take}`, { ...far(r), delay: t + at, gain: 1.3, rate: 0.8, rateVar: 0.1 });
    }
    // The long quiet after: the last pieces coming down, fewer and further apart.
    this.score('push_tail', { ...wide, delay: t + 2.6, gain: 0.8, reverb: 0.35, rateVar: 0.02 });
    for (let i = 0, at = 3; i < 7; i++) {
      this.play('rock_hit', { ...far(25 + Math.random() * 50), delay: t + at, gain: 0.55 - 0.05 * i, rateVar: 0.25, lowpass: 3400 });
      at += 0.5 + Math.random() * 0.5 + i * 0.22;
    }
    this.play('debris_rattle', { ...far(30), delay: t + 3.1, gain: 0.8 });
    this.play('debris_rattle', { ...far(55), delay: t + 5.4, gain: 0.55, rate: 0.9 });
  }

  private sunHum: LoopHandle = DEAD_LOOP;

  sunfallGrab(pos: THREE.Vector3) {
    return this.score('sunfall_grab', { pos, gain: 0.88, refDistance: 96, reverb: 0.24 });
  }

  sunfallHold(pos: THREE.Vector3) {
    this.sunHum.stop(0.10);
    this.sunHum = this.darken(this.loop('accent_sunfall_hold', { pos, gain: 0.34, refDistance: 8, reverb: 0.18 }));
    return this.sunHum;
  }

  sunfallThrow(pos: THREE.Vector3) {
    this.sunHum.stop(0.08);
    this.score('sunfall_throw', { pos, gain: 0.87, refDistance: 24, reverb: 0.22 });
  }

  sunfallImpact(pos: THREE.Vector3) {
    this.spellTails.get('sunfall_throw')?.(0.045);
    this.scare(3, pos);
    this.score('sunfall_impact', { pos, gain: 1.24, refDistance: 78, reverb: 0.32, echo: 0.4 });
    this.play('explosion_sub', { pos, gain: 0.9, rate: 0.75, refDistance: 78, reverb: 0.25, delay: 0.035 });
    this.play('thump_deep', { pos, gain: 0.7, rate: 0.7, refDistance: 78, reverb: 0.3, delay: 0.035 });
    this.tone('sine', 62, 26, 1.6, 0.55 * this.dist(pos, 78), 0.035);
    this.answer(pos, 0.035, 78, 0.4);
  }

  /** Any spell leaving the staff or the hand: a snap, the whoosh, and air settling after it. */
  cast(pos?: THREE.Vector3 | null) {
    const d = this.dist(pos);
    this.grains(5, 0.03, 0.1 * d, 0, 1800, 5200);
    this.tone('triangle', 520, 190, 0.07, 0.06 * d);
    this.play('magic_whoosh', { pos, gain: 0.6, rateVar: 0.12, reverb: 0.4 });
    this.noise(0.55, 'highpass', 4200, 7000, 0.03 * d, 0.5, 0.2, 0.05);
  }

  // ------------------------------------------------------------------ monsters

  monsterStep(pos: THREE.Vector3) {
    this.giantPos = { x: pos.x, y: pos.y, z: pos.z };
    this.giantAt = performance.now() / 1000;
    // The low-pass takes the metal out of the heavier takes: stone on earth.
    this.play('stomp', { pos, gain: 1.4, rateVar: 0.1, reverb: 0.45, echo: 0.15, lowpass: 420, rate: 0.62 });
    this.play('thump_deep', { pos, gain: 0.7, rate: 0.8, reverb: 0.4 });
  }
  /** The giant's voice: a growl pitched far down. */
  monsterGrowl(_kind: string, pos: THREE.Vector3) {
    this.play('growl', { pos, gain: 1.1, rate: 0.5, rateVar: 0.08, reverb: 0.6 });
  }
  monsterHit(_kind: string, pos: THREE.Vector3) {
    this.throttled('hitgolem', 0.07, 'rock_hit', { pos, gain: 0.8, rate: 0.8, rateVar: 0.15 });
  }
  /** It comes apart: stone on stone, a last groan, then the rubble landing. */
  monsterDeath(_kind: string, pos: THREE.Vector3) {
    this.scare(1.5, pos);
    this.giantAt = -99;
    this.play('stone_crumble', { pos, gain: 1.3, rate: 0.6, reverb: 0.6 });
    this.play('growl', { pos, gain: 1, rate: 0.4, reverb: 0.7 });
    this.play('rock_impact', { pos, gain: 1.1, rate: 0.7, delay: 0.25, reverb: 0.5 });
    this.play('explosion_sub', { pos, gain: 1, rate: 0.7, delay: 0.1, reverb: 0.4 });
    this.play('debris_rattle', { pos, gain: 0.8, delay: 0.6, reverb: 0.4 });
    this.tone('sine', 50, 22, 1.6, 0.7 * this.dist(pos), 0.05);
  }
  monsterSlam(pos: THREE.Vector3) {
    this.scare(1.2, pos);
    this.play('rock_impact', { pos, gain: 1.1, rateVar: 0.1, reverb: 0.5, echo: 0.3 });
    this.play('thump_deep', { pos, gain: 0.8 });
    this.tone('sine', 70, 30, 0.5, 0.5 * this.dist(pos));
  }
  // ------------------------------------------------------------------ player

  /** What the player stands on, worked out from where the ears are. */
  private surface(inWater?: boolean): Surface {
    const { x, y, z } = this.ears;
    const ground = buildWorld().height(x, z), feet = y - EARS_UP;
    return surfaceAt(x, z, feet - ground, inWater ?? (ground < WATER_LEVEL - 0.2 && feet < WATER_LEVEL + 0.1));
  }

  /** A place by the player's feet, `side` metres to the right (negative: left) and a little ahead. */
  private foot(side: number): THREE.Vector3 {
    const f = this.earsFwd;
    return { x: this.ears.x - f.z * side + f.x * 0.25, y: this.ears.y - EARS_UP + 0.05, z: this.ears.z + f.x * side + f.z * 0.25 } as unknown as THREE.Vector3;
  }

  /** One foot coming down on a surface: `gain` and `rate` scale the weight (a sprint, a landing). */
  private footfall(on: Surface, pos: THREE.Vector3, gain: number, rate: number) {
    const base = { pos, reverb: 0.08 };
    const short = (a: number, b: number): [number, number][] => [[0, 1], [a, 0.45], [b, 0.001]];
    if (on === 'grass') {
      this.play('step_grass', { ...base, gain: 0.32 * gain, rate, rateVar: 0.14, lowpass: 5000 + Math.random() * 7000 });
    } else if (on === 'path') {
      // Packed earth: the same foot, duller, and the grit it turns over.
      this.play('step_grass', { ...base, gain: 0.3 * gain, rate: 0.82 * rate, rateVar: 0.1, lowpass: 3200 });
      this.play('debris_rattle', { ...base, gain: 0.6 * gain, rate: (1.1 + Math.random() * 0.5) * rate, rateVar: 0, offset: 0.3 + Math.random() * 2.2, highpass: 900, shape: short(0.05, 0.17) });
    } else if (on === 'stone') {
      // A sole on stone: the knock of a stone hit, small and high, and a little of the shoe.
      this.play('rock_hit', { ...base, gain: 0.5 * gain, rate: (1.5 + Math.random() * 0.5) * rate, rateVar: 0, highpass: 250, reverb: 0.14, shape: short(0.05, 0.2) });
      this.play('step_grass', { ...base, gain: 0.16 * gain, rate: 1.15 * rate, lowpass: 2500 });
    } else if (on === 'wood') {
      // Planks: a hollow knock, and now and then one creaks.
      this.play('hit_3', { ...base, gain: 0.28 * gain, rate: 1.5 * rate, rateVar: 0.1, lowpass: 1100, shape: short(0.05, 0.16) });
      this.tone('sine', (150 + Math.random() * 30) * rate, 90, 0.09, 0.11 * gain);
      if (Math.random() < 0.2) this.play('wood_creak', { ...base, gain: 0.07 * gain, rate: 1.2 + Math.random() * 0.3, reverb: 0.1 });
    } else {
      // Shallow water: the foot under it, and what it throws up (a moment of the creek).
      this.play('step_grass', { ...base, gain: 0.24 * gain, rate: 0.7 * rate, lowpass: 900, reverb: 0.1 });
      this.play('amb_water_loop', { ...base, gain: 0.4 * gain, rate: 1.2 + Math.random() * 0.4, rateVar: 0, offset: Math.random() * 10, highpass: 500, reverb: 0.12, shape: [[0, 1], [0.08, 0.7], [0.4, 0.001]] });
      this.noise(0.18, 'bandpass', 1100, 3200, 0.03 * gain, 0.8, 0.008, 0, false);
    }
  }

  /**
   * A footstep. The engine works out the surface (grass, path, stone, shallow water) from
   * where the player is and a sprint from how fast the steps come; a caller that knows
   * better can pass both. Feet alternate left and right.
   */
  step(inWater: boolean, surface?: Surface, sprint?: boolean) {
    const now = performance.now() / 1000;
    const gap = now - this.lastStepAt;
    this.lastStepAt = now;
    const m = stepMix(this.stepN++, sprint ?? sprinting(gap, inWater));
    const pos = this.foot(0.4 * m.side);
    this.footfall(surface ?? this.surface(inWater), pos, m.gain, m.rate);
    if (m.thud) this.tone('sine', 92, 52, 0.08, 0.035);
    // The robe moves with the stride: not on every step, more at a run.
    if (Math.random() < (m.thud ? 0.5 : 0.25)) this.play('jump', { pos, gain: 0.05 + 0.03 * m.thud, rate: 1.1 + Math.random() * 0.5, offset: Math.random() * 0.2, reverb: 0.05, shape: [[0, 1], [0.12, 0.5], [0.3, 0.001]] });
  }

  /** A dash along the ground: the robe snapping taut, the air closing behind, a push underneath. */
  dash() {
    this.play('accent_move_dash', { gain: 0.7, rateVar: 0.06, reverb: 0.12 });
    this.play('jump', { gain: 0.4, rate: 0.75, rateVar: 0.08, reverb: 0.1 });
    this.tone('sine', 110, 58, 0.18, 0.07);
  }

  /** A second jump in the air: lighter than the first, with glass in it. */
  airJump() {
    this.play('accent_move_hop', { gain: 0.6, rateVar: 0.04, reverb: 0.3 });
    this.play('jump', { gain: 0.22, rate: 1.3, rateVar: 0.08, reverb: 0.1 });
  }

  jump() {
    this.play('jump', { gain: 0.4, reverb: 0.1 });
    this.noise(0.16, 'bandpass', 500, 1500, 0.02, 0.8, 0.04, 0, false);
  }

  /** Landing at `speed` m/s: a thud that grows with the fall, both feet on whatever is there, and the robe settling. */
  land(speed: number) {
    const m = landMix(speed);
    this.play('land', { gain: m.gain, rate: m.rate, rateVar: 0.05, reverb: 0.15 });
    const on = this.surface();
    this.footfall(on, this.foot(-0.3), 0.9 + 0.7 * m.hard, 0.95 - 0.1 * m.hard);
    this.footfall(on, this.foot(0.3), 0.8 + 0.6 * m.hard, 0.9 - 0.1 * m.hard);
    this.play('jump', { gain: m.cloth, rate: 0.8, rateVar: 0.1, delay: 0.04, reverb: 0.1 });
    if (m.sub > 0) {
      this.tone('sine', 88, 40, 0.2, 0.22 * m.sub);
      this.play('thump_deep', { gain: 0.35 * m.sub, rate: 1.35, reverb: 0.2, duration: 0.3 });
    }
  }
  hurt() {
    this.play('hurt', { gain: 0.8, rateVar: 0.08, reverb: 0.2 });
    this.play('hit', { gain: 0.6, rate: 0.8 });
  }
  death() {
    this.play('hurt', { gain: 0.9, rate: 0.7, reverb: 0.6 });
    this.tone('sine', 220, 55, 1.4, 0.25);
  }
  wave() {
    this.play('growl', { gain: 0.5, rate: 0.6, reverb: 0.9 });
    this.play('rune_chime', { gain: 0.4, rate: 0.5, reverb: 0.8 });
  }
}

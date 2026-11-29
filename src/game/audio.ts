// Sound. Recorded samples (CC0, see public/audio/CREDITS.txt) are layered per event, placed
// in 3D with HRTF panners, sent partly to a generated outdoor reverb, and limited on the
// master bus. Every play varies pitch and level a little so repeats never sound identical.
// Nothing is created or downloaded until the first user gesture (unlock), so the page is
// silent until the player clicks or presses a key. If a sample is missing or still
// loading, a small synthesized stand-in plays for the main spell sounds.

import type * as THREE from 'three';

interface ManifestEntry {
  file: string;
  duration: number;
  loop?: boolean;
  channels?: number;
}

export interface PlayOptions {
  pos?: THREE.Vector3 | null;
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
}

export interface LoopHandle {
  setGain(g: number, time?: number): void;
  setRate(r: number, time?: number): void;
  setPos(p: THREE.Vector3): void;
  stop(fade?: number): void;
  readonly alive: boolean;
}

const VOLUME_KEY = 'wristcast.volume';
const MUTE_KEY = 'wristcast.muted';
const MAX_VOICES = 36;
const DEAD_LOOP: LoopHandle = { setGain() {}, setRate() {}, setPos() {}, stop() {}, alive: false };

/**
 * Which sound event belongs to which developer-mode slot (see src/dev/overrides.ts). A
 * custom file in a slot replaces everything that event plays; a slot volume scales it.
 */
export const SLOT_METHODS: Record<string, string> = {
  'cleave.ready': 'blade', 'cleave.cast': 'slash',
  'fireball.cast': 'fireLaunch', 'fireball.impact': 'explosion',
  'freeze.cast': 'frost', 'freeze.impact': 'shatter',
  'meteor.charge': 'meteorCall', 'meteor.cast': 'meteorFall', 'meteor.impact': 'meteorImpact',
  'singularity.cast': 'singularityHum', 'singularity.impact': 'singularityCollapse',
  'tornado.cast': 'tornadoLoop', 'growth.cast': 'growth',
  'vortex.charge': 'vortexHold', 'vortex.cast': 'vortexThrow', 'vortex.impact': 'vortexBurst',
  'storm.charge': 'stormCrackle', 'storm.cast': 'stormStrike',
  'sunlance.charge': 'sunlanceCharge', 'sunlance.cast': 'sunlanceBeam',
  'star.charge': 'starGather', 'star.cast': 'starThrow', 'star.impact': 'starImpact',
};

/** Slots whose sound goes on for as long as the spell does: a custom file there is looped. */
export const LOOP_SLOTS = ['singularity.cast', 'tornado.cast', 'vortex.charge', 'storm.charge'];

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private dry: GainNode | null = null;
  private wet: GainNode | null = null;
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
  private ambient: { wind: LoopHandle; birds: LoopHandle; water: LoopHandle; crackle: LoopHandle } | null = null;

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
    this.master.connect(limiter).connect(ctx.destination);
    // A meter after the limiter: the tests read it to prove sound really comes out.
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 512;
    limiter.connect(this.meter);
    this.dry = ctx.createGain();
    this.dry.connect(this.master);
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
      this.manifest = json.files ?? {};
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
    // Loops and held sounds are let go after a moment.
    if (out && typeof out === 'object' && 'stop' in out) setTimeout(() => (out as LoopHandle).stop(0.3), 2600);
    else if (typeof out === 'function') setTimeout(() => (out as (f?: number) => void)(0.3), 4500);
    return this.played > before;
  }

  setMuted(m: boolean) {
    this.muted = m;
    try {
      localStorage.setItem(MUTE_KEY, m ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.03);
  }

  setVolume(v: number) {
    this.volume = Math.max(0, Math.min(1, v));
    try {
      localStorage.setItem(VOLUME_KEY, String(this.volume));
    } catch {
      /* ignore */
    }
    if (this.master && this.ctx && !this.muted) this.master.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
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

  private panner(pos: THREE.Vector3) {
    const p = this.ctx!.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 7;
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
    if (own) o = { pos: o.pos, reverb: o.reverb, gain: 0.85, rate: 1, rateVar: 0 };
    const buf = own ?? this.pick(name);
    if (!buf) return false;
    if (this.voices >= MAX_VOICES) return true;
    const t = ctx.currentTime + (o.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = (o.rate ?? 1) * (1 + (Math.random() * 2 - 1) * (o.rateVar ?? 0.06));
    const g = ctx.createGain();
    const level = (o.gain ?? 1) * (own ? 1 : 0.88 + Math.random() * 0.24) * this.volumeNow();
    g.gain.value = level;
    let node: AudioNode = src;
    if (o.lowpass) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = o.lowpass;
      node = node.connect(f);
    }
    node = node.connect(g);
    if (o.pos) node = node.connect(this.panner(o.pos));
    node.connect(this.dry);
    const send = o.reverb ?? 0.25;
    if (send > 0) {
      const s = ctx.createGain();
      s.gain.value = send;
      node.connect(s).connect(this.wet);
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
    if (o.duration) {
      g.gain.setValueAtTime(level, t + o.duration);
      g.gain.linearRampToValueAtTime(0, t + o.duration + 0.15);
      src.stop(t + o.duration + 0.2);
    }
    return true;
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
    if (own) o = { pos: o.pos, reverb: o.reverb, gain: 0.8, rate: 1 };
    const buf = own ?? (ctx ? this.pick(name) : null);
    if (!ctx || !buf || !this.dry || !this.wet) return DEAD_LOOP;
    const vol = this.volumeNow();
    const out = ctx.createGain();
    out.gain.value = 0;
    out.gain.setTargetAtTime((o.gain ?? 1) * vol, ctx.currentTime, 0.15);
    let pan: PannerNode | null = null;
    let node: AudioNode = out;
    if (o.pos) node = node.connect((pan = this.panner(o.pos)));
    node.connect(this.dry);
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
    this.ambient = {
      wind: this.loop('amb_wind_loop', { gain: 0.3, reverb: 0 }),
      birds: this.loop('amb_birds_loop', { gain: 0.16, reverb: 0.1 }),
      water: this.loop('amb_water_loop', { gain: 0, reverb: 0.05 }),
      crackle: this.loop('fire_crackle_loop', { gain: 0, reverb: 0.1 }),
    };
  }

  /**
   * `water` 0..1: how close the river or lake is. `height` lifts the wind on hilltops.
   * `burning` 0..1: how hot the grass under the player is (crackle of a grass fire).
   */
  setAmbience(water: number, speed: number, height: number, burning = 0) {
    const a = this.ambient;
    if (!a) return;
    a.crackle.setGain(0.55 * burning, 0.4);
    a.water.setGain(0.5 * water * water, 0.3);
    a.wind.setGain(0.24 + Math.min(0.3, height * 0.012) + Math.min(0.12, speed * 0.012), 0.5);
  }

  // ------------------------------------------------------------------ synthesized stand-ins

  private noise(dur: number, filter: BiquadFilterType, f0: number, f1: number, gain: number, q = 1, attack = 0.005) {
    if (!this.ctx || !this.dry || !this.noiseBuf) return;
    if (this.slot && this.custom.has(this.slot)) return;
    gain *= this.volumeNow();
    const t = this.ctx.currentTime;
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
    if (this.wet) g.connect(this.wet);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  /** A sine sweep: used for sub-bass weight under impacts, which small samples lack. */
  private tone(type: OscillatorType, f0: number, f1: number, dur: number, gain: number, delay = 0) {
    if (!this.ctx || !this.dry || this.ctx.state !== 'running') return;
    // The synthesized layers belong to the default sound: silent under a custom file.
    if (this.slot && this.custom.has(this.slot)) return;
    gain *= this.volumeNow();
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

  private dist(pos?: THREE.Vector3 | null) {
    // Sub-bass layers are not panned; scale them by distance instead.
    if (!pos || !this.ctx) return 1;
    const l = this.ctx.listener;
    const lx = l.positionX ? l.positionX.value : 0, ly = l.positionY ? l.positionY.value : 0, lz = l.positionZ ? l.positionZ.value : 0;
    const d = Math.hypot(pos.x - lx, pos.y - ly, pos.z - lz);
    return 7 / (7 + 1.15 * Math.max(0, d - 7));
  }

  // ------------------------------------------------------------------ UI and casting

  select() {
    if (!this.play('ui_select', { gain: 0.5, reverb: 0.05 })) this.tone('sine', 660, 990, 0.12, 0.06);
  }

  /** The hum of a charging spell. `rate` rises with the charge. */
  chargeLoop(): LoopHandle {
    return this.loop('magic_charge', { gain: 0.5, reverb: 0.3 });
  }

  blade() {
    if (!this.play('blade_ring', { gain: 0.35, rate: 1.2 })) this.tone('sine', 520, 1400, 0.25, 0.08);
  }

  slash() {
    const ok = this.play('slash', { gain: 0.9, rateVar: 0.1, reverb: 0.35 });
    this.play('magic_whoosh', { gain: 0.45, rate: 1.4, reverb: 0.4 });
    this.play('blade_ring', { gain: 0.25, rate: 0.8, delay: 0.03, reverb: 0.5 });
    if (!ok) this.noise(0.28, 'bandpass', 1200, 6000, 0.35, 1.5, 0.01);
  }

  /** Stone breaking. `size` grows with the number of pieces cut or thrown. */
  crack(size = 1, pos?: THREE.Vector3 | null) {
    const k = Math.min(2, size);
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

  fireLaunch(pos?: THREE.Vector3 | null) {
    const ok = this.play('fire_whoosh', { pos, gain: 0.9, reverb: 0.3 });
    this.play('magic_whoosh', { pos, gain: 0.4, rate: 0.8 });
    this.tone('sine', 90, 50, 0.35, 0.18 * this.dist(pos));
    if (!ok) this.noise(0.45, 'bandpass', 400, 1500, 0.3, 0.8, 0.03);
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
    const ok = this.play(big ? 'explosion_big' : 'explosion', { pos, gain: Math.min(1.5, 0.95 + scale * 0.2), rate: big ? 0.9 : 1 / Math.sqrt(Math.max(0.6, scale)), reverb: 0.55 });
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

  frost(pos?: THREE.Vector3 | null) {
    const ok = this.play('frost_wind', { pos, gain: 0.8, reverb: 0.4, duration: 1.7, offset: Math.random() * 6 });
    this.play('ice_shimmer', { pos, gain: 0.6, reverb: 0.6 });
    // Crystalline sparkle on top: small bells, pitched up, a few milliseconds apart.
    for (let i = 0; i < 4; i++) this.play('rune_chime_2', { pos, gain: 0.22, rate: 1.7 + i * 0.28, rateVar: 0.03, delay: i * 0.07, reverb: 0.7 });
    this.play('ice_crack', { pos, gain: 0.5, delay: 0.25, rateVar: 0.12, reverb: 0.5 });
    this.play('magic_whoosh', { pos, gain: 0.35, rate: 1.6 });
    if (!ok) this.noise(0.9, 'highpass', 3000, 9000, 0.18, 0.5, 0.05);
  }

  /** Ice forming on something. */
  freezeHit(pos: THREE.Vector3) {
    this.throttled('freezeHit', 0.12, 'ice_crack', { pos, gain: 0.4, rate: 1.3, rateVar: 0.2, reverb: 0.5 });
  }

  shatter(pos?: THREE.Vector3 | null) {
    const ok = this.throttled('shatter', 0.06, 'ice_shatter', { pos, gain: 0.8, rateVar: 0.12, reverb: 0.45 });
    this.throttled('shatterCrack', 0.15, 'ice_crack', { pos, gain: 0.5, rate: 0.85 });
    if (!ok && !this.buffers.size) this.noise(0.4, 'highpass', 5000, 2500, 0.35, 1);
  }

  // ------------------------------------------------------------------ the big spells

  /** Rune circles forming in the sky: a rising drone and three chimes. */
  meteorCall(pos: THREE.Vector3) {
    // Two voices a fifth apart, then three bells rising as the circles open.
    this.play('choir_drone', { pos, gain: 0.9, reverb: 0.8, rate: 1, rateVar: 0, duration: 2.4 });
    this.play('choir_drone_2', { pos, gain: 0.8, reverb: 0.8, rate: 1.5, rateVar: 0, duration: 2.4 });
    this.play('suction', { pos, gain: 0.6, reverb: 0.5, rate: 1.9 });
    for (let i = 0; i < 4; i++) this.play('rune_chime_3', { pos, gain: 0.6, delay: 0.05 + i * 0.22, rate: 0.7 + i * 0.17, rateVar: 0.01, reverb: 0.7 });
    this.tone('sine', 55, 110, 1.7, 0.2 * this.dist(pos));
  }

  meteorFall(pos: THREE.Vector3) {
    this.play('meteor_whoosh', { pos, gain: 1, reverb: 0.4, rate: 1.6 });
    this.play('meteor_whistle', { pos, gain: 0.5, rate: 2.2, reverb: 0.4 });
    this.play('fire_whoosh', { pos, gain: 0.7, rate: 0.55 });
  }

  meteorImpact(pos: THREE.Vector3) {
    this.explosion(pos, 2);
    this.play('rock_impact', { pos, gain: 1.2, rate: 0.8, reverb: 0.6 });
    this.play('stone_crumble', { pos, gain: 0.8, delay: 0.35, rate: 0.8, reverb: 0.5 });
    this.tone('sine', 46, 22, 2.2, 0.8 * this.dist(pos), 0.02);
  }

  /** Black hole: a sub-bass hum that climbs while it feeds. Returns the loop to move and stop. */
  singularityHum(pos: THREE.Vector3): LoopHandle {
    this.play('suction', { pos, gain: 0.9, reverb: 0.4 });
    this.play('magic_whoosh_3', { pos, gain: 0.5, rate: 0.6, reverb: 0.5 });
    return this.loop('drone_low', { pos, gain: 1.3, rate: 0.7, reverb: 0.4 });
  }

  singularityCollapse(pos: THREE.Vector3) {
    this.play('suction_2', { pos, gain: 0.9, rate: 2.2, reverb: 0.3 });
    this.play('thump_deep', { pos, gain: 1.3, rate: 0.7, delay: 0.3, reverb: 0.6 });
    this.play('explosion_sub', { pos, gain: 1.2, rate: 0.7, delay: 0.3, reverb: 0.4 });
    this.play('explosion', { pos, gain: 0.7, rate: 0.7, delay: 0.32, reverb: 0.6 });
    this.tone('sine', 150, 24, 0.9, 0.8 * this.dist(pos), 0.28);
  }

  tornadoLoop(pos: THREE.Vector3): LoopHandle {
    this.play('fire_whoosh', { pos, gain: 0.8, rate: 0.7 });
    return this.loop('wind_howl_loop', { pos, gain: 1.1, reverb: 0.3 });
  }

  growth(pos: THREE.Vector3) {
    this.play('heal_sparkle', { pos, gain: 0.8, reverb: 0.6 });
    this.play('leaves_rustle', { pos, gain: 0.8, reverb: 0.3 });
    this.play('ice_shimmer', { pos, gain: 0.25, rate: 0.6, delay: 0.3, reverb: 0.7 });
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
    this.play('vortex_orb', { pos, gain: 0.54, reverb: 0.35, rateVar: 0.03 });
    this.play('magic_whoosh', { pos, gain: 0.35, rate: 0.8 });
    return this.loop('vortex_orb_loop', { pos, gain: 0.5, rate: 1.3, reverb: 0.25 });
  }

  vortexHit(pos: THREE.Vector3) {
    this.throttled('vortexHit', 0.12, 'hit', { pos, gain: 0.6, rate: 0.75 });
    this.throttled('vortexThump', 0.12, 'thump_deep', { pos, gain: 0.45, rate: 1.4, reverb: 0.3 });
  }

  vortexBurst(pos: THREE.Vector3) {
    this.play('vortex_orb', { pos, gain: 0.5, rate: 1.45, offset: 0.9, duration: 1.5, reverb: 0.5 });
    this.play('explosion_sub', { pos, gain: 0.8, rate: 1.2, reverb: 0.3 });
    this.play('debris_rattle', { pos, gain: 0.45, delay: 0.2 });
    this.tone('sine', 110, 40, 0.5, 0.4 * this.dist(pos));
  }

  /** Storm Edge selected: lightning worrying at the hand. -15.3 LUFS file, target -28 (it never stops). */
  stormCrackle(): LoopHandle {
    return this.loop('storm_edge_loop', { gain: 0.23, reverb: 0.15 });
  }

  /** The dash and the strike. -11.3 LUFS file, target -17. */
  stormStrike(pos: THREE.Vector3 | null) {
    this.play('storm_edge_strike', { gain: 0.52, reverb: 0.4, rateVar: 0.03 });
    this.play('slash', { gain: 0.55, rate: 0.8 });
    this.play('explosion_sub', { pos, gain: 0.7, rate: 1.35, delay: 0.14, reverb: 0.3 });
    this.play('ice_crack', { pos, gain: 0.4, rate: 0.7, delay: 0.14, reverb: 0.5 });
    this.tone('sine', 140, 45, 0.35, 0.35, 0.12);
  }

  /** Sunlance building: the last 2.8 s of the rise. -13.4 LUFS file, target -20. Returns its stop. */
  sunlanceCharge(): (fade?: number) => void {
    return this.playStop('sunlance_charge', { gain: 0.47, reverb: 0.3, offset: 3.4, rateVar: 0 });
  }

  /** The beam itself, for about two seconds. -11.9 LUFS file, target -16: the loudest thing but a blast. */
  sunlanceBeam(pos: THREE.Vector3, seconds: number): LoopHandle {
    this.play('sunlance_beam', { gain: 0.62, reverb: 0.45, duration: seconds + 0.5, rateVar: 0 });
    this.play('fire_whoosh', { pos, gain: 0.6, rate: 0.55, reverb: 0.4 });
    this.tone('sine', 62, 48, seconds, 0.3);
    return this.loop('fire_loop', { pos, gain: 0.7, rate: 1.3, reverb: 0.3 });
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
    this.explosion(pos, 2.6);
    this.play('explosion_big', { pos, gain: 1.2, rate: 0.7, delay: 0.08, reverb: 0.7 });
    this.play('gathering_star', { pos, gain: 0.6, rate: 1.6, reverb: 0.9 });
    this.play('stone_crumble', { pos, gain: 0.8, delay: 0.5, rate: 0.7, reverb: 0.5 });
    this.tone('sine', 40, 18, 3, 0.85 * this.dist(pos), 0.02);
  }

  cast(pos?: THREE.Vector3 | null) {
    this.play('magic_whoosh', { pos, gain: 0.6, rateVar: 0.12, reverb: 0.4 });
  }

  // ------------------------------------------------------------------ monsters

  monsterStep(pos: THREE.Vector3) {
    // The low-pass takes the metal out of the heavier takes: stone on earth.
    this.play('stomp', { pos, gain: 1.1, rateVar: 0.12, reverb: 0.3, lowpass: 520, rate: 0.85 });
  }
  monsterGrowl(kind: string, pos: THREE.Vector3) {
    if (kind === 'wisp') this.play('wisp', { pos, gain: 0.5, rateVar: 0.2, reverb: 0.5 });
    else this.play('growl', { pos, gain: kind === 'golem' ? 0.9 : 0.55, rate: kind === 'golem' ? 0.72 : 1.35, rateVar: 0.1, reverb: 0.45 });
  }
  monsterHit(kind: string, pos: THREE.Vector3) {
    this.throttled(`hit${kind}`, 0.07, kind === 'golem' ? 'rock_hit' : 'hit', { pos, gain: 0.7, rate: kind === 'wisp' ? 1.5 : 1, rateVar: 0.15 });
  }
  monsterDeath(kind: string, pos: THREE.Vector3) {
    if (kind === 'golem') {
      this.play('stone_crumble', { pos, gain: 1.1, rate: 0.8, reverb: 0.5 });
      this.play('growl', { pos, gain: 0.8, rate: 0.55, reverb: 0.6 });
      this.play('rock_impact', { pos, gain: 0.8, delay: 0.2 });
    } else if (kind === 'wisp') {
      this.play('ice_shatter', { pos, gain: 0.45, rate: 1.5, reverb: 0.5 });
      this.play('wisp', { pos, gain: 0.6, rate: 1.4, reverb: 0.6 });
    } else {
      this.play('monster_death', { pos, gain: 0.9, rateVar: 0.1, reverb: 0.6 });
      this.play('leaves_rustle', { pos, gain: 0.5, delay: 0.2 });
    }
  }
  monsterSlam(pos: THREE.Vector3) {
    this.play('rock_impact', { pos, gain: 1.1, rateVar: 0.1, reverb: 0.5 });
    this.play('thump_deep', { pos, gain: 0.8 });
    this.tone('sine', 70, 30, 0.5, 0.5 * this.dist(pos));
  }
  monsterZap(pos: THREE.Vector3) {
    this.play('bolt_shot', { pos, gain: 0.5, rate: 1.6, rateVar: 0.15 });
  }
  monsterBolt(pos: THREE.Vector3) {
    this.play('bolt_shot', { pos, gain: 0.8, rateVar: 0.1, reverb: 0.4 });
  }
  monsterBoltHit(pos: THREE.Vector3) {
    this.play('hit', { pos, gain: 0.6, rate: 0.8 });
    this.play('magic_whoosh', { pos, gain: 0.3, rate: 1.8 });
  }

  // ------------------------------------------------------------------ player

  step(inWater: boolean) {
    if (inWater) this.play('step_grass', { gain: 0.3, rate: 0.7, lowpass: 900, reverb: 0.1 });
    else this.play('step_grass', { gain: 0.32, rateVar: 0.14, reverb: 0.08 });
  }
  jump() {
    this.play('jump', { gain: 0.4, reverb: 0.1 });
  }
  land(speed: number) {
    this.play('land', { gain: Math.min(0.9, 0.3 + speed * 0.04), reverb: 0.15 });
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

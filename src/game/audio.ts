// All sounds are synthesized with WebAudio. The context is created on the first user
// gesture, so the game is silent until the player clicks or presses a key.

export class Sfx {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  muted = false;

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      return;
    }
    const AC = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.6;
    const comp = this.ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(this.ctx.destination);
    const len = this.ctx.sampleRate * 1.5;
    this.noiseBuf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  }

  get ready() {
    return !!this.ctx;
  }

  setMuted(m: boolean) {
    this.muted = m;
    if (this.master && this.ctx) this.master.gain.setTargetAtTime(m ? 0 : 0.6, this.ctx.currentTime, 0.02);
  }

  private noise(dur: number, filter: BiquadFilterType, f0: number, f1: number, gain: number, q = 1, attack = 0.005) {
    if (!this.ctx || !this.master || !this.noiseBuf) return;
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
    src.connect(f).connect(g).connect(this.master);
    src.start(t, Math.random());
    src.stop(t + dur + 0.05);
  }

  private tone(type: OscillatorType, f0: number, f1: number, dur: number, gain: number, delay = 0) {
    if (!this.ctx || !this.master) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  blade() {
    this.tone('sine', 520, 1400, 0.25, 0.08);
    this.noise(0.3, 'bandpass', 3000, 7000, 0.06, 4);
  }
  slash() {
    this.noise(0.28, 'bandpass', 1200, 6000, 0.35, 1.5, 0.01);
    this.tone('triangle', 900, 300, 0.2, 0.08);
  }
  crack(size = 1) {
    this.noise(0.35 + size * 0.2, 'lowpass', 1800, 120, 0.4, 0.8);
    this.tone('sine', 140, 50, 0.35, 0.25 * Math.min(1, size));
  }
  fireLaunch() {
    this.noise(0.45, 'bandpass', 400, 1500, 0.3, 0.8, 0.03);
    this.tone('sawtooth', 120, 260, 0.3, 0.05);
  }
  explosion() {
    this.noise(1.2, 'lowpass', 2400, 60, 0.9, 0.7, 0.004);
    this.tone('sine', 90, 30, 0.9, 0.5);
  }
  freezeCharge() {
    this.tone('sine', 880, 1320, 0.4, 0.04);
  }
  frost() {
    this.noise(0.9, 'highpass', 3000, 9000, 0.18, 0.5, 0.05);
    [1568, 2093, 2637, 3136].forEach((f, i) => this.tone('sine', f, f * 1.01, 0.6, 0.05, i * 0.06));
  }
  shatter() {
    this.noise(0.4, 'highpass', 5000, 2500, 0.35, 1);
    for (let i = 0; i < 5; i++) this.tone('triangle', 2500 + Math.random() * 3000, 2000, 0.12, 0.05, i * 0.03);
  }
  select() {
    this.tone('sine', 660, 990, 0.12, 0.06);
  }
}

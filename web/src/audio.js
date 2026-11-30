// Small procedural Web Audio synth (no audio files).

export class Sfx {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.master = null;
  }

  unlock() {
    if (this.ctx) {
      if (this.ctx.state === "suspended") this.ctx.resume();
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = 0.5;
    this.master.connect(this.ctx.destination);
  }

  toggleMute() {
    this.muted = !this.muted;
    if (this.master) this.master.gain.value = this.muted ? 0 : 0.5;
    return this.muted;
  }

  _tone(freq, dur, { type = "sine", gain = 0.25, slide = 0, delay = 0 } = {}) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + delay;
    const o = this.ctx.createOscillator();
    const g = this.ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * slide), t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(gain, t + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  _noise(dur, { gain = 0.2, freq = 800, q = 0.8, delay = 0 } = {}) {
    if (!this.ctx || this.muted) return;
    const t = this.ctx.currentTime + delay;
    const len = Math.floor(this.ctx.sampleRate * dur);
    const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    const f = this.ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.value = freq;
    f.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.value = gain;
    src.connect(f).connect(g).connect(this.master);
    src.start(t);
  }

  release() {
    this._tone(520, 0.08, { type: "triangle", gain: 0.12, slide: 0.6 });
  }

  land(intensity = 1) {
    this._noise(0.18, { gain: 0.25 * intensity, freq: 180, q: 0.7 });
    this._tone(110, 0.16, { type: "sine", gain: 0.22 * intensity, slide: 0.6 });
  }

  perfect(combo) {
    const base = 523.25 * 2 ** (Math.min(combo, 8) / 12);
    this._tone(base, 0.18, { type: "triangle", gain: 0.18 });
    this._tone(base * 1.5, 0.22, { type: "sine", gain: 0.12, delay: 0.06 });
  }

  miss() {
    this._tone(220, 0.4, { type: "sawtooth", gain: 0.08, slide: 0.4 });
  }

  collapse() {
    this._noise(1.4, { gain: 0.35, freq: 120, q: 0.5 });
    this._tone(70, 1.2, { type: "sine", gain: 0.3, slide: 0.5 });
  }

  victory() {
    [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this._tone(f, 0.3, { type: "triangle", gain: 0.15, delay: i * 0.11 }));
  }

  click() {
    this._tone(880, 0.04, { type: "square", gain: 0.04 });
  }
}

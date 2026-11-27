/**
 * Zero-asset procedural Web Audio API sound engine for Pastel Skyline.
 * Produces soft ceramic/marimba tones with a pentatonic combo progression.
 */
const PENTATONIC_HZ = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25, 783.99];

export class SoundEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
  }

  _ensureContext() {
    if (this.muted) return null;
    if (!this.ctx && typeof window !== "undefined") {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  toggleMute() {
    this.muted = !this.muted;
    return this.muted;
  }

  _tone(freq, duration = 0.22, type = "sine", gainPeak = 0.14, delay = 0) {
    const ctx = this._ensureContext();
    if (!ctx) return;

    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playPerfect(combo, blockType = "standard") {
    const idx = Math.min(PENTATONIC_HZ.length - 1, Math.max(0, combo - 1));
    const freq = PENTATONIC_HZ[idx];
    this._tone(freq, 0.34, "triangle", 0.16);
    this._tone(freq * 2, 0.2, "sine", 0.05, 0.02);
    if (blockType === "atrium") {
      this._tone(freq * 1.5, 0.28, "sine", 0.07, 0.04);
    }
  }

  playSlice(blockType = "standard") {
    this._tone(165, 0.14, "triangle", 0.13);
    this._tone(110, 0.18, "sine", 0.09, 0.03);
    if (blockType === "atrium") {
      this._tone(587.33, 0.16, "sine", 0.05, 0.01);
    }
  }

  playCantilever() {
    this._tone(220, 0.22, "triangle", 0.12);
    this._tone(329.63, 0.28, "sine", 0.09, 0.05);
  }

  playNudge() {
    this._tone(440, 0.07, "sine", 0.05);
  }

  playMiss() {
    this._tone(196, 0.22, "triangle", 0.12);
    this._tone(130.81, 0.36, "sine", 0.12, 0.09);
  }

  playTowerComplete() {
    this._tone(261.63, 0.35, "triangle", 0.12, 0.0);
    this._tone(329.63, 0.35, "triangle", 0.12, 0.08);
    this._tone(392.0, 0.4, "triangle", 0.12, 0.16);
    this._tone(523.25, 0.55, "sine", 0.14, 0.24);
  }
}

// Fully synthesised audio: engine, turbo, tyres, wind, rain, thunder, impacts, city ambience.
export class GameAudio {
  constructor() { this.ctx = null; this.enabled = true; }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = ctx.createGain(); this.master.gain.value = 0.7;
    const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);
    this.noiseBuf = this.makeNoise(2);

    // --- engine: detuned saw stack -> waveshaper -> lowpass
    this.eng = ctx.createGain(); this.eng.gain.value = 0;
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.Q.value = 2.5;
    const shaper = ctx.createWaveShaper(); shaper.curve = this.curve(3.5);
    this.oscs = [];
    const mix = ctx.createGain(); mix.gain.value = 0.22;
    for (const [type, mult, g] of [['sawtooth', 1, 0.6], ['sawtooth', 1.005, 0.45], ['square', 0.5, 0.5], ['sawtooth', 2, 0.25], ['triangle', 0.25, 0.6]]) {
      const o = ctx.createOscillator(); o.type = type;
      const og = ctx.createGain(); og.gain.value = g;
      o.connect(og).connect(mix); o.start();
      this.oscs.push({ o, mult });
    }
    // combustion roughness: amplitude modulation by low-rate noise
    const rough = ctx.createGain(); rough.gain.value = 1;
    const am = this.noiseSource(); const amF = ctx.createBiquadFilter(); amF.type = 'lowpass'; amF.frequency.value = 60;
    const amG = ctx.createGain(); amG.gain.value = 0.35; am.connect(amF).connect(amG).connect(rough.gain);
    mix.connect(shaper).connect(rough).connect(this.engFilter).connect(this.eng).connect(this.master);
    // intake / exhaust noise
    this.intake = ctx.createGain(); this.intake.gain.value = 0;
    this.intakeF = ctx.createBiquadFilter(); this.intakeF.type = 'bandpass'; this.intakeF.Q.value = 1.2;
    this.noiseSource().connect(this.intakeF).connect(this.intake).connect(this.master);
    // turbo whistle
    this.turbo = ctx.createOscillator(); this.turbo.type = 'sine';
    this.turboG = ctx.createGain(); this.turboG.gain.value = 0;
    this.turbo.connect(this.turboG).connect(this.master); this.turbo.start();
    // tyre squeal
    this.squealF = ctx.createBiquadFilter(); this.squealF.type = 'bandpass'; this.squealF.Q.value = 9;
    this.squealG = ctx.createGain(); this.squealG.gain.value = 0;
    this.noiseSource().connect(this.squealF).connect(this.squealG).connect(this.master);
    this.squealOsc = ctx.createOscillator(); this.squealOsc.type = 'sawtooth'; this.squealOsc.frequency.value = 900;
    this.squealOscG = ctx.createGain(); this.squealOscG.gain.value = 0;
    const sqf = ctx.createBiquadFilter(); sqf.type = 'bandpass'; sqf.frequency.value = 1500; sqf.Q.value = 4;
    this.squealOsc.connect(sqf).connect(this.squealOscG).connect(this.master); this.squealOsc.start();
    // wind and road
    this.windF = ctx.createBiquadFilter(); this.windF.type = 'lowpass'; this.windF.frequency.value = 600;
    this.windG = ctx.createGain(); this.windG.gain.value = 0;
    this.noiseSource().connect(this.windF).connect(this.windG).connect(this.master);
    // rain bed
    this.rainF = ctx.createBiquadFilter(); this.rainF.type = 'highpass'; this.rainF.frequency.value = 1200;
    this.rainG = ctx.createGain(); this.rainG.gain.value = 0;
    this.noiseSource().connect(this.rainF).connect(this.rainG).connect(this.master);
    this.splashF = ctx.createBiquadFilter(); this.splashF.type = 'bandpass'; this.splashF.frequency.value = 2500; this.splashF.Q.value = 0.6;
    this.splashG = ctx.createGain(); this.splashG.gain.value = 0;
    this.noiseSource().connect(this.splashF).connect(this.splashG).connect(this.master);
    // city hum
    this.city = ctx.createGain(); this.city.gain.value = 0.05;
    const cf = ctx.createBiquadFilter(); cf.type = 'lowpass'; cf.frequency.value = 300;
    this.noiseSource().connect(cf).connect(this.city).connect(this.master);
    this.crossingT = 4;
    this.lastThrottle = 0;
  }

  makeNoise(sec) {
    const b = this.ctx.createBuffer(1, this.ctx.sampleRate * sec, this.ctx.sampleRate);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }
  noiseSource() {
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
    s.playbackRate.value = 0.8 + Math.random() * 0.4; s.start(0, Math.random() * 2);
    return s;
  }
  curve(k) {
    const n = 1024, c = new Float32Array(n);
    for (let i = 0; i < n; i++) { const x = (i / n) * 2 - 1; c[i] = Math.tanh(k * x) / Math.tanh(k); }
    return c;
  }

  update(dt, car, ctx) {
    if (!this.ctx || this.ctx.state !== 'running') return;
    const t = this.ctx.currentTime, s = car.spec;
    const rpm = car.rpm;
    const f0 = (rpm / 60) * (s.cyl / 2);
    const load = car.throttle;
    for (const { o, mult } of this.oscs) o.frequency.setTargetAtTime(f0 * mult, t, 0.02);
    this.engFilter.frequency.setTargetAtTime(300 + rpm * 0.35 + load * 2600, t, 0.04);
    this.eng.gain.setTargetAtTime((0.22 + load * 0.5) * (car.shiftT > 0 ? 0.5 : 1), t, 0.03);
    this.intakeF.frequency.setTargetAtTime(400 + rpm * 0.3, t, 0.05);
    this.intake.gain.setTargetAtTime(load * 0.12 * (rpm / s.redline), t, 0.05);
    if (s.turbo) {
      const boost = Math.max(0, (rpm - 2500) / (s.redline - 2500)) * load;
      this.turbo.frequency.setTargetAtTime(2500 + boost * 4500, t, 0.1);
      this.turboG.gain.setTargetAtTime(boost * 0.025, t, 0.15);
      if (this.lastThrottle > 0.7 && load < 0.2 && rpm > 4000) this.blowOff();
    }
    if (car.nitro) this.turboG.gain.setTargetAtTime(0.03, t, 0.05);
    this.lastThrottle = load;
    const slip = Math.max(0, Math.min(1, (car.slipRear - 0.12) * 3 + car.wheelspin * 0.8 + (car.drift || 0) * 0.5)) * (car.speed > 3 ? 1 : 0);
    const wet = ctx.wet;
    this.squealF.frequency.setTargetAtTime(1400 + slip * 900, t, 0.05);
    this.squealG.gain.setTargetAtTime(slip * 0.22 * (1 - wet * 0.7), t, 0.05);
    this.squealOsc.frequency.setTargetAtTime(800 + slip * 500 + Math.sin(t * 13) * 40, t, 0.05);
    this.squealOscG.gain.setTargetAtTime(slip * 0.03 * (1 - wet * 0.8), t, 0.05);
    const v = car.speed;
    this.windF.frequency.setTargetAtTime(300 + v * 25, t, 0.1);
    this.windG.gain.setTargetAtTime(Math.min(0.35, v * v * 0.00006), t, 0.1);
    this.rainG.gain.setTargetAtTime(ctx.rain * 0.09, t, 0.3);
    this.splashG.gain.setTargetAtTime(wet * Math.min(1, v / 30) * 0.12, t, 0.1);
    // pedestrian crossing chirp near intersections at night
    this.crossingT -= dt;
    if (this.crossingT < 0) { this.crossingT = 9 + Math.random() * 10; if (ctx.nearCrossing) this.chirp(); }
  }

  blowOff() {
    const t = this.ctx.currentTime;
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'bandpass'; f.Q.value = 2;
    f.frequency.setValueAtTime(3500, t); f.frequency.exponentialRampToValueAtTime(900, t + 0.35);
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.18, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
    s.connect(f).connect(g).connect(this.master); s.start(t); s.stop(t + 0.45);
  }

  impact(strength) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, k = Math.min(1, strength / 20);
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 900 + k * 2500;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.25 + k * 0.6, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.5);
    s.connect(f).connect(g).connect(this.master); s.start(t, Math.random()); s.stop(t + 0.55);
    const o = this.ctx.createOscillator(); o.frequency.setValueAtTime(90, t); o.frequency.exponentialRampToValueAtTime(35, t + 0.3);
    const og = this.ctx.createGain(); og.gain.setValueAtTime(0.4 * k + 0.1, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.35);
    o.connect(og).connect(this.master); o.start(t); o.stop(t + 0.4);
  }

  thunder(k) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const s = this.ctx.createBufferSource(); s.buffer = this.noiseBuf; s.playbackRate.value = 0.35;
    const f = this.ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 220;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(0.001, t); g.gain.linearRampToValueAtTime(0.9 * k, t + 0.15);
    g.gain.exponentialRampToValueAtTime(0.001, t + 4.5);
    s.connect(f).connect(g).connect(this.master); s.start(t); s.stop(t + 5);
  }

  chirp() {
    const t0 = this.ctx.currentTime;
    for (let i = 0; i < 6; i++) {
      const t = t0 + i * 0.32;
      const o = this.ctx.createOscillator(); o.type = 'sine';
      o.frequency.setValueAtTime(2900, t); o.frequency.linearRampToValueAtTime(2200, t + 0.12);
      const g = this.ctx.createGain(); g.gain.setValueAtTime(0.0, t); g.gain.linearRampToValueAtTime(0.02, t + 0.02); g.gain.linearRampToValueAtTime(0, t + 0.14);
      o.connect(g).connect(this.master); o.start(t); o.stop(t + 0.15);
    }
  }

  beep(freq = 880, dur = 0.15, vol = 0.15) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const o = this.ctx.createOscillator(); o.type = 'square'; o.frequency.value = freq;
    const g = this.ctx.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this.master); o.start(t); o.stop(t + dur);
  }

  horn() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    for (const f of [415, 494]) {
      const o = this.ctx.createOscillator(); o.type = 'square'; o.frequency.value = f;
      const flt = this.ctx.createBiquadFilter(); flt.type = 'lowpass'; flt.frequency.value = 1500;
      const g = this.ctx.createGain(); g.gain.setValueAtTime(0.06, t); g.gain.setValueAtTime(0.06, t + 0.35); g.gain.linearRampToValueAtTime(0, t + 0.4);
      o.connect(flt).connect(g).connect(this.master); o.start(t); o.stop(t + 0.42);
    }
  }

  setMuted(m) { if (this.master) this.master.gain.value = m ? 0 : 0.7; }
}

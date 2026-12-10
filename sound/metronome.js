import { getAudioContext } from './soundOutput.js';

/** Taktarten: Schläge pro Takt, Subdivisionen (Schritte pro Takt) und Betonungen. */
export const TIME_SIGNATURES = Object.freeze({
  '3/4': { steps: 3, stepBeats: 1, accents: [2, 1, 1] },
  '4/4': { steps: 4, stepBeats: 1, accents: [2, 1, 1, 1] },
  // 6/8: 6 Achtel; Zählzeiten 1 und 4 betont. BPM = Achtel-Viertel-Puls (Viertel = 2 Achtel)
  '6/8': { steps: 6, stepBeats: 0.5, accents: [2, 0, 0, 1, 0, 0] }
});

/**
 * Drum-Grooves: pro Schritt Liste von Instrumenten ('kick'|'snare'|'hat').
 * Pattern sind je auf die Schrittanzahl der Taktart zugeschnitten (Achtel-Auflösung ×2 bei 3/4, 4/4).
 */
export const GROOVES = Object.freeze({
  '4/4': {
    rock: { div: 2, steps: [['kick', 'hat'], ['hat'], ['snare', 'hat'], ['hat'], ['kick', 'hat'], ['kick', 'hat'], ['snare', 'hat'], ['hat']] },
    pop: { div: 2, steps: [['kick', 'hat'], ['hat'], ['snare', 'hat'], ['hat'], ['hat', 'kick'], ['hat'], ['snare', 'hat'], ['hat']] }
  },
  '3/4': {
    waltz: { div: 2, steps: [['kick', 'hat'], ['hat'], ['snare', 'hat'], ['hat'], ['snare', 'hat'], ['hat']] }
  },
  '6/8': {
    shuffle: { div: 1, steps: [['kick', 'hat'], ['hat'], ['hat'], ['snare', 'hat'], ['hat'], ['hat']] }
  }
});

export class MetronomeEngine {
  /**
   * @param {{bpm?:number, timeSignature?:'3/4'|'4/4'|'6/8', groove?:string|null, volume?:number,
   *          onBeat?:(info:{bar:number, beat:number, time:number, accent:number})=>void}} [opts]
   */
  constructor(opts = {}) {
    this.lookaheadMs = 25;
    this.scheduleAhead = 0.12; // Sekunden
    this._timer = null;
    this._running = false;
    this._bpm = 90;
    this._sig = '4/4';
    this._groove = null;
    this._volume = 0.6;
    this._step = 0;
    this._bar = 0;
    this._nextTime = 0;
    this._noise = null;
    this.onBeat = opts.onBeat ?? null;
    if (opts.bpm) this.setBpm(opts.bpm);
    if (opts.timeSignature) this.setTimeSignature(opts.timeSignature);
    if (opts.volume != null) this.setVolume(opts.volume);
    this._groove = opts.groove ?? null;
  }

  get isRunning() { return this._running; }
  get bpm() { return this._bpm; }

  setBpm(bpm) { if (Number.isFinite(bpm)) this._bpm = Math.min(300, Math.max(20, bpm)); }
  setVolume(v) { this._volume = Math.min(1, Math.max(0, v)); }
  setTimeSignature(sig) {
    if (!TIME_SIGNATURES[sig]) return;
    this._sig = sig;
    this._step = 0;
    if (this._groove && !GROOVES[sig]?.[this._groove]) this._groove = null;
  }
  /** @param {string|null} name null = nur Klick */
  setGroove(name) { this._groove = name && GROOVES[this._sig]?.[name] ? name : null; }

  start() {
    if (this._running) return;
    const ac = getAudioContext();
    this._running = true;
    this._step = 0;
    this._bar = 0;
    this._nextTime = ac.currentTime + 0.06;
    this._tick();
    this._timer = setInterval(() => this._tick(), this.lookaheadMs);
  }

  stop() {
    this._running = false;
    clearInterval(this._timer);
    this._timer = null;
  }

  _stepDuration(sig, div) {
    // Dauer eines Klick-Schrittes in Sekunden
    return (60 / this._bpm) * sig.stepBeats / div;
  }

  _tick() {
    if (!this._running) return;
    const ac = getAudioContext();
    while (this._nextTime < ac.currentTime + this.scheduleAhead) {
      this._scheduleStep(ac, this._nextTime);
    }
  }

  _scheduleStep(ac, time) {
    const sig = TIME_SIGNATURES[this._sig];
    const groove = this._groove ? GROOVES[this._sig][this._groove] : null;
    const div = groove ? groove.div : 1;
    const sub = this._step; // Index in Klickschritten
    const clickIdx = Math.floor(sub / div);
    const onGrid = sub % div === 0;

    if (onGrid) {
      const accent = sig.accents[clickIdx];
      if (accent > 0) this._click(ac, time, accent === 2);
      if (this.onBeat) {
        const info = { bar: this._bar, beat: clickIdx, time, accent };
        const delay = Math.max(0, (time - ac.currentTime) * 1000);
        setTimeout(() => this.onBeat?.(info), delay);
      }
    }
    if (groove) {
      for (const inst of groove.steps[sub % groove.steps.length] ?? []) this._drum(ac, time, inst);
    }

    this._nextTime += this._stepDuration(sig, div);
    this._step++;
    if (this._step >= sig.steps * div) { this._step = 0; this._bar++; }
  }

  _click(ac, t, strong) {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = 'square';
    osc.frequency.value = strong ? 1600 : 1100;
    const v = this._volume * (this._groove ? 0.35 : 0.8);
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
    osc.connect(g); g.connect(ac.destination);
    osc.start(t); osc.stop(t + 0.05);
    osc.onended = () => g.disconnect();
  }

  _noiseBuffer(ac) {
    if (!this._noise || this._noise.sampleRate !== ac.sampleRate) {
      const buf = ac.createBuffer(1, ac.sampleRate * 0.5, ac.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this._noise = buf;
    }
    return this._noise;
  }

  _drum(ac, t, inst) {
    const vol = this._volume;
    const g = ac.createGain();
    g.connect(ac.destination);
    if (inst === 'kick') {
      const osc = ac.createOscillator();
      osc.frequency.setValueAtTime(150, t);
      osc.frequency.exponentialRampToValueAtTime(45, t + 0.12);
      g.gain.setValueAtTime(vol, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
      osc.connect(g); osc.start(t); osc.stop(t + 0.25);
      osc.onended = () => g.disconnect();
      return;
    }
    const src = ac.createBufferSource();
    src.buffer = this._noiseBuffer(ac);
    const f = ac.createBiquadFilter();
    if (inst === 'snare') {
      f.type = 'bandpass'; f.frequency.value = 1800; f.Q.value = 0.8;
      g.gain.setValueAtTime(vol * 0.7, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
      src.start(t); src.stop(t + 0.18);
    } else {
      f.type = 'highpass'; f.frequency.value = 7000;
      g.gain.setValueAtTime(vol * 0.25, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
      src.start(t); src.stop(t + 0.07);
    }
    src.connect(f); f.connect(g);
    src.onended = () => { g.disconnect(); f.disconnect(); };
  }
}

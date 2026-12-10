/**
 * Klangsynthese mit nativer Web Audio API. Keine Audiodateien, kein Mikrofon.
 */

let ctx = null;

/** @returns {AudioContext} gemeinsamer, lazy erzeugter Context */
export function getAudioContext() {
  if (!ctx) {
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    ctx = new Ctor({ latencyHint: 'interactive' });
  }
  if (ctx.state === 'suspended') ctx.resume().catch(() => {});
  return ctx;
}

function validFreq(f) {
  return Number.isFinite(f) && f > 0 && f < 20000;
}

/**
 * Obertonreicher Stimmton (Sägezahn + Tiefpass).
 * @param {number} frequency Hz
 * @param {number} [duration=1.5] Sekunden
 * @param {'cello'|'bright'|'soft'} [timbreType='cello']
 */
export function playReferenceTone(frequency, duration = 1.5, timbreType = 'cello') {
  if (!validFreq(frequency)) return null;
  const ac = getAudioContext();
  const t0 = ac.currentTime + 0.01;
  const dur = Math.max(0.1, duration);
  const cutoffMul = { cello: 3.8, bright: 6, soft: 2.8 }[timbreType] ?? 3.8;

  const osc = ac.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(frequency, t0);
  const osc2 = ac.createOscillator(); // Dreieck für warmen Grundton
  osc2.type = 'triangle';
  osc2.frequency.setValueAtTime(frequency, t0);

  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(3500, frequency * cutoffMul), t0);

  const g = ac.createGain();
  g.gain.setValueAtTime(0.001, t0);
  g.gain.linearRampToValueAtTime(0.16, t0 + 0.04);
  g.gain.setValueAtTime(0.15, Math.max(t0 + 0.05, t0 + dur - 0.12));
  g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);

  osc.connect(lp); osc2.connect(lp); lp.connect(g); g.connect(ac.destination);
  osc.start(t0); osc2.start(t0);
  osc.stop(t0 + dur + 0.02); osc2.stop(t0 + dur + 0.02);
  osc.onended = () => { g.disconnect(); lp.disconnect(); };
  return { stop: () => { try { osc.stop(); osc2.stop(); } catch { /* bereits beendet */ } } };
}

/**
 * Dezenter Kristall-Beep C7 -> E7 (oberhalb des Mikrofon-Tiefpasses).
 * Nur 'success' erzeugt Klang; andere Typen (z. B. 'hint') sind stumm.
 * @param {'success'} [type='success']
 */
export function playFeedbackPling(type = 'success') {
  if (type !== 'success') return;
  const ac = getAudioContext();
  const t0 = ac.currentTime + 0.005;
  [2093, 2637].forEach((f, i) => {
    const t = t0 + i * 0.07;
    const osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(f, t);
    const g = ac.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
    osc.connect(g); g.connect(ac.destination);
    osc.start(t); osc.stop(t + 0.2);
    osc.onended = () => g.disconnect();
  });
}

/**
 * Langsam einschwingender Hilfston fürs Gehör.
 * @param {number} frequency Hz
 */
export function playEarTrainingSlowTone(frequency) {
  if (!validFreq(frequency)) return null;
  const ac = getAudioContext();
  const t0 = ac.currentTime + 0.01;
  const fadeIn = 2.4, maxGain = 0.16, hold = 5.0;
  const total = fadeIn + hold;
  const osc = ac.createOscillator();
  osc.type = 'sawtooth';
  osc.frequency.setValueAtTime(frequency, t0);
  const sub = ac.createOscillator();
  sub.type = 'triangle';
  sub.frequency.setValueAtTime(frequency, t0);
  const lp = ac.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(Math.min(3200, frequency * 3.5), t0);
  const g = ac.createGain();
  g.gain.setValueAtTime(0.0005, t0);
  g.gain.linearRampToValueAtTime(maxGain * 0.25, t0 + fadeIn * 0.45);
  g.gain.linearRampToValueAtTime(maxGain, t0 + fadeIn);
  g.gain.setValueAtTime(maxGain, t0 + total - 0.18);
  g.gain.exponentialRampToValueAtTime(0.0005, t0 + total);
  osc.connect(lp); sub.connect(lp); lp.connect(g); g.connect(ac.destination);
  osc.start(t0); sub.start(t0);
  osc.stop(t0 + total + 0.03); sub.stop(t0 + total + 0.03);
  osc.onended = () => { g.disconnect(); lp.disconnect(); };
  return { stop: () => {
    try {
      const n = ac.currentTime;
      g.gain.cancelScheduledValues(n);
      g.gain.setValueAtTime(Math.max(0.0005, g.gain.value), n);
      g.gain.exponentialRampToValueAtTime(0.0005, n + 0.045);
      osc.stop(n + 0.055); sub.stop(n + 0.055);
    } catch { /* bereits beendet */ }
  } };
}

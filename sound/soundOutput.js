/**
 * Sound-Ausgabe fuer CelloCoach (sound/soundOutput.js).
 * - playReferenceTone: Cello-aehnlicher Referenzton mit sanftem Ein-/Ausblenden
 *   und automatischer Mikrofon-Stummschaltung waehrend der Wiedergabe.
 * - playFeedbackPling: Kurzer Einzel-Pling (2093 -> 2637 Hz, C7 -> E7) nur bei Treffer.
 * - playEarTrainingSlowTone: Ruhiger Gehoerbildungs-Ton.
 * - registerMicMuteHandler / setMicMuteCallback: Koppelt die PitchEngine-Stummschaltung.
 */

let sharedAudioCtx = null;
const micMuteHandlers = new Set();
let activeMuteTimers = 0;

/**
 * Liefert den gemeinsamen AudioContext (erstellt ihn bei Bedarf).
 * @returns {AudioContext}
 */
export function getAudioContext() {
  if (!sharedAudioCtx) {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    sharedAudioCtx = new AudioCtx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume().catch(() => {});
  }
  return sharedAudioCtx;
}

/**
 * Registriert einen Callback `(isMuted: boolean) => void`, der vor und nach
 * einem Referenzton aufgerufen wird, damit das Mikrofon den Lautsprecher nicht mitliest.
 * @param {(muted: boolean) => void} handler
 * @returns {() => void} Unsubscribe-Funktion
 */
export function registerMicMuteHandler(handler) {
  if (typeof handler !== 'function') return () => {};
  micMuteHandlers.add(handler);
  return () => {
    micMuteHandlers.delete(handler);
  };
}

// Alias fuer Abwaertskompatibilitaet
export const setMicMuteCallback = registerMicMuteHandler;
export const onMicMuteChange = registerMicMuteHandler;

function notifyMicMute(muted) {
  micMuteHandlers.forEach((fn) => {
    try {
      fn(Boolean(muted));
    } catch (_) {
      // Fehler im Handler ignorieren
    }
  });
}

function scheduleMicMuteWindow(durationSec) {
  activeMuteTimers += 1;
  notifyMicMute(true);
  const totalMs = Math.max(100, Math.round((durationSec + 0.12) * 1000));
  setTimeout(() => {
    activeMuteTimers = Math.max(0, activeMuteTimers - 1);
    if (activeMuteTimers === 0) {
      notifyMicMute(false);
    }
  }, totalMs);
}

/**
 * Spielt einen warmen, cello-aehnlichen Referenzton ab.
 * @param {number} frequencyHz Zieltonhoehe in Hz
 * @param {number} [durationSec=1.2] Dauer in Sekunden
 * @param {number} [volume=0.22] Lautstaerke (0..1)
 */
export function playReferenceTone(frequencyHz, durationSec = 1.2, volume = 0.22) {
  if (!Number.isFinite(frequencyHz) || frequencyHz <= 20) return;
  const ctx = getAudioContext();
  const now = ctx.currentTime;
  const dur = Math.max(0.2, Math.min(8.0, Number(durationSec) || 1.2));
  const gainPeak = Math.max(0.01, Math.min(0.6, Number(volume) || 0.22));

  scheduleMicMuteWindow(dur);

  // Grundton + sanfte Obertoene (Saegezahn tiefpassgefiltert + Dreieck)
  const osc1 = ctx.createOscillator();
  const osc2 = ctx.createOscillator();
  const filter = ctx.createBiquadFilter();
  const env = ctx.createGain();

  osc1.type = 'sawtooth';
  osc1.frequency.setValueAtTime(frequencyHz, now);

  osc2.type = 'triangle';
  osc2.frequency.setValueAtTime(frequencyHz, now);

  filter.type = 'lowpass';
  filter.frequency.setValueAtTime(Math.min(2600, frequencyHz * 5.5), now);
  filter.Q.setValueAtTime(0.8, now);

  env.gain.setValueAtTime(0.0001, now);
  env.gain.exponentialRampToValueAtTime(gainPeak, now + 0.06);
  env.gain.setValueAtTime(gainPeak * 0.85, now + Math.max(0.08, dur - 0.12));
  env.gain.exponentialRampToValueAtTime(0.0001, now + dur);

  osc1.connect(filter);
  osc2.connect(filter);
  filter.connect(env);
  env.connect(ctx.destination);

  osc1.start(now);
  osc2.start(now);
  osc1.stop(now + dur + 0.03);
  osc2.stop(now + dur + 0.03);
}

/**
 * Spielt einen langsamen, weichen Ton fuer Gehoerbildungs-Uebungen.
 * @param {number} frequencyHz
 * @param {number} [durationSec=2.0]
 */
export function playEarTrainingSlowTone(frequencyHz, durationSec = 2.0) {
  playReferenceTone(frequencyHz, durationSec, 0.2);
}

/**
 * Spielt exakt einen kurzen, klaren Erfolgs-Pling (C7 -> E7, 2093 -> 2637 Hz).
 * Bei jedem anderen Status als 'success' (oder ohne Argument) wird nur bei
 * positivem Aufruf geklingelt; Fehlversuche erzeugen keinen Ton.
 * @param {'success'|string} [type='success']
 */
export function playFeedbackPling(type = 'success') {
  if (type && type !== 'success') return;
  const ctx = getAudioContext();
  const now = ctx.currentTime;

  const osc = ctx.createOscillator();
  const env = ctx.createGain();

  osc.type = 'sine';
  osc.frequency.setValueAtTime(2093.0, now); // C7
  osc.frequency.setValueAtTime(2637.02, now + 0.055); // E7

  env.gain.setValueAtTime(0.0001, now);
  env.gain.exponentialRampToValueAtTime(0.16, now + 0.01);
  env.gain.exponentialRampToValueAtTime(0.09, now + 0.06);
  env.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);

  osc.connect(env);
  env.connect(ctx.destination);

  osc.start(now);
  osc.stop(now + 0.24);
}

export default {
  getAudioContext,
  playReferenceTone,
  playEarTrainingSlowTone,
  playFeedbackPling,
  registerMicMuteHandler,
};

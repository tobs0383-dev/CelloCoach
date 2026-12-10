import { appState, EVENTS } from '../core/appState.js';
import {
  getAudioContext, playReferenceTone, playFeedbackPling, playEarTrainingSlowTone
} from './soundOutput.js';
import { MetronomeEngine } from './metronome.js';

export { playReferenceTone, playFeedbackPling, playEarTrainingSlowTone, getAudioContext };
export { MetronomeEngine, TIME_SIGNATURES, GROOVES } from './metronome.js';

export const metronome = new MetronomeEngine();

/**
 * Verbindet das Sound-Modul mit dem Event-Bus.
 * LESSON_TARGET: spielt den Referenzton; setzt bei vorhandenem bpm das Metronom.
 * LESSON_FEEDBACK: Erfolgs-Pling nur bei echtem Treffer, einmal pro Zielnote
 * (Sperre bis zum nächsten LESSON_TARGET, auch bei Neuansatz). Kein Ton bei Fehlversuch.
 * @param {{autoReference?:boolean, feedbackSounds?:boolean}} [options]
 * @returns {() => void} Abmelden
 */
export function initSound(options = {}) {
  const { autoReference = true, feedbackSounds = true } = options;
  const offs = [];
  let successPlayed = false;
  offs.push(appState.on(EVENTS.LESSON_TARGET, (target) => {
    successPlayed = false;
    if (!target) return;
    if (Number.isFinite(target.bpm) && target.bpm > 0) metronome.setBpm(target.bpm);
    if (autoReference && target.frequency > 0) {
      playReferenceTone(target.frequency, Math.max(0.3, (target.durationMs ?? 1500) / 1000));
    }
  }));
  if (feedbackSounds) {
    offs.push(appState.on(EVENTS.LESSON_FEEDBACK, (fb) => {
      // Fehlversuch/Neuansatz nach Treffer: kein Klang; nur LESSON_TARGET entsperrt
      if (!fb || fb.isCorrect !== true || successPlayed) return;
      successPlayed = true;
      playFeedbackPling('success');
    }));
  }
  return () => { offs.forEach((o) => o()); successPlayed = false; metronome.stop(); };
}

export default initSound;

import { appState, EVENTS } from '../core/appState.js';
import {
  getAudioContext,
  playReferenceTone,
  playFeedbackPling,
  playEarTrainingSlowTone,
  registerMicMuteHandler,
} from './soundOutput.js';
import { MetronomeEngine } from './metronome.js';

export {
  playReferenceTone,
  playFeedbackPling,
  playEarTrainingSlowTone,
  getAudioContext,
  registerMicMuteHandler,
};
export { MetronomeEngine, TIME_SIGNATURES, GROOVES } from './metronome.js';

export const metronome = new MetronomeEngine();

/**
 * Verbindet das Sound-Modul mit dem Event-Bus.
 * LESSON_TARGET: spielt den Referenzton; setzt bei vorhandenem bpm das Metronom.
 * LESSON_FEEDBACK: Erfolgs-Pling nur bei echtem Treffer (isCorrect === true),
 * maximal einmal pro Zielnote (Sperre bis zum naechsten LESSON_TARGET).
 * Kein Ton bei Fehlversuch oder Neuansatz.
 *
 * @param {{autoReference?:boolean, feedbackSounds?:boolean, pitchEngine?:object}} [options]
 * @returns {() => void} Abmelden
 */
export function initSound(options = {}) {
  const { autoReference = true, feedbackSounds = true, pitchEngine = null } = options;
  const offs = [];
  let successPlayed = false;

  // Falls eine PitchEngine uebergeben wurde, koppeln wir automatisch das Mic-Muting
  // waehrend der Referenzton-Ausgabe, damit der Lautsprecher nicht als Cello erkannt wird.
  if (pitchEngine && typeof pitchEngine.setMuted === 'function') {
    const unbindMute = registerMicMuteHandler((muted) => {
      pitchEngine.setMuted(muted);
    });
    offs.push(unbindMute);
  }

  offs.push(appState.on(EVENTS.LESSON_TARGET, (target) => {
    successPlayed = false;
    if (!target) return;
    if (Number.isFinite(target.bpm) && target.bpm > 0) {
      metronome.setBpm(target.bpm);
    }
    if (autoReference && target.frequency > 0) {
      const durSec = Math.max(0.3, (target.durationMs ?? 1500) / 1000);
      playReferenceTone(target.frequency, durSec);
    }
  }));

  if (feedbackSounds) {
    offs.push(appState.on(EVENTS.LESSON_FEEDBACK, (fb) => {
      // Fehlversuch/Neuansatz nach Treffer: kein Klang; nur LESSON_TARGET entsperrt
      if (!fb || fb.isCorrect !== true || successPlayed) return;
      successPlayed = true;
      playFeedbackPling();
    }));
  }

  return () => {
    offs.forEach((o) => {
      if (typeof o === 'function') o();
    });
    successPlayed = false;
    metronome.stop();
  };
}

export default initSound;

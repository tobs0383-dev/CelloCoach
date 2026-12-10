import { EVENTS, appState } from './appState.js';
import { validateLessonPackage } from '../shared/io/zipManager.js';
import { midiToFrequency } from '../instruments/cello/fingerboard.js';

/**
 * Übungs-Steuerung. Sendet NUR EVENTS.LESSON_TARGET; abonniert EVENTS.LESSON_FEEDBACK
 * (gesendet von createCelloAnalyzer) und wertet es aus.
 * Titel sind Textschlüssel (lang/de.js), keine UI-Texte.
 */

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Hilfsfunktion: LessonTarget aus MIDI-Nummer (A4=440). */
function t(midi, extra = {}, durationMs = 1500, toleranceCents = 20) {
  return {
    targetNote: `${NOTE_NAMES[midi % 12]}${Math.floor(midi / 12) - 1}`,
    midi,
    frequency: midiToFrequency(midi, 440),
    durationMs,
    toleranceCents,
    ...extra
  };
}

/** Standard-Paket mit 3 Cello-Startübungen. */
export function createDefaultPackage() {
  return {
    id: 'cello-starter',
    titleKey: 'lesson.package.starter.title',
    exercises: [
      {
        id: 'open-strings',
        titleKey: 'lesson.exercise.openStrings.title',
        instrumentId: 'cello',
        targets: [
          t(36, { targetString: 4, targetFinger: 0 }),
          t(43, { targetString: 3, targetFinger: 0 }),
          t(50, { targetString: 2, targetFinger: 0 }),
          t(57, { targetString: 1, targetFinger: 0 })
        ]
      },
      {
        id: 'd-major-pos1',
        titleKey: 'lesson.exercise.dMajor.title',
        instrumentId: 'cello',
        // D-Dur aufwärts; Griffe bewusst nicht erzwungen (Mehrdeutigkeiten, z. B. G3/A3).
        targets: [50, 52, 54, 55, 57, 59, 61, 62].map((m) => t(m, {}, 1000, 20))
      },
      {
        id: 'finger4-vs-open',
        titleKey: 'lesson.exercise.finger4.title',
        instrumentId: 'cello',
        // Gleicher Ton: leere Saite vs. 4. Finger auf der tieferen Saite.
        targets: [
          t(57, { targetString: 1, targetFinger: 0 }, 1500, 15),
          t(57, { targetString: 2, targetFinger: 4 }, 1500, 15),
          t(50, { targetString: 2, targetFinger: 0 }, 1500, 15),
          t(50, { targetString: 3, targetFinger: 4 }, 1500, 15)
        ]
      }
    ]
  };
}

/**
 * @param {{bus?:typeof appState, gapMs?:number, hitPoints?:number, mistakePenalty?:number}} [opts]
 *  gapMs: max. Lücke zwischen korrekten Feedbacks, ohne dass das Halten zurückgesetzt wird.
 */
export function createLessonEngine({ bus = appState, gapMs = 300, hitPoints = 100, mistakePenalty = 5 } = {}) {
  let pkg = createDefaultPackage();
  let exIdx = 0;
  let tgtIdx = 0;
  let running = false;
  let finished = false;
  let current = null;
  let holdStart = null;
  let lastCorrect = 0;
  let hits = 0;
  let mistakes = 0;
  let targetMistakes = 0;
  let score = 0;
  let offFeedback = null;
  const listeners = new Set();

  const exercise = () => pkg.exercises[exIdx];

  function getProgress() {
    const ex = exercise();
    const total = pkg.exercises.reduce((s, e) => s + e.targets.length, 0);
    const done = pkg.exercises.slice(0, exIdx).reduce((s, e) => s + e.targets.length, 0) + (finished ? 0 : tgtIdx);
    return {
      packageId: pkg.id,
      exerciseId: ex.id,
      exerciseTitleKey: ex.titleKey ?? null,
      exerciseTitle: ex.title ?? null,
      exerciseIndex: exIdx,
      exerciseCount: pkg.exercises.length,
      targetIndex: tgtIdx,
      targetCount: ex.targets.length,
      running,
      finished,
      hits,
      mistakes,
      score,
      holdRatio: current && holdStart != null ? Math.min(1, (lastCorrect - holdStart) / current.durationMs) : 0,
      fraction: finished ? 1 : total ? done / total : 0
    };
  }

  function notify(reason) {
    const p = getProgress();
    listeners.forEach((cb) => { try { cb(p, reason); } catch { /* Listener-Fehler ignorieren */ } });
  }

  function emitTarget() {
    current = exercise().targets[tgtIdx];
    holdStart = null;
    lastCorrect = 0;
    targetMistakes = 0;
    bus.emit(EVENTS.LESSON_TARGET, current);
  }

  function advance() {
    const ex = exercise();
    if (tgtIdx + 1 < ex.targets.length) {
      tgtIdx++;
    } else if (exIdx + 1 < pkg.exercises.length) {
      exIdx++;
      tgtIdx = 0;
    } else {
      finished = true;
      running = false;
      current = null;
      holdStart = null;
      offFeedback?.();
      offFeedback = null;
      notify('finished');
      return;
    }
    emitTarget();
    notify('target');
  }

  function onFeedback(fb) {
    if (!running || !current || !fb || fb.target !== current) return;
    const ts = fb.timestamp;
    if (!fb.isCorrect) {
      if (holdStart != null) { holdStart = null; }
      mistakes++;
      targetMistakes++;
      notify('mistake');
      return;
    }
    if (holdStart == null || ts - lastCorrect > gapMs) holdStart = ts;
    lastCorrect = ts;
    if (ts - holdStart >= current.durationMs) {
      hits++;
      score += Math.max(0, hitPoints - targetMistakes * mistakePenalty);
      advance();
    } else {
      notify('hold');
    }
  }

  const engine = {
    /** Startet die aktuelle Übung (oder die mit exerciseId) von vorn. */
    start(exerciseId) {
      if (exerciseId != null) {
        const i = pkg.exercises.findIndex((e) => e.id === exerciseId);
        if (i < 0) throw new Error(`unknown-exercise: ${exerciseId}`);
        exIdx = i;
      } else if (finished) {
        exIdx = 0;
      }
      tgtIdx = 0;
      hits = 0; mistakes = 0; score = 0;
      finished = false;
      running = true;
      offFeedback?.();
      offFeedback = bus.on(EVENTS.LESSON_FEEDBACK, onFeedback);
      emitTarget();
      notify('start');
    },
    stop() {
      running = false;
      holdStart = null;
      offFeedback?.();
      offFeedback = null;
      notify('stop');
    },
    /** Überspringt zum nächsten Ziel. */
    next() {
      if (!running) return;
      advance();
    },
    /** @param {object} newPkg validiertes Übungspaket (siehe zipManager) */
    loadPackage(newPkg) {
      const v = validateLessonPackage(newPkg);
      if (!v.ok) throw new Error(`invalid-package: ${v.errors.join(',')}`);
      engine.stop();
      pkg = newPkg;
      exIdx = 0; tgtIdx = 0; hits = 0; mistakes = 0; score = 0;
      finished = false; current = null;
      notify('package');
    },
    getPackage() { return pkg; },
    getProgress,
    /** @returns {() => void} Abmelden */
    onChange(cb) { listeners.add(cb); return () => listeners.delete(cb); },
    dispose() { engine.stop(); listeners.clear(); }
  };
  return engine;
}

export default createLessonEngine;

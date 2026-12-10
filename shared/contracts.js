/**
 * Verbindliche Schnittstellen und Event-Namen für CelloCoach.
 * Alle Module kommunizieren NUR über diese Strukturen und den Event-Bus (core/appState.js).
 */

/**
 * Event-Namen des Event-Bus. Ausschließlich diese Konstanten verwenden.
 * @readonly
 */
export const EVENTS = Object.freeze({
  /** detail: PitchFrame – vom audio-dsp bei jedem analysierten Frame */
  PITCH_FRAME: 'cellocoach:pitch-frame',
  /** detail: InstrumentNote – vom Instrumenten-Experten bei erkannter Note */
  INSTRUMENT_NOTE: 'cellocoach:instrument-note',
  /** detail: LessonTarget – neues Übungsziel */
  LESSON_TARGET: 'cellocoach:lesson-target',
  /** detail: AudioState – Mikrofon an/aus/Fehler */
  AUDIO_STATE: 'cellocoach:audio-state',
  /** detail: LessonFeedback – Ergebnis des Soll/Ist-Vergleichs */
  LESSON_FEEDBACK: 'cellocoach:lesson-feedback'
});

/**
 * Ein analysierter Audio-Frame (Ausgabe von audio-dsp).
 * @typedef {Object} PitchFrame
 * @property {number} timestamp          Zeitstempel in ms (performance.now()).
 * @property {number} frequency          Grundfrequenz in Hz; 0 bei Stille.
 * @property {number} clarity            YIN-Klarheit/Confidence, 0.0..1.0.
 * @property {number} rmsVolume          Pegel (RMS).
 * @property {boolean} isNewOnset        true, wenn in diesem Frame ein Anschlag erkannt wurde.
 * @property {number} spectralCentroid   Oberton-Schwerpunkt in Hz.
 * @property {number} harmonicRatio      Verhältnis harmonischer Obertöne, 0.0..1.0 (Timbre-Vergleich).
 */

/**
 * Eine interpretierte Note, instrumentenübergreifend.
 * @typedef {Object} InstrumentNote
 * @property {'cello'|'guitar'|'piano'} instrumentId
 * @property {string} noteName           Notenname ohne Oktave, z. B. 'D' oder 'F#'.
 * @property {number} octave             Oktave, z. B. 3.
 * @property {number} midi               MIDI-Nummer.
 * @property {number} frequency          Frequenz in Hz.
 * @property {number} centsDeviation     Abweichung vom Zielton in Cent.
 * @property {number|null} stringIndex   Cello 1-4, Gitarre 1-6, Klavier null.
 * @property {number|null} position      Lage 1-7 bzw. Lagenbox; sonst null.
 * @property {number|null} finger        0 = leere Saite, 1-4 = Greiffinger; sonst null.
 * @property {number|null} fret          Bund (Gitarre); bei Cello/Klavier null.
 * @property {boolean} isOpenString      Ergebnis des Timbre-Vergleichs leere Saite vs. gegriffen.
 * @property {number} confidence         0.0..1.0.
 * @property {number} timestamp          Zeitstempel in ms.
 */

/**
 * Ein Übungsziel.
 * @typedef {Object} LessonTarget
 * @property {string} targetNote         z. B. 'D3'.
 * @property {number} midi
 * @property {number} frequency          Hz.
 * @property {number} durationMs
 * @property {number} toleranceCents     z. B. 15.
 * @property {number} [bpm]
 * @property {number} [targetString]
 * @property {number} [targetPosition]
 * @property {number} [targetFinger]
 * @property {number} [targetFret]
 */

/**
 * Mikrofon-/Audio-Status.
 * @typedef {Object} AudioState
 * @property {'on'|'off'|'error'} status
 * @property {string} [message]          Fehlerdetail (technisch, kein UI-Text).
 * @property {number} timestamp
 */

/**
 * Ergebnis des Soll/Ist-Vergleichs.
 * @typedef {Object} LessonFeedback
 * @property {LessonTarget} target
 * @property {InstrumentNote|null} actual  Gespielte Note oder null.
 * @property {boolean} isCorrect
 * @property {number} centsDeviation       Abweichung zum Soll in Cent.
 * @property {number} timestamp
 */

import { EVENTS, appState } from '../../core/appState.js';
import {
  getStrings, midiToFrequency, frequencyToMidiFloat, midiToNoteName, midiToOctave,
  centsBetween, chooseFingering, isOpenAmbiguous, MIDI_MIN, MIDI_MAX, OPEN_STRINGS
} from './fingerboard.js';
import { CELLO_FILTER_PRESETS, CELLO_DEFAULT_A4, CELLO_DEFAULT_PRESET } from './filterPresets.js';

export { CELLO_FILTER_PRESETS, CELLO_DEFAULT_A4, CELLO_DEFAULT_PRESET };
import { TimbreClassifier } from './timbre.js';

/** Einheitliche Profil-Vorlage für Instrumente. */
export const celloProfile = Object.freeze({
  instrumentId: 'cello',
  strings: getStrings(CELLO_DEFAULT_A4),
  defaultA4: CELLO_DEFAULT_A4,
  filterPresets: CELLO_FILTER_PRESETS,
  defaultPreset: CELLO_DEFAULT_PRESET,
  range: Object.freeze({ minMidi: MIDI_MIN, maxMidi: MIDI_MAX }),
  positions: Object.freeze({ min: 1, max: 7 }),
  fingers: Object.freeze({ min: 0, max: 4 }),
  hasFrets: false,
  getStrings,
  midiToFrequency,
  chooseFingering,
  computeStringCalibration: (...args) => computeStringCalibration(...args)
});

const median = (arr) => {
  const s = arr.slice().sort((a, b) => a - b);
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
};

/**
 * Saiten-Balance & A4-Schätzung aus Messungen leerer Saiten (rein, ohne Audiozugriff).
 * @param {Array<{stringIndex:number, frequency:number, rms?:number}>} measurements
 * @param {{strings?:Array<{stringIndex:number, midi:number}>, nominalA4?:number}} [opts]
 * @returns {{a4Estimate:number, avgCentsOffset:number, stringBalance:Array<{stringIndex:number, centsOffset:number, rms:number, relativeLevel:number}>, lowShelfBoostDelta:number}|null}
 */
export function computeStringCalibration(measurements, { strings = OPEN_STRINGS, nominalA4 = CELLO_DEFAULT_A4 } = {}) {
  const entries = [];
  for (const m of Array.isArray(measurements) ? measurements : []) {
    const s = strings.find((x) => x.stringIndex === m?.stringIndex);
    if (!s || !(m.frequency > 0)) continue;
    entries.push({
      stringIndex: s.stringIndex,
      midi: s.midi,
      rms: Number(m.rms) > 0 ? Number(m.rms) : 0,
      centsOffset: centsBetween(m.frequency, s.midi, nominalA4)
    });
  }
  if (!entries.length) return null;

  const medCents = median(entries.map((e) => e.centsOffset));
  const raw = nominalA4 * Math.pow(2, medCents / 1200);
  const a4Estimate = Math.max(430, Math.min(455, Math.round(raw * 2) / 2));
  const avgCentsOffset = Number((entries.reduce((s, e) => s + e.centsOffset, 0) / entries.length).toFixed(1));

  const rmsVals = entries.map((e) => e.rms).filter((v) => v > 0);
  const meanRms = rmsVals.length ? rmsVals.reduce((s, v) => s + v, 0) / rmsVals.length : 0;
  const stringBalance = entries
    .sort((a, b) => a.midi - b.midi)
    .map((e) => ({
      stringIndex: e.stringIndex,
      centsOffset: Number(e.centsOffset.toFixed(1)),
      rms: e.rms,
      relativeLevel: meanRms > 0 && e.rms > 0 ? Number((e.rms / meanRms).toFixed(3)) : 0
    }));

  // Tiefste vs. höchste Saite: Low-Shelf-Anhebung empfehlen, wenn Bass schwach.
  const low = stringBalance[0]?.rms || 0;
  const high = stringBalance[stringBalance.length - 1]?.rms || 0;
  let lowShelfBoostDelta = 0;
  if (low > 0 && high > 0 && low / high < 0.72) {
    lowShelfBoostDelta = Number(Math.min(2.8, (0.72 - low / high) * 6.5).toFixed(1));
  }
  return { a4Estimate, avgCentsOffset, stringBalance, lowShelfBoostDelta };
}

/**
 * Übersetzt PitchFrames in InstrumentNotes (cello).
 * @param {{bus?:typeof appState, a4?:number, minClarity?:number, timbre?:object}} [opts]
 */
export function createCelloAnalyzer({ bus = appState, a4 = CELLO_DEFAULT_A4, minClarity = 0.8, timbre = {} } = {}) {
  const classifier = new TimbreClassifier(timbre);
  let target = null;
  let lastMidi = null;

  /** @param {import('../../shared/contracts.js').PitchFrame} frame */
  function analyze(frame) {
    if (!frame || !(frame.frequency > 0) || frame.clarity < minClarity) return null;
    const midiFloat = frequencyToMidiFloat(frame.frequency, a4);
    const midi = Math.round(midiFloat);
    if (midi < MIDI_MIN - 1 || midi > MIDI_MAX) return null;

    if (frame.isNewOnset || midi !== lastMidi) classifier.reset();
    lastMidi = midi;

    // Timbre nur bei mehrdeutigen Tönen (leer vs. 4. Finger) relevant.
    const t = classifier.update(frame);
    const ambiguous = isOpenAmbiguous(midi);
    const fingering = chooseFingering(midi, ambiguous ? t.isOpenString : null);
    if (!fingering) return null;

    const confidence = ambiguous
      ? frame.clarity * (0.5 + 0.5 * t.certainty)
      : frame.clarity;

    return {
      instrumentId: 'cello',
      noteName: midiToNoteName(midi),
      octave: midiToOctave(midi),
      midi,
      frequency: frame.frequency,
      centsDeviation: centsBetween(frame.frequency, midi, a4),
      stringIndex: fingering.stringIndex,
      position: fingering.position,
      finger: fingering.finger,
      fret: null,
      isOpenString: fingering.isOpen,
      confidence,
      timestamp: frame.timestamp
    };
  }

  function feedback(note) {
    if (!target) return;
    const cents = 1200 * Math.log2(note.frequency / target.frequency);
    const tol = target.toleranceCents ?? 15;
    let ok = Math.abs(cents) <= tol;
    if (ok && target.targetString != null) ok = note.stringIndex === target.targetString;
    if (ok && target.targetPosition != null) ok = note.position === target.targetPosition;
    if (ok && target.targetFinger != null) ok = note.finger === target.targetFinger;
    bus.emit(EVENTS.LESSON_FEEDBACK, {
      target, actual: note, isCorrect: ok, centsDeviation: cents, timestamp: note.timestamp
    });
  }

  const offs = [
    bus.on(EVENTS.PITCH_FRAME, (frame) => {
      const note = analyze(frame);
      if (!note) return;
      bus.emit(EVENTS.INSTRUMENT_NOTE, note);
      feedback(note);
    }),
    bus.on(EVENTS.LESSON_TARGET, (t) => { target = t; })
  ];

  return {
    analyze,
    setA4(v) { a4 = v; },
    dispose() { offs.forEach((off) => off()); }
  };
}

export default celloProfile;

/**
 * Cello-Griffbrettmodell: Saiten, Stimmung (Kammerton), Lagen 1-7, Finger 1-4.
 * Reine Logik, kein DOM/Audio.
 */

export const NOTE_NAMES = Object.freeze(['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']);

/** Leere Saiten (stringIndex 1 = A, höchste Saite ... 4 = C) nach Contract: 1-4. Hier aufsteigend C→A. */
export const OPEN_STRINGS = Object.freeze([
  Object.freeze({ stringIndex: 4, name: 'C2', midi: 36 }),
  Object.freeze({ stringIndex: 3, name: 'G2', midi: 43 }),
  Object.freeze({ stringIndex: 2, name: 'D3', midi: 50 }),
  Object.freeze({ stringIndex: 1, name: 'A3', midi: 57 })
]);

/** Offset (Halbtöne über leerer Saite) des 1. Fingers je Lage 1-7 (diatonisch: D E F G A H C). */
export const POSITION_BASE_OFFSETS = Object.freeze([2, 4, 5, 7, 9, 11, 12]);
/** Natürliche Fingerabstände relativ zum 1. Finger innerhalb einer Lage. */
export const FINGER_FRAME = Object.freeze([0, 2, 3, 5]);
/** Maximale tonale Anpassung (Halbtöne) eines Fingers nach unten/oben. */
export const FINGER_ADJUST = 1;

export const MIDI_MIN = 36; // C2
export const MIDI_MAX = 81; // A5 (A4+ Reserve, Daumenlagen)

/** MIDI -> Frequenz bei Kammerton a4. */
export function midiToFrequency(midi, a4 = 440) {
  return a4 * Math.pow(2, (midi - 69) / 12);
}

/** Frequenz -> fraktionale MIDI-Nummer. */
export function frequencyToMidiFloat(freq, a4 = 440) {
  return 69 + 12 * Math.log2(freq / a4);
}

export function midiToNoteName(midi) {
  return NOTE_NAMES[((midi % 12) + 12) % 12];
}

export function midiToOctave(midi) {
  return Math.floor(midi / 12) - 1;
}

/** Cent-Abweichung von freq zu exakter Frequenz von midi. */
export function centsBetween(freq, midi, a4 = 440) {
  return 1200 * Math.log2(freq / midiToFrequency(midi, a4));
}

/** Saiten mit Frequenzen für gegebenen Kammerton. */
export function getStrings(a4 = 440) {
  return OPEN_STRINGS.map((s) => ({ ...s, frequency: midiToFrequency(s.midi, a4) }));
}

/**
 * Alle möglichen Griffe für eine MIDI-Nummer.
 * @param {number} midi
 * @returns {{stringIndex:number, position:number|null, finger:number, adjust:number, isOpen:boolean}[]}
 *   sortiert: leere Saite zuerst, dann |adjust|, Lage, tiefste Saite
 */
export function findFingerings(midi) {
  const out = [];
  if (midi < MIDI_MIN || midi > MIDI_MAX) return out;
  for (const s of OPEN_STRINGS) {
    const offset = midi - s.midi;
    if (offset < 0) continue;
    if (offset === 0) {
      out.push({ stringIndex: s.stringIndex, position: 1, finger: 0, adjust: 0, isOpen: true });
      continue;
    }
    POSITION_BASE_OFFSETS.forEach((base, pi) => {
      FINGER_FRAME.forEach((rel, fi) => {
        const adjust = offset - (base + rel);
        if (Math.abs(adjust) <= FINGER_ADJUST) {
          out.push({ stringIndex: s.stringIndex, position: pi + 1, finger: fi + 1, adjust, isOpen: false });
        }
      });
    });
  }
  return out.sort((a, b) =>
    Number(b.isOpen) - Number(a.isOpen) ||
    Math.abs(a.adjust) - Math.abs(b.adjust) ||
    a.position - b.position ||
    b.stringIndex - a.stringIndex // tiefere Saite (höherer Index) vorziehen bei Gleichstand
  );
}

/**
 * Bester Griff. openHint: true = leere Saite bevorzugen, false = gegriffen erzwingen,
 * null/undefined = neutral (leere Saite bevorzugt, wenn möglich).
 */
export function chooseFingering(midi, openHint = null) {
  let list = findFingerings(midi);
  if (openHint === false) {
    const fretted = list.filter((f) => !f.isOpen);
    if (fretted.length) list = fretted;
  } else if (openHint === true) {
    const open = list.filter((f) => f.isOpen);
    if (open.length) list = open;
  }
  return list[0] ?? null;
}

/** Gibt true, wenn der Ton gleichzeitig leer und als 4. Finger der tieferen Saite spielbar ist. */
export function isOpenAmbiguous(midi) {
  const l = findFingerings(midi);
  return l.some((f) => f.isOpen) && l.some((f) => !f.isOpen && f.finger === 4);
}

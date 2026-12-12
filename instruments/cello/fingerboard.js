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
/** Maximale tonale Anpassung (Halbtöne) eines Fingers nach unten/oben (inkl. 1/2-Lage & weite Lage). */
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
 * Ergonomische Kostenfunktion für realistische Cello-Griffe:
 * - Niedrige Lagen (insb. 1. Lage inkl. 1/2-Lage & gestreckter 4. Finger) haben klare Priorität!
 * - Verhindert, dass Halbtöne wie G#2, A#2 oder Töne auf der A-Saite wegen adjust===0
 *   in die 4.-7. Lage der C- oder G-Saite verlegt werden.
 */
function fingeringCost(f, context = null) {
  // Leere Saite ist im Standardfall optimal
  let cost = f.isOpen ? 0 : 1.0;

  if (!f.isOpen) {
    // 1. Lage (pos 1) stark bevorzugen; höhere Lagen kosten progressiv mehr
    cost += (f.position - 1) * 3.2;
    // Halbtöne über der leeren Saite fließen sanft ein -> wählt natürlich die nächstliegende Saite
    cost += f.offset * 0.45;
    // Eng/weit gestreckter Finger innerhalb derselben Lage kostet nur minimal extra (0.55 < 1 Lagensprung!)
    cost += Math.abs(f.adjust) * 0.55;
  }

  // Optionale Lagen-/Saiten-Kontinuität aus aktivem Spiel oder Lektions-Zielvorgabe
  if (context) {
    if (context.targetString != null && f.stringIndex === context.targetString) {
      cost -= 8.0;
    }
    if (context.targetPosition != null && f.position === context.targetPosition) {
      cost -= 5.0;
    }
    if (context.lastStringIndex != null && f.stringIndex === context.lastStringIndex && f.offset <= 7) {
      cost -= 0.4;
    }
  }

  return cost;
}

/**
 * Alle möglichen Griffe für eine MIDI-Nummer.
 * @param {number} midi
 * @param {{targetString?:number|null, targetPosition?:number|null, lastStringIndex?:number|null}|null} [context]
 * @returns {{stringIndex:number, position:number, finger:number, adjust:number, offset:number, isOpen:boolean}[]}
 */
export function findFingerings(midi, context = null) {
  const out = [];
  if (midi < MIDI_MIN || midi > MIDI_MAX) return out;

  for (const s of OPEN_STRINGS) {
    const offset = midi - s.midi;
    if (offset < 0) continue;

    if (offset === 0) {
      out.push({
        stringIndex: s.stringIndex,
        position: 1,
        finger: 0,
        adjust: 0,
        offset: 0,
        isOpen: true
      });
      continue;
    }

    // Hohe Töne oberhalb der 7. Lage (+17 Halbtöne) auf den höchsten erreichbaren Saiten abbilden
    if (offset > 18 && s.stringIndex !== 1) continue;

    POSITION_BASE_OFFSETS.forEach((base, pi) => {
      FINGER_FRAME.forEach((rel, fi) => {
        const adjust = offset - (base + rel);
        if (Math.abs(adjust) <= FINGER_ADJUST) {
          out.push({
            stringIndex: s.stringIndex,
            position: pi + 1,
            finger: fi + 1,
            adjust,
            offset,
            isOpen: false
          });
        }
      });
    });

    // Daumenlagen-Fallback auf der A-Saite (> Halbton 18 bis MIDI_MAX)
    if (s.stringIndex === 1 && offset > 18) {
      out.push({
        stringIndex: 1,
        position: 7,
        finger: Math.min(4, Math.max(1, offset - 14)),
        adjust: 0,
        offset,
        isOpen: false
      });
    }
  }

  return out.sort((a, b) =>
    fingeringCost(a, context) - fingeringCost(b, context) ||
    a.position - b.position ||
    Math.abs(a.adjust) - Math.abs(b.adjust) ||
    a.offset - b.offset
  );
}

/**
 * Bester Griff. openHint: true = leere Saite bevorzugen, false = gegriffen erzwingen,
 * null/undefined = neutral (leere Saite bevorzugt, wenn möglich).
 */
export function chooseFingering(midi, openHint = null, context = null) {
  let list = findFingerings(midi, context);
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

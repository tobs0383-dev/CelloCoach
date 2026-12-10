/**
 * Standard-MIDI-File-Encoder (SMF Format 0, 480 TPQN) fuer CelloCoach
 * (shared/export/midiExporter.js).
 *
 * Besonderheit fuer Streicher/Cello:
 * - Exportiert Note-On / Note-Off mit Velocity aus der gespielten Dynamik
 * - Optional `includePitchBend = true` (Standard): Schreibt die gemessene Cents-Intonationskurve
 *   als MIDI Pitch-Bend (+/- 2 Halbtoene = +/- 200 Cents), sodass man in einer DAW oder
 *   im spaeteren CelloCoach-Editor die echte Intonation hoeren und sehen kann!
 * - Setzt General-MIDI-Programm #42 (Cello, 0-basiert = 42).
 */

const TPQN = 480; // Ticks per Quarter Note
const PITCH_BEND_RANGE_CENTS = 200; // Standard GM Pitch-Bend Range: +/- 2 Halbtoene

function writeVarLen(value) {
  let v = Math.max(0, Math.floor(value));
  const bytes = [v & 0x7f];
  v >>= 7;
  while (v > 0) {
    bytes.unshift((v & 0x7f) | 0x80);
    v >>= 7;
  }
  return bytes;
}

function writeUint32BE(val) {
  return [
    (val >>> 24) & 0xff,
    (val >>> 16) & 0xff,
    (val >>> 8) & 0xff,
    val & 0xff,
  ];
}

function writeUint16BE(val) {
  return [(val >>> 8) & 0xff, val & 0xff];
}

function stringToAsciiBytes(str) {
  const clean = String(str || 'CelloCoach Take').replace(/[^\x20-\x7E]/g, '_');
  const out = [];
  for (let i = 0; i < clean.length; i += 1) {
    out.push(clean.charCodeAt(i));
  }
  return out;
}

function centsToPitchBend14Bit(cents) {
  const clamped = Math.max(-PITCH_BEND_RANGE_CENTS, Math.min(PITCH_BEND_RANGE_CENTS, cents || 0));
  const normalized = clamped / PITCH_BEND_RANGE_CENTS; // -1 .. +1
  const value = Math.round(8192 + normalized * 8191);
  return Math.max(0, Math.min(16383, value));
}

/**
 * Erzeugt ein binaeres Standard-MIDI-File (Uint8Array) aus einem SessionRecorder-Take.
 * @param {object} take Take-Snapshot aus SessionRecorder
 * @param {object} [options]
 * @param {boolean} [options.includePitchBend=true] Intonationskurve als Pitch-Bend einbetten
 * @param {number} [options.pitchBendStepMs=40] Mindestabstand zwischen Pitch-Bend-Events
 * @param {number} [options.program=42] GM Instrument (42 = Cello)
 * @returns {Uint8Array}
 */
export function encodeTakeToMidiBytes(take, options = {}) {
  const includePitchBend = options.includePitchBend ?? true;
  const pitchBendStepMs = options.pitchBendStepMs ?? 40;
  const program = options.program ?? 42; // GM Cello (0-indexed: 42 = 43rd program "Cello")

  const bpm = Number.isFinite(take?.bpm) && take.bpm > 0 ? take.bpm : 90;
  const usPerQuarter = Math.round(60000000 / bpm);
  const msToTicks = (ms) => Math.max(0, Math.round((ms / 60000) * bpm * TPQN));

  /** @type {Array<{tick:number, order:number, bytes:number[]}>} */
  const timeline = [];

  // Track-Name Meta-Event
  const titleBytes = stringToAsciiBytes(take?.title || 'CelloCoach Zuletzt gespielt');
  timeline.push({
    tick: 0,
    order: 0,
    bytes: [0xff, 0x03, ...writeVarLen(titleBytes.length), ...titleBytes],
  });

  // Tempo Meta-Event
  timeline.push({
    tick: 0,
    order: 1,
    bytes: [
      0xff,
      0x51,
      0x03,
      (usPerQuarter >>> 16) & 0xff,
      (usPerQuarter >>> 8) & 0xff,
      usPerQuarter & 0xff,
    ],
  });

  // Taktart Meta-Event (Default 4/4)
  const [num, den] = Array.isArray(take?.timeSignature) ? take.timeSignature : [4, 4];
  const denPow = Math.max(0, Math.round(Math.log2(den || 4)));
  timeline.push({
    tick: 0,
    order: 2,
    bytes: [0xff, 0x58, 0x04, num || 4, denPow, 24, 8],
  });

  // Kanal 0: GM Program Change -> Cello (42)
  timeline.push({
    tick: 0,
    order: 3,
    bytes: [0xc0, program & 0x7f],
  });

  // Pitch-Bend Sensitivity RPN (0,0) auf +/- 2 Halbtoene setzen
  if (includePitchBend) {
    const rpnEvents = [
      [0xb0, 101, 0],
      [0xb0, 100, 0],
      [0xb0, 6, 2],   // 2 Halbtoene
      [0xb0, 38, 0],
      [0xb0, 101, 127],
      [0xb0, 100, 127],
    ];
    rpnEvents.forEach((bytes, idx) => {
      timeline.push({ tick: 0, order: 4 + idx, bytes });
    });
  }

  const notes = Array.isArray(take?.notes) ? take.notes : [];

  notes.forEach((note) => {
    if (!Number.isFinite(note.midi)) return;
    const midiNote = Math.max(0, Math.min(127, Math.round(note.midi)));
    const velocity = Math.max(1, Math.min(127, Math.round(note.velocity ?? 80)));
    const startTick = msToTicks(note.startMs);
    const endTick = Math.max(startTick + 12, msToTicks(note.endMs ?? (note.startMs + note.durationMs)));

    // Vor Note-On: Initialen Pitch-Bend setzen
    if (includePitchBend) {
      const startCents = note.pitchCurve?.length ? note.pitchCurve[0].cents : (note.meanCents || 0);
      const pb = centsToPitchBend14Bit(startCents);
      timeline.push({
        tick: startTick,
        order: 20,
        bytes: [0xe0, pb & 0x7f, (pb >> 7) & 0x7f],
      });
    }

    // Note On
    timeline.push({
      tick: startTick,
      order: 30,
      bytes: [0x90, midiNote, velocity],
    });

    // Pitch-Bend-Verlauf innerhalb der Note
    if (includePitchBend && Array.isArray(note.pitchCurve) && note.pitchCurve.length > 1) {
      let lastDt = 0;
      for (let i = 1; i < note.pitchCurve.length; i += 1) {
        const pt = note.pitchCurve[i];
        if (pt.dtMs - lastDt < pitchBendStepMs) continue;
        lastDt = pt.dtMs;
        const ptTick = msToTicks(note.startMs + pt.dtMs);
        if (ptTick <= startTick || ptTick >= endTick) continue;
        const pb = centsToPitchBend14Bit(pt.cents);
        timeline.push({
          tick: ptTick,
          order: 25,
          bytes: [0xe0, pb & 0x7f, (pb >> 7) & 0x7f],
        });
      }
    }

    // Note Off (order 10 damit Note-Off vor gleichzeitigem naechstem Note-On kommt)
    timeline.push({
      tick: endTick,
      order: 10,
      bytes: [0x80, midiNote, 0x40],
    });
  });

  // Am Ende Pitch-Bend auf Mitte zuruecksetzen
  if (includePitchBend && notes.length > 0) {
    const lastEndMs = notes[notes.length - 1].endMs || 0;
    timeline.push({
      tick: msToTicks(lastEndMs) + 2,
      order: 40,
      bytes: [0xe0, 0x00, 0x40], // 8192 = Center
    });
  }

  // Chronologisch sortieren
  timeline.sort((a, b) => (a.tick !== b.tick ? a.tick - b.tick : a.order - b.order));

  // Delta-Ticks serialisieren
  const trackBytes = [];
  let prevTick = 0;
  for (const ev of timeline) {
    const delta = Math.max(0, ev.tick - prevTick);
    prevTick = ev.tick;
    trackBytes.push(...writeVarLen(delta), ...ev.bytes);
  }

  // End-of-Track Meta-Event
  trackBytes.push(0x00, 0xff, 0x2f, 0x00);

  // Header Chunk (MThd, Format 0, 1 Track, TPQN = 480) + Track Chunk (MTrk)
  const header = [
    0x4d, 0x54, 0x68, 0x64, // "MThd"
    ...writeUint32BE(6),
    ...writeUint16BE(0),    // Format 0
    ...writeUint16BE(1),    // 1 Track
    ...writeUint16BE(TPQN),
  ];

  const trackHeader = [
    0x4d, 0x54, 0x72, 0x6b, // "MTrk"
    ...writeUint32BE(trackBytes.length),
  ];

  return new Uint8Array([...header, ...trackHeader, ...trackBytes]);
}

/**
 * Erzeugt ein MIDI-Blob (`audio/midi`) aus einem Take.
 */
export function createMidiBlob(take, options = {}) {
  const bytes = encodeTakeToMidiBytes(take, options);
  return new Blob([bytes], { type: 'audio/midi' });
}

export default {
  encodeTakeToMidiBytes,
  createMidiBlob,
};

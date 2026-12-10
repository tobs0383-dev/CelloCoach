/**
 * Intonations-Daten-Exporter fuer CelloCoach (shared/export/intonationExporter.js).
 * Exportiert:
 * 1. Vollstaendiges JSON (`cellocoach.take.v1`, ohne Roh-Audio-Array, perfekt zum Re-Import
 *    in den spaeteren Editor-Modus oder zur Archivierung)
 * 2. Frame-genaue CSV-Tabelle (Zeit, Frequenz, MIDI, Note, Cents, RMS, Saite, Timbre/Leersaite)
 *    fuer Excel / LibreOffice / Python-Analysen
 * 3. Noten-Zusammenfassungs-CSV (pro gespieltem Ton: Start, Dauer, mittlere Cents, Min/Max Cents, Saite)
 */

/**
 * Erstellt ein kompaktes, Editor-kompatibles JSON-Objekt (ohne Millionen PCM-Samples).
 * @param {object} take
 * @returns {string} Formatiertes JSON
 */
export function serializeTakeToIntonationJson(take) {
  if (!take) return '{}';
  const payload = {
    schemaVersion: take.schemaVersion || 'cellocoach.take.v1',
    id: take.id,
    title: take.title,
    instrument: take.instrument || 'cello',
    createdAt: take.createdAt,
    a4Hz: take.a4Hz,
    bpm: take.bpm,
    timeSignature: take.timeSignature,
    durationMs: take.durationMs,
    summary: take.summary,
    notes: take.notes || [],
    frames: take.frames || [],
  };
  return JSON.stringify(payload, null, 2);
}

/**
 * Erstellt eine CSV-Datei aller kontinuierlichen Pitch-Frames (Semikolon-getrennt oder Komma-getrennt).
 * Standardmaessig Semikolon + Punkt-Dezimalzahlen oder Komma-getrennt (RFC 4180) fuer maximale Kompatibilitaet.
 * @param {object} take
 * @param {{delimiter?:string}} [options]
 * @returns {string}
 */
export function serializeFramesToCsv(take, options = {}) {
  const sep = options.delimiter || ',';
  const headers = [
    'time_ms',
    'has_pitch',
    'frequency_hz',
    'midi',
    'note_name',
    'cents_deviation',
    'rms',
    'confidence',
    'cello_string',
    'timbre_class',
    'high_harmonic_ratio',
    'target_midi',
  ];

  const rows = [headers.join(sep)];
  const frames = Array.isArray(take?.frames) ? take.frames : [];

  for (const f of frames) {
    rows.push(
      [
        f.tMs ?? 0,
        f.hasPitch ? 1 : 0,
        f.frequency ?? 0,
        f.midi ?? '',
        f.noteName ?? '',
        f.cents ?? 0,
        f.rms ?? 0,
        f.confidence ?? 0,
        f.stringName ?? '',
        f.timbreClass ?? '',
        f.highHarmonicRatio ?? '',
        f.targetMidi ?? '',
      ].join(sep)
    );
  }

  return rows.join('\r\n');
}

/**
 * Erstellt eine kompakte CSV-Liste der erkannten Einzelnoten inkl. mittlerer Intonation.
 * @param {object} take
 * @param {{delimiter?:string}} [options]
 * @returns {string}
 */
export function serializeNotesToCsv(take, options = {}) {
  const sep = options.delimiter || ',';
  const headers = [
    'note_index',
    'start_ms',
    'end_ms',
    'duration_ms',
    'midi',
    'note_name',
    'mean_freq_hz',
    'mean_cents',
    'min_cents',
    'max_cents',
    'velocity',
    'cello_string',
    'fingering_type',
    'target_midi',
  ];

  const rows = [headers.join(sep)];
  const notes = Array.isArray(take?.notes) ? take.notes : [];

  notes.forEach((n, idx) => {
    rows.push(
      [
        idx + 1,
        n.startMs,
        n.endMs,
        n.durationMs,
        n.midi,
        n.noteName || '',
        n.meanFreqHz,
        n.meanCents,
        n.minCents,
        n.maxCents,
        n.velocity,
        n.stringName || '',
        n.fingeringType || '',
        n.targetMidi ?? '',
      ].join(sep)
    );
  });

  return rows.join('\r\n');
}

export function createIntonationJsonBlob(take) {
  const text = serializeTakeToIntonationJson(take);
  return new Blob([text], { type: 'application/json;charset=utf-8' });
}

export function createFramesCsvBlob(take, options = {}) {
  // UTF-8 BOM voranstellen, damit Excel unter Windows Umlaute/Spalten sofort sauber erkennt
  const text = '\uFEFF' + serializeFramesToCsv(take, options);
  return new Blob([text], { type: 'text/csv;charset=utf-8' });
}

export function createNotesCsvBlob(take, options = {}) {
  const text = '\uFEFF' + serializeNotesToCsv(take, options);
  return new Blob([text], { type: 'text/csv;charset=utf-8' });
}

export default {
  serializeTakeToIntonationJson,
  serializeFramesToCsv,
  serializeNotesToCsv,
  createIntonationJsonBlob,
  createFramesCsvBlob,
  createNotesCsvBlob,
};

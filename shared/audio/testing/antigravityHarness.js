import { appState, EVENTS } from '../../core/appState.js';
import {
  startWavFileEmulation,
  stopPitchEngine,
  configurePreFilters,
  setRmsThreshold,
  getRmsThreshold
} from '../audio/pitchEngine.js';

const STRING_LABELS = { 1: 'A3', 2: 'D3', 3: 'G2', 4: 'C2' };
const NOTE_TO_SEMI = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4,
  F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, H: 11
};

/**
 * Wandelt z. B. "C#2", "G2:open", "A#2@G2" oder MIDI-Zahlen in ein Soll-Objekt um.
 */
function parseExpectedSpec(item) {
  if (typeof item === 'number') {
    return { midi: item, expectedString: null };
  }
  if (item && typeof item === 'object') {
    const midi = Number.isFinite(item.midi) ? item.midi : parseExpectedSpec(String(item.note || '')).midi;
    return { midi, expectedString: item.string || item.stringName || null };
  }
  const raw = String(item || '').trim();
  const [notePart, stringPart] = raw.split('@');
  const m = /^([A-GH][#b]?)(-?\d+)$/i.exec(notePart.trim());
  if (!m) return { midi: null, expectedString: stringPart || null };
  const nameKey = m[1][0].toUpperCase() + (m[1][1] || '');
  const semi = NOTE_TO_SEMI[nameKey];
  const oct = Number(m[2]);
  const midi = semi != null ? (oct + 1) * 12 + semi : null;
  return { midi, expectedString: stringPart ? stringPart.trim() : null };
}

/**
 * Gruppiert rohe INSTRUMENT_NOTE-Frames in zusammenhängende Noten-Events
 * (inkl. Geisternoten-Markierung < minNoteMs für saubere Diagnose).
 */
function segmentDetectedNotes(noteFrames, { gapResetMs = 150, minNoteMs = 110 } = {}) {
  const segments = [];
  let cur = null;

  for (const n of noteFrames) {
    const split =
      !cur ||
      n.midi !== cur.midi ||
      (n.tMs - cur.endMs) > gapResetMs ||
      (n.isNewOnset && (n.tMs - cur.startMs) >= 250);

    if (split) {
      if (cur) segments.push(finalizeSegment(cur, minNoteMs));
      cur = {
        midi: n.midi,
        noteName: `${n.noteName}${n.octave}`,
        stringIndex: n.stringIndex,
        stringName: STRING_LABELS[n.stringIndex] || `S${n.stringIndex}`,
        position: n.position,
        finger: n.finger,
        isOpenString: Boolean(n.isOpenString),
        startMs: n.tMs,
        endMs: n.tMs,
        frames: [n]
      };
    } else {
      cur.endMs = n.tMs;
      cur.frames.push(n);
    }
  }
  if (cur) segments.push(finalizeSegment(cur, minNoteMs));
  return segments;
}

function finalizeSegment(seg, minNoteMs) {
  const durationMs = Math.max(10, Math.round(seg.endMs - seg.startMs));
  const centsList = seg.frames.map((f) => f.cents).sort((a, b) => a - b);
  const medianCents = centsList[centsList.length >> 1] ?? 0;
  const peakRms = seg.frames.reduce((m, f) => Math.max(m, f.rms), 0);

  // Mehrheits-Saite während der Kernphase bestimmen
  const strCounts = new Map();
  for (const f of seg.frames) {
    strCounts.set(f.stringIndex, (strCounts.get(f.stringIndex) || 0) + 1);
  }
  let bestStr = seg.stringIndex;
  let bestCnt = 0;
  strCounts.forEach((cnt, sIdx) => {
    if (cnt > bestCnt) { bestCnt = cnt; bestStr = sIdx; }
  });

  return {
    midi: seg.midi,
    noteName: seg.noteName,
    stringIndex: bestStr,
    stringName: STRING_LABELS[bestStr] || seg.stringName,
    position: seg.position,
    finger: seg.finger,
    isOpenString: seg.isOpenString,
    startMs: Math.round(seg.startMs),
    endMs: Math.round(seg.endMs),
    durationMs,
    frameCount: seg.frames.length,
    medianCents: Number(medianCents.toFixed(2)),
    peakRms: Number(peakRms.toFixed(4)),
    isGhost: durationMs < minNoteMs || seg.frames.length < 5
  };
}

/**
 * Levenshtein-Sequenzvergleich (erkannte bestätigte Noten vs. erwartete Notenliste).
 */
function evaluateAgainstExpected(confirmedNotes, expectedSpecs = []) {
  const exp = expectedSpecs.map(parseExpectedSpec).filter((e) => e.midi != null);
  if (!exp.length) return null;

  const act = confirmedNotes;
  const m = exp.length;
  const n = act.length;
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));

  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = exp[i - 1].midi === act[j - 1].midi ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,       // fehlende Note (Drop)
        dp[i][j - 1] + 1,       // Geister-/Zusatznote (Insert)
        dp[i - 1][j - 1] + cost // Treffer oder Verwechslung (Octave/Pitch error)
      );
    }
  }

  const editDistance = dp[m][n];
  const pitchAccuracy = Number(Math.max(0, 1 - editDistance / Math.max(m, n)).toFixed(4));

  // Oktavfehler (+/- 12 Halbtöne) & Saitenfehler separat zählen
  let octaveErrors = 0;
  let stringMismatches = 0;
  const minLen = Math.min(m, n);
  for (let k = 0; k < minLen; k++) {
    const diff = Math.abs(act[k].midi - exp[k].midi);
    if (diff === 12) octaveErrors++;
    if (exp[k].expectedString && act[k].stringName !== exp[k].expectedString) {
      stringMismatches++;
    }
  }

  return {
    expectedCount: m,
    detectedConfirmedCount: n,
    editDistance,
    pitchAccuracy,
    octaveErrors,
    stringMismatches,
    passed: editDistance === 0 && stringMismatches === 0
  };
}

/**
 * Installiert `window.__ccTest` für automatisierte Antigravity-Testläufe & DSP-Tuning.
 *
 * Beispiel-Aufruf für Antigravity in der Browser-Konsole / Playwright:
 *   const report = await window.__ccTest.runWavUrl('./test-audio/c-g-chromatic.wav', {
 *     expected: ['C2@C2','C#2@C2','D2@C2','D#2@C2','E2@C2','F2@C2','F#2@C2','G2@G2','G#2@G2','A2@G2','A#2@G2','B2@G2'],
 *     dspConfig: { yinThreshold: 0.26, subharmonicTolerance: 1.8 }
 *   });
 */
export function initAntigravityHarness(controls = {}) {
  if (typeof window === 'undefined') return null;

  let currentDspOverride = {};

  async function runBuffer(arrayBuffer, options = {}) {
    const {
      label = 'unnamed-take',
      expected = [],
      dspConfig = null,
      monitorVolume = 0.0, // standardmäßig lautlos für schnelle Batch-Läufe!
      minNoteMs = 110,
      gapResetMs = 150,
      includeRawFrames = false
    } = options;

    await stopPitchEngine();

    if (dspConfig && typeof dspConfig === 'object') {
      currentDspOverride = { ...currentDspOverride, ...dspConfig };
      configurePreFilters(currentDspOverride);
      if (Number.isFinite(dspConfig.rmsThreshold)) {
        setRmsThreshold(dspConfig.rmsThreshold);
      }
    }

    const rawFrames = [];
    const noteFrames = [];
    let t0 = null;

    let resolveEnded;
    const endedPromise = new Promise((res) => { resolveEnded = res; });

    const offFrame = appState.on(EVENTS.PITCH_FRAME, (f) => {
      if (t0 === null) t0 = f.timestamp;
      rawFrames.push({
        tMs: Math.round(f.timestamp - t0),
        frequency: Number((f.frequency || 0).toFixed(3)),
        clarity: Number((f.clarity || 0).toFixed(3)),
        rms: Number((f.rmsVolume || 0).toFixed(5)),
        isNewOnset: Boolean(f.isNewOnset),
        highHarmonicRatio: Number((f.highHarmonicRatio || 0).toFixed(4))
      });
    });

    const offNote = appState.on(EVENTS.INSTRUMENT_NOTE, (n) => {
      if (t0 === null) t0 = n.timestamp;
      noteFrames.push({
        tMs: Math.round(n.timestamp - t0),
        midi: n.midi,
        noteName: n.noteName,
        octave: n.octave,
        frequency: Number(n.frequency.toFixed(3)),
        cents: Number((n.centsDeviation ?? 0).toFixed(2)),
        rms: Number((n.rmsVolume ?? 0).toFixed(5)),
        clarity: Number((n.clarity ?? 0).toFixed(3)),
        stringIndex: n.stringIndex,
        position: n.position,
        finger: n.finger,
        isOpenString: Boolean(n.isOpenString),
        isNewOnset: Boolean(n.isNewOnset)
      });
    });

    const offState = appState.on(EVENTS.AUDIO_STATE, (s) => {
      if (s?.status === 'off' && s?.mode === 'wav-ended') {
        resolveEnded();
      } else if (s?.status === 'error') {
        resolveEnded();
      }
    });

    let durationSec = 0;
    try {
      const info = await startWavFileEmulation(arrayBuffer, { monitorVolume });
      durationSec = info?.durationSec || 0;
      // Sicherheits-Timeout (Dauer + 1.5s Puffer), falls Tab gedrosselt wird
      await Promise.race([
        endedPromise,
        new Promise((r) => setTimeout(r, Math.ceil((durationSec + 1.5) * 1000)))
      ]);
    } finally {
      offFrame();
      offNote();
      offState();
      await stopPitchEngine();
    }

    const allSegments = segmentDetectedNotes(noteFrames, { gapResetMs, minNoteMs });
    const confirmedNotes = allSegments.filter((s) => !s.isGhost);
    const ghostNotes = allSegments.filter((s) => s.isGhost);
    const evaluation = evaluateAgainstExpected(confirmedNotes, expected);

    return {
      label,
      durationSec: Number(durationSec.toFixed(2)),
      dspConfig: { rmsThreshold: getRmsThreshold(), ...currentDspOverride },
      counts: {
        totalPitchFrames: rawFrames.length,
        voicedFrames: rawFrames.filter((f) => f.frequency > 0).length,
        confirmedNotes: confirmedNotes.length,
        ghostNotes: ghostNotes.length
      },
      sequence: confirmedNotes.map((n) => `${n.noteName}@${n.stringName}`),
      evaluation,
      confirmedNotes,
      ghostNotes,
      ...(includeRawFrames ? { rawFrames } : {})
    };
  }

  const api = {
    version: '1.0.0',

    /** Setzt DSP-/Filter-Parameter vor oder zwischen Testläufen. */
    setDspConfig(cfg = {}) {
      currentDspOverride = { ...currentDspOverride, ...cfg };
      configurePreFilters(currentDspOverride);
      if (Number.isFinite(cfg.rmsThreshold)) setRmsThreshold(cfg.rmsThreshold);
      return { rmsThreshold: getRmsThreshold(), ...currentDspOverride };
    },

    /** Spielt eine WAV-Datei per URL (z. B. `./fixtures/c_scale.wav`) lautlos ab und liefert den Report. */
    async runWavUrl(url, options = {}) {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status} beim Laden von ${url}`);
      const buf = await res.arrayBuffer();
      return runBuffer(buf, { label: options.label || url, ...options });
    },

    /** Spielt ein Base64- oder ArrayBuffer-Audio ab (falls Antigravity Dateien direkt injiziert). */
    async runWavBase64(base64, options = {}) {
      const clean = base64.includes(',') ? base64.split(',')[1] : base64;
      const bin = atob(clean);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return runBuffer(bytes.buffer, options);
    },

    /**
     * Führt eine komplette Suite aus mehreren Aufnahmen hintereinander aus
     * (ideal als Zielfunktion für Parameter-Optimierung durch Antigravity!).
     * @param {Array<{url:string, label?:string, expected?:string[]}>} cases
     * @param {object} [sharedOptions]
     */
    async runSuite(cases = [], sharedOptions = {}) {
      const results = [];
      for (const c of cases) {
        const rep = await api.runWavUrl(c.url, { ...sharedOptions, ...c });
        results.push(rep);
      }
      const scored = results.filter((r) => r.evaluation);
      const avgAccuracy = scored.length
        ? Number((scored.reduce((s, r) => s + r.evaluation.pitchAccuracy, 0) / scored.length).toFixed(4))
        : null;
      const totalEditDistance = scored.reduce((s, r) => s + r.evaluation.editDistance, 0);
      const totalStringMismatches = scored.reduce((s, r) => s + r.evaluation.stringMismatches, 0);

      return {
        allPassed: scored.length > 0 && scored.every((r) => r.evaluation.passed),
        avgAccuracy,
        totalEditDistance,
        totalStringMismatches,
        results
      };
    },

    controls
  };

  window.__ccTest = api;
  return api;
}

export default initAntigravityHarness;

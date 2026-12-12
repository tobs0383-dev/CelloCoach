import lang from '../../lang/de.js';
import { h } from './dom.js';

const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');
const MAX_NOTES = 12;

// Abgestimmt auf SessionRecorder & reale Cello-Tonleiter-Messdaten
const PAUSE_RESET_MS = 145;          // Stille-Lücke, ab der derselbe Ton neu gesetzt wird
const CANDIDATE_MAX_GAP_MS = 95;     // Überbrückt kurze YIN-Clarity-Lücken im Attack (z. B. 70ms auf leerer G-Saite)
const MIN_CONFIRM_MS = 110;          // Mindestdauer (~10-11 Frames), eliminiert 10-40ms Geisternoten wie C#2
const MIN_CONFIRM_FRAMES = 6;        // Mindestanzahl echter Pitch-Frames vor Anzeige
const MIN_BOW_STROKE_MS = 260;       // Mindestabstand für Bogenwechsel auf demselben Ton
const MIN_NOTE_PEAK_RMS = 0.022;     // Ignoriert leisen Nachhall / Saitenentlastung
const CORE_RMS_RATIO = 0.50;         // Nur Frames >= 50% Peak-RMS zählen zum tragenden Tonkern

// Diatonische Stufen pro Halbton innerhalb einer Oktave (C=0, D=1, E=2, F=3, G=4, A=5, B=6)
const SEMI_TO_STEP = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const SEMI_IS_SHARP = [false, true, false, true, false, false, true, false, true, false, true, false];
const NOTE_INDEX = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4,
  F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, H: 11
};
const STRING_NAMES_CELLO = { 1: 'A', 2: 'D', 3: 'G', 4: 'C' };

// Referenz-Stufe für die UNTERSTE Notenlinie (Linie 1):
// Bassschlüssel: G2 (Oktave 2 * 7 + 4 = 18)
// Violinschlüssel: E4 (Oktave 4 * 7 + 2 = 30)
const CLEF_BOTTOM_STEP = {
  bass: 18,
  treble: 30
};

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) el.setAttribute(k, String(v));
  }
  if (text != null) el.textContent = text;
  return el;
}

function resolveMidiAndPitch(note) {
  if (Number.isFinite(note.midi)) {
    const midi = Math.round(note.midi);
    const semi = ((midi % 12) + 12) % 12;
    const octave = Math.floor(midi / 12) - 1;
    return {
      midi,
      diatonicStep: octave * 7 + SEMI_TO_STEP[semi],
      isSharp: SEMI_IS_SHARP[semi]
    };
  }
  const cleanName = String(note.noteName || 'C').trim();
  const semi = NOTE_INDEX[cleanName] ?? 0;
  const octave = Number.isFinite(note.octave) ? note.octave : 3;
  const midi = (octave + 1) * 12 + semi;
  return {
    midi,
    diatonicStep: octave * 7 + SEMI_TO_STEP[semi],
    isSharp: cleanName.includes('#') || SEMI_IS_SHARP[semi]
  };
}

function classifyIntonation(cents) {
  const abs = Math.abs(cents || 0);
  if (abs <= 12) return 'ok';
  if (abs <= 28) return 'warn';
  return 'bad';
}

/**
 * Berechnet den eingeschwungenen Kern-Cent-Wert eines Tons:
 * - Überspringt die ersten Einschwing-Frames (Attack-Drift z. B. D2 -22c).
 * - Filtert leise Auskling-Frames (< 50% Peak-RMS, z. B. A2 Fingerabheben -29c).
 * - Schneidet per 25%-Quantil-Trimming beidseitig verbleibende Absetz-Schnalzer (z. B. D2 +33c) ab.
 * - Mittelt den Kern RMS²-gewichtet.
 */
function computeStableCoreCents(samples, peakRms) {
  if (!samples || samples.length === 0) return 0;
  if (samples.length <= 2) {
    return Math.round(samples[samples.length - 1].cents);
  }

  const skipAttack = samples.length >= 12 ? 4 : samples.length >= 6 ? 2 : 1;
  const postAttack = samples.slice(skipAttack);

  const rmsFloor = peakRms > 0 ? peakRms * CORE_RMS_RATIO : 0;
  let core = rmsFloor > 0
    ? postAttack.filter((s) => s.rms >= rmsFloor)
    : postAttack;

  if (core.length < 4) {
    core = postAttack;
  }

  let working = core;
  if (core.length >= 6) {
    const sorted = core.slice().sort((a, b) => a.cents - b.cents);
    const trim = Math.max(1, Math.floor(sorted.length * 0.25));
    if (sorted.length - trim * 2 >= 2) {
      working = sorted.slice(trim, sorted.length - trim);
    }
  }

  let weightedSum = 0;
  let weightTotal = 0;
  for (const s of working) {
    const r = s.rms > 0 ? s.rms : 0.02;
    const w = r * r * (s.confidence || 0.9);
    weightedSum += s.cents * w;
    weightTotal += w;
  }

  const mean = weightTotal > 0
    ? weightedSum / weightTotal
    : working.reduce((acc, s) => acc + s.cents, 0) / working.length;

  return Math.round(mean);
}

function formatStringLabel(note) {
  if (note.instrumentId === 'cello' && note.stringIndex) {
    const sName = STRING_NAMES_CELLO[note.stringIndex];
    return sName ? `${sName}-${lang.string || 'Saite'}` : `S${note.stringIndex}`;
  }
  if (note.stringIndex != null) {
    return `S${note.stringIndex}`;
  }
  return '';
}

export function createNoteHistory() {
  /** @type {Array<object>} */
  const entries = [];
  let clefMode = 'bass'; // 'bass' | 'treble' | 'auto'

  let activeTracker = null;
  let candidate = null;
  let pendingNewOnset = false;
  let lastOnsetTimestamp = -Infinity;
  let latestFrameRms = 0;
  let unpitchedGapMs = 0;
  let lastFrameTimestamp = null;
  // Auto-Erkennung der Timestamp-Einheit (ms vs. Sekunden)
  // WICHTIG: performance.now() oder Date.now() sind immer in ms!
  // AudioContext.currentTime startet bei < 1e4 und hat kleine Deltas (~0.010s).
  let timestampUnitScale = null;
  let prevRawTimestamp = null;

  const titleEl = h('h2', { class: 'card__title history__title' }, lang.historyTitle);

  const btnBass = h('button', { type: 'button', class: 'btn btn--ghost btn--xs is-active' }, lang.clefBass || '𝄢 Bass');
  const btnTreble = h('button', { type: 'button', class: 'btn btn--ghost btn--xs' }, lang.clefTreble || '𝄞 Violin');
  const btnAuto = h('button', { type: 'button', class: 'btn btn--ghost btn--xs' }, lang.clefAuto || 'Auto');
  const btnClear = h('button', { type: 'button', class: 'btn btn--ghost btn--xs' }, lang.historyClear || 'Leeren');

  const setClef = (mode) => {
    clefMode = mode;
    btnBass.classList.toggle('is-active', mode === 'bass');
    btnTreble.classList.toggle('is-active', mode === 'treble');
    btnAuto.classList.toggle('is-active', mode === 'auto');
    renderStaff();
  };

  btnBass.addEventListener('click', () => setClef('bass'));
  btnTreble.addEventListener('click', () => setClef('treble'));
  btnAuto.addEventListener('click', () => setClef('auto'));
  btnClear.addEventListener('click', () => {
    entries.length = 0;
    activeTracker = null;
    candidate = null;
    pendingNewOnset = false;
    lastOnsetTimestamp = -Infinity;
    unpitchedGapMs = 0;
    renderStaff();
  });

  const toolbar = h('div', { class: 'history__toolbar' },
    titleEl,
    h('div', { class: 'history__controls' }, btnBass, btnTreble, btnAuto, btnClear)
  );

  const emptyHint = h('p', { class: 'history__empty' }, lang.historyEmpty);
  const staffWrap = h('div', { class: 'history__staff-wrap' });
  const el = h('section', { class: 'card history' }, toolbar, staffWrap, emptyHint);

  function chooseActiveClef() {
    if (clefMode === 'bass' || clefMode === 'treble') return clefMode;
    if (entries.length === 0) return 'bass';
    const avgMidi = entries.reduce((sum, e) => sum + e.midi, 0) / entries.length;
    return avgMidi >= 62 ? 'treble' : 'bass';
  }

  function renderStaff() {
    emptyHint.hidden = entries.length > 0;

    const activeClef = chooseActiveClef();
    const bottomLineStep = CLEF_BOTTOM_STEP[activeClef];

    const lineGap = 14;
    const halfStepPx = lineGap / 2;
    const topLineY = 58;
    const bottomLineY = topLineY + 4 * lineGap;
    const svgHeight = 195;
    const clefAreaWidth = 74;
    const noteSpacing = 66;
    const svgWidth = Math.max(760, clefAreaWidth + Math.max(entries.length, 10) * noteSpacing + 30);

    const svg = svgEl('svg', {
      class: 'staff__svg',
      viewBox: `0 0 ${svgWidth} ${svgHeight}`,
      role: 'img',
      'aria-label': lang.historyTitle
    });

    for (let i = 0; i < 5; i++) {
      const y = topLineY + i * lineGap;
      svg.appendChild(svgEl('line', {
        x1: 14,
        y1: y,
        x2: svgWidth - 14,
        y2: y,
        class: 'staff__line'
      }));
    }

    svg.appendChild(svgEl('line', {
      x1: 14, y1: topLineY, x2: 14, y2: bottomLineY, class: 'staff__barline'
    }));
    svg.appendChild(svgEl('line', {
      x1: svgWidth - 14, y1: topLineY, x2: svgWidth - 14, y2: bottomLineY, class: 'staff__barline'
    }));

    if (activeClef === 'bass') {
      svg.appendChild(svgEl('text', {
        x: 22,
        y: topLineY + 3.15 * lineGap,
        class: 'staff__clef staff__clef--bass'
      }, '𝄢'));
    } else {
      svg.appendChild(svgEl('text', {
        x: 20,
        y: bottomLineY - 0.35 * lineGap,
        class: 'staff__clef staff__clef--treble'
      }, '𝄞'));
    }

    entries.forEach((item, idx) => {
      const x = clefAreaWidth + 28 + idx * noteSpacing;
      const offsetSteps = item.diatonicStep - bottomLineStep;
      const y = bottomLineY - offsetSteps * halfStepPx;
      const isLatest = idx === entries.length - 1;

      const group = svgEl('g', {
        class: `staff__note staff__note--${item.state}${isLatest ? ' is-latest' : ''}`
      });

      if (offsetSteps <= -2) {
        for (let s = -2; s >= offsetSteps; s -= 2) {
          const ly = bottomLineY - s * halfStepPx;
          group.appendChild(svgEl('line', {
            x1: x - 16, y1: ly, x2: x + 16, y2: ly, class: 'staff__ledger'
          }));
        }
      }

      if (offsetSteps >= 10) {
        for (let s = 10; s <= offsetSteps; s += 2) {
          const ly = bottomLineY - s * halfStepPx;
          group.appendChild(svgEl('line', {
            x1: x - 16, y1: ly, x2: x + 16, y2: ly, class: 'staff__ledger'
          }));
        }
      }

      if (item.isSharp) {
        group.appendChild(svgEl('text', {
          x: x - 21,
          y: y + 5,
          class: 'staff__accidental'
        }, '♯'));
      }

      const stemDown = offsetSteps >= 4;
      const stemX = stemDown ? x - 7.5 : x + 7.5;
      const stemY2 = stemDown ? y + 36 : y - 36;
      group.appendChild(svgEl('line', {
        x1: stemX, y1: y, x2: stemX, y2: stemY2, class: 'staff__stem'
      }));

      group.appendChild(svgEl('ellipse', {
        cx: x,
        cy: y,
        rx: 8.5,
        ry: 6.2,
        transform: `rotate(-18 ${x} ${y})`,
        class: 'staff__head'
      }));

      if (item.finger != null) {
        const fingerLabel = item.finger === 0 ? '0' : String(item.finger);
        group.appendChild(svgEl('text', {
          x,
          y: topLineY - 26,
          'text-anchor': 'middle',
          class: 'staff__finger'
        }, fingerLabel));
      }

      group.appendChild(svgEl('text', {
        x,
        y: svgHeight - 26,
        'text-anchor': 'middle',
        class: 'staff__label'
      }, `${item.displayName}`));

      const centsSign = item.cents > 0 ? `+${item.cents}` : `${item.cents}`;
      const metaParts = [];
      if (item.stringLabel) metaParts.push(item.stringLabel);
      metaParts.push(`${centsSign}c`);

      group.appendChild(svgEl('text', {
        x,
        y: svgHeight - 10,
        'text-anchor': 'middle',
        class: 'staff__cents'
      }, metaParts.join(' · ')));

      svg.appendChild(group);
    });

    staffWrap.replaceChildren(svg);
    staffWrap.scrollLeft = staffWrap.scrollWidth;
  }

  /**
   * Normiert frame.timestamp / note.timestamp zuverlässig auf Millisekunden!
   * Ursache des vorherigen Bugs: performance.now() liefert z. B. 15000 (ms), was < 1e6 ist
   * und fälschlich mit 1000 multipliziert wurde -> jedes 10ms-Frame-Delta wurde zu 10000ms (> 95ms),
   * sodass der Kandidat bei JEDEM Frame zurückgesetzt wurde!
   */
  function resolveTimestampMs(ts, isFrameTick = false) {
    if (!Number.isFinite(ts) || ts <= 0) {
      return performance.now();
    }

    // Epoch-Timestamps (Date.now() > 1e11) sind garantiert bereits Millisekunden
    if (ts > 1e9) {
      timestampUnitScale = 1;
      return ts;
    }

    if (isFrameTick) {
      if (prevRawTimestamp != null) {
        const rawDelta = ts - prevRawTimestamp;
        if (rawDelta < -0.5) {
          // Stream/WAV wurde neu gestartet -> Einheit neu bestimmen
          timestampUnitScale = null;
        } else if (timestampUnitScale == null && rawDelta > 0) {
          // Ein Audio-Hop dauert ~10.7ms (= 0.0107s).
          // Ist rawDelta < 0.5, liefert die Engine Sekunden (currentTime); sonst Millisekunden (performance.now()).
          timestampUnitScale = rawDelta < 0.5 ? 1000 : 1;
        }
      }
      prevRawTimestamp = ts;
    }

    const scale = timestampUnitScale ?? 1;
    return ts * scale;
  }

  function updateTrackerWithSample(tracker, note, rawCents, rms, tsMs) {
    tracker.lastTimeMs = tsMs;
    tracker.frameCount += 1;
    if (rms > tracker.peakRms) tracker.peakRms = rms;
    tracker.samples.push({
      cents: rawCents,
      rms,
      confidence: note.confidence ?? 0.9
    });

    if (rms >= tracker.peakRms * 0.65) {
      if (note.finger != null) tracker.entry.finger = note.finger;
      const sLabel = formatStringLabel(note);
      if (sLabel) tracker.entry.stringLabel = sLabel;
    }

    const stableCents = computeStableCoreCents(tracker.samples, tracker.peakRms);
    tracker.entry.cents = stableCents;
    tracker.entry.state = classifyIntonation(stableCents);
  }

  function onPitchFrame(frame) {
    if (!frame) return;
    const tsMs = resolveTimestampMs(frame.timestamp, true);
    const dt = lastFrameTimestamp != null && tsMs >= lastFrameTimestamp
      ? Math.min(50, tsMs - lastFrameTimestamp)
      : 10.7;
    lastFrameTimestamp = tsMs;
    latestFrameRms = Number.isFinite(frame.rmsVolume) ? frame.rmsVolume : 0;

    // Zeitachsen-Reset bei neuem WAV-Start oder Re-Start
    if ((activeTracker && tsMs + 50 < activeTracker.lastTimeMs) ||
        (candidate && tsMs + 50 < candidate.lastTimeMs)) {
      activeTracker = null;
      candidate = null;
      pendingNewOnset = false;
      lastOnsetTimestamp = -Infinity;
      unpitchedGapMs = 0;
    }

    const isPitched = frame.frequency > 0 && (frame.clarity ?? 0) >= 0.78;
    if (!isPitched) {
      unpitchedGapMs += dt;
      if (candidate && unpitchedGapMs > CANDIDATE_MAX_GAP_MS) {
        candidate = null;
      }
      if (unpitchedGapMs >= PAUSE_RESET_MS) {
        activeTracker = null;
      }
      return;
    }

    unpitchedGapMs = 0;

    if (frame.isNewOnset && (tsMs - lastOnsetTimestamp) >= MIN_BOW_STROKE_MS) {
      pendingNewOnset = true;
      lastOnsetTimestamp = tsMs;
    }
  }

  function onNote(note) {
    if (!note || (note.confidence != null && note.confidence < 0.45)) return;

    const tsMs = resolveTimestampMs(note.timestamp, false);
    const { midi, diatonicStep, isSharp } = resolveMidiAndPitch(note);
    const rawCents = Number(note.centsDeviation ?? note.cents ?? 0);
    const rms = Number.isFinite(note.rmsVolume) ? note.rmsVolume : latestFrameRms;

    if (note.isNewOnset && (tsMs - lastOnsetTimestamp) >= MIN_BOW_STROKE_MS) {
      pendingNewOnset = true;
      lastOnsetTimestamp = tsMs;
    }

    // 1. Gehaltene bestätigte Note aktualisieren
    if (activeTracker && midi === activeTracker.midi) {
      const gapMs = tsMs - activeTracker.lastTimeMs;
      const strokeAgeMs = tsMs - activeTracker.startTimeMs;
      const shouldSplitSameMidi =
        gapMs > PAUSE_RESET_MS ||
        (pendingNewOnset && strokeAgeMs >= MIN_BOW_STROKE_MS);

      if (!shouldSplitSameMidi) {
        candidate = null;
        pendingNewOnset = false;
        updateTrackerWithSample(activeTracker, note, rawCents, rms, tsMs);
        renderStaff();
        return;
      }
    }

    // 2. Neuen Kandidaten anlegen oder fortführen (überbrückt bis zu 95ms Clarity-Dip wie bei G2)
    if (!candidate || candidate.midi !== midi || (tsMs - candidate.lastTimeMs) > CANDIDATE_MAX_GAP_MS) {
      const octave = Number.isFinite(note.octave) ? note.octave : (Math.floor(midi / 12) - 1);
      const rawName = String(note.noteName || '').replace(/[0-9-]/g, '');
      candidate = {
        midi,
        diatonicStep,
        isSharp,
        displayName: `${rawName || 'C'}${octave}`,
        finger: note.finger,
        stringLabel: formatStringLabel(note),
        startTimeMs: tsMs,
        lastTimeMs: tsMs,
        frameCount: 1,
        peakRms: rms,
        samples: [{ cents: rawCents, rms, confidence: note.confidence ?? 0.9 }]
      };
      return;
    }

    candidate.lastTimeMs = tsMs;
    candidate.frameCount += 1;
    if (rms > candidate.peakRms) candidate.peakRms = rms;
    candidate.samples.push({ cents: rawCents, rms, confidence: note.confidence ?? 0.9 });

    if (rms >= candidate.peakRms * 0.65) {
      if (note.finger != null) candidate.finger = note.finger;
      const sLabel = formatStringLabel(note);
      if (sLabel) candidate.stringLabel = sLabel;
    }

    const durationMs = candidate.lastTimeMs - candidate.startTimeMs;
    const hasEnoughRms = candidate.peakRms === 0 || candidate.peakRms >= MIN_NOTE_PEAK_RMS;

    // 3. Kandidat hat Mindestdauer, Frame-Stabilität und Pegel erreicht -> ins Notensystem pushen!
    if (
      durationMs >= MIN_CONFIRM_MS &&
      candidate.frameCount >= MIN_CONFIRM_FRAMES &&
      hasEnoughRms
    ) {
      const initialCents = computeStableCoreCents(candidate.samples, candidate.peakRms);
      const entry = {
        midi: candidate.midi,
        diatonicStep: candidate.diatonicStep,
        isSharp: candidate.isSharp,
        cents: initialCents,
        state: classifyIntonation(initialCents),
        displayName: candidate.displayName,
        finger: candidate.finger,
        stringLabel: candidate.stringLabel
      };

      entries.push(entry);
      if (entries.length > MAX_NOTES) entries.shift();

      activeTracker = {
        midi: candidate.midi,
        startTimeMs: candidate.startTimeMs,
        lastTimeMs: candidate.lastTimeMs,
        frameCount: candidate.frameCount,
        peakRms: candidate.peakRms,
        samples: candidate.samples,
        entry
      };

      candidate = null;
      pendingNewOnset = false;
      renderStaff();
    }
  }

  renderStaff();

  return { el, onPitchFrame, onNote };
}

export default createNoteHistory;

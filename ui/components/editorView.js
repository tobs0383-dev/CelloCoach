import { h } from './dom.js';
import { getAudioTapNodes } from '../../shared/audio/pitchEngine.js';

// WICHTIG: Exakt wie in noteHistory.js aufgebaut, damit das SVG-System sauber rendert!
const SVG_NS = ['http:', '', 'www.w3.org', '2000', 'svg'].join('/');
const STORAGE_KEY = 'cellocoach:editorDoc.v2';

// Exakte Konstanten & Kern-Intonationslogik aus noteHistory.js übernommen
const PAUSE_RESET_MS = 145;
const CANDIDATE_MAX_GAP_MS = 95;
const MIN_CONFIRM_MS = 110;
const MIN_CONFIRM_FRAMES = 6;
const MIN_BOW_STROKE_MS = 260;
const MIN_NOTE_PEAK_RMS = 0.022;
const CORE_RMS_RATIO = 0.50;

const SEMI_TO_STEP = [0, 0, 1, 1, 2, 3, 3, 4, 4, 5, 5, 6];
const SEMI_IS_SHARP = [false, true, false, true, false, false, true, false, true, false, true, false];
const STEP_TO_NATURAL_SEMI = [0, 2, 4, 5, 7, 9, 11];
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const NOTE_INDEX = {
  C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4,
  F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, H: 11
};

const BASS_BOTTOM_STEP = 18; // G2
const SLOTS_PER_STAFF = 12;

const DURATION_STEPS = [0.25, 0.5, 1, 2, 4];
const DURATION_LABELS = {
  0.25: '1/16 (Sechzehntel)',
  0.5: '1/8 (Achtel)',
  1: '1/4 (Viertel)',
  2: '1/2 (Halbe)',
  4: '1/1 (Ganze)'
};

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v != null) el.setAttribute(String(k), String(v));
  }
  if (text != null) el.textContent = text;
  return el;
}

function midiToPitchInfo(midi) {
  const m = Math.max(24, Math.min(84, Math.round(midi)));
  const semi = ((m % 12) + 12) % 12;
  const octave = Math.floor(m / 12) - 1;
  return {
    midi: m,
    name: `${NOTE_NAMES[semi]}${octave}`,
    diatonicStep: octave * 7 + SEMI_TO_STEP[semi],
    isSharp: SEMI_IS_SHARP[semi]
  };
}

function resolveMidiAndPitch(note) {
  if (Number.isFinite(note.midi)) {
    return midiToPitchInfo(note.midi);
  }
  const cleanName = String(note.noteName || 'C').trim();
  const semi = NOTE_INDEX[cleanName] ?? 0;
  const octave = Number.isFinite(note.octave) ? note.octave : 3;
  return midiToPitchInfo((octave + 1) * 12 + semi);
}

function diatonicStepToMidi(step, sharp = false) {
  const octave = Math.floor(step / 7);
  const inOct = ((step % 7) + 7) % 7;
  const baseMidi = (octave + 1) * 12 + STEP_TO_NATURAL_SEMI[inOct];
  return Math.max(24, Math.min(84, baseMidi + (sharp ? 1 : 0)));
}

function computeStableCoreCents(samples, peakRms) {
  if (!samples || samples.length === 0) return 0;
  if (samples.length <= 2) return Math.round(samples[samples.length - 1].cents);

  const skipAttack = samples.length >= 12 ? 4 : samples.length >= 6 ? 2 : 1;
  const postAttack = samples.slice(skipAttack);
  const rmsFloor = peakRms > 0 ? peakRms * CORE_RMS_RATIO : 0;
  let core = rmsFloor > 0 ? postAttack.filter((s) => s.rms >= rmsFloor) : postAttack;
  if (core.length < 4) core = postAttack;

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

/** Quantisiert eine gemessene Notendauer anhand des aktuellen Tempos auf Viertel/Halbe/Achtel usw. */
function quantizeDurationBeats(durationMs, bpm = 90) {
  const quarterMs = 60000 / Math.max(30, Math.min(240, bpm || 90));
  const rawBeats = Math.max(0.2, durationMs / quarterMs);
  let best = 1;
  let bestDiff = Infinity;
  for (const step of DURATION_STEPS) {
    const d = Math.abs(Math.log2(rawBeats / step));
    if (d < bestDiff) {
      bestDiff = d;
      best = step;
    }
  }
  return best;
}

/** Kodiert ein Float32-PCM-Array in einen sauberen 16-Bit-WAV-Blob für Spur-Playback & Export. */
function encodeFloat32ToWavBlob(chunks, sampleRate) {
  const totalSamples = chunks.reduce((sum, c) => sum + c.length, 0);
  if (totalSamples === 0) return null;
  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);
  const writeStr = (off, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalSamples * 2, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i++) {
      const s = Math.max(-1, Math.min(1, chunk[i]));
      view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7FFF, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

/** Startet immer mit 1 komplett leeren Notenzeile pro Spur! */
function createDefaultDoc() {
  return {
    title: 'Titel des Stücks',
    activeTrack: 0,
    tracks: [
      { id: 1, name: 'Spur 1', instrument: 'cello-acoustic', volume: 85, staffCount: 1, notes: [] },
      { id: 2, name: 'Spur 2', instrument: 'cello-midi', volume: 75, staffCount: 1, notes: [] },
      { id: 3, name: 'Spur 3', instrument: 'piano-midi', volume: 70, staffCount: 1, notes: [] },
      { id: 4, name: 'Spur 4', instrument: 'metronome-guide', volume: 65, staffCount: 1, notes: [] }
    ]
  };
}

function loadDoc() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultDoc();
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed?.tracks) || parsed.tracks.length !== 4) return createDefaultDoc();
    parsed.tracks.forEach((t) => {
      if (!Array.isArray(t.notes)) t.notes = [];
      const maxStaffInNotes = t.notes.reduce((m, n) => Math.max(m, Number(n.staff) || 0), 0);
      t.staffCount = Math.max(1, Number(t.staffCount) || 1, maxStaffInNotes + 1);
    });
    return parsed;
  } catch {
    return createDefaultDoc();
  }
}

function saveDoc(doc) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(doc));
  } catch {}
}

function injectEditorStyles() {
  if (typeof document === 'undefined' || document.getElementById('cc-editor-style')) return;
  const style = document.createElement('style');
  style.id = 'cc-editor-style';
  style.textContent = `
    .ed-root {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      width: 100%;
      height: 100%;
      gap: 6px;
      padding: 6px 8px 8px;
      box-sizing: border-box;
      color: var(--text, #e8ecf4);
      user-select: none;
    }
    .ed-root[hidden] { display: none !important; }

    .ed-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      min-height: 36px;
      padding: 4px 10px;
      background: var(--surface, #181d27);
      border: 1px solid var(--border, #2c3547);
      border-radius: 10px;
      flex: 0 0 auto;
    }
    .ed-tools,
    .ed-tracks,
    .ed-rec-group {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: nowrap;
    }
    .ed-sep {
      width: 1px;
      height: 20px;
      background: var(--border, #2c3547);
      margin: 0 3px;
    }
    .ed-tool-btn,
    .ed-track-btn,
    .ed-foot-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 5px;
      height: 28px;
      padding: 0 10px;
      border-radius: 7px;
      border: 1px solid var(--border, #2c3547);
      background: var(--surface-2, #202736);
      color: var(--text, #e8ecf4);
      font: inherit;
      font-size: 0.8rem;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      transition: background 0.12s, border-color 0.12s, opacity 0.12s;
    }
    .ed-tool-btn:hover:not(:disabled),
    .ed-track-btn:hover:not(:disabled),
    .ed-foot-btn:hover:not(:disabled) {
      border-color: var(--accent, #5b9cf6);
    }
    .ed-tool-btn.is-active,
    .ed-track-btn.is-active {
      background: color-mix(in srgb, var(--accent, #5b9cf6) 24%, var(--surface-2, #202736));
      border-color: var(--accent, #5b9cf6);
    }
    .ed-tool-btn:disabled,
    .ed-foot-btn:disabled {
      opacity: 0.38;
      cursor: default;
    }

    /* Roter Aufnahme-Knopf & Stopp-Knopf */
    .ed-btn-rec {
      border-color: rgba(239, 68, 68, 0.55);
      background: rgba(239, 68, 68, 0.14);
      color: #fecaca;
    }
    .ed-btn-rec:hover:not(:disabled) {
      border-color: #ef4444 !important;
      background: rgba(239, 68, 68, 0.25);
    }
    .ed-rec-dot {
      width: 9px;
      height: 9px;
      border-radius: 50%;
      background: #ef4444;
      display: inline-block;
      box-shadow: 0 0 6px rgba(239, 68, 68, 0.8);
    }
    .ed-btn-rec.is-countin {
      border-color: #f59e0b;
      background: rgba(245, 158, 11, 0.22);
      color: #fde68a;
    }
    .ed-btn-rec.is-recording {
      border-color: #ef4444;
      background: #dc2626;
      color: #fff;
      animation: edRecPulse 1s infinite ease-in-out;
    }
    .ed-btn-rec.is-recording .ed-rec-dot {
      background: #fff;
    }
    @keyframes edRecPulse {
      0%, 100% { box-shadow: 0 0 0 0 rgba(239, 68, 68, 0.55); }
      50% { box-shadow: 0 0 0 5px rgba(239, 68, 68, 0); }
    }
    .ed-track-audio-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: #34d399;
      display: inline-block;
    }

    .ed-canvas-card {
      display: flex;
      flex-direction: column;
      flex: 1 1 auto;
      min-height: 0;
      background: var(--surface, #181d27);
      border: 1px solid var(--border, #2c3547);
      border-radius: 12px;
      overflow: hidden;
    }
    .ed-subheader {
      display: grid;
      grid-template-columns: minmax(150px, 1fr) minmax(180px, 1.4fr) minmax(180px, 1fr);
      align-items: center;
      gap: 10px;
      padding: 7px 12px;
      border-bottom: 1px solid var(--border, #2c3547);
      background: color-mix(in srgb, var(--surface-2, #202736) 55%, var(--surface, #181d27));
      flex: 0 0 auto;
    }
    .ed-sub-left {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .ed-inst-select {
      max-width: 195px;
      height: 28px;
      padding: 0 8px;
      border-radius: 7px;
      border: 1px solid var(--border, #2c3547);
      background: var(--surface-2, #202736);
      color: var(--text, #e8ecf4);
      font: inherit;
      font-size: 0.8rem;
    }
    .ed-piece-title {
      width: 100%;
      text-align: center;
      background: transparent;
      border: 1px solid transparent;
      border-radius: 7px;
      color: var(--text, #e8ecf4);
      font: inherit;
      font-size: 1.15rem;
      font-weight: 700;
      padding: 2px 8px;
    }
    .ed-piece-title:hover,
    .ed-piece-title:focus {
      border-color: var(--border, #2c3547);
      background: var(--surface-2, #202736);
      outline: none;
    }
    .ed-vol-wrap {
      display: flex;
      align-items: center;
      justify-content: flex-end;
      gap: 8px;
      font-size: 0.78rem;
      color: var(--muted, #9aa6bf);
    }
    .ed-vol-slider {
      width: 100px;
      accent-color: var(--accent, #5b9cf6);
      cursor: pointer;
    }

    .ed-score-scroll {
      flex: 1 1 auto;
      min-height: 0;
      overflow-y: auto;
      overflow-x: hidden;
      padding: 10px 12px;
    }
    .ed-score-svg {
      width: 100%;
      height: auto;
      display: block;
      touch-action: none;
    }
    .ed-score-svg[data-tool="pen"] { cursor: crosshair; }
    .ed-score-svg[data-tool="move"] { cursor: grab; }
    .ed-score-svg[data-tool="erase"] { cursor: pointer; }
    .ed-score-svg[data-tool="box"] { cursor: crosshair; }

    .ed-staff-bg { fill: rgba(255, 255, 255, 0.022); }
    .ed-staff-line {
      stroke: var(--muted, #8e99b0);
      stroke-opacity: 0.48;
      stroke-width: 1.2;
    }
    .ed-staff-barline {
      stroke: var(--muted, #8e99b0);
      stroke-opacity: 0.65;
      stroke-width: 1.5;
    }
    .ed-slot-guide {
      stroke: var(--border, #2c3547);
      stroke-opacity: 0.28;
      stroke-dasharray: 2 3;
      stroke-width: 1;
    }
    .ed-clef {
      fill: var(--text, #e8ecf4);
      font-size: 46px;
      font-family: serif;
      opacity: 0.92;
      pointer-events: none;
    }
    .ed-rec-cursor {
      stroke: #ef4444;
      stroke-width: 1.8;
      stroke-dasharray: 4 3;
      opacity: 0.75;
    }
    .ed-note-group { cursor: pointer; }
    .ed-note-head {
      fill: #5ca8dc;
      stroke: #5ca8dc;
      stroke-width: 1.6;
    }
    .ed-note-head.is-hollow {
      fill: transparent;
      stroke-width: 2.2;
    }
    .ed-note-stem,
    .ed-note-flag {
      stroke: var(--text, #e8ecf4);
      stroke-width: 1.85;
      fill: none;
    }
    .ed-note-ledger {
      stroke: var(--text, #e8ecf4);
      stroke-opacity: 0.85;
      stroke-width: 1.6;
    }
    .ed-note-acc {
      fill: #5ca8dc;
      font-size: 17px;
      font-weight: 700;
    }
    .ed-note-cents {
      fill: var(--muted, #9aa6bf);
      font-size: 10.5px;
    }
    .ed-note-group.is-selected .ed-note-head {
      fill: #ffb347;
      stroke: #ffd280;
    }
    .ed-note-group.is-selected .ed-note-head.is-hollow {
      fill: rgba(255, 179, 71, 0.2);
    }
    .ed-note-group.is-selected .ed-note-acc { fill: #ffb347; }
    .ed-note-selring {
      fill: none;
      stroke: #ffb347;
      stroke-width: 1.5;
      stroke-dasharray: 3 2;
    }
    .ed-marquee {
      fill: rgba(91, 156, 246, 0.16);
      stroke: var(--accent, #5b9cf6);
      stroke-width: 1.4;
      stroke-dasharray: 4 3;
      pointer-events: none;
    }

    .ed-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      min-height: 36px;
      padding: 4px 12px;
      background: var(--surface, #181d27);
      border: 1px solid var(--border, #2c3547);
      border-radius: 10px;
      flex: 0 0 auto;
      flex-wrap: wrap;
    }
    .ed-footer__left,
    .ed-footer__right {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .ed-footer__status {
      font-size: 0.8rem;
      color: var(--muted, #9aa6bf);
      margin-right: 4px;
    }
    .ed-dur-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 108px;
      height: 26px;
      padding: 0 8px;
      border-radius: 6px;
      background: var(--surface-2, #202736);
      border: 1px solid var(--border, #2c3547);
      font-size: 0.78rem;
      font-weight: 600;
    }

    @media (max-width: 780px) {
      .ed-subheader { grid-template-columns: 1fr 1fr; }
      .ed-piece-title { grid-column: 1 / -1; order: -1; }
      .ed-tool-label { display: none; }
    }
  `;
  document.head.appendChild(style);
}

/**
 * Vollflächen-Noteneditor mit:
 * - Start mit 1 leeren Notenzeile + automatischem Anfügen neuer Zeilen am rechten Rand
 * - Roter Aufnahme-Button (1 Takt Metronom-Einzähler -> Live-Notenerkennung wie Zuletzt gespielt + Spur-Audio)
 * - Stopp-Button direkt daneben + Spur-Audio-Abspielen
 */
export function createEditorView(options = {}) {
  injectEditorStyles();

  const {
    startAudioSession = null,
    getMetroPrefs = () => ({ bpm: 90, meter: '4/4' }),
    startMetronome = null,
    stopMetronome = null
  } = options;

  let doc = loadDoc();
  let activeTool = 'pen';
  let defaultDuration = 1;
  const selectedIds = new Set();

  // Laufzeit-Audiospeicher pro Spur (trackIndex -> { blob, url, durationSec })
  const trackAudioMap = new Map();
  let previewAudioEl = null;

  // Aufnahme-Zustandsmaschine: 'idle' | 'countin' | 'recording'
  let recState = 'idle';
  let countInTimer = null;
  let countInBeatTimer = null;
  let audioCaptureCleanup = null;

  // Live-Notentracker während der Aufnahme (identisch zu noteHistory.js!)
  let activeTracker = null;
  let candidate = null;
  let pendingNewOnset = false;
  let lastOnsetTimestamp = -Infinity;
  let latestFrameRms = 0;
  let unpitchedGapMs = 0;
  let lastFrameTimestamp = null;

  // SVG-Geometrie
  const SVG_W = 1040;
  const ROW_H = 118;
  const LINE_GAP = 12;
  const HALF_STEP = LINE_GAP / 2;
  const CLEF_X_END = 88;
  const RIGHT_PAD = 26;
  const SLOT_W = (SVG_W - CLEF_X_END - RIGHT_PAD) / SLOTS_PER_STAFF;

  const topLineOfStaff = (staffIdx) => 30 + staffIdx * ROW_H;
  const bottomLineOfStaff = (staffIdx) => topLineOfStaff(staffIdx) + 4 * LINE_GAP;
  const slotCenterX = (slotIdx) => CLEF_X_END + (slotIdx + 0.5) * SLOT_W;

  const getTrack = () => doc.tracks[doc.activeTrack] || doc.tracks[0];

  function getStaffCount() {
    const tr = getTrack();
    const maxUsed = tr.notes.reduce((m, n) => Math.max(m, Number(n.staff) || 0), -1);
    tr.staffCount = Math.max(1, Number(tr.staffCount) || 1, maxUsed + 1);
    return tr.staffCount;
  }

  /** Findet den nächsten freien Schreib-Slot und hängt beim Erreichen des rechten Randes automatisch eine neue Zeile an. */
  function allocateNextSlotAndGrow() {
    const tr = getTrack();
    let nextLinear = 0;
    for (const n of tr.notes) {
      const lin = n.staff * SLOTS_PER_STAFF + n.slot;
      if (lin >= nextLinear) nextLinear = lin + 1;
    }
    const staff = Math.floor(nextLinear / SLOTS_PER_STAFF);
    const slot = nextLinear % SLOTS_PER_STAFF;

    // Erreicht die Note den letzten Platz der Zeile (rechter Rand), wird sofort die nächste leere Zeile angelegt!
    const requiredStaves = slot >= SLOTS_PER_STAFF - 1 ? staff + 2 : staff + 1;
    if (requiredStaves > (tr.staffCount || 1)) {
      tr.staffCount = requiredStaves;
    }
    return { staff, slot };
  }

  // =========================================================================
  // 1. WERKZEUGLEISTE (Tools | ● Aufnahme + ■ Stopp | Spur 1..4)
  // =========================================================================
  const TOOL_DEFS = [
    { id: 'move', icon: '✥', label: 'Verschieben', title: 'Verschieben-Werkzeug (Noten ziehen)' },
    { id: 'pen', icon: '✎', label: 'Stift', title: 'Stift-Werkzeug (Noten einzeichnen)' },
    { id: 'erase', icon: '⌫', label: 'Radierer', title: 'Radiergummi (Noten anklicken zum Löschen)' },
    { id: 'box', icon: '⬚', label: 'Auswahl', title: 'Auswahl-Box (Rahmen über mehrere Noten ziehen)' }
  ];

  const toolBtns = new Map();
  const toolEls = TOOL_DEFS.map((t) => {
    const btn = h('button', {
      type: 'button',
      class: `ed-tool-btn${t.id === activeTool ? ' is-active' : ''}`,
      title: t.title,
      onclick: () => setTool(t.id)
    },
      h('span', { 'aria-hidden': 'true' }, t.icon),
      h('span', { class: 'ed-tool-label' }, t.label)
    );
    toolBtns.set(t.id, btn);
    return btn;
  });

  const recLabelEl = h('span', {}, 'Aufnahme');
  const btnRecord = h('button', {
    type: 'button',
    class: 'ed-tool-btn ed-btn-rec',
    title: '1 Takt einzählen und Noten + Spur-Audio aufnehmen',
    onclick: () => startRecordWithCountIn()
  }, h('span', { class: 'ed-rec-dot', 'aria-hidden': 'true' }), recLabelEl);

  const btnStopRec = h('button', {
    type: 'button',
    class: 'ed-tool-btn',
    disabled: true,
    title: 'Aufnahme beenden',
    onclick: () => stopRecording()
  }, '■ Stopp');

  const leftToolbarGroup = h('div', { class: 'ed-tools', role: 'toolbar', 'aria-label': 'Editor-Werkzeuge' },
    ...toolEls,
    h('span', { class: 'ed-sep', 'aria-hidden': 'true' }),
    btnRecord,
    btnStopRec
  );

  function setTool(toolId) {
    activeTool = toolId;
    toolBtns.forEach((btn, id) => btn.classList.toggle('is-active', id === toolId));
    scoreSvg.dataset.tool = toolId;
  }

  const trackBtns = [];
  const tracksWrap = h('div', { class: 'ed-tracks', role: 'tablist', 'aria-label': 'Spuren' },
    ...doc.tracks.map((tr, idx) => {
      const btn = h('button', {
        type: 'button',
        role: 'tab',
        class: `ed-track-btn${idx === doc.activeTrack ? ' is-active' : ''}`,
        onclick: () => {
          if (recState !== 'idle') stopRecording();
          switchTrack(idx);
        }
      }, tr.name);
      trackBtns.push(btn);
      return btn;
    })
  );

  function refreshTrackBadges() {
    doc.tracks.forEach((tr, idx) => {
      const btn = trackBtns[idx];
      if (!btn) return;
      const hasAudio = trackAudioMap.has(idx);
      btn.replaceChildren(
        h('span', {}, tr.name),
        hasAudio ? h('span', { class: 'ed-track-audio-dot', title: 'Audio-Aufnahme vorhanden' }) : null
      );
    });
  }

  const toolbarEl = h('div', { class: 'ed-toolbar' }, leftToolbarGroup, tracksWrap);

  // =========================================================================
  // 2. SUB-HEADER (Instrument + Spur-Audio anhören | Titel | Lautstärke)
  // =========================================================================
  const instSelect = h('select', {
    class: 'ed-inst-select',
    'aria-label': 'Audio oder Midi-Instrument'
  },
    h('option', { value: 'cello-acoustic' }, '🎻 Cello (Audio / Mikro)'),
    h('option', { value: 'cello-midi' }, '🎻 Cello (MIDI-Synth)'),
    h('option', { value: 'piano-midi' }, '🎹 Klavier-Begleitung (MIDI)'),
    h('option', { value: 'metronome-guide' }, '♩ Leitspur (MIDI)')
  );
  instSelect.value = getTrack().instrument;
  instSelect.addEventListener('change', () => {
    getTrack().instrument = instSelect.value;
    saveDoc(doc);
  });

  const btnPlayTrackAudio = h('button', {
    type: 'button',
    class: 'ed-tool-btn',
    hidden: true,
    title: 'Aufgenommenes Audio dieser Spur anhören',
    onclick: () => toggleTrackAudioPlayback()
  }, '▶ Spur-Audio');

  function syncTrackAudioButton() {
    const rec = trackAudioMap.get(doc.activeTrack);
    btnPlayTrackAudio.hidden = !rec;
    if (rec) {
      btnPlayTrackAudio.textContent = previewAudioEl && !previewAudioEl.paused
        ? '■ Audio Stopp'
        : `▶ Audio (${rec.durationSec.toFixed(1)}s)`;
    }
  }

  function toggleTrackAudioPlayback() {
    if (previewAudioEl && !previewAudioEl.paused) {
      previewAudioEl.pause();
      previewAudioEl.currentTime = 0;
      syncTrackAudioButton();
      return;
    }
    const rec = trackAudioMap.get(doc.activeTrack);
    if (!rec?.url) return;
    previewAudioEl = new Audio(rec.url);
    previewAudioEl.volume = Math.max(0, Math.min(1, (getTrack().volume ?? 85) / 100));
    previewAudioEl.onended = () => syncTrackAudioButton();
    previewAudioEl.play().catch(() => {});
    syncTrackAudioButton();
  }

  const titleInput = h('input', {
    type: 'text',
    class: 'ed-piece-title',
    value: doc.title || 'Titel des Stücks',
    'aria-label': 'Titel des Stücks'
  });
  titleInput.addEventListener('input', () => {
    doc.title = titleInput.value;
    saveDoc(doc);
  });

  const volReadout = h('span', {}, `${getTrack().volume}%`);
  const volSlider = h('input', {
    type: 'range',
    min: 0,
    max: 100,
    value: getTrack().volume,
    class: 'ed-vol-slider',
    'aria-label': 'Lautstärkeregler für aktuelle Spur'
  });
  volSlider.addEventListener('input', () => {
    getTrack().volume = Number(volSlider.value);
    volReadout.textContent = `${getTrack().volume}%`;
    if (previewAudioEl) previewAudioEl.volume = getTrack().volume / 100;
    saveDoc(doc);
  });

  const subHeaderEl = h('div', { class: 'ed-subheader' },
    h('div', { class: 'ed-sub-left' }, instSelect, btnPlayTrackAudio),
    titleInput,
    h('div', { class: 'ed-vol-wrap' },
      h('span', {}, 'Lautstärke'),
      volSlider,
      volReadout
    )
  );

  // =========================================================================
  // 3. PARTITUR-SVG (dynamische Zeilenanzahl, startet mit 1 leeren Zeile)
  // =========================================================================
  const scoreSvg = svgEl('svg', {
    class: 'ed-score-svg',
    viewBox: `0 0 ${SVG_W} ${ROW_H + 20}`,
    'data-tool': activeTool,
    role: 'img',
    'aria-label': 'Noteneditor-Partitur'
  });

  const scoreScrollEl = h('div', { class: 'ed-score-scroll' }, scoreSvg);
  const canvasCardEl = h('div', { class: 'ed-canvas-card' }, subHeaderEl, scoreScrollEl);

  // =========================================================================
  // 4. FUSSLEISTE
  // =========================================================================
  const selStatusEl = h('span', { class: 'ed-footer__status' }, 'Stift-Notenwert:');
  const durBadgeEl = h('span', { class: 'ed-dur-badge' }, DURATION_LABELS[defaultDuration]);

  const btnHalfDur = h('button', {
    type: 'button',
    class: 'ed-foot-btn',
    title: 'Notenwert halbieren (/2)',
    onclick: () => scaleNoteDuration(0.5)
  }, '/2');

  const btnDoubleDur = h('button', {
    type: 'button',
    class: 'ed-foot-btn',
    title: 'Notenwert verdoppeln (x2)',
    onclick: () => scaleNoteDuration(2)
  }, 'x2');

  const btnSemiDown = h('button', {
    type: 'button',
    class: 'ed-foot-btn',
    title: 'Ausgewählte Noten 1 Halbton tiefer',
    onclick: () => transposeSelection(-1)
  }, '−½ Ton');

  const btnSemiUp = h('button', {
    type: 'button',
    class: 'ed-foot-btn',
    title: 'Ausgewählte Noten 1 Halbton höher',
    onclick: () => transposeSelection(+1)
  }, '+½ Ton');

  const btnDeleteSel = h('button', {
    type: 'button',
    class: 'ed-foot-btn',
    title: 'Ausgewählte Noten löschen',
    onclick: () => deleteSelection()
  }, '🗑 Löschen');

  const footerEl = h('footer', { class: 'ed-footer' },
    h('div', { class: 'ed-footer__left' }, selStatusEl, btnHalfDur, durBadgeEl, btnDoubleDur),
    h('div', { class: 'ed-footer__right' }, btnSemiDown, btnSemiUp, btnDeleteSel)
  );

  // =========================================================================
  // AUFNAHME-LOGIK: 1 TAKT EINZÄHLEN + NOTE-HISTORY-TRACKER + SPUR-AUDIO
  // =========================================================================
  function beatsInMeter(meter) {
    if (meter === '3/4') return 3;
    if (meter === '2/4') return 2;
    if (meter === '6/8') return 6;
    return 4;
  }

  function resetLiveNoteTracker() {
    activeTracker = null;
    candidate = null;
    pendingNewOnset = false;
    lastOnsetTimestamp = -Infinity;
    unpitchedGapMs = 0;
    lastFrameTimestamp = null;
  }

  function beginTrackAudioCapture(trackIdx) {
    const tap = getAudioTapNodes();
    if (!tap || !tap.audioContext || !tap.sourceNode) return null;

    const { audioContext, sourceNode } = tap;
    const chunks = [];
    // ScriptProcessorNode für verlustfreien PCM-Abgriff direkt hinter dem Mikrofon-Gain
    const proc = audioContext.createScriptProcessor(4096, 1, 1);
    const muteGain = audioContext.createGain();
    muteGain.gain.value = 0; // Stumm zum Destination-Knoten, damit kein Echo/Feedback entsteht!

    proc.onaudioprocess = (ev) => {
      if (recState !== 'recording') return;
      const input = ev.inputBuffer.getChannelData(0);
      chunks.push(new Float32Array(input));
    };

    sourceNode.connect(proc);
    proc.connect(muteGain);
    muteGain.connect(audioContext.destination);

    return () => {
      try { sourceNode.disconnect(proc); } catch {}
      try { proc.disconnect(); } catch {}
      try { muteGain.disconnect(); } catch {}
      proc.onaudioprocess = null;

      const wavBlob = encodeFloat32ToWavBlob(chunks, audioContext.sampleRate);
      if (wavBlob) {
        const prev = trackAudioMap.get(trackIdx);
        if (prev?.url) URL.revokeObjectURL(prev.url);
        const totalSamples = chunks.reduce((s, c) => s + c.length, 0);
        trackAudioMap.set(trackIdx, {
          blob: wavBlob,
          url: URL.createObjectURL(wavBlob),
          durationSec: totalSamples / audioContext.sampleRate
        });
      }
    };
  }

  async function startRecordWithCountIn() {
    if (recState !== 'idle') return;

    // 1. Sicherstellen, dass das Mikrofon aktiv ist
    if (typeof startAudioSession === 'function') {
      const ok = await startAudioSession();
      if (!ok) return;
    }

    const { bpm = 90, meter = '4/4' } = getMetroPrefs?.() || {};
    const bpb = beatsInMeter(meter);
    const beatMs = meter === '6/8' ? (60000 / bpm) / 2 : (60000 / bpm);

    // 2. Metronom aktivieren & 1 Takt lang einzählen
    recState = 'countin';
    btnRecord.disabled = true;
    btnStopRec.disabled = false;
    btnRecord.classList.add('is-countin');
    startMetronome?.();

    let beatLeft = bpb;
    recLabelEl.textContent = `Einzählen (${beatLeft})…`;

    countInBeatTimer = setInterval(() => {
      beatLeft = Math.max(1, beatLeft - 1);
      if (recState === 'countin') {
        recLabelEl.textContent = `Einzählen (${beatLeft})…`;
      }
    }, beatMs);

    countInTimer = setTimeout(() => {
      clearInterval(countInBeatTimer);
      countInBeatTimer = null;
      if (recState !== 'countin') return;

      // 3. Scharfe Aufzeichnung (Noten + Audio auf aktueller Spur) starten
      recState = 'recording';
      resetLiveNoteTracker();
      btnRecord.classList.remove('is-countin');
      btnRecord.classList.add('is-recording');
      recLabelEl.textContent = 'Aufnahme läuft';
      audioCaptureCleanup = beginTrackAudioCapture(doc.activeTrack);
      renderScore();
    }, Math.round(bpb * beatMs));
  }

  function stopRecording() {
    if (recState === 'idle') return;
    clearTimeout(countInTimer);
    clearInterval(countInBeatTimer);
    countInTimer = null;
    countInBeatTimer = null;

    recState = 'idle';
    resetLiveNoteTracker();
    if (typeof audioCaptureCleanup === 'function') {
      audioCaptureCleanup();
      audioCaptureCleanup = null;
    }

    stopMetronome?.();

    btnRecord.disabled = false;
    btnStopRec.disabled = true;
    btnRecord.classList.remove('is-countin', 'is-recording');
    recLabelEl.textContent = 'Aufnahme';

    saveDoc(doc);
    refreshTrackBadges();
    syncTrackAudioButton();
    renderScore();
  }

  // Exakt dieselbe PitchFrame- & Note-Filterung wie in Zuletzt gespielt (noteHistory.js)
  function onPitchFrame(frame) {
    if (recState !== 'recording' || !frame) return;
    const tsMs = Number.isFinite(frame.timestamp) ? frame.timestamp : performance.now();
    const dt = lastFrameTimestamp != null && tsMs >= lastFrameTimestamp
      ? Math.min(50, tsMs - lastFrameTimestamp)
      : 10.7;
    lastFrameTimestamp = tsMs;
    latestFrameRms = Number.isFinite(frame.rmsVolume) ? frame.rmsVolume : 0;

    const isPitched = frame.frequency > 0 && (frame.clarity ?? 0) >= 0.78;
    if (!isPitched) {
      unpitchedGapMs += dt;
      if (candidate && unpitchedGapMs > CANDIDATE_MAX_GAP_MS) candidate = null;
      if (unpitchedGapMs >= PAUSE_RESET_MS) activeTracker = null;
      return;
    }

    unpitchedGapMs = 0;
    if (frame.isNewOnset && (tsMs - lastOnsetTimestamp) >= MIN_BOW_STROKE_MS) {
      pendingNewOnset = true;
      lastOnsetTimestamp = tsMs;
    }
  }

  function onNote(note) {
    if (recState !== 'recording' || !note) return;
    if (note.confidence != null && note.confidence < 0.45) return;

    const tsMs = Number.isFinite(note.timestamp) ? note.timestamp : performance.now();
    const { midi } = resolveMidiAndPitch(note);
    const rawCents = Number(note.centsDeviation ?? note.cents ?? 0);
    const rms = Number.isFinite(note.rmsVolume) ? note.rmsVolume : latestFrameRms;
    const { bpm = 90 } = getMetroPrefs?.() || {};

    if (note.isNewOnset && (tsMs - lastOnsetTimestamp) >= MIN_BOW_STROKE_MS) {
      pendingNewOnset = true;
      lastOnsetTimestamp = tsMs;
    }

    // 1. Gehaltene bestätigte Note weiterverfolgen (inkl. Live-Notenwert-Quantisierung & Kern-Cents)
    if (activeTracker && midi === activeTracker.midi) {
      const gapMs = tsMs - activeTracker.lastTimeMs;
      const strokeAgeMs = tsMs - activeTracker.startTimeMs;
      const shouldSplit = gapMs > PAUSE_RESET_MS || (pendingNewOnset && strokeAgeMs >= MIN_BOW_STROKE_MS);

      if (!shouldSplit) {
        candidate = null;
        pendingNewOnset = false;
        activeTracker.lastTimeMs = tsMs;
        if (rms > activeTracker.peakRms) activeTracker.peakRms = rms;
        activeTracker.samples.push({ cents: rawCents, rms, confidence: note.confidence ?? 0.9 });
        activeTracker.noteEntry.cents = computeStableCoreCents(activeTracker.samples, activeTracker.peakRms);
        activeTracker.noteEntry.duration = quantizeDurationBeats(tsMs - activeTracker.startTimeMs, bpm);
        renderScore();
        return;
      }
    }

    // 2. Neuen Kandidaten sammeln
    if (!candidate || candidate.midi !== midi || (tsMs - candidate.lastTimeMs) > CANDIDATE_MAX_GAP_MS) {
      candidate = {
        midi,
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

    const durationMs = candidate.lastTimeMs - candidate.startTimeMs;
    const hasEnoughRms = candidate.peakRms === 0 || candidate.peakRms >= MIN_NOTE_PEAK_RMS;

    // 3. Bestätigte Note in die aktuelle Spur schreiben (+ neue Zeile anlegen, falls rechter Rand erreicht!)
    if (durationMs >= MIN_CONFIRM_MS && candidate.frameCount >= MIN_CONFIRM_FRAMES && hasEnoughRms) {
      const { staff, slot } = allocateNextSlotAndGrow();
      const initialCents = computeStableCoreCents(candidate.samples, candidate.peakRms);
      const noteEntry = {
        id: `rec_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        staff,
        slot,
        midi: candidate.midi,
        duration: quantizeDurationBeats(durationMs, bpm),
        cents: initialCents
      };

      getTrack().notes.push(noteEntry);
      selectedIds.clear();
      selectedIds.add(noteEntry.id);

      activeTracker = {
        midi: candidate.midi,
        startTimeMs: candidate.startTimeMs,
        lastTimeMs: candidate.lastTimeMs,
        peakRms: candidate.peakRms,
        samples: candidate.samples,
        noteEntry
      };

      candidate = null;
      pendingNewOnset = false;
      renderScore();
      // Bei neu angelegter Zeile sanft mitscrollen
      scoreScrollEl.scrollTop = scoreScrollEl.scrollHeight;
    }
  }

  // =========================================================================
  // BEARBEITUNG & RENDERING
  // =========================================================================
  function switchTrack(idx) {
    if (previewAudioEl && !previewAudioEl.paused) previewAudioEl.pause();
    doc.activeTrack = idx;
    selectedIds.clear();
    trackBtns.forEach((b, i) => b.classList.toggle('is-active', i === idx));
    instSelect.value = getTrack().instrument;
    volSlider.value = String(getTrack().volume);
    volReadout.textContent = `${getTrack().volume}%`;
    syncTrackAudioButton();
    saveDoc(doc);
    renderScore();
  }

  function scaleNoteDuration(factor) {
    const notes = getTrack().notes;
    const selected = notes.filter((n) => selectedIds.has(n.id));
    const stepDuration = (cur) => {
      const idx = DURATION_STEPS.indexOf(cur);
      const safeIdx = idx === -1 ? 2 : idx;
      const nextIdx = factor > 1
        ? Math.min(DURATION_STEPS.length - 1, safeIdx + 1)
        : Math.max(0, safeIdx - 1);
      return DURATION_STEPS[nextIdx];
    };

    if (selected.length > 0) {
      selected.forEach((n) => { n.duration = stepDuration(n.duration || 1); });
      defaultDuration = selected[0].duration;
      saveDoc(doc);
      renderScore();
    } else {
      defaultDuration = stepDuration(defaultDuration);
      syncFooterState();
    }
  }

  function transposeSelection(deltaSemis) {
    const selected = getTrack().notes.filter((n) => selectedIds.has(n.id));
    if (!selected.length) return;
    selected.forEach((n) => { n.midi = Math.max(28, Math.min(81, n.midi + deltaSemis)); });
    saveDoc(doc);
    renderScore();
  }

  function deleteSelection() {
    if (!selectedIds.size) return;
    const tr = getTrack();
    tr.notes = tr.notes.filter((n) => !selectedIds.has(n.id));
    const maxUsed = tr.notes.reduce((m, n) => Math.max(m, Number(n.staff) || 0), -1);
    tr.staffCount = Math.max(1, maxUsed + 1);
    selectedIds.clear();
    saveDoc(doc);
    renderScore();
  }

  function syncFooterState() {
    const selected = getTrack().notes.filter((n) => selectedIds.has(n.id));
    if (selected.length === 0) {
      selStatusEl.textContent = 'Stift-Notenwert (keine Auswahl):';
      durBadgeEl.textContent = DURATION_LABELS[defaultDuration] || '1/4 (Viertel)';
      btnSemiDown.disabled = true;
      btnSemiUp.disabled = true;
      btnDeleteSel.disabled = true;
    } else if (selected.length === 1) {
      const info = midiToPitchInfo(selected[0].midi);
      const c = selected[0].cents;
      const cTxt = Number.isFinite(c) ? ` (${c > 0 ? '+' : ''}${c}c)` : '';
      selStatusEl.textContent = `Ausgewählt: ${info.name}${cTxt}`;
      durBadgeEl.textContent = DURATION_LABELS[selected[0].duration || 1] || '1/4 (Viertel)';
      btnSemiDown.disabled = false;
      btnSemiUp.disabled = false;
      btnDeleteSel.disabled = false;
    } else {
      selStatusEl.textContent = `${selected.length} Noten ausgewählt:`;
      durBadgeEl.textContent = DURATION_LABELS[selected[0].duration || 1] || 'Gemischt';
      btnSemiDown.disabled = false;
      btnSemiUp.disabled = false;
      btnDeleteSel.disabled = false;
    }
  }

  function getSvgHeight() {
    return getStaffCount() * ROW_H + 22;
  }

  function clientToSvgPoint(e) {
    const rect = scoreSvg.getBoundingClientRect();
    const svgH = getSvgHeight();
    const scaleX = SVG_W / Math.max(1, rect.width);
    const scaleY = svgH / Math.max(1, rect.height);
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  }

  function pointToStaffPitch(pt) {
    const maxStaff = getStaffCount() - 1;
    const staff = Math.max(0, Math.min(maxStaff, Math.floor((pt.y - 6) / ROW_H)));
    const slot = Math.max(0, Math.min(SLOTS_PER_STAFF - 1, Math.floor((pt.x - CLEF_X_END) / SLOT_W)));
    const bottomY = bottomLineOfStaff(staff);
    const offsetSteps = Math.round((bottomY - pt.y) / HALF_STEP);
    const clampedOffset = Math.max(-10, Math.min(14, offsetSteps));
    const diatonicStep = BASS_BOTTOM_STEP + clampedOffset;
    const midi = diatonicStepToMidi(diatonicStep, false);
    return { staff, slot, midi };
  }

  function noteScreenCoords(n) {
    const info = midiToPitchInfo(n.midi);
    const bottomY = bottomLineOfStaff(n.staff);
    const offsetSteps = info.diatonicStep - BASS_BOTTOM_STEP;
    return {
      x: slotCenterX(n.slot),
      y: bottomY - offsetSteps * HALF_STEP,
      offsetSteps,
      info
    };
  }

  let dragState = null;
  let marqueeEl = null;

  function renderScore() {
    const stavesCount = getStaffCount();
    const svgH = stavesCount * ROW_H + 22;
    scoreSvg.setAttribute('viewBox', `0 0 ${SVG_W} ${svgH}`);

    const frag = document.createDocumentFragment();

    for (let sIdx = 0; sIdx < stavesCount; sIdx++) {
      const topY = topLineOfStaff(sIdx);
      const botY = bottomLineOfStaff(sIdx);

      frag.appendChild(svgEl('rect', {
        x: 12,
        y: topY - 20,
        width: SVG_W - 24,
        height: 4 * LINE_GAP + 40,
        rx: 6,
        class: 'ed-staff-bg'
      }));

      for (let line = 0; line < 5; line++) {
        const y = topY + line * LINE_GAP;
        frag.appendChild(svgEl('line', {
          x1: 18, y1: y, x2: SVG_W - 18, y2: y, class: 'ed-staff-line'
        }));
      }

      frag.appendChild(svgEl('line', { x1: 18, y1: topY, x2: 18, y2: botY, class: 'ed-staff-barline' }));
      frag.appendChild(svgEl('line', { x1: SVG_W - 18, y1: topY, x2: SVG_W - 18, y2: botY, class: 'ed-staff-barline' }));

      for (let sl = 0; sl < SLOTS_PER_STAFF; sl++) {
        if (sl > 0 && sl % 4 === 0) {
          const barX = CLEF_X_END + sl * SLOT_W;
          frag.appendChild(svgEl('line', { x1: barX, y1: topY, x2: barX, y2: botY, class: 'ed-staff-barline' }));
        } else {
          const gx = slotCenterX(sl);
          frag.appendChild(svgEl('line', { x1: gx, y1: topY, x2: gx, y2: botY, class: 'ed-slot-guide' }));
        }
      }

      frag.appendChild(svgEl('text', {
        x: 24,
        y: topY + 3.18 * LINE_GAP,
        class: 'ed-clef'
      }, '𝄢'));
    }

    // Während der Aufnahme eine rote Schreibmarke am nächsten Ziel-Slot anzeigen
    if (recState === 'recording') {
      const tr = getTrack();
      let nextLin = 0;
      for (const n of tr.notes) {
        const l = n.staff * SLOTS_PER_STAFF + n.slot;
        if (l >= nextLin) nextLin = l + 1;
      }
      const cStaff = Math.min(stavesCount - 1, Math.floor(nextLin / SLOTS_PER_STAFF));
      const cSlot = nextLin % SLOTS_PER_STAFF;
      const cx = slotCenterX(cSlot);
      frag.appendChild(svgEl('line', {
        x1: cx,
        y1: topLineOfStaff(cStaff) - 12,
        x2: cx,
        y2: bottomLineOfStaff(cStaff) + 12,
        class: 'ed-rec-cursor'
      }));
    }

    const notes = getTrack().notes;
    for (const n of notes) {
      const { x, y, offsetSteps, info } = noteScreenCoords(n);
      const isSel = selectedIds.has(n.id);
      const dur = n.duration || 1;
      const isHollow = dur >= 2;
      const hasStem = dur < 4;

      const g = svgEl('g', {
        class: `ed-note-group${isSel ? ' is-selected' : ''}`,
        'data-note-id': n.id
      });

      if (offsetSteps <= -2) {
        for (let st = -2; st >= offsetSteps; st -= 2) {
          const ly = bottomLineOfStaff(n.staff) - st * HALF_STEP;
          g.appendChild(svgEl('line', { x1: x - 14, y1: ly, x2: x + 14, y2: ly, class: 'ed-note-ledger' }));
        }
      } else if (offsetSteps >= 10) {
        for (let st = 10; st <= offsetSteps; st += 2) {
          const ly = bottomLineOfStaff(n.staff) - st * HALF_STEP;
          g.appendChild(svgEl('line', { x1: x - 14, y1: ly, x2: x + 14, y2: ly, class: 'ed-note-ledger' }));
        }
      }

      if (info.isSharp) {
        g.appendChild(svgEl('text', { x: x - 20, y: y + 5, class: 'ed-note-acc' }, '♯'));
      }

      if (hasStem) {
        const stemDown = offsetSteps >= 4;
        const sx = stemDown ? x - 7 : x + 7;
        const sy2 = stemDown ? y + 32 : y - 32;
        g.appendChild(svgEl('line', { x1: sx, y1: y, x2: sx, y2: sy2, class: 'ed-note-stem' }));

        if (dur <= 0.5) {
          const dir = stemDown ? -1 : 1;
          g.appendChild(svgEl('path', { d: `M ${sx} ${sy2} q 8 ${6 * dir} 6 ${14 * dir}`, class: 'ed-note-flag' }));
        }
        if (dur <= 0.25) {
          const dir = stemDown ? -1 : 1;
          g.appendChild(svgEl('path', { d: `M ${sx} ${sy2 + 6 * dir} q 8 ${6 * dir} 6 ${14 * dir}`, class: 'ed-note-flag' }));
        }
      }

      g.appendChild(svgEl('ellipse', {
        cx: x,
        cy: y,
        rx: 8,
        ry: 5.7,
        transform: `rotate(-18 ${x} ${y})`,
        class: `ed-note-head${isHollow ? ' is-hollow' : ''}`
      }));

      if (Number.isFinite(n.cents)) {
        const cSign = n.cents > 0 ? `+${n.cents}c` : `${n.cents}c`;
        g.appendChild(svgEl('text', {
          x,
          y: bottomLineOfStaff(n.staff) + 26,
          'text-anchor': 'middle',
          class: 'ed-note-cents'
        }, cSign));
      }

      if (isSel) {
        g.appendChild(svgEl('circle', { cx: x, cy: y, r: 13, class: 'ed-note-selring' }));
      }

      frag.appendChild(g);
    }

    scoreSvg.replaceChildren(frag);
    syncFooterState();
  }

  // Pointer-Interaktion (Stift legt beim Setzen am rechten Rand ebenfalls automatisch eine neue Zeile an!)
  scoreSvg.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 && e.pointerType === 'mouse') return;
    const pt = clientToSvgPoint(e);
    const hitGroup = e.target.closest?.('[data-note-id]');
    const hitId = hitGroup?.getAttribute('data-note-id') || null;
    const tr = getTrack();

    if (activeTool === 'erase') {
      if (hitId) {
        tr.notes = tr.notes.filter((n) => n.id !== hitId);
        const maxUsed = tr.notes.reduce((m, n) => Math.max(m, Number(n.staff) || 0), -1);
        tr.staffCount = Math.max(1, maxUsed + 1);
        selectedIds.delete(hitId);
        saveDoc(doc);
        renderScore();
      }
      return;
    }

    if (activeTool === 'pen') {
      if (hitId) {
        selectedIds.clear();
        selectedIds.add(hitId);
        renderScore();
        return;
      }
      if (pt.x < CLEF_X_END) return;
      const { staff, slot, midi } = pointToStaffPitch(pt);
      const existing = tr.notes.find((n) => n.staff === staff && n.slot === slot);
      let targetNote;
      if (existing) {
        existing.midi = midi;
        existing.duration = defaultDuration;
        targetNote = existing;
      } else {
        targetNote = {
          id: `n_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          staff,
          slot,
          midi,
          duration: defaultDuration
        };
        tr.notes.push(targetNote);
      }

      // Beim Erreichen des rechten Randes (letzter Slot der untersten Zeile) automatisch nächste leere Zeile anfügen!
      if (slot >= SLOTS_PER_STAFF - 1 && staff >= getStaffCount() - 1) {
        tr.staffCount = staff + 2;
      }

      selectedIds.clear();
      selectedIds.add(targetNote.id);
      saveDoc(doc);
      renderScore();
      return;
    }

    if (activeTool === 'move') {
      if (!hitId) {
        selectedIds.clear();
        renderScore();
        return;
      }
      if (!selectedIds.has(hitId)) {
        selectedIds.clear();
        selectedIds.add(hitId);
      }
      const anchor = tr.notes.find((n) => n.id === hitId);
      if (!anchor) return;
      scoreSvg.setPointerCapture?.(e.pointerId);
      dragState = {
        mode: 'move',
        pointerId: e.pointerId,
        startSlot: anchor.slot,
        startMidi: anchor.midi,
        startStaff: anchor.staff,
        snapshots: tr.notes
          .filter((n) => selectedIds.has(n.id))
          .map((n) => ({ note: n, slot: n.slot, midi: n.midi, staff: n.staff }))
      };
      renderScore();
      return;
    }

    if (activeTool === 'box') {
      scoreSvg.setPointerCapture?.(e.pointerId);
      if (!e.shiftKey) selectedIds.clear();
      marqueeEl = svgEl('rect', { x: pt.x, y: pt.y, width: 0, height: 0, class: 'ed-marquee' });
      scoreSvg.appendChild(marqueeEl);
      dragState = { mode: 'box', pointerId: e.pointerId, startX: pt.x, startY: pt.y };
    }
  });

  scoreSvg.addEventListener('pointermove', (e) => {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    const pt = clientToSvgPoint(e);

    if (dragState.mode === 'move') {
      const cur = pointToStaffPitch(pt);
      const dSlot = cur.slot - dragState.startSlot;
      const dMidi = cur.midi - dragState.startMidi;
      const dStaff = cur.staff - dragState.startStaff;
      const tr = getTrack();

      dragState.snapshots.forEach((snap) => {
        snap.note.slot = Math.max(0, Math.min(SLOTS_PER_STAFF - 1, snap.slot + dSlot));
        snap.note.staff = Math.max(0, Math.min(getStaffCount() - 1, snap.staff + dStaff));
        snap.note.midi = Math.max(28, Math.min(81, snap.midi + dMidi));
        if (snap.note.slot >= SLOTS_PER_STAFF - 1 && snap.note.staff >= (tr.staffCount || 1) - 1) {
          tr.staffCount = snap.note.staff + 2;
        }
      });
      renderScore();
    } else if (dragState.mode === 'box' && marqueeEl) {
      marqueeEl.setAttribute('x', Math.min(dragState.startX, pt.x));
      marqueeEl.setAttribute('y', Math.min(dragState.startY, pt.y));
      marqueeEl.setAttribute('width', Math.abs(pt.x - dragState.startX));
      marqueeEl.setAttribute('height', Math.abs(pt.y - dragState.startY));
    }
  });

  const finishPointer = (e) => {
    if (!dragState || dragState.pointerId !== e.pointerId) return;
    if (dragState.mode === 'move') {
      saveDoc(doc);
    } else if (dragState.mode === 'box' && marqueeEl) {
      const x1 = Number(marqueeEl.getAttribute('x'));
      const y1 = Number(marqueeEl.getAttribute('y'));
      const x2 = x1 + Number(marqueeEl.getAttribute('width'));
      const y2 = y1 + Number(marqueeEl.getAttribute('height'));
      marqueeEl.remove();
      marqueeEl = null;

      for (const n of getTrack().notes) {
        const c = noteScreenCoords(n);
        if (c.x >= x1 && c.x <= x2 && c.y >= y1 && c.y <= y2) selectedIds.add(n.id);
      }
      renderScore();
    }
    dragState = null;
  };

  scoreSvg.addEventListener('pointerup', finishPointer);
  scoreSvg.addEventListener('pointercancel', finishPointer);

  // =========================================================================
  // DATEI-OPERATIONEN
  // =========================================================================
  const fileInput = h('input', { type: 'file', accept: '.json,application/json', hidden: true });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (Array.isArray(parsed?.tracks)) {
        doc = parsed;
      } else if (Array.isArray(parsed?.notes)) {
        doc = createDefaultDoc();
        doc.title = parsed.title || file.name.replace(/\.json$/i, '');
        doc.tracks[0].notes = parsed.notes.map((n, idx) => ({
          id: `imp_${idx}_${Date.now()}`,
          staff: Math.floor(idx / SLOTS_PER_STAFF),
          slot: idx % SLOTS_PER_STAFF,
          midi: Number(n.midi) || 48,
          duration: quantizeDurationBeats(Number(n.durationMs) || 650, Number(parsed.bpm) || 90),
          cents: Number.isFinite(n.meanCents) ? Math.round(n.meanCents) : undefined
        }));
        const total = doc.tracks[0].notes.length;
        doc.tracks[0].staffCount = Math.max(1, Math.floor(total / SLOTS_PER_STAFF) + 1);
      }
      selectedIds.clear();
      titleInput.value = doc.title || 'Titel des Stücks';
      switchTrack(0);
    } catch (err) {
      console.error('[CelloCoach Editor] JSON-Import fehlgeschlagen:', err);
    }
  });

  function handleFileAction(action) {
    if (recState !== 'idle') stopRecording();
    if (action === 'new') {
      doc = createDefaultDoc();
      titleInput.value = doc.title;
      selectedIds.clear();
      switchTrack(0);
    } else if (action === 'open') {
      fileInput.click();
    } else if (action === 'save') {
      const blob = new Blob([JSON.stringify(doc, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = h('a', {
        href: url,
        download: `${(doc.title || 'stueck').toLowerCase().replace(/[^a-z0-9äöüß-]+/gi, '_')}.cceditor.json`
      });
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
  }

  const el = h('section', { class: 'ed-root', hidden: true },
    toolbarEl,
    canvasCardEl,
    footerEl,
    fileInput
  );

  refreshTrackBadges();
  renderScore();

  return {
    el,
    onPitchFrame,
    onNote,
    stopRecording,
    handleFileAction,
    deleteSelection,
    setVisible(visible) {
      if (!visible && recState !== 'idle') stopRecording();
      el.hidden = !visible;
      if (visible) renderScore();
    },
    dispose() {
      stopRecording();
      if (previewAudioEl) previewAudioEl.pause();
      trackAudioMap.forEach((v) => { if (v?.url) URL.revokeObjectURL(v.url); });
      trackAudioMap.clear();
    }
  };
}

export default createEditorView;

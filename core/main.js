import { appState, EVENTS } from './appState.js';
import {
  startPitchEngine, stopPitchEngine, configurePreFilters, setMicGain,
  setRmsThreshold, getRmsThreshold, startWavFileEmulation,
  suppressPitchForMs, calibrateNoiseFloor, computeOptimalGain, isWavEmulationActive
} from '../shared/audio/pitchEngine.js';
import { initSound, getAudioContext } from '../sound/index.js';
import { celloProfile, createCelloAnalyzer } from '../instruments/cello/celloProfile.js';
import { createLessonEngine } from './lessonEngine.js';
import { initAppView } from '../ui/appView.js';
import { initLastPlayedExport } from '../shared/export/initLastPlayedExport.js';

initLastPlayedExport();

/** Registry der Instrumente. */
const INSTRUMENTS = {
  cello: { profile: celloProfile, createAnalyzer: createCelloAnalyzer }
};

let presetName = null;
let refA4 = null;

/** Übergibt das Filter-Preset des aktiven Instruments an die Pitch-Engine. */
function applyInstrumentPreset(id, { skipMicGain = false } = {}) {
  const profile = INSTRUMENTS[id].profile;
  const presets = profile.filterPresets;
  if (!presets) return;
  const preset = presets[presetName] ?? presets[profile.defaultPreset];
  if (!preset) return;
  const { hpFreq, shelfFreq, shelfGain, lpFreq, yinThreshold, onsetMaxDiff, historySize, micGain } = preset;
  configurePreFilters({ hpFreq, shelfFreq, shelfGain, lpFreq, yinThreshold, onsetMaxDiff, historySize });
  if (!skipMicGain && Number.isFinite(micGain)) setMicGain(micGain);
}

let activeId = 'cello';
let analyzer = null;
let disposeSound = null;
let running = false;
let lastAudioState = { status: 'off', timestamp: 0 };

function attachInstrument(id, opts = {}) {
  analyzer?.dispose();
  analyzer = INSTRUMENTS[id].createAnalyzer(refA4 != null ? { a4: refA4 } : {});
  applyInstrumentPreset(id, opts);
}

appState.on(EVENTS.AUDIO_STATE, (s) => {
  lastAudioState = s;
  if (s.status === 'on') {
    running = true;
    disposeSound ??= initSound();
    if (!analyzer) {
      attachInstrument(activeId, { skipMicGain: s.mode === 'wav' || isWavEmulationActive() });
    }
  } else if (s.status === 'off' || s.status === 'error') {
    running = false;
    if (analyzer) {
      analyzer.dispose();
      analyzer = null;
    }
  }
});

export async function startAudioSession() {
  if (running && !isWavEmulationActive()) return true;
  getAudioContext();
  disposeSound ??= initSound();
  attachInstrument(activeId);
  await startPitchEngine();
  running = lastAudioState.status === 'on';
  if (!running) { analyzer?.dispose(); analyzer = null; }
  return running;
}

export async function stopAudioSession() {
  analyzer?.dispose();
  analyzer = null;
  await stopPitchEngine();
  running = false;
}

export function isAudioSessionRunning() { return running; }

export function getActiveInstrument() {
  return { id: activeId, profile: INSTRUMENTS[activeId].profile };
}

export function listInstruments() { return Object.keys(INSTRUMENTS); }

export function setActiveInstrument(id) {
  if (!INSTRUMENTS[id]) return false;
  activeId = id;
  if (running) attachInstrument(id, { skipMicGain: isWavEmulationActive() });
  return true;
}

export function setReferencePitch(a4) {
  refA4 = Number.isFinite(a4) ? a4 : null;
  analyzer?.setA4?.(a4);
}

export function setFilterPreset(name) {
  if (!getActiveInstrument().profile.filterPresets?.[name]) return false;
  presetName = name;
  applyInstrumentPreset(activeId, { skipMicGain: isWavEmulationActive() });
  return true;
}

export { calibrateNoiseFloor, computeOptimalGain, setMicGain, suppressPitchForMs };

export const lesson = createLessonEngine();

export const controls = {
  startAudioSession,
  stopAudioSession,
  setReferencePitch,
  setActiveInstrument,
  getActiveInstrument,
  listInstruments,
  setFilterPreset,
  calibrateNoise: calibrateNoiseFloor,
  computeOptimalGain,
  setMicGain,
  lesson
};

// ============================================================================
// Integrierte Headless-Test-Schnittstelle (window.__ccTest) für Antigravity
// (ohne separaten Modul-Request / 404-Risiko)
// ============================================================================
function registerInlineTestHarness() {
  if (typeof window === 'undefined') return;
  const STRING_LABELS = { 1: 'A3', 2: 'D3', 3: 'G2', 4: 'C2' };
  const NOTE_TO_SEMI = {
    C: 0, 'C#': 1, Db: 1, D: 2, 'D#': 3, Eb: 3, E: 4,
    F: 5, 'F#': 6, Gb: 6, G: 7, 'G#': 8, Ab: 8, A: 9, 'A#': 10, Bb: 10, B: 11, H: 11
  };
  let dspOverride = {};

  const parseSpec = (item) => {
    const [notePart, strPart] = String(item || '').trim().split('@');
    const m = /^([A-GH][#b]?)(-?\d+)$/i.exec(notePart.trim());
    if (!m) return { midi: null, expectedString: strPart || null };
    const semi = NOTE_TO_SEMI[m[1][0].toUpperCase() + (m[1][1] || '')];
    return {
      midi: semi != null ? (Number(m[2]) + 1) * 12 + semi : null,
      expectedString: strPart ? strPart.trim() : null
    };
  };

  async function runWavUrl(url, options = {}) {
    const { expected = [], dspConfig = null, monitorVolume = 0, minNoteMs = 110, gapResetMs = 150 } = options;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status} für ${url}`);
    const buf = await res.arrayBuffer();

    await stopPitchEngine();
    if (dspConfig) {
      dspOverride = { ...dspOverride, ...dspConfig };
      configurePreFilters(dspOverride);
      if (Number.isFinite(dspConfig.rmsThreshold)) setRmsThreshold(dspConfig.rmsThreshold);
    }

    const frames = [];
    let t0 = null;
    let resolveEnd;
    const endP = new Promise((r) => { resolveEnd = r; });

    const offN = appState.on(EVENTS.INSTRUMENT_NOTE, (n) => {
      if (t0 === null) t0 = n.timestamp;
      frames.push({
        tMs: n.timestamp - t0,
        midi: n.midi,
        name: `${n.noteName}${n.octave}`,
        stringName: STRING_LABELS[n.stringIndex] || `S${n.stringIndex}`,
        cents: n.centsDeviation ?? 0,
        isNewOnset: Boolean(n.isNewOnset)
      });
    });
    const offS = appState.on(EVENTS.AUDIO_STATE, (s) => {
      if ((s?.status === 'off' && s?.mode === 'wav-ended') || s?.status === 'error') resolveEnd();
    });

    try {
      const info = await startWavFileEmulation(buf, { monitorVolume });
      await Promise.race([endP, new Promise((r) => setTimeout(r, Math.ceil(((info?.durationSec || 10) + 1.5) * 1000)))]);
    } finally {
      offN();
      offS();
      await stopPitchEngine();
    }

    const segs = [];
    let cur = null;
    for (const f of frames) {
      if (!cur || f.midi !== cur.midi || (f.tMs - cur.endMs) > gapResetMs || (f.isNewOnset && (f.tMs - cur.startMs) >= 250)) {
        if (cur) segs.push(cur);
        cur = { midi: f.midi, noteName: f.name, stringName: f.stringName, startMs: f.tMs, endMs: f.tMs, count: 1 };
      } else {
        cur.endMs = f.tMs;
        cur.count++;
      }
    }
    if (cur) segs.push(cur);

    const confirmed = segs.filter((s) => (s.endMs - s.startMs) >= minNoteMs && s.count >= 5);
    const exp = expected.map(parseSpec).filter((e) => e.midi != null);
    let editDistance = null;
    let stringMismatches = 0;

    if (exp.length) {
      const dp = Array.from({ length: exp.length + 1 }, () => new Int32Array(confirmed.length + 1));
      for (let i = 0; i <= exp.length; i++) dp[i][0] = i;
      for (let j = 0; j <= confirmed.length; j++) dp[0][j] = j;
      for (let i = 1; i <= exp.length; i++) {
        for (let j = 1; j <= confirmed.length; j++) {
          const c = exp[i - 1].midi === confirmed[j - 1].midi ? 0 : 1;
          dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + c);
        }
      }
      editDistance = dp[exp.length][confirmed.length];
      for (let k = 0; k < Math.min(exp.length, confirmed.length); k++) {
        if (exp[k].expectedString && exp[k].expectedString !== confirmed[k].stringName) stringMismatches++;
      }
    }

    return {
      url,
      sequence: confirmed.map((n) => `${n.noteName}@${n.stringName}`),
      editDistance,
      stringMismatches,
      passed: editDistance === 0 && stringMismatches === 0,
      confirmedNotes: confirmed
    };
  }

  window.__ccTest = {
    setDspConfig(cfg = {}) {
      dspOverride = { ...dspOverride, ...cfg };
      configurePreFilters(dspOverride);
      if (Number.isFinite(cfg.rmsThreshold)) setRmsThreshold(cfg.rmsThreshold);
      return { rmsThreshold: getRmsThreshold(), ...dspOverride };
    },
    runWavUrl,
    async runSuite(cases = [], sharedOptions = {}) {
      const results = [];
      for (const c of cases) results.push(await runWavUrl(c.url, { ...sharedOptions, ...c }));
      return {
        allPassed: results.length > 0 && results.every((r) => r.passed),
        totalEditDistance: results.reduce((s, r) => s + (r.editDistance || 0), 0),
        totalStringMismatches: results.reduce((s, r) => s + r.stringMismatches, 0),
        results
      };
    },
    controls
  };
}

registerInlineTestHarness();

/** Mountet die Oberfläche. */
export function bootstrap() {
  const root = document.getElementById('app');
  if (!root) return null;
  return initAppView(root, controls);
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }
}

export { appState, EVENTS };

import { appState, EVENTS } from './appState.js';
import {
  startPitchEngine, stopPitchEngine, configurePreFilters, setMicGain,
  suppressPitchForMs, calibrateNoiseFloor, computeOptimalGain, isWavEmulationActive
} from '../shared/audio/pitchEngine.js';
import { initSound, getAudioContext } from '../sound/index.js';
import { celloProfile, createCelloAnalyzer } from '../instruments/cello/celloProfile.js';
import { createLessonEngine } from './lessonEngine.js';
import { initAppView } from '../ui/appView.js';
import { initLastPlayedExport } from '../shared/export/initLastPlayedExport.js';
initLastPlayedExport();


/**
 * System-Integration (ohne UI-Code).
 * Datenfluss: Mikrofon / WAV-Emulation -> PITCH_FRAME -> Instrumenten-Analyzer -> INSTRUMENT_NOTE (+ LESSON_FEEDBACK).
 * Der Cello-Analyzer abonniert PITCH_FRAME selbst und sendet INSTRUMENT_NOTE; main.js
 * verwaltet nur seinen Lebenszyklus (kein doppeltes Emittieren).
 */

/** Registry der Instrumente. Gitarre/Klavier später hier ergänzen. */
const INSTRUMENTS = {
  cello: { profile: celloProfile, createAnalyzer: createCelloAnalyzer }
};

let presetName = null; // null = Default-Preset des Instruments
let refA4 = null;      // null = Default-A4 des Instruments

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

// Reagiert sowohl auf Mikrofon-Start als auch auf direkten WAV-Import (ohne vorherigen Mic-Start)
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

/**
 * Startet Mikrofon, AudioContext und Analyse.
 * MUSS aus einer Nutzergeste (Klick) aufgerufen werden (Autoplay-Policy).
 * @returns {Promise<boolean>} true, wenn das Mikrofon läuft.
 */
export async function startAudioSession() {
  if (running && !isWavEmulationActive()) return true;
  getAudioContext(); // Ausgabe-Context innerhalb der Geste anlegen/resumen
  disposeSound ??= initSound();
  attachInstrument(activeId); // setzt auch das Filter-Preset (vor dem Start)
  await startPitchEngine(); // meldet Erfolg/Fehler über EVENTS.AUDIO_STATE
  running = lastAudioState.status === 'on';
  if (!running) { analyzer?.dispose(); analyzer = null; }
  return running;
}

/** Stoppt Mikrofon / WAV-Emulation und Analyse. */
export async function stopAudioSession() {
  analyzer?.dispose();
  analyzer = null;
  await stopPitchEngine();
  running = false;
}

/** @returns {boolean} */
export function isAudioSessionRunning() { return running; }

/** @returns {{id: string, profile: object}} Aktives Instrument. */
export function getActiveInstrument() {
  return { id: activeId, profile: INSTRUMENTS[activeId].profile };
}

/** @returns {string[]} IDs verfügbarer Instrumente. */
export function listInstruments() { return Object.keys(INSTRUMENTS); }

/**
 * Wechselt das aktive Instrument (auch während laufender Session).
 * @param {string} id
 * @returns {boolean}
 */
export function setActiveInstrument(id) {
  if (!INSTRUMENTS[id]) return false;
  activeId = id;
  if (running) attachInstrument(id, { skipMicGain: isWavEmulationActive() });
  return true;
}

/** Ändert die Stimmung (A4) des aktiven Analyzers. */
export function setReferencePitch(a4) {
  refA4 = Number.isFinite(a4) ? a4 : null;
  analyzer?.setA4?.(a4);
}

/**
 * Wählt ein Filter-Preset des aktiven Instruments (z. B. 'acoustic' | 'ecello').
 * @param {string} name
 * @returns {boolean}
 */
export function setFilterPreset(name) {
  if (!getActiveInstrument().profile.filterPresets?.[name]) return false;
  presetName = name;
  applyInstrumentPreset(activeId, { skipMicGain: isWavEmulationActive() });
  return true;
}

/** Kalibrierungs-Helfer der Pitch-Engine (für die UI). */
export { calibrateNoiseFloor, computeOptimalGain, setMicGain, suppressPitchForMs };

/** Übungs-Steuerung (sendet nur LESSON_TARGET, wertet LESSON_FEEDBACK aus). */
export const lesson = createLessonEngine();

/** Steuerfunktionen für die UI (Dependency Injection, kein Import-Zirkel). */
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

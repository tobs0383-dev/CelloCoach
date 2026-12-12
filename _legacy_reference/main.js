/**
 * CelloCoach Einstiegspunkt (main.js).
 * Verbindet AppState, PitchEngine, Vorfilter-Presets, Sound-Ausgabe (inkl. Auto-Mic-Mute),
 * Cello-Profil (Stimmung + Leersaite/4.-Finger-Timbre) und optionale UI-Controller.
 */
import { appState, EVENTS } from './core/appState.js';
import { PitchEngine } from './shared/audio/pitchEngine.js';
import {
  FILTER_PRESETS,
  DEFAULT_FILTER_PRESET_ID,
  getFilterPreset,
  listFilterPresets,
} from './shared/audio/filterPresets.js';
import { createCelloProfile } from './instruments/cello/celloProfile.js';
import {
  initSound,
  metronome,
  playReferenceTone,
  playFeedbackPling,
  registerMicMuteHandler,
} from './sound/index.js';

import { initLastPlayedExport } from './shared/export/initLastPlayedExport.js';
initLastPlayedExport();

const STORAGE_KEYS = {
  audioSettings: 'cellocoach.audioSettings.v1',
  celloCalibration: 'cellocoach.celloCalibration.v1',
};

function loadJsonStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? { ...fallback, ...JSON.parse(raw) } : { ...fallback };
  } catch (_) {
    return { ...fallback };
  }
}

function saveJsonStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (_) {
    // Ignorieren (z. B. Private Mode)
  }
}

// Persistierte Einstellungen laden
const savedAudio = loadJsonStorage(STORAGE_KEYS.audioSettings, {
  deviceId: '',
  presetId: DEFAULT_FILTER_PRESET_ID,
  inputGain: 1.0,
  a4Hz: 440,
  autoReference: true,
  feedbackSounds: true,
});

const savedCalibration = loadJsonStorage(STORAGE_KEYS.celloCalibration, {
  a4Hz: savedAudio.a4Hz || 440,
  stringOffsetsCents: { C2: 0, G2: 0, D3: 0, A3: 0 },
  timbreThresholds: {},
});

// Cello-Profil & PitchEngine instanziieren
export const celloProfile = createCelloProfile({
  a4Hz: savedCalibration.a4Hz,
  stringOffsetsCents: savedCalibration.stringOffsetsCents,
  timbreThresholds: savedCalibration.timbreThresholds,
});

export const pitchEngine = new PitchEngine({
  preset: getFilterPreset(savedAudio.presetId),
  deviceId: savedAudio.deviceId || undefined,
  inputGain: savedAudio.inputGain,
});

// Mikrofon automatisch stummschalten, solange ein Referenzton abgespielt wird
registerMicMuteHandler((isMuted) => {
  pitchEngine.setMuted(isMuted);
});

let teardownSound = null;

/**
 * Verarbeitet jeden erkannten Pitch-Frame aus dem AudioWorklet, reichert ihn mit
 * Cello-Saiten-/Timbre-Daten an und publiziert ihn auf dem globalen Event-Bus.
 */
function handlePitchFrame(frame) {
  if (!frame) return;
  const analyzed = celloProfile.analyzeFrame(frame);

  if (EVENTS && EVENTS.PITCH_DETECTED) {
    appState.emit(EVENTS.PITCH_DETECTED, analyzed);
  } else {
    appState.emit('pitch:detected', analyzed);
  }

  // Optionales Live-DOM-Update falls Standard-Diagnoseelemente im HTML existieren
  updateQuickHud(analyzed);
}

function updateQuickHud(analyzed) {
  if (typeof document === 'undefined') return;
  const noteEl = document.querySelector('[data-cc-note]');
  const centsEl = document.querySelector('[data-cc-cents]');
  const freqEl = document.querySelector('[data-cc-freq]');
  const stringEl = document.querySelector('[data-cc-string]');
  const fingeringEl = document.querySelector('[data-cc-fingering]');
  const levelEl = document.querySelector('[data-cc-level]');

  if (levelEl && Number.isFinite(analyzed.rms)) {
    const pct = Math.min(100, Math.round(Math.sqrt(analyzed.rms) * 220));
    levelEl.style.width = `${pct}%`;
  }

  if (!analyzed.hasPitch) {
    if (noteEl) noteEl.textContent = '–';
    if (centsEl) centsEl.textContent = '0 ct';
    if (freqEl) freqEl.textContent = '— Hz';
    if (fingeringEl) fingeringEl.textContent = '';
    return;
  }

  if (noteEl) noteEl.textContent = analyzed.noteName || '–';
  if (centsEl) {
    const c = Math.round(analyzed.cents || 0);
    centsEl.textContent = `${c > 0 ? '+' : ''}${c} ct`;
  }
  if (freqEl && Number.isFinite(analyzed.frequency)) {
    freqEl.textContent = `${analyzed.frequency.toFixed(1)} Hz`;
  }
  if (stringEl) {
    stringEl.textContent = analyzed.stringName || '';
  }
  if (fingeringEl && analyzed.timbre) {
    if (analyzed.timbre.classification === 'open') {
      fingeringEl.textContent = 'Leere Saite (0)';
    } else if (analyzed.timbre.classification === 'stopped') {
      fingeringEl.textContent = 'Gegriffen (z. B. 4. Finger)';
    } else {
      fingeringEl.textContent = '';
    }
  }
}

/**
 * Bindet Standard-HTML-Bedienelemente (falls im DOM vorhanden):
 * - [data-cc-mic-toggle]     Start / Stop Mikrofon
 * - [data-cc-mic-select]     Mikrofon-Auswahl
 * - [data-cc-preset-select]  Vorfilter-Preset
 * - [data-cc-gain-slider]    Eingangspegel (0.2 .. 3.0)
 * - [data-cc-calibrate-noise] Umgebungsrauschen messen
 * - [data-cc-a4-input]       Kammerton A4 (415 .. 446 Hz)
 * - [data-cc-test-pling]     Testet den Einzel-Erfolgspling
 */
async function bindAudioControls() {
  if (typeof document === 'undefined') return;

  const toggleBtn = document.querySelector('[data-cc-mic-toggle]');
  const micSelect = document.querySelector('[data-cc-mic-select]');
  const presetSelect = document.querySelector('[data-cc-preset-select]');
  const gainSlider = document.querySelector('[data-cc-gain-slider]');
  const noiseBtn = document.querySelector('[data-cc-calibrate-noise]');
  const a4Input = document.querySelector('[data-cc-a4-input]');
  const testPlingBtn = document.querySelector('[data-cc-test-pling]');
  const statusEl = document.querySelector('[data-cc-audio-status]');

  const setStatus = (msg) => {
    if (statusEl) statusEl.textContent = msg;
  };

  // Preset-Dropdown befuellen
  if (presetSelect) {
    presetSelect.innerHTML = '';
    for (const preset of listFilterPresets()) {
      const opt = document.createElement('option');
      opt.value = preset.id;
      opt.textContent = preset.label;
      if (preset.id === savedAudio.presetId) opt.selected = true;
      presetSelect.appendChild(opt);
    }
    presetSelect.addEventListener('change', () => {
      const preset = getFilterPreset(presetSelect.value);
      pitchEngine.applyPreset(preset);
      savedAudio.presetId = preset.id;
      saveJsonStorage(STORAGE_KEYS.audioSettings, savedAudio);
      setStatus(`Filter-Preset: ${preset.label}`);
    });
  }

  // Mikrofon-Liste laden
  async function refreshDeviceDropdown() {
    if (!micSelect) return;
    const devices = await pitchEngine.listAudioInputs();
    micSelect.innerHTML = '';
    const defaultOpt = document.createElement('option');
    defaultOpt.value = '';
    defaultOpt.textContent = 'System-Standardmikrofon';
    micSelect.appendChild(defaultOpt);

    devices.forEach((dev, idx) => {
      const opt = document.createElement('option');
      opt.value = dev.deviceId;
      opt.textContent = dev.label || `Mikrofon ${idx + 1}`;
      if (dev.deviceId === savedAudio.deviceId) opt.selected = true;
      micSelect.appendChild(opt);
    });
  }

  if (micSelect) {
    await refreshDeviceDropdown();
    micSelect.addEventListener('change', async () => {
      savedAudio.deviceId = micSelect.value;
      saveJsonStorage(STORAGE_KEYS.audioSettings, savedAudio);
      if (pitchEngine.isRunning) {
        setStatus('Wechsle Mikrofon...');
        await pitchEngine.switchDevice(savedAudio.deviceId || undefined);
        setStatus('Mikrofon aktiv');
      }
    });
  }

  // Eingangs-Gain
  if (gainSlider) {
    gainSlider.value = String(savedAudio.inputGain ?? 1.0);
    gainSlider.addEventListener('input', () => {
      const val = parseFloat(gainSlider.value);
      if (Number.isFinite(val)) {
        pitchEngine.setInputGain(val);
        savedAudio.inputGain = val;
        saveJsonStorage(STORAGE_KEYS.audioSettings, savedAudio);
      }
    });
  }

  // Kammerton A4
  if (a4Input) {
    a4Input.value = String(savedCalibration.a4Hz || 440);
    a4Input.addEventListener('change', () => {
      const hz = parseFloat(a4Input.value);
      if (Number.isFinite(hz) && hz >= 400 && hz <= 460) {
        celloProfile.setA4(hz);
        savedAudio.a4Hz = hz;
        savedCalibration.a4Hz = hz;
        saveJsonStorage(STORAGE_KEYS.audioSettings, savedAudio);
        saveJsonStorage(STORAGE_KEYS.celloCalibration, savedCalibration);
        setStatus(`Kammerton gesetzt: ${hz} Hz`);
      }
    });
  }

  // Rausch-Kalibrierung
  if (noiseBtn) {
    noiseBtn.addEventListener('click', async () => {
      if (!pitchEngine.isRunning) {
        setStatus('Bitte zuerst das Mikrofon starten.');
        return;
      }
      noiseBtn.disabled = true;
      setStatus('Bitte 1.5 Sek. Ruhe halten – messe Raumrauschen...');
      try {
        const result = await pitchEngine.calibrateNoiseFloor(1500);
        setStatus(`Rauschschwelle kalibriert (Gate: ${result.recommendedGate.toFixed(4)})`);
      } catch (err) {
        setStatus(`Kalibrierung fehlgeschlagen: ${err.message || err}`);
      } finally {
        noiseBtn.disabled = false;
      }
    });
  }

  // Test-Pling
  if (testPlingBtn) {
    testPlingBtn.addEventListener('click', () => {
      playFeedbackPling();
    });
  }

  // Start / Stop Button
  if (toggleBtn) {
    toggleBtn.addEventListener('click', async () => {
      if (pitchEngine.isRunning) {
        await pitchEngine.stop();
        toggleBtn.textContent = 'Mikrofon starten';
        toggleBtn.setAttribute('aria-pressed', 'false');
        setStatus('Mikrofon gestoppt');
      } else {
        setStatus('Starte Audio-Engine...');
        try {
          await pitchEngine.start();
          await refreshDeviceDropdown();
          toggleBtn.textContent = 'Mikrofon stoppen';
          toggleBtn.setAttribute('aria-pressed', 'true');
          setStatus('Mikrofon aktiv');
        } catch (err) {
          setStatus(`Mikrofon-Fehler: ${err.message || err}`);
        }
      }
    });
  }
}

/**
 * Initialisiert die gesamte CelloCoach-Audio- & App-Umgebung.
 */
export async function bootstrapCelloCoach(options = {}) {
  // Pitch-Frames abonnieren
  pitchEngine.onPitch(handlePitchFrame);

  // Sound-Modul mit Event-Bus & PitchEngine-Mute verbinden
  if (teardownSound) teardownSound();
  teardownSound = initSound({
    autoReference: savedAudio.autoReference,
    feedbackSounds: savedAudio.feedbackSounds,
    pitchEngine,
    ...options.sound,
  });

  // Saiten-Kalibrierung bei Aenderung persistieren
  if (EVENTS && EVENTS.CALIBRATION_UPDATED) {
    appState.on(EVENTS.CALIBRATION_UPDATED, (cal) => {
      if (!cal) return;
      const snapshot = celloProfile.exportCalibration();
      saveJsonStorage(STORAGE_KEYS.celloCalibration, snapshot);
    });
  }

  await bindAudioControls();

  // Globale Debug-/Konsole-Helfer fuer schnellen Test im Browser
  if (typeof window !== 'undefined') {
    window.celloCoach = {
      appState,
      pitchEngine,
      celloProfile,
      metronome,
      FILTER_PRESETS,
      playReferenceTone,
      playFeedbackPling,
    };
  }

  return {
    appState,
    pitchEngine,
    celloProfile,
    metronome,
  };
}

// Automatischer Bootstrap nach DOM-Load, sofern nicht explizit unterdrueckt
if (typeof document !== 'undefined' && !window.__CELLOCOACH_MANUAL_BOOT__) {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      bootstrapCelloCoach();
    });
  } else {
    bootstrapCelloCoach();
  }
}

export default bootstrapCelloCoach;

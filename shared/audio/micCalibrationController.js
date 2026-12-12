import {
  startPitchEngine,
  isPitchEngineRunning,
  abortCalibrationCapture,
  captureAudioSampleWindow,
  waitForAudioSignal,
  computeOptimalGain,
  getMicGain,
  setMicGain,
  getRmsThreshold,
  setRmsThreshold,
  listAudioInputDevices
} from './pitchEngine.js';

const STORAGE_KEY = 'pitch_audio_calibration_v1';

let isCalibrating = false;

export function isCalibrationRunning() {
  return isCalibrating;
}

export function loadSavedAudioCalibration() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      deviceId: typeof parsed.deviceId === 'string' ? parsed.deviceId : '',
      micGain: Number.isFinite(Number(parsed.micGain)) ? Number(parsed.micGain) : 3,
      rmsThreshold: Number.isFinite(Number(parsed.rmsThreshold)) ? Number(parsed.rmsThreshold) : 0.0075,
      updatedAt: parsed.updatedAt || null
    };
  } catch {
    return null;
  }
}

export function applySavedAudioCalibration() {
  const saved = loadSavedAudioCalibration();
  if (!saved) return null;
  setMicGain(saved.micGain);
  setRmsThreshold(saved.rmsThreshold);
  return saved;
}

export function saveAudioCalibration({ deviceId = '', micGain = getMicGain(), rmsThreshold = getRmsThreshold() } = {}) {
  const payload = {
    deviceId: String(deviceId || ''),
    micGain: Number(micGain) || 3,
    rmsThreshold: Number(rmsThreshold) || 0.0075,
    updatedAt: new Date().toISOString()
  };
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {}
  }
  return payload;
}

export function cancelGuidedCalibration() {
  if (!isCalibrating) return;
  abortCalibrationCapture();
  isCalibrating = false;
}

export async function getAvailableAudioInputs() {
  const devices = await listAudioInputDevices();
  return devices.map((d, idx) => ({
    deviceId: d.deviceId || '',
    label: d.label && d.label.trim() ? d.label.trim() : `Mikrofon ${idx + 1}`
  }));
}

export async function runGuidedMicCalibration({
  deviceId = '',
  quietDurationMs = 1800,
  playDurationMs = 2600,
  waitTimeoutMs = 30000,
  onStep = null
} = {}) {
  if (isCalibrating) {
    abortCalibrationCapture();
  }
  isCalibrating = true;

  const notify = (step, detail = {}) => {
    if (typeof onStep === 'function') {
      onStep({ step, ...detail });
    }
  };

  try {
    notify('starting_engine', { message: 'Starte Mikrofon...' });
    if (!isPitchEngineRunning()) {
      await startPitchEngine(deviceId);
    }
    if (!isPitchEngineRunning()) {
      throw new Error('Mikrofon konnte nicht gestartet werden.');
    }

    // Schritt 1: Hintergrundrauschen bei Stille erfassen
    notify('measuring_quiet', {
      message: 'Bitte kurz still sein – Raumgeräusch wird gemessen...',
      progress: 0
    });

    const quietRecords = await captureAudioSampleWindow(quietDurationMs, (elapsed, total) => {
      notify('measuring_quiet', {
        message: 'Bitte kurz still sein – Raumgeräusch wird gemessen...',
        progress: Math.min(100, Math.round((elapsed / Math.max(1, total)) * 100))
      });
    });

    if (!isCalibrating || quietRecords.length === 0) {
      notify('cancelled', { message: 'Kalibrierung abgebrochen.' });
      return { status: 'cancelled' };
    }

    // Schritt 2: Auf ersten klaren Ton warten
    notify('waiting_for_note', {
      message: 'Spiele oder singe jetzt einen klaren Ton in normaler Lautstärke...',
      levelPercent: 0
    });

    const signal = await waitForAudioSignal({
      settleMs: 300,
      timeoutMs: waitTimeoutMs,
      onTick: ({ elapsedMs, timeoutMs, levelPercent }) => {
        const remainingSec = Math.max(0, Math.ceil((timeoutMs - elapsedMs) / 1000));
        notify('waiting_for_note', {
          message: `Spiele jetzt einen Ton (${remainingSec}s)...`,
          levelPercent
        });
      }
    });

    if (!isCalibrating || signal.aborted) {
      notify('cancelled', { message: 'Kalibrierung abgebrochen.' });
      return { status: 'cancelled' };
    }

    if (signal.timedOut || !signal.detected) {
      notify('timeout', { message: 'Kein Tonsignal erkannt. Bitte Mikrofon prüfen.' });
      return { status: 'timeout' };
    }

    // Schritt 3: Spielpegel über das Zeitfenster messen
    notify('measuring_signal', {
      message: 'Halte den Ton oder spiele normal weiter...',
      progress: 0
    });

    const playRecords = await captureAudioSampleWindow(
      playDurationMs,
      (elapsed, total) => {
        notify('measuring_signal', {
          message: 'Pegel wird eingemessen...',
          progress: Math.min(100, Math.round((elapsed / Math.max(1, total)) * 100))
        });
      },
      signal.seedRecords
    );

    if (!isCalibrating || playRecords.length === 0) {
      notify('cancelled', { message: 'Kalibrierung abgebrochen.' });
      return { status: 'cancelled' };
    }

    // Schritt 4: Optimalen Gain & Rausch-Schwellwert berechnen, anwenden & speichern
    const optimalGain = computeOptimalGain({
      records: playRecords,
      quietRecords,
      apply: true
    });

    const appliedThreshold = getRmsThreshold();
    const saved = saveAudioCalibration({
      deviceId,
      micGain: optimalGain,
      rmsThreshold: appliedThreshold
    });

    notify('complete', {
      message: `Kalibrierung abgeschlossen (Gain ${optimalGain}x).`,
      micGain: optimalGain,
      rmsThreshold: appliedThreshold
    });

    return {
      status: 'complete',
      micGain: optimalGain,
      rmsThreshold: appliedThreshold,
      saved
    };
  } catch (err) {
    const msg = err && err.message ? err.message : String(err);
    notify('error', { message: msg });
    return { status: 'error', message: msg };
  } finally {
    isCalibrating = false;
  }
}

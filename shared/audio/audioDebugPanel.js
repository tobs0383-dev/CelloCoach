import { appState, EVENTS } from '../../core/appState.js';
import {
  startPitchEngine,
  stopPitchEngine,
  isPitchEngineRunning,
  startWavFileEmulation,
  isWavEmulationActive,
  getMicGain,
  setMicGain,
  getRmsThreshold,
  setRmsThreshold
} from './pitchEngine.js';
import {
  isWavRecording,
  startWavRecording,
  stopWavRecording,
  triggerWavDownload
} from './wavRecorder.js';
import {
  getAvailableAudioInputs,
  runGuidedMicCalibration,
  cancelGuidedCalibration,
  isCalibrationRunning,
  applySavedAudioCalibration,
  saveAudioCalibration
} from './micCalibrationController.js';

const NOTE_NAMES = Array.of('C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B');

function frequencyToNoteLabel(freq) {
  if (!Number.isFinite(freq) || freq <= 0) return '—';
  const midi = 69 + 12 * Math.log2(freq / 440);
  const rounded = Math.round(midi);
  const cents = Math.round((midi - rounded) * 100);
  const name = NOTE_NAMES.at(((rounded % 12) + 12) % 12) || 'C';
  const octave = Math.floor(rounded / 12) - 1;
  const sign = cents > 0 ? `+${cents}` : `${cents}`;
  return `${name}${octave} (${freq.toFixed(1)} Hz, ${sign} ct)`;
}

export function mountAudioDebugPanel(container) {
  if (!container) throw new Error('Container-Element fuer AudioDebugPanel fehlt.');

  const saved = applySavedAudioCalibration();
  let selectedDeviceId = saved?.deviceId || '';
  let lastRecordedWav = null;

  container.innerHTML = `
    <div class="audio-debug-panel" style="font-family: system-ui, sans-serif; padding: 14px; border: 1px solid #334155; border-radius: 10px; background: #0f172a; color: #f8fafc; max-width: 540px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px;">
        <strong style="font-size: 15px;">Audio &amp; Pitch Diagnose</strong>
        <span data-role="engine-badge" style="font-size: 12px; padding: 2px 8px; border-radius: 999px; background: #334155;">Aus</span>
      </div>

      <div style="display: flex; gap: 8px; margin-bottom: 10px; flex-wrap: wrap;">
        <select data-role="device-select" style="flex: 1; min-width: 180px; padding: 6px; border-radius: 6px; background: #1e293b; color: #f8fafc; border: 1px solid #475569;">
          <option value="">Standard-Mikrofon</option>
        </select>
        <button type="button" data-role="btn-toggle-mic" style="padding: 6px 12px; border-radius: 6px; border: none; background: #2563eb; color: #fff; cursor: pointer;">Mikrofon starten</button>
      </div>

      <div style="margin-bottom: 10px;">
        <div style="display: flex; justify-content: space-between; font-size: 12px; margin-bottom: 4px;">
          <span>Pegel (RMS)</span>
          <span data-role="pitch-readout">—</span>
        </div>
        <div style="height: 8px; background: #1e293b; border-radius: 4px; overflow: hidden;">
          <div data-role="level-bar" style="width: 0%; height: 100%; background: #22c55e; transition: width 60ms linear;"></div>
        </div>
      </div>

      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin-bottom: 12px; font-size: 12px;">
        <label style="display: flex; flex-direction: column; gap: 4px;">
          <span>Mic-Gain: <strong data-role="gain-val">${getMicGain().toFixed(1)}x</strong></span>
          <input type="range" data-role="gain-slider" min="0.5" max="12" step="0.5" value="${getMicGain()}" />
        </label>
        <label style="display: flex; flex-direction: column; gap: 4px;">
          <span>Rausch-Schwelle: <strong data-role="thresh-val">${getRmsThreshold().toFixed(4)}</strong></span>
          <input type="range" data-role="thresh-slider" min="0.002" max="0.06" step="0.0005" value="${getRmsThreshold()}" />
        </label>
      </div>

      <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 10px;">
        <button type="button" data-role="btn-calibrate" style="padding: 6px 10px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #f8fafc; cursor: pointer;">Auto-Kalibrierung</button>
        <button type="button" data-role="btn-rec-wav" style="padding: 6px 10px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #f8fafc; cursor: pointer;">WAV aufnehmen</button>
        <button type="button" data-role="btn-dl-wav" disabled style="padding: 6px 10px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #94a3b8; cursor: not-allowed;">WAV speichern</button>
        <label style="padding: 6px 10px; border-radius: 6px; border: 1px solid #475569; background: #1e293b; color: #f8fafc; cursor: pointer; font-size: 13px;">
          WAV emulieren
          <input type="file" data-role="file-wav" accept=".wav,audio/wav" style="display: none;" />
        </label>
      </div>

      <div data-role="status-msg" style="font-size: 12px; color: #94a3b8; min-height: 16px;">Bereit.</div>
    </div>
  `;

  const q = (role) => container.querySelector(`[data-role="${role}"]`);
  const badgeEl = q('engine-badge');
  const deviceSelect = q('device-select');
  const btnToggleMic = q('btn-toggle-mic');
  const pitchReadout = q('pitch-readout');
  const levelBar = q('level-bar');
  const gainSlider = q('gain-slider');
  const gainVal = q('gain-val');
  const threshSlider = q('thresh-slider');
  const threshVal = q('thresh-val');
  const btnCalibrate = q('btn-calibrate');
  const btnRecWav = q('btn-rec-wav');
  const btnDlWav = q('btn-dl-wav');
  const fileWav = q('file-wav');
  const statusMsg = q('status-msg');

  const setStatus = (msg) => {
    if (statusMsg) statusMsg.textContent = msg;
  };

  async function refreshDevices() {
    const inputs = await getAvailableAudioInputs();
    const current = selectedDeviceId;
    deviceSelect.innerHTML = '<option value="">Standard-Mikrofon</option>';
    for (const item of inputs) {
      const opt = document.createElement('option');
      opt.value = item.deviceId;
      opt.textContent = item.label;
      if (item.deviceId === current) opt.selected = true;
      deviceSelect.appendChild(opt);
    }
  }

  function syncSlidersFromEngine() {
    const g = getMicGain();
    const t = getRmsThreshold();
    gainSlider.value = String(g);
    gainVal.textContent = `${g.toFixed(1)}x`;
    threshSlider.value = String(t);
    threshVal.textContent = t.toFixed(4);
  }

  deviceSelect.addEventListener('change', async () => {
    selectedDeviceId = deviceSelect.value;
    saveAudioCalibration({ deviceId: selectedDeviceId });
    if (isPitchEngineRunning() && !isWavEmulationActive()) {
      await stopPitchEngine();
      await startPitchEngine(selectedDeviceId);
    }
  });

  btnToggleMic.addEventListener('click', async () => {
    if (isPitchEngineRunning()) {
      if (isWavRecording()) stopWavRecording();
      await stopPitchEngine();
    } else {
      await startPitchEngine(selectedDeviceId);
      await refreshDevices();
    }
  });

  gainSlider.addEventListener('input', () => {
    const val = Number(gainSlider.value);
    setMicGain(val);
    gainVal.textContent = `${getMicGain().toFixed(1)}x`;
    saveAudioCalibration({ deviceId: selectedDeviceId });
  });

  threshSlider.addEventListener('input', () => {
    const val = Number(threshSlider.value);
    setRmsThreshold(val);
    threshVal.textContent = getRmsThreshold().toFixed(4);
    saveAudioCalibration({ deviceId: selectedDeviceId });
  });

  btnCalibrate.addEventListener('click', async () => {
    if (isCalibrationRunning()) {
      cancelGuidedCalibration();
      btnCalibrate.textContent = 'Auto-Kalibrierung';
      return;
    }
    btnCalibrate.textContent = 'Abbrechen';
    await runGuidedMicCalibration({
      deviceId: selectedDeviceId,
      onStep: (info) => {
        if (info.message) setStatus(info.message);
        if (typeof info.levelPercent === 'number') {
          levelBar.style.width = `${info.levelPercent}%`;
        }
      }
    });
    btnCalibrate.textContent = 'Auto-Kalibrierung';
    syncSlidersFromEngine();
    await refreshDevices();
  });

  btnRecWav.addEventListener('click', async () => {
    if (isWavRecording()) {
      lastRecordedWav = stopWavRecording();
      btnRecWav.textContent = 'WAV aufnehmen';
      if (lastRecordedWav) {
        btnDlWav.disabled = false;
        btnDlWav.style.color = '#f8fafc';
        btnDlWav.style.cursor = 'pointer';
        setStatus(`Aufnahme beendet (${lastRecordedWav.durationSec.toFixed(1)} s).`);
      }
      return;
    }

    if (!isPitchEngineRunning()) {
      await startPitchEngine(selectedDeviceId);
    }
    try {
      startWavRecording({
        maxDurationSec: 180,
        onMaxReached: (res) => {
          lastRecordedWav = res;
          btnRecWav.textContent = 'WAV aufnehmen';
          btnDlWav.disabled = false;
          btnDlWav.style.color = '#f8fafc';
          btnDlWav.style.cursor = 'pointer';
          setStatus('Maximale Aufnahmedauer erreicht (180 s).');
        }
      });
      btnRecWav.textContent = 'Aufnahme stoppen';
      setStatus('WAV-Aufnahme läuft...');
    } catch (err) {
      setStatus(err.message || String(err));
    }
  });

  btnDlWav.addEventListener('click', () => {
    if (lastRecordedWav?.blob) {
      triggerWavDownload(lastRecordedWav.blob);
    }
  });

  fileWav.addEventListener('change', async () => {
    const file = fileWav.files && fileWav.files.item(0);
    fileWav.value = '';
    if (!file) return;
    try {
      setStatus(`Starte WAV-Emulation: ${file.name}...`);
      const info = await startWavFileEmulation(file);
      setStatus(`WAV-Emulation läuft (${info.durationSec.toFixed(1)} s): ${file.name}`);
    } catch (err) {
      setStatus(err.message || String(err));
    }
  });

  const onPitchFrame = (frame) => {
    const pct = Math.min(100, Math.round((frame.rmsVolume || 0) * 320));
    levelBar.style.width = `${pct}%`;
    if (frame.frequency > 0 && frame.clarity >= 0.6) {
      pitchReadout.textContent = frequencyToNoteLabel(frame.frequency);
    } else if (pct < 3) {
      pitchReadout.textContent = '—';
    }
  };

  const onAudioState = (state) => {
    if (state.status === 'on') {
      const isWav = state.mode === 'wav';
      badgeEl.textContent = isWav ? 'WAV-Modus' : 'Live';
      badgeEl.style.background = isWav ? '#7c3aed' : '#16a34a';
      btnToggleMic.textContent = isWav ? 'WAV stoppen' : 'Mikrofon stoppen';
      if (state.message) setStatus(state.message);
    } else if (state.status === 'error') {
      badgeEl.textContent = 'Fehler';
      badgeEl.style.background = '#dc2626';
      btnToggleMic.textContent = 'Mikrofon starten';
      if (state.message) setStatus(state.message);
    } else {
      badgeEl.textContent = 'Aus';
      badgeEl.style.background = '#334155';
      btnToggleMic.textContent = 'Mikrofon starten';
      levelBar.style.width = '0%';
      pitchReadout.textContent = '—';
      if (state.mode === 'wav-ended') setStatus('WAV-Emulation beendet.');
    }
  };

  const unsubPitch = appState.on ? appState.on(EVENTS.PITCH_FRAME, onPitchFrame) : null;
  const unsubState = appState.on ? appState.on(EVENTS.AUDIO_STATE, onAudioState) : null;

  refreshDevices();

  return {
    destroy() {
      if (isWavRecording()) stopWavRecording();
      if (isCalibrationRunning()) cancelGuidedCalibration();
      if (typeof unsubPitch === 'function') unsubPitch();
      else if (appState.off) appState.off(EVENTS.PITCH_FRAME, onPitchFrame);
      if (typeof unsubState === 'function') unsubState();
      else if (appState.off) appState.off(EVENTS.AUDIO_STATE, onAudioState);
      container.innerHTML = '';
    }
  };
}

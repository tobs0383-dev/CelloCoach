/**
 * Zentraler Export- & Editor-Bridge-Service fuer die "Zuletzt gespielt"-Ansicht
 * (shared/export/lastPlayedExporter.js).
 *
 * Buendelt:
 * - MIDI-Download (.mid) wahlweise mit/ohne Intonations-PitchBend
 * - Audio-Download (.wav, 16-Bit PCM) + Browser-Audio-Preview-URL
 * - Intonations-Download (.json fuer Re-Import/Editor + .csv fuer Frames & Noten)
 * - Komplett-Export (laedt MIDI + WAV + Intonations-JSON gesammelt herunter)
 * - Direkte Editor-Uebergabe (`openInEditor(take)` via EventBus & Session-State)
 * - Fertige UI-Bindung (`mountLastPlayedExportBar`) fuer die "Zuletzt gespielt"-Ansicht
 */

import { createMidiBlob } from './midiExporter.js';
import { createWavBlobFromTake } from './wavExporter.js';
import {
  createIntonationJsonBlob,
  createFramesCsvBlob,
  createNotesCsvBlob,
} from './intonationExporter.js';

/**
 * Erzeugt einen sauberen Dateinamen-Stamm mit Zeitstempel, z. B. `cellocoach_take_2026-12-10_21-58-12`.
 * @param {object} take
 */
export function buildTakeFilenameBase(take) {
  const iso = (take?.createdAt || new Date().toISOString())
    .replace(/[:]/g, '-')
    .replace(/\..+$/, '')
    .replace('T', '_');
  const slug = String(take?.title || 'zuletzt-gespielt')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'take';
  return `cellocoach_${slug}_${iso}`;
}

/**
 * Loest einen Browser-Download fuer ein Blob aus.
 * @param {Blob} blob
 * @param {string} filename
 */
export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

/**
 * Exportiert das Take als `.mid`-Datei.
 * @param {object} take
 * @param {{includePitchBend?:boolean}} [options]
 */
export function downloadTakeMidi(take, options = {}) {
  if (!take || !Array.isArray(take.notes) || take.notes.length === 0) {
    throw new Error('Keine erkannten Noten im aktuellen Take fuer den MIDI-Export vorhanden.');
  }
  const blob = createMidiBlob(take, options);
  const suffix = options.includePitchBend === false ? '_clean.mid' : '_intonation.mid';
  triggerBlobDownload(blob, `${buildTakeFilenameBase(take)}${suffix}`);
}

/**
 * Exportiert den Audio-Mitschnitt des Takes als `.wav`-Datei.
 * @param {object} take
 * @param {{normalize?:boolean}} [options]
 */
export function downloadTakeAudioWav(take, options = {}) {
  if (!take?.audio?.samples || take.audio.samples.length === 0) {
    throw new Error('Kein Audio-Mitschnitt im aktuellen Take vorhanden.');
  }
  const blob = createWavBlobFromTake(take, options);
  triggerBlobDownload(blob, `${buildTakeFilenameBase(take)}.wav`);
}

/**
 * Exportiert die Intonationsdaten als `.json` (inkl. Notenkurven & Frames, Editor-kompatibel).
 * @param {object} take
 */
export function downloadTakeIntonationJson(take) {
  if (!take) {
    throw new Error('Kein Take zum Exportieren vorhanden.');
  }
  const blob = createIntonationJsonBlob(take);
  triggerBlobDownload(blob, `${buildTakeFilenameBase(take)}_intonation.json`);
}

/**
 * Exportiert die kontinuierliche Intonationskurve als `.csv` (z. B. fuer Excel).
 * @param {object} take
 * @param {'frames'|'notes'} [mode='frames']
 */
export function downloadTakeIntonationCsv(take, mode = 'frames') {
  if (!take) {
    throw new Error('Kein Take zum Exportieren vorhanden.');
  }
  const isNotes = mode === 'notes';
  const blob = isNotes ? createNotesCsvBlob(take) : createFramesCsvBlob(take);
  const suffix = isNotes ? '_noten.csv' : '_frames.csv';
  triggerBlobDownload(blob, `${buildTakeFilenameBase(take)}${suffix}`);
}

/**
 * Laedt alle 3 Kernformate (MIDI + WAV + Intonations-JSON) gestaffelt herunter.
 * @param {object} take
 */
export function downloadCompleteTakeBundle(take) {
  if (!take) throw new Error('Kein Take vorhanden.');
  let delay = 0;
  if (take.notes?.length > 0) {
    setTimeout(() => downloadTakeMidi(take, { includePitchBend: true }), delay);
    delay += 220;
  }
  setTimeout(() => downloadTakeIntonationJson(take), delay);
  delay += 220;
  if (take.audio?.samples?.length > 0) {
    setTimeout(() => downloadTakeAudioWav(take), delay);
  }
}

/**
 * Uebergibt das Take in standardisierter Editor-Struktur an den AppState / Event-Bus,
 * sodass der spaetere Editor-Modus direkt darauf lauschen bzw. zugreifen kann.
 * @param {object} params
 * @param {object} params.recorder SessionRecorder-Instanz
 * @param {object} [params.take] Optionales Take (sonst recorder.getSnapshot())
 * @param {object} [params.appState] Zentraler Event-Bus / State
 */
export function transferTakeToEditor({ recorder, take = null, appState = null }) {
  const activeTake = take || recorder?.getSnapshot();
  if (!activeTake) {
    throw new Error('Kein Take fuer die Editor-Uebernahme verfuegbar.');
  }
  const editorProject = recorder
    ? recorder.toEditorProject(activeTake)
    : activeTake;

  if (typeof window !== 'undefined') {
    window.__CELLOCOACH_PENDING_EDITOR_PROJECT__ = editorProject;
  }

  if (appState && typeof appState.emit === 'function') {
    appState.emit('editor:importTake', editorProject);
  }

  return editorProject;
}

/**
 * Rendert eine sofort einsatzbereite Export- & Vorhoer-Leiste in einen beliebigen Container
 * der "Zuletzt gespielt"-Ansicht (z. B. `<div id="last-played-export"></div>` oder `[data-cc-last-played-export]`).
 *
 * @param {object} config
 * @param {HTMLElement} config.container Ziel-DOM-Element
 * @param {() => object|null} config.getTake Liefert das aktuelle "Zuletzt gespielt"-Take
 * @param {(take: object) => void} [config.onOpenInEditor] Callback fuer den spaeteren Editor-Button
 */
export function mountLastPlayedExportBar({ container, getTake, onOpenInEditor }) {
  if (!container) return { refresh: () => {} };

  let previewAudioUrl = null;

  container.innerHTML = `
    <div class="cc-export-card" style="
      display:flex; flex-direction:column; gap:0.65rem;
      padding:0.9rem 1rem; border-radius:10px;
      background:rgba(30,41,59,0.85); border:1px solid rgba(148,163,184,0.25);
      color:#f1f5f9; font-family:system-ui,sans-serif; font-size:0.9rem;
    ">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:0.5rem;">
        <strong>Zuletzt gespielt – Export &amp; Editor</strong>
        <span data-cc-exp-summary style="font-size:0.82rem; color:#94a3b8;">Noch keine Aufnahme</span>
      </div>

      <audio data-cc-exp-player controls style="width:100%; height:34px; display:none;"></audio>

      <div style="display:flex; flex-wrap:wrap; gap:0.45rem; align-items:center;">
        <button type="button" data-cc-exp-midi style="padding:0.4rem 0.7rem; border-radius:6px; border:1px solid #475569; background:#1e293b; color:#f8fafc; cursor:pointer;">
          MIDI (.mid)
        </button>
        <label style="display:inline-flex; align-items:center; gap:0.3rem; font-size:0.8rem; color:#cbd5e1; margin-right:0.35rem;">
          <input type="checkbox" data-cc-exp-pb checked> inkl. Intonations-Kurve
        </label>

        <button type="button" data-cc-exp-wav style="padding:0.4rem 0.7rem; border-radius:6px; border:1px solid #475569; background:#1e293b; color:#f8fafc; cursor:pointer;">
          Audio (.wav)
        </button>

        <button type="button" data-cc-exp-json style="padding:0.4rem 0.7rem; border-radius:6px; border:1px solid #475569; background:#1e293b; color:#f8fafc; cursor:pointer;">
          Intonation (.json)
        </button>

        <button type="button" data-cc-exp-csv style="padding:0.4rem 0.7rem; border-radius:6px; border:1px solid #475569; background:#1e293b; color:#f8fafc; cursor:pointer;">
          Intonation (.csv)
        </button>

        <button type="button" data-cc-exp-all style="padding:0.4rem 0.75rem; border-radius:6px; border:1px solid #0ea5e9; background:#0284c7; color:#fff; font-weight:600; cursor:pointer;">
          Alles exportieren
        </button>

        <button type="button" data-cc-exp-editor style="padding:0.4rem 0.75rem; border-radius:6px; border:1px solid #10b981; background:#059669; color:#fff; font-weight:600; cursor:pointer; margin-left:auto;">
          In Editor uebernehmen
        </button>
      </div>

      <div data-cc-exp-msg style="font-size:0.8rem; color:#38bdf8; min-height:1.1em;"></div>
    </div>
  `;

  const summaryEl = container.querySelector('[data-cc-exp-summary]');
  const playerEl = container.querySelector('[data-cc-exp-player]');
  const pbCheckbox = container.querySelector('[data-cc-exp-pb]');
  const msgEl = container.querySelector('[data-cc-exp-msg]');

  const btnMidi = container.querySelector('[data-cc-exp-midi]');
  const btnWav = container.querySelector('[data-cc-exp-wav]');
  const btnJson = container.querySelector('[data-cc-exp-json]');
  const btnCsv = container.querySelector('[data-cc-exp-csv]');
  const btnAll = container.querySelector('[data-cc-exp-all]');
  const btnEditor = container.querySelector('[data-cc-exp-editor]');

  const showMsg = (text, isError = false) => {
    if (!msgEl) return;
    msgEl.style.color = isError ? '#f87171' : '#38bdf8';
    msgEl.textContent = text;
  };

  function refresh() {
    const take = typeof getTake === 'function' ? getTake() : null;
    if (previewAudioUrl) {
      URL.revokeObjectURL(previewAudioUrl);
      previewAudioUrl = null;
    }

    if (!take || (!take.frames?.length && !take.audio?.samples?.length)) {
      summaryEl.textContent = 'Noch keine Aufnahme vorhanden';
      playerEl.style.display = 'none';
      return;
    }

    const durSec = ((take.durationMs || 0) / 1000).toFixed(1);
    const noteCount = take.notes?.length ?? 0;
    const avgCents = take.summary?.meanAbsCents ?? 0;
    summaryEl.textContent = `${durSec} s | ${noteCount} Noten | Ø ±${avgCents} ct`;

    if (take.audio?.samples?.length > 0) {
      const wavBlob = createWavBlobFromTake(take);
      previewAudioUrl = URL.createObjectURL(wavBlob);
      playerEl.src = previewAudioUrl;
      playerEl.style.display = 'block';
    } else {
      playerEl.style.display = 'none';
    }
  }

  btnMidi.addEventListener('click', () => {
    try {
      const take = getTake();
      downloadTakeMidi(take, { includePitchBend: Boolean(pbCheckbox.checked) });
      showMsg('MIDI-Datei exportiert.');
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  btnWav.addEventListener('click', () => {
    try {
      downloadTakeAudioWav(getTake());
      showMsg('WAV-Audiodatei exportiert.');
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  btnJson.addEventListener('click', () => {
    try {
      downloadTakeIntonationJson(getTake());
      showMsg('Intonations-JSON (Editor-Format) exportiert.');
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  btnCsv.addEventListener('click', () => {
    try {
      downloadTakeIntonationCsv(getTake(), 'frames');
      showMsg('Intonations-CSV exportiert.');
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  btnAll.addEventListener('click', () => {
    try {
      downloadCompleteTakeBundle(getTake());
      showMsg('Komplettpaket (MIDI + JSON + WAV) wird heruntergeladen...');
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  btnEditor.addEventListener('click', () => {
    try {
      const take = getTake();
      if (!take) throw new Error('Kein Take fuer den Editor vorhanden.');
      if (typeof onOpenInEditor === 'function') {
        onOpenInEditor(take);
      }
      showMsg('Take fuer den Editor-Modus bereitgestellt.');
    } catch (err) {
      showMsg(err.message, true);
    }
  });

  refresh();
  return { refresh };
}

export default {
  buildTakeFilenameBase,
  downloadTakeMidi,
  downloadTakeAudioWav,
  downloadTakeIntonationJson,
  downloadTakeIntonationCsv,
  downloadCompleteTakeBundle,
  transferTakeToEditor,
  mountLastPlayedExportBar,
};

/**
 * Kompaktes Import- & Export-Menue fuer die "Zuletzt gespielt"-Ansicht
 * (shared/export/lastPlayedExportButton.js).
 * - Platziert "⤒ Import" direkt links neben "⤓ Export" im selben Container.
 * - Erkennt das "Zuletzt gespielt"-Element flexibel (auch spaeter per MutationObserver).
 * - Falls kein passender Anker gefunden wird, erscheint unten rechts ein Floating-Fallback.
 */

import {
  downloadTakeMidi,
  downloadTakeAudioWav,
  downloadTakeIntonationJson,
  downloadTakeIntonationCsv,
  downloadCompleteTakeBundle,
} from './lastPlayedExporter.js';
import {
  startWavFileEmulation,
  stopPitchEngine,
  isWavEmulationActive,
} from '../audio/pitchEngine.js';
import { appState, EVENTS } from '../../core/appState.js';

const STYLE_ID = 'cc-last-played-export-btn-styles';

function ensureStyles() {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .cc-exp-wrap {
      position: relative;
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      margin-left: 0.5rem;
      z-index: 9999;
      font-family: system-ui, -apple-system, sans-serif;
    }
    .cc-exp-wrap.is-floating {
      position: fixed;
      right: 16px;
      bottom: 16px;
      margin-left: 0;
    }
    .cc-exp-group {
      position: relative;
      display: inline-flex;
      align-items: center;
    }
    .cc-exp-trigger {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      padding: 0.28rem 0.65rem;
      font-size: 0.78rem;
      font-weight: 600;
      line-height: 1.2;
      border-radius: 6px;
      border: 1px solid rgba(148, 163, 184, 0.45);
      background: rgba(15, 23, 42, 0.92);
      color: #f1f5f9;
      cursor: pointer;
      box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
      transition: background 0.15s, border-color 0.15s, color 0.15s;
      user-select: none;
    }
    .cc-exp-trigger:hover {
      background: rgba(30, 41, 59, 0.98);
      border-color: rgba(56, 189, 248, 0.75);
      color: #ffffff;
    }
    .cc-exp-trigger.is-emulating {
      border-color: rgba(168, 85, 247, 0.85);
      background: rgba(88, 28, 135, 0.75);
      color: #f3e8ff;
    }
    .cc-exp-trigger.is-emulating:hover {
      background: rgba(107, 33, 168, 0.9);
      border-color: #c084fc;
    }
    .cc-exp-popover {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      min-width: 220px;
      padding: 0.4rem;
      border-radius: 8px;
      background: #0f172a;
      border: 1px solid rgba(148, 163, 184, 0.35);
      box-shadow: 0 10px 25px rgba(0, 0, 0, 0.5);
      display: none;
      flex-direction: column;
      gap: 0.2rem;
    }
    .cc-exp-wrap.is-floating .cc-exp-popover {
      top: auto;
      bottom: calc(100% + 6px);
    }
    .cc-exp-popover.is-open {
      display: flex;
    }
    .cc-exp-meta {
      padding: 0.25rem 0.5rem 0.35rem;
      font-size: 0.72rem;
      color: #94a3b8;
      border-bottom: 1px solid rgba(148, 163, 184, 0.15);
      margin-bottom: 0.15rem;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 240px;
    }
    .cc-exp-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 0.5rem;
      width: 100%;
      text-align: left;
      padding: 0.38rem 0.55rem;
      font-size: 0.8rem;
      border: none;
      border-radius: 5px;
      background: transparent;
      color: #f1f5f9;
      cursor: pointer;
    }
    .cc-exp-item:hover:not(:disabled) {
      background: rgba(56, 189, 248, 0.15);
      color: #38bdf8;
    }
    .cc-exp-item.is-danger:hover:not(:disabled) {
      background: rgba(248, 113, 113, 0.15);
      color: #f87171;
    }
    .cc-exp-item:disabled {
      opacity: 0.42;
      cursor: not-allowed;
    }
    .cc-exp-sep {
      height: 1px;
      background: rgba(148, 163, 184, 0.15);
      margin: 0.2rem 0;
    }
    .cc-exp-toast {
      padding: 0.25rem 0.5rem;
      font-size: 0.72rem;
      color: #38bdf8;
      display: none;
    }
    .cc-exp-toast.is-error {
      color: #f87171;
    }
  `;
  document.head.appendChild(style);
}

/**
 * Sucht flexibel nach dem Header oder Container des "Zuletzt gespielt"-Fensters.
 * @returns {HTMLElement|null}
 */
export function findLastPlayedSlot() {
  if (typeof document === 'undefined' || !document.body) return null;

  // 1. Explizite Anker-Attribute / IDs oder die Toolbar aus noteHistory.js
  const explicit = document.querySelector(
    '[data-cc-last-played-export], #last-played-export, [data-last-played-header], #last-played-header, .history__controls, .history__toolbar, #last-played, .last-played'
  );
  if (explicit) return explicit;

  // 2. Innerstes Element suchen, dessen Text "zuletzt gespielt" enthaelt
  const candidates = document.querySelectorAll('h1, h2, h3, h4, h5, header, div, p, span, strong, label, legend, dt');
  let best = null;
  for (const el of candidates) {
    if (el.closest('.cc-exp-wrap')) continue;
    const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!txt || txt.length > 48) continue;
    if (txt.includes('zuletzt gespielt')) {
      if (!best || el.textContent.length <= best.textContent.length) {
        best = el;
      }
    }
  }
  if (best) {
    return best.parentElement || best;
  }
  return null;
}

/**
 * Haengt die kompakten "Import"- und "Export"-Buttons nebeneinander in die
 * "Zuletzt gespielt"-Ansicht ein (Import direkt links neben Export).
 */
export function mountLastPlayedExportButton({ target = null, getTake, onOpenInEditor = null, onImportWav = null } = {}) {
  if (typeof document === 'undefined') return { refresh: () => {}, destroy: () => {} };

  const mountNow = () => {
    ensureStyles();

    let lastWavFile = null;
    let lastWavDurationSec = 0;

    const wrap = document.createElement('div');
    wrap.className = 'cc-exp-wrap';
    wrap.innerHTML = `
      <div class="cc-exp-group" data-group="import">
        <button type="button" class="cc-exp-trigger" data-imp-trigger title="WAV-Aufnahme importieren &amp; als Mikrofon-Signal abspielen">
          <span data-imp-label>⤒ Import</span>
        </button>
        <input type="file" data-imp-file accept=".wav,audio/wav,audio/x-wav" style="display:none;" />
        <div class="cc-exp-popover" data-imp-popover role="menu">
          <div class="cc-exp-meta" data-imp-meta>WAV-Mikrofon-Emulation</div>
          <button type="button" class="cc-exp-item" data-imp-act="pick">
            <span>WAV-Datei öffnen…</span><small>.wav</small>
          </button>
          <button type="button" class="cc-exp-item" data-imp-act="replay" disabled>
            <span>Erneut abspielen</span><small>↻</small>
          </button>
          <div class="cc-exp-sep"></div>
          <button type="button" class="cc-exp-item is-danger" data-imp-act="stop" disabled>
            <span>Emulation stoppen</span><small>■</small>
          </button>
          <div class="cc-exp-toast" data-imp-toast></div>
        </div>
      </div>

      <div class="cc-exp-group" data-group="export">
        <button type="button" class="cc-exp-trigger" data-exp-trigger title="Aufnahme exportieren (MIDI, Audio, Intonation)">
          <span>⤓ Export</span>
        </button>
        <div class="cc-exp-popover" data-exp-popover role="menu">
          <div class="cc-exp-meta" data-exp-meta>Keine Aufnahme</div>
          <button type="button" class="cc-exp-item" data-exp-act="midi">
            <span>MIDI + Intonation</span><small>.mid</small>
          </button>
          <button type="button" class="cc-exp-item" data-exp-act="wav">
            <span>Audio-Mitschnitt</span><small>.wav</small>
          </button>
          <button type="button" class="cc-exp-item" data-exp-act="json">
            <span>Intonationsdaten</span><small>.json</small>
          </button>
          <button type="button" class="cc-exp-item" data-exp-act="csv">
            <span>Intonations-Tabelle</span><small>.csv</small>
          </button>
          <div class="cc-exp-sep"></div>
          <button type="button" class="cc-exp-item" data-exp-act="bundle" style="font-weight:600;">
            <span>Alles herunterladen</span><small>3x</small>
          </button>
          <button type="button" class="cc-exp-item" data-exp-act="editor">
            <span>In Editor öffnen</span><small>→</small>
          </button>
          <div class="cc-exp-toast" data-exp-toast></div>
        </div>
      </div>
    `;

    // --- Import-Elemente ---
    const impTrigger = wrap.querySelector('[data-imp-trigger]');
    const impLabel = wrap.querySelector('[data-imp-label]');
    const impFileInput = wrap.querySelector('[data-imp-file]');
    const impPopover = wrap.querySelector('[data-imp-popover]');
    const impMeta = wrap.querySelector('[data-imp-meta]');
    const impToast = wrap.querySelector('[data-imp-toast]');
    const impBtnPick = wrap.querySelector('[data-imp-act="pick"]');
    const impBtnReplay = wrap.querySelector('[data-imp-act="replay"]');
    const impBtnStop = wrap.querySelector('[data-imp-act="stop"]');

    // --- Export-Elemente ---
    const expTrigger = wrap.querySelector('[data-exp-trigger]');
    const expPopover = wrap.querySelector('[data-exp-popover]');
    const expMeta = wrap.querySelector('[data-exp-meta]');
    const expToast = wrap.querySelector('[data-exp-toast]');
    const expActionBtns = wrap.querySelectorAll('[data-exp-act]');

    function placeButton() {
      let host = typeof target === 'string' ? document.querySelector(target) : target;
      if (!host) host = findLastPlayedSlot();
      if (host && host !== wrap.parentElement) {
        wrap.classList.remove('is-floating');
        host.appendChild(wrap);
        return true;
      }
      if (!wrap.parentElement && document.body) {
        wrap.classList.add('is-floating');
        document.body.appendChild(wrap);
      }
      return false;
    }

    function showToast(el, msg, isError = false) {
      if (!el) return;
      el.textContent = msg;
      el.classList.toggle('is-error', isError);
      el.style.display = 'block';
      setTimeout(() => {
        el.style.display = 'none';
      }, 2800);
    }

    function refreshImportState() {
      const running = isWavEmulationActive();
      impTrigger.classList.toggle('is-emulating', running);
      impLabel.textContent = running ? '■ WAV läuft' : '⤒ Import';
      impBtnReplay.disabled = !lastWavFile;
      impBtnStop.disabled = !running;

      if (running && lastWavFile) {
        const dur = lastWavDurationSec > 0 ? ` (${lastWavDurationSec.toFixed(1)} s)` : '';
        impMeta.textContent = `Aktiv: ${lastWavFile.name}${dur}`;
      } else if (lastWavFile) {
        impMeta.textContent = `Bereit: ${lastWavFile.name}`;
      } else {
        impMeta.textContent = 'WAV-Mikrofon-Emulation';
      }
    }

    async function runWavImport(file) {
      if (!file) return;
      try {
        lastWavFile = file;
        impMeta.textContent = `Lade ${file.name}…`;
        const res = await startWavFileEmulation(file);
        lastWavDurationSec = res?.durationSec || 0;
        if (typeof onImportWav === 'function') onImportWav(file, res);
        refreshImportState();
        showToast(impToast, `Spielt ab (${lastWavDurationSec.toFixed(1)} s)`);
      } catch (err) {
        refreshImportState();
        showToast(impToast, err?.message || 'WAV-Import fehlgeschlagen', true);
      }
    }

    function refresh() {
      refreshImportState();

      const take = typeof getTake === 'function' ? getTake() : null;
      const hasFrames = Boolean(take?.frames?.length);
      const hasNotes = Boolean(take?.notes?.length);
      const hasAudio = Boolean(take?.audio?.samples?.length);
      const hasAny = hasFrames || hasAudio;

      if (!hasAny) {
        expMeta.textContent = 'Noch keine Daten aufgezeichnet';
      } else {
        const sec = ((take.durationMs || 0) / 1000).toFixed(1);
        const notes = take.notes?.length ?? 0;
        expMeta.textContent = `${sec} s · ${notes} Noten bereit`;
      }

      expActionBtns.forEach((btn) => {
        const act = btn.getAttribute('data-exp-act');
        if (act === 'midi') btn.disabled = !hasNotes;
        else if (act === 'wav') btn.disabled = !hasAudio;
        else if (act === 'json' || act === 'csv') btn.disabled = !hasFrames;
        else if (act === 'bundle' || act === 'editor') btn.disabled = !hasAny;
      });
    }

    // --- Popover-Steuerung (Import & Export schliessen sich gegenseitig) ---
    impTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      expPopover.classList.remove('is-open');
      const willOpen = !impPopover.classList.contains('is-open');
      if (willOpen) refreshImportState();
      impPopover.classList.toggle('is-open', willOpen);
    });

    expTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      impPopover.classList.remove('is-open');
      const willOpen = !expPopover.classList.contains('is-open');
      if (willOpen) refresh();
      expPopover.classList.toggle('is-open', willOpen);
    });

    impPopover.addEventListener('click', (e) => e.stopPropagation());
    expPopover.addEventListener('click', (e) => e.stopPropagation());

    const onDocClick = () => {
      impPopover.classList.remove('is-open');
      expPopover.classList.remove('is-open');
    };
    document.addEventListener('click', onDocClick);

    // --- Import-Aktionen ---
    impBtnPick.addEventListener('click', () => {
      impFileInput.value = '';
      impFileInput.click();
    });

    impFileInput.addEventListener('change', async () => {
      const file = impFileInput.files && impFileInput.files.item(0);
      impFileInput.value = '';
      if (!file) return;
      await runWavImport(file);
    });

    impBtnReplay.addEventListener('click', async () => {
      if (!lastWavFile) return;
      await runWavImport(lastWavFile);
    });

    impBtnStop.addEventListener('click', async () => {
      if (!isWavEmulationActive()) return;
      await stopPitchEngine();
      refreshImportState();
      showToast(impToast, 'Emulation gestoppt');
    });

    // Audio-Status-Listener, damit sich der Button automatisch zuruecksetzt, wenn die WAV zu Ende ist
    const onAudioState = () => refreshImportState();
    const unsubAudio = appState?.on ? appState.on(EVENTS.AUDIO_STATE, onAudioState) : null;

    // --- Export-Aktionen ---
    expActionBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.getAttribute('data-exp-act');
        const take = typeof getTake === 'function' ? getTake() : null;
        try {
          if (act === 'midi') {
            downloadTakeMidi(take, { includePitchBend: true });
            showToast(expToast, 'MIDI exportiert');
          } else if (act === 'wav') {
            downloadTakeAudioWav(take);
            showToast(expToast, 'WAV exportiert');
          } else if (act === 'json') {
            downloadTakeIntonationJson(take);
            showToast(expToast, 'JSON exportiert');
          } else if (act === 'csv') {
            downloadTakeIntonationCsv(take, 'frames');
            showToast(expToast, 'CSV exportiert');
          } else if (act === 'bundle') {
            downloadCompleteTakeBundle(take);
            showToast(expToast, 'Paket wird geladen...');
          } else if (act === 'editor') {
            if (typeof onOpenInEditor === 'function') onOpenInEditor(take);
            showToast(expToast, 'An Editor übergeben');
            expPopover.classList.remove('is-open');
          }
        } catch (err) {
          showToast(expToast, err.message || 'Export fehlgeschlagen', true);
        }
      });
    });

    // Sofort platzieren; falls noch nicht im "Zuletzt gespielt"-Panel, beobachten
    const placedInPanel = placeButton();
    let obs = null;
    if (!placedInPanel && document.body) {
      obs = new MutationObserver(() => {
        if (placeButton() && obs) {
          obs.disconnect();
          obs = null;
        }
      });
      obs.observe(document.body, { childList: true, subtree: true });
    }

    return {
      refresh,
      destroy: () => {
        if (obs) obs.disconnect();
        if (typeof unsubAudio === 'function') unsubAudio();
        else if (appState?.off) appState.off(EVENTS.AUDIO_STATE, onAudioState);
        document.removeEventListener('click', onDocClick);
        wrap.remove();
      },
    };
  };

  let instance = null;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => {
      instance = mountNow();
    });
  } else {
    instance = mountNow();
  }

  return {
    refresh: () => instance?.refresh(),
    destroy: () => instance?.destroy(),
  };
}

export default mountLastPlayedExportButton;

/**
 * Kompaktes Export-Menue fuer die "Zuletzt gespielt"-Ansicht (shared/export/lastPlayedExportButton.js).
 * - Erkennt das "Zuletzt gespielt"-Element flexibel (auch in <div>, <p>, <label>, <legend> etc.)
 * - Falls die Ansicht erst spaeter per JS gerendert wird, verschiebt ein MutationObserver
 *   den Knopf automatisch dorthin.
 * - Falls kein passender Anker gefunden wird, erscheint nach kurzer Zeit ein dezenter
 *   schwebender "Export"-Knopf unten rechts, damit der Export immer sofort erreichbar ist.
 */

import {
  downloadTakeMidi,
  downloadTakeAudioWav,
  downloadTakeIntonationJson,
  downloadTakeIntonationCsv,
  downloadCompleteTakeBundle,
} from './lastPlayedExporter.js';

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
      transition: background 0.15s, border-color 0.15s;
      user-select: none;
    }
    .cc-exp-trigger:hover {
      background: rgba(30, 41, 59, 0.98);
      border-color: rgba(56, 189, 248, 0.75);
      color: #ffffff;
    }
    .cc-exp-popover {
      position: absolute;
      top: calc(100% + 6px);
      right: 0;
      min-width: 215px;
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
    }
    .cc-exp-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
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

  // 1. Explizite Anker-Attribute / IDs
  const explicit = document.querySelector(
    '[data-cc-last-played-export], #last-played-export, [data-last-played-header], #last-played-header, #last-played, .last-played'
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
      // Bevorzuge das tiefste/kleinste Element, das den Titel enthaelt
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
 * Haengt einen kompakten "Export"-Button in die "Zuletzt gespielt"-Ansicht ein
 * (mit automatischem Floating-Fallback unten rechts, falls das Panel noch nicht im DOM ist).
 */
export function mountLastPlayedExportButton({ target = null, getTake, onOpenInEditor = null }) {
  if (typeof document === 'undefined') return { refresh: () => {}, destroy: () => {} };

  const mountNow = () => {
    ensureStyles();

    const wrap = document.createElement('div');
    wrap.className = 'cc-exp-wrap';
    wrap.innerHTML = `
      <button type="button" class="cc-exp-trigger" title="Aufnahme exportieren (MIDI, Audio, Intonation)">
        <span>⤓ Export</span>
      </button>
      <div class="cc-exp-popover" role="menu">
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
    `;

    const triggerBtn = wrap.querySelector('.cc-exp-trigger');
    const popover = wrap.querySelector('.cc-exp-popover');
    const metaEl = wrap.querySelector('[data-exp-meta]');
    const toastEl = wrap.querySelector('[data-exp-toast]');
    const actionBtns = wrap.querySelectorAll('[data-exp-act]');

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

    function showToast(msg, isError = false) {
      toastEl.textContent = msg;
      toastEl.classList.toggle('is-error', isError);
      toastEl.style.display = 'block';
      setTimeout(() => {
        toastEl.style.display = 'none';
      }, 2800);
    }

    function refresh() {
      const take = typeof getTake === 'function' ? getTake() : null;
      const hasFrames = Boolean(take?.frames?.length);
      const hasNotes = Boolean(take?.notes?.length);
      const hasAudio = Boolean(take?.audio?.samples?.length);
      const hasAny = hasFrames || hasAudio;

      if (!hasAny) {
        metaEl.textContent = 'Noch keine Daten aufgezeichnet';
      } else {
        const sec = ((take.durationMs || 0) / 1000).toFixed(1);
        const notes = take.notes?.length ?? 0;
        metaEl.textContent = `${sec} s · ${notes} Noten bereit`;
      }

      actionBtns.forEach((btn) => {
        const act = btn.getAttribute('data-exp-act');
        if (act === 'midi') btn.disabled = !hasNotes;
        else if (act === 'wav') btn.disabled = !hasAudio;
        else if (act === 'json' || act === 'csv') btn.disabled = !hasFrames;
        else if (act === 'bundle' || act === 'editor') btn.disabled = !hasAny;
      });
    }

    triggerBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = !popover.classList.contains('is-open');
      if (willOpen) refresh();
      popover.classList.toggle('is-open', willOpen);
    });

    popover.addEventListener('click', (e) => e.stopPropagation());
    const onDocClick = () => popover.classList.remove('is-open');
    document.addEventListener('click', onDocClick);

    actionBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const act = btn.getAttribute('data-exp-act');
        const take = typeof getTake === 'function' ? getTake() : null;
        try {
          if (act === 'midi') {
            downloadTakeMidi(take, { includePitchBend: true });
            showToast('MIDI exportiert');
          } else if (act === 'wav') {
            downloadTakeAudioWav(take);
            showToast('WAV exportiert');
          } else if (act === 'json') {
            downloadTakeIntonationJson(take);
            showToast('JSON exportiert');
          } else if (act === 'csv') {
            downloadTakeIntonationCsv(take, 'frames');
            showToast('CSV exportiert');
          } else if (act === 'bundle') {
            downloadCompleteTakeBundle(take);
            showToast('Paket wird geladen...');
          } else if (act === 'editor') {
            if (typeof onOpenInEditor === 'function') onOpenInEditor(take);
            showToast('An Editor übergeben');
            popover.classList.remove('is-open');
          }
        } catch (err) {
          showToast(err.message || 'Export fehlgeschlagen', true);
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

import { appState, EVENTS } from '../core/appState.js';
import lang from '../lang/de.js';
import { h } from './components/dom.js';
import { createTunerGauge } from './components/tunerGauge.js';
import { createFretboardView } from './components/fretboardView.js';
import { createNoteHistory } from './components/noteHistory.js';
import { createPackageIo } from './components/packageIo.js';
import { createWindowGrid } from './components/windowGrid.js';
import { createTopBar } from './components/topBar.js';

const SILENCE_MS = 600;
const THEME_KEY = 'cellocoach:theme';

/**
 * Entfernt alte redundante Karten-Rahmen/.card__title aus Bestandsmodulen,
 * da die schlanke Fenster-Titelleiste (~26-28px) von windowGrid den Titel trägt.
 */
function stripLegacyCardChrome(el) {
  if (!el) return el;
  el.classList.remove('card');
  const legacyTitle = el.querySelector(':scope > .card__title');
  if (legacyTitle) legacyTitle.remove();
  return el;
}

/**
 * Mountet die touch-optimierte CelloCoach-Oberfläche (Top-Bar + 6-Zellen-Window-Grid + Dock).
 * @param {HTMLElement} rootElement
 * @param {{
 *   startAudioSession: () => Promise<boolean>,
 *   stopAudioSession: () => Promise<void>,
 *   setReferencePitch: (a4: number) => void,
 *   setActiveInstrument: (id: string) => boolean,
 *   getActiveInstrument: () => {id: string, profile: object},
 *   listInstruments: () => string[],
 *   lesson?: { start?: Function, stop?: Function, next?: Function, prev?: Function, getProgress?: Function }
 * }} [controls]
 * @returns {() => void} dispose
 */
export function initAppView(rootElement, controls = {}) {
  // Theme initialisieren
  const applyTheme = (t) => { document.documentElement.dataset.theme = t; };
  let theme = localStorage.getItem(THEME_KEY)
    ?? (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
  applyTheme(theme);

  // Module erzeugen
  const fretboard = createFretboardView();
  const history = createNoteHistory();
  const pkgIo = createPackageIo(controls);

  const tuner = createTunerGauge({
    onBridgeCommand(cmdId) {
      const lesson = controls.lesson;
      if (cmdId === 'play') lesson?.start?.();
      else if (cmdId === 'stop') lesson?.stop?.();
      else if (cmdId === 'record') lesson?.next?.();
      else if (cmdId === 'undo') history.clear?.();
      refreshAll();
    }
  });

  stripLegacyCardChrome(tuner.el);
  stripLegacyCardChrome(pkgIo.el);

  // Lektion-Modul (ohne doppeltes <h2 class="card__title">)
  const targetNote = h('div', { class: 'lesson__note' }, '–');
  const targetMeta = h('div', { class: 'lesson__meta' });
  const feedback = h('div', {
    class: 'lesson__feedback',
    'data-state': 'idle',
    'aria-live': 'polite'
  }, lang.lessonNoTarget);
  const lessonEl = h('section', { class: 'lesson' }, targetNote, targetMeta, feedback);

  // 6-Zellen-Window-Grid initialisieren
  const windowGrid = createWindowGrid({
    defaultSlots: ['tuner', 'lesson', 'fretboard', 'history', null, null],
    windows: [
      {
        id: 'tuner',
        title: lang.tunerTitle || 'Stimmgerät',
        el: tuner.el,
        canExpand: false
      },
      {
        id: 'fretboard',
        title: lang.fretboardTitle || 'Griffbrett',
        el: fretboard.el,
        canExpand: true,
        onSpanChange: (span) => fretboard.setSpan(span)
      },
      {
        id: 'history',
        title: lang.historyTitle || 'Zuletzt gespielt',
        el: history.el,
        headerTools: history.headerTools,
        canExpand: true,
        onSpanChange: (span) => history.setSpan(span)
      },
      {
        id: 'lesson',
        title: lang.lessonTitle || 'Übung',
        el: lessonEl,
        canExpand: false
      },
      {
        id: 'pkg',
        title: lang.zipTitle || 'Übungspaket',
        el: pkgIo.el,
        canExpand: false,
        defaultMinimized: true
      }
    ]
  });

  // Einzeilige Top-Bar initialisieren
  const topBar = createTopBar({
    controls,
    theme,
    onToggleTheme() {
      theme = theme === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem(THEME_KEY, theme); } catch {}
      applyTheme(theme);
      return theme;
    },
    onResetLayout() {
      windowGrid.resetLayout();
    },
    onOpenPackageWindow() {
      windowGrid.restoreWindow('pkg');
    }
  });

  const refreshAll = () => {
    topBar.refreshProgress();
    pkgIo.refreshTitle();
  };

  function renderAudio(status = 'off') {
    const micOn = status === 'on';
    topBar.renderAudio(status);
    document.body.classList.toggle('is-listening', micOn);
    if (!micOn) {
      tuner.setSilent();
      fretboard.clearNote();
    }
  }

  // Events
  let silenceTimer = null;
  const armSilence = () => {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => {
      tuner.setSilent();
      fretboard.clearNote();
    }, SILENCE_MS);
  };

  const offs = [
    appState.on(EVENTS.PITCH_FRAME, (f) => {
      history.onPitchFrame(f);
      if (!f || !f.frequency || f.clarity < 0.5) armSilence();
    }),
    appState.on(EVENTS.INSTRUMENT_NOTE, (n) => {
      if (!n) return;
      tuner.setNote(n);
      history.onNote(n);
      if (n.stringIndex != null) fretboard.setNote(n);
      armSilence();
    }),
    appState.on(EVENTS.AUDIO_STATE, (a) => renderAudio(a?.status ?? 'off')),
    appState.on(EVENTS.LESSON_TARGET, (t) => {
      if (!t) return;
      targetNote.textContent = t.targetNote;
      targetMeta.textContent = `${lang.lessonTolerance}: ±${t.toleranceCents} ${lang.unitCents} · ${t.frequency.toFixed(1)} ${lang.unitHz}`;
      feedback.dataset.state = 'waiting';
      feedback.textContent = lang.lessonWaiting;
      fretboard.setTarget(t);
      refreshAll();
    }),
    appState.on(EVENTS.LESSON_FEEDBACK, (f) => {
      if (!f) return;
      feedback.dataset.state = f.isCorrect ? 'ok' : 'bad';
      const c = Math.round(f.centsDeviation);
      feedback.textContent = `${f.isCorrect ? lang.lessonCorrect : lang.lessonIncorrect} (${c > 0 ? '+' : ''}${c} ${lang.unitCents})`;
      refreshAll();
    })
  ];

  // Viewport-Shell + Minimier-Dock darunter
  const viewportShell = h('div', { class: 'app-viewport' }, topBar.el, windowGrid.gridEl);
  rootElement.replaceChildren(h('div', { class: 'app-shell' }, viewportShell, windowGrid.dockEl));
  renderAudio('off');

  return () => {
    offs.forEach((o) => o());
    clearTimeout(silenceTimer);
    topBar.dispose();
    windowGrid.dispose();
    tuner.dispose?.();
    rootElement.replaceChildren();
  };
}

export default initAppView;

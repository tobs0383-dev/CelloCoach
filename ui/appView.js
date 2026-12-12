import { appState, EVENTS } from '../core/appState.js';
import lang from '../lang/de.js';
import { h } from './components/dom.js';
import { createTopBar } from './components/topBar.js';
import { createWindowGrid } from './components/windowGrid.js';
import { createTunerGauge } from './components/tunerGauge.js';
import { createFretboardView } from './components/fretboardView.js';
import { createNoteHistory } from './components/noteHistory.js';
import { createPackageIo } from './components/packageIo.js';
import { createEditorView } from './components/editorView.js';

const SILENCE_MS = 600;
const GRID_STORAGE_KEYS = [
  'cellocoach:windowGrid.v1',
  'cellocoach.windowGrid.v1',
  'cellocoach:gridLayout.v1'
];

function healEmptyGridStorage() {
  try {
    for (const key of GRID_STORAGE_KEYS) {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw);
      const slots = Array.isArray(parsed?.slots) ? parsed.slots : null;
      const min = Array.isArray(parsed?.minimized) ? parsed.minimized : [];
      const hasAnyActive = slots && slots.some((id) => typeof id === 'string' && id.length > 0);
      if (slots && !hasAnyActive && min.length === 0) {
        localStorage.removeItem(key);
      }
    }
  } catch {}
}

function slimModuleContent(el) {
  if (!el) return el;
  el.classList.remove('card');
  const oldTitle = el.querySelector(':scope > .card__title');
  if (oldTitle) oldTitle.remove();
  return el;
}

function triggerLastPlayedButton(keyword) {
  const win = document.querySelector('[data-win-id="history"], .win');
  const scope = win || document;
  const candidates = scope.querySelectorAll('button, label, [role="button"]');
  const needle = keyword.toLowerCase();
  for (const el of candidates) {
    const txt = (el.textContent || '').trim().toLowerCase();
    if (txt.includes(needle)) {
      el.click();
      return true;
    }
  }
  return false;
}

/**
 * Mountet die adaptive CelloCoach-Oberfläche (Top-Bar + 6-Zellen-Window-Grid / Vollflächen-Editor + Dock).
 */
export function initAppView(rootElement, controls = {}) {
  healEmptyGridStorage();

  let grid = null;
  let finalGridEl = null;
  let finalDockEl = null;
  let topBar = null;
  let editor = null;

  // 1. Einzelmodule erstellen
  const fretboard = createFretboardView();
  const history = createNoteHistory();
  const pkgIo = createPackageIo(controls);

  const tuner = createTunerGauge({
    onBridgeCommand(cmdId) {
      if (cmdId === 'play') controls.lesson?.start?.();
      else if (cmdId === 'stop') controls.lesson?.stop?.();
      else if (cmdId === 'undo') history.clear?.();
      topBar?.refreshProgress();
    }
  });

  slimModuleContent(tuner.el);
  slimModuleContent(pkgIo.el);

  // 2. Kompaktes Lektions-Modul
  const targetNote = h('div', { class: 'lesson__note' }, '–');
  const targetMeta = h('div', { class: 'lesson__meta' });
  const feedback = h('div', {
    class: 'lesson__feedback',
    'data-state': 'idle',
    'aria-live': 'polite'
  }, lang.lessonNoTarget || 'Keine aktive Übungsnote');
  const lessonEl = h('section', { class: 'lesson' }, targetNote, targetMeta, feedback);

  function applyModeLayout(modeId) {
    const isEditor = modeId === 'editor';
    if (finalGridEl) {
      finalGridEl.hidden = isEditor;
      finalGridEl.style.display = isEditor ? 'none' : '';
    }
    if (finalDockEl) {
      finalDockEl.hidden = isEditor;
      finalDockEl.style.display = isEditor ? 'none' : '';
    }
    editor?.setVisible(isEditor);
  }

  // 3. Einzeilige Kopfzeile (inkl. Modus- & Datei-Dropdown + Metronom-API)
  topBar = createTopBar(controls, {
    onOpenWindow(winId) {
      if (topBar.getMode() === 'editor') topBar.setMode('intonation');
      grid?.restoreWindow?.(winId);
      grid?.restore?.(winId);
    },
    onResetLayout() {
      if (topBar.getMode() === 'editor') topBar.setMode('intonation');
      grid?.resetLayout?.();
      grid?.reset?.();
    },
    onModeChange(modeId) {
      applyModeLayout(modeId);
    },
    onFileAction(actionId) {
      if (actionId.startsWith('editor:')) {
        editor?.handleFileAction(actionId.split(':')[1]);
        return;
      }
      if (actionId === 'global:package') {
        if (topBar.getMode() === 'editor') topBar.setMode('intonation');
        grid?.restoreWindow?.('package');
        grid?.restore?.('package');
        return;
      }
      if (actionId === 'session:clear') {
        if (history.clear) history.clear();
        else triggerLastPlayedButton('✕');
        return;
      }
      if (actionId === 'session:import') {
        triggerLastPlayedButton('import');
        return;
      }
      if (actionId === 'session:export') {
        triggerLastPlayedButton('export');
        return;
      }
      if (actionId === 'session:to-editor') {
        topBar.setMode('editor');
      }
    }
  });

  // 4. Vollflächen-Editor (gekoppelt an Mikrofon-Session & TopBar-Metronom)
  editor = createEditorView({
    startAudioSession: () => controls.startAudioSession?.(),
    getMetroPrefs: () => topBar.getMetroPrefs(),
    startMetronome: () => topBar.startMetronome(true),
    stopMetronome: () => topBar.stopMetronome()
  });

  // 5. Fenster-Definitionen für das 6-Zellen-Grid
  const windowDefs = [
    {
      id: 'tuner',
      title: lang.tunerTitle || 'Stimmgerät',
      el: tuner.el,
      bodyEl: tuner.el,
      contentEl: tuner.el,
      canExpand: false,
      defaultSlot: 0
    },
    {
      id: 'lesson',
      title: lang.lessonTitle || 'Lektion',
      el: lessonEl,
      bodyEl: lessonEl,
      contentEl: lessonEl,
      canExpand: false,
      defaultSlot: 1
    },
    {
      id: 'fretboard',
      title: lang.fretboardTitle || 'Griffbrett',
      el: fretboard.el,
      bodyEl: fretboard.el,
      contentEl: fretboard.el,
      canExpand: true,
      defaultSlot: 2,
      onSpanChange: (span) => fretboard.setSpan?.(span)
    },
    {
      id: 'history',
      title: lang.historyTitle || 'Zuletzt gespielt',
      el: history.el,
      bodyEl: history.el,
      contentEl: history.el,
      headerTools: history.headerTools || history.headerToolsEl || null,
      headerToolsEl: history.headerTools || history.headerToolsEl || null,
      toolsEl: history.headerTools || history.headerToolsEl || null,
      canExpand: true,
      defaultSlot: 3,
      onSpanChange: (span) => history.setSpan?.(span)
    },
    {
      id: 'package',
      title: lang.zipTitle || 'Paket-I/O',
      el: pkgIo.el,
      bodyEl: pkgIo.el,
      contentEl: pkgIo.el,
      canExpand: false,
      defaultMinimized: true
    }
  ];

  grid = createWindowGrid({
    windows: windowDefs,
    modules: windowDefs,
    items: windowDefs,
    defaultSlots: ['tuner', 'lesson', 'fretboard', 'history', null, null],
    defaultMinimized: ['package']
  });

  let checkEl = grid?.gridEl || grid?.el;
  if (!checkEl || !checkEl.querySelector('.win')) {
    grid?.dispose?.();
    grid = createWindowGrid(windowDefs);
    checkEl = grid?.gridEl || grid?.el;
  }

  if (checkEl && !checkEl.querySelector('.win')) {
    grid?.resetLayout?.();
    grid?.reset?.();
  }

  const refreshAll = () => {
    topBar.refreshProgress();
    pkgIo.refreshTitle?.();
  };

  // 6. Audio- & AppState-Events (versorgen sowohl Grid als auch Editor-Aufnahme!)
  let silenceTimer = null;
  const armSilence = () => {
    clearTimeout(silenceTimer);
    silenceTimer = setTimeout(() => {
      tuner.setSilent();
      fretboard.clearNote();
    }, SILENCE_MS);
  };

  function handleAudioState(status) {
    const isOn = status === 'on';
    topBar.renderAudio(status);
    document.body.classList.toggle('is-listening', isOn);
    if (!isOn) {
      editor.stopRecording?.();
      tuner.setSilent();
      fretboard.clearNote();
    }
  }

  const onEditorKeyDown = (e) => {
    if (topBar.getMode() !== 'editor') return;
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      editor.deleteSelection();
    }
  };
  document.addEventListener('keydown', onEditorKeyDown);

  const offs = [
    appState.on(EVENTS.PITCH_FRAME, (f) => {
      history.onPitchFrame(f);
      editor.onPitchFrame(f);
      if (!f || !f.frequency || f.clarity < 0.5) armSilence();
    }),
    appState.on(EVENTS.INSTRUMENT_NOTE, (n) => {
      if (!n) return;
      tuner.setNote(n);
      history.onNote(n);
      editor.onNote(n);
      if (n.stringIndex != null) fretboard.setNote(n);
      armSilence();
    }),
    appState.on(EVENTS.AUDIO_STATE, (a) => handleAudioState(a?.status ?? 'off')),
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

  // 7. Shell mounten
  finalGridEl = grid.gridEl || grid.el;
  finalDockEl = grid.dockEl || null;

  const viewport = h('div', { class: 'app-viewport' }, topBar.el, finalGridEl, editor.el);
  const shell = h('div', { class: 'app-shell' }, viewport, finalDockEl);

  rootElement.replaceChildren(shell);
  handleAudioState('off');
  applyModeLayout(topBar.getMode());

  return () => {
    offs.forEach((off) => off());
    document.removeEventListener('keydown', onEditorKeyDown);
    clearTimeout(silenceTimer);
    editor.dispose?.();
    tuner.dispose?.();
    topBar.dispose?.();
    grid?.dispose?.();
    rootElement.replaceChildren();
  };
}

export default initAppView;
